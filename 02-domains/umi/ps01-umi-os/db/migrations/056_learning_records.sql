CREATE TABLE app.learning_records (
    id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES app.workspaces(id),
    owner_id text NOT NULL REFERENCES authn."user"(id),
    kind text NOT NULL CHECK(kind IN ('LEARNING','EXPERIMENT','REVIEW')),
    latest integer NOT NULL CHECK(latest>0 AND (kind<>'REVIEW' OR latest=1)),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(workspace_id,owner_id,id)
);
CREATE INDEX learning_record_page ON app.learning_records(workspace_id,owner_id,kind,created_at DESC,id DESC);
CREATE TABLE app.learning_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), record_id uuid NOT NULL, workspace_id uuid NOT NULL, owner_id text NOT NULL,
    version_no integer NOT NULL CHECK(version_no>0), body jsonb NOT NULL CHECK(jsonb_typeof(body)='object'),
    operation_key uuid NOT NULL, request_hash text NOT NULL CHECK(request_hash~'^[0-9a-f]{64}$'),
    action text NOT NULL CHECK(action IN ('CREATE','PATCH','ABILITY','CONFIRM_EXTENSION')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(workspace_id,owner_id,record_id,version_no), UNIQUE(record_id,version_no), UNIQUE(owner_id,operation_key),
    FOREIGN KEY(workspace_id,owner_id,record_id) REFERENCES app.learning_records(workspace_id,owner_id,id)
);
CREATE UNIQUE INDEX learning_extension_confirmation ON app.learning_versions
    ((body->'sections'->-1->>'confirmation_id')) WHERE action='CONFIRM_EXTENSION';
