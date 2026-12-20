-- P02 extends the existing R4 preview/journal framework. No historical record
-- is deleted or rewritten by this migration, and no runtime DELETE is granted.
CREATE TABLE app.purge_internal_authority (
 backend_pid integer NOT NULL,transaction_id bigint NOT NULL,workspace_id uuid NOT NULL,target_id uuid NOT NULL,
 mode text NOT NULL CHECK(mode IN('DELETE','PROJECT_UNLINK','RESTORE')),PRIMARY KEY(backend_pid,transaction_id)
);
REVOKE ALL ON app.purge_internal_authority FROM PUBLIC,mwb_app,mwb_worker;
CREATE FUNCTION app.purge_identity_context(space uuid,target uuid,expected_mode text DEFAULT NULL) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM app.purge_internal_authority a
  WHERE a.backend_pid=pg_backend_pid() AND a.transaction_id=txid_current_if_assigned()
  AND a.workspace_id=space AND a.target_id=target AND (expected_mode IS NULL OR a.mode=expected_mode))
$$;
-- Caller-controlled GUCs cannot mint cleanup authority, even when another
-- public definer function evaluates RLS. Only private cleanup writes this row,
-- bound to the backend and current transaction, then removes/restores it.
REVOKE ALL ON FUNCTION app.purge_identity_context(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_identity_context(uuid,uuid,text) TO mwb_app,mwb_worker;
CREATE POLICY records_cleanup_read ON app.records FOR SELECT USING(app.purge_identity_context(workspace_id,id));
CREATE POLICY records_cleanup_delete ON app.records FOR DELETE USING(app.purge_identity_context(workspace_id,id,'DELETE') OR app.purge_identity_context(workspace_id,id,'RESTORE'));
CREATE POLICY records_project_unlink ON app.records FOR UPDATE
 USING(record_kind='TASK' AND app.purge_identity_context(workspace_id,id,'PROJECT_UNLINK'))
 WITH CHECK(record_kind='TASK' AND app.purge_identity_context(workspace_id,id,'PROJECT_UNLINK'));
CREATE POLICY tasks_cleanup_read ON app.tasks FOR SELECT USING(app.purge_identity_context(workspace_id,project_id));
CREATE POLICY tasks_cleanup_update ON app.tasks FOR UPDATE
 USING(app.purge_identity_context(workspace_id,id) OR app.purge_identity_context(workspace_id,project_id))
 WITH CHECK(app.purge_identity_context(workspace_id,id,'PROJECT_UNLINK'));
CREATE POLICY projects_cleanup_lock ON app.projects FOR UPDATE
 USING(app.purge_identity_context(workspace_id,id)) WITH CHECK(app.purge_identity_context(workspace_id,id));
CREATE POLICY task_changes_project_unlink ON app.task_changes FOR INSERT WITH CHECK(
 field='project_id' AND changed_by=app.actor() AND app.purge_identity_context(workspace_id,task_id,'PROJECT_UNLINK'));
CREATE POLICY occurrences_cleanup_read ON app.event_occurrences FOR SELECT USING(app.purge_identity_context(workspace_id,series_id));

DROP POLICY records_purge ON app.records;
CREATE POLICY records_purge ON app.records FOR DELETE USING(app.member(workspace_id) AND created_by=app.actor()
 AND record_kind IN('NOTE','CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT')
 AND trashed_at IS NOT NULL AND quarantined_at IS NULL AND deleted_at IS NULL);

-- Validate the actual FK graph, including indirect typed dependencies, rather
-- than trusting a table name alone. Unknown references still fail closed.
CREATE FUNCTION app.assert_purge_dependencies() RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(
  WITH expected(parent,child,child_columns,parent_columns,delete_action) AS (VALUES
   ('app.records','app.record_versions',ARRAY['workspace_id','record_id'],ARRAY['workspace_id','id'],'c'),
   ('app.records','app.change_log',ARRAY['workspace_id','record_id'],ARRAY['workspace_id','id'],'c'),
   ('app.records','app.outbox',ARRAY['workspace_id','record_id'],ARRAY['workspace_id','id'],'c'),
   ('app.records','app.note_visits',ARRAY['workspace_id','record_id'],ARRAY['workspace_id','id'],'c'),
   ('app.records','app.captures',ARRAY['workspace_id','id','kind'],ARRAY['workspace_id','id','record_kind'],'c'),
   ('app.records','app.tasks',ARRAY['workspace_id','id','kind'],ARRAY['workspace_id','id','record_kind'],'c'),
   ('app.records','app.projects',ARRAY['workspace_id','id','kind'],ARRAY['workspace_id','id','record_kind'],'c'),
   ('app.records','app.event_series',ARRAY['workspace_id','id','kind'],ARRAY['workspace_id','id','record_kind'],'c'),
   ('app.records','app.event_occurrences',ARRAY['workspace_id','id','kind'],ARRAY['workspace_id','id','record_kind'],'c'),
   ('app.records','app.action_sources',ARRAY['workspace_id','target_id'],ARRAY['workspace_id','id'],'c'),
   ('app.records','app.handoff_sources',ARRAY['workspace_id','source_id'],ARRAY['workspace_id','id'],'n'),
   ('app.captures','app.action_sources',ARRAY['workspace_id','source_capture_id'],ARRAY['workspace_id','id'],'n'),
   ('app.tasks','app.deadlines',ARRAY['workspace_id','task_id'],ARRAY['workspace_id','id'],'c'),
   ('app.tasks','app.task_state_changes',ARRAY['workspace_id','task_id'],ARRAY['workspace_id','id'],'c'),
   ('app.tasks','app.task_changes',ARRAY['workspace_id','task_id'],ARRAY['workspace_id','id'],'c'),
   ('app.tasks','app.task_focus',ARRAY['workspace_id','task_id'],ARRAY['workspace_id','id'],'c'),
   ('app.projects','app.tasks',ARRAY['workspace_id','project_id'],ARRAY['workspace_id','id'],'n'),
   ('app.projects','app.handoffs',ARRAY['workspace_id','project_id'],ARRAY['workspace_id','id'],'c'),
   ('app.event_series','app.event_occurrences',ARRAY['workspace_id','series_id'],ARRAY['workspace_id','id'],'c'),
   ('app.event_series','app.event_series',ARRAY['workspace_id','split_from_id'],ARRAY['workspace_id','id'],'n'),
   ('app.handoffs','app.handoff_sources',ARRAY['workspace_id','handoff_id'],ARRAY['workspace_id','id'],'c')
  ) SELECT 1 FROM pg_constraint c
   WHERE c.contype='f' AND c.confrelid IN('app.records'::regclass,'app.captures'::regclass,'app.tasks'::regclass,'app.projects'::regclass,'app.event_series'::regclass,'app.event_occurrences'::regclass,'app.handoffs'::regclass)
   AND NOT EXISTS(SELECT 1 FROM expected e WHERE c.confrelid=e.parent::regclass AND c.conrelid=e.child::regclass AND c.confdeltype::text=e.delete_action
    AND ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num,position) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.position)=e.child_columns
    AND ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num,position) JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY k.position)=e.parent_columns)
 ) THEN RAISE EXCEPTION 'UNKNOWN_RECORD_DEPENDENCY'; END IF;
