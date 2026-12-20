-- A derived verification Task inherits its linked Obligation's sensitivity.
-- No arbitrary target id or requested label is accepted by this narrow helper.
CREATE FUNCTION app.raise_obligation_task_sensitivity(obligation uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source app.records;target app.records;linked uuid;person text:=app.actor();seq bigint;
BEGIN
 SELECT * INTO source FROM app.records WHERE id=obligation AND record_kind='OBLIGATION'
  AND created_by=person AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM app.workspaces WHERE id=source.workspace_id AND type='GOVERNANCE')
  OR NOT EXISTS(SELECT 1 FROM app.memberships WHERE workspace_id=source.workspace_id AND user_id=person AND status='ACTIVE' FOR SHARE)
 THEN RAISE EXCEPTION 'OBLIGATION_TASK_SOURCE_UNAVAILABLE'; END IF;
 SELECT linked_task_id INTO linked FROM app.obligations WHERE id=obligation AND workspace_id=source.workspace_id FOR SHARE;
 SELECT * INTO target FROM app.records WHERE id=linked AND workspace_id=source.workspace_id AND record_kind='TASK'
  AND created_by=source.created_by AND created_by=person AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'OBLIGATION_TASK_TARGET_UNAVAILABLE'; END IF;
 IF source.sensitivity NOT IN('S2','S3') THEN RAISE EXCEPTION 'OBLIGATION_TASK_SOURCE_SENSITIVITY_INVALID'; END IF;
 IF target.sensitivity='S3' OR target.sensitivity=source.sensitivity THEN RETURN target.row_version; END IF;
 UPDATE app.records SET sensitivity=source.sensitivity,row_version=row_version+1,updated_at=clock_timestamp() WHERE id=target.id RETURNING * INTO target;
 INSERT INTO app.record_versions(workspace_id,record_id,row_version,title,content,actor) VALUES(target.workspace_id,target.id,target.row_version,target.title,target.content,person);
 UPDATE app.workspace_counters SET next_seq=next_seq+1 WHERE workspace_id=target.workspace_id RETURNING next_seq INTO seq;
 INSERT INTO app.change_log(workspace_id,seq,record_id,row_version,visibility,tombstone) VALUES(target.workspace_id,seq,target.id,target.row_version,target.visibility,false);
 INSERT INTO app.outbox(id,workspace_id,record_id,event,row_version) VALUES(gen_random_uuid(),target.workspace_id,target.id,'P03_OBLIGATION_TASK_SENSITIVITY_RAISED',target.row_version);
 INSERT INTO authn.audit_events(actor,action,object_id) VALUES(person,'P03_OBLIGATION_TASK_SENSITIVITY_RAISED',target.id::text);
 RETURN target.row_version;
END $$;
REVOKE ALL ON FUNCTION app.raise_obligation_task_sensitivity(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.raise_obligation_task_sensitivity(uuid) TO mwb_app;
