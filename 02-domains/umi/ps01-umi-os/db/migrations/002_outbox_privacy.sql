-- Narrow processing projections as well as API views. The worker has no actor
-- and can only emit its heartbeat in P01; it cannot dispatch an outbox job.
DROP POLICY outbox_policy ON app.outbox;
CREATE POLICY outbox_read ON app.outbox FOR SELECT USING(EXISTS(SELECT 1 FROM app.records r WHERE r.id=record_id AND r.workspace_id=outbox.workspace_id));
CREATE POLICY outbox_insert ON app.outbox FOR INSERT WITH CHECK(EXISTS(SELECT 1 FROM app.records r WHERE r.id=record_id AND r.workspace_id=outbox.workspace_id AND r.created_by=app.actor()));
