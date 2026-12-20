CREATE SCHEMA IF NOT EXISTS authn;
CREATE SCHEMA IF NOT EXISTS app;
CREATE TABLE authn."user" (
 id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
 "emailVerified" boolean NOT NULL DEFAULT false, image text,
 "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE authn."session" (
 id text PRIMARY KEY, "expiresAt" timestamptz NOT NULL, token text NOT NULL UNIQUE,
 "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
 "ipAddress" text, "userAgent" text, "userId" text NOT NULL REFERENCES authn."user"(id) ON DELETE CASCADE,
 CONSTRAINT hashed_session CHECK (token ~ '^h1:[0-9a-f]{64}$')
);
CREATE INDEX session_user_idx ON authn."session"("userId");
CREATE TABLE authn.account (
 id text PRIMARY KEY, "accountId" text NOT NULL, "providerId" text NOT NULL,
 "userId" text NOT NULL REFERENCES authn."user"(id) ON DELETE CASCADE,
 "accessToken" text, "refreshToken" text, "idToken" text,
 "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, scope text, password text,
 "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
 UNIQUE("providerId","accountId")
);
CREATE INDEX account_user_idx ON authn.account("userId");
CREATE TABLE authn.verification (id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL,
 "expiresAt" timestamptz NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now());
CREATE TABLE authn.bootstrap (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), token_hash text NOT NULL, completed_at timestamptz);
CREATE TABLE authn.recovery_codes (code_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES authn."user"(id), used_at timestamptz);
CREATE TABLE authn.audit_events (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor text, action text NOT NULL, object_id text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE authn.preferences (user_id text PRIMARY KEY REFERENCES authn."user"(id), timezone text NOT NULL DEFAULT 'Asia/Shanghai', timezone_confirmed boolean NOT NULL DEFAULT false, row_version integer NOT NULL DEFAULT 1 CHECK(row_version>0));
CREATE TABLE authn.receipts (actor text NOT NULL, key text NOT NULL, payload_hash text NOT NULL, response jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor,key));