END $$;
REVOKE ALL ON FUNCTION app.assert_purge_dependencies() FROM PUBLIC,mwb_app,mwb_worker;

-- Private shared cleanup is used by the authorized live wrapper and isolated
-- restore replay. It returns only a count, never dependent identities/content.
CREATE FUNCTION app.purge_record_content(space uuid,target uuid,person text,preview uuid,replay boolean DEFAULT false) RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE candidate app.records; task_row app.records; child record; removed integer:=0; count_row integer; seq bigint;
 old_authority app.purge_internal_authority; had_authority boolean; old_actor text:=current_setting('mwb.actor',true);
BEGIN
 PERFORM app.assert_purge_dependencies();
 SELECT * INTO old_authority FROM app.purge_internal_authority WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current();
 had_authority:=FOUND;
 INSERT INTO app.purge_internal_authority(backend_pid,transaction_id,workspace_id,target_id,mode)
  VALUES(pg_backend_pid(),txid_current(),space,target,CASE WHEN replay THEN 'RESTORE' ELSE 'DELETE' END)
  ON CONFLICT(backend_pid,transaction_id) DO UPDATE SET workspace_id=EXCLUDED.workspace_id,target_id=EXCLUDED.target_id,mode=EXCLUDED.mode;
 PERFORM set_config('mwb.actor',person,true);
 SELECT * INTO candidate FROM app.records WHERE workspace_id=space AND id=target FOR UPDATE;
 IF FOUND THEN
  IF candidate.record_kind NOT IN('NOTE','CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT') THEN RAISE EXCEPTION 'UNSUPPORTED_PURGE_KIND'; END IF;
  IF candidate.record_kind='PROJECT' THEN
   -- Lock the typed FK parent before enumerating references. A concurrent
   -- assignment cannot appear after the audited unlink set has been read.
   PERFORM id FROM app.projects WHERE workspace_id=space AND id=target FOR UPDATE;
   -- Locks cover tasks even when another creator owns their private contents.
   -- The private context permits only removing this exact project association;
   -- no task body, state, membership or visibility is changed or returned.
   FOR child IN SELECT id FROM app.tasks WHERE workspace_id=space AND project_id=target ORDER BY id LOOP
    UPDATE app.purge_internal_authority SET target_id=child.id,mode='PROJECT_UNLINK' WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current();
    SELECT * INTO STRICT task_row FROM app.records WHERE workspace_id=space AND id=child.id AND record_kind='TASK' FOR UPDATE;
    UPDATE app.tasks SET project_id=NULL WHERE workspace_id=space AND id=child.id AND project_id=target;
    GET DIAGNOSTICS count_row=ROW_COUNT;
    IF count_row=0 THEN
     UPDATE app.purge_internal_authority SET target_id=target,mode=CASE WHEN replay THEN 'RESTORE' ELSE 'DELETE' END WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current();
     CONTINUE;
    END IF;
    UPDATE app.records SET row_version=row_version+1,updated_at=now() WHERE workspace_id=space AND id=child.id RETURNING * INTO task_row;
    INSERT INTO app.task_changes(id,workspace_id,task_id,field,old_value,new_value,changed_by)
     VALUES(gen_random_uuid(),space,child.id,'project_id',to_jsonb(target::text),'null'::jsonb,person);
    INSERT INTO app.record_versions(workspace_id,record_id,row_version,title,content,actor)
     VALUES(space,child.id,task_row.row_version,task_row.title,task_row.content,person);
    UPDATE app.workspace_counters SET next_seq=next_seq+1 WHERE workspace_id=space RETURNING next_seq INTO seq;
    INSERT INTO app.change_log(workspace_id,seq,record_id,row_version,visibility,tombstone)
     VALUES(space,seq,child.id,task_row.row_version,task_row.visibility,task_row.trashed_at IS NOT NULL);
    INSERT INTO app.outbox(id,workspace_id,record_id,event,row_version) VALUES(gen_random_uuid(),space,child.id,'TASK_PROJECT_UNLINKED',task_row.row_version);
    INSERT INTO authn.audit_events(actor,action,object_id) VALUES(person,'TASK_PROJECT_UNLINKED',child.id::text);
    UPDATE app.purge_internal_authority SET target_id=target,mode=CASE WHEN replay THEN 'RESTORE' ELSE 'DELETE' END WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current();
   END LOOP;
  ELSIF candidate.record_kind='EVENT_SERIES' THEN
   IF replay THEN
    -- A pre-purge backup may contain older exclusive occurrences which are no
    -- longer present in the live fixed manifest. They must not return either.
    FOR child IN SELECT id FROM app.event_occurrences WHERE workspace_id=space AND series_id=target ORDER BY id LOOP
     removed:=removed+app.purge_record_content(space,child.id,person,preview,true);
    END LOOP;
   ELSIF EXISTS(SELECT 1 FROM app.event_occurrences WHERE workspace_id=space AND series_id=target) THEN
    RAISE EXCEPTION 'PURGE_DEPENDENCIES_CHANGED';
   END IF;
  END IF;
  UPDATE app.operations SET response=jsonb_build_object('id',target,'workspace_id',space,'status','PURGED') WHERE workspace_id=space AND response->>'id'=target::text;
  DELETE FROM app.records WHERE workspace_id=space AND id=target;
  GET DIAGNOSTICS count_row=ROW_COUNT;
  IF count_row<>1 THEN RAISE EXCEPTION 'PURGE_DELETE_NOT_APPLIED'; END IF;
  removed:=removed+count_row;
  INSERT INTO authn.audit_events(actor,action,object_id) VALUES(person,candidate.record_kind||'_PERMANENTLY_DELETED',target::text);
 END IF;
 INSERT INTO app.purge_tombstones(record_id,workspace_id,actor,preview_id) VALUES(target,space,person,preview) ON CONFLICT(record_id) DO NOTHING;
 IF had_authority THEN
  UPDATE app.purge_internal_authority SET workspace_id=old_authority.workspace_id,target_id=old_authority.target_id,mode=old_authority.mode WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current();
 ELSE
  DELETE FROM app.purge_internal_authority WHERE backend_pid=pg_backend_pid() AND transaction_id=txid_current();
 END IF;
 PERFORM set_config('mwb.actor',coalesce(old_actor,''),true);
 RETURN removed;
