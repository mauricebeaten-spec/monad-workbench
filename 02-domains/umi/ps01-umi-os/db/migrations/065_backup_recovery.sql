-- Additive, administrative migration. The runner appends the ledger row in this transaction.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
SET LOCAL search_path=pg_catalog;
SET LOCAL timezone='UTC';

DO $gate$
BEGIN
    IF (SELECT count(*) FROM public.mwb_migrations) <> 51 OR
        (SELECT encode(sha256(convert_to(string_agg(name||chr(9)||sha256||chr(10),'' ORDER BY name COLLATE "C"),'UTF8')),'hex')
         FROM public.mwb_migrations) IS DISTINCT FROM 'f4d0a682a968074554a65c0bec9dba491cc8d04f1026eca5a929978fa7037b4b'
    THEN RAISE EXCEPTION 'D304_EXPECTED_SIGNED_064'; END IF;
    IF EXISTS (SELECT FROM pg_roles WHERE rolname IN ('mwb_backup_reader','mwb_backup_witness'))
    THEN RAISE EXCEPTION 'D304_BACKUP_ROLE_EXISTS'; END IF;
END
$gate$;

-- Block changes to all journal inputs until genesis and triggers commit together.
LOCK TABLE app.data_deletions,app.data_deletion_tombstones,app.data_deletion_dependencies,
    app.data_deletion_files,app.purge_tombstones,app.data_retired_operations,app.memberships,
    app.devices,app.sync_receipts,app.operations,authn.receipts,app.reminder_operations,
    app.reminder_occurrences,app.reminder_deliveries,app.reminder_delivery_attempts,
    app.reminder_acknowledgements IN SHARE ROW EXCLUSIVE MODE;

CREATE SCHEMA mwb_recovery;
REVOKE ALL ON SCHEMA mwb_recovery FROM PUBLIC,mwb_app,mwb_worker,mwb_migrator;
CREATE TABLE mwb_recovery.head(
    singleton boolean PRIMARY KEY CHECK(singleton), lineage uuid NOT NULL, source_system text NOT NULL,
    seq bigint NOT NULL CHECK(seq>=0), head text NOT NULL CHECK(head ~ '^[0-9a-f]{64}$'),
    fenced boolean NOT NULL DEFAULT false
);
CREATE TABLE mwb_recovery.origin(
    singleton boolean PRIMARY KEY CHECK(singleton),
    body text NOT NULL,
    digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$')
);
DO $genesis$
DECLARE table_name text; prior jsonb; covered jsonb := '{}'::jsonb; metadata text;
    lineage_id uuid := gen_random_uuid(); source_id text := (pg_control_system()).system_identifier::text;
