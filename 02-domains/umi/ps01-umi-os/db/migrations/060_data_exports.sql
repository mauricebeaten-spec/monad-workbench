-- A derived key or archive never enters PostgreSQL. These rows are the owner's audit.
CREATE TABLE app.data_exports (
    id uuid PRIMARY KEY, owner_id text NOT NULL REFERENCES authn."user"(id),
    operation_key uuid NOT NULL, request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
    instance_id uuid NOT NULL, workspace_ids uuid[] NOT NULL CHECK(cardinality(workspace_ids)>0),
    member_epochs jsonb NOT NULL CHECK(jsonb_typeof(member_epochs)='object'),
    formats text[] NOT NULL CHECK(cardinality(formats)>0 AND formats <@ ARRAY['JSON','MARKDOWN','CSV','ICS']),
    include_attachments boolean NOT NULL, status text NOT NULL DEFAULT 'QUEUED'
        CHECK(status IN ('QUEUED','RUNNING','COMPLETED','FAILED','BLOCKED')),
    row_version integer NOT NULL DEFAULT 1, failure_code text CHECK(failure_code ~ '^[A-Z0-9_]{2,80}$'),
    failure_stage text CHECK(failure_stage IN ('START','COLLECT','VERIFY','ORIGINALS','ENCRYPT','PUBLISH')),
    items integer NOT NULL DEFAULT 0 CHECK(items>=0),
    skipped integer NOT NULL DEFAULT 0 CHECK(skipped>=0),
    sensitivity text NOT NULL DEFAULT 'S0' CHECK(sensitivity IN ('S0','S1','S2','S3')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes', finished_at timestamptz,
    UNIQUE(owner_id,operation_key), UNIQUE(id,owner_id)
);
CREATE TABLE app.data_export_inputs (
    export_id uuid NOT NULL, owner_id text NOT NULL, workspace_id uuid NOT NULL REFERENCES app.workspaces(id),
    object_kind text NOT NULL, object_id uuid NOT NULL,
    PRIMARY KEY(export_id,workspace_id,object_kind,object_id),
    FOREIGN KEY(export_id,owner_id) REFERENCES app.data_exports(id,owner_id)
);
CREATE INDEX data_export_input_source ON app.data_export_inputs(workspace_id,owner_id,object_kind,object_id);
ALTER TABLE app.data_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.data_export_inputs ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_export ON app.data_exports TO mwb_app USING(owner_id=app.actor()) WITH CHECK(owner_id=app.actor());
CREATE POLICY own_export_input ON app.data_export_inputs TO mwb_app USING(owner_id=app.actor())
    WITH CHECK(owner_id=app.actor() AND app.member(workspace_id) AND EXISTS(SELECT FROM app.data_exports j
        WHERE j.id=export_id AND j.owner_id=app.actor() AND workspace_id=ANY(j.workspace_ids)));
GRANT SELECT, INSERT(id,owner_id,operation_key,request_hash,instance_id,workspace_ids,member_epochs,formats,include_attachments),
    UPDATE(status,row_version,items,skipped,sensitivity,finished_at,failure_code,failure_stage) ON app.data_exports TO mwb_app;
GRANT SELECT,INSERT,DELETE ON app.data_export_inputs TO mwb_app;

-- Normal reading and export have different S2 scopes. Apply the stricter rule to
-- every nested source lookup, including existing security-invoker views.
CREATE POLICY export_record_sensitivity ON app.records AS RESTRICTIVE FOR SELECT TO mwb_app USING(
    current_setting('mwb.export_read',true) IS DISTINCT FROM 'on' OR
    (trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL AND
    (sensitivity IN ('S0','S1') OR (sensitivity='S2' AND created_by=app.actor()))));

-- An approval names one identified version. There is no runtime write grant.
CREATE TABLE app.export_reference_approvals (
    workspace_id uuid NOT NULL, record_id uuid NOT NULL, owner_id text NOT NULL REFERENCES authn."user"(id),
    record_version integer NOT NULL CHECK(record_version>0), approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    revoked_at timestamptz, PRIMARY KEY(workspace_id,record_id,owner_id,record_version),
    FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id) ON DELETE CASCADE
);
ALTER TABLE app.export_reference_approvals ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_reference_approval ON app.export_reference_approvals FOR SELECT TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id));
GRANT SELECT ON app.export_reference_approvals TO mwb_app;
-- Keep permanent task deletion's exact FK allow-list intact.
DO $migration$
DECLARE
    definition text:=pg_get_functiondef('app.assert_purge_dependencies()'::regprocedure);
    anchor text:=$edge$('app.records','app.record_versions',ARRAY['workspace_id','record_id'],ARRAY['workspace_id','id'],'c')$edge$;
    extra text:=$edge$('app.records','app.export_reference_approvals',ARRAY['workspace_id','record_id'],ARRAY['workspace_id','id'],'c')$edge$;
