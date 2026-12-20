-- Preserve the same membership/private/trash boundary, but compute the current
-- actor's readable space set once per SQL statement rather than per candidate.
-- This is an initplan, not a process/session cache: revocation is observed by
-- the next READ COMMITTED statement. No other actor or membership can be queried.
CREATE FUNCTION app.readable_workspace_ids() RETURNS uuid[]
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT COALESCE(array_agg(m.workspace_id),'{}'::uuid[])
 FROM app.memberships m JOIN authn."user" u ON u.id=m.user_id
 WHERE m.user_id=app.actor() AND m.status='ACTIVE' AND u.quarantined_at IS NULL
$$;
REVOKE ALL ON FUNCTION app.readable_workspace_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.readable_workspace_ids() TO mwb_app,mwb_worker;
DROP POLICY records_read ON app.records;
CREATE POLICY records_read ON app.records FOR SELECT USING(
 workspace_id=ANY((SELECT app.readable_workspace_ids())::uuid[])
 AND deleted_at IS NULL AND quarantined_at IS NULL
 AND (created_by=app.actor() OR (trashed_at IS NULL AND visibility='WORKSPACE_MEMBERS')));