BEGIN
    FOREACH table_name IN ARRAY ARRAY[
        'app.data_deletions','app.data_deletion_tombstones','app.data_deletion_dependencies',
        'app.data_deletion_files','app.data_retired_operations','app.purge_tombstones','app.memberships','app.devices']
    LOOP
        EXECUTE format($q$SELECT jsonb_build_object('count',count(*),'sha256',encode(sha256(convert_to(
            coalesce(string_agg(row_hash,'' ORDER BY row_hash COLLATE "C"),''),'UTF8')),'hex'))
            FROM (SELECT encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') AS row_hash FROM %s r) h$q$,
            table_name::regclass) INTO prior;
        covered := covered || jsonb_build_object(table_name,prior);
    END LOOP;
    metadata := jsonb_build_object('version',1,'lineage',lineage_id,'source_system',source_id,
        'source_oid', (SELECT oid::text FROM pg_database WHERE datname=current_database()),
        'ledger064','f4d0a682a968074554a65c0bec9dba491cc8d04f1026eca5a929978fa7037b4b',
        'tables',covered)::text;
    INSERT INTO mwb_recovery.origin VALUES(true,metadata,encode(sha256(convert_to(metadata,'UTF8')),'hex'));
    INSERT INTO mwb_recovery.head(singleton,lineage,source_system,seq,head)
        SELECT true,lineage_id,source_id,0,digest FROM mwb_recovery.origin;
END
$genesis$;
CREATE TABLE mwb_recovery.events(
    seq bigint PRIMARY KEY, prior text NOT NULL, kind text NOT NULL, body text NOT NULL, digest text NOT NULL
);
CREATE TABLE mwb_recovery.replay_state(
    singleton boolean PRIMARY KEY CHECK(singleton), lineage uuid NOT NULL, base_seq bigint NOT NULL,
    highwater bigint NOT NULL, head text NOT NULL, state text NOT NULL CHECK(state IN('FILES_PENDING','RECONCILED'))
);
CREATE TABLE mwb_recovery.operation_review(
    namespace text NOT NULL, actor text NOT NULL, operation text NOT NULL, PRIMARY KEY(namespace,actor,operation)
);
CREATE TABLE mwb_recovery.notification_review(
    kind text NOT NULL, id uuid NOT NULL, source_state text NOT NULL, disposition text NOT NULL,
    PRIMARY KEY(kind,id)
);
CREATE TABLE mwb_recovery.removed_files(
    deletion_id uuid NOT NULL, object_id uuid NOT NULL, size_bytes bigint, sha256 text,
    PRIMARY KEY(deletion_id,object_id)
);

CREATE FUNCTION mwb_recovery.append(k text,p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE h mwb_recovery.head; n bigint; b text:=p::text; d text;
BEGIN
    SELECT * INTO STRICT h FROM mwb_recovery.head WHERE singleton FOR UPDATE;
    IF h.source_system<>(pg_control_system()).system_identifier::text THEN RETURN; END IF;
    IF h.fenced THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='RECOVERY_SOURCE_CONTROL_FENCED'; END IF;
    n:=h.seq+1;
    d:=encode(sha256(convert_to(concat_ws(chr(10),h.head,n::text,k,b),'UTF8')),'hex');
    INSERT INTO mwb_recovery.events VALUES(n,h.head,k,b,d);
    UPDATE mwb_recovery.head SET seq=n,head=d WHERE singleton;
END $$;

CREATE FUNCTION mwb_recovery.capture() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE j jsonb; kind text;
BEGIN
    IF (SELECT source_system FROM mwb_recovery.head WHERE singleton)<>(pg_control_system()).system_identifier::text THEN RETURN NULL; END IF;
    CASE TG_TABLE_NAME
    WHEN 'data_deletions' THEN
        IF OLD.status<>'PREVIEW' OR NEW.status='PREVIEW' THEN RETURN NULL; END IF;
        kind:='DELETE_SOURCE';
        j:=jsonb_build_object('id',NEW.id,'space',NEW.workspace_id,'actor',NEW.owner_id,'kind',NEW.object_kind,
            'object',NEW.object_id,'version',NEW.base_version,'epoch',NEW.member_epoch,'preview',NEW.preview_key,
            'confirm',NEW.confirm_key,'at',NEW.confirmed_at,'impact',NEW.impact,'impact_hash',NEW.impact_hash,
            'dependencies',(SELECT COALESCE(jsonb_agg(jsonb_build_array(source_kind,source_id,source_version)
                ORDER BY source_kind,source_id,source_version),'[]') FROM app.data_deletion_dependencies WHERE deletion_id=NEW.id));
    WHEN 'purge_tombstones' THEN
        kind:='PURGE_RECORD'; j:=jsonb_build_object('space',NEW.workspace_id,'actor',NEW.actor,'object',NEW.record_id,'preview',NEW.preview_id);
    WHEN 'data_retired_operations' THEN
        kind:='RETIRE'; j:=jsonb_build_object('actor',NEW.owner_id,'namespace',NEW.namespace,'operation',NEW.operation_key);
    WHEN 'memberships' THEN
        IF TG_OP='DELETE' THEN
            kind:='REVOKE_MEMBER'; j:=jsonb_build_object('actor',OLD.user_id,'space',OLD.workspace_id,'epoch',OLD.auth_epoch+1);
        ELSE
            IF OLD.status=NEW.status AND OLD.auth_epoch=NEW.auth_epoch AND OLD.role=NEW.role
                AND (OLD.workspace_id,OLD.user_id)=(NEW.workspace_id,NEW.user_id) THEN RETURN NULL; END IF;
            -- Even a later regrant cannot revive the older membership epoch.
            kind:='REVOKE_MEMBER'; j:=jsonb_build_object('actor',OLD.user_id,'space',OLD.workspace_id,'epoch',greatest(OLD.auth_epoch+1,NEW.auth_epoch));
        END IF;
    WHEN 'devices' THEN
        IF TG_OP='DELETE' THEN j:=jsonb_build_object('id',OLD.id,'actor',OLD.user_id,'at',transaction_timestamp());
        ELSE
            IF NEW.revoked_at IS NULL OR NEW.revoked_at IS NOT DISTINCT FROM OLD.revoked_at THEN RETURN NULL; END IF;
            j:=jsonb_build_object('id',NEW.id,'actor',NEW.user_id,'at',NEW.revoked_at);
        END IF;
        kind:='REVOKE_DEVICE';
    WHEN 'sync_receipts' THEN
        kind:='OPERATION'; j:=jsonb_build_object('actor',NEW.user_id,'namespace','SYNC','operation',NEW.operation_id);
    WHEN 'operations' THEN
        kind:='OPERATION'; j:=jsonb_build_object('actor',NEW.actor,'namespace','BUSINESS','operation',
            encode(sha256(convert_to(NEW.operation_id,'UTF8')),'hex'));
    WHEN 'receipts' THEN
        kind:='OPERATION'; j:=jsonb_build_object('actor',NEW.actor,'namespace','AUTH','operation',
            encode(sha256(convert_to(NEW.key,'UTF8')),'hex'));
    WHEN 'reminder_operations' THEN
        kind:='OPERATION'; j:=jsonb_build_object('actor',NEW.user_id,'namespace','REMINDER','operation',NEW.operation_id);
    WHEN 'reminder_occurrences' THEN
        kind:='NOTIFICATION'; j:=jsonb_build_object('kind','OCCURRENCE','id',NEW.id,'state',NEW.status,'version',NEW.schedule_version);
    WHEN 'reminder_deliveries' THEN
        kind:='NOTIFICATION'; j:=jsonb_build_object('kind','DELIVERY','id',NEW.id,'state',NEW.state,'version',NEW.desired_schedule_version);
    WHEN 'reminder_delivery_attempts' THEN
        kind:='NOTIFICATION'; j:=jsonb_build_object('kind','ATTEMPT','id',NEW.id,'state',NEW.state,'version',NEW.schedule_version);
    WHEN 'reminder_acknowledgements' THEN
        kind:='NOTIFICATION'; j:=jsonb_build_object('kind','OCCURRENCE','id',NEW.occurrence_id,'state','ACKNOWLEDGED','version',NEW.schedule_version);
    ELSE RAISE EXCEPTION 'RECOVERY_UNREGISTERED_TABLE';
    END CASE;
    PERFORM mwb_recovery.append(kind,j);
    RETURN NULL;
END $$;
CREATE TRIGGER recovery_deletion AFTER UPDATE OF status ON app.data_deletions FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_purge AFTER INSERT ON app.purge_tombstones FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_retire AFTER INSERT ON app.data_retired_operations FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_membership AFTER UPDATE OR DELETE ON app.memberships FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_device AFTER UPDATE OF revoked_at OR DELETE ON app.devices FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_sync_op AFTER INSERT ON app.sync_receipts FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_business_op AFTER INSERT ON app.operations FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_auth_op AFTER INSERT ON authn.receipts FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_reminder_op AFTER INSERT ON app.reminder_operations FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_occurrence AFTER INSERT OR UPDATE OF status ON app.reminder_occurrences FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_delivery AFTER INSERT OR UPDATE OF state ON app.reminder_deliveries FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_attempt AFTER INSERT ON app.reminder_delivery_attempts FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();
CREATE TRIGGER recovery_ack AFTER INSERT OR UPDATE ON app.reminder_acknowledgements FOR EACH ROW EXECUTE FUNCTION mwb_recovery.capture();

-- Catch retries on a newly authenticated installation as well as the restored, revoked installation.
-- An exception rolls back any entity written by the same operation before receipt insertion.
CREATE FUNCTION mwb_recovery.fence_operation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ns text; actor_id text; op text;
BEGIN
    IF TG_TABLE_NAME='operations' THEN
        ns:='BUSINESS'; actor_id:=NEW.actor; op:=encode(sha256(convert_to(NEW.operation_id,'UTF8')),'hex');
    ELSIF TG_TABLE_NAME='receipts' THEN
        ns:='AUTH'; actor_id:=NEW.actor; op:=encode(sha256(convert_to(NEW.key,'UTF8')),'hex');
    ELSIF TG_TABLE_NAME='sync_receipts' THEN ns:='SYNC'; actor_id:=NEW.user_id; op:=NEW.operation_id::text;
    ELSE ns:='REMINDER'; actor_id:=NEW.user_id; op:=NEW.operation_id::text; END IF;
    IF EXISTS(SELECT FROM mwb_recovery.operation_review r WHERE (r.namespace,r.actor,r.operation)=(ns,actor_id,op))
        THEN RAISE EXCEPTION USING ERRCODE='PD409',MESSAGE='RESTORED_OPERATION_REQUIRES_REVIEW'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER recovery_fence BEFORE INSERT ON app.sync_receipts FOR EACH ROW EXECUTE FUNCTION mwb_recovery.fence_operation();
CREATE TRIGGER recovery_fence BEFORE INSERT ON app.operations FOR EACH ROW EXECUTE FUNCTION mwb_recovery.fence_operation();
CREATE TRIGGER recovery_fence BEFORE INSERT ON authn.receipts FOR EACH ROW EXECUTE FUNCTION mwb_recovery.fence_operation();
CREATE TRIGGER recovery_fence BEFORE INSERT ON app.reminder_operations FOR EACH ROW EXECUTE FUNCTION mwb_recovery.fence_operation();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mwb_recovery FROM PUBLIC,mwb_app,mwb_worker,mwb_migrator;

-- Only these two new roles may use the backup catalog; credentials and HBA are provisioned separately.
CREATE ROLE mwb_backup_reader LOGIN NOSUPERUSER NOBYPASSRLS NOREPLICATION INHERIT NOCREATEDB NOCREATEROLE CONNECTION LIMIT 1 PASSWORD NULL;
CREATE ROLE mwb_backup_witness LOGIN NOSUPERUSER NOBYPASSRLS NOREPLICATION INHERIT NOCREATEDB NOCREATEROLE CONNECTION LIMIT 1 PASSWORD NULL;
ALTER ROLE mwb_backup_reader SET default_transaction_read_only=on;
ALTER ROLE mwb_backup_witness SET default_transaction_read_only=on;
-- PostgreSQL hides data_directory from ordinary roles. Expose this one value
-- for cluster identity checks without granting pg_read_all_settings.
CREATE FUNCTION mwb_recovery.backup_data_directory() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS 'SELECT current_setting(''data_directory'')';
REVOKE ALL ON FUNCTION mwb_recovery.backup_data_directory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mwb_recovery.backup_data_directory() TO mwb_backup_reader,mwb_backup_witness;
GRANT USAGE ON SCHEMA app,authn,public,mwb_recovery TO mwb_backup_reader;
GRANT USAGE ON SCHEMA public,mwb_recovery TO mwb_backup_witness;
GRANT SELECT ON public.mwb_migrations,mwb_recovery.head,mwb_recovery.origin TO mwb_backup_witness;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO mwb_backup_reader,mwb_backup_witness;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_export_snapshot() TO mwb_backup_reader;

DO $grants$
DECLARE rel record; db name := current_database(); who name; routine record;
BEGIN
    -- Remove PUBLIC temp/side-effect entry points for the new reader roles, retaining
    -- the effective permissions of all existing named roles in this database.
    FOR who IN SELECT rolname FROM pg_roles WHERE rolname NOT IN ('mwb_backup_reader','mwb_backup_witness')
             AND rolname NOT LIKE 'pg_%' AND NOT rolsuper AND has_database_privilege(oid,db,'TEMPORARY')
    LOOP
        EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO %I',db,who);
    END LOOP;
    EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC',db);
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO mwb_backup_reader,mwb_backup_witness',db);
    FOR routine IN SELECT p.oid, p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE ((n.nspname IN ('app','authn','public') AND p.prosecdef AND p.provolatile='v')
            OR (n.nspname='pg_catalog' AND p.proname IN
                ('lo_creat','lo_create','lo_put','lo_unlink','lo_import','lo_from_bytea','lowrite',
                 'lo_truncate','lo_truncate64','pg_logical_emit_message')))
        AND EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE a.grantee=0 AND a.privilege_type='EXECUTE')
    LOOP
        FOR who IN SELECT rolname FROM pg_roles WHERE rolname NOT IN ('mwb_backup_reader','mwb_backup_witness')
            AND rolname NOT LIKE 'pg_%' AND NOT rolsuper AND has_function_privilege(oid,routine.oid,'EXECUTE')
        LOOP
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',routine.signature,who);
        END LOOP;
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC',routine.signature);
    END LOOP;
    FOR rel IN SELECT c.oid,c.relrowsecurity,n.nspname,c.relname,c.relkind
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('app','authn','public','mwb_recovery') AND c.relkind IN ('r','p','f','m','S') ORDER BY 3,4
    LOOP
        IF rel.relkind='S' THEN
            EXECUTE format('GRANT SELECT ON SEQUENCE %I.%I TO mwb_backup_reader',rel.nspname,rel.relname);
        ELSIF rel.relkind='r' THEN
            EXECUTE format('GRANT SELECT ON TABLE %I.%I TO mwb_backup_reader',rel.nspname,rel.relname);
            IF rel.relrowsecurity THEN
                EXECUTE format('CREATE POLICY d304_backup_select ON %I.%I FOR SELECT TO mwb_backup_reader USING (true)',
                    rel.nspname,rel.relname);
            END IF;
            IF has_any_column_privilege('mwb_backup_reader',rel.oid,'INSERT,UPDATE,REFERENCES')
               OR has_table_privilege('mwb_backup_reader',rel.oid,'DELETE,TRUNCATE,TRIGGER')
               OR has_any_column_privilege('mwb_backup_witness',rel.oid,'INSERT,UPDATE,REFERENCES')
               OR has_table_privilege('mwb_backup_witness',rel.oid,'DELETE,TRUNCATE,TRIGGER')
            THEN RAISE EXCEPTION 'D304_BACKUP_WRITE_PRIVILEGE'; END IF;
        ELSE
            RAISE EXCEPTION 'D304_UNSUPPORTED_SOURCE_RELATION';
        END IF;
    END LOOP;
    IF EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege('mwb_backup_reader',oid,'CREATE')
            OR has_schema_privilege('mwb_backup_witness',oid,'CREATE')) OR
        has_database_privilege('mwb_backup_reader',db,'CREATE,TEMPORARY') OR
        has_database_privilege('mwb_backup_witness',db,'CREATE,TEMPORARY')
    THEN RAISE EXCEPTION 'D304_BACKUP_WRITE_PRIVILEGE'; END IF;
END
$grants$;
