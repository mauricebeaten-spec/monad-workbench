-- A revoked/closed task cannot reserve a hidden Today slot forever. The focus
-- row contains only this user's own choice (IDs/date/rank), never task content.
-- Actual task reads remain behind records RLS; selecting a new slot removes
-- stale own choices in the same per-user/date serialized transaction.
DROP POLICY typed_read ON app.task_focus;
CREATE POLICY typed_read ON app.task_focus FOR SELECT USING(user_id=app.actor());
DROP POLICY focus_delete ON app.task_focus;
CREATE POLICY focus_delete ON app.task_focus FOR DELETE USING(user_id=app.actor());
