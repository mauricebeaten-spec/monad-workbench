-- P04 local metadata delivery only. Original business/RLS predicates unchanged.
CREATE TABLE app.local_outbox_jobs(
 outbox_id uuid PRIMARY KEY,workspace_id uuid NOT NULL,entity_id uuid NOT NULL,
 entity_version integer NOT NULL,event text NOT NULL,created_at timestamptz NOT NULL,
 consumed_at timestamptz
);
ALTER TABLE app.local_outbox_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.local_outbox_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY local_outbox_internal ON app.local_outbox_jobs
 USING(current_user=(SELECT tableowner FROM pg_tables WHERE schemaname='app' AND tablename='local_outbox_jobs'));
CREATE INDEX local_outbox_pending ON app.local_outbox_jobs(created_at,outbox_id) WHERE consumed_at IS NULL;
CREATE FUNCTION app.capture_local_outbox() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO app.local_outbox_jobs(outbox_id,workspace_id,entity_id,entity_version,event,created_at)
 VALUES(NEW.id,NEW.workspace_id,NEW.record_id,NEW.row_version,NEW.event,NEW.created_at)
 ON CONFLICT(outbox_id) DO NOTHING;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.capture_local_outbox() FROM PUBLIC;
CREATE TRIGGER capture_local_outbox AFTER INSERT ON app.outbox FOR EACH ROW EXECUTE FUNCTION app.capture_local_outbox();
-- Old accepted history remains untouched. Initial snapshot and the existing
-- deterministic reminder reconciliation cover pre-upgrade state; this consumer
-- subscribes to commits after installation, without replaying old side effects.
CREATE FUNCTION app.consume_local_outbox() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE jobs uuid[];total integer;reconciled jsonb;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtextextended('mwb-local-outbox-consumer',0)) THEN RETURN '{"busy":true}'::jsonb;END IF;
 SELECT array_agg(outbox_id) INTO jobs
 FROM(SELECT outbox_id FROM app.local_outbox_jobs WHERE consumed_at IS NULL ORDER BY created_at,outbox_id LIMIT 200 FOR UPDATE) pending;
 -- Source/version/permission rechecks and due time processing also run on idle
 -- ticks. This is the same deterministic reconciler, not external dispatch.
 reconciled:=app.reminder_worker_tick();
 IF COALESCE((reconciled->>'busy')::boolean,false) THEN RETURN '{"busy":true}'::jsonb;END IF;
 IF jobs IS NULL THEN RETURN jsonb_build_object('consumed',0,'reminder',reconciled);END IF;
 UPDATE app.reminder_deliveries d SET stale=true
 WHERE d.cancel_confirmed_at IS NULL AND EXISTS(
  SELECT 1 FROM app.reminder_occurrences o JOIN app.local_outbox_jobs j ON j.entity_id=o.source_id AND j.workspace_id=o.workspace_id
  WHERE o.id=d.occurrence_id AND j.outbox_id=ANY(jobs) AND o.source_row_version<j.entity_version);
 -- Constant loopback hint carries no workspace, private ID, title or count.
 -- Existing permission-first pull stays authoritative; clients poll it.
 PERFORM pg_notify('mwb_sync_wakeup','changes');
 UPDATE app.local_outbox_jobs SET consumed_at=clock_timestamp() WHERE outbox_id=ANY(jobs);
 GET DIAGNOSTICS total=ROW_COUNT;
 RETURN jsonb_build_object('consumed',total,'reminder',reconciled);
END $$;
REVOKE ALL ON FUNCTION app.consume_local_outbox() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.consume_local_outbox() TO mwb_worker;
