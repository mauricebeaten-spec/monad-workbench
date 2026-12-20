-- A creator needs the reader count when sharing/trashing their own action, but
-- ordinary membership RLS deliberately does not enumerate other members.
-- This aggregate mirrors the Note boundary without returning member identities.
CREATE FUNCTION app.action_shared_member_count(space uuid,target uuid) RETURNS integer
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN r.visibility='WORKSPACE_MEMBERS' THEN (
  SELECT count(*)::integer FROM app.memberships m JOIN authn."user" u ON u.id=m.user_id
  WHERE m.workspace_id=r.workspace_id AND m.status='ACTIVE' AND m.user_id<>r.created_by
  AND u.quarantined_at IS NULL
 ) ELSE 0 END
 FROM app.records r
 WHERE r.workspace_id=space AND r.id=target AND r.created_by=app.actor()
 AND app.member(space) AND r.record_kind IN('NOTE','CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT')
 AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
 AND EXISTS(SELECT 1 FROM authn."user" u WHERE u.id=app.actor() AND u.quarantined_at IS NULL)
 AND (r.record_kind<>'EVENT_OCCURRENCE' OR EXISTS(
  SELECT 1 FROM app.event_occurrences e JOIN app.records p ON p.id=e.series_id AND p.workspace_id=e.workspace_id
  WHERE e.id=r.id AND e.workspace_id=r.workspace_id AND NOT e.retired_generation
  AND p.trashed_at IS NULL AND p.deleted_at IS NULL AND p.quarantined_at IS NULL
 ))
$$;
REVOKE ALL ON FUNCTION app.action_shared_member_count(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.action_shared_member_count(uuid,uuid) TO mwb_app;
