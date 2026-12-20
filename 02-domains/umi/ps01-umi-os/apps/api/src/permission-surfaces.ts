import type {FastifyInstance, FastifyRequest} from 'fastify';
import type pg from 'pg';
import type {Config} from '../../../packages/domain/config';
import {fields, record, requireSpace} from '../../../packages/domain/records';
import {AppError} from '../../../packages/domain/security';

const livePath = '/api/v1/health/live';
const readyPath = '/api/v1/health/ready';

export function isPublicHealthRead(method: string, route: string | undefined) {
    return (method === 'GET' || method === 'HEAD') && (route === livePath || route === readyPath);
}

export function registerHealthRoutes(app: FastifyInstance, checkReady: () => Promise<void>, directHealth: () => Promise<object>) {
    app.get(livePath, async () => ({status: 'ok'}));
    app.get(readyPath, async (_req, reply) => {
        try {
            await checkReady();
            return {status: 'ok'};
        } catch {
            return reply.code(503).send({status: 'unavailable'});
        }
    });
    // Both Web proxies set this marker on every upstream request. Let Fastify
    // match the legacy route once, including HEAD and query-string variants.
    app.get('/api/health', async req => req.headers['x-mwb-web-proxy'] === undefined
        ? directHealth() : {status: 'ok'});
}

export function fixtureProbesAllowed(cfg: Pick<Config, 'profile' | 'purpose'>, dailyMode: boolean, env: NodeJS.ProcessEnv) {
    return cfg.purpose === 'automation' && (cfg.profile === 'integration' || cfg.profile === 'e2e') &&
        !dailyMode && env.MWB_READ_ONLY_VIEW === undefined && env.MWB_PERMISSION_PROBES === '1';
}

type ProbeTransaction = (req: FastifyRequest, read: (client: pg.PoolClient) => Promise<unknown>) => Promise<unknown>;

export function registerPermissionProbes(app: FastifyInstance, enabled: boolean, params: object, tx: ProbeTransaction,
    counters: {export: number; fake: number}, isRecovering: () => boolean) {
    if (!enabled) return;
    const options = {schema: {params}, onRequest: async () => {
        // A running test process can enter recovery after route registration.
        if (isRecovering()) throw new AppError(403, 'RESTORE_CAPABILITY_DISABLED');
    }};
    app.get('/api/v1/workspaces/:space/permission-projection', options, req => tx(req, async client => {
        const {space} = req.params as {space: string};
        await requireSpace(client, space);
        const rows = await client.query(`SELECT ${fields} FROM app.records WHERE workspace_id=$1 AND trashed_at IS NULL AND record_kind IN('NOTE','DEMO_HARD_COMMITMENT')`, [space]);
        return {scope: 'P01_CURRENT_AUTHORIZED_PROJECTION_NOT_OFFLINE_SYNC', records: rows.rows};
    }));
    app.get('/api/v1/workspaces/:space/records/:id/export-probe', options, req => tx(req, async client => {
        const {space, id} = req.params as {space: string; id: string};
        await record(client, space, id);
        counters.export++;
        return {status: 'P01_AUTHORIZED_PROBE', full_export: 'NOT_IMPLEMENTED'};
    }));
    app.post('/api/v1/workspaces/:space/records/:id/ai-probe', options, req => tx(req, async client => {
        const {space, id} = req.params as {space: string; id: string};
        const source = await record(client, space, id);
        counters.fake++;
        return {status: 'FAKE_PERMISSION_PROBE', source_id: source.id, is_synthetic: true, external_calls: 0};
    }));
}
