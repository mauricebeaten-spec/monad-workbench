-- One operation identity cannot be reused on another device or workspace.
ALTER TABLE app.sync_receipts ADD CONSTRAINT sync_operation_actor_unique UNIQUE(user_id,operation_id);
