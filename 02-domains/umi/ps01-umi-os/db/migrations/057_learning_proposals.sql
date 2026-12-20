-- Each local job drafts one action against one immutable, private paragraph.
CREATE TABLE app.learning_jobs (
    id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL, owner_id text NOT NULL, record_id uuid NOT NULL,
    source_version integer NOT NULL CHECK(source_version>0),
    task_kind text NOT NULL CHECK(task_kind IN('KNOWLEDGE_QA','TASK_EXTRACT')),
    input_ref jsonb NOT NULL CHECK(jsonb_typeof(input_ref)='object' AND
        input_ref ?& ARRAY['source_id','source_version','locator','excerpt_hash'] AND
        input_ref->>'source_id'=record_id::text AND input_ref->>'source_version'=source_version::text AND
        input_ref->>'excerpt_hash' ~ '^[a-f0-9]{64}$'),
    member_epoch integer NOT NULL,
    dependency_stamp text NOT NULL,
    request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
    reference_clock jsonb NOT NULL CHECK(app.meeting_valid_time(reference_clock) IS TRUE AND
        reference_clock->>'kind'='ZONED_DATETIME'),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(workspace_id,owner_id,record_id,source_version,id),
    FOREIGN KEY(workspace_id,owner_id,record_id,source_version)
        REFERENCES app.learning_versions(workspace_id,owner_id,record_id,version_no)
);
CREATE TABLE app.learning_proposals (
    id uuid PRIMARY KEY, job_id uuid NOT NULL UNIQUE,
    workspace_id uuid NOT NULL, owner_id text NOT NULL, record_id uuid NOT NULL, source_version integer NOT NULL,
    output jsonb NOT NULL CHECK(jsonb_typeof(output)='object' AND
        output ?& ARRAY['actions','uncertainties','needs_confirmation','explanation_summary'] AND output->'needs_confirmation'='true'::jsonb AND
        jsonb_typeof(output->'actions')='array' AND jsonb_array_length(output->'actions')=1 AND
        jsonb_typeof(output->'uncertainties')='array' AND jsonb_array_length(output->'uncertainties')>0),
    status text NOT NULL DEFAULT 'PENDING',
    revision integer NOT NULL DEFAULT 1,
    result_version integer,
    CHECK((status='PENDING' AND revision=1 AND result_version IS NULL)
       OR (status='CONFIRMED' AND revision=2 AND (result_version IS NULL OR result_version=source_version+1))),
    UNIQUE(workspace_id,owner_id,record_id,source_version,job_id,id),
    FOREIGN KEY(workspace_id,owner_id,record_id,source_version,job_id)
        REFERENCES app.learning_jobs(workspace_id,owner_id,record_id,source_version,id),
    FOREIGN KEY(workspace_id,owner_id,record_id,result_version)
        REFERENCES app.learning_versions(workspace_id,owner_id,record_id,version_no) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE app.learning_task_sources (
    task_id uuid PRIMARY KEY, proposal_id uuid NOT NULL UNIQUE, job_id uuid NOT NULL,
    workspace_id uuid NOT NULL, owner_id text NOT NULL, record_id uuid NOT NULL, source_version integer NOT NULL,
    source_refs jsonb NOT NULL CHECK(jsonb_typeof(source_refs)='array' AND jsonb_array_length(source_refs)=1),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY(workspace_id,task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE CASCADE,
    FOREIGN KEY(workspace_id,owner_id,record_id,source_version,job_id,proposal_id)
        REFERENCES app.learning_proposals(workspace_id,owner_id,record_id,source_version,job_id,id)
);
CREATE INDEX learning_task_source_lookup ON app.learning_task_sources(workspace_id,owner_id,record_id,source_version);
CREATE TABLE app.learning_ai_events (
    owner_id text NOT NULL, operation_key uuid NOT NULL,
    workspace_id uuid NOT NULL, record_id uuid NOT NULL, source_version integer NOT NULL,
    job_id uuid NOT NULL, proposal_id uuid NOT NULL,
    event text NOT NULL CHECK(event IN('DRAFTS_CREATED','DRAFT_CONFIRMED','CONFIRMATION_REPLAYED')),
    request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(owner_id,operation_key),
    FOREIGN KEY(workspace_id,owner_id,record_id,source_version,job_id,proposal_id)
        REFERENCES app.learning_proposals(workspace_id,owner_id,record_id,source_version,job_id,id)
);
CREATE UNIQUE INDEX learning_confirmed_once ON app.learning_ai_events(proposal_id) WHERE event='DRAFT_CONFIRMED';

ALTER TABLE app.learning_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.learning_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.learning_task_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.learning_ai_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY learning_private_job ON app.learning_jobs TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id))
    WITH CHECK(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY learning_private_proposal ON app.learning_proposals TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id))
    WITH CHECK(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY learning_private_ai_event ON app.learning_ai_events TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id))
    WITH CHECK(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY learning_read_task_source ON app.learning_task_sources FOR SELECT TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY learning_new_task_source ON app.learning_task_sources FOR INSERT TO mwb_app
    WITH CHECK(owner_id=app.actor() AND app.member(workspace_id)
        AND EXISTS(SELECT 1 FROM app.records r WHERE r.id=learning_task_sources.task_id
            AND r.workspace_id=learning_task_sources.workspace_id AND r.record_kind='TASK'
            AND r.created_by=app.actor() AND r.visibility='OWNER_ONLY' AND r.sensitivity='S2'
            AND r.trashed_at IS NULL AND r.quarantined_at IS NULL AND r.deleted_at IS NULL)
        AND EXISTS(SELECT 1 FROM app.learning_proposals p JOIN app.learning_jobs j ON j.id=p.job_id
            WHERE p.id=learning_task_sources.proposal_id AND p.status='CONFIRMED' AND j.task_kind='TASK_EXTRACT'
            AND p.output->'actions'->0->'evidence_refs'=learning_task_sources.source_refs));
GRANT SELECT,INSERT ON app.learning_jobs,app.learning_ai_events,app.learning_task_sources TO mwb_app;
GRANT SELECT,INSERT(id,job_id,workspace_id,owner_id,record_id,source_version,output),
    UPDATE(revision,status,result_version) ON app.learning_proposals TO mwb_app;

CREATE FUNCTION app.learning_proposal_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF OLD.status<>'PENDING' OR NEW.status<>'CONFIRMED' OR NEW.revision<>OLD.revision+1 OR
       ((NEW.result_version IS NOT NULL) IS DISTINCT FROM
       (SELECT j.task_kind='KNOWLEDGE_QA' FROM app.learning_jobs j WHERE j.id=NEW.job_id))
    THEN RAISE EXCEPTION 'INVALID_LEARNING_PROPOSAL_TRANSITION'; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.learning_proposal_transition() FROM PUBLIC;
CREATE TRIGGER learning_proposal_transition BEFORE UPDATE ON app.learning_proposals
FOR EACH ROW EXECUTE FUNCTION app.learning_proposal_transition();

CREATE FUNCTION app.protect_learning_task() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF EXISTS(SELECT 1 FROM app.learning_task_sources s WHERE s.task_id=OLD.id) AND
       (NEW.visibility<>'OWNER_ONLY' OR NEW.sensitivity NOT IN('S2','S3') OR NEW.sensitivity<OLD.sensitivity
        OR NEW.created_by<>OLD.created_by OR NEW.workspace_id<>OLD.workspace_id)
    THEN RAISE EXCEPTION USING ERRCODE='MW502',MESSAGE='LEARNING_TASK_PRIVATE'; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.protect_learning_task() FROM PUBLIC;
CREATE TRIGGER learning_task_private BEFORE UPDATE OF visibility,sensitivity,workspace_id,created_by ON app.records
FOR EACH ROW WHEN ((OLD.visibility,OLD.sensitivity,OLD.workspace_id,OLD.created_by)
    IS DISTINCT FROM (NEW.visibility,NEW.sensitivity,NEW.workspace_id,NEW.created_by))
EXECUTE FUNCTION app.protect_learning_task();

-- Both sets of AI routes accept the same operation keys. Their callers take
-- the same actor/key advisory lock before writing the append-only receipt.
CREATE FUNCTION app.learning_check_meeting_ai_key() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.owner_id||':meeting-ai:'||NEW.operation_key::text,0));
    IF TG_TABLE_NAME='meeting_ai_events' THEN
        IF EXISTS(SELECT 1 FROM app.learning_ai_events e WHERE e.owner_id=NEW.owner_id AND e.operation_key=NEW.operation_key)
        THEN RAISE unique_violation USING CONSTRAINT='meeting_ai_events_pkey'; END IF;
    ELSIF EXISTS(SELECT 1 FROM app.meeting_ai_events e WHERE e.owner_id=NEW.owner_id AND e.operation_key=NEW.operation_key)
    THEN RAISE unique_violation USING CONSTRAINT='learning_ai_events_pkey'; END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.learning_check_meeting_ai_key() FROM PUBLIC;
