-- The actor comes from the verified application session. A requested workspace
-- can only narrow its current memberships. Legacy transactions and overviews
-- resolve the entire active membership set again at each statement snapshot.
CREATE OR REPLACE FUNCTION app.readable_workspace_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT COALESCE(array_agg(m.workspace_id),'{}'::uuid[])
  FROM app.memberships m JOIN authn."user" u ON u.id=m.user_id
  WHERE m.user_id=app.actor() AND m.status='ACTIVE' AND u.quarantined_at IS NULL
    AND (NULLIF(current_setting('mwb.workspace_id',true),'') IS NULL
         OR m.workspace_id::text=lower(current_setting('mwb.workspace_id',true)))
$$;
CREATE OR REPLACE FUNCTION app.member(space uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT space=ANY(app.readable_workspace_ids())
$$;
CREATE OR REPLACE FUNCTION app.space_owner(space uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT app.member(space) AND EXISTS(
    SELECT FROM app.memberships WHERE workspace_id=space AND user_id=app.actor() AND role='OWNER' AND status='ACTIVE')
$$;

-- Keep union-of-permissions policies (private objects, explicit care grants,
-- purge/recovery) intact. All directly accessible workspace tables share this
-- additional intersection, including derived data and column-only grants.
DO $migration$
DECLARE target regclass;
BEGIN
  FOR target IN
    SELECT c.oid::regclass FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='workspace_id' AND NOT a.attisdropped
    WHERE n.nspname='app' AND c.relkind IN ('r','p')
      AND (has_any_column_privilege('mwb_app',c.oid,'SELECT,INSERT,UPDATE') OR has_table_privilege('mwb_app',c.oid,'DELETE'))
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',target);
    EXECUTE format('CREATE POLICY transaction_workspace ON %s AS RESTRICTIVE TO mwb_app
      USING (workspace_id=ANY((SELECT app.readable_workspace_ids())::uuid[]))
      WITH CHECK (workspace_id=ANY((SELECT app.readable_workspace_ids())::uuid[]))',target);
  END LOOP;
END $migration$;
ALTER TABLE app.purge_internal_authority ENABLE ROW LEVEL SECURITY;

-- Owner-scoped protocol state can survive loss of object visibility. Only a
-- currently cacheable record and live device/snapshot may expose its payload.
CREATE POLICY snapshot_payload_visible ON app.sync_snapshot_items AS RESTRICTIVE FOR SELECT TO mwb_app USING (
  EXISTS (SELECT FROM app.sync_snapshots s JOIN app.devices d ON d.id=s.device_id
    WHERE s.id=sync_snapshot_items.snapshot_id AND s.user_id=app.actor() AND d.user_id=s.user_id
      AND s.workspace_id=sync_snapshot_items.workspace_id AND d.revoked_at IS NULL AND s.expires_at>statement_timestamp())
  AND EXISTS (SELECT FROM app.records r WHERE r.id=sync_snapshot_items.entity_id AND r.workspace_id=sync_snapshot_items.workspace_id
    AND r.deleted_at IS NULL AND r.quarantined_at IS NULL AND r.trashed_at IS NULL AND r.sensitivity IN ('S0','S1')
    AND r.record_kind IN ('NOTE','CAPTURE','TASK','PROJECT','EVENT_SERIES','EVENT_OCCURRENCE')
    AND (r.record_kind<>'EVENT_OCCURRENCE' OR EXISTS(SELECT FROM app.event_occurrences e JOIN app.records parent
      ON parent.workspace_id=e.workspace_id AND parent.id=e.series_id WHERE e.id=r.id AND e.workspace_id=r.workspace_id
      AND NOT e.retired_generation AND parent.trashed_at IS NULL AND parent.deleted_at IS NULL))));

CREATE POLICY reminder_source_visible ON app.reminder_rules AS RESTRICTIVE TO mwb_app USING (
  EXISTS (SELECT FROM app.records r WHERE r.workspace_id=reminder_rules.workspace_id AND r.id=reminder_rules.source_id
    AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL));
CREATE POLICY reminder_source_visible ON app.reminder_occurrences AS RESTRICTIVE TO mwb_app USING (
  EXISTS (SELECT FROM app.records r WHERE r.workspace_id=reminder_occurrences.workspace_id AND r.id=reminder_occurrences.source_id
    AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL));

ALTER TABLE authn.preferences ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_preferences ON authn.preferences TO mwb_app USING (user_id=app.actor()) WITH CHECK (user_id=app.actor());
ALTER TABLE authn.receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_receipt ON authn.receipts TO mwb_app USING (actor=app.actor()) WITH CHECK (actor=app.actor());
-- Pre-authentication events still append. No application operation reads this
-- raw authentication log or the bootstrap token hash.
REVOKE SELECT ON authn.audit_events,authn.bootstrap FROM mwb_app;
GRANT SELECT(singleton,completed_at) ON authn.bootstrap TO mwb_app;

-- The service receives operational acknowledgements from fixed functions. It
-- has no privilege to read business rows, impersonate a reader through a
-- membership helper, or select jobs by a caller-supplied user or workspace.
REVOKE SELECT ON app.workspaces,app.memberships,app.records FROM mwb_worker;
REVOKE EXECUTE ON FUNCTION app.member(uuid),app.space_owner(uuid),app.readable_workspace_ids(),
  app.purge_identity_context(uuid,uuid,text),app.purge_cleanup_context_active(),app.reminder_worker_tick() FROM mwb_worker;

-- Authorization to process a reminder comes exclusively from its persisted
-- rule. Recheck the owner's membership and the rule's exact source under
-- forced record RLS. Old deliveries for an inaccessible source can only cancel.
CREATE FUNCTION app.reconcile_reminder_jobs(service_jobs boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  rule app.reminder_rules%ROWTYPE;
  prior_actor text:=current_setting('mwb.actor',true);
  prior_space text:=current_setting('mwb.workspace_id',true);
  caller_spaces uuid[]:=app.readable_workspace_ids();
  record_version integer;
  desired timestamptz;
  changed integer:=0;
  queued integer:=0;
  just_queued integer;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('mwb-reminder-worker',0)) THEN RETURN '{"busy":true}'::jsonb; END IF;
  FOR rule IN SELECT j.* FROM app.reminder_rules j
    WHERE service_jobs OR (j.user_id=prior_actor AND j.workspace_id=ANY(caller_spaces)) ORDER BY j.user_id,j.id FOR UPDATE
  LOOP
    PERFORM set_config('mwb.actor',rule.user_id,true),set_config('mwb.workspace_id',rule.workspace_id::text,true);
    record_version:=NULL;
    desired:=NULL;
    IF app.member(rule.workspace_id) THEN
      SELECT r.row_version INTO record_version FROM app.records r
        WHERE r.workspace_id=rule.workspace_id AND r.id=rule.source_id
          AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL;
      IF rule.enabled AND record_version IS NOT NULL THEN
        desired:=app.reminder_anchor_time(rule.source_id,rule.anchor,rule.absolute_at)-make_interval(mins=>rule.offset_minutes);
      END IF;
    END IF;
    IF rule.resolved_at IS DISTINCT FROM desired OR (desired IS NOT NULL AND
      (rule.source_version IS DISTINCT FROM record_version OR rule.resolved_rule_version<>rule.row_version)) THEN
      UPDATE app.reminder_occurrences o SET status=CASE WHEN desired IS NULL THEN 'CANCELLED' ELSE 'SUPERSEDED' END
        WHERE o.rule_id=rule.id AND o.user_id=rule.user_id AND o.workspace_id=rule.workspace_id
          AND o.source_id=rule.source_id AND o.status IN ('DESIRED','QUEUED');
      UPDATE app.reminder_deliveries d SET stale=true WHERE d.user_id=rule.user_id AND d.cancel_confirmed_at IS NULL
        AND EXISTS(SELECT FROM app.reminder_occurrences o WHERE o.rule_id=rule.id AND o.id=d.occurrence_id
          AND o.user_id=rule.user_id AND o.workspace_id=rule.workspace_id AND o.source_id=rule.source_id);
      UPDATE app.reminder_rules SET resolved_at=desired,schedule_version=schedule_version+1,source_version=record_version,
        resolved_rule_version=row_version,updated_at=clock_timestamp() WHERE id=rule.id;
      IF desired IS NOT NULL THEN
        INSERT INTO app.reminder_occurrences(id,user_id,workspace_id,rule_id,source_id,schedule_version,due_at,status,source_row_version)
          VALUES(gen_random_uuid(),rule.user_id,rule.workspace_id,rule.id,rule.source_id,rule.schedule_version+1,desired,'DESIRED',record_version);
      END IF;
      changed:=changed+1;
    END IF;
    IF desired IS NOT NULL THEN
      UPDATE app.reminder_occurrences o SET status='QUEUED',queued_at=clock_timestamp()
        WHERE o.rule_id=rule.id AND o.user_id=rule.user_id AND o.workspace_id=rule.workspace_id AND o.source_id=rule.source_id
          AND o.source_row_version=record_version AND o.status='DESIRED' AND o.due_at=desired AND o.due_at<=clock_timestamp();
      GET DIAGNOSTICS just_queued=ROW_COUNT;
      queued:=queued+just_queued;
    END IF;
  END LOOP;
  PERFORM set_config('mwb.actor',COALESCE(prior_actor,''),true),set_config('mwb.workspace_id',COALESCE(prior_space,''),true);
  RETURN jsonb_build_object('changed',changed,'queued',queued);
END $$;
REVOKE ALL ON FUNCTION app.reconcile_reminder_jobs(boolean) FROM PUBLIC,mwb_app,mwb_worker;

CREATE OR REPLACE FUNCTION app.reminder_worker_tick() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT app.reconcile_reminder_jobs(false)
$$;

CREATE OR REPLACE FUNCTION app.consume_local_outbox() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE jobs uuid[]; total integer; reconciled jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('mwb-local-outbox-consumer',0)) THEN RETURN '{"busy":true}'::jsonb; END IF;
  SELECT array_agg(outbox_id) INTO jobs FROM (
    SELECT outbox_id FROM app.local_outbox_jobs WHERE consumed_at IS NULL ORDER BY created_at,outbox_id LIMIT 200 FOR UPDATE
  ) pending;
  reconciled:=app.reconcile_reminder_jobs(true);
  IF COALESCE((reconciled->>'busy')::boolean,false) THEN RETURN '{"busy":true}'::jsonb; END IF;
  IF jobs IS NULL THEN RETURN jsonb_build_object('consumed',0,'reminder',reconciled); END IF;
  UPDATE app.reminder_deliveries d SET stale=true WHERE d.cancel_confirmed_at IS NULL AND EXISTS (
    SELECT FROM app.reminder_occurrences o JOIN app.local_outbox_jobs j ON j.entity_id=o.source_id AND j.workspace_id=o.workspace_id
    WHERE o.id=d.occurrence_id AND o.user_id=d.user_id AND j.outbox_id=ANY(jobs) AND o.source_row_version<j.entity_version);
  PERFORM pg_notify('mwb_sync_wakeup','changes');
  UPDATE app.local_outbox_jobs SET consumed_at=clock_timestamp() WHERE outbox_id=ANY(jobs);
  GET DIAGNOSTICS total=ROW_COUNT;
  RETURN jsonb_build_object('consumed',total,'reminder',reconciled);
END $$;
