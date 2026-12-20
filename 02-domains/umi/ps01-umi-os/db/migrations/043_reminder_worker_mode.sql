ALTER TABLE app.worker_health DROP CONSTRAINT worker_health_mode_check;
ALTER TABLE app.worker_health ADD CONSTRAINT worker_health_mode_check CHECK(mode IN('SKELETON_NO_DISPATCH','LOCAL_REMINDER_QUEUE_ONLY'));
