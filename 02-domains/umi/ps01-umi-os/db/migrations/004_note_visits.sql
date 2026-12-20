-- R3 additive metadata. Opening a note does not create a content version,
-- alter updated_at, publish an outbox event, or change the note lifecycle.
CREATE TABLE app.note_visits (
 user_id text NOT NULL,
 workspace_id uuid NOT NULL,
 record_id uuid NOT NULL,
 last_opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(user_id,workspace_id,record_id),
 FOREIGN KEY(workspace_id,user_id) REFERENCES app.memberships(workspace_id,user_id),
 FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id)
);
CREATE INDEX note_visits_recent ON app.note_visits(user_id,last_opened_at DESC,record_id DESC);
CREATE INDEX records_created_page ON app.records(created_at DESC,id DESC)
 WHERE record_kind='NOTE' AND deleted_at IS NULL AND trashed_at IS NULL AND quarantined_at IS NULL;
CREATE INDEX records_title_page ON app.records(title COLLATE "C",id)
 WHERE record_kind='NOTE' AND deleted_at IS NULL AND trashed_at IS NULL AND quarantined_at IS NULL;
ALTER TABLE app.note_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.note_visits FORCE ROW LEVEL SECURITY;
CREATE POLICY note_visits_own_active ON app.note_visits
 USING(user_id=app.actor() AND app.member(workspace_id) AND EXISTS(
  SELECT 1 FROM app.records r WHERE r.workspace_id=note_visits.workspace_id AND r.id=note_visits.record_id
  AND r.record_kind='NOTE' AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL))
 WITH CHECK(user_id=app.actor() AND app.member(workspace_id) AND EXISTS(
  SELECT 1 FROM app.records r WHERE r.workspace_id=note_visits.workspace_id AND r.id=note_visits.record_id
  AND r.record_kind='NOTE' AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL));
GRANT SELECT,INSERT ON app.note_visits TO mwb_app;
GRANT UPDATE(last_opened_at) ON app.note_visits TO mwb_app;

-- Ordinary creators cannot enumerate memberships. This constrained aggregate
-- returns only a count for the caller's own accessible active note, with no
-- member identities and no expansion of the membership_read policy.
CREATE FUNCTION app.note_shared_member_count(space uuid,note uuid) RETURNS integer
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN r.visibility='WORKSPACE_MEMBERS' THEN (
  SELECT count(*)::integer FROM app.memberships m JOIN authn."user" u ON u.id=m.user_id
  WHERE m.workspace_id=r.workspace_id AND m.status='ACTIVE' AND m.user_id<>r.created_by
  AND u.quarantined_at IS NULL
 ) ELSE 0 END
 FROM app.records r
 WHERE r.workspace_id=space AND r.id=note AND r.created_by=app.actor()
 AND app.member(space) AND r.record_kind='NOTE' AND r.trashed_at IS NULL
 AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
 AND EXISTS(SELECT 1 FROM authn."user" u WHERE u.id=app.actor() AND u.quarantined_at IS NULL)
$$;
REVOKE ALL ON FUNCTION app.note_shared_member_count(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.note_shared_member_count(uuid,uuid) TO mwb_app;
