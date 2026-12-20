-- Local extractive jobs and their separately confirmed one-action drafts.
CREATE TABLE app.meeting_jobs (
    id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL, owner_id text NOT NULL, note_id uuid NOT NULL,
    source_version integer NOT NULL CHECK(source_version>0),
    source_hash text NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'),
    member_epoch integer NOT NULL, reference_clock jsonb NOT NULL,
    summary text NOT NULL, source_refs jsonb NOT NULL CHECK(jsonb_typeof(source_refs)='array'),
    input_ref jsonb NOT NULL CHECK(jsonb_typeof(input_ref)='object'),
    coverage jsonb NOT NULL CHECK(jsonb_typeof(coverage)='object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(workspace_id,owner_id,note_id,source_version,id),
    FOREIGN KEY(workspace_id,note_id,owner_id,source_version)
        REFERENCES app.meeting_note_versions(workspace_id,note_id,owner_id,version_no)
);
CREATE INDEX meeting_jobs_by_note ON app.meeting_jobs(workspace_id,owner_id,note_id,created_at DESC,id);

CREATE TABLE app.meeting_proposals (
    id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL, owner_id text NOT NULL, note_id uuid NOT NULL,
    source_version integer NOT NULL, job_id uuid NOT NULL, ordinal integer NOT NULL CHECK(ordinal>0),
    revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
    status text NOT NULL DEFAULT 'PENDING' CHECK(status IN('PENDING','CONFIRMED','REJECTED')),
    draft jsonb NOT NULL CHECK(jsonb_typeof(draft)='object'),
    UNIQUE(job_id,ordinal),
    UNIQUE(workspace_id,owner_id,note_id,source_version,job_id,id),
    FOREIGN KEY(workspace_id,owner_id,note_id,source_version,job_id)
        REFERENCES app.meeting_jobs(workspace_id,owner_id,note_id,source_version,id)
);

CREATE TABLE app.meeting_task_sources (
    task_id uuid PRIMARY KEY,
    workspace_id uuid NOT NULL, owner_id text NOT NULL, note_id uuid NOT NULL,
    source_version integer NOT NULL, job_id uuid NOT NULL, proposal_id uuid NOT NULL UNIQUE,
    source_refs jsonb NOT NULL CHECK(jsonb_typeof(source_refs)='array' AND jsonb_array_length(source_refs)=1),
    time_value jsonb NOT NULL CHECK(app.meeting_valid_time(time_value) IS TRUE),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY(workspace_id,task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE CASCADE,
    FOREIGN KEY(workspace_id,owner_id,note_id,source_version,job_id,proposal_id)
        REFERENCES app.meeting_proposals(workspace_id,owner_id,note_id,source_version,job_id,id)
);
CREATE INDEX meeting_task_sources_note ON app.meeting_task_sources(workspace_id,owner_id,note_id,created_at DESC);

-- This local, append-only event journal also carries idempotency receipts.
-- Job/proposal/task mutations and their events share the business transaction.
CREATE TABLE app.meeting_ai_events (
    owner_id text NOT NULL, operation_key uuid NOT NULL,
    workspace_id uuid NOT NULL, note_id uuid NOT NULL, source_version integer NOT NULL,
    job_id uuid NOT NULL, proposal_id uuid, revision integer NOT NULL CHECK(revision>0),
    event text NOT NULL CHECK(event IN('DRAFTS_CREATED','DRAFT_EDITED','DRAFT_REJECTED','DRAFT_CONFIRMED')),
    request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(owner_id,operation_key),
    CHECK((event='DRAFTS_CREATED')=(proposal_id IS NULL)),
    FOREIGN KEY(workspace_id,owner_id,note_id,source_version,job_id)
        REFERENCES app.meeting_jobs(workspace_id,owner_id,note_id,source_version,id),
    FOREIGN KEY(workspace_id,owner_id,note_id,source_version,job_id,proposal_id)
        REFERENCES app.meeting_proposals(workspace_id,owner_id,note_id,source_version,job_id,id)
);

ALTER TABLE app.meeting_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.meeting_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.meeting_task_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.meeting_ai_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY meeting_private_job ON app.meeting_jobs TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id))
    WITH CHECK(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY meeting_private_proposal ON app.meeting_proposals TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id))
    WITH CHECK(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY meeting_private_task_source ON app.meeting_task_sources FOR SELECT TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id));
