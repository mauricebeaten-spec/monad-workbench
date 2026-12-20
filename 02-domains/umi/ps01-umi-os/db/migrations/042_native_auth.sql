CREATE TABLE app.native_auth_grants(
 code_hash text PRIMARY KEY,user_id text NOT NULL,browser_session_id text NOT NULL,
 installation_id uuid NOT NULL,challenge text NOT NULL,expires_at timestamptz NOT NULL DEFAULT now()+interval '90 seconds',consumed_at timestamptz
);
CREATE TABLE app.native_sessions(
 session_id text PRIMARY KEY,user_id text NOT NULL,device_id uuid NOT NULL REFERENCES app.devices(id),created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.native_auth_grants ENABLE ROW LEVEL SECURITY;ALTER TABLE app.native_auth_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE app.native_sessions ENABLE ROW LEVEL SECURITY;ALTER TABLE app.native_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY native_grant_owner ON app.native_auth_grants USING(user_id=app.actor()) WITH CHECK(user_id=app.actor());
CREATE POLICY native_session_owner ON app.native_sessions USING(user_id=app.actor()) WITH CHECK(user_id=app.actor());
CREATE POLICY native_grant_exchange ON app.native_auth_grants USING(current_user=(SELECT tableowner FROM pg_tables WHERE schemaname='app' AND tablename='native_auth_grants'));
GRANT SELECT,INSERT,UPDATE,DELETE ON app.native_auth_grants,app.native_sessions TO mwb_app;
CREATE FUNCTION app.consume_native_grant(code text,proof text) RETURNS TABLE(user_id text,installation_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE g record;BEGIN
 SELECT * INTO g FROM app.native_auth_grants WHERE code_hash=code AND challenge=proof AND consumed_at IS NULL AND expires_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN;END IF;
 IF NOT EXISTS(SELECT 1 FROM authn.session WHERE id=g.browser_session_id AND "userId"=g.user_id AND "expiresAt">now()) OR NOT EXISTS(SELECT 1 FROM authn."user" WHERE id=g.user_id AND quarantined_at IS NULL) THEN RETURN;END IF;
 UPDATE app.native_auth_grants SET consumed_at=now() WHERE code_hash=code;
 RETURN QUERY SELECT g.user_id::text,g.installation_id::uuid;
END $$;
REVOKE ALL ON FUNCTION app.consume_native_grant(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.consume_native_grant(text,text) TO mwb_app;
