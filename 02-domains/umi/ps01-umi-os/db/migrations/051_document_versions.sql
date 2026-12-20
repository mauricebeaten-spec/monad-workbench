-- P05 local document candidate. A version is the immutable change history.
CREATE TABLE app.document_files (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES app.workspaces(id),
 owner_id text NOT NULL REFERENCES authn."user"(id), latest integer NOT NULL CHECK(latest>0),
 UNIQUE (workspace_id,id,owner_id)
);
CREATE TABLE app.document_uploads (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES app.workspaces(id), owner_id text NOT NULL REFERENCES authn."user"(id),
 document_id uuid NOT NULL, base_version integer NOT NULL CHECK(base_version>=0),
 init_key uuid NOT NULL, request_hash text NOT NULL, finish_key uuid,
 filename text NOT NULL, mime text NOT NULL, size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 1 AND 52428800),
 sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'), sensitivity text NOT NULL CHECK(sensitivity IN('S0','S1','S2')),
 source_label text NOT NULL, expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes',
 completed boolean NOT NULL DEFAULT false, UNIQUE(owner_id,init_key), UNIQUE(owner_id,finish_key),
 UNIQUE(workspace_id,id,owner_id,document_id)
);
CREATE TABLE app.document_versions (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL, document_id uuid NOT NULL, owner_id text NOT NULL,
 version_no integer NOT NULL CHECK(version_no>0), extracted jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(workspace_id,document_id,version_no),
 FOREIGN KEY(workspace_id,id,owner_id,document_id) REFERENCES app.document_uploads(workspace_id,id,owner_id,document_id),
 FOREIGN KEY(workspace_id,document_id,owner_id) REFERENCES app.document_files(workspace_id,id,owner_id)
);
-- P04's generic queues have obligatory foreign keys to app.records. Keep document events local.
CREATE TABLE app.document_outbox (
 version_id uuid PRIMARY KEY REFERENCES app.document_versions(id), workspace_id uuid NOT NULL REFERENCES app.workspaces(id),
 owner_id text NOT NULL REFERENCES authn."user"(id), event text NOT NULL CHECK(event='DOCUMENT_VERSION_ADDED'),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX document_versions_workspace_idx ON app.document_versions(workspace_id,owner_id,created_at DESC);
ALTER TABLE app.document_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.document_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.document_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY document_owner ON app.document_files USING(owner_id=app.actor() AND app.member(workspace_id))
 WITH CHECK(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY upload_owner ON app.document_uploads USING(owner_id=app.actor() AND app.member(workspace_id))
 WITH CHECK(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY version_owner ON app.document_versions USING(owner_id=app.actor() AND app.member(workspace_id))
 WITH CHECK(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY document_event_owner ON app.document_outbox USING(owner_id=app.actor() AND app.member(workspace_id))
 WITH CHECK(owner_id=app.actor() AND app.member(workspace_id) AND EXISTS(
  SELECT 1 FROM app.document_versions v WHERE v.id=version_id AND v.workspace_id=document_outbox.workspace_id AND v.owner_id=document_outbox.owner_id));
CREATE FUNCTION app.document_lock_member(space uuid) RETURNS boolean
 LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM app.memberships WHERE workspace_id=space AND user_id=app.actor() AND status='ACTIVE' FOR SHARE)
$$;
REVOKE ALL ON FUNCTION app.document_lock_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.document_lock_member(uuid) TO mwb_app;
GRANT SELECT,INSERT,UPDATE(latest) ON app.document_files TO mwb_app;
GRANT SELECT,INSERT(id,workspace_id,owner_id,document_id,base_version,init_key,request_hash,filename,mime,size_bytes,sha256,sensitivity,source_label),
 UPDATE(completed,finish_key) ON app.document_uploads TO mwb_app;
GRANT SELECT,INSERT ON app.document_versions,app.document_outbox TO mwb_app;
