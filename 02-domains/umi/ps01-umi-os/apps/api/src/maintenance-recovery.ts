import type {FastifyInstance, FastifyReply} from 'fastify';
import {backupFreshness, maintenanceSession, RecoveryTarget, type RecoveryApproval} from '../../../packages/domain/recovery-target';
import {pgReadOnly} from '../../../packages/domain/pg-admission';

export const backupStatusPath = '/api/v1/maintenance/backup-status';
const staticReads = new Set([
    '/api/v1/me', '/api/v1/workspaces', '/api/v1/overview', '/api/v1/search', '/api/v1/notes',
    '/api/v1/notes/recent', '/api/v1/notes/:id', '/api/v1/tasks/:id', '/api/v1/task-waiting-summary',
    '/api/v1/meetings', '/api/v1/projects', '/api/v1/learning-links', '/api/v1/actions/:id',
    '/api/v1/actions/:id/handoffs', '/api/v1/workspaces/:space/records',
    '/api/v1/workspaces/:space/records/:id', '/api/v1/workspaces/:space/records/:id/sharing',
    '/api/v1/workspaces/:space/permission-projection', '/api/v1/workspaces/:space/documents',
    '/api/v1/workspaces/:space/documents/:id/versions', '/api/v1/workspaces/:space/documents/:id/versions/:version',
    ...['learning-items','experiments','reviews'].flatMap(group=>['/api/v1/'+group,'/api/v1/'+group+'/:id']),
]);
// Match the registered method and route template, including the leaf. A new
// automatic action nested inside an existing business module stays closed.
const localRoutes:Record<string,Set<string>> = {
    GET:new Set(['csrf','actions','actions/:id/sharing','action-today','action-conflicts','devices','sync/pull','sync/snapshots/:id',
        'attachments/:id/download','attachments/:id/content','exports/:id','exports/:id/download','deletions/:id',
        'specialties','specialties/:id','specialties/:id/history',
        'boss-report','p03-today','reminders','reminders/rules','reminders/sources','reminders/rule-page','reminders/:id','devices/:id/reminders/status']),
    POST:new Set(['notes','notes/batch','projects','workspaces/:space/records','workspaces/:space/records/:id/open',
        'workspaces/:space/records/:id/trash','workspaces/:space/records/:id/restore','workspaces/:space/actions',
        ...['transition','process','archive','focus','trash','restore','series-change','handoffs'].map(op=>'actions/:id/'+op),
        'workspaces/:space/specialties','specialties/:id/commands/:command','specialties/:id/trash','specialties/:id/restore',
        'devices','devices/:id/status','devices/:id/revoke','sync/snapshots','sync/snapshots-batch','sync/pull-batch','sync/push',
        'learning-items','learning-items/:id/ability','experiments','reviews','attachments/init','attachments/complete',
        'exports','deletions/preview','deletions/:id/confirm']),
    PATCH:new Set(['me','actions/:id','notes/:id','workspaces/:space/records/:id','specialties/:id','learning-items/:id','experiments/:id','reviews/:id']),
    PUT:new Set(['attachments/:id/content']),
};
function privateHeaders(reply:FastifyReply) {
    return reply.header('Cache-Control','private, no-store').header('Vary','Cookie').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer');
}
export function registerRecoveryGate(app:FastifyInstance, target:RecoveryTarget, instance:string, verifyJournal:()=>Promise<void>) {
    const accepted = new WeakMap<object,RecoveryApproval>();
    let verifiedApproval:string | undefined;
    async function checkedApproval() {
        const approval = await target.approval();
        if (approval && verifiedApproval !== approval.id) {
            try { await verifyJournal(); } catch { return null; }
            verifiedApproval = approval.id;
        }
        return approval;
    }
    app.addHook('onRoute',route=>{
        if (route.method !== 'GET' && route.method !== 'HEAD') return;
        const original = route.handler;
        route.handler = function(req,reply) {
            if (accepted.get(req)?.decision === 'ALLOW_LOCAL_READS') return pgReadOnly(async()=>original.call(this,req,reply));
            return original.call(this,req,reply);
        };
    });
    app.addHook('onRequest',async(req,reply)=>{
        const route = req.routeOptions.url ?? '';
        if (route === backupStatusPath && req.method === 'GET') {
            privateHeaders(reply);
            const active=target.active();
            if (!maintenanceSession(req.headers.cookie,instance,active)) return reply.code(403).send({error:'MAINTENANCE_FORBIDDEN'});
            if (Object.keys(req.query as object).length) return reply.code(400).send({error:'INVALID_REQUEST'});
            const approved = active ? await checkedApproval() : null;
            return reply.send({...backupFreshness(instance), restore_mode:active,
                traffic:active ? approved?.decision === 'ALLOW_LOCAL_BUSINESS' ? 'LOCAL_BUSINESS' : approved ? 'LOCAL_READS_ONLY' : 'CLOSED' : 'NORMAL'});
        }
        if (!target.active()) return;
        privateHeaders(reply);
        const approval = await checkedApproval();
        if (!approval) return reply.code(503).send({error:'RESTORE_TRAFFIC_CLOSED'});
        const read = req.method === 'GET' || req.method === 'HEAD';
        const readonlyAllowed = read && (staticReads.has(route) || route === '/api/v1/actions' && (req.query as {kind?:string})?.kind !== 'EVENT_OCCURRENCE');
        const normalLocal = approval.decision === 'ALLOW_LOCAL_BUSINESS' && (
            route.startsWith('/api/v1/') && localRoutes[read?'GET':req.method]?.has(route.slice('/api/v1/'.length)) || read && route === '/api/runtime-status'
            || req.method === 'POST' && (route === '/api/auth/sign-in/email' || route === '/api/auth/:action' && req.url === '/api/auth/sign-out')
        );
        if (req.headers.authorization || !(readonlyAllowed || normalLocal)) return reply.code(403).send({error:'RESTORE_CAPABILITY_DISABLED'});
        accepted.set(req,approval);
    });
    // onRequest returns the dedicated status before regular authentication, CSRF,
    // admission, native session handling or business handlers can run.
    app.get(backupStatusPath,{exposeHeadRoute:false},async()=>{throw Error('MAINTENANCE_HANDLER_ORDER');});
    return accepted;
}
