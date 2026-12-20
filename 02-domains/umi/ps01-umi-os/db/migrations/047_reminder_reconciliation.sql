-- P04-only source/version and explicit reminder presentation metadata.
ALTER TABLE app.reminder_rules ADD COLUMN timezone text NOT NULL DEFAULT 'UTC';
ALTER TABLE app.reminder_rules ADD COLUMN importance text NOT NULL DEFAULT 'NORMAL' CHECK(importance IN('NORMAL','IMPORTANT'));
ALTER TABLE app.reminder_rules ADD COLUMN channels text[] NOT NULL DEFAULT ARRAY['IN_APP','ANDROID_LOCAL_INSTALL']::text[] CHECK(channels <@ ARRAY['IN_APP','ANDROID_LOCAL_INSTALL']::text[]);
ALTER TABLE app.reminder_occurrences ADD COLUMN source_row_version integer;
ALTER TABLE app.reminder_rules ADD COLUMN resolved_rule_version integer NOT NULL DEFAULT 0;
CREATE TABLE app.reminder_acknowledgements(user_id text NOT NULL,occurrence_id uuid NOT NULL,schedule_version integer NOT NULL,acknowledged_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,occurrence_id));
ALTER TABLE app.reminder_acknowledgements ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.reminder_acknowledgements FORCE ROW LEVEL SECURITY;
CREATE POLICY reminder_ack_owner ON app.reminder_acknowledgements USING(user_id=app.actor()) WITH CHECK(user_id=app.actor());
GRANT SELECT,INSERT ON app.reminder_acknowledgements TO mwb_app;
CREATE OR REPLACE FUNCTION app.reminder_anchor_time(source uuid,anchor_kind text,absolute_time timestamptz) RETURNS timestamptz
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE r record;t timestamptz;
BEGIN
 SELECT * INTO r FROM app.records WHERE id=source AND deleted_at IS NULL AND trashed_at IS NULL AND quarantined_at IS NULL;
 IF NOT FOUND THEN RETURN NULL;END IF;
 IF r.record_kind='TASK' AND EXISTS(SELECT 1 FROM app.tasks WHERE id=source AND state IN('DONE','CANCELLED')) THEN RETURN NULL;END IF;
 IF r.record_kind='EVENT_OCCURRENCE' AND NOT EXISTS(SELECT 1 FROM app.event_occurrences e JOIN app.records p ON p.id=e.series_id AND p.workspace_id=e.workspace_id WHERE e.id=source AND NOT e.retired_generation AND e.status='SCHEDULED' AND p.trashed_at IS NULL AND p.deleted_at IS NULL) THEN RETURN NULL;END IF;
 IF anchor_kind='ABSOLUTE' THEN RETURN absolute_time;
 ELSIF anchor_kind='PLANNED_START' THEN SELECT planned_start_at INTO t FROM app.tasks WHERE id=source;
 ELSIF anchor_kind='DUE' THEN SELECT due_at INTO t FROM app.deadlines WHERE task_id=source AND due_kind='DATE_TIME';
 ELSIF anchor_kind='CONFIRMED_DEADLINE' THEN SELECT confirmed_datetime INTO t FROM app.obligations WHERE id=source AND deadline_status='CONFIRMED';
 ELSIF anchor_kind='EVENT_START' AND r.record_kind='EVENT_SERIES' THEN
  SELECT e.start_at INTO t FROM app.event_series s JOIN app.event_occurrences e ON e.series_id=s.id JOIN app.records er ON er.id=e.id WHERE s.id=source AND s.recurrence_frequency='NONE' AND NOT e.is_all_day AND NOT e.retired_generation AND e.status='SCHEDULED' AND er.trashed_at IS NULL AND er.deleted_at IS NULL;
 ELSIF anchor_kind IN('EVENT_START','MUST_LEAVE') THEN
  SELECT CASE WHEN anchor_kind='EVENT_START' THEN e.start_at
   ELSE e.start_at-make_interval(mins=>e.prep_minutes+e.travel_minutes) END INTO t
  FROM app.event_occurrences e
  WHERE e.id=source AND NOT e.is_all_day AND NOT e.retired_generation AND e.status='SCHEDULED';
 END IF;RETURN t;
END $$;

CREATE OR REPLACE FUNCTION app.reminder_worker_tick() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rule record;record_version integer;desired timestamptz;prior text:=current_setting('mwb.actor',true);changed integer:=0;queued integer:=0;
BEGIN
 -- Serialize workers; another healthy worker owns this tick if lock unavailable.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('mwb-reminder-worker',0)) THEN RETURN '{"busy":true}'::jsonb;END IF;
 FOR rule IN SELECT * FROM app.reminder_rules WHERE user_id=prior OR session_user='mwb_worker' ORDER BY user_id,id FOR UPDATE LOOP
  PERFORM set_config('mwb.actor',rule.user_id,true);
  record_version:=NULL;desired:=NULL;
  IF EXISTS(SELECT 1 FROM authn."user" WHERE id=rule.user_id AND quarantined_at IS NULL) THEN
   SELECT row_version INTO record_version FROM app.records WHERE id=rule.source_id AND workspace_id=rule.workspace_id AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL;
   IF rule.enabled AND record_version IS NOT NULL THEN desired:=app.reminder_anchor_time(rule.source_id,rule.anchor,rule.absolute_at)-make_interval(mins=>rule.offset_minutes);END IF;
  END IF;
  IF rule.resolved_at IS DISTINCT FROM desired OR (desired IS NOT NULL AND (rule.source_version IS DISTINCT FROM record_version OR rule.resolved_rule_version<>rule.row_version)) THEN
   UPDATE app.reminder_occurrences SET status=CASE WHEN desired IS NULL THEN 'CANCELLED' ELSE 'SUPERSEDED' END WHERE rule_id=rule.id AND status IN('DESIRED','QUEUED');
   UPDATE app.reminder_deliveries SET stale=true WHERE occurrence_id IN(SELECT id FROM app.reminder_occurrences WHERE rule_id=rule.id) AND cancel_confirmed_at IS NULL;
   UPDATE app.reminder_rules SET resolved_at=desired,schedule_version=schedule_version+1,source_version=record_version,resolved_rule_version=row_version,updated_at=clock_timestamp() WHERE id=rule.id;
   IF desired IS NOT NULL THEN INSERT INTO app.reminder_occurrences(id,user_id,workspace_id,rule_id,source_id,schedule_version,due_at,status,source_row_version) VALUES(gen_random_uuid(),rule.user_id,rule.workspace_id,rule.id,rule.source_id,rule.schedule_version+1,desired,'DESIRED',record_version);END IF;
   changed:=changed+1;
  END IF;
 END LOOP;
 UPDATE app.reminder_occurrences SET status='QUEUED',queued_at=clock_timestamp() WHERE (user_id=prior OR session_user='mwb_worker') AND status='DESIRED' AND due_at<=clock_timestamp();GET DIAGNOSTICS queued=ROW_COUNT;
 PERFORM set_config('mwb.actor',COALESCE(prior,''),true);
 RETURN jsonb_build_object('changed',changed,'queued',queued);
EXCEPTION WHEN OTHERS THEN PERFORM set_config('mwb.actor',COALESCE(prior,''),true);RAISE;
END $$;
