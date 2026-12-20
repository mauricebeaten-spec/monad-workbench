-- P02 typed action entities. Existing records remain the common authorization,
-- version and lifecycle identity; domain state lives in these relational tables.
ALTER TABLE app.records DROP CONSTRAINT records_record_kind_check;
ALTER TABLE app.records ADD CONSTRAINT records_record_kind_check CHECK(record_kind IN('NOTE','DEMO_HARD_COMMITMENT','CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT'));
ALTER TABLE app.records ADD CONSTRAINT records_typed_identity UNIQUE(workspace_id,id,record_kind);
-- References are created under migration authority; FORCE RLS restored below.
ALTER TABLE app.records NO FORCE ROW LEVEL SECURITY;

CREATE TABLE app.captures (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'CAPTURE' CHECK(kind='CAPTURE'),
 capture_kind text NOT NULL DEFAULT 'MANUAL_TEXT' CHECK(capture_kind IN('MANUAL_TEXT','PASTE','LINK','OTHER')),
 status text NOT NULL DEFAULT 'UNPROCESSED' CHECK(status IN('UNPROCESSED','PROCESSED','ARCHIVED')),
 captured_at timestamptz NOT NULL DEFAULT now(),processed_at timestamptz,archived_at timestamptz,
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE
);
CREATE TABLE app.projects (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'PROJECT' CHECK(kind='PROJECT'),
 goal text NOT NULL DEFAULT '',stage text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN('ACTIVE','HOLD','DONE','ARCHIVED')),
 recent_outcome text NOT NULL DEFAULT '',blocker text NOT NULL DEFAULT '',next_step_text text NOT NULL DEFAULT '',acceptance_criteria text NOT NULL DEFAULT '',
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE
);
CREATE TABLE app.tasks (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'TASK' CHECK(kind='TASK'),
 state text NOT NULL DEFAULT 'INBOX' CHECK(state IN('INBOX','READY','IN_PROGRESS','WAITING','SUBMITTED','DONE','CANCELLED')),
 task_kind text NOT NULL DEFAULT 'STANDARD' CHECK(task_kind IN('STANDARD','BOSS_ASSIGNMENT')),
 expected_outcome text NOT NULL DEFAULT '',source_text text NOT NULL DEFAULT '',collaborators_text text NOT NULL DEFAULT '',feedback_note text NOT NULL DEFAULT '',require_feedback boolean NOT NULL DEFAULT false,
 planned_start_at timestamptz,planned_local text,planned_timezone text NOT NULL DEFAULT 'Asia/Shanghai',planned_duration_minutes integer CHECK(planned_duration_minutes BETWEEN 1 AND 10080),
 reminder_at timestamptz,reminder_local text,reminder_timezone text NOT NULL DEFAULT 'Asia/Shanghai',
 follow_up_kind text CHECK(follow_up_kind IN('DATE_ONLY','DATE_TIME')),follow_up_date date,follow_up_at timestamptz,follow_up_local text,follow_up_timezone text NOT NULL DEFAULT 'Asia/Shanghai',
 report_back_at timestamptz,report_back_local text,report_back_timezone text NOT NULL DEFAULT 'Asia/Shanghai',
 is_commitment boolean NOT NULL DEFAULT false,commitment_direction text CHECK(commitment_direction IN('I_PROMISED','THEY_PROMISED')),counterparty_label text NOT NULL DEFAULT '',
 project_id uuid,estimated_minutes integer CHECK(estimated_minutes BETWEEN 1 AND 10080),device_context text NOT NULL DEFAULT '',focus_level text NOT NULL DEFAULT '',priority integer NOT NULL DEFAULT 0 CHECK(priority BETWEEN 0 AND 3),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id) ON DELETE SET NULL(project_id),
 CHECK((follow_up_kind IS NULL AND follow_up_date IS NULL AND follow_up_at IS NULL AND follow_up_local IS NULL) OR (follow_up_kind='DATE_ONLY' AND follow_up_date IS NOT NULL AND follow_up_at IS NULL AND follow_up_local IS NULL) OR (follow_up_kind='DATE_TIME' AND follow_up_date IS NULL AND follow_up_at IS NOT NULL AND follow_up_local IS NOT NULL)),
 CHECK((is_commitment AND commitment_direction IS NOT NULL) OR (NOT is_commitment AND commitment_direction IS NULL)),
 CHECK(commitment_direction IS DISTINCT FROM 'THEY_PROMISED' OR length(trim(counterparty_label))>0)
);
CREATE TABLE app.deadlines (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,task_id uuid NOT NULL,
 kind text NOT NULL DEFAULT 'INTERNAL' CHECK(kind IN('INTERNAL','EXTERNAL_COMMITMENT')),
 due_kind text NOT NULL CHECK(due_kind IN('DATE_ONLY','DATE_TIME')),due_date date,due_at timestamptz,due_local text,due_timezone text NOT NULL,
 deadline_note text NOT NULL DEFAULT '',row_version integer NOT NULL DEFAULT 1,
 UNIQUE(workspace_id,task_id),FOREIGN KEY(workspace_id,task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE CASCADE,
 CHECK((due_kind='DATE_ONLY' AND due_date IS NOT NULL AND due_at IS NULL AND due_local IS NULL) OR (due_kind='DATE_TIME' AND due_date IS NULL AND due_at IS NOT NULL AND due_local IS NOT NULL))
);
CREATE TABLE app.task_state_changes (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,task_id uuid NOT NULL,old_state text,new_state text NOT NULL,changed_by text NOT NULL REFERENCES authn."user"(id),changed_at timestamptz NOT NULL DEFAULT now(),reason text NOT NULL DEFAULT '',
 FOREIGN KEY(workspace_id,task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE app.task_changes (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,task_id uuid NOT NULL,field text NOT NULL,old_value jsonb,new_value jsonb,changed_by text NOT NULL REFERENCES authn."user"(id),changed_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE app.task_focus (
 user_id text NOT NULL REFERENCES authn."user"(id),workspace_id uuid NOT NULL,task_id uuid NOT NULL,focus_date date NOT NULL,rank integer NOT NULL CHECK(rank BETWEEN 1 AND 3),
 PRIMARY KEY(user_id,focus_date,rank),UNIQUE(user_id,focus_date,task_id),FOREIGN KEY(workspace_id,task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE app.event_series (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'EVENT_SERIES' CHECK(kind='EVENT_SERIES'),
 timezone text NOT NULL,is_all_day boolean NOT NULL,start_local text NOT NULL,end_local text NOT NULL,ambiguity text CHECK(ambiguity IN('EARLIER','LATER')),
 firmness text NOT NULL DEFAULT 'HARD' CHECK(firmness IN('HARD','FLEXIBLE')),location_text text NOT NULL DEFAULT '',prep_minutes integer NOT NULL DEFAULT 0 CHECK(prep_minutes BETWEEN 0 AND 10080),travel_minutes integer NOT NULL DEFAULT 0 CHECK(travel_minutes BETWEEN 0 AND 10080),
 recurrence_frequency text NOT NULL DEFAULT 'NONE' CHECK(recurrence_frequency IN('NONE','DAILY','WEEKLY','MONTHLY')),recurrence_interval integer NOT NULL DEFAULT 1 CHECK(recurrence_interval BETWEEN 1 AND 365),recurrence_weekdays integer[],recurrence_count integer CHECK(recurrence_count BETWEEN 1 AND 20000),recurrence_until date,
 reminder_at timestamptz,reminder_local text,reminder_timezone text NOT NULL,
 generation_version integer NOT NULL DEFAULT 1,generated_from date,generated_until date,split_from_id uuid,
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,split_from_id) REFERENCES app.event_series(workspace_id,id) ON DELETE SET NULL(split_from_id),
 CHECK(recurrence_count IS NULL OR recurrence_until IS NULL)
);
CREATE TABLE app.event_occurrences (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'EVENT_OCCURRENCE' CHECK(kind='EVENT_OCCURRENCE'),series_id uuid NOT NULL,occurrence_key text NOT NULL,
 original_start_local text NOT NULL,original_start_at timestamptz,start_local text NOT NULL,end_local text NOT NULL,start_at timestamptz,end_at timestamptz,
 start_date date,end_date date,is_all_day boolean NOT NULL,status text NOT NULL DEFAULT 'SCHEDULED' CHECK(status IN('SCHEDULED','CANCELLED')),is_override boolean NOT NULL DEFAULT false,
 timezone text NOT NULL,firmness text NOT NULL CHECK(firmness IN('HARD','FLEXIBLE')),location_text text NOT NULL DEFAULT '',prep_minutes integer NOT NULL DEFAULT 0,travel_minutes integer NOT NULL DEFAULT 0,
 UNIQUE(workspace_id,id),UNIQUE(series_id,occurrence_key),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,series_id) REFERENCES app.event_series(workspace_id,id) ON DELETE CASCADE,
 CHECK((is_all_day AND start_at IS NULL AND end_at IS NULL AND start_date IS NOT NULL AND end_date>start_date) OR (NOT is_all_day AND start_date IS NULL AND end_date IS NULL AND start_at IS NOT NULL AND end_at>start_at))
);
CREATE TABLE app.action_sources (
 workspace_id uuid NOT NULL,target_id uuid PRIMARY KEY,source_capture_id uuid,source_kind text NOT NULL CHECK(source_kind='CAPTURE'),
 FOREIGN KEY(workspace_id,target_id) REFERENCES app.records(workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,source_capture_id) REFERENCES app.captures(workspace_id,id) ON DELETE SET NULL(source_capture_id)
);
CREATE TABLE app.handoffs (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,project_id uuid NOT NULL,session_goal text NOT NULL DEFAULT '',confirmed_decisions text NOT NULL DEFAULT '',latest_version_text text NOT NULL DEFAULT '',open_questions text NOT NULL DEFAULT '',protected_boundaries text NOT NULL DEFAULT '',next_step_text text NOT NULL DEFAULT '',created_by text NOT NULL REFERENCES authn."user"(id),created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE app.handoff_sources (
 workspace_id uuid NOT NULL,handoff_id uuid NOT NULL,ordinal integer NOT NULL,source_id uuid,
 PRIMARY KEY(handoff_id,ordinal),FOREIGN KEY(workspace_id,handoff_id) REFERENCES app.handoffs(workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,source_id) REFERENCES app.records(workspace_id,id) ON DELETE SET NULL(source_id)
);
CREATE INDEX captures_status ON app.captures(workspace_id,status,captured_at DESC);
CREATE INDEX tasks_state ON app.tasks(workspace_id,state);
CREATE INDEX tasks_planned ON app.tasks(planned_start_at) WHERE planned_start_at IS NOT NULL;
CREATE INDEX tasks_follow_up ON app.tasks(follow_up_date,follow_up_at) WHERE is_commitment;
CREATE INDEX tasks_project ON app.tasks(workspace_id,project_id) WHERE project_id IS NOT NULL;
CREATE INDEX deadlines_date ON app.deadlines(due_date) WHERE due_kind='DATE_ONLY';
CREATE INDEX deadlines_instant ON app.deadlines(due_at) WHERE due_kind='DATE_TIME';
CREATE INDEX occurrence_timed ON app.event_occurrences(start_at,end_at,workspace_id) WHERE NOT is_all_day;
CREATE INDEX occurrence_all_day ON app.event_occurrences(start_date,end_date,workspace_id) WHERE is_all_day;
CREATE INDEX projects_status ON app.projects(workspace_id,status);
CREATE INDEX sources_capture ON app.action_sources(workspace_id,source_capture_id);
CREATE INDEX handoffs_latest ON app.handoffs(project_id,created_at DESC,id DESC);
CREATE INDEX handoff_sources_record ON app.handoff_sources(workspace_id,source_id);
CREATE INDEX records_kind_page ON app.records(record_kind,updated_at DESC,id DESC) WHERE trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL;

-- Parent identity is the only grant; no owner/admin bypass is introduced.
DO $$DECLARE tab text; parent_col text; BEGIN
 FOREACH tab IN ARRAY ARRAY['captures','tasks','projects','event_series','event_occurrences','deadlines','task_state_changes','task_changes','task_focus','action_sources','handoffs'] LOOP
  parent_col:=CASE WHEN tab IN('deadlines','task_state_changes','task_changes','task_focus') THEN 'task_id' WHEN tab='action_sources' THEN 'target_id' WHEN tab='handoffs' THEN 'project_id' ELSE 'id' END;
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',tab);
  EXECUTE format('CREATE POLICY typed_read ON app.%I FOR SELECT USING(EXISTS(SELECT 1 FROM app.records r WHERE r.workspace_id=%I.workspace_id AND r.id=%I.%I))',tab,tab,tab,parent_col);
  EXECUTE format('CREATE POLICY typed_insert ON app.%I FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM app.records r WHERE r.workspace_id=%I.workspace_id AND r.id=%I.%I AND r.created_by=app.actor() AND r.trashed_at IS NULL))',tab,tab,tab,parent_col);
  IF tab NOT IN('task_state_changes','task_changes','handoffs') THEN
   EXECUTE format('CREATE POLICY typed_update ON app.%I FOR UPDATE USING(EXISTS(SELECT 1 FROM app.records r WHERE r.workspace_id=%I.workspace_id AND r.id=%I.%I AND r.created_by=app.actor() AND r.trashed_at IS NULL)) WITH CHECK(EXISTS(SELECT 1 FROM app.records r WHERE r.workspace_id=%I.workspace_id AND r.id=%I.%I AND r.created_by=app.actor() AND r.trashed_at IS NULL))',tab,tab,tab,parent_col,tab,tab,parent_col);
  END IF;
  EXECUTE format('GRANT SELECT,INSERT ON app.%I TO mwb_app',tab);
  IF tab NOT IN('task_state_changes','task_changes','handoffs') THEN EXECUTE format('GRANT UPDATE ON app.%I TO mwb_app',tab); END IF;
 END LOOP;
END $$;
-- Focus is user-specific; the task creator requirement also prevents editing
-- someone else's private scheduling. Constraint caps each person's day at 3.
DROP POLICY typed_read ON app.task_focus;
CREATE POLICY typed_read ON app.task_focus FOR SELECT USING(user_id=app.actor() AND EXISTS(SELECT 1 FROM app.records r WHERE r.id=task_id AND r.workspace_id=task_focus.workspace_id));
CREATE POLICY focus_delete ON app.task_focus FOR DELETE USING(user_id=app.actor() AND app.member(workspace_id));
GRANT DELETE ON app.task_focus TO mwb_app;
DROP POLICY typed_insert ON app.task_focus;
CREATE POLICY typed_insert ON app.task_focus FOR INSERT WITH CHECK(user_id=app.actor() AND EXISTS(SELECT 1 FROM app.records r WHERE r.id=task_id AND r.workspace_id=task_focus.workspace_id AND r.created_by=app.actor() AND r.trashed_at IS NULL));
CREATE POLICY deadline_delete ON app.deadlines FOR DELETE USING(EXISTS(SELECT 1 FROM app.records r WHERE r.id=task_id AND r.workspace_id=deadlines.workspace_id AND r.created_by=app.actor() AND r.trashed_at IS NULL));
GRANT DELETE ON app.deadlines TO mwb_app;
ALTER TABLE app.handoff_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.handoff_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY handoff_source_read ON app.handoff_sources FOR SELECT USING(EXISTS(SELECT 1 FROM app.handoffs h WHERE h.id=handoff_id AND h.workspace_id=handoff_sources.workspace_id));
CREATE POLICY handoff_source_insert ON app.handoff_sources FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM app.handoffs h WHERE h.id=handoff_id AND h.workspace_id=handoff_sources.workspace_id AND h.created_by=app.actor()));
GRANT SELECT,INSERT ON app.handoff_sources TO mwb_app;
ALTER TABLE app.records FORCE ROW LEVEL SECURITY;
