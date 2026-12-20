BEGIN;
SET LOCAL ROLE umi_personal_owner;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA IF NOT EXISTS umi_personal AUTHORIZATION umi_personal_owner;
CREATE TABLE IF NOT EXISTS umi_personal.records (
  owner_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('contact','capture','mirror','dialogue','decision','reconciled','preference','observation')),
  id uuid NOT NULL,
  value jsonb NOT NULL CHECK (jsonb_typeof(value) = 'object' AND octet_length(value::text) <= 65536),
  version integer NOT NULL CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, kind, id)
);
CREATE TABLE IF NOT EXISTS umi_personal.exports (
  owner_id uuid NOT NULL,
  folder text NOT NULL CHECK (folder IN ('brief','decision','capture','crm')),
  name text NOT NULL CHECK (name ~ '^[a-zA-Z0-9_-]{1,150}\.md$'),
  body text NOT NULL CHECK (octet_length(body) <= 131072),
  PRIMARY KEY (owner_id,folder,name)
);
ALTER TABLE umi_personal.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE umi_personal.exports ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='umi_personal' AND tablename='records' AND policyname='owner_scope') THEN
    CREATE POLICY owner_scope ON umi_personal.records TO umi_personal_app
      USING (owner_id = nullif(current_setting('umi.owner_id',true),'')::uuid)
      WITH CHECK (owner_id = nullif(current_setting('umi.owner_id',true),'')::uuid);
  END IF;
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='umi_personal' AND tablename='exports' AND policyname='owner_scope') THEN
    CREATE POLICY owner_scope ON umi_personal.exports TO umi_personal_app
      USING (owner_id = nullif(current_setting('umi.owner_id',true),'')::uuid)
      WITH CHECK (owner_id = nullif(current_setting('umi.owner_id',true),'')::uuid);
  END IF;
END $$;
GRANT USAGE ON SCHEMA umi_personal TO umi_personal_app;
GRANT SELECT, INSERT, UPDATE(value,version,updated_at) ON umi_personal.records TO umi_personal_app;
GRANT SELECT, INSERT ON umi_personal.exports TO umi_personal_app;
COMMIT;
