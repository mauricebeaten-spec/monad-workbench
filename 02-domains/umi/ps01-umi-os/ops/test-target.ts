import pg from 'pg';
import { loadConfig, profiles, type Config, type TestProfile } from '../packages/domain/config';
export async function verifyInstance(pool: pg.Pool, cfg: Config, worker = false) {
    const target = profiles[cfg.profile];
    const r = await pool.query('SELECT current_database() db,current_user actor,instance_id,purpose FROM public.mwb_instance');
    if (r.rowCount !== 1 || r.rows[0].db !== target.database || r.rows[0].actor !== (worker ? target.workerRole : target.appRole) || r.rows[0].instance_id !== cfg.instanceId || r.rows[0].purpose !== cfg.purpose) throw new Error('DATABASE_INSTANCE_REFUSED');
    if (cfg.profile !== 'manual') {
        const forbidden = Object.entries(profiles).filter(([name])=>name!==cfg.profile).map(([,target])=>target.database);
        const access = await pool.query("SELECT datname,has_database_privilege(current_user,oid,'CONNECT') allowed FROM pg_database WHERE datname=ANY($1::text[])", [forbidden]);
        if (access.rows.some(row => row.allowed)) throw new Error('TEST_ROLE_OTHER_PROFILE_ACCESS_REFUSED');
    }
}
export async function assertTestTarget(profile: TestProfile = 'integration') {
    if (profile !== 'integration' && profile !== 'e2e' && profile !== 'closure') throw new Error('AUTOMATION_TARGET_REFUSED');
    const cfg = loadConfig(profile), pool = new pg.Pool({ connectionString: cfg.databaseUrl });
    try { await verifyInstance(pool, cfg); } finally { await pool.end(); }
    const worker = new pg.Pool({ connectionString: cfg.workerUrl });
    try { await verifyInstance(worker, cfg, true); } finally { await worker.end(); }
    return cfg;
}
if (process.argv[1]?.endsWith('test-target.ts')) {
    await assertTestTarget(process.argv.includes('--e2e') ? 'e2e' : 'integration');
    console.log('ISOLATED_TEST_TARGET_VERIFIED');
}
