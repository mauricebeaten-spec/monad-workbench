-- This projection retains the current, authorized private meeting version only.
LOCK TABLE app.memberships,app.meeting_notes,app.meeting_note_versions IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE app.meeting_search_passages (
    workspace_id uuid NOT NULL, owner_id text NOT NULL, source_id uuid NOT NULL REFERENCES app.meeting_notes(id) ON DELETE CASCADE,
    version_id uuid NOT NULL REFERENCES app.meeting_note_versions(id) ON DELETE CASCADE,
    ordinal integer NOT NULL CHECK(ordinal>=0), original text NOT NULL,
    search_keys integer[] GENERATED ALWAYS AS (app.search_passage_keys(workspace_id,owner_id,original)) STORED,
    PRIMARY KEY (workspace_id,owner_id,source_id,ordinal)
);
CREATE INDEX meeting_search_keys_gin ON app.meeting_search_passages USING gin(search_keys);
ALTER TABLE app.meeting_search_passages ENABLE ROW LEVEL SECURITY;
CREATE POLICY private_meeting_passage_read ON app.meeting_search_passages FOR SELECT TO mwb_app
    USING (owner_id=app.actor() AND app.member(workspace_id));
GRANT SELECT ON app.meeting_search_passages TO mwb_app;

CREATE VIEW app.meeting_search_inputs AS
SELECT n.workspace_id,n.owner_id,n.id AS source_id,v.id AS version_id,p.ordinal,p.original
FROM app.meeting_notes n
JOIN app.memberships m ON m.workspace_id=n.workspace_id AND m.user_id=n.owner_id AND m.status='ACTIVE'
JOIN app.meeting_note_versions v ON v.note_id=n.id AND v.workspace_id=n.workspace_id AND v.owner_id=n.owner_id AND v.version_no=n.latest
CROSS JOIN LATERAL (
    SELECT 0 AS ordinal,v.title AS original
    UNION ALL
    SELECT ord::integer,paragraph FROM regexp_split_to_table(v.markdown,E'\\r\\n|\\r|\\n')
        WITH ORDINALITY AS parts(paragraph,ord) WHERE btrim(paragraph)<>''
) p;
REVOKE ALL ON app.meeting_search_inputs FROM PUBLIC,mwb_app,mwb_worker;

CREATE FUNCTION app.refresh_meeting_search(space uuid,principal text,note uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    DELETE FROM app.meeting_search_passages WHERE workspace_id=space AND owner_id=principal AND (note IS NULL OR source_id=note);
    INSERT INTO app.meeting_search_passages(workspace_id,owner_id,source_id,version_id,ordinal,original)
    SELECT workspace_id,owner_id,source_id,version_id,ordinal,original FROM app.meeting_search_inputs
    WHERE workspace_id=space AND owner_id=principal AND (note IS NULL OR source_id=note);
    UPDATE app.document_search_scopes SET generation=gen_random_uuid() WHERE workspace_id=space AND owner_id=principal;
END $$;
REVOKE ALL ON FUNCTION app.refresh_meeting_search(uuid,text,uuid) FROM PUBLIC;

CREATE FUNCTION app.meeting_search_publication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        UPDATE app.document_search_scopes SET generation=gen_random_uuid() WHERE workspace_id=OLD.workspace_id AND owner_id=OLD.owner_id;
    ELSE
        PERFORM app.refresh_meeting_search(NEW.workspace_id,NEW.owner_id,NEW.note_id);
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.meeting_search_publication() FROM PUBLIC;
CREATE TRIGGER meeting_search_version AFTER INSERT ON app.meeting_note_versions FOR EACH ROW EXECUTE FUNCTION app.meeting_search_publication();
CREATE TRIGGER meeting_search_remove AFTER DELETE ON app.meeting_notes FOR EACH ROW EXECUTE FUNCTION app.meeting_search_publication();

CREATE FUNCTION app.meeting_search_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP<>'INSERT' THEN
        IF TG_OP='DELETE' OR (OLD.workspace_id,OLD.user_id) IS DISTINCT FROM (NEW.workspace_id,NEW.user_id) THEN
            DELETE FROM app.meeting_search_passages WHERE workspace_id=OLD.workspace_id AND owner_id=OLD.user_id;
        END IF;
    END IF;
    IF TG_OP<>'DELETE' THEN PERFORM app.refresh_meeting_search(NEW.workspace_id,NEW.user_id,NULL); END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.meeting_search_membership() FROM PUBLIC;
CREATE TRIGGER meeting_search_member AFTER INSERT OR UPDATE OF status,auth_epoch,role,workspace_id,user_id OR DELETE
    ON app.memberships FOR EACH ROW EXECUTE FUNCTION app.meeting_search_membership();
INSERT INTO app.meeting_search_passages(workspace_id,owner_id,source_id,version_id,ordinal,original)
SELECT workspace_id,owner_id,source_id,version_id,ordinal,original FROM app.meeting_search_inputs;