CREATE TABLE app.learning_outbox (
    version_id uuid PRIMARY KEY REFERENCES app.learning_versions(id), workspace_id uuid NOT NULL, owner_id text NOT NULL,
    record_id uuid NOT NULL, version_no integer NOT NULL, event text NOT NULL CHECK(event='LEARNING_RECORD_SAVED'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY(workspace_id,owner_id,record_id,version_no) REFERENCES app.learning_versions(workspace_id,owner_id,record_id,version_no)
);
ALTER TABLE app.learning_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.learning_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.learning_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY learning_head_read ON app.learning_records FOR SELECT TO mwb_app USING(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY learning_version_read ON app.learning_versions FOR SELECT TO mwb_app USING(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY learning_event_read ON app.learning_outbox FOR SELECT TO mwb_app USING(owner_id=app.actor() AND app.member(workspace_id));
GRANT SELECT ON app.learning_records,app.learning_versions,app.learning_outbox TO mwb_app;

-- One numbering and byte-preserving split for indexing, citation, detail and confirmation.
CREATE FUNCTION app.learning_parts(kind text,body jsonb)
RETURNS TABLE(ordinal integer,field text,origin text,original text,section_body jsonb)
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
    WITH fields(pos,name,provenance,raw,section) AS (
        SELECT ord::integer,'section',s->>'content_origin',s->>'text',s
        FROM jsonb_array_elements(COALESCE(body->'sections','[]')) WITH ORDINALITY AS t(s,ord) WHERE kind='LEARNING'
        UNION ALL
        SELECT ord::integer,name,'PERSONAL_UNDERSTANDING',body->>name,NULL::jsonb
        FROM unnest(CASE kind WHEN 'EXPERIMENT' THEN ARRAY['hypothesis','method','outcome','scenario']
            WHEN 'REVIEW' THEN ARRAY['what_worked','actual_effect','deviation','next_step'] ELSE ARRAY[]::text[] END)
            WITH ORDINALITY AS t(name,ord)
    ), lines AS (
        SELECT (row_number() OVER (ORDER BY pos,n))::integer AS ordinal,name,provenance,line,section
        FROM fields CROSS JOIN LATERAL regexp_split_to_table(raw,E'\\r\\n|\\r|\\n') WITH ORDINALITY AS t(line,n)
        WHERE line ~ '[^[:space:]]'
    )
    SELECT 0,'title','PERSONAL_UNDERSTANDING',body->>'title',NULL::jsonb WHERE (body->>'title') ~ '[^[:space:]]'
    UNION ALL SELECT ordinal,name,provenance,line,section FROM lines ORDER BY 1
$$;
CREATE FUNCTION app.learning_texts(kind text,body jsonb)
RETURNS TABLE(ordinal integer,field text,origin text,original text)
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
    SELECT p.ordinal,p.field,p.origin,p.original FROM app.learning_parts(kind,body) p ORDER BY p.ordinal
$$;

CREATE FUNCTION app.learning_record_refs(body jsonb) RETURNS SETOF jsonb
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
    SELECT DISTINCT ref FROM (
        SELECT jsonb_array_elements(COALESCE(body->'source_refs','[]')) AS ref
        UNION ALL SELECT jsonb_array_elements(COALESCE(body->'evidence_refs','[]'))
        UNION ALL SELECT jsonb_array_elements(COALESCE(h->'evidence_refs','[]')) FROM jsonb_array_elements(COALESCE(body->'ability_history','[]')) h
        UNION ALL SELECT jsonb_array_elements(COALESCE(s->'source_refs','[]')) FROM jsonb_array_elements(COALESCE(body->'sections','[]')) s
        UNION ALL SELECT body->'parent_ref' UNION ALL SELECT body->'learning_item_ref' UNION ALL SELECT body->'project_ref'
    ) refs WHERE jsonb_typeof(ref)='object'
$$;

CREATE FUNCTION app.learning_lock_record(space uuid, object_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF NOT app.document_lock_member(space) THEN RETURN false; END IF;
    PERFORM 1 FROM app.learning_records r WHERE r.workspace_id=space AND r.id=object_id AND r.owner_id=app.actor() FOR UPDATE;
    RETURN FOUND;
END $$;

-- A version's title/content and its historical hash may survive a reopen.
-- Operations that change a task or project lock its app.records row first.
DO $$ BEGIN
    EXECUTE format($policy$CREATE POLICY learning_shared_evidence_lock ON app.records FOR UPDATE TO %I
      USING(id::text=current_setting('mwb.learning_lock',true) AND record_kind IN ('TASK','PROJECT')
        AND app.member(workspace_id) AND visibility='WORKSPACE_MEMBERS' AND sensitivity<>'S3'
        AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL) WITH CHECK(false)$policy$,current_user);
END $$;
CREATE FUNCTION app.learning_lock_action(space uuid, object_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE held boolean;
BEGIN
    IF NOT app.document_lock_member(space) THEN RETURN false; END IF;
    PERFORM set_config('mwb.learning_lock',object_id::text,true);
    PERFORM 1 FROM app.records r WHERE r.workspace_id=space AND r.id=object_id AND r.record_kind IN ('TASK','PROJECT')
      AND (r.created_by=app.actor() OR r.visibility='WORKSPACE_MEMBERS') AND r.sensitivity<>'S3'
      AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL FOR SHARE;
    held:=FOUND;
    PERFORM set_config('mwb.learning_lock','',true);
    RETURN held;
END $$;

-- Inspect only a real, currently readable object and an exact immutable version.
-- Bounds use Unicode code points. Blank, truncated and mismatched excerpts fail closed.
CREATE FUNCTION app.learning_ref_info(space uuid,ref jsonb)
RETURNS TABLE(source_kind text,field text,original text,practice boolean,delivered boolean,measured boolean,
    project_id uuid,scenario text,proof_refs jsonb,stamp text,explainable boolean)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
    sid uuid; ver text:=ref->>'source_version'; loc text:=ref->>'locator'; digest text:=ref->>'excerpt_hash';
    base text; span text[]; parts text[]; item record; pos integer; fragment jsonb; first_char integer; end_char integer;
BEGIN
    IF NOT app.member(space) OR jsonb_typeof(ref) IS DISTINCT FROM 'object'
       OR NOT (ref ?& ARRAY['source_id','source_version','locator']) OR (ref-ARRAY['source_id','source_version','locator','excerpt_hash'])<>'{}'
       OR jsonb_typeof(ref->'source_id')<>'string' OR jsonb_typeof(ref->'source_version')<>'string' OR jsonb_typeof(ref->'locator')<>'string'
       OR (ref->>'source_id')!~*'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' OR ver!~'^[1-9][0-9]{0,9}$'
       OR loc='' OR length(loc)>400 OR (ref?'excerpt_hash' AND (jsonb_typeof(ref->'excerpt_hash')<>'string' OR digest!~'^[0-9a-f]{64}$'))
    THEN RETURN; END IF;
    sid:=(ref->>'source_id')::uuid;
    span:=regexp_match(loc,'/chars/(0|[1-9][0-9]{0,8})-(0|[1-9][0-9]{0,8})$');
    base:=CASE WHEN span IS NULL THEN loc ELSE split_part(loc,'/chars/',1) END;
    IF span IS NOT NULL AND (loc<>base||'/chars/'||span[1]||'-'||span[2] OR digest IS NULL) THEN RETURN; END IF;
    practice:=false; delivered:=false; measured:=false; explainable:=true; proof_refs:='[]';
    IF base IN ('filename','source_label') OR base LIKE 'pdf/%' OR base LIKE 'word/%' THEN
        IF app.meeting_valid_material(space,ref) IS NOT TRUE THEN RETURN; END IF;
        SELECT u.filename,u.source_label,v.extracted,v.id INTO item FROM app.document_versions v
        JOIN app.document_uploads u ON u.id=v.id AND u.workspace_id=v.workspace_id AND u.owner_id=v.owner_id AND u.completed
        WHERE v.document_id=sid AND v.workspace_id=space AND v.owner_id=app.actor() AND v.version_no::text=ver;
        IF NOT FOUND THEN RETURN; END IF;
        source_kind:='DOCUMENT'; field:=base; stamp:=item.id::text;
        IF base IN ('filename','source_label') THEN
            original:=CASE base WHEN 'filename' THEN item.filename ELSE item.source_label END;
            -- The version proves publication. Metadata by itself does not document a measurement.
            delivered:=base='filename'; practice:=delivered;
        ELSE
            SELECT f INTO fragment FROM jsonb_array_elements(item.extracted->'fragments') f WHERE
                base=CASE item.extracted->>'page_basis' WHEN 'PDF_PHYSICAL' THEN 'pdf/page/'||(f->>'page')||'/item/'||(f->'location'->>'item')
                  WHEN 'OOXML_EXPLICIT_BREAKS' THEN 'word/document.xml/paragraph/'||(f->'location'->>'paragraph')||'/break-group/'||(f->>'page') END;
            original:=fragment->>'text'; practice:=true; delivered:=true; measured:=true;
        END IF;
    ELSIF base='meeting/title' OR base ~ '^meeting/paragraph/(0|[1-9][0-9]{0,8})$' THEN
        SELECT v.title,v.markdown,v.project_id,v.id INTO item FROM app.meeting_note_versions v
        JOIN app.meeting_notes n ON n.workspace_id=v.workspace_id AND n.id=v.note_id AND n.owner_id=v.owner_id
        WHERE v.workspace_id=space AND n.owner_id=app.actor() AND n.id=sid AND v.version_no::text=ver
          AND (v.project_id IS NULL OR EXISTS(SELECT 1 FROM app.meeting_eligible_projects p WHERE p.workspace_id=space AND p.id=v.project_id))
          AND NOT EXISTS(SELECT FROM jsonb_array_elements(v.source_refs) x WHERE app.meeting_valid_material(space,x) IS NOT TRUE);
        IF NOT FOUND THEN RETURN; END IF;
        source_kind:='MEETING'; project_id:=item.project_id; stamp:=item.id::text;
        pos:=CASE base WHEN 'meeting/title' THEN 0 ELSE split_part(base,'/',3)::integer END;
        IF pos=0 THEN field:='title'; original:=item.title;
        ELSE
            field:='paragraph'; IF digest IS NULL THEN RETURN; END IF;
            SELECT line INTO original FROM regexp_split_to_table(item.markdown,E'\\r\\n|\\r|\\n') WITH ORDINALITY AS t(line,ord) WHERE ord=pos;
            measured:=true;
        END IF;
    ELSIF base IN ('task/title','task/content','project/title','project/content') THEN
        source_kind:=upper(split_part(base,'/',1)); field:=split_part(base,'/',2);
        SELECT v.title,v.content,r.created_by,r.row_version,r.xmin::text AS revision,t.state,t.project_id,p.status,
          EXISTS(SELECT FROM app.task_state_changes c WHERE c.workspace_id=r.workspace_id AND c.task_id=r.id
            AND c.new_state='DONE' AND c.changed_by=app.actor() AND c.changed_at<=v.created_at
            AND NOT EXISTS(SELECT 1 FROM app.task_state_changes r2 WHERE r2.task_id=c.task_id AND r2.workspace_id=c.workspace_id
                  AND r2.changed_at>c.changed_at AND r2.changed_at<=v.created_at AND r2.new_state<>'DONE')) AS done_at_version
        INTO item FROM app.records r
        JOIN app.record_versions v ON v.workspace_id=r.workspace_id AND v.record_id=r.id AND v.row_version::text=ver
        LEFT JOIN app.tasks t ON t.workspace_id=r.workspace_id AND t.id=r.id
        LEFT JOIN app.projects p ON p.workspace_id=r.workspace_id AND p.id=r.id
        WHERE r.workspace_id=space AND r.id=sid AND r.record_kind=source_kind AND r.sensitivity<>'S3'
          AND (r.created_by=app.actor() OR r.visibility='WORKSPACE_MEMBERS')
          AND r.trashed_at IS NULL AND r.quarantined_at IS NULL AND r.deleted_at IS NULL;
        IF NOT FOUND OR (source_kind='TASK' AND (item.state IS NULL OR item.state='CANCELLED'))
          OR (source_kind='PROJECT' AND (item.status IS NULL OR item.status='ARCHIVED')) THEN RETURN; END IF;
        original:=CASE field WHEN 'title' THEN item.title ELSE item.content END;
        stamp:=item.revision||'/'||item.row_version::text;
        IF source_kind='TASK' THEN
            delivered:=item.state='DONE' AND item.done_at_version;
            practice:=delivered OR (item.created_by=app.actor() AND item.state IN ('IN_PROGRESS','SUBMITTED','DONE'));
            measured:=delivered;
            SELECT p.id INTO project_id FROM app.meeting_eligible_projects p WHERE p.workspace_id=space AND p.id=item.project_id;
        ELSE project_id:=sid; END IF;
    ELSE
        parts:=regexp_match(base,'^(learning|experiment|review)/(title|paragraph/(0|[1-9][0-9]{0,8}))$');
        IF parts IS NULL THEN RETURN; END IF;
        pos:=COALESCE(parts[3]::integer,0);
        IF pos>0 AND digest IS NULL THEN RETURN; END IF;
        SELECT v.body,v.id,r.kind,t.field,t.origin,t.original,t.section_body INTO item FROM app.learning_records r
        JOIN app.learning_versions v ON v.workspace_id=r.workspace_id AND v.owner_id=r.owner_id AND v.record_id=r.id
        CROSS JOIN LATERAL app.learning_parts(r.kind,v.body) t
        WHERE r.workspace_id=space AND r.owner_id=app.actor() AND r.id=sid AND r.kind=upper(parts[1])
          AND v.version_no::text=ver AND t.ordinal=pos;
        IF NOT FOUND THEN RETURN; END IF;
        IF item.origin='AI_EXTENSION' THEN
            IF app.learning_dependency_stamp(space,jsonb_build_object('source_refs',item.section_body->'source_refs')) IS NULL
            THEN RETURN; END IF;
        END IF;
        source_kind:=item.kind; original:=item.original; field:=item.field; stamp:=item.id::text;
        explainable:=item.origin<>'AI_EXTENSION' AND (source_kind<>'EXPERIMENT' OR item.body->>'outcome_basis'='MEASURED')
          AND (source_kind<>'REVIEW' OR field<>'next_step');
        SELECT p.id INTO project_id FROM app.meeting_eligible_projects p
        WHERE p.workspace_id=space AND p.id=COALESCE(item.body->>'linked_project_id',item.body->>'project_id')::uuid;
        scenario:=NULLIF(lower(regexp_replace(btrim(item.body->>'scenario'),'[[:space:]]+',' ','g')),'');
        IF source_kind='LEARNING' AND field='section' AND item.origin='PERSONAL_UNDERSTANDING' AND item.body->>'learning_type'='EXERCISE' THEN
            practice:=true; measured:=true; proof_refs:=COALESCE(item.section_body->'source_refs','[]');
        ELSIF source_kind='EXPERIMENT' AND item.body->>'outcome_basis'='MEASURED' AND field='outcome' THEN
            practice:=true; measured:=true; proof_refs:=COALESCE(item.body->'evidence_refs','[]');
        ELSIF source_kind='REVIEW' AND field IN ('what_worked','actual_effect') THEN
            proof_refs:=COALESCE(item.body->'evidence_refs','[]'); practice:=jsonb_array_length(proof_refs)>0; measured:=practice;
        END IF;
    END IF;
    IF original IS NULL OR original!~'[^[:space:]]' THEN RETURN; END IF;
    IF span IS NOT NULL THEN
        first_char:=span[1]::integer; end_char:=span[2]::integer;
        IF end_char<=first_char OR end_char>char_length(original) THEN RETURN; END IF;
        original:=substring(original FROM first_char+1 FOR end_char-first_char);
    END IF;
    IF digest IS NOT NULL AND digest<>encode(sha256(convert_to(original,'UTF8')),'hex') THEN RETURN; END IF;
    RETURN NEXT;
END $$;

-- Follow dependencies of cited versions, including a meeting's shared project.
-- UNION gives finite traversal even if old restored data contains a cycle.
CREATE FUNCTION app.learning_ref_children(space uuid,ref jsonb) RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE info record; child_body jsonb; project uuid;
BEGIN
    SELECT * INTO info FROM app.learning_ref_info(space,ref);
    IF NOT FOUND THEN RETURN; END IF;
    IF info.source_kind IN ('LEARNING','EXPERIMENT','REVIEW') THEN
        SELECT v.body INTO child_body FROM app.learning_versions v WHERE v.workspace_id=space AND v.owner_id=app.actor()
          AND v.record_id=(ref->>'source_id')::uuid AND v.version_no::text=ref->>'source_version';
        RETURN QUERY SELECT * FROM app.learning_record_refs(child_body);
    ELSIF info.source_kind='MEETING' THEN
        RETURN QUERY SELECT jsonb_array_elements(v.source_refs) FROM app.meeting_note_versions v WHERE v.workspace_id=space
          AND v.owner_id=app.actor() AND v.note_id=(ref->>'source_id')::uuid AND v.version_no::text=ref->>'source_version';
    END IF;
    IF info.source_kind IN ('MEETING','TASK') AND info.project_id IS NOT NULL THEN
        RETURN QUERY SELECT jsonb_build_object('source_id',r.id,'source_version',r.row_version::text,'locator','project/title')
          FROM app.records r WHERE r.workspace_id=space AND r.id=info.project_id;
    END IF;
END $$;
CREATE FUNCTION app.learning_dependencies(space uuid,body jsonb) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
    WITH RECURSIVE deps(ref) AS (
        SELECT q.ref FROM app.learning_record_refs(body) q(ref)
        UNION SELECT q.ref FROM deps d CROSS JOIN LATERAL app.learning_ref_children(space,d.ref) q(ref)
    ) SELECT ref FROM deps
$$;
CREATE FUNCTION app.learning_observation(space uuid,body jsonb) RETURNS TABLE(stamp text,complete boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
    SELECT encode(sha256(convert_to(jsonb_build_array(m.auth_epoch,COALESCE(jsonb_agg(
        jsonb_build_array(d.ref,i.stamp,i.project_id,i.scenario,i.delivered,i.practice,i.measured)
        ORDER BY d.ref) FILTER(WHERE d.ref IS NOT NULL),'[]'::jsonb))::text,'UTF8')),'hex'),
        count(*) FILTER(WHERE d.ref IS NOT NULL AND i.stamp IS NULL)=0
      FROM app.memberships m LEFT JOIN LATERAL app.learning_dependencies(space,body) d(ref) ON true
      LEFT JOIN LATERAL app.learning_ref_info(space,d.ref) i ON true
      WHERE m.workspace_id=space AND m.user_id=app.actor() AND m.status='ACTIVE' GROUP BY m.auth_epoch
$$;
CREATE FUNCTION app.learning_dependency_stamp(space uuid,body jsonb) RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
    SELECT o.stamp FROM app.learning_observation(space,body) o WHERE o.complete
$$;
CREATE FUNCTION app.learning_lock_dependencies(space uuid,body jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE before_lock text; object_id uuid;
BEGIN
    IF NOT app.document_lock_member(space) THEN RETURN false; END IF;
    before_lock:=app.learning_dependency_stamp(space,body);
    IF before_lock IS NULL THEN RETURN false; END IF;
    FOR object_id IN SELECT DISTINCT (d.ref->>'source_id')::uuid FROM app.learning_dependencies(space,body) d(ref)
        WHERE split_part(d.ref->>'locator','/',1) IN ('project','task') ORDER BY 1
    LOOP
        IF NOT app.learning_lock_action(space,object_id) THEN RETURN false; END IF;
    END LOOP;
    RETURN before_lock IS NOT DISTINCT FROM app.learning_dependency_stamp(space,body);
END $$;
CREATE FUNCTION app.learning_paragraph_visible(space uuid,kind text,body jsonb,paragraph_no integer) RETURNS boolean
LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path=pg_catalog AS $$
    SELECT app.member(space) AND EXISTS(SELECT FROM app.learning_parts(kind,body) p WHERE p.ordinal=paragraph_no AND
      CASE WHEN p.origin='AI_EXTENSION' THEN app.learning_dependency_stamp(space,
        jsonb_build_object('source_refs',p.section_body->'source_refs')) IS NOT NULL ELSE true END)
$$;

-- Keep original identity across versions, excerpts and wrappers. A measured
-- experiment and a review inherit their underlying actual evidence; neither can
-- upgrade an estimate or a generated draft into evidence merely by referencing it.
CREATE FUNCTION app.learning_proof_roots(space uuid,refs jsonb,purpose text)
RETURNS TABLE(source_id text,project uuid,scenario text,roots text[])
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
    WITH RECURSIVE path(top_id,project,scene,ref,mode) AS (
        SELECT q.ref->>'source_id',i.project_id,i.scenario,q.ref,purpose FROM jsonb_array_elements(refs) q(ref)
        CROSS JOIN LATERAL app.learning_ref_info(space,q.ref) i
        UNION
        SELECT p.top_id,p.project,p.scene,child.ref,
            CASE WHEN i.source_kind IN ('EXPERIMENT','REVIEW') THEN 'MEASURED' ELSE p.mode END
        FROM path p CROSS JOIN LATERAL app.learning_ref_info(space,p.ref) i
        CROSS JOIN LATERAL jsonb_array_elements(i.proof_refs) child(ref)
        WHERE CASE WHEN p.mode='MEASURED' THEN i.measured ELSE i.practice END
    )
    SELECT p.top_id,p.project,p.scene,array_agg(DISTINCT i.source_kind||'/'||lower(p.ref->>'source_id'))
    FROM path p CROSS JOIN LATERAL app.learning_ref_info(space,p.ref) i
    WHERE jsonb_array_length(i.proof_refs)=0 AND i.source_kind NOT IN ('EXPERIMENT','REVIEW')
      AND CASE WHEN p.mode='MEASURED' THEN i.measured ELSE i.practice END
    GROUP BY p.top_id,p.project,p.scene
$$;
CREATE FUNCTION app.learning_evidence_status(space uuid,target text,refs jsonb,downgrade boolean) RETURNS text
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE qualified boolean;
BEGIN
    IF NOT app.member(space) OR jsonb_typeof(refs) IS DISTINCT FROM 'array' THEN RETURN 'UNAVAILABLE'; END IF;
    IF downgrade OR target='SEEN' OR (target='EXPLAINABLE' AND refs='[]') THEN RETURN 'NO_EVIDENCE_REQUIRED'; END IF;
    CASE target
      WHEN 'EXPLAINABLE','DELIVERABLE' THEN
        SELECT EXISTS(SELECT FROM jsonb_array_elements(refs) q(ref) CROSS JOIN LATERAL app.learning_ref_info(space,q.ref) i
            WHERE CASE WHEN target='EXPLAINABLE' THEN i.explainable ELSE i.delivered END) INTO qualified;
      WHEN 'MEASURED','PRACTICED' THEN
        SELECT EXISTS(SELECT FROM app.learning_proof_roots(space,refs,target)) INTO qualified;
      WHEN 'REUSABLE' THEN
        WITH proof AS MATERIALIZED (SELECT * FROM app.learning_proof_roots(space,refs,target))
        SELECT EXISTS(SELECT FROM proof a JOIN proof b ON lower(a.source_id)<lower(b.source_id)
             WHERE ((a.project IS NOT NULL AND b.project IS NOT NULL AND a.project<>b.project)
                OR (a.scenario IS NOT NULL AND b.scenario IS NOT NULL AND a.scenario<>b.scenario))
             AND NOT (a.roots && b.roots)) INTO qualified;
      ELSE RETURN 'INSUFFICIENT';
    END CASE;
    IF qualified THEN RETURN 'VERIFIED'; END IF;
    IF app.learning_dependency_stamp(space,jsonb_build_object('source_refs',refs)) IS NULL THEN RETURN 'UNAVAILABLE'; END IF;
    RETURN 'INSUFFICIENT';
END $$;

-- Only this function can publish immutable versions or advance the private head.
-- The version itself is the change log. Its minimal outbox event commits with it.
CREATE FUNCTION app.publish_learning_version(space uuid, object_id uuid, record_kind text, previous_no integer,
        op uuid, fingerprint text, verb text, snapshot jsonb)
RETURNS TABLE(id uuid,version_no integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE person text:=app.actor(); latest_no integer; prior jsonb; prior_sections jsonb; new_sections jsonb;
    history jsonb; last_event jsonb; next_no integer:=previous_no+1; version_id uuid; new_refs jsonb;
    levels text[]:=ARRAY['SEEN','EXPLAINABLE','PRACTICED','DELIVERABLE','REUSABLE']; delta integer; cited uuid;
BEGIN
    IF NOT app.document_lock_member(space) THEN RAISE EXCEPTION USING ERRCODE='PL404',MESSAGE='NOT_FOUND'; END IF;
    IF object_id IS NULL OR op IS NULL OR fingerprint IS NULL OR fingerprint!~'^[0-9a-f]{64}$'
        OR jsonb_typeof(snapshot) IS DISTINCT FROM 'object' OR record_kind NOT IN ('LEARNING','EXPERIMENT','REVIEW')
        OR previous_no IS NULL OR previous_no<0 OR (previous_no=0) IS DISTINCT FROM (verb='CREATE')
        OR snapshot->>'sensitivity' IS DISTINCT FROM 'S2' OR snapshot->>'visibility' IS DISTINCT FROM 'OWNER_ONLY'
        OR jsonb_typeof(snapshot->'title') IS DISTINCT FROM 'string' OR length(btrim(snapshot->>'title')) NOT BETWEEN 1 AND 240
    THEN RAISE EXCEPTION USING ERRCODE='PL400',MESSAGE='INVALID_RECORD'; END IF;
    IF previous_no=0 THEN
        INSERT INTO app.learning_records(id,workspace_id,owner_id,kind,latest) VALUES(object_id,space,person,record_kind,1)
        ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PL409',MESSAGE='VERSION_CONFLICT'; END IF;
    ELSE
        IF record_kind='REVIEW' OR NOT app.learning_lock_record(space,object_id)
        THEN RAISE EXCEPTION USING ERRCODE='PL404',MESSAGE='NOT_FOUND'; END IF;
        SELECT r.latest,v.body INTO latest_no,prior FROM app.learning_records r JOIN app.learning_versions v
            ON v.workspace_id=r.workspace_id AND v.owner_id=r.owner_id AND v.record_id=r.id AND v.version_no=r.latest
        WHERE r.workspace_id=space AND r.owner_id=person AND r.id=object_id AND r.kind=record_kind;
        IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PL404',MESSAGE='NOT_FOUND'; END IF;
        IF latest_no<>previous_no THEN RAISE EXCEPTION USING ERRCODE='PL409',MESSAGE='VERSION_CONFLICT'; END IF;
    END IF;
    SELECT COALESCE(jsonb_agg(q.ref),'[]'::jsonb) INTO new_refs FROM (
        SELECT ref FROM app.learning_record_refs(snapshot) v(ref)
        EXCEPT SELECT ref FROM app.learning_record_refs(prior) v(ref)
    ) q;
    IF new_refs<>'[]' AND NOT app.learning_lock_dependencies(space,jsonb_build_object('source_refs',new_refs)) THEN
        RAISE EXCEPTION USING ERRCODE='PL422',MESSAGE='INVALID_SOURCE_REFERENCE';
    END IF;
    cited:=COALESCE(snapshot->>'linked_project_id',snapshot->>'project_id')::uuid;
    IF cited IS DISTINCT FROM (snapshot->'project_ref'->>'source_id')::uuid OR
        (cited IS NOT NULL AND snapshot->'project_ref'->>'locator' IS DISTINCT FROM 'project/title') THEN
        RAISE EXCEPTION USING ERRCODE='PL422',MESSAGE='INVALID_SOURCE_REFERENCE';
    END IF;
    IF record_kind='LEARNING' THEN
        prior_sections:=COALESCE(prior->'sections','[]'); new_sections:=snapshot->'sections'; history:=snapshot->'ability_history';
        IF jsonb_typeof(new_sections) IS DISTINCT FROM 'array' OR jsonb_typeof(history) IS DISTINCT FROM 'array'
            OR NOT (snapshot ?& ARRAY['ability_state','learning_type']) OR snapshot->>'learning_type' NOT IN ('COURSE','SKILL','EXERCISE','EXPERIMENT','CASE')
            OR snapshot->>'ability_state' NOT IN ('SEEN','EXPLAINABLE','PRACTICED','DELIVERABLE','REUSABLE')
            OR EXISTS(SELECT 1 FROM jsonb_array_elements(prior_sections) WITH ORDINALITY a(s,n) WHERE s IS DISTINCT FROM new_sections->(n::int-1))
            OR EXISTS(SELECT 1 FROM jsonb_array_elements(new_sections) s WHERE jsonb_typeof(s->'text') IS DISTINCT FROM 'string'
                OR (s->>'text'!~'[^[:space:]]' AND COALESCE(s->>'link','')!~'[^[:space:]]') OR NOT s?'content_origin'
                OR s->>'content_origin' NOT IN ('COURSE_SOURCE','PERSONAL_UNDERSTANDING','AI_EXTENSION'))
        THEN RAISE EXCEPTION USING ERRCODE='PL400',MESSAGE='INVALID_RECORD'; END IF;
        IF verb='CREATE' AND (snapshot->>'ability_state'<>'SEEN' OR history<>'[]' OR jsonb_array_length(new_sections)>1)
        THEN RAISE EXCEPTION USING ERRCODE='PL400',MESSAGE='INVALID_INITIAL_STATE'; END IF;
        IF prior IS NOT NULL AND (snapshot->'learning_type' IS DISTINCT FROM prior->'learning_type' OR
            (verb<>'ABILITY' AND (snapshot->'ability_state' IS DISTINCT FROM prior->'ability_state' OR history IS DISTINCT FROM prior->'ability_history')))
        THEN RAISE EXCEPTION USING ERRCODE='PL400',MESSAGE='INVALID_RECORD'; END IF;
        IF verb='ABILITY' THEN
            last_event:=history->-1;
            IF new_sections<>prior_sections OR (snapshot-ARRAY['ability_state','ability_history'])<>(prior-ARRAY['ability_state','ability_history'])
               OR (history-(-1)) IS DISTINCT FROM prior->'ability_history' OR last_event->>'actor' IS DISTINCT FROM person
               OR last_event->'from_state' IS DISTINCT FROM prior->'ability_state' OR last_event->'to_state' IS DISTINCT FROM snapshot->'ability_state'
            THEN RAISE EXCEPTION USING ERRCODE='PL400',MESSAGE='INVALID_ABILITY_EVENT'; END IF;
            delta:=array_position(levels,snapshot->>'ability_state')-array_position(levels,prior->>'ability_state');
            IF delta=0 OR delta>1 OR COALESCE(last_event->>'reason','')!~'[^[:space:]]' THEN
                RAISE EXCEPTION USING ERRCODE='PL422',MESSAGE='INVALID_ABILITY_TRANSITION';
            END IF;
            IF NOT app.learning_lock_dependencies(space,jsonb_build_object('evidence_refs',last_event->'evidence_refs'))
              OR app.learning_evidence_status(space,snapshot->>'ability_state',last_event->'evidence_refs',delta<0)
                  NOT IN ('VERIFIED','NO_EVIDENCE_REQUIRED')
            THEN RAISE EXCEPTION USING ERRCODE='PL422',MESSAGE='INSUFFICIENT_ABILITY_EVIDENCE'; END IF;
        ELSIF jsonb_array_length(new_sections)>jsonb_array_length(prior_sections)+1 OR
          (jsonb_array_length(new_sections)>jsonb_array_length(prior_sections) AND
           ((new_sections->-1->>'content_origin'='AI_EXTENSION') IS DISTINCT FROM (verb='CONFIRM_EXTENSION'))) THEN
            RAISE EXCEPTION USING ERRCODE='PL400',MESSAGE='INVALID_CONTENT_ORIGIN';
        END IF;
        IF verb='CONFIRM_EXTENSION' AND ((snapshot-'sections') IS DISTINCT FROM (prior-'sections')
           OR jsonb_array_length(new_sections)<>jsonb_array_length(prior_sections)+1 OR new_sections->-1->>'provider' IS DISTINCT FROM 'FAKE'
           OR NOT (new_sections->-1 ?& ARRAY['confirmation_id','source_refs']))
        THEN RAISE EXCEPTION USING ERRCODE='PL400',MESSAGE='INVALID_CONTENT_ORIGIN'; END IF;
        -- The confirmation service moves the exact stored proposal to CONFIRMED in
        -- this transaction first. The result FK is deferred until this version exists.
        IF verb='CONFIRM_EXTENSION' THEN
          IF NOT EXISTS(
            SELECT 1 FROM app.learning_proposals p JOIN app.learning_jobs j ON j.id=p.job_id
            WHERE p.id=(new_sections->-1->>'confirmation_id')::uuid AND p.workspace_id=space AND p.owner_id=person
              AND p.record_id=object_id AND p.source_version=previous_no AND p.result_version=next_no AND p.status='CONFIRMED'
              AND j.workspace_id=space AND j.owner_id=person AND j.record_id=object_id AND j.task_kind='KNOWLEDGE_QA'
              AND p.output->'actions'->0->>'action_type'='NOTE_DRAFT'
              AND p.output->'actions'->0->>'body'=new_sections->-1->>'text'
              AND p.output->'actions'->0->'evidence_refs'=new_sections->-1->'source_refs')
          THEN RAISE EXCEPTION USING ERRCODE='PL400',MESSAGE='UNCONFIRMED_EXTENSION'; END IF;
        END IF;
    ELSIF verb NOT IN ('CREATE','PATCH') THEN
        RAISE EXCEPTION USING ERRCODE='PL400',MESSAGE='INVALID_RECORD';
    END IF;
    IF record_kind='EXPERIMENT' THEN
        IF COALESCE(snapshot->>'hypothesis','')!~'[^[:space:]]' OR COALESCE(snapshot->>'method','')!~'[^[:space:]]'
            OR COALESCE(snapshot->>'outcome_basis','') NOT IN ('MEASURED','ESTIMATED','NOT_MEASURED')
            OR (snapshot->>'outcome_basis'='NOT_MEASURED') IS DISTINCT FROM (COALESCE(snapshot->>'outcome','')='')
        THEN RAISE EXCEPTION USING ERRCODE='PL422',MESSAGE='INVALID_EXPERIMENT_OUTCOME'; END IF;
        IF snapshot->>'outcome_basis'='MEASURED' AND (
            NOT app.learning_lock_dependencies(space,jsonb_build_object('evidence_refs',COALESCE(snapshot->'evidence_refs','[]'))) OR
            app.learning_evidence_status(space,'MEASURED',COALESCE(snapshot->'evidence_refs','[]'),false)<>'VERIFIED')
        THEN RAISE EXCEPTION USING ERRCODE='PL422',MESSAGE='MEASUREMENT_EVIDENCE_REQUIRED'; END IF;
        IF (snapshot->>'learning_item_id')::uuid IS DISTINCT FROM (snapshot->'learning_item_ref'->>'source_id')::uuid
           OR (snapshot->>'learning_item_id' IS NOT NULL AND snapshot->'learning_item_ref'->>'locator' IS DISTINCT FROM 'learning/paragraph/0')
        THEN RAISE EXCEPTION USING ERRCODE='PL422',MESSAGE='INVALID_SOURCE_REFERENCE'; END IF;
    ELSIF record_kind='REVIEW' THEN
        cited:=(snapshot->>'parent_id')::uuid;
        IF cited IS NULL OR cited IS DISTINCT FROM (snapshot->'parent_ref'->>'source_id')::uuid OR NOT app.learning_lock_record(space,cited)
          OR NOT EXISTS(SELECT FROM app.learning_records r WHERE r.workspace_id=space AND r.owner_id=person AND r.id=cited
            AND r.kind IN ('EXPERIMENT','LEARNING') AND r.latest::text=snapshot->'parent_ref'->>'source_version'
            AND lower(r.kind)||'/paragraph/0'=snapshot->'parent_ref'->>'locator')
        THEN RAISE EXCEPTION USING ERRCODE='PL422',MESSAGE='INVALID_REVIEW_PARENT'; END IF;
    END IF;
    IF previous_no>0 THEN UPDATE app.learning_records r SET latest=next_no WHERE r.id=object_id AND r.workspace_id=space AND r.owner_id=person; END IF;
    INSERT INTO app.learning_versions(record_id,workspace_id,owner_id,version_no,body,operation_key,request_hash,action)
        VALUES(object_id,space,person,next_no,snapshot,op,fingerprint,verb) RETURNING app.learning_versions.id INTO version_id;
    INSERT INTO app.learning_outbox(version_id,workspace_id,owner_id,record_id,version_no,event)
        VALUES(version_id,space,person,object_id,next_no,'LEARNING_RECORD_SAVED');
    RETURN QUERY SELECT version_id,next_no;
END $$;
REVOKE ALL ON FUNCTION app.learning_parts(text,jsonb),app.learning_paragraph_visible(uuid,text,jsonb,integer),
    app.learning_proof_roots(uuid,jsonb,text),app.learning_evidence_status(uuid,text,jsonb,boolean),
    app.learning_texts(text,jsonb),app.learning_record_refs(jsonb),app.learning_ref_info(uuid,jsonb),
    app.learning_lock_record(uuid,uuid),app.learning_lock_action(uuid,uuid),app.learning_ref_children(uuid,jsonb),
    app.learning_dependencies(uuid,jsonb),app.learning_observation(uuid,jsonb),app.learning_dependency_stamp(uuid,jsonb),app.learning_lock_dependencies(uuid,jsonb),
    app.publish_learning_version(uuid,uuid,text,integer,uuid,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.learning_parts(text,jsonb),app.learning_paragraph_visible(uuid,text,jsonb,integer),
    app.learning_proof_roots(uuid,jsonb,text),app.learning_evidence_status(uuid,text,jsonb,boolean),
    app.learning_texts(text,jsonb),app.learning_record_refs(jsonb),app.learning_ref_info(uuid,jsonb),
    app.learning_lock_record(uuid,uuid),app.learning_lock_action(uuid,uuid),app.learning_ref_children(uuid,jsonb),
    app.learning_dependencies(uuid,jsonb),app.learning_observation(uuid,jsonb),app.learning_dependency_stamp(uuid,jsonb),app.learning_lock_dependencies(uuid,jsonb),
    app.publish_learning_version(uuid,uuid,text,integer,uuid,text,text,jsonb) TO mwb_app;