CREATE TRIGGER meeting_check_learning_key BEFORE INSERT ON app.meeting_ai_events
FOR EACH ROW EXECUTE FUNCTION app.learning_check_meeting_ai_key();
CREATE TRIGGER learning_check_meeting_key BEFORE INSERT ON app.learning_ai_events
FOR EACH ROW EXECUTE FUNCTION app.learning_check_meeting_ai_key();

-- The existing guard enumerates exact FK edges rooted at ordinary business
-- tables. Register this single new task edge, preserving its other checks.
DO $migration$
DECLARE
    definition text:=pg_get_functiondef('app.assert_purge_dependencies()'::regprocedure);
    anchor text:='(''app.tasks'',''app.meeting_task_sources'',ARRAY[''workspace_id'',''task_id''],ARRAY[''workspace_id'',''id''],''c'')';
    extra text:=$edges$('app.tasks','app.learning_task_sources',ARRAY['workspace_id','task_id'],ARRAY['workspace_id','id'],'c')$edges$;
BEGIN
    IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
        OR position('app.learning_task_sources' IN definition)<>0 THEN
        RAISE EXCEPTION 'LEARNING_PURGE_REGISTRY_SHAPE_CHANGED';
    END IF;
    EXECUTE replace(definition,anchor,anchor||','||chr(10)||'   '||extra);
END $migration$;
