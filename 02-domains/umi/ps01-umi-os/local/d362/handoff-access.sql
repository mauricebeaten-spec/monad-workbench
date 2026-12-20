-- D340 grants only the existing continuation text columns and row deletion.
BEGIN;
LOCK TABLE app.handoffs IN SHARE ROW EXCLUSIVE MODE;
CREATE POLICY d340_own_handoff_update ON app.handoffs FOR UPDATE TO __APP_ROLE__
    USING (EXISTS (
        SELECT 1 FROM app.records r
        WHERE r.workspace_id=handoffs.workspace_id AND r.id=handoffs.project_id
          AND r.record_kind='PROJECT' AND r.created_by=app.actor() AND app.member(r.workspace_id)
          AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
    ))
    WITH CHECK (EXISTS (
        SELECT 1 FROM app.records r
        WHERE r.workspace_id=handoffs.workspace_id AND r.id=handoffs.project_id
          AND r.record_kind='PROJECT' AND r.created_by=app.actor() AND app.member(r.workspace_id)
          AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
    ));
CREATE POLICY d340_own_handoff_delete ON app.handoffs FOR DELETE TO __APP_ROLE__
    USING (EXISTS (
        SELECT 1 FROM app.records r
        WHERE r.workspace_id=handoffs.workspace_id AND r.id=handoffs.project_id
          AND r.record_kind='PROJECT' AND r.created_by=app.actor() AND app.member(r.workspace_id)
          AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
    ));
GRANT UPDATE (session_goal, confirmed_decisions, latest_version_text, open_questions, protected_boundaries, next_step_text),
      DELETE ON TABLE app.handoffs TO __APP_ROLE__;
COMMIT;
