-- R4 additive manifests/results. No existing records are modified by this migration.
CREATE TABLE app.purge_previews (
 id uuid PRIMARY KEY, actor text NOT NULL, session_hash text NOT NULL,
 context_hash text NOT NULL, mode text NOT NULL CHECK(mode IN('single','selected','scope')),
 manifest jsonb NOT NULL, expires_at timestamptz NOT NULL,
 operation_key text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app.purge_results (
 preview_id uuid NOT NULL REFERENCES app.purge_previews(id), record_id uuid NOT NULL,
 workspace_id uuid NOT NULL, actor text NOT NULL, status text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(preview_id,record_id)
);
CREATE TABLE app.purge_tombstones (
 record_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, actor text NOT NULL,
 preview_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.mwb_purge_anchor (singleton boolean PRIMARY KEY CHECK(singleton), journal_id uuid NOT NULL, journal_seq integer NOT NULL DEFAULT 0);
ALTER TABLE app.purge_previews ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purge_previews FORCE ROW LEVEL SECURITY;
CREATE POLICY purge_previews_actor ON app.purge_previews USING(actor=app.actor()) WITH CHECK(actor=app.actor());
ALTER TABLE app.purge_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purge_results FORCE ROW LEVEL SECURITY;
CREATE POLICY purge_results_actor ON app.purge_results USING(actor=app.actor()) WITH CHECK(actor=app.actor());
ALTER TABLE app.purge_tombstones ENABLE ROW LEVEL SECURITY;
CREATE POLICY purge_tombstones_actor ON app.purge_tombstones FOR SELECT USING(actor=app.actor());
GRANT SELECT,INSERT ON app.purge_previews,app.purge_results TO mwb_app;
GRANT UPDATE(operation_key) ON app.purge_previews TO mwb_app;
GRANT SELECT ON app.purge_tombstones,public.mwb_purge_anchor TO mwb_app;
GRANT UPDATE(journal_seq) ON public.mwb_purge_anchor TO mwb_app;

-- Cascades only cover exclusive note data. No account, workspace or independent object cascade.
-- DDL validation must see every parent row, including private rows. This owner-
-- only exception is inside the migration's exclusive, atomic DDL transaction.
ALTER TABLE app.records NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.record_versions DROP CONSTRAINT record_versions_workspace_id_record_id_fkey,
 ADD FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id) ON DELETE CASCADE;
ALTER TABLE app.change_log DROP CONSTRAINT change_log_workspace_id_record_id_fkey,
 ADD FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id) ON DELETE CASCADE;
ALTER TABLE app.outbox DROP CONSTRAINT outbox_workspace_id_record_id_fkey,
 ADD FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id) ON DELETE CASCADE;
ALTER TABLE app.note_visits DROP CONSTRAINT note_visits_workspace_id_record_id_fkey,
 ADD FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id) ON DELETE CASCADE;
CREATE POLICY records_purge ON app.records FOR DELETE USING(app.member(workspace_id) AND created_by=app.actor() AND record_kind='NOTE' AND trashed_at IS NOT NULL AND quarantined_at IS NULL AND deleted_at IS NULL);
ALTER TABLE app.records FORCE ROW LEVEL SECURITY;

-- No direct DELETE grant to API. Definer has no BYPASSRLS; forced record RLS and
-- explicit creator/state/version checks remain in force. Metadata receipts survive
-- without title/body so retrying an old create cannot create a new object.
CREATE FUNCTION app.purge_note(space uuid,note uuid,version integer,preview uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE candidate app.records; person text:=app.actor();
BEGIN
 IF NOT EXISTS(SELECT 1 FROM app.memberships WHERE workspace_id=space AND user_id=person AND status='ACTIVE' FOR SHARE) THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM app.purge_previews p WHERE p.id=preview AND p.actor=person AND p.operation_key IS NOT NULL
  AND EXISTS(SELECT 1 FROM jsonb_array_elements(p.manifest) m WHERE m->>'id'=note::text AND m->>'workspace_id'=space::text AND (m->>'row_version')::integer=version)) THEN RETURN false; END IF;
 SELECT * INTO candidate FROM app.records WHERE workspace_id=space AND id=note AND created_by=person AND record_kind='NOTE' AND trashed_at IS NOT NULL AND deleted_at IS NULL AND quarantined_at IS NULL AND row_version=version FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM pg_constraint WHERE contype='f' AND confrelid='app.records'::regclass
   AND conrelid NOT IN('app.record_versions'::regclass,'app.change_log'::regclass,'app.outbox'::regclass,'app.note_visits'::regclass)) THEN RAISE EXCEPTION 'UNKNOWN_NOTE_DEPENDENCY'; END IF;
 UPDATE app.operations SET response=jsonb_build_object('id',note,'workspace_id',space,'status','PURGED') WHERE workspace_id=space AND response->>'id'=note::text;
 DELETE FROM app.records WHERE workspace_id=space AND id=note;
 INSERT INTO app.purge_tombstones(record_id,workspace_id,actor,preview_id) VALUES(note,space,person,preview);
 INSERT INTO authn.audit_events(actor,action,object_id) VALUES(person,'NOTE_PERMANENTLY_DELETED',note::text);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION app.purge_note(uuid,uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_note(uuid,uuid,integer,uuid) TO mwb_app;

CREATE FUNCTION app.purge_restore_applied(note uuid,operation uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM app.purge_tombstones WHERE record_id=note AND preview_id=operation)
 $$;
REVOKE ALL ON FUNCTION app.purge_restore_applied(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_restore_applied(uuid,uuid) TO mwb_app;
