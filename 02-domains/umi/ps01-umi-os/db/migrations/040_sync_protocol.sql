-- P04 additive protocol. Existing business policies, schemas and receipts remain unchanged.
CREATE TABLE app.devices (
 id uuid PRIMARY KEY, user_id text NOT NULL REFERENCES authn."user"(id),
 installation_id uuid NOT NULL, platform text NOT NULL CHECK(platform IN('WEB','ANDROID')),
 device_label text NOT NULL CHECK(length(device_label)<=100), session_binding text,
 capabilities_json jsonb NOT NULL DEFAULT '{}', notification_permission text NOT NULL DEFAULT 'UNKNOWN',
 trusted_s2_titles boolean NOT NULL DEFAULT false, last_seen_at timestamptz NOT NULL DEFAULT now(),
 last_sync_at timestamptz, revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_id,installation_id)
);
CREATE TABLE app.sync_receipts (
 user_id text NOT NULL, device_id uuid NOT NULL REFERENCES app.devices(id), operation_id uuid NOT NULL,
 workspace_id uuid NOT NULL, entity_id uuid NOT NULL, requested_entity_id uuid NOT NULL,
 payload_hash text NOT NULL, result_version integer NOT NULL, operation_type text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,device_id,operation_id)
);
CREATE TABLE app.sync_snapshots (
 id uuid PRIMARY KEY, user_id text NOT NULL, device_id uuid NOT NULL REFERENCES app.devices(id),
 workspace_id uuid NOT NULL, snapshot_cursor bigint NOT NULL, auth_fingerprint text NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app.sync_snapshot_items (
 snapshot_id uuid NOT NULL REFERENCES app.sync_snapshots(id) ON DELETE CASCADE,
 user_id text NOT NULL, workspace_id uuid NOT NULL, entity_id uuid NOT NULL,
 row_version integer NOT NULL, payload jsonb NOT NULL, PRIMARY KEY(snapshot_id,entity_id)
);
CREATE TABLE app.sync_cursors (
 id uuid PRIMARY KEY, user_id text NOT NULL, device_id uuid NOT NULL REFERENCES app.devices(id),
 workspace_id uuid NOT NULL, commit_cursor bigint NOT NULL, auth_fingerprint text NOT NULL,
 issued_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app.sync_known_records (
 user_id text NOT NULL, device_id uuid NOT NULL REFERENCES app.devices(id), workspace_id uuid NOT NULL,
 entity_id uuid NOT NULL, PRIMARY KEY(device_id,workspace_id,entity_id)
);
-- Metadata-only stream: record purge must not erase its deletion notification.
CREATE TABLE app.sync_changes (
 workspace_id uuid NOT NULL, cursor bigint NOT NULL, entity_id uuid NOT NULL,
 row_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,cursor)
);
ALTER TABLE app.sync_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.sync_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY sync_changes_visible ON app.sync_changes FOR SELECT USING(app.member(workspace_id) AND EXISTS(SELECT 1 FROM app.records r WHERE r.id=entity_id AND r.workspace_id=sync_changes.workspace_id));
CREATE POLICY sync_changes_write ON app.sync_changes FOR INSERT WITH CHECK(app.member(workspace_id));
GRANT SELECT,INSERT ON app.sync_changes TO mwb_app;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['devices','sync_receipts','sync_snapshots','sync_snapshot_items','sync_cursors','sync_known_records'] LOOP
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY owner_scope ON app.%I USING(user_id=app.actor()) WITH CHECK(user_id=app.actor())',t);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON app.%I TO mwb_app',t);
 END LOOP;
END $$;
CREATE FUNCTION app.sync_capture_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 INSERT INTO app.sync_changes(workspace_id,cursor,entity_id,row_version) VALUES(NEW.workspace_id,NEW.seq,NEW.record_id,NEW.row_version);
 RETURN NEW;
END $$;
CREATE TRIGGER sync_capture_change AFTER INSERT ON app.change_log FOR EACH ROW EXECUTE FUNCTION app.sync_capture_change();
-- Acquire the existing workspace counter before any record mutation. Its lock
-- lasts through entity/version/change/outbox COMMIT; no sequence is used.
CREATE FUNCTION app.sync_lock_workspace() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM 1 FROM app.workspace_counters WHERE workspace_id=NEW.workspace_id FOR UPDATE;
 RETURN NEW;
END $$;
CREATE TRIGGER sync_lock_workspace BEFORE INSERT OR UPDATE ON app.records FOR EACH ROW EXECUTE FUNCTION app.sync_lock_workspace();

-- Purge all online snapshot content, including other users' copies. Private
-- definer routine has no public execution grant; NEW table policy is scoped to
-- the existing transaction-bound purge authority, never a caller-set flag.
CREATE POLICY snapshot_purge_cleanup ON app.sync_snapshot_items FOR DELETE USING(app.purge_identity_context(workspace_id,entity_id));
CREATE POLICY snapshot_purge_read ON app.sync_snapshot_items FOR SELECT USING(app.purge_identity_context(workspace_id,entity_id));
CREATE FUNCTION app.sync_clean_purged_snapshot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$ BEGIN
 DELETE FROM app.sync_snapshot_items WHERE entity_id=OLD.id AND workspace_id=OLD.workspace_id;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION app.sync_clean_purged_snapshot() FROM PUBLIC;
CREATE TRIGGER sync_clean_purged_snapshot BEFORE DELETE ON app.records FOR EACH ROW EXECUTE FUNCTION app.sync_clean_purged_snapshot();
