DO $$ BEGIN
    IF current_setting('kernel.install_for') <> 'umi' THEN RAISE EXCEPTION 'Wrong domain'; END IF;
END $$;
INSERT INTO kernel_meta.domain_lock(domain) VALUES ('umi');
CREATE SCHEMA umi_core;
REVOKE ALL ON SCHEMA umi_core FROM PUBLIC;

CREATE TABLE umi_core.umi_task (
    source_domain text COLLATE "C" NOT NULL CHECK (source_domain IN ('work', 'external')),
    codename_summary text COLLATE "C" NOT NULL,
    due_at text COLLATE "C" NOT NULL CHECK (
        due_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$'
        AND pg_input_is_valid(due_at,'pg_catalog.timestamptz')),
    deep_link text COLLATE "C" PRIMARY KEY,
    CHECK (deep_link ~ ('^/internal/' || source_domain || '/tasks/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')),
    CHECK ((source_domain = 'work' AND codename_summary IN ('复核跟进事项','复核提案','核验批次','复核合同'))
        OR (source_domain = 'external' AND codename_summary IN ('复核合同','核对预算','核验标签','紧急复核')))
);

-- Use json, not jsonb, so duplicate members are rejected before normalization.
CREATE FUNCTION umi_core.receive_task(payload json) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF json_typeof(payload) IS DISTINCT FROM 'object' OR
       (SELECT array_agg(key ORDER BY key COLLATE "C") FROM json_each(payload))
         IS DISTINCT FROM ARRAY['codename_summary','deep_link','due_at','source_domain'] OR
       EXISTS (SELECT 1 FROM json_each(payload) WHERE json_typeof(value) <> 'string') THEN
        RAISE EXCEPTION 'INVALID_UMI_TASK';
    END IF;
    INSERT INTO umi_core.umi_task (source_domain,codename_summary,due_at,deep_link)
    VALUES (payload->>'source_domain',payload->>'codename_summary',payload->>'due_at',payload->>'deep_link')
    ON CONFLICT (deep_link) DO UPDATE SET codename_summary=EXCLUDED.codename_summary,due_at=EXCLUDED.due_at;
EXCEPTION WHEN check_violation OR not_null_violation THEN
    RAISE EXCEPTION 'INVALID_UMI_TASK';
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA umi_core FROM PUBLIC;