BEGIN
    IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
        OR position('app.export_reference_approvals' IN definition)<>0 THEN
        RAISE EXCEPTION 'EXPORT_PURGE_REGISTRY_SHAPE_CHANGED';
    END IF;
    EXECUTE replace(definition,anchor,anchor||','||chr(10)||'   '||extra);
END $migration$;
CREATE FUNCTION app.export_controlled_refs(spaces uuid[]) RETURNS TABLE(workspace_id uuid,id uuid,version integer,stamp text)
-- The owner is a non-superuser, non-BYPASSRLS migrator. FORCE RLS on
-- records and its ordinary public read policy still evaluate app.actor().
-- Only this fixed three-identifier projection can read an approved S3 identity.
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
    SELECT r.workspace_id,r.id,r.row_version,a.xmin::text FROM app.export_reference_approvals a
    JOIN app.records r ON r.id=a.record_id AND r.workspace_id=a.workspace_id AND r.created_by=a.owner_id AND r.row_version=a.record_version
    WHERE a.workspace_id=ANY(spaces) AND a.owner_id=app.actor() AND app.member(a.workspace_id)
      AND a.revoked_at IS NULL AND r.sensitivity='S3' AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
$$;
REVOKE ALL ON FUNCTION app.export_controlled_refs(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.export_controlled_refs(uuid[]) TO mwb_app;

-- A publisher or downloader takes the exclusive side only for the selected
-- workspaces. Source writers take the shared side and otherwise remain concurrent.
-- Both locks run to transaction end, so the final DTO and receipt have one
-- authorization point. Polling, sync receipts and unrelated spaces are outside it.
CREATE FUNCTION app.export_scope_key(space uuid) RETURNS bigint
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog AS $$
    SELECT hashtextextended('mwb.data-export.v1/'||space::text,0)
$$;
REVOKE ALL ON FUNCTION app.export_scope_key(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.export_scope_key(uuid) TO mwb_app;
CREATE FUNCTION app.guard_data_export_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE old_space uuid; new_space uuid; space uuid;
BEGIN
    IF TG_TABLE_NAME='workspaces' THEN
        IF TG_OP<>'INSERT' THEN old_space:=OLD.id; END IF;
        IF TG_OP<>'DELETE' THEN new_space:=NEW.id; END IF;
    ELSE
        IF TG_OP<>'INSERT' THEN old_space:=OLD.workspace_id; END IF;
        IF TG_OP<>'DELETE' THEN new_space:=NEW.workspace_id; END IF;
    END IF;
    FOR space IN SELECT DISTINCT s FROM unnest(ARRAY[old_space,new_space]) s WHERE s IS NOT NULL ORDER BY s LOOP
        PERFORM pg_advisory_xact_lock_shared(app.export_scope_key(space));
    END LOOP;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_data_export_source() FROM PUBLIC;
DO $migration$
DECLARE rel text;
BEGIN
    FOREACH rel IN ARRAY ARRAY[
        'workspaces','memberships','export_reference_approvals',
        'records','record_versions','captures','tasks','projects','deadlines','task_focus','task_changes','task_state_changes',
        'event_series','event_occurrences','action_sources','handoffs','handoff_sources',
        'contract_versions','obligations','finance_items',
        'capital_milestones','legal_entries','capital_participants','capital_material_requests','capital_conditions',
        'capital_issues','capital_decisions','obligation_confirmations','professional_state_changes',
        'document_files','document_versions','document_uploads','meeting_notes','meeting_note_versions','meeting_task_sources',
        'learning_records','learning_versions','learning_jobs','learning_proposals','learning_task_sources',
        'data_deletion_tombstones','data_deletion_dependencies','data_deleted_task_sources'
    ] LOOP
        EXECUTE format('CREATE TRIGGER data_export_source_lock BEFORE INSERT OR UPDATE OR DELETE ON app.%I
            FOR EACH ROW EXECUTE FUNCTION app.guard_data_export_source()',rel);
    END LOOP;
END $migration$;
-- Caregiver/actor names, account quarantine and the business timezone are
-- used by the source projections. Protect changes to those inputs as well.
CREATE FUNCTION app.guard_data_export_person() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE person text; space uuid;
BEGIN
    IF TG_TABLE_NAME='user' THEN person:=OLD.id;
    ELSIF TG_OP='INSERT' THEN person:=NEW.user_id;
    ELSE person:=OLD.user_id; END IF;
    FOR space IN SELECT m.workspace_id FROM app.memberships m WHERE m.user_id=person AND m.status='ACTIVE' ORDER BY m.workspace_id LOOP
        PERFORM pg_advisory_xact_lock_shared(app.export_scope_key(space));
    END LOOP;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_data_export_person() FROM PUBLIC;
CREATE TRIGGER data_export_person_lock BEFORE UPDATE OF name,quarantined_at OR DELETE ON authn."user"
    FOR EACH ROW EXECUTE FUNCTION app.guard_data_export_person();
CREATE TRIGGER data_export_timezone_lock BEFORE INSERT OR UPDATE OF timezone OR DELETE ON authn.preferences
    FOR EACH ROW EXECUTE FUNCTION app.guard_data_export_person();

CREATE OR REPLACE VIEW app.data_deletion_export_inputs WITH (security_invoker=true) AS
    SELECT i.workspace_id,i.owner_id,i.object_kind,i.object_id,i.export_id,j.row_version::text AS revision
    FROM app.data_export_inputs i JOIN app.data_exports j ON j.id=i.export_id AND j.owner_id=i.owner_id
    WHERE j.status IN ('QUEUED','RUNNING','COMPLETED') AND j.expires_at>statement_timestamp();
CREATE OR REPLACE FUNCTION app.lock_data_deletion_exports(space uuid,ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    PERFORM pg_advisory_xact_lock_shared(app.export_scope_key(space));
    PERFORM 1 FROM app.data_exports j WHERE j.id=ANY(ids) AND j.owner_id=app.actor() AND space=ANY(j.workspace_ids)
        ORDER BY j.id FOR UPDATE;
END $$;
REVOKE ALL ON FUNCTION app.lock_data_deletion_exports(uuid,uuid[]) FROM PUBLIC,mwb_app,mwb_worker;
CREATE FUNCTION app.invalidate_deleted_exports() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    UPDATE app.data_exports j SET status=CASE WHEN j.status='COMPLETED' THEN 'BLOCKED' ELSE j.status END,
        row_version=j.row_version+1
    WHERE j.status IN ('QUEUED','RUNNING','COMPLETED') AND j.expires_at>statement_timestamp()
      AND EXISTS(SELECT FROM app.data_export_inputs i WHERE i.export_id=j.id AND i.owner_id=NEW.owner_id
        AND i.workspace_id=NEW.workspace_id AND i.object_kind=NEW.object_kind AND i.object_id=NEW.object_id);
    DELETE FROM app.data_export_inputs i WHERE i.workspace_id=NEW.workspace_id AND i.owner_id=NEW.owner_id
        AND i.object_kind=NEW.object_kind AND i.object_id=NEW.object_id;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.invalidate_deleted_exports() FROM PUBLIC;
CREATE TRIGGER invalidate_deleted_exports AFTER INSERT ON app.data_deletion_tombstones
FOR EACH ROW EXECUTE FUNCTION app.invalidate_deleted_exports();
