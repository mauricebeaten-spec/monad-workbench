CREATE TABLE app.reminder_delivery_attempts(
 id uuid PRIMARY KEY,user_id text NOT NULL,device_id uuid NOT NULL,occurrence_id uuid NOT NULL,
 state text NOT NULL CHECK(state IN('QUEUED','SUBMITTED','DEVICE_REPORTED','FAILED','UNKNOWN')),
 schedule_version integer,result text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.reminder_delivery_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.reminder_delivery_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY delivery_attempt_owner ON app.reminder_delivery_attempts USING(user_id=app.actor()) WITH CHECK(user_id=app.actor());
GRANT SELECT,INSERT ON app.reminder_delivery_attempts TO mwb_app;
