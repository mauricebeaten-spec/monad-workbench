-- P05 private source deletion. The receipt, tombstone and physical cleanup list have no user text.
CREATE TABLE app.data_deletions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES app.workspaces(id),
    owner_id text NOT NULL REFERENCES authn."user"(id), object_kind text NOT NULL
        CHECK(object_kind IN ('DOCUMENT','MEETING','LEARNING','EXPERIMENT','REVIEW')), object_id uuid NOT NULL,
    base_version integer NOT NULL CHECK(base_version>0), member_epoch integer NOT NULL,
    preview_key uuid NOT NULL, confirm_key uuid, token_hash text NOT NULL CHECK(token_hash ~ '^[0-9a-f]{64}$'),
    impact jsonb NOT NULL, impact_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '10 minutes', confirmed_at timestamptz,
    completed_at timestamptz, status text NOT NULL DEFAULT 'PREVIEW' CHECK(status IN ('PREVIEW','CLEANUP_PENDING','DELETED')),
    UNIQUE(owner_id,preview_key), UNIQUE(owner_id,confirm_key), UNIQUE(id,workspace_id,owner_id),
    CHECK((status='PREVIEW')=(confirm_key IS NULL) AND (status='PREVIEW')=(confirmed_at IS NULL)
        AND (status='DELETED')=(completed_at IS NOT NULL))
);
CREATE TABLE app.data_deletion_tombstones (
    deletion_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, owner_id text NOT NULL,
    object_kind text NOT NULL, object_id uuid NOT NULL, base_version integer NOT NULL,
    deleted_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(object_kind,object_id),
    UNIQUE(deletion_id,workspace_id,owner_id),
    FOREIGN KEY(deletion_id,workspace_id,owner_id) REFERENCES app.data_deletions(id,workspace_id,owner_id)
);
CREATE TABLE app.data_deletion_files (
    deletion_id uuid NOT NULL REFERENCES app.data_deletion_tombstones(deletion_id), object_id uuid NOT NULL,
    size_bytes bigint, sha256 text, PRIMARY KEY(deletion_id,object_id),
    CHECK((size_bytes IS NULL)=(sha256 IS NULL) AND size_bytes>=0 AND sha256 ~ '^[0-9a-f]{64}$')
);
CREATE TABLE app.data_deletion_dependencies (
    deletion_id uuid NOT NULL, workspace_id uuid NOT NULL, owner_id text NOT NULL,
    source_kind text NOT NULL, source_id uuid NOT NULL, source_version integer NOT NULL,
    PRIMARY KEY(deletion_id,source_kind,source_id,source_version),
    FOREIGN KEY(deletion_id,workspace_id,owner_id) REFERENCES app.data_deletion_tombstones(deletion_id,workspace_id,owner_id)
);
CREATE INDEX data_dependency_lookup ON app.data_deletion_dependencies(workspace_id,owner_id,source_kind,source_id,source_version);
CREATE TABLE app.data_deleted_task_sources (
    task_id uuid PRIMARY KEY, workspace_id uuid NOT NULL, owner_id text NOT NULL, deletion_id uuid NOT NULL,
    source_kind text NOT NULL CHECK(source_kind IN ('MEETING','REVIEW')), source_id uuid NOT NULL, time_value jsonb,
    FOREIGN KEY(workspace_id,task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE CASCADE,
    FOREIGN KEY(deletion_id,workspace_id,owner_id) REFERENCES app.data_deletion_tombstones(deletion_id,workspace_id,owner_id)
);
CREATE TABLE app.data_deleted_ability_history (
    deletion_id uuid NOT NULL REFERENCES app.data_deletion_tombstones(deletion_id), ordinal integer NOT NULL,
    from_state text NOT NULL,to_state text NOT NULL,changed_at timestamptz NOT NULL, PRIMARY KEY(deletion_id,ordinal)
);
-- Only the former UUID and its original operation namespace survive idempotency cleanup.
CREATE TABLE app.data_retired_operations (
    owner_id text NOT NULL, namespace text NOT NULL, operation_key uuid NOT NULL,
    PRIMARY KEY(owner_id,namespace,operation_key)
);
ALTER TABLE app.data_deletions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.data_deletion_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.data_deletion_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.data_deletion_dependencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.data_deleted_task_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.data_deleted_ability_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.data_retired_operations ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_deletion_metadata ON app.data_deletions FOR SELECT TO mwb_app USING(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY own_deletion_tombstone ON app.data_deletion_tombstones FOR SELECT TO mwb_app USING(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY own_deleted_task_source ON app.data_deleted_task_sources FOR SELECT TO mwb_app USING(owner_id=app.actor() AND app.member(workspace_id));
GRANT SELECT(id,workspace_id,owner_id,object_kind,object_id,base_version,impact,created_at,expires_at,confirmed_at,completed_at,status)
    ON app.data_deletions TO mwb_app;
GRANT SELECT ON app.data_deletion_tombstones,app.data_deleted_task_sources TO mwb_app;

CREATE FUNCTION app.data_ref_kind(ref jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
    SELECT CASE split_part(ref->>'locator','/',1) WHEN 'filename' THEN 'DOCUMENT' WHEN 'source_label' THEN 'DOCUMENT'
        WHEN 'pdf' THEN 'DOCUMENT' WHEN 'word' THEN 'DOCUMENT' WHEN 'meeting' THEN 'MEETING'
        WHEN 'learning' THEN 'LEARNING' WHEN 'experiment' THEN 'EXPERIMENT' WHEN 'review' THEN 'REVIEW' END
$$;
CREATE FUNCTION app.data_source_deleted(space uuid,source uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
    SELECT app.member(space) AND EXISTS(SELECT FROM app.data_deletion_tombstones t
        WHERE t.workspace_id=space AND t.owner_id=app.actor() AND t.object_id=source)
$$;
CREATE FUNCTION app.data_evidence_deleted(space uuid,ref jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
    SELECT app.member(space) AND (EXISTS(SELECT FROM app.data_deletion_tombstones t WHERE t.workspace_id=space
        AND t.owner_id=app.actor() AND t.object_kind=app.data_ref_kind(ref) AND t.object_id::text=lower(ref->>'source_id'))
        OR EXISTS(SELECT FROM app.data_deletion_dependencies d WHERE d.workspace_id=space AND d.owner_id=app.actor()
          AND d.source_kind=app.data_ref_kind(ref) AND d.source_id::text=lower(ref->>'source_id') AND d.source_version::text=ref->>'source_version'))
$$;
REVOKE ALL ON FUNCTION app.data_ref_kind(jsonb),app.data_source_deleted(uuid,uuid),app.data_evidence_deleted(uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.data_source_deleted(uuid,uuid),app.data_evidence_deleted(uuid,jsonb) TO mwb_app;

-- 060 can project its restricted export manifests here without being a migration dependency of 059.
CREATE VIEW app.data_deletion_export_inputs AS SELECT NULL::uuid workspace_id,NULL::text owner_id,NULL::text object_kind,
    NULL::uuid object_id,NULL::uuid export_id,NULL::text revision WHERE false;
REVOKE ALL ON app.data_deletion_export_inputs FROM PUBLIC,mwb_app,mwb_worker;
CREATE FUNCTION app.lock_data_deletion_exports(space uuid,ids uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN RETURN; END $$;
REVOKE ALL ON FUNCTION app.lock_data_deletion_exports(uuid,uuid[]) FROM PUBLIC;

-- Follow immutable source/version relationships even when some other reference was already withdrawn.
-- Accepted tasks retain their own business content. Only their former meeting/review source edge is detached.
CREATE FUNCTION app.data_deletion_plan(space uuid,target_kind text,target uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    WITH RECURSIVE versions(kind,sid,num,vid,body) AS MATERIALIZED (
        SELECT 'DOCUMENT',v.document_id,v.version_no,v.id,NULL::jsonb FROM app.document_versions v
          WHERE target_kind='DOCUMENT' AND v.workspace_id=space AND v.owner_id=app.actor() AND v.document_id=target
        UNION ALL SELECT 'MEETING',v.note_id,v.version_no,v.id,jsonb_build_object('source_refs',v.source_refs)
          FROM app.meeting_note_versions v WHERE v.workspace_id=space AND v.owner_id=app.actor()
        UNION ALL SELECT r.kind,v.record_id,v.version_no,v.id,v.body FROM app.learning_versions v
          JOIN app.learning_records r ON (r.id,r.workspace_id,r.owner_id)=(v.record_id,v.workspace_id,v.owner_id)
          WHERE v.workspace_id=space AND v.owner_id=app.actor()
    ), edges AS MATERIALIZED (
        SELECT v.kind,v.sid,v.num,v.vid,app.data_ref_kind(ref) AS input_kind,lower(ref->>'source_id') AS input_id,
            ref->>'source_version' AS input_num FROM versions v CROSS JOIN LATERAL app.learning_record_refs(v.body) refs(ref)
    ), affected(kind,sid,num,vid) AS (
        SELECT v.kind,v.sid,v.num,v.vid FROM versions v WHERE v.kind=target_kind AND v.sid=target
        UNION SELECT e.kind,e.sid,e.num,e.vid FROM edges e JOIN affected a
          ON (e.input_kind,e.input_id,e.input_num)=(a.kind,a.sid::text,a.num::text)
    ), jobs(family,id) AS MATERIALIZED (
        SELECT 'MEETING',j.id FROM app.meeting_jobs j JOIN affected a ON (a.kind,a.sid,a.num)=('MEETING',j.note_id,j.source_version)
          WHERE j.workspace_id=space AND j.owner_id=app.actor()
        UNION ALL SELECT 'LEARNING',j.id FROM app.learning_jobs j JOIN affected a ON a.kind IN ('LEARNING','EXPERIMENT','REVIEW')
          AND (a.sid,a.num)=(j.record_id,j.source_version) WHERE j.workspace_id=space AND j.owner_id=app.actor()
    ), proposals(family,id,revision,status) AS MATERIALIZED (
        SELECT j.family,p.id,p.revision,p.status FROM jobs j JOIN app.meeting_proposals p ON j.family='MEETING' AND p.job_id=j.id
        UNION ALL SELECT j.family,p.id,p.revision,p.status FROM jobs j JOIN app.learning_proposals p ON j.family='LEARNING' AND p.job_id=j.id
    ), erased_sections AS MATERIALIZED (
        SELECT v.vid,t.ord,t.s FROM versions v CROSS JOIN LATERAL jsonb_array_elements(v.body->'sections') WITH ORDINALITY AS t(s,ord)
        WHERE v.kind='LEARNING' AND (v.kind,v.sid)<>(target_kind,target) AND t.s->>'content_origin'='AI_EXTENSION'
          AND t.s->'source_deleted' IS DISTINCT FROM 'true'::jsonb AND (EXISTS(SELECT FROM proposals p
            WHERE p.family='LEARNING' AND p.id::text=t.s->>'confirmation_id') OR EXISTS(
              SELECT FROM jsonb_array_elements(t.s->'source_refs') refs(ref) JOIN affected a
                ON (a.kind,a.sid::text,a.num::text)=(app.data_ref_kind(ref),lower(ref->>'source_id'),ref->>'source_version')))
    ), erased_reasons AS MATERIALIZED (
        SELECT v.vid,t.ord FROM versions v CROSS JOIN LATERAL jsonb_array_elements(v.body->'ability_history') WITH ORDINALITY AS t(h,ord)
        WHERE v.kind='LEARNING' AND (v.kind,v.sid)<>(target_kind,target) AND t.h->'evidence_deleted' IS DISTINCT FROM 'true'::jsonb
          AND EXISTS(SELECT FROM jsonb_array_elements(t.h->'evidence_refs') refs(ref) JOIN affected a
            ON (a.kind,a.sid::text,a.num::text)=(app.data_ref_kind(ref),lower(ref->>'source_id'),ref->>'source_version'))
    ), retained(kind,sid) AS MATERIALIZED (
        SELECT DISTINCT a.kind,a.sid FROM affected a WHERE (a.kind,a.sid)<>(target_kind,target)
    ), entries(category,item) AS (
        SELECT 'versions',jsonb_build_array(a.vid,a.num) FROM affected a WHERE (a.kind,a.sid)=(target_kind,target)
        UNION ALL SELECT 'affected_versions',jsonb_build_array(a.kind,a.sid,a.num,a.vid) FROM affected a WHERE (a.kind,a.sid)<>(target_kind,target)
        UNION ALL SELECT 'files',jsonb_build_array(u.id,u.size_bytes,u.sha256,u.completed,u.init_key,u.finish_key)
          FROM app.document_uploads u WHERE target_kind='DOCUMENT' AND u.document_id=target AND u.workspace_id=space AND u.owner_id=app.actor()
        UNION ALL SELECT 'text_versions',to_jsonb(v.id) FROM app.document_versions v WHERE target_kind='DOCUMENT' AND v.document_id=target
          AND v.owner_id=app.actor() AND v.workspace_id=space AND v.extracted->>'status'='TEXT' AND EXISTS(
            SELECT FROM jsonb_array_elements(v.extracted->'fragments') f WHERE f->>'text'~'[^[:space:]]')
        UNION ALL SELECT 'extracted_text_fragments',jsonb_build_array(v.id,t.ord) FROM app.document_versions v
          CROSS JOIN LATERAL jsonb_array_elements(v.extracted->'fragments') WITH ORDINALITY t(f,ord) WHERE target_kind='DOCUMENT'
          AND v.document_id=target AND v.owner_id=app.actor() AND v.workspace_id=space AND v.extracted->>'status'='TEXT' AND t.f->>'text'~'[^[:space:]]'
        UNION ALL SELECT 'jobs',jsonb_build_array(family,id) FROM jobs
        UNION ALL SELECT 'proposals',jsonb_build_array(family,id,revision,status) FROM proposals
        UNION ALL SELECT 'events',jsonb_build_array('MEETING',e.operation_key) FROM app.meeting_ai_events e JOIN jobs j ON j.family='MEETING' AND j.id=e.job_id
        UNION ALL SELECT 'events',jsonb_build_array('LEARNING',e.operation_key) FROM app.learning_ai_events e JOIN jobs j ON j.family='LEARNING' AND j.id=e.job_id
        UNION ALL SELECT 'preserved_tasks',jsonb_build_array('MEETING',s.note_id,s.task_id) FROM app.meeting_task_sources s JOIN jobs j ON j.family='MEETING' AND s.job_id=j.id
        UNION ALL SELECT 'preserved_tasks',jsonb_build_array('REVIEW',s.record_id,s.task_id) FROM app.learning_task_sources s JOIN jobs j ON j.family='LEARNING' AND s.job_id=j.id
        UNION ALL SELECT 'redacted_sections',jsonb_build_array(s.vid,s.ord) FROM erased_sections s
        UNION ALL SELECT 'redacted_reasons',jsonb_build_array(h.vid,h.ord) FROM erased_reasons h
        UNION ALL SELECT 'ability_history_entries',jsonb_build_array(t.ord,t.h->>'from_state',t.h->>'to_state',t.h->>'at')
          FROM app.learning_records r JOIN versions v ON (v.kind,v.sid,v.num)=(r.kind,r.id,r.latest)
          CROSS JOIN LATERAL jsonb_array_elements(v.body->'ability_history') WITH ORDINALITY AS t(h,ord)
          WHERE target_kind='LEARNING' AND r.kind='LEARNING' AND r.id=target AND r.workspace_id=space AND r.owner_id=app.actor()
        UNION ALL SELECT CASE a.kind WHEN 'MEETING' THEN 'preserved_meetings' WHEN 'LEARNING' THEN 'preserved_learning_items'
            WHEN 'EXPERIMENT' THEN 'preserved_experiments' ELSE 'preserved_reviews' END,to_jsonb(a.sid) FROM retained a
        UNION ALL SELECT 'preserved_ability_transitions',jsonb_build_array(r.id,t.ord) FROM app.learning_records r
          JOIN versions v ON (v.kind,v.sid,v.num)=(r.kind,r.id,r.latest)
          CROSS JOIN LATERAL jsonb_array_elements(v.body->'ability_history') WITH ORDINALITY t(h,ord)
          WHERE r.kind='LEARNING' AND r.workspace_id=space AND r.owner_id=app.actor() AND (
            (r.kind,r.id)=(target_kind,target) OR EXISTS(SELECT FROM retained a WHERE (a.kind,a.sid)=(r.kind,r.id)))
        UNION ALL SELECT 'search_passages',jsonb_build_array('DOCUMENT',p.version_id,p.ordinal) FROM app.document_search_passages p
          WHERE target_kind='DOCUMENT' AND p.source_id=target AND p.workspace_id=space AND p.owner_id=app.actor()
        UNION ALL SELECT 'search_passages',jsonb_build_array('MEETING',p.version_id,p.ordinal) FROM app.meeting_search_passages p
          WHERE target_kind='MEETING' AND p.source_id=target AND p.workspace_id=space AND p.owner_id=app.actor()
        UNION ALL SELECT 'search_passages',jsonb_build_array('LEARNING',p.version_id,p.ordinal) FROM app.learning_search_passages p
          WHERE p.workspace_id=space AND p.owner_id=app.actor() AND ((target_kind IN ('LEARNING','EXPERIMENT','REVIEW') AND p.source_id=target)
            OR (p.origin='AI_EXTENSION' AND EXISTS(SELECT FROM erased_sections s JOIN versions v ON v.vid=s.vid
              CROSS JOIN LATERAL app.learning_parts(v.kind,v.body) part WHERE s.vid=p.version_id AND part.ordinal=p.ordinal AND part.section_body=s.s)))
        UNION ALL SELECT DISTINCT 'exports',jsonb_build_array(x.export_id,x.revision) FROM app.data_deletion_export_inputs x
          JOIN affected a ON (a.kind,a.sid)=(x.object_kind,x.object_id) WHERE x.workspace_id=space AND x.owner_id=app.actor()
    ), operations(namespace,op) AS (
        SELECT 'AI',item->>1 FROM entries WHERE category='events'
        UNION SELECT 'DOCUMENT_INIT',item->>4 FROM entries WHERE category='files'
        UNION SELECT 'DOCUMENT_COMPLETE',item->>5 FROM entries WHERE category='files' AND item->>5 IS NOT NULL
        UNION SELECT 'MEETING',v.operation_key::text FROM app.meeting_note_versions v WHERE target_kind='MEETING'
          AND v.note_id=target AND v.owner_id=app.actor() AND v.workspace_id=space
        UNION SELECT 'LEARNING',v.operation_key::text FROM app.learning_versions v WHERE target_kind IN ('LEARNING','EXPERIMENT','REVIEW')
          AND v.record_id=target AND v.owner_id=app.actor() AND v.workspace_id=space
    ), all_entries AS (SELECT * FROM entries UNION ALL SELECT 'retired_operations',jsonb_build_array(namespace,op) FROM operations),
    grouped AS (SELECT category,jsonb_agg(item ORDER BY item) AS items FROM all_entries GROUP BY category)
    SELECT COALESCE(jsonb_object_agg(category,items),'{}'::jsonb) FROM grouped
$$;
REVOKE ALL ON FUNCTION app.data_deletion_plan(uuid,text,uuid) FROM PUBLIC;

-- All P05 source publications and draft decisions hold document_lock_member FOR SHARE through commit.
-- A deletion takes the conflicting lock in the same order, then rechecks the head and the entire impact graph.
CREATE FUNCTION app.data_lock_deletion_source(space uuid,requested_kind text,source uuid,base integer) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE epoch integer; current_version integer;
BEGIN
    SELECT m.auth_epoch INTO epoch FROM app.memberships m WHERE m.workspace_id=space AND m.user_id=app.actor() AND m.status='ACTIVE' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PD404',MESSAGE='NOT_FOUND'; END IF;
    IF requested_kind='DOCUMENT' THEN
        SELECT d.latest INTO current_version FROM app.document_files d WHERE d.workspace_id=space AND d.owner_id=app.actor() AND d.id=source FOR UPDATE;
    ELSIF requested_kind='MEETING' THEN
        SELECT n.latest INTO current_version FROM app.meeting_notes n WHERE n.workspace_id=space AND n.owner_id=app.actor() AND n.id=source FOR UPDATE;
    ELSE
        SELECT r.latest INTO current_version FROM app.learning_records r WHERE r.workspace_id=space AND r.owner_id=app.actor() AND r.id=source AND r.kind=requested_kind FOR UPDATE;
    END IF;
    IF current_version IS NULL THEN RAISE EXCEPTION USING ERRCODE='PD404',MESSAGE='NOT_FOUND'; END IF;
    IF current_version IS DISTINCT FROM base THEN RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='VERSION_CONFLICT'; END IF;
    RETURN epoch;
END $$;
CREATE FUNCTION app.prepare_data_deletion(space uuid,kind text,source uuid,base integer,op uuid,token_digest text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE previous app.data_deletions; epoch integer; plan jsonb; counts jsonb; new_id uuid;
BEGIN
    IF op IS NULL OR token_digest IS NULL OR token_digest!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION USING ERRCODE='PD400',MESSAGE='INVALID_REQUEST'; END IF;
    IF NOT app.member(space) THEN RAISE EXCEPTION USING ERRCODE='PD404',MESSAGE='NOT_FOUND'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(app.actor()||':deletion-preview:'||op::text,0));
    SELECT * INTO previous FROM app.data_deletions d WHERE d.owner_id=app.actor() AND d.preview_key=op;
    IF FOUND THEN
        IF (previous.workspace_id,previous.object_kind,previous.object_id,previous.base_version,previous.token_hash)
            IS DISTINCT FROM (space,kind,source,base,token_digest) THEN RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='IDEMPOTENCY_CONFLICT'; END IF;
        IF previous.status='PREVIEW' THEN
            epoch:=app.data_lock_deletion_source(space,kind,source,base);
            IF epoch<>previous.member_epoch THEN RAISE EXCEPTION USING ERRCODE='PD403',MESSAGE='AUTHORIZATION_CHANGED'; END IF;
            IF previous.expires_at<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='PD410',MESSAGE='PREVIEW_EXPIRED'; END IF;
        END IF;
        RETURN previous.id;
    END IF;
    epoch:=app.data_lock_deletion_source(space,kind,source,base);
    plan:=app.data_deletion_plan(space,kind,source);
    SELECT jsonb_object_agg(category,COALESCE(jsonb_array_length(plan->category),0)) INTO counts FROM unnest(ARRAY[
        'versions','files','search_passages','jobs','proposals','affected_versions','preserved_tasks',
        'ability_history_entries','redacted_sections','redacted_reasons','exports','text_versions','extracted_text_fragments',
        'retired_operations','preserved_meetings','preserved_learning_items','preserved_experiments','preserved_reviews','preserved_ability_transitions']) t(category);
    INSERT INTO app.data_deletions(workspace_id,owner_id,object_kind,object_id,base_version,member_epoch,preview_key,token_hash,impact,impact_hash)
        VALUES(space,app.actor(),kind,source,base,epoch,op,token_digest,counts,encode(sha256(convert_to(plan::text,'UTF8')),'hex')) RETURNING id INTO new_id;
    RETURN new_id;
END $$;

-- A scrubbed section still reserves its original paragraph coordinates. Empty rows contribute to numbering only.
CREATE OR REPLACE FUNCTION app.learning_parts(kind text,body jsonb)
RETURNS TABLE(ordinal integer,field text,origin text,original text,section_body jsonb)
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
    WITH fields(pos,name,provenance,raw,section) AS (
        SELECT ord::integer,'section',s->>'content_origin',s->>'text',s
        FROM jsonb_array_elements(COALESCE(body->'sections','[]')) WITH ORDINALITY AS t(s,ord) WHERE kind='LEARNING'
        UNION ALL SELECT ord::integer,name,'PERSONAL_UNDERSTANDING',body->>name,NULL::jsonb
        FROM unnest(CASE kind WHEN 'EXPERIMENT' THEN ARRAY['hypothesis','method','outcome','scenario']
            WHEN 'REVIEW' THEN ARRAY['what_worked','actual_effect','deviation','next_step'] ELSE ARRAY[]::text[] END)
            WITH ORDINALITY AS t(name,ord)
    ), lines AS (
        SELECT f.pos,t.n,f.name,f.provenance,t.line,f.section FROM fields f
        CROSS JOIN LATERAL regexp_split_to_table(f.raw,E'\\r\\n|\\r|\\n') WITH ORDINALITY AS t(line,n) WHERE t.line ~ '[^[:space:]]'
        UNION ALL SELECT f.pos,n,f.name,f.provenance,NULL,f.section FROM fields f
        CROSS JOIN LATERAL generate_series(1,(f.section->>'deleted_paragraphs')::integer) n WHERE f.section @> '{"source_deleted":true}'::jsonb
    ), numbered AS (SELECT (row_number() OVER (ORDER BY pos,n))::integer AS num,name,provenance,line,section FROM lines)
    SELECT 0,'title','PERSONAL_UNDERSTANDING',body->>'title',NULL::jsonb WHERE (body->>'title') ~ '[^[:space:]]'
    UNION ALL SELECT num,name,provenance,line,section FROM numbered WHERE line IS NOT NULL ORDER BY 1
$$;
-- Permit only a previously persisted redaction to be carried forward when editing other, surviving content.
DO $migration$
DECLARE definition text:=pg_get_functiondef('app.publish_learning_version(uuid,uuid,text,integer,uuid,text,text,jsonb)'::regprocedure);
    anchor text:=$a$(s->>'text'!~'[^[:space:]]' AND COALESCE(s->>'link','')!~'[^[:space:]]')$a$;
    replacement text:=$a$(s->>'text'!~'[^[:space:]]' AND COALESCE(s->>'link','')!~'[^[:space:]]' AND NOT
        (s @> '{"content_origin":"AI_EXTENSION","source_deleted":true}'::jsonb AND prior_sections @> jsonb_build_array(s)))$a$;
BEGIN
    IF length(definition)-length(replace(definition,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'LEARNING_SECTION_CHECK_SHAPE_CHANGED'; END IF;
    EXECUTE replace(definition,anchor,replacement);
END $migration$;

CREATE FUNCTION app.redact_deletion_dependents(plan jsonb,request_id uuid,space uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE version_id uuid; body_before jsonb; body_after jsonb; transformed jsonb; rebuild uuid;
BEGIN
    FOR version_id IN SELECT DISTINCT (e->>0)::uuid FROM jsonb_array_elements(
        COALESCE(plan->'redacted_sections','[]')||COALESCE(plan->'redacted_reasons','[]')) t(e)
    LOOP
        SELECT v.body INTO STRICT body_before FROM app.learning_versions v WHERE v.id=version_id AND v.workspace_id=space AND v.owner_id=app.actor() FOR UPDATE;
        body_after:=body_before;
        IF EXISTS(SELECT FROM jsonb_array_elements(plan->'redacted_sections') e WHERE e->>0=version_id::text) THEN
            SELECT jsonb_agg(CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(plan->'redacted_sections') e
                        WHERE e->>0=version_id::text AND (e->>1)::integer=t.ord)
                THEN jsonb_build_object('content_origin','AI_EXTENSION','text','','source_deleted',true,'source_refs',s->'source_refs',
                    'deleted_paragraphs',(SELECT count(*) FROM regexp_split_to_table(s->>'text',E'\\r\\n|\\r|\\n') lines(line) WHERE line ~ '[^[:space:]]'))
                ELSE s END ORDER BY t.ord) INTO transformed FROM jsonb_array_elements(body_before->'sections') WITH ORDINALITY AS t(s,ord);
            body_after:=jsonb_set(body_after,'{sections}',transformed);
        END IF;
        IF EXISTS(SELECT FROM jsonb_array_elements(plan->'redacted_reasons') e WHERE e->>0=version_id::text) THEN
            SELECT jsonb_agg(CASE WHEN EXISTS(SELECT FROM jsonb_array_elements(plan->'redacted_reasons') e
                WHERE e->>0=version_id::text AND (e->>1)::integer=t.ord)
                THEN h||jsonb_build_object('reason','','evidence_deleted',true) ELSE h END ORDER BY t.ord)
                INTO transformed FROM jsonb_array_elements(body_before->'ability_history') WITH ORDINALITY AS t(h,ord);
            body_after:=jsonb_set(body_after,'{ability_history}',transformed);
        END IF;
        UPDATE app.learning_versions v SET body=body_after,request_hash=encode(sha256(convert_to(request_id::text||'/'||v.id::text,'UTF8')),'hex')
            WHERE v.id=version_id AND v.workspace_id=space AND v.owner_id=app.actor();
    END LOOP;
    FOR rebuild IN SELECT DISTINCT r.id FROM app.learning_versions v JOIN app.learning_records r
        ON (r.id,r.workspace_id,r.owner_id,r.latest)=(v.record_id,v.workspace_id,v.owner_id,v.version_no)
        JOIN jsonb_array_elements(plan->'redacted_sections') e ON (e->>0)::uuid=v.id WHERE v.workspace_id=space AND v.owner_id=app.actor()
    LOOP PERFORM app.refresh_learning_search(space,app.actor(),rebuild); END LOOP;
END $$;

CREATE FUNCTION app.apply_data_deletion(d app.data_deletions,plan jsonb) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE meeting_jobs uuid[]; learning_jobs uuid[];
BEGIN
    SELECT COALESCE(array_agg((e->>1)::uuid) FILTER(WHERE e->>0='MEETING'),'{}'),
        COALESCE(array_agg((e->>1)::uuid) FILTER(WHERE e->>0='LEARNING'),'{}') INTO meeting_jobs,learning_jobs
        FROM jsonb_array_elements(plan->'jobs') e;
    INSERT INTO app.data_deletion_tombstones(deletion_id,workspace_id,owner_id,object_kind,object_id,base_version)
        VALUES(d.id,d.workspace_id,d.owner_id,d.object_kind,d.object_id,d.base_version);
    INSERT INTO app.data_deletion_files(deletion_id,object_id,size_bytes,sha256)
        SELECT d.id,(e->>0)::uuid,(e->>1)::bigint,e->>2 FROM jsonb_array_elements(plan->'files') e;
    INSERT INTO app.data_deletion_dependencies(deletion_id,workspace_id,owner_id,source_kind,source_id,source_version)
        SELECT d.id,d.workspace_id,d.owner_id,e->>0,(e->>1)::uuid,(e->>2)::integer FROM jsonb_array_elements(plan->'affected_versions') e;
    INSERT INTO app.data_deleted_ability_history(deletion_id,ordinal,from_state,to_state,changed_at)
        SELECT d.id,(e->>0)::integer,e->>1,e->>2,(e->>3)::timestamptz FROM jsonb_array_elements(plan->'ability_history_entries') e;
    INSERT INTO app.data_deleted_task_sources(task_id,workspace_id,owner_id,deletion_id,source_kind,source_id,time_value)
        SELECT (e->>2)::uuid,d.workspace_id,d.owner_id,d.id,e->>0,(e->>1)::uuid,CASE s.time_value->>'kind'
            WHEN 'DATE_ONLY' THEN s.time_value WHEN 'ZONED_DATETIME' THEN s.time_value
            WHEN 'TIME_WINDOW' THEN (s.time_value-'raw_text')||jsonb_build_object('raw_text','已确认时间窗') END
        FROM jsonb_array_elements(plan->'preserved_tasks') e LEFT JOIN app.meeting_task_sources s
          ON e->>0='MEETING' AND s.task_id=(e->>2)::uuid AND s.workspace_id=d.workspace_id AND s.owner_id=d.owner_id;
    INSERT INTO app.data_retired_operations(owner_id,namespace,operation_key)
        SELECT d.owner_id,e->>0,(e->>1)::uuid FROM jsonb_array_elements(plan->'retired_operations') e;
    DELETE FROM app.meeting_task_sources s WHERE s.workspace_id=d.workspace_id AND s.owner_id=d.owner_id AND s.job_id=ANY(meeting_jobs);
    DELETE FROM app.learning_task_sources s WHERE s.workspace_id=d.workspace_id AND s.owner_id=d.owner_id AND s.job_id=ANY(learning_jobs);
    DELETE FROM app.meeting_ai_events e WHERE e.workspace_id=d.workspace_id AND e.owner_id=d.owner_id AND e.job_id=ANY(meeting_jobs);
    DELETE FROM app.learning_ai_events e WHERE e.workspace_id=d.workspace_id AND e.owner_id=d.owner_id AND e.job_id=ANY(learning_jobs);
    DELETE FROM app.meeting_proposals p WHERE p.workspace_id=d.workspace_id AND p.owner_id=d.owner_id AND p.job_id=ANY(meeting_jobs);
    DELETE FROM app.learning_proposals p WHERE p.workspace_id=d.workspace_id AND p.owner_id=d.owner_id AND p.job_id=ANY(learning_jobs);
    DELETE FROM app.meeting_jobs j WHERE j.workspace_id=d.workspace_id AND j.owner_id=d.owner_id AND j.id=ANY(meeting_jobs);
    DELETE FROM app.learning_jobs j WHERE j.workspace_id=d.workspace_id AND j.owner_id=d.owner_id AND j.id=ANY(learning_jobs);
    PERFORM app.redact_deletion_dependents(plan,d.id,d.workspace_id);
    IF d.object_kind='DOCUMENT' THEN
        DELETE FROM app.document_outbox o USING app.document_versions v WHERE o.version_id=v.id AND v.document_id=d.object_id AND v.workspace_id=d.workspace_id AND v.owner_id=d.owner_id;
        DELETE FROM app.document_versions v WHERE v.document_id=d.object_id AND v.workspace_id=d.workspace_id AND v.owner_id=d.owner_id;
        DELETE FROM app.document_uploads u WHERE u.document_id=d.object_id AND u.workspace_id=d.workspace_id AND u.owner_id=d.owner_id;
        DELETE FROM app.document_files f WHERE f.id=d.object_id AND f.workspace_id=d.workspace_id AND f.owner_id=d.owner_id;
    ELSIF d.object_kind='MEETING' THEN
        DELETE FROM app.meeting_notes n WHERE n.id=d.object_id AND n.workspace_id=d.workspace_id AND n.owner_id=d.owner_id;
    ELSE
        DELETE FROM app.learning_outbox o WHERE o.record_id=d.object_id AND o.workspace_id=d.workspace_id AND o.owner_id=d.owner_id;
        DELETE FROM app.learning_versions v WHERE v.record_id=d.object_id AND v.workspace_id=d.workspace_id AND v.owner_id=d.owner_id;
        DELETE FROM app.learning_records r WHERE r.id=d.object_id AND r.workspace_id=d.workspace_id AND r.owner_id=d.owner_id AND r.kind=d.object_kind;
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='SOURCE_CHANGED'; END IF;
    UPDATE app.document_search_scopes s SET generation=gen_random_uuid() WHERE s.workspace_id=d.workspace_id AND s.owner_id=d.owner_id;
END $$;

CREATE FUNCTION app.confirm_data_deletion(request_id uuid,base integer,op uuid,token_digest text,confirmed boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE d app.data_deletions; space uuid; epoch integer; plan jsonb; pending boolean;
BEGIN
    IF confirmed IS DISTINCT FROM true OR op IS NULL THEN RAISE EXCEPTION USING ERRCODE='PD400',MESSAGE='CONFIRMATION_REQUIRED'; END IF;
    SELECT x.workspace_id INTO space FROM app.data_deletions x WHERE x.id=request_id AND x.owner_id=app.actor() AND app.member(x.workspace_id);
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PD404',MESSAGE='NOT_FOUND'; END IF;
    SELECT m.auth_epoch INTO epoch FROM app.memberships m WHERE m.workspace_id=space AND m.user_id=app.actor() AND m.status='ACTIVE' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PD404',MESSAGE='NOT_FOUND'; END IF;
    SELECT * INTO STRICT d FROM app.data_deletions x WHERE x.id=request_id AND x.workspace_id=space AND x.owner_id=app.actor() FOR UPDATE;
    IF d.token_hash IS DISTINCT FROM token_digest OR d.base_version IS DISTINCT FROM base THEN
        RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='CONFIRMATION_MISMATCH'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(app.actor()||':deletion-confirm:'||op::text,0));
    IF d.status<>'PREVIEW' THEN
        IF d.confirm_key IS DISTINCT FROM op THEN RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='IDEMPOTENCY_CONFLICT'; END IF;
        RETURN;
    END IF;
    IF EXISTS(SELECT FROM app.data_deletions x WHERE x.owner_id=app.actor() AND x.confirm_key=op) THEN
        RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='IDEMPOTENCY_CONFLICT'; END IF;
    IF d.member_epoch<>epoch THEN RAISE EXCEPTION USING ERRCODE='PD403',MESSAGE='AUTHORIZATION_CHANGED'; END IF;
    IF d.expires_at<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='PD410',MESSAGE='PREVIEW_EXPIRED'; END IF;
    PERFORM app.data_lock_deletion_source(d.workspace_id,d.object_kind,d.object_id,d.base_version);
    plan:=app.data_deletion_plan(d.workspace_id,d.object_kind,d.object_id);
    IF plan?'exports' THEN
        PERFORM app.lock_data_deletion_exports(d.workspace_id,ARRAY(SELECT DISTINCT (e->>0)::uuid FROM jsonb_array_elements(plan->'exports') e));
        plan:=app.data_deletion_plan(d.workspace_id,d.object_kind,d.object_id);
    END IF;
    IF d.impact_hash<>encode(sha256(convert_to(plan::text,'UTF8')),'hex') THEN
        RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='IMPACT_CHANGED'; END IF;
    IF d.expires_at<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='PD410',MESSAGE='PREVIEW_EXPIRED'; END IF;
    PERFORM app.apply_data_deletion(d,plan);
    pending:=EXISTS(SELECT FROM app.data_deletion_files f WHERE f.deletion_id=d.id);
    UPDATE app.data_deletions x SET confirm_key=op,confirmed_at=clock_timestamp(),
        status=CASE WHEN pending THEN 'CLEANUP_PENDING' ELSE 'DELETED' END,
        completed_at=CASE WHEN NOT pending THEN clock_timestamp() END WHERE x.id=d.id;
END $$;

-- The API holds this receipt lock until the sandbox adapter has verified absence. A crash rolls back
-- the acknowledgement, leaving only the already-confirmed file ID for an idempotent retry.
CREATE FUNCTION app.next_data_deletion_file(request_id uuid) RETURNS TABLE(object_id uuid,size_bytes integer,sha256 text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE space uuid;
BEGIN
    SELECT x.workspace_id INTO space FROM app.data_deletions x WHERE x.id=request_id AND x.owner_id=app.actor() AND app.member(x.workspace_id);
    IF NOT FOUND OR NOT app.document_lock_member(space) THEN RAISE EXCEPTION USING ERRCODE='PD404',MESSAGE='NOT_FOUND'; END IF;
    PERFORM 1 FROM app.data_deletions x WHERE x.id=request_id AND x.owner_id=app.actor() AND x.workspace_id=space AND x.status='CLEANUP_PENDING' FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    RETURN QUERY SELECT f.object_id,f.size_bytes::integer,f.sha256 FROM app.data_deletion_files f WHERE f.deletion_id=request_id ORDER BY f.object_id LIMIT 1;
END $$;
CREATE FUNCTION app.finish_data_deletion_file(request_id uuid,removed uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    PERFORM 1 FROM app.data_deletions x WHERE x.id=request_id AND x.owner_id=app.actor() AND app.member(x.workspace_id) AND x.status='CLEANUP_PENDING' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PD404',MESSAGE='NOT_FOUND'; END IF;
    DELETE FROM app.data_deletion_files f WHERE f.deletion_id=request_id AND f.object_id=removed;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='CLEANUP_LIST_CHANGED'; END IF;
    IF NOT EXISTS(SELECT FROM app.data_deletion_files f WHERE f.deletion_id=request_id) THEN
        UPDATE app.data_deletions SET status='DELETED',completed_at=clock_timestamp() WHERE id=request_id;
    END IF;
END $$;
REVOKE ALL ON FUNCTION app.data_lock_deletion_source(uuid,text,uuid,integer),app.prepare_data_deletion(uuid,text,uuid,integer,uuid,text),
    app.redact_deletion_dependents(jsonb,uuid,uuid),app.apply_data_deletion(app.data_deletions,jsonb),
    app.confirm_data_deletion(uuid,integer,uuid,text,boolean),app.next_data_deletion_file(uuid),app.finish_data_deletion_file(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prepare_data_deletion(uuid,text,uuid,integer,uuid,text),app.confirm_data_deletion(uuid,integer,uuid,text,boolean),
    app.next_data_deletion_file(uuid),app.finish_data_deletion_file(uuid,uuid) TO mwb_app;

CREATE FUNCTION app.protect_erased_source_identity() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE kind text; source uuid;
BEGIN
    IF TG_TABLE_NAME='records' THEN
        kind:='MEETING'; source:=NEW.id;
    ELSIF TG_TABLE_NAME='meeting_notes' THEN kind:='MEETING'; source:=NEW.id;
    ELSIF TG_TABLE_NAME='learning_records' THEN kind:=NEW.kind; source:=NEW.id;
    ELSIF TG_TABLE_NAME='document_uploads' THEN kind:='DOCUMENT'; source:=NEW.document_id;
    ELSE kind:='DOCUMENT'; source:=NEW.id;
    END IF;
    IF EXISTS(SELECT FROM app.data_deletion_tombstones t WHERE t.object_id=source AND
          (t.object_kind=kind OR (TG_TABLE_NAME='learning_records' AND t.object_kind IN ('LEARNING','EXPERIMENT','REVIEW')))) THEN
        RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='DELETED_OPERATION'; END IF;
    RETURN NEW;
END $$;
CREATE FUNCTION app.protect_erased_operation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ns text; op uuid;
BEGIN
    IF TG_TABLE_NAME='document_uploads' THEN
        IF TG_OP='INSERT' THEN ns:='DOCUMENT_INIT'; op:=NEW.init_key; ELSE ns:='DOCUMENT_COMPLETE'; op:=NEW.finish_key; END IF;
    ELSE ns:=CASE TG_TABLE_NAME WHEN 'meeting_note_versions' THEN 'MEETING' WHEN 'learning_versions' THEN 'LEARNING' ELSE 'AI' END;
        op:=NEW.operation_key;
    END IF;
    IF EXISTS(SELECT FROM app.data_retired_operations x WHERE x.owner_id=NEW.owner_id AND x.namespace=ns AND x.operation_key=op) THEN
        RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='DELETED_OPERATION'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER block_erased_record BEFORE INSERT ON app.records FOR EACH ROW EXECUTE FUNCTION app.protect_erased_source_identity();
CREATE TRIGGER block_erased_meeting BEFORE INSERT ON app.meeting_notes FOR EACH ROW EXECUTE FUNCTION app.protect_erased_source_identity();
CREATE TRIGGER block_erased_learning BEFORE INSERT ON app.learning_records FOR EACH ROW EXECUTE FUNCTION app.protect_erased_source_identity();
CREATE TRIGGER block_erased_document BEFORE INSERT ON app.document_files FOR EACH ROW EXECUTE FUNCTION app.protect_erased_source_identity();
CREATE TRIGGER block_erased_upload BEFORE INSERT ON app.document_uploads FOR EACH ROW EXECUTE FUNCTION app.protect_erased_source_identity();
CREATE TRIGGER block_erased_upload_op BEFORE INSERT OR UPDATE OF finish_key ON app.document_uploads FOR EACH ROW EXECUTE FUNCTION app.protect_erased_operation();
CREATE TRIGGER block_erased_meeting_op BEFORE INSERT ON app.meeting_note_versions FOR EACH ROW EXECUTE FUNCTION app.protect_erased_operation();
CREATE TRIGGER block_erased_learning_op BEFORE INSERT ON app.learning_versions FOR EACH ROW EXECUTE FUNCTION app.protect_erased_operation();
CREATE TRIGGER block_erased_meeting_ai_op BEFORE INSERT ON app.meeting_ai_events FOR EACH ROW EXECUTE FUNCTION app.protect_erased_operation();
CREATE TRIGGER block_erased_learning_ai_op BEFORE INSERT ON app.learning_ai_events FOR EACH ROW EXECUTE FUNCTION app.protect_erased_operation();
CREATE FUNCTION app.protect_detached_task() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF EXISTS(SELECT FROM app.data_deleted_task_sources s WHERE s.task_id=OLD.id) AND
       (NEW.visibility<>'OWNER_ONLY' OR NEW.sensitivity NOT IN('S2','S3') OR NEW.sensitivity<OLD.sensitivity
         OR NEW.created_by<>OLD.created_by OR NEW.workspace_id<>OLD.workspace_id) THEN
        RAISE EXCEPTION USING ERRCODE='MW501',MESSAGE='PRIVATE_CONFIRMED_TASK'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER detached_task_private BEFORE UPDATE OF visibility,sensitivity,workspace_id,created_by ON app.records
FOR EACH ROW WHEN ((OLD.visibility,OLD.sensitivity,OLD.workspace_id,OLD.created_by) IS DISTINCT FROM
    (NEW.visibility,NEW.sensitivity,NEW.workspace_id,NEW.created_by)) EXECUTE FUNCTION app.protect_detached_task();
REVOKE ALL ON FUNCTION app.protect_erased_source_identity(),app.protect_erased_operation(),app.protect_detached_task() FROM PUBLIC;

-- Register exactly the new CASCADE edge, preserving generic task purge's fail-closed dependency inventory.
DO $migration$
DECLARE definition text:=pg_get_functiondef('app.assert_purge_dependencies()'::regprocedure);
    anchor text:='(''app.tasks'',''app.learning_task_sources'',ARRAY[''workspace_id'',''task_id''],ARRAY[''workspace_id'',''id''],''c'')';
    extra text:=$edges$('app.tasks','app.data_deleted_task_sources',ARRAY['workspace_id','task_id'],ARRAY['workspace_id','id'],'c')$edges$;
BEGIN
    IF length(definition)-length(replace(definition,anchor,''))<>length(anchor) OR position('app.data_deleted_task_sources' IN definition)<>0 THEN
        RAISE EXCEPTION 'DATA_DELETION_PURGE_REGISTRY_SHAPE_CHANGED'; END IF;
    EXECUTE replace(definition,anchor,anchor||','||chr(10)||'   '||extra);
END $migration$;