CREATE TABLE app.workspaces (id uuid PRIMARY KEY, type text NOT NULL UNIQUE CHECK(type IN('WORK','GOVERNANCE','NOTES','STUDY')), name text NOT NULL, owner_id text NOT NULL REFERENCES authn."user"(id), row_version integer NOT NULL DEFAULT 1);
CREATE TABLE app.memberships (workspace_id uuid NOT NULL REFERENCES app.workspaces(id), user_id text NOT NULL REFERENCES authn."user"(id), role text NOT NULL CHECK(role IN('OWNER','MEMBER')), status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN('ACTIVE','REVOKED')), auth_epoch integer NOT NULL DEFAULT 1, PRIMARY KEY(workspace_id,user_id));
CREATE INDEX memberships_user_idx ON app.memberships(user_id,workspace_id) WHERE status='ACTIVE';
CREATE TABLE app.workspace_counters (workspace_id uuid PRIMARY KEY REFERENCES app.workspaces(id), next_seq bigint NOT NULL DEFAULT 0);
CREATE TABLE app.records (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES app.workspaces(id), created_by text NOT NULL REFERENCES authn."user"(id),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 240), content text NOT NULL DEFAULT '' CHECK(length(content)<=10000),
 visibility text NOT NULL DEFAULT 'OWNER_ONLY' CHECK(visibility IN('OWNER_ONLY','WORKSPACE_MEMBERS')),
 sensitivity text NOT NULL DEFAULT 'S1' CHECK(sensitivity IN('S0','S1','S2','S3')),
 record_kind text NOT NULL DEFAULT 'NOTE' CHECK(record_kind IN('NOTE','DEMO_HARD_COMMITMENT')),
 is_synthetic boolean NOT NULL DEFAULT true CHECK(is_synthetic), row_version integer NOT NULL DEFAULT 1 CHECK(row_version>=1),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
 UNIQUE(workspace_id,id)
);
CREATE INDEX records_space_idx ON app.records(workspace_id,updated_at DESC) WHERE deleted_at IS NULL;
CREATE TABLE app.record_versions (workspace_id uuid NOT NULL, record_id uuid NOT NULL, row_version integer NOT NULL, title text NOT NULL, content text NOT NULL, actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,record_id,row_version), FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id));
CREATE TABLE app.change_log (workspace_id uuid NOT NULL REFERENCES app.workspaces(id), seq bigint NOT NULL, record_id uuid NOT NULL, row_version integer NOT NULL, visibility text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,seq), FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id));
CREATE TABLE app.outbox (id uuid PRIMARY KEY, workspace_id uuid NOT NULL, record_id uuid NOT NULL, event text NOT NULL, row_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), published_at timestamptz, FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id));
CREATE TABLE app.operations (actor text NOT NULL, operation_id text NOT NULL, payload_hash text NOT NULL, response jsonb NOT NULL, workspace_id uuid NOT NULL REFERENCES app.workspaces(id), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(actor,operation_id));
CREATE TABLE app.invites (id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES app.workspaces(id), token_hash text NOT NULL UNIQUE, created_by text NOT NULL, expires_at timestamptz NOT NULL, accepted_by text, accepted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE app.worker_health (id text PRIMARY KEY, heartbeat_at timestamptz NOT NULL, mode text NOT NULL CHECK(mode='SKELETON_NO_DISPATCH'));

CREATE FUNCTION app.actor() RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('mwb.actor',true),'') $$;
CREATE FUNCTION app.member(space uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT EXISTS(SELECT 1 FROM app.memberships WHERE workspace_id=space AND user_id=app.actor() AND status='ACTIVE') $$;
CREATE FUNCTION app.space_owner(space uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT EXISTS(SELECT 1 FROM app.memberships WHERE workspace_id=space AND user_id=app.actor() AND status='ACTIVE' AND role='OWNER') $$;
REVOKE ALL ON FUNCTION app.member(uuid),app.space_owner(uuid) FROM PUBLIC;

ALTER TABLE app.workspaces ENABLE ROW LEVEL SECURITY;
CREATE POLICY workspaces_read ON app.workspaces FOR SELECT USING(app.member(id));
ALTER TABLE app.memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY membership_read ON app.memberships FOR SELECT USING(user_id=app.actor() OR app.space_owner(workspace_id));
CREATE POLICY membership_update ON app.memberships FOR UPDATE USING(app.space_owner(workspace_id) AND role<>'OWNER') WITH CHECK(app.space_owner(workspace_id) AND role='MEMBER');
ALTER TABLE app.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.records FORCE ROW LEVEL SECURITY;
CREATE POLICY records_read ON app.records FOR SELECT USING(app.member(workspace_id) AND deleted_at IS NULL AND (created_by=app.actor() OR visibility='WORKSPACE_MEMBERS'));
CREATE POLICY records_insert ON app.records FOR INSERT WITH CHECK(app.member(workspace_id) AND created_by=app.actor());
CREATE POLICY records_update ON app.records FOR UPDATE USING(app.member(workspace_id) AND created_by=app.actor()) WITH CHECK(app.member(workspace_id) AND created_by=app.actor());
ALTER TABLE app.workspace_counters ENABLE ROW LEVEL SECURITY;
CREATE POLICY counters ON app.workspace_counters USING(app.member(workspace_id)) WITH CHECK(app.member(workspace_id));
ALTER TABLE app.record_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY versions_read ON app.record_versions FOR SELECT USING(EXISTS(SELECT 1 FROM app.records r WHERE r.id=record_id AND r.workspace_id=record_versions.workspace_id));
CREATE POLICY versions_insert ON app.record_versions FOR INSERT WITH CHECK(actor=app.actor() AND EXISTS(SELECT 1 FROM app.records r WHERE r.id=record_id AND r.workspace_id=record_versions.workspace_id AND r.created_by=app.actor()));
ALTER TABLE app.change_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY changes ON app.change_log USING(EXISTS(SELECT 1 FROM app.records r WHERE r.id=record_id AND r.workspace_id=change_log.workspace_id)) WITH CHECK(app.member(workspace_id));
ALTER TABLE app.outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY outbox_policy ON app.outbox USING(app.member(workspace_id)) WITH CHECK(app.member(workspace_id));
ALTER TABLE app.operations ENABLE ROW LEVEL SECURITY;
CREATE POLICY operations_policy ON app.operations USING(actor=app.actor() AND app.member(workspace_id)) WITH CHECK(actor=app.actor() AND app.member(workspace_id));
ALTER TABLE app.invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY invites_owner ON app.invites USING(app.space_owner(workspace_id)) WITH CHECK(app.space_owner(workspace_id) AND created_by=app.actor());

CREATE FUNCTION app.accept_invite(hash text, expected_workspace uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE item app.invites; person text := app.actor();
BEGIN
 IF person IS NULL THEN RAISE EXCEPTION 'INVITE_INVALID'; END IF;
 SELECT * INTO item FROM app.invites WHERE token_hash=hash FOR UPDATE;
 IF NOT FOUND OR item.accepted_at IS NOT NULL OR item.expires_at<=now() OR item.workspace_id<>expected_workspace THEN RAISE EXCEPTION 'INVITE_INVALID'; END IF;
 RAISE EXCEPTION 'INVITE_INVALID';
END $$;
REVOKE ALL ON FUNCTION app.accept_invite(text,uuid) FROM PUBLIC;

GRANT USAGE ON SCHEMA authn,app TO mwb_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON authn."user",authn."session",authn.account,authn.verification TO mwb_app;
GRANT SELECT,UPDATE ON authn.recovery_codes TO mwb_app;
GRANT SELECT,INSERT,UPDATE ON authn.preferences TO mwb_app;
GRANT SELECT,INSERT ON authn.receipts TO mwb_app;
GRANT SELECT ON authn.bootstrap TO mwb_app;
GRANT INSERT,SELECT ON authn.audit_events TO mwb_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA authn TO mwb_app;
GRANT SELECT ON app.workspaces,app.memberships,app.worker_health TO mwb_app;
GRANT UPDATE(status,auth_epoch) ON app.memberships TO mwb_app;
GRANT SELECT,INSERT,UPDATE ON app.records,app.workspace_counters,app.invites TO mwb_app;
GRANT SELECT,INSERT ON app.record_versions,app.change_log,app.outbox,app.operations TO mwb_app;
GRANT EXECUTE ON FUNCTION app.member(uuid),app.space_owner(uuid),app.accept_invite(text,uuid) TO mwb_app;
GRANT USAGE ON SCHEMA app TO mwb_worker;
GRANT SELECT,INSERT,UPDATE ON app.worker_health TO mwb_worker;
GRANT SELECT ON app.workspaces,app.memberships,app.records TO mwb_worker;
GRANT EXECUTE ON FUNCTION app.member(uuid),app.space_owner(uuid) TO mwb_worker;