CREATE POLICY meeting_new_task_source ON app.meeting_task_sources FOR INSERT TO mwb_app
    WITH CHECK(owner_id=app.actor() AND app.member(workspace_id)
        AND EXISTS(SELECT 1 FROM app.records r WHERE r.id=meeting_task_sources.task_id
            AND r.workspace_id=meeting_task_sources.workspace_id AND r.record_kind='TASK'
            AND r.created_by=app.actor() AND r.visibility='OWNER_ONLY' AND r.sensitivity IN('S2','S3')
            AND r.trashed_at IS NULL AND r.quarantined_at IS NULL AND r.deleted_at IS NULL)
        AND EXISTS(SELECT 1 FROM app.meeting_proposals p WHERE p.id=meeting_task_sources.proposal_id
            AND p.status='CONFIRMED' AND p.draft->'evidence_refs'=meeting_task_sources.source_refs
            AND p.draft->'time'=meeting_task_sources.time_value));
CREATE POLICY meeting_private_event ON app.meeting_ai_events TO mwb_app
    USING(owner_id=app.actor() AND app.member(workspace_id))
    WITH CHECK(owner_id=app.actor() AND app.member(workspace_id));
GRANT SELECT,INSERT ON app.meeting_jobs,app.meeting_ai_events,app.meeting_task_sources TO mwb_app;
GRANT SELECT,INSERT(id,workspace_id,owner_id,note_id,source_version,job_id,ordinal,draft),
    UPDATE(draft,revision,status) ON app.meeting_proposals TO mwb_app;

CREATE FUNCTION app.meeting_proposal_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF OLD.status<>'PENDING' OR NEW.revision<>OLD.revision+1
        OR (NEW.status IN('CONFIRMED','REJECTED') AND NEW.draft<>OLD.draft) THEN
        RAISE EXCEPTION 'INVALID_MEETING_PROPOSAL_TRANSITION';
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.meeting_proposal_transition() FROM PUBLIC;
CREATE TRIGGER meeting_proposal_transition BEFORE UPDATE ON app.meeting_proposals
FOR EACH ROW EXECUTE FUNCTION app.meeting_proposal_transition();

-- The ordinary task/share APIs must preserve the confidentiality and owner of
-- derivatives as well. Restrict this check to an actual change in those fields.
CREATE FUNCTION app.protect_meeting_task() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF EXISTS(SELECT 1 FROM app.meeting_task_sources s WHERE s.task_id=OLD.id)
       AND (NEW.visibility<>'OWNER_ONLY' OR NEW.sensitivity NOT IN('S2','S3')
            OR NEW.sensitivity<OLD.sensitivity OR NEW.created_by<>OLD.created_by OR NEW.workspace_id<>OLD.workspace_id) THEN
        RAISE EXCEPTION USING ERRCODE='MW501',MESSAGE='MEETING_TASK_PRIVATE';
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.protect_meeting_task() FROM PUBLIC;
CREATE TRIGGER meeting_task_private BEFORE UPDATE OF visibility,sensitivity,workspace_id,created_by ON app.records
FOR EACH ROW WHEN ((OLD.visibility,OLD.sensitivity,OLD.workspace_id,OLD.created_by)
    IS DISTINCT FROM (NEW.visibility,NEW.sensitivity,NEW.workspace_id,NEW.created_by))
EXECUTE FUNCTION app.protect_meeting_task();

-- Extend the installed fail-closed purge graph at its known expected edge.
-- Keep all preceding migration changes and fail if its shape has diverged.
DO $migration$
DECLARE
    definition text:=pg_get_functiondef('app.assert_purge_dependencies()'::regprocedure);
    anchor text:='(''app.tasks'',''app.deadlines'',ARRAY[''workspace_id'',''task_id''],ARRAY[''workspace_id'',''id''],''c'')';
    extra text:=$edges$('app.tasks','app.meeting_task_sources',ARRAY['workspace_id','task_id'],ARRAY['workspace_id','id'],'c'),
   ('app.projects','app.meeting_notes',ARRAY['workspace_id','project_id'],ARRAY['workspace_id','id'],'n')$edges$;
BEGIN
    IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
        OR position('app.meeting_task_sources' IN definition)<>0 OR position('app.meeting_notes' IN definition)<>0 THEN
        RAISE EXCEPTION 'MEETING_PURGE_REGISTRY_SHAPE_CHANGED';
    END IF;
    EXECUTE replace(definition,anchor,anchor||','||chr(10)||'   '||extra);
END $migration$;
