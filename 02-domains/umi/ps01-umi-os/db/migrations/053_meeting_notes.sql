-- The ordinary note and sync writers have no privileges on meeting history.
CREATE TABLE app.meeting_notes (
    id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES app.workspaces(id),
    owner_id text NOT NULL REFERENCES authn."user"(id),
    latest integer NOT NULL CHECK(latest > 0), title text NOT NULL CHECK(length(btrim(title))>0 AND length(title)<=240),
    project_id uuid, order_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(workspace_id,id,owner_id),
    FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id) ON DELETE SET NULL(project_id)
);
CREATE INDEX meeting_project_order ON app.meeting_notes(workspace_id,owner_id,project_id,order_at DESC,created_at DESC,id DESC);
CREATE INDEX meeting_list_order ON app.meeting_notes(workspace_id,owner_id,order_at DESC,created_at DESC,id DESC);
CREATE TABLE app.meeting_note_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), note_id uuid NOT NULL, workspace_id uuid NOT NULL, owner_id text NOT NULL,
    version_no integer NOT NULL CHECK(version_no > 0),
    title text NOT NULL CHECK(length(btrim(title))>0 AND length(title)<=240),
    markdown text NOT NULL CHECK(length(markdown) <= 200000),
    goal text NOT NULL CHECK(length(btrim(goal))>0 AND length(goal)<=10000),
    time_value jsonb NOT NULL, participants jsonb NOT NULL CHECK(jsonb_typeof(participants)='array'),
    -- These are immutable observations made when the project and materials were authorized.
    project_id uuid, source_refs jsonb NOT NULL CHECK(jsonb_typeof(source_refs)='array'),
    operation_key uuid NOT NULL, request_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(note_id,version_no), UNIQUE(workspace_id,note_id,owner_id,version_no), UNIQUE(owner_id,operation_key),
    FOREIGN KEY(workspace_id,note_id,owner_id) REFERENCES app.meeting_notes(workspace_id,id,owner_id) ON DELETE CASCADE
);
-- Version rows are the change log. Events carry only identity and version.
CREATE TABLE app.meeting_note_outbox (
    version_id uuid PRIMARY KEY REFERENCES app.meeting_note_versions(id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL, owner_id text NOT NULL, note_id uuid NOT NULL, version_no integer NOT NULL,
    event text NOT NULL CHECK(event='MEETING_NOTE_SAVED'), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(workspace_id,note_id,owner_id,version_no)
        REFERENCES app.meeting_note_versions(workspace_id,note_id,owner_id,version_no) ON DELETE CASCADE
);
ALTER TABLE app.meeting_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.meeting_note_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.meeting_note_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY private_meeting_read ON app.meeting_notes FOR SELECT TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY private_meeting_version_read ON app.meeting_note_versions FOR SELECT TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY private_meeting_event_read ON app.meeting_note_outbox FOR SELECT TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id));
GRANT SELECT ON app.meeting_notes,app.meeting_note_versions,app.meeting_note_outbox TO mwb_app;

