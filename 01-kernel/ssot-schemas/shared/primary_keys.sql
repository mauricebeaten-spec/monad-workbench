-- Included by install.psql within the same transaction as umi/schema_v1.sql.
DO $$
BEGIN
    IF current_setting('server_version_num')::int / 10000 <> 17
       OR coalesce(current_setting('kernel.install_for',true),'') <> 'umi'
       OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema'))
       OR EXISTS (SELECT 1 FROM pg_depend WHERE refclassid='pg_namespace'::regclass
                  AND refobjid='public'::regnamespace) THEN
        RAISE EXCEPTION 'Requires a new, empty PG17 database and an installation target';
    END IF;
END $$;

CREATE SCHEMA kernel_meta;
REVOKE ALL ON SCHEMA kernel_meta, public FROM PUBLIC;
CREATE TABLE kernel_meta.domain_lock (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    domain text NOT NULL CHECK (domain IN ('umi'))
);
CREATE DOMAIN kernel_meta.company_id AS uuid
    CHECK (VALUE::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
CREATE DOMAIN kernel_meta.contact_id AS uuid
    CHECK (VALUE::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
CREATE DOMAIN kernel_meta.proposal_version_id AS uuid
    CHECK (VALUE::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
CREATE DOMAIN kernel_meta.sku_version_id AS uuid
    CHECK (VALUE::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
CREATE DOMAIN kernel_meta.batch_id AS uuid
    CHECK (VALUE::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
CREATE DOMAIN kernel_meta.contract_id AS text COLLATE "C"
    CHECK (VALUE ~ '^(work|external):[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
CREATE DOMAIN kernel_meta.digest AS text COLLATE "C" CHECK (VALUE ~ '^[0-9a-f]{64}$');

CREATE FUNCTION kernel_meta.immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    RAISE EXCEPTION 'Immutable reference. Append a new version.';
END $$;
CREATE TRIGGER lock_reference BEFORE UPDATE OR DELETE ON kernel_meta.domain_lock
    FOR EACH ROW EXECUTE FUNCTION kernel_meta.immutable();
CREATE TRIGGER lock_table BEFORE TRUNCATE ON kernel_meta.domain_lock
    FOR EACH STATEMENT EXECUTE FUNCTION kernel_meta.immutable();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA kernel_meta FROM PUBLIC;
