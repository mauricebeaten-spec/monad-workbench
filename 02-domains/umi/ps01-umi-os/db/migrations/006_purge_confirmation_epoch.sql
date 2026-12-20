ALTER TABLE app.purge_previews ADD COLUMN cancelled_at timestamptz;
GRANT UPDATE(cancelled_at) ON app.purge_previews TO mwb_app;
-- Preserve the reviewed cleanup function; a wrapper checks authorization epoch.
ALTER FUNCTION app.purge_note(uuid,uuid,integer,uuid) RENAME TO purge_note_content;
REVOKE ALL ON FUNCTION app.purge_note_content(uuid,uuid,integer,uuid) FROM mwb_app;
CREATE FUNCTION app.purge_note(space uuid,note uuid,version integer,preview uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE epoch integer; snapshot app.purge_previews;
BEGIN
 SELECT auth_epoch INTO epoch FROM app.memberships WHERE workspace_id=space AND user_id=app.actor() AND status='ACTIVE' FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO snapshot FROM app.purge_previews WHERE id=preview AND actor=app.actor() AND cancelled_at IS NULL;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(snapshot.manifest) m
  WHERE m->>'id'=note::text AND (m->>'auth_epoch')::integer=epoch) THEN RETURN false; END IF;
 RETURN app.purge_note_content(space,note,version,preview);
END $$;
REVOKE ALL ON FUNCTION app.purge_note(uuid,uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_note(uuid,uuid,integer,uuid) TO mwb_app;
