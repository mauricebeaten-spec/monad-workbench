-- P03 professional extensions: shared record permissions and lifecycle, typed facts.
ALTER TABLE app.records NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.tasks ADD COLUMN needs_decision boolean NOT NULL DEFAULT false, ADD COLUMN decision_question text NOT NULL DEFAULT '', ADD CHECK(NOT needs_decision OR length(trim(decision_question))>0);
ALTER TABLE app.projects ADD COLUMN project_kind text NOT NULL DEFAULT 'STANDARD' CHECK(project_kind IN('STANDARD','LEGAL_CONTRACT','LEGAL_MATTER','CAPITAL'));

CREATE TABLE app.contract_versions (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'CONTRACT_VERSION' CHECK(kind='CONTRACT_VERSION'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 contract_record_id uuid NOT NULL,version_label text NOT NULL,source_location_text text NOT NULL DEFAULT '',effective_date date,signed_date date,supersedes_version_id uuid,replacement_version_id uuid,notes text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN('DRAFT','UNDER_REVIEW','PENDING_SIGNATURE','SIGNED','SUPERSEDED','VOID')),confirmed_by text,confirmed_at timestamptz,sharing_status text NOT NULL DEFAULT 'INTERNAL' CHECK(sharing_status IN('INTERNAL','APPROVED_FOR_SHARING','SHARED','REVOKED')),sharing_changed_by text,sharing_changed_at timestamptz,sharing_note text NOT NULL DEFAULT '',
 FOREIGN KEY(workspace_id,contract_record_id) REFERENCES app.projects(workspace_id,id),
 FOREIGN KEY(workspace_id,supersedes_version_id) REFERENCES app.contract_versions(workspace_id,id) ON DELETE SET NULL(supersedes_version_id),
 FOREIGN KEY(workspace_id,replacement_version_id) REFERENCES app.contract_versions(workspace_id,id) ON DELETE SET NULL(replacement_version_id),
 UNIQUE(contract_record_id,version_label),CHECK(supersedes_version_id IS DISTINCT FROM id),CHECK(replacement_version_id IS DISTINCT FROM id),CHECK(status<>'SIGNED' OR (confirmed_by IS NOT NULL AND signed_date IS NOT NULL))
);

