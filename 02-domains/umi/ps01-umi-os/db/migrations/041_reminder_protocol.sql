-- P04 reminder metadata only. No notification contains copied business content.
CREATE TABLE app.reminder_rules(
 id uuid PRIMARY KEY,user_id text NOT NULL,workspace_id uuid NOT NULL,source_id uuid NOT NULL,
 anchor text NOT NULL CHECK(anchor IN('ABSOLUTE','PLANNED_START','DUE','EVENT_START','MUST_LEAVE','CONFIRMED_DEADLINE')),
 absolute_at timestamptz,offset_minutes integer NOT NULL DEFAULT 0 CHECK(offset_minutes BETWEEN -525600 AND 525600),
 enabled boolean NOT NULL DEFAULT true,row_version integer NOT NULL DEFAULT 1,schedule_version integer NOT NULL DEFAULT 0,
 source_version integer,resolved_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((anchor='ABSOLUTE')=(absolute_at IS NOT NULL))
);
CREATE TABLE app.reminder_occurrences(
 id uuid PRIMARY KEY,user_id text NOT NULL,workspace_id uuid NOT NULL,rule_id uuid NOT NULL,
 source_id uuid NOT NULL,schedule_version integer NOT NULL,due_at timestamptz,
 status text NOT NULL CHECK(status IN('DESIRED','QUEUED','SUPERSEDED','CANCELLED','ACKNOWLEDGED')),
 created_at timestamptz NOT NULL DEFAULT now(),queued_at timestamptz,acknowledged_at timestamptz,
 UNIQUE(rule_id,schedule_version)
);
CREATE TABLE app.reminder_deliveries(
 id uuid PRIMARY KEY,user_id text NOT NULL,device_id uuid NOT NULL REFERENCES app.devices(id),occurrence_id uuid NOT NULL,
 desired_schedule_version integer NOT NULL,installed_schedule_version integer,
 state text NOT NULL CHECK(state IN('QUEUED','SUBMITTED','DEVICE_REPORTED','FAILED','UNKNOWN')),
 native_id integer,last_install_ack_at timestamptz,coverage_through timestamptz,stale boolean NOT NULL DEFAULT true,
 cancel_confirmed_at timestamptz,error_code text,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(device_id,occurrence_id)
);
CREATE TABLE app.reminder_operations(user_id text NOT NULL,operation_id uuid NOT NULL,payload_hash text NOT NULL,result_id uuid NOT NULL,result_version integer NOT NULL,PRIMARY KEY(user_id,operation_id));
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['reminder_rules','reminder_occurrences','reminder_deliveries','reminder_operations'] LOOP
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY reminder_owner ON app.%I USING(user_id=app.actor()) WITH CHECK(user_id=app.actor())',t);
  -- Internal definer can scan metadata for scheduling; runtime has no SET ROLE
  -- grant, and cannot invoke arbitrary SQL through the fixed worker function.
  EXECUTE format('CREATE POLICY reminder_scheduler ON app.%I USING(current_user=(SELECT tableowner FROM pg_tables WHERE schemaname=''app'' AND tablename=%L))',t,t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON app.%I TO mwb_app',t);
 END LOOP;
END $$;
CREATE FUNCTION app.reminder_anchor_time(source uuid,anchor_kind text,absolute_time timestamptz) RETURNS timestamptz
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
 ELSIF anchor_kind IN('EVENT_START','MUST_LEAVE') THEN
  SELECT CASE WHEN anchor_kind='EVENT_START' THEN e.start_at
   ELSE e.start_at-make_interval(mins=>e.prep_minutes+e.travel_minutes) END INTO t
  FROM app.event_occurrences e
  WHERE e.id=source AND NOT e.is_all_day AND NOT e.retired_generation AND e.status='SCHEDULED';
 END IF;RETURN t;
END $$;
REVOKE ALL ON FUNCTION app.reminder_anchor_time(uuid,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reminder_anchor_time(uuid,text,timestamptz) TO mwb_app;

CREATE FUNCTION app.reminder_worker_tick() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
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
  IF rule.resolved_at IS DISTINCT FROM desired THEN
   UPDATE app.reminder_occurrences SET status=CASE WHEN desired IS NULL THEN 'CANCELLED' ELSE 'SUPERSEDED' END WHERE rule_id=rule.id AND status IN('DESIRED','QUEUED');
   UPDATE app.reminder_deliveries SET stale=true WHERE occurrence_id IN(SELECT id FROM app.reminder_occurrences WHERE rule_id=rule.id) AND cancel_confirmed_at IS NULL;
   UPDATE app.reminder_rules SET resolved_at=desired,schedule_version=schedule_version+1,source_version=record_version,updated_at=clock_timestamp() WHERE id=rule.id;
   IF desired IS NOT NULL THEN INSERT INTO app.reminder_occurrences(id,user_id,workspace_id,rule_id,source_id,schedule_version,due_at,status) VALUES(gen_random_uuid(),rule.user_id,rule.workspace_id,rule.id,rule.source_id,rule.schedule_version+1,desired,'DESIRED');END IF;
   changed:=changed+1;
  END IF;
 END LOOP;
 UPDATE app.reminder_occurrences SET status='QUEUED',queued_at=clock_timestamp() WHERE (user_id=prior OR session_user='mwb_worker') AND status='DESIRED' AND due_at<=clock_timestamp();GET DIAGNOSTICS queued=ROW_COUNT;
 PERFORM set_config('mwb.actor',COALESCE(prior,''),true);
 RETURN jsonb_build_object('changed',changed,'queued',queued);
EXCEPTION WHEN OTHERS THEN PERFORM set_config('mwb.actor',COALESCE(prior,''),true);RAISE;
END $$;
REVOKE ALL ON FUNCTION app.reminder_worker_tick() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reminder_worker_tick() TO mwb_worker,mwb_app;

CREATE FUNCTION app.reminder_clean_purged() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$ BEGIN
 UPDATE app.reminder_occurrences SET status='CANCELLED',due_at=NULL WHERE source_id=OLD.id AND workspace_id=OLD.workspace_id;
 UPDATE app.reminder_deliveries SET stale=true,coverage_through=NULL WHERE occurrence_id IN(SELECT id FROM app.reminder_occurrences WHERE source_id=OLD.id AND workspace_id=OLD.workspace_id);
 DELETE FROM app.reminder_rules WHERE source_id=OLD.id AND workspace_id=OLD.workspace_id;
 RETURN OLD;END $$;
REVOKE ALL ON FUNCTION app.reminder_clean_purged() FROM PUBLIC;
CREATE TRIGGER reminder_clean_purged BEFORE DELETE ON app.records FOR EACH ROW EXECUTE FUNCTION app.reminder_clean_purged();