END $$;
REVOKE ALL ON FUNCTION app.purge_record_content(uuid,uuid,text,uuid,boolean) FROM PUBLIC,mwb_app,mwb_worker;

CREATE FUNCTION app.purge_record(space uuid,target uuid,version integer,preview uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE person text:=app.actor(); epoch integer; snapshot app.purge_previews; item jsonb; parent_item jsonb; candidate app.records; parent_row app.records;
BEGIN
 SELECT auth_epoch INTO epoch FROM app.memberships WHERE workspace_id=space AND user_id=person AND status='ACTIVE' FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO snapshot FROM app.purge_previews WHERE id=preview AND actor=person AND cancelled_at IS NULL AND operation_key IS NOT NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT m INTO item FROM jsonb_array_elements(snapshot.manifest) m WHERE m->>'id'=target::text AND m->>'workspace_id'=space::text
  AND (m->>'row_version')::integer=version AND (m->>'auth_epoch')::integer=epoch;
 IF item IS NULL THEN RETURN false; END IF;
 IF item->>'dependency_of' IS NOT NULL THEN
  SELECT m INTO parent_item FROM jsonb_array_elements(snapshot.manifest) m WHERE m->>'id'=item->>'dependency_of' AND m->>'workspace_id'=space::text AND m->>'record_kind'='EVENT_SERIES';
  IF parent_item IS NULL OR (parent_item->>'auth_epoch')::integer<>epoch THEN RETURN false; END IF;
  SELECT * INTO parent_row FROM app.records WHERE workspace_id=space AND id=(item->>'dependency_of')::uuid AND created_by=person
   AND record_kind='EVENT_SERIES' AND trashed_at IS NOT NULL AND deleted_at IS NULL AND quarantined_at IS NULL
   AND row_version=(item->>'dependency_version')::integer AND row_version=(parent_item->>'row_version')::integer FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Check the entire still-present child set against the immutable preview.
  -- A newly generated child or changed child version invalidates this group.
  IF EXISTS(SELECT 1 FROM app.event_occurrences e JOIN app.records r ON r.workspace_id=e.workspace_id AND r.id=e.id
   WHERE e.workspace_id=space AND e.series_id=parent_row.id AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(snapshot.manifest) m
    WHERE m->>'id'=e.id::text AND m->>'dependency_of'=parent_row.id::text AND (m->>'row_version')::integer=r.row_version)) THEN RETURN false; END IF;
 END IF;
 SELECT * INTO candidate FROM app.records WHERE workspace_id=space AND id=target AND created_by=person
  AND record_kind IN('NOTE','CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT') AND deleted_at IS NULL AND quarantined_at IS NULL AND row_version=version FOR UPDATE;
 IF NOT FOUND OR (candidate.trashed_at IS NULL AND item->>'dependency_of' IS NULL) THEN RETURN false; END IF;
 IF item->>'record_kind' IS NOT NULL AND candidate.record_kind<>item->>'record_kind' THEN RETURN false; END IF;
 IF item->>'dependency_of' IS NOT NULL AND (candidate.record_kind<>'EVENT_OCCURRENCE' OR NOT EXISTS(
  SELECT 1 FROM app.event_occurrences WHERE workspace_id=space AND id=target AND series_id=parent_row.id)) THEN RETURN false; END IF;
 IF candidate.record_kind='EVENT_SERIES' AND EXISTS(SELECT 1 FROM app.event_occurrences WHERE workspace_id=space AND series_id=target) THEN RETURN false; END IF;
 PERFORM app.purge_record_content(space,target,person,preview,false);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.purge_record(uuid,uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_record(uuid,uuid,integer,uuid) TO mwb_app;
-- Retain the accepted callable name for old application generations.
CREATE OR REPLACE FUNCTION app.purge_note(space uuid,note uuid,version integer,preview uuid) RETURNS boolean
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT app.purge_record(space,note,version,preview) $$;