CREATE TABLE app.obligations (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'OBLIGATION' CHECK(kind='OBLIGATION'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 contract_version_id uuid,source_page_or_clause text NOT NULL DEFAULT '',trigger_condition text NOT NULL DEFAULT '',calculation_method text NOT NULL DEFAULT '',candidate_date date,deadline_status text NOT NULL DEFAULT 'UNCONFIRMED' CHECK(deadline_status IN('UNCONFIRMED','CONFIRMED','NOT_APPLICABLE')),confirmed_date date,confirmed_datetime timestamptz,confirmed_local text,timezone text NOT NULL DEFAULT 'Asia/Shanghai',confirmed_by text,confirmed_at timestamptz,confirmation_note text NOT NULL DEFAULT '',linked_task_id uuid,current_confirmation_id uuid,
 FOREIGN KEY(workspace_id,contract_version_id) REFERENCES app.contract_versions(workspace_id,id) ON DELETE SET NULL(contract_version_id),
 FOREIGN KEY(workspace_id,linked_task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE SET NULL(linked_task_id),
 CHECK(deadline_status<>'CONFIRMED' OR (contract_version_id IS NOT NULL AND confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL AND num_nonnulls(confirmed_date,confirmed_datetime)=1 AND length(trim(source_page_or_clause))>0 AND length(trim(trigger_condition))>0 AND length(trim(calculation_method))>0))
);

CREATE TABLE app.finance_items (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'FINANCE_ITEM' CHECK(kind='FINANCE_ITEM'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 finance_kind text NOT NULL CHECK(finance_kind IN('MATERIAL_COLLECTION','AMOUNT_CHECK','REPORT_DELIVERY','BUDGET_VARIANCE','INVOICE','PAYMENT','RECEIPT','OTHER')),accounting_period text NOT NULL DEFAULT '',responsible_user_id text,amount_numeric numeric(24,6),currency_code text NOT NULL CHECK(currency_code ~ '^[A-Z]{3}$'),source_label text NOT NULL DEFAULT '',source_version text NOT NULL DEFAULT '',verification_status text NOT NULL DEFAULT 'UNVERIFIED' CHECK(verification_status IN('UNVERIFIED','VERIFIED','DISPUTED')),verified_by text,verified_at timestamptz,verification_note text NOT NULL DEFAULT '',workflow_status text NOT NULL,linked_task_id uuid,notes text NOT NULL DEFAULT '',
 FOREIGN KEY(workspace_id,responsible_user_id) REFERENCES app.memberships(workspace_id,user_id),
 FOREIGN KEY(workspace_id,linked_task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE SET NULL(linked_task_id),
 CHECK((finance_kind='PAYMENT' AND workflow_status IN('REQUEST_PREPARED','SUBMITTED_FOR_APPROVAL','APPROVED','BANK_PAID','COUNTERPARTY_CONFIRMED','REJECTED','CANCELLED')) OR (finance_kind='RECEIPT' AND workflow_status IN('EXPECTED','RECEIVED','CONFIRMED_RECONCILED','CANCELLED')) OR (finance_kind NOT IN('PAYMENT','RECEIPT') AND workflow_status IN('OPEN','IN_PROGRESS','SUBMITTED','DONE','CANCELLED'))),
 CHECK(verification_status<>'VERIFIED' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND length(trim(source_label))>0 AND length(trim(source_version))>0))
);

CREATE TABLE app.capital_milestones (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'CAPITAL_MILESTONE' CHECK(kind='CAPITAL_MILESTONE'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 project_id uuid NOT NULL,stage text NOT NULL DEFAULT '',due_date date,due_at timestamptz,due_local text,timezone text NOT NULL DEFAULT 'Asia/Shanghai',status text NOT NULL DEFAULT 'OPEN' CHECK(status IN('OPEN','IN_PROGRESS','WAITING','DONE','CANCELLED')),key_condition text NOT NULL DEFAULT '',decision_needed boolean NOT NULL DEFAULT false,decision_question text NOT NULL DEFAULT '',linked_task_id uuid,
 FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id),
 FOREIGN KEY(workspace_id,linked_task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE SET NULL(linked_task_id),
 CHECK(num_nonnulls(due_date,due_at)<=1),CHECK(NOT decision_needed OR length(trim(decision_question))>0)
);

CREATE TABLE app.legal_entries (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'LEGAL_ENTRY' CHECK(kind='LEGAL_ENTRY'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 project_id uuid NOT NULL,entry_kind text NOT NULL CHECK(entry_kind IN('FACT','MATERIAL','PROFESSIONAL_OPINION','OPTION','DECISION','NEXT_STEP')),occurred_date date,source_label text NOT NULL,source_record_id uuid,notes text NOT NULL DEFAULT '',
 FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id),
 FOREIGN KEY(workspace_id,source_record_id) REFERENCES app.records(workspace_id,id) ON DELETE SET NULL(source_record_id)
);

CREATE TABLE app.capital_participants (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'CAPITAL_PARTICIPANT' CHECK(kind='CAPITAL_PARTICIPANT'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 project_id uuid NOT NULL,role_text text NOT NULL DEFAULT '',notes text NOT NULL DEFAULT '',FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id)
);

CREATE TABLE app.capital_material_requests (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'CAPITAL_MATERIAL_REQUEST' CHECK(kind='CAPITAL_MATERIAL_REQUEST'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 project_id uuid NOT NULL,requested_from text NOT NULL,requested_at timestamptz NOT NULL,due_date date,status text NOT NULL DEFAULT 'REQUESTED' CHECK(status IN('REQUESTED','PARTIAL','RECEIVED','CANCELLED')),source_version text NOT NULL DEFAULT '',source_location_text text NOT NULL DEFAULT '',linked_task_id uuid,sharing_status text NOT NULL DEFAULT 'INTERNAL' CHECK(sharing_status IN('INTERNAL','APPROVED_FOR_SHARING','SHARED','REVOKED')),sharing_changed_by text,sharing_changed_at timestamptz,sharing_note text NOT NULL DEFAULT '',
 FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id),
 FOREIGN KEY(workspace_id,linked_task_id) REFERENCES app.tasks(workspace_id,id) ON DELETE SET NULL(linked_task_id)
);

CREATE TABLE app.capital_conditions (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'CAPITAL_CONDITION' CHECK(kind='CAPITAL_CONDITION'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 project_id uuid NOT NULL,condition_text text NOT NULL,source_label text NOT NULL DEFAULT '',owner_label text NOT NULL DEFAULT '',confirmed boolean NOT NULL DEFAULT false,confirmed_by text,confirmed_at timestamptz,confirmation_note text NOT NULL DEFAULT '',
 FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id),
 CHECK(NOT confirmed OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL AND length(trim(source_label))>0))
);

CREATE TABLE app.capital_issues (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'CAPITAL_ISSUE' CHECK(kind='CAPITAL_ISSUE'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 project_id uuid NOT NULL,owner_label text NOT NULL DEFAULT '',status text NOT NULL DEFAULT 'OPEN' CHECK(status IN('OPEN','IN_PROGRESS','WAITING','RESOLVED','CANCELLED')),next_step text NOT NULL DEFAULT '',FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id)
);

CREATE TABLE app.capital_decisions (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,kind text NOT NULL DEFAULT 'CAPITAL_DECISION' CHECK(kind='CAPITAL_DECISION'),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,id,kind) REFERENCES app.records(workspace_id,id,record_kind) ON DELETE CASCADE,
 project_id uuid NOT NULL,question text NOT NULL,options_text text NOT NULL DEFAULT '',decision text NOT NULL,source_note text NOT NULL,decided_by text NOT NULL,decided_at timestamptz NOT NULL DEFAULT now(),FOREIGN KEY(workspace_id,project_id) REFERENCES app.projects(workspace_id,id)
);

CREATE TABLE app.obligation_confirmations (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,obligation_id uuid NOT NULL,previous_confirmation_id uuid,confirmed_date date,confirmed_datetime timestamptz,confirmed_local text,timezone text NOT NULL,
 source_page_or_clause text NOT NULL,trigger_condition text NOT NULL,calculation_method text NOT NULL,confirmation_note text NOT NULL,reason text NOT NULL,basis text NOT NULL,confirmed_by text NOT NULL,confirmed_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(workspace_id,id),FOREIGN KEY(workspace_id,obligation_id) REFERENCES app.obligations(workspace_id,id) ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,previous_confirmation_id) REFERENCES app.obligation_confirmations(workspace_id,id),
 CHECK(num_nonnulls(confirmed_date,confirmed_datetime)=1)
);
CREATE TABLE app.professional_state_changes (
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,record_id uuid NOT NULL,field text NOT NULL,old_value text,new_value text NOT NULL,reason text NOT NULL DEFAULT '',basis text NOT NULL DEFAULT '',changed_by text NOT NULL,changed_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,record_id) REFERENCES app.records(workspace_id,id) ON DELETE CASCADE
);
-- No UPDATE/DELETE permission for historical source entries, decisions, confirmations or audit.
DO $$DECLARE tab text; parent_col text; BEGIN
 FOREACH tab IN ARRAY ARRAY['contract_versions','obligations','finance_items','capital_milestones','legal_entries','capital_participants','capital_material_requests','capital_conditions','capital_issues','capital_decisions','obligation_confirmations','professional_state_changes'] LOOP
  parent_col:=CASE WHEN tab='obligation_confirmations' THEN 'obligation_id' WHEN tab='professional_state_changes' THEN 'record_id' ELSE 'id' END;
  EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY',tab);
  EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY',tab);
  EXECUTE format('CREATE POLICY professional_read ON app.%I FOR SELECT USING(EXISTS(SELECT 1 FROM app.records r WHERE r.workspace_id=%I.workspace_id AND r.id=%I.%I))',tab,tab,tab,parent_col);
  EXECUTE format('CREATE POLICY professional_insert ON app.%I FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM app.records r WHERE r.workspace_id=%I.workspace_id AND r.id=%I.%I AND r.created_by=app.actor() AND r.trashed_at IS NULL))',tab,tab,tab,parent_col);
  EXECUTE format('GRANT SELECT,INSERT ON app.%I TO mwb_app',tab);
  IF tab NOT IN('legal_entries','capital_decisions','obligation_confirmations','professional_state_changes') THEN
   EXECUTE format('CREATE POLICY professional_update ON app.%I FOR UPDATE USING(EXISTS(SELECT 1 FROM app.records r WHERE r.workspace_id=%I.workspace_id AND r.id=%I.%I AND r.created_by=app.actor() AND r.trashed_at IS NULL)) WITH CHECK(EXISTS(SELECT 1 FROM app.records r WHERE r.workspace_id=%I.workspace_id AND r.id=%I.%I AND r.created_by=app.actor() AND r.trashed_at IS NULL))',tab,tab,tab,parent_col,tab,tab,parent_col);
   EXECUTE format('GRANT UPDATE ON app.%I TO mwb_app',tab);
  END IF;
 END LOOP;
