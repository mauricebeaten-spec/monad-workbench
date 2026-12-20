-- Keep existing proposals and signatures. Only text may change while pending.
ALTER TABLE app.learning_proposals DROP CONSTRAINT learning_proposals_check;
ALTER TABLE app.learning_proposals ADD CONSTRAINT learning_proposals_revision_guard CHECK(
    (status='PENDING' AND revision>=1 AND result_version IS NULL)
    OR (status='CONFIRMED' AND revision>=2 AND (result_version IS NULL OR result_version=source_version+1))
);
ALTER TABLE app.learning_ai_events DROP CONSTRAINT learning_ai_events_event_check;
ALTER TABLE app.learning_ai_events ADD CONSTRAINT learning_ai_events_event_check
    CHECK(event IN('DRAFTS_CREATED','DRAFT_EDITED','DRAFT_CONFIRMED','CONFIRMATION_REPLAYED'));
GRANT UPDATE(output) ON app.learning_proposals TO mwb_app;

CREATE OR REPLACE FUNCTION app.learning_proposal_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF OLD.status='PENDING' AND NEW.revision=OLD.revision+1 THEN
        IF NEW.status='PENDING' AND NEW.result_version IS NULL AND NEW.output->'draft_edited'='true'::jsonb
           AND jsonb_typeof(NEW.output#>'{actions,0,title}')='string'
           AND char_length(NEW.output#>>'{actions,0,title}') BETWEEN 1 AND 240
           AND jsonb_typeof(NEW.output#>'{actions,0,body}')='string'
           AND char_length(NEW.output#>>'{actions,0,body}') BETWEEN 1 AND 4000
           AND (NEW.output #- '{actions,0,title}' #- '{actions,0,body}') - 'draft_edited'
               = (OLD.output #- '{actions,0,title}' #- '{actions,0,body}') - 'draft_edited'
        THEN RETURN NEW; END IF;
        IF NEW.status='CONFIRMED' AND NEW.output=OLD.output
           AND (NEW.result_version IS NOT NULL) IS NOT DISTINCT FROM
               (SELECT j.task_kind='KNOWLEDGE_QA' FROM app.learning_jobs j WHERE j.id=NEW.job_id)
        THEN RETURN NEW; END IF;
    END IF;
    RAISE EXCEPTION 'INVALID_LEARNING_PROPOSAL_TRANSITION';
END $$;

-- Preserve the full 056 record/authorization checks and recognize the real
-- provider on the confirmation branch. A manual write cannot add an extension.
DO $migration$
DECLARE
    definition text:=pg_get_functiondef('app.publish_learning_version(uuid,uuid,text,integer,uuid,text,text,jsonb)'::regprocedure);
    old_guard text:=$old$new_sections->-1->>'provider' IS DISTINCT FROM 'FAKE'$old$;
    new_guard text:=$new$COALESCE(new_sections->-1->>'provider','') NOT IN ('FAKE','QWEN')$new$;
BEGIN
    IF length(definition)-length(replace(definition,old_guard,''))<>length(old_guard)
    THEN RAISE EXCEPTION 'LEARNING_PROVIDER_GUARD_CHANGED'; END IF;
    EXECUTE replace(definition,old_guard,new_guard);
END $migration$;
