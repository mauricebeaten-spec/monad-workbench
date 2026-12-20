-- Completion belongs to the user's reminder rule, independently of the source task.
ALTER TABLE app.reminder_rules
  ADD COLUMN completed_at timestamptz,
  ADD CONSTRAINT completed_reminder_is_disabled CHECK (completed_at IS NULL OR NOT enabled);
