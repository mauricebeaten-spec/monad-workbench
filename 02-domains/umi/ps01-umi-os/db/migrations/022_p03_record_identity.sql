-- P03 is additive. Existing objects, sessions and authorization remain intact.
ALTER TABLE app.records DROP CONSTRAINT records_record_kind_check;
ALTER TABLE app.records ADD CONSTRAINT records_record_kind_check CHECK(record_kind IN(
 'NOTE','DEMO_HARD_COMMITMENT','CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT',
 'CONTRACT_VERSION','OBLIGATION','FINANCE_ITEM','CAPITAL_MILESTONE','LEGAL_ENTRY','CAPITAL_PARTICIPANT','CAPITAL_MATERIAL_REQUEST','CAPITAL_CONDITION','CAPITAL_ISSUE','CAPITAL_DECISION'));
CREATE INDEX records_domain_active ON app.records(workspace_id,record_kind,updated_at DESC,id DESC) WHERE trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL;
