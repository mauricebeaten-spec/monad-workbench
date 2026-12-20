-- Incremental R2: legacy deleted_at is untouched; quarantine is not user trash.
ALTER TABLE app.records ADD COLUMN trashed_at timestamptz,
 ADD COLUMN trashed_by text REFERENCES authn."user"(id),
 ADD COLUMN quarantined_at timestamptz,
 ADD COLUMN origin text NOT NULL DEFAULT 'UNKNOWN' CHECK(origin IN('UNKNOWN','AUTOMATION','USER','DEMO'));
ALTER TABLE app.change_log ADD COLUMN tombstone boolean NOT NULL DEFAULT false;
ALTER TABLE authn."user" ADD COLUMN quarantined_at timestamptz;
CREATE INDEX records_active_page ON app.records(updated_at DESC,id DESC) WHERE deleted_at IS NULL AND trashed_at IS NULL AND quarantined_at IS NULL;
CREATE INDEX records_trash_page ON app.records(trashed_at DESC,id DESC) WHERE trashed_at IS NOT NULL AND quarantined_at IS NULL;
DROP POLICY records_read ON app.records;
CREATE POLICY records_read ON app.records FOR SELECT USING(
 app.member(workspace_id) AND deleted_at IS NULL AND quarantined_at IS NULL
 AND (created_by=app.actor() OR (trashed_at IS NULL AND visibility='WORKSPACE_MEMBERS')));
DROP POLICY records_update ON app.records;
CREATE POLICY records_update ON app.records FOR UPDATE USING(app.member(workspace_id) AND created_by=app.actor() AND deleted_at IS NULL AND quarantined_at IS NULL)
 WITH CHECK(app.member(workspace_id) AND created_by=app.actor() AND deleted_at IS NULL AND quarantined_at IS NULL);
-- Runtime callers may not classify legacy data or quarantine objects.
REVOKE UPDATE,INSERT ON app.records FROM mwb_app;
GRANT INSERT(id,workspace_id,created_by,title,content,visibility,sensitivity,record_kind,is_synthetic) ON app.records TO mwb_app;
GRANT UPDATE(title,content,visibility,row_version,updated_at,trashed_at,trashed_by) ON app.records TO mwb_app;
