-- A normal read has no private cleanup authority. Check that fact once per
-- statement before evaluating the row-specific cleanup policies. The helper
-- reveals only a boolean for this backend/transaction, never a target or mode.
CREATE FUNCTION app.purge_cleanup_context_active() RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM app.purge_internal_authority a
  WHERE a.backend_pid=pg_backend_pid() AND a.transaction_id=txid_current_if_assigned())
$$;
REVOKE ALL ON FUNCTION app.purge_cleanup_context_active() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_cleanup_context_active() TO mwb_app,mwb_worker;

-- CASE keeps the exact check out of the ordinary no-authority path. The
-- existing workspace/target/default-mode checks still decide every granted
-- row while private cleanup is active; no DELETE/UPDATE policy is changed.
DROP POLICY records_cleanup_read ON app.records;
CREATE POLICY records_cleanup_read ON app.records FOR SELECT USING(
 CASE WHEN (SELECT app.purge_cleanup_context_active())
  THEN app.purge_identity_context(workspace_id,id) ELSE false END);

DROP POLICY tasks_cleanup_read ON app.tasks;
CREATE POLICY tasks_cleanup_read ON app.tasks FOR SELECT USING(
 CASE WHEN (SELECT app.purge_cleanup_context_active())
  THEN app.purge_identity_context(workspace_id,project_id) ELSE false END);

DROP POLICY occurrences_cleanup_read ON app.event_occurrences;
CREATE POLICY occurrences_cleanup_read ON app.event_occurrences FOR SELECT USING(
 CASE WHEN (SELECT app.purge_cleanup_context_active())
  THEN app.purge_identity_context(workspace_id,series_id) ELSE false END);