END $$;
CREATE INDEX contract_versions_container ON app.contract_versions(workspace_id,contract_record_id);
CREATE INDEX obligations_deadline ON app.obligations(workspace_id,deadline_status,confirmed_date,confirmed_datetime);
CREATE INDEX obligations_contract ON app.obligations(workspace_id,contract_version_id);
CREATE INDEX finance_workflow ON app.finance_items(workspace_id,finance_kind,workflow_status,verification_status);
CREATE INDEX milestone_due ON app.capital_milestones(workspace_id,project_id,due_date,due_at);
CREATE INDEX obligation_history ON app.obligation_confirmations(obligation_id,confirmed_at,id);
CREATE INDEX professional_changes_history ON app.professional_state_changes(record_id,changed_at,id);
CREATE INDEX legal_entries_project ON app.legal_entries(workspace_id,project_id);
CREATE INDEX capital_participants_project ON app.capital_participants(workspace_id,project_id);
CREATE INDEX capital_material_requests_project ON app.capital_material_requests(workspace_id,project_id);
CREATE INDEX capital_conditions_project ON app.capital_conditions(workspace_id,project_id);
CREATE INDEX capital_issues_project ON app.capital_issues(workspace_id,project_id);
CREATE INDEX capital_decisions_project ON app.capital_decisions(workspace_id,project_id);
ALTER TABLE app.records FORCE ROW LEVEL SECURITY;
