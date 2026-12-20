-- Professional containers reuse Project identity while retaining the same S2
-- default as their typed children. No caller-supplied sensitivity is accepted.
CREATE FUNCTION app.raise_professional_project_sensitivity(project uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target app.records;project_type text;person text:=app.actor();seq bigint;
BEGIN
 SELECT * INTO target FROM app.records WHERE id=project AND record_kind='PROJECT'
  AND created_by=person AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM app.workspaces WHERE id=target.workspace_id AND type='GOVERNANCE')
  OR NOT EXISTS(SELECT 1 FROM app.memberships WHERE workspace_id=target.workspace_id AND user_id=person AND status='ACTIVE' FOR SHARE)
 THEN RAISE EXCEPTION 'PROFESSIONAL_PROJECT_UNAVAILABLE'; END IF;
 SELECT project_kind INTO project_type FROM app.projects WHERE id=project AND workspace_id=target.workspace_id FOR SHARE;
 IF project_type IS NULL OR project_type NOT IN('LEGAL_CONTRACT','LEGAL_MATTER','CAPITAL') THEN RAISE EXCEPTION 'PROFESSIONAL_PROJECT_KIND_REQUIRED'; END IF;
 IF target.sensitivity IN('S2','S3') THEN RETURN target.row_version; END IF;
 UPDATE app.records SET sensitivity='S2',row_version=row_version+1,updated_at=clock_timestamp() WHERE id=project RETURNING * INTO target;
 INSERT INTO app.record_versions(workspace_id,record_id,row_version,title,content,actor) VALUES(target.workspace_id,target.id,target.row_version,target.title,target.content,person);
 UPDATE app.workspace_counters SET next_seq=next_seq+1 WHERE workspace_id=target.workspace_id RETURNING next_seq INTO seq;
 INSERT INTO app.change_log(workspace_id,seq,record_id,row_version,visibility,tombstone) VALUES(target.workspace_id,seq,target.id,target.row_version,target.visibility,false);
 INSERT INTO app.outbox(id,workspace_id,record_id,event,row_version) VALUES(gen_random_uuid(),target.workspace_id,target.id,'P03_PROFESSIONAL_PROJECT_SENSITIVITY_RAISED',target.row_version);
 INSERT INTO authn.audit_events(actor,action,object_id) VALUES(person,'P03_PROFESSIONAL_PROJECT_SENSITIVITY_RAISED',target.id::text);
 RETURN target.row_version;
END $$;
REVOKE ALL ON FUNCTION app.raise_professional_project_sensitivity(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.raise_professional_project_sensitivity(uuid) TO mwb_app;
