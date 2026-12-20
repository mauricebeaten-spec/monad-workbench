-- P04-only storage/health completion; accepted business tables/policies unchanged.
ALTER TABLE app.devices ADD COLUMN os_name text;
ALTER TABLE app.devices ADD COLUMN os_version text;
ALTER TABLE app.devices ADD COLUMN browser_or_webview text;
ALTER TABLE app.devices ADD COLUMN app_build text;
ALTER TABLE app.devices ADD CONSTRAINT device_metadata_lengths CHECK(
 length(os_name)<=80 AND length(os_version)<=80 AND
 length(browser_or_webview)<=512 AND length(app_build)<=80);

-- Purge/revocation never needs to scan unrelated snapshot payloads.
CREATE INDEX sync_snapshot_entity_cleanup ON app.sync_snapshot_items(entity_id,workspace_id);

-- Only the fixed worker routine can prune expired protocol storage. Runtime
-- application roles cannot assume the owner or invoke this maintenance function.
CREATE POLICY snapshot_retention_read ON app.sync_snapshots FOR SELECT
 USING(current_user=(SELECT tableowner FROM pg_tables WHERE schemaname='app' AND tablename='sync_snapshots'));
CREATE POLICY snapshot_retention_delete ON app.sync_snapshots FOR DELETE
 USING(expires_at<=now() AND current_user=(SELECT tableowner FROM pg_tables WHERE schemaname='app' AND tablename='sync_snapshots'));
CREATE POLICY cursor_retention_read ON app.sync_cursors FOR SELECT
 USING(current_user=(SELECT tableowner FROM pg_tables WHERE schemaname='app' AND tablename='sync_cursors'));
CREATE POLICY cursor_retention_delete ON app.sync_cursors FOR DELETE
 USING(issued_at<now()-interval '90 days' AND current_user=(SELECT tableowner FROM pg_tables WHERE schemaname='app' AND tablename='sync_cursors'));
CREATE FUNCTION app.sync_prune_expired() RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
 DECLARE snapshots integer; cursors integer;
 BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('mwb-sync-retention',0)) THEN RETURN '{"busy":true}'::jsonb; END IF;
  WITH expired AS (SELECT id FROM app.sync_snapshots WHERE expires_at<=now() ORDER BY expires_at LIMIT 5)
  DELETE FROM app.sync_snapshots WHERE id IN(SELECT id FROM expired) AND expires_at<=now();
  GET DIAGNOSTICS snapshots=ROW_COUNT;
  WITH expired AS (SELECT id FROM app.sync_cursors WHERE issued_at<now()-interval '90 days' ORDER BY issued_at LIMIT 5000)
  DELETE FROM app.sync_cursors WHERE id IN(SELECT id FROM expired) AND issued_at<now()-interval '90 days';
  GET DIAGNOSTICS cursors=ROW_COUNT;
  RETURN jsonb_build_object('snapshots',snapshots,'cursors',cursors);
 END $$;
REVOKE ALL ON FUNCTION app.sync_prune_expired() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sync_prune_expired() TO mwb_worker;
