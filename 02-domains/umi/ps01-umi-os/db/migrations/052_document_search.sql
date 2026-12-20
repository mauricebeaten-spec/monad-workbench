-- Install and backfill atomically with respect to document publication and membership changes.
LOCK TABLE app.memberships, app.document_files, app.document_versions, app.document_uploads IN SHARE ROW EXCLUSIVE MODE;

CREATE FUNCTION app.search_fold(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog AS $$
    SELECT translate(value,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz')
$$;
CREATE FUNCTION app.search_scope_key(space uuid, principal text, gram text) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog AS $$
    SELECT hashtext(space::text || '/' || octet_length(principal)::text || ':' || principal || '/' || gram)
$$;
CREATE FUNCTION app.search_passage_keys(space uuid, principal text, value text) RETURNS integer[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog AS $$
    WITH chars AS (
        SELECT ch, lead(ch) OVER (ORDER BY ord) AS following
        FROM unnest(string_to_array(app.search_fold(value),NULL)) WITH ORDINALITY AS letters(ch,ord)
    )
    SELECT ARRAY(SELECT DISTINCT app.search_scope_key(space,principal,g)
        FROM chars CROSS JOIN LATERAL (VALUES (ch),(ch||following)) AS grams(g) WHERE g IS NOT NULL)
$$;

CREATE TABLE app.document_search_scopes (
    workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
    owner_id text NOT NULL REFERENCES authn."user"(id) ON DELETE CASCADE,
    generation uuid NOT NULL DEFAULT gen_random_uuid(),
    PRIMARY KEY(workspace_id,owner_id)
);
CREATE TABLE app.document_search_passages (
    workspace_id uuid NOT NULL, owner_id text NOT NULL, source_id uuid NOT NULL,
    version_id uuid NOT NULL REFERENCES app.document_versions(id) ON DELETE CASCADE,
    ordinal integer NOT NULL, page_basis text NOT NULL, page_no integer, position jsonb, original text NOT NULL,
    search_keys integer[] GENERATED ALWAYS AS (app.search_passage_keys(workspace_id,owner_id,original)) STORED,
    PRIMARY KEY(workspace_id,owner_id,source_id,ordinal),
    FOREIGN KEY(workspace_id,source_id,owner_id) REFERENCES app.document_files(workspace_id,id,owner_id) ON DELETE CASCADE
);
CREATE INDEX document_search_keys_gin ON app.document_search_passages USING gin(search_keys);
ALTER TABLE app.document_search_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.document_search_passages ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_scope_read ON app.document_search_scopes FOR SELECT TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY own_passage_read ON app.document_search_passages FOR SELECT TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id));
GRANT SELECT ON app.document_search_scopes,app.document_search_passages TO mwb_app;

-- Private migration/trigger projection. The runtime role cannot read this view.
CREATE VIEW app.document_search_inputs AS
SELECT d.workspace_id,d.owner_id,d.id AS source_id,v.id AS version_id,
       part.ordinal,v.extracted->>'page_basis' AS page_basis,part.page_no,part.position,part.original
FROM app.document_files d
JOIN app.memberships m ON m.workspace_id=d.workspace_id AND m.user_id=d.owner_id AND m.status='ACTIVE'
JOIN app.document_versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id AND v.owner_id=d.owner_id AND v.version_no=d.latest
JOIN app.document_uploads u ON u.id=v.id AND u.completed
CROSS JOIN LATERAL (
    SELECT 0 AS ordinal,NULL::integer AS page_no,NULL::jsonb AS position,u.filename AS original
    UNION ALL SELECT -1,NULL,NULL,u.source_label WHERE u.source_label<>u.filename
    UNION ALL
    SELECT ord::integer,(fragment->>'page')::int,fragment->'location',fragment->>'text'
    FROM jsonb_array_elements(v.extracted->'fragments') WITH ORDINALITY AS parts(fragment,ord)
    WHERE v.extracted->>'status'='TEXT'
) part;
REVOKE ALL ON app.document_search_inputs FROM PUBLIC,mwb_app,mwb_worker;

CREATE FUNCTION app.refresh_document_search(space uuid, principal text, doc uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    DELETE FROM app.document_search_passages
    WHERE workspace_id=space AND owner_id=principal AND (doc IS NULL OR source_id=doc);
    INSERT INTO app.document_search_passages(workspace_id,owner_id,source_id,version_id,ordinal,page_basis,page_no,position,original)
    SELECT workspace_id,owner_id,source_id,version_id,ordinal,page_basis,page_no,position,original
    FROM app.document_search_inputs
    WHERE workspace_id=space AND owner_id=principal AND (doc IS NULL OR source_id=doc);
    INSERT INTO app.document_search_scopes(workspace_id,owner_id) VALUES(space,principal)
    ON CONFLICT (workspace_id,owner_id) DO UPDATE SET generation=gen_random_uuid();
END
$$;
REVOKE ALL ON FUNCTION app.refresh_document_search(uuid,text,uuid) FROM PUBLIC;
CREATE FUNCTION app.document_search_publication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    PERFORM app.refresh_document_search(NEW.workspace_id,NEW.owner_id,NEW.document_id);
    RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.document_search_publication() FROM PUBLIC;
CREATE TRIGGER document_upload_search AFTER UPDATE OF completed ON app.document_uploads
FOR EACH ROW WHEN (OLD.completed IS DISTINCT FROM NEW.completed)
EXECUTE FUNCTION app.document_search_publication();

CREATE FUNCTION app.document_search_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        IF TG_OP='DELETE' OR (OLD.workspace_id,OLD.user_id) IS DISTINCT FROM (NEW.workspace_id,NEW.user_id) THEN
            DELETE FROM app.document_search_passages WHERE workspace_id=OLD.workspace_id AND owner_id=OLD.user_id;
            DELETE FROM app.document_search_scopes WHERE workspace_id=OLD.workspace_id AND owner_id=OLD.user_id;
        END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM app.refresh_document_search(NEW.workspace_id,NEW.user_id,NULL);
    END IF;
    RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION app.document_search_membership() FROM PUBLIC;
CREATE TRIGGER document_member_search AFTER INSERT OR UPDATE OF status,auth_epoch,role,workspace_id,user_id OR DELETE
ON app.memberships FOR EACH ROW EXECUTE FUNCTION app.document_search_membership();

INSERT INTO app.document_search_scopes(workspace_id,owner_id)
SELECT workspace_id,user_id FROM app.memberships WHERE status='ACTIVE';
INSERT INTO app.document_search_passages(workspace_id,owner_id,source_id,version_id,ordinal,page_basis,page_no,position,original)
SELECT workspace_id,owner_id,source_id,version_id,ordinal,page_basis,page_no,position,original FROM app.document_search_inputs;
