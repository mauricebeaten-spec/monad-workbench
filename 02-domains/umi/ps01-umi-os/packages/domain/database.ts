import pg from 'pg';
import {gatedPoolFor,inPgContext,task48Enabled,rollbackIfCertain,pgReadOnly} from './pg-admission';
// PostgreSQL DATE is a business calendar date, never a device-local midnight.
pg.types.setTypeParser(1082, value => value);
import type { Config } from './config.ts';
const runtimePoolSize = 5;
export const poolFor = (url: string, keepReady = false) => gatedPoolFor({ connectionString: url, max: runtimePoolSize, min: keepReady ? runtimePoolSize : 0, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000 });
// API readiness includes its bounded pool: the first concurrent user actions
// should not pay for four additional database authentication handshakes.
export async function readyRuntimePool(pool: pg.Pool) {
    const connections = await pgReadOnly(()=>Promise.allSettled(Array.from({ length: runtimePoolSize }, () => pool.connect())));
    for (const connection of connections) if (connection.status === 'fulfilled') connection.value.release();
    const failed = connections.find(connection => connection.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
}
export async function transaction<T>(pool: pg.Pool, actor: string, fn: (c: pg.PoolClient) => Promise<T>, workspace?: string): Promise<T> {
    if(task48Enabled())return inPgContext(()=>transactionBody(pool,actor,fn,workspace));
    return transactionBody(pool,actor,fn,workspace);
}
async function transactionBody<T>(pool: pg.Pool, actor: string, fn: (c: pg.PoolClient) => Promise<T>, workspace?: string): Promise<T> {
    const c = await pool.connect();
    try {
        await c.query('BEGIN');
        // A single-space request narrows the actor's current membership set.
        // An overview rechecks every membership in the database for each statement.
        await c.query("SELECT set_config('mwb.actor',$1,true),set_config('mwb.workspace_id',$2,true)", [actor,workspace ?? '']);
        const value = await fn(c);
        await c.query('COMMIT');
        return value;
    }
    catch (e) {
        await rollbackIfCertain(c);
        throw e;
    }
    finally {
        c.release();
    }
}
export async function verifyRuntimeRole(pool: pg.Pool) {
    const result = await pool.query(`
        SELECT r.rolname,r.rolsuper,r.rolbypassrls,
          EXISTS (SELECT FROM pg_roles elevated WHERE (elevated.rolsuper OR elevated.rolbypassrls)
                  AND pg_has_role(r.oid,elevated.oid,'MEMBER')) AS elevated,
          EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                  WHERE n.nspname IN ('app','authn') AND c.relkind IN ('r','p')
                  AND pg_has_role(r.oid,c.relowner,'MEMBER')) AS owns_business
        FROM pg_roles r WHERE r.rolname=current_user`);
    const current = result.rows[0];
    if (!current || current.rolsuper || current.rolbypassrls || current.elevated) throw new Error('UNSAFE_DATABASE_ROLE');
    if (current.owns_business) throw new Error('RUNTIME_ROLE_OWNS_BUSINESS_TABLE');
    return {rolname:current.rolname,rolsuper:current.rolsuper,rolbypassrls:current.rolbypassrls};
}
export function pools(config: Config) { return { app: poolFor(config.databaseUrl), worker: poolFor(config.workerUrl) }; }
