-- Keep learning search in the same authorized scope, generation and query as the D217 index.
LOCK TABLE app.memberships, app.learning_records, app.learning_versions IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE app.learning_search_passages (
    workspace_id uuid NOT NULL, owner_id text NOT NULL,
    source_id uuid NOT NULL REFERENCES app.learning_records(id) ON DELETE CASCADE,
    version_id uuid NOT NULL REFERENCES app.learning_versions(id) ON DELETE CASCADE,
    ordinal integer NOT NULL CHECK(ordinal>=0), field text NOT NULL, origin text, original text NOT NULL,
    search_keys integer[] GENERATED ALWAYS AS (app.search_passage_keys(workspace_id,owner_id,original)) STORED,
    PRIMARY KEY(workspace_id,owner_id,source_id,ordinal)
);
CREATE INDEX learning_search_keys_gin ON app.learning_search_passages USING gin(search_keys);
CREATE INDEX learning_derived_scope ON app.learning_search_passages(workspace_id,owner_id,version_id,ordinal) WHERE origin='AI_EXTENSION';
ALTER TABLE app.learning_search_passages ENABLE ROW LEVEL SECURITY;
CREATE POLICY learning_search_read ON app.learning_search_passages FOR SELECT TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id) AND (origin<>'AI_EXTENSION' OR EXISTS(
        SELECT 1 FROM app.learning_versions v WHERE v.id=learning_search_passages.version_id AND
            app.learning_paragraph_visible(v.workspace_id,'LEARNING',v.body,learning_search_passages.ordinal))));
GRANT SELECT ON app.learning_search_passages TO mwb_app;

CREATE VIEW app.learning_search_inputs AS
SELECT r.workspace_id,r.owner_id,r.id AS source_id,v.id AS version_id,p.ordinal,p.field,p.origin,p.original
FROM app.learning_records r
JOIN app.learning_versions v ON (v.record_id,v.workspace_id,v.owner_id,v.version_no)=(r.id,r.workspace_id,r.owner_id,r.latest)
JOIN app.memberships m ON (m.workspace_id,m.user_id)=(r.workspace_id,r.owner_id) AND m.status='ACTIVE'
CROSS JOIN LATERAL app.learning_texts(r.kind,v.body) p
WHERE p.original IS NOT NULL AND btrim(p.original)<>'';
REVOKE ALL ON app.learning_search_inputs FROM PUBLIC,mwb_app,mwb_worker;

CREATE FUNCTION app.refresh_learning_search(space uuid,principal text,source uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    DELETE FROM app.learning_search_passages WHERE workspace_id=space AND owner_id=principal AND (source IS NULL OR source_id=source);
    INSERT INTO app.learning_search_passages(workspace_id,owner_id,source_id,version_id,ordinal,field,origin,original)
    SELECT workspace_id,owner_id,source_id,version_id,ordinal,field,origin,original
    FROM app.learning_search_inputs WHERE workspace_id=space AND owner_id=principal AND (source IS NULL OR source_id=source);
    UPDATE app.document_search_scopes SET generation=gen_random_uuid() WHERE workspace_id=space AND owner_id=principal;
END $$;
REVOKE ALL ON FUNCTION app.refresh_learning_search(uuid,text,uuid) FROM PUBLIC;

CREATE FUNCTION app.learning_search_publish() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        UPDATE app.document_search_scopes SET generation=gen_random_uuid() WHERE workspace_id=OLD.workspace_id AND owner_id=OLD.owner_id;
    ELSIF TG_TABLE_NAME='learning_versions' THEN
        PERFORM app.refresh_learning_search(NEW.workspace_id,NEW.owner_id,NEW.record_id);
    ELSE
        PERFORM app.refresh_learning_search(NEW.workspace_id,NEW.owner_id,NEW.id);
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.learning_search_publish() FROM PUBLIC;
CREATE TRIGGER learning_version_search AFTER INSERT ON app.learning_versions FOR EACH ROW EXECUTE FUNCTION app.learning_search_publish();
CREATE TRIGGER learning_head_search AFTER UPDATE OF latest ON app.learning_records FOR EACH ROW
    WHEN(NEW.latest IS DISTINCT FROM OLD.latest) EXECUTE FUNCTION app.learning_search_publish();
CREATE TRIGGER learning_remove_search AFTER DELETE ON app.learning_records FOR EACH ROW EXECUTE FUNCTION app.learning_search_publish();

CREATE FUNCTION app.learning_search_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP<>'INSERT' THEN
        IF TG_OP='DELETE' OR (OLD.workspace_id,OLD.user_id) IS DISTINCT FROM (NEW.workspace_id,NEW.user_id) THEN
            DELETE FROM app.learning_search_passages WHERE workspace_id=OLD.workspace_id AND owner_id=OLD.user_id;
        END IF;
    END IF;
    IF TG_OP<>'DELETE' THEN PERFORM app.refresh_learning_search(NEW.workspace_id,NEW.user_id,NULL); END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app.learning_search_membership() FROM PUBLIC;
CREATE TRIGGER learning_member_search AFTER INSERT OR DELETE OR UPDATE OF status,auth_epoch,role,workspace_id,user_id
    ON app.memberships FOR EACH ROW EXECUTE FUNCTION app.learning_search_membership();
INSERT INTO app.learning_search_passages(workspace_id,owner_id,source_id,version_id,ordinal,field,origin,original)
SELECT workspace_id,owner_id,source_id,version_id,ordinal,field,origin,original FROM app.learning_search_inputs;