CREATE FUNCTION app.meeting_lock_note(space uuid, note uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF NOT app.document_lock_member(space) THEN RETURN false; END IF;
    PERFORM 1 FROM app.meeting_notes n WHERE n.id=note AND n.workspace_id=space AND n.owner_id=app.actor() FOR UPDATE;
    RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION app.meeting_lock_note(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.meeting_lock_note(uuid,uuid) TO mwb_app;

-- PostgreSQL applies UPDATE policies to SELECT FOR SHARE. Permit the migration
-- owner to lock exactly the already-readable shared project while linking it.
-- Neither policy grants the runtime role a write or satisfies a write's CHECK.
DO $$
BEGIN
    EXECUTE format($policy$CREATE POLICY meeting_shared_record_lock ON app.records FOR UPDATE TO %I
        USING (id::text=current_setting('mwb.meeting_project_lock',true) AND record_kind='PROJECT'
          AND visibility='WORKSPACE_MEMBERS' AND sensitivity<>'S3' AND app.member(workspace_id)
          AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL)
        WITH CHECK (false)$policy$,current_user);
    EXECUTE format($policy$CREATE POLICY meeting_shared_project_lock ON app.projects FOR UPDATE TO %I
        USING (id::text=current_setting('mwb.meeting_project_lock',true) AND status IN ('ACTIVE','HOLD')
          AND app.member(workspace_id) AND EXISTS(SELECT 1 FROM app.records r WHERE r.workspace_id=projects.workspace_id
              AND r.id=projects.id AND r.visibility='WORKSPACE_MEMBERS' AND r.sensitivity<>'S3'
              AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL))
        WITH CHECK (false)$policy$,current_user);
END $$;

CREATE VIEW app.meeting_eligible_projects WITH (security_invoker=true) AS
    SELECT p.id,p.workspace_id FROM app.projects p
    JOIN app.records r ON r.id=p.id AND r.workspace_id=p.workspace_id
    WHERE app.member(p.workspace_id) AND p.status IN ('ACTIVE','HOLD') AND r.sensitivity<>'S3'
      AND (r.created_by=app.actor() OR r.visibility='WORKSPACE_MEMBERS')
      AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL;
REVOKE ALL ON app.meeting_eligible_projects FROM PUBLIC;
GRANT SELECT ON app.meeting_eligible_projects TO mwb_app;

CREATE FUNCTION app.meeting_hold_project_rows(space uuid,project uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE held boolean;
BEGIN
    IF NOT app.document_lock_member(space) THEN RETURN false; END IF;
    PERFORM set_config('mwb.meeting_project_lock',project::text,true);
    PERFORM 1 FROM app.meeting_eligible_projects p WHERE p.workspace_id=space AND p.id=project FOR SHARE;
    held:=FOUND;
    PERFORM set_config('mwb.meeting_project_lock','',true);
    RETURN held;
END $$;
REVOKE ALL ON FUNCTION app.meeting_hold_project_rows(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.meeting_hold_project_rows(uuid,uuid) TO mwb_app;

CREATE FUNCTION app.meeting_lock_project(space uuid,project uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
    IF NOT EXISTS(SELECT 1 FROM app.meeting_eligible_projects p WHERE p.workspace_id=space AND p.id=project)
    THEN RETURN false; END IF;
    RETURN app.meeting_hold_project_rows(space,project);
END $$;
REVOKE ALL ON FUNCTION app.meeting_lock_project(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.meeting_lock_project(uuid,uuid) TO mwb_app;

-- Validate the immutable D216 version, even after a newer version has been published.
-- PostgreSQL substring and char_length count Unicode code points, as does D217.
CREATE FUNCTION app.meeting_valid_material(space uuid, ref jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE
    loc text:=ref->>'locator'; supplied text:=ref->>'excerpt_hash'; loc_parts text[]; span text[];
    base text; original text; first_char integer; end_char integer; doc record;
BEGIN
    IF jsonb_typeof(ref) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF NOT (ref ?& ARRAY['source_id','source_version','locator']) OR
       (ref-ARRAY['source_id','source_version','locator','excerpt_hash'])<>'{}'::jsonb OR
       jsonb_typeof(ref->'source_id')<>'string' OR jsonb_typeof(ref->'source_version')<>'string' OR
       jsonb_typeof(ref->'locator')<>'string' OR
       (ref->>'source_id')!~*'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' OR
       (ref->>'source_version')!~'^[1-9][0-9]{0,9}$' OR
       (ref ? 'excerpt_hash' AND (jsonb_typeof(ref->'excerpt_hash')<>'string' OR supplied!~'^[0-9a-f]{64}$'))
    THEN RETURN false; END IF;
    SELECT v.extracted,u.filename,u.source_label INTO doc FROM app.document_versions v
    JOIN app.document_uploads u ON u.id=v.id AND u.workspace_id=v.workspace_id AND u.owner_id=v.owner_id AND u.completed
    WHERE v.workspace_id=space AND v.owner_id=app.actor() AND app.member(space)
      AND v.document_id=(ref->>'source_id')::uuid AND v.version_no::text=ref->>'source_version';
    IF NOT FOUND THEN RETURN false; END IF;
    IF loc IN ('filename','source_label') THEN
        original:=CASE loc WHEN 'filename' THEN doc.filename ELSE doc.source_label END;
        RETURN original<>'' AND (supplied IS NULL OR supplied=encode(sha256(convert_to(original,'UTF8')),'hex'));
    END IF;
    IF supplied IS NULL OR doc.extracted->>'status'<>'TEXT' THEN RETURN false; END IF;
    span:=regexp_match(loc,'/chars/(0|[1-9][0-9]{0,8})-(0|[1-9][0-9]{0,8})$');
    base:=CASE WHEN span IS NULL THEN loc ELSE left(loc,strpos(loc,'/chars/')-1) END;
    IF doc.extracted->>'page_basis'='PDF_PHYSICAL' THEN
        loc_parts:=regexp_match(base,'^pdf/page/([1-9][0-9]{0,8})/item/([1-9][0-9]{0,8})$');
        IF loc_parts IS NULL THEN RETURN false; END IF;
        SELECT f->>'text' INTO original FROM jsonb_array_elements(doc.extracted->'fragments') AS parts(f)
        WHERE f->>'page'=loc_parts[1] AND f->'location'->>'item'=loc_parts[2];
    ELSIF doc.extracted->>'page_basis'='OOXML_EXPLICIT_BREAKS' THEN
        loc_parts:=regexp_match(base,'^word/document[.]xml/paragraph/([1-9][0-9]{0,8})/break-group/([1-9][0-9]{0,8})$');
        IF loc_parts IS NULL THEN RETURN false; END IF;
        SELECT f->>'text' INTO original FROM jsonb_array_elements(doc.extracted->'fragments') AS parts(f)
        WHERE f->'location'->>'part'='word/document.xml' AND f->'location'->>'paragraph'=loc_parts[1] AND f->>'page'=loc_parts[2];
    ELSE RETURN false;
    END IF;
    IF original IS NULL THEN RETURN false; END IF;
    IF span IS NOT NULL THEN
        IF loc<>base||'/chars/'||span[1]||'-'||span[2] THEN RETURN false; END IF;
        first_char:=span[1]::integer; end_char:=span[2]::integer;
        IF end_char<=first_char OR end_char>char_length(original) THEN RETURN false; END IF;
        original:=substring(original FROM first_char+1 FOR end_char-first_char);
    END IF;
    RETURN supplied=encode(sha256(convert_to(original,'UTF8')),'hex');
END $$;
REVOKE ALL ON FUNCTION app.meeting_valid_material(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.meeting_valid_material(uuid,jsonb) TO mwb_app;

-- An explicit instant disambiguates a fall-back clock time. A nonexistent local
-- time, different instant, or invented instant on a date-only value cannot pass.
CREATE FUNCTION app.meeting_valid_time(val jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE kind text:=val->>'kind'; tz text:=val->>'tzid';
BEGIN
    IF jsonb_typeof(val) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF kind IN ('DATE_ONLY','ZONED_DATETIME') THEN
        IF jsonb_typeof(val->'tzid') IS DISTINCT FROM 'string' OR length(tz)>100 OR
           lower(tz) IN ('local','localtime','system','default','posixrules') OR
           NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=tz)
        THEN RETURN false; END IF;
    END IF;
    CASE kind
    WHEN 'DATE_ONLY' THEN
        RETURN (val-ARRAY['kind','date','tzid'])='{}'::jsonb AND jsonb_typeof(val->'date')='string'
          AND (val->>'date')~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          AND to_char((val->>'date')::date,'YYYY-MM-DD')=val->>'date';
    WHEN 'ZONED_DATETIME' THEN
        RETURN (val-ARRAY['kind','instant','local','tzid'])='{}'::jsonb AND jsonb_typeof(val->'instant')='string'
          AND jsonb_typeof(val->'local')='string'
          AND (val->>'instant')~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.]0+)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$'
          AND (val->>'local')~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$'
          AND ((val->>'instant')::timestamptz AT TIME ZONE tz)=(val->>'local')::timestamp;
    WHEN 'TIME_WINDOW' THEN
        IF (val->'start'->>'kind') IS DISTINCT FROM 'ZONED_DATETIME' OR
           (val->'end'->>'kind') IS DISTINCT FROM 'ZONED_DATETIME' THEN RETURN false; END IF;
        RETURN (val-ARRAY['kind','start','end','raw_text'])='{}'::jsonb AND
          jsonb_typeof(val->'raw_text')='string' AND length(btrim(val->>'raw_text'))>0 AND
          app.meeting_valid_time(val->'start') AND app.meeting_valid_time(val->'end') AND
          (val->'end'->>'instant')::timestamptz>(val->'start'->>'instant')::timestamptz;
    WHEN 'UNRESOLVED' THEN
        RETURN (val-ARRAY['kind','raw_text','missing_reason'])='{}'::jsonb AND
          jsonb_typeof(val->'raw_text')='string' AND length(btrim(val->>'raw_text'))>0 AND
          jsonb_typeof(val->'missing_reason')='string' AND length(btrim(val->>'missing_reason'))>0;
    ELSE RETURN false;
    END CASE;
EXCEPTION WHEN data_exception THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION app.meeting_valid_time(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.meeting_valid_time(jsonb) TO mwb_app;

-- The caller cannot choose an owner, write an old version, fabricate a receipt,
-- or update the header without the corresponding history and outbox records.
CREATE FUNCTION app.save_meeting_note(space uuid,note uuid,is_patch boolean,op uuid,body jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
    person text:=app.actor(); existing app.meeting_note_versions; snapshot app.meeting_note_versions;
    meta jsonb; sort_at timestamptz; current_no integer; project uuid; refs jsonb; fingerprint text; version_id uuid;
BEGIN
    IF NOT app.document_lock_member(space) THEN RAISE EXCEPTION USING ERRCODE='PN404',MESSAGE='NOT_FOUND'; END IF;
    IF note IS NULL OR op IS NULL OR is_patch IS NULL OR jsonb_typeof(body) IS DISTINCT FROM 'object'
    THEN RAISE EXCEPTION USING ERRCODE='PN400',MESSAGE='INVALID_REQUEST'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(person||':meeting-note:'||op::text,0));
    IF is_patch AND NOT app.meeting_lock_note(space,note) THEN
        RAISE EXCEPTION USING ERRCODE='PN404',MESSAGE='NOT_FOUND';
    END IF;
    fingerprint:=encode(sha256(convert_to(jsonb_build_array(space,note,is_patch,body)::text,'UTF8')),'hex');
    SELECT * INTO existing FROM app.meeting_note_versions WHERE owner_id=person AND operation_key=op;
    IF FOUND THEN
        IF existing.workspace_id<>space OR existing.note_id<>note OR existing.request_hash<>fingerprint
        THEN RAISE EXCEPTION USING ERRCODE='PN412',MESSAGE='IDEMPOTENCY_CONFLICT'; END IF;
        RETURN existing.version_no;
    END IF;
    IF is_patch THEN
        IF (body-ARRAY['base_version','title','markdown'])<>'{}'::jsonb OR
           NOT (body ?| ARRAY['title','markdown']) OR jsonb_typeof(body->'base_version') IS DISTINCT FROM 'number'
        THEN RAISE EXCEPTION USING ERRCODE='PN400',MESSAGE='INVALID_REQUEST'; END IF;
        SELECT latest INTO current_no FROM app.meeting_notes WHERE id=note;
        IF (body->>'base_version')::numeric<>current_no THEN RAISE EXCEPTION USING ERRCODE='PN409',MESSAGE='VERSION_CONFLICT'; END IF;
        SELECT * INTO STRICT snapshot FROM app.meeting_note_versions WHERE note_id=note AND version_no=current_no;
        IF body ? 'title' THEN snapshot.title:=body->>'title'; END IF;
        IF body ? 'markdown' THEN snapshot.markdown:=body->>'markdown'; END IF;
        snapshot.version_no:=current_no+1;
    ELSE
        meta:=body->'meeting';
        IF (body-ARRAY['id','workspace_id','title','markdown','source_refs','sensitivity','visibility','meeting'])<>'{}'::jsonb OR
           body->>'id' IS NULL OR (body->>'id')::uuid<>note OR body->>'workspace_id' IS NULL OR (body->>'workspace_id')::uuid<>space OR
           (body->>'sensitivity') IS DISTINCT FROM 'S2' OR (body ? 'visibility' AND (body->>'visibility') IS DISTINCT FROM 'OWNER_ONLY') OR
           jsonb_typeof(meta) IS DISTINCT FROM 'object' OR NOT (meta ?& ARRAY['goal','time','participants','project_id']) OR
           (meta-ARRAY['goal','time','participants','project_id'])<>'{}'::jsonb OR
           jsonb_typeof(meta->'goal') IS DISTINCT FROM 'string' OR length(btrim(meta->>'goal'))=0 OR length(meta->>'goal')>10000 OR
           jsonb_typeof(meta->'participants') IS DISTINCT FROM 'array' OR
           app.meeting_valid_time(meta->'time') IS NOT TRUE
        THEN RAISE EXCEPTION USING ERRCODE='PN400',MESSAGE='INVALID_MEETING'; END IF;
        IF jsonb_array_length(meta->'participants')>50 OR EXISTS(
            SELECT 1 FROM jsonb_array_elements(meta->'participants') AS p(x)
            WHERE jsonb_typeof(x)<>'string' OR length(btrim(x#>>'{}')) NOT BETWEEN 1 AND 160 OR char_length(x#>>'{}')>160
        ) THEN RAISE EXCEPTION USING ERRCODE='PN400',MESSAGE='INVALID_PARTICIPANTS'; END IF;
        refs:=COALESCE(body->'source_refs','[]'::jsonb);
        IF jsonb_typeof(refs)<>'array' THEN RAISE EXCEPTION USING ERRCODE='PN422',MESSAGE='INVALID_SOURCE_REFERENCE'; END IF;
        IF jsonb_array_length(refs)>50 OR EXISTS(
            SELECT 1 FROM jsonb_array_elements(refs) AS m(ref) WHERE app.meeting_valid_material(space,ref) IS NOT TRUE
        ) THEN RAISE EXCEPTION USING ERRCODE='PN422',MESSAGE='INVALID_SOURCE_REFERENCE'; END IF;
        project:=(meta->>'project_id')::uuid;
        IF project IS NOT NULL AND NOT app.meeting_lock_project(space,project) THEN
            RAISE EXCEPTION USING ERRCODE='PN404',MESSAGE='PROJECT_UNAVAILABLE';
        END IF;
        snapshot.version_no:=1; snapshot.title:=body->>'title'; snapshot.markdown:=body->>'markdown';
        snapshot.goal:=meta->>'goal'; snapshot.time_value:=meta->'time'; snapshot.participants:=meta->'participants';
        snapshot.project_id:=project; snapshot.source_refs:=refs;
        sort_at:=CASE snapshot.time_value->>'kind'
            WHEN 'DATE_ONLY' THEN (snapshot.time_value->>'date')::date::timestamp AT TIME ZONE (snapshot.time_value->>'tzid')
            WHEN 'ZONED_DATETIME' THEN (snapshot.time_value->>'instant')::timestamptz
            WHEN 'TIME_WINDOW' THEN (snapshot.time_value->'start'->>'instant')::timestamptz
            ELSE clock_timestamp() END;
    END IF;
    IF snapshot.title IS NULL OR length(btrim(snapshot.title))=0 OR length(snapshot.title)>240 OR
       snapshot.markdown IS NULL OR length(snapshot.markdown)>200000 OR
       (body ? 'title' AND jsonb_typeof(body->'title')<>'string') OR
       (body ? 'markdown' AND jsonb_typeof(body->'markdown')<>'string')
    THEN RAISE EXCEPTION USING ERRCODE='PN400',MESSAGE='INVALID_REQUEST'; END IF;
    IF is_patch THEN
        UPDATE app.meeting_notes SET latest=snapshot.version_no,title=snapshot.title WHERE id=note;
    ELSE
        INSERT INTO app.meeting_notes(id,workspace_id,owner_id,latest,title,project_id,order_at)
        VALUES(note,space,person,1,snapshot.title,project,sort_at) ON CONFLICT(id) DO NOTHING;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PN409',MESSAGE='VERSION_CONFLICT'; END IF;
    END IF;
    INSERT INTO app.meeting_note_versions(note_id,workspace_id,owner_id,version_no,title,markdown,goal,time_value,
                                           participants,project_id,source_refs,operation_key,request_hash)
    VALUES(note,space,person,snapshot.version_no,snapshot.title,snapshot.markdown,snapshot.goal,snapshot.time_value,
           snapshot.participants,snapshot.project_id,snapshot.source_refs,op,fingerprint) RETURNING id INTO version_id;
    INSERT INTO app.meeting_note_outbox(version_id,workspace_id,owner_id,note_id,version_no,event)
    VALUES(version_id,space,person,note,snapshot.version_no,'MEETING_NOTE_SAVED');
    RETURN snapshot.version_no;
END $$;
REVOKE ALL ON FUNCTION app.save_meeting_note(uuid,uuid,boolean,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_meeting_note(uuid,uuid,boolean,uuid,jsonb) TO mwb_app;
