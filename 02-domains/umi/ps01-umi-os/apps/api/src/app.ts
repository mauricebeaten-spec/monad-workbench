import {triageOnce} from './triage-once.ts';
import {validLocalPreview} from '../../../packages/contracts/triage-text.ts';
import {verifyInstance} from '../../../ops/test-target';
import {requirePhysicalPgBoundary,withPgAdmission,pgReadOnly,admissionCurrent,store} from '../../../packages/domain/pg-admission';
import {aiRequestPath,aiRequestDetails,noteAiRequest,logAiRequest,prepareTriageAudit} from '../../../packages/domain/ai-request-log.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {withAdmissionTraceRequest,traceRequestFailure} from '../../../packages/domain/admission-trace';
import fs from 'node:fs';
import path from 'node:path';
import {runtimeBuild,runtimeRoot,receiptPath,validReceipt,schemaReadiness} from '../../../ops/service-runtime.mjs';
import {onlineOperation,onlineBatchItem} from '../../../packages/domain/online-operation';
import {changeLifecycle,listNotes,openNote,recentNotes,noteSharing} from '../../../packages/domain/note-lifecycle';
import Fastify,{type FastifyRequest} from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { profiles,type Config } from '../../../packages/domain/config';
import { poolFor, readyRuntimePool, transaction, verifyRuntimeRole } from '../../../packages/domain/database';
import { AppError, hashToken, constantEqual, payloadHash } from '../../../packages/domain/security';
import {businessZone} from '../../../packages/domain/actions';
import {triageTodayInput,triageTodayVoice,validateTodayWav} from '../../../packages/domain/ai-provider';
import { fields, record, requireSpace, requireDailyNoteTarget, writeRecord } from '../../../packages/domain/records';
import { makeAuth } from './auth';
import {purgeStartupGuard,reconcileCommittedJournal} from '../../../packages/domain/purge-journal';
import {ProtectedPurgeJournal,withRecoverySession} from '../../../packages/domain/protected-purge';
import {PermanentDelete,type PurgeScope} from '../../../packages/domain/permanent-delete';
import {registerActionRoutes} from './action-routes';
import {changeDocumentLifecycle} from '../../../packages/domain/document-lifecycle';
import {DocumentStore} from '../../../packages/domain/document-store';
import {registerDocumentRoutes} from './document-routes';
import {registerTaskWaitingRoutes} from './task-waiting-routes';
import {registerTestApprovalRoutes} from './test-approval-routes';
import {registerP03Routes} from './p03-routes';
import {registerSyncRoutes} from './sync-routes';
import {registerPermissionLifecycle, revokeWorkspaceMember} from './permission-lifecycle';
import {requireBusinessSession} from './permission-entry';
import {captureOptIn,captureResponse} from './capture-response';
import {checkRequestPrincipal,checkExpectedActor} from './request-principal';
import {includeSpaces,getDeskAccess,readSpaces} from './daily-access';
import {fixtureProbesAllowed, isPublicHealthRead, registerHealthRoutes, registerPermissionProbes} from './permission-surfaces';
import {registerReminderRoutes} from './reminder-routes';
import {registerNativeAuth,nativeEnabled,validateNativeSession} from './native-auth';
import {TimeValidationError} from '../../../packages/domain/action-time';
import {dailyLaunchSetting,assertDailyModeInstance} from '../../../packages/contracts/daily-mode';
import {registerDailyModeGate} from './daily-mode-gate';
import {RecoveryTarget} from '../../../packages/domain/recovery-target';
import {registerRecoveryGate} from './maintenance-recovery';
import {admittedSignIn} from './admitted-sign-in';
import {createSignInDiagnostic,type SignInCapture} from './sign-in-diagnostic';
import {authErrorBody,permissionDiagnostic,permissionErrorResponse} from './permission-error-format';
const uuid = { type: 'string', format: 'uuid' };
const cookie = (header: string | undefined, name: string) => header?.split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))?.slice(name.length + 1);
const headers = (v: Record<string, any>) => new Headers(Object.entries(v).filter(([, v]) => v !== undefined).map(([k, v]): [string,string] => [k, String(v)]));
export async function createApp(cfg: Config, diagnostics?: {install:(app:any)=>void;authLogger:any},
    wechatFixture?: Parameters<typeof registerReminderRoutes>[3]) {
    const dailyMode=dailyLaunchSetting(cfg.profile,process.env.MWB_P04_TEST_APPROVAL,process.env.MWB_DAILY_MODE,process.env.MWB_READ_ONLY_VIEW);
    assertDailyModeInstance(dailyMode,cfg);
    const dailyCoreWrites = process.env.MWB_DAILY_CORE_WRITES === '1';
    if (process.env.MWB_DAILY_CORE_WRITES !== undefined && (!dailyCoreWrites || !dailyMode))
        throw Error('DAILY_WRITE_CONFIGURATION_REQUIRED');
    const fixtureProbes = fixtureProbesAllowed(cfg, dailyMode, process.env);
    const personalUpgradeEnabled = false;
    if(diagnostics && (!fixtureProbes||cfg.profile!=='e2e'||process.env.MWB_P04_TEST_APPROVAL!=='app48'||!process.connected))throw Error('TEST_ONLY_DIAGNOSTICS_REQUIRED');
    // No normal workbench launch until PGDATA/WAL physical containment exists.
    // Focused public fixture tests import the real P04 routes, not this startup.
    requirePhysicalPgBoundary();
    const app = Fastify({ logger: false, bodyLimit: 24000, trustProxy: false, ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false } } }), pool = poolFor(cfg.databaseUrl,true);
    const aiRequestRuntime = path.join(store, 'runtime');
    if(dailyCoreWrites)prepareTriageAudit(aiRequestRuntime,process.env.AI_PROVIDER==='qwen');
    app.addHook('onSend', async (req, reply, payload) => {
        if (reply.statusCode >= 400 && aiRequestPath(req.method, req.url) && typeof payload === 'string') {
            try { noteAiRequest(req, {resultCode: JSON.parse(payload)?.error}); }
            catch { /* An unrecognized response has no public result code. */ }
        }
        return payload;
    });
    app.addHook('onResponse', async (req, reply) => {
        if (!aiRequestPath(req.method, req.url)) return;
        const meta = aiRequestDetails(req);
        logAiRequest(aiRequestRuntime, req.method, req.url, reply.statusCode,
            reply.statusCode < 400 ? 'OK' : meta?.resultCode, meta);
    });
    const recovery = await RecoveryTarget.open(pool,cfg.instanceId).catch(async err=>{await pool.end();throw err;});
    const journal=new ProtectedPurgeJournal(cfg.instanceId);
    const readPurgeGuard = () => pgReadOnly(()=>purgeStartupGuard(pool,{read:()=>journal.readOnly(),append:()=>{throw Error('JOURNAL_READ_ONLY_CANNOT_APPEND');}}));
    const restoredRequests = registerRecoveryGate(app,recovery,cfg.instanceId,readPurgeGuard);
    const observeSignIn=createSignInDiagnostic(process.env.MWB_D50_SIGNIN_DIAG_FD,process.env.MWB_D50_SIGNIN_DIAG_ARM);
    const signInCaptures=new WeakMap<object,SignInCapture>();
    app.addHook('onRequest',(req,reply,done)=>{
        if(req.method==='POST'&&req.url==='/api/auth/sign-in/email'){
            const capture=observeSignIn(req.id);
            if(capture){
                signInCaptures.set(req,capture);
                reply.header('x-request-id',req.id);
                capture.mark('request_received');
            }
        }
        done();
    });
    diagnostics?.install(app);
    app.addHook('preValidation',async req=>{checkRequestPrincipal(req.method,req.routeOptions.url,req.params,req.query,req.body);});
    // These metadata GETs perform authentication/permission reads only.
    // Reuse the same read-only admission as GET /api/v1/reminders.
    const readOnlyRoutes = new Set([
        '/api/v1/devices',
        '/api/v1/reminders/rules',
        '/api/v1/reminders/wechat-push',
        '/api/v1/workspaces',
        '/api/v1/bootstrap',
        '/api/v1/me',
        '/api/v1/overview',
        '/api/v1/workspaces/:space/records',
        '/api/v1/workspaces/:space/records/:id',
        '/api/v1/notes',
        '/api/v1/notes/recent',
        ...(dailyCoreWrites ? ['/api/v1/specialties'] : []),
        '/api/v1/workspaces/:space/permission-projection',
        '/api/v1/reminders/sources',
    ]);
    app.addHook('onRoute',route=>{
        if(route.method==='GET' && readOnlyRoutes.has(route.url)){
            const original=route.handler;
            route.handler=function(req,reply){return pgReadOnly(async()=>original.call(this,req,reply));};
        }
    });
    registerDailyModeGate(app,dailyMode,personalUpgradeEnabled,dailyCoreWrites);
    // The TEST_ONLY startup retains one admitted connection instead of warming
    // multiple sessions outside its cross-process capacity reservation.
    try{
        if(recovery.active()){
            await pgReadOnly(async()=>{await verifyRuntimeRole(pool);await verifyInstance(pool,cfg);await schemaReadiness(pool,'api');});
        }else{
            await withRecoverySession(pool,async session=>{await verifyRuntimeRole(session);await verifyInstance(session,cfg);await schemaReadiness(session,'api');await reconcileCommittedJournal(session,journal);await purgeStartupGuard(session,journal);});
        }
    }catch(e){await pool.end();throw e;}
    const documentsEnabled=cfg.profile==='e2e'&&(!dailyMode||dailyCoreWrites)&&!!process.env.MWB_P05_LOCAL_ROOT;
    const purgeDocuments=documentsEnabled&&dailyCoreWrites?new DocumentStore(process.env.MWB_P05_LOCAL_ROOT):undefined;
    const purge=new PermanentDelete(pool,journal,undefined,dailyCoreWrites,purgeDocuments);
    const evidenceRoutes=new Set(['/api/runtime-status','/api/v1/devices','/api/v1/reminders/rules','/api/v1/reminders']);
    const evidenceContext=new AsyncLocalStorage<{request_id:string;method:string;route:string;started:number;signIn?:SignInCapture}>();
    let evidenceCount=0;
    const emitEvidence=(event:string,data:object)=>{
        const meta=evidenceContext.getStore();
        if(!meta||!evidenceRoutes.has(meta.route)||evidenceCount>=64)return;
        evidenceCount++;
        try{console.error(JSON.stringify({event,at:new Date().toISOString(),request_id:meta.request_id,method:meta.method,route:meta.route,elapsed_ms:Date.now()-meta.started,...data}));}catch{/* Evidence cannot change the response. */}
    };
    app.addHook('onRequest',(req,_reply,done)=>{
        const route=req.routeOptions.url??'';
        const id=/^req-[a-z0-9]{1,32}$/.test(req.id)?req.id:'INVALID';
        withAdmissionTraceRequest(id,req.method,route,()=>evidenceContext.run({request_id:id,method:req.method,route,started:Date.now(),signIn:signInCaptures.get(req)},done));
    });
    app.addHook('onResponse',async(req,reply)=>{signInCaptures.get(req)?.response('response_sent',reply.statusCode);emitEvidence('p04_d9b_response',{status:reply.statusCode});});
    app.addHook('onSend',async(req,reply,payload)=>{
        const route=req.routeOptions.url;
        if(req.method==='GET'&&reply.statusCode===200&&route&&evidenceRoutes.has(route)&&typeof payload==='string'){
            try{
                const value=JSON.parse(payload);
                if(route==='/api/runtime-status')emitEvidence('p04_d9b_response_summary',{status:reply.statusCode,state:['FULLY_READY','DEGRADED_WORKER_UNAVAILABLE'].includes(value.state)?value.state:null,worker_ready:typeof value.worker_ready==='boolean'?value.worker_ready:null});
                else if(route==='/api/v1/reminders')emitEvidence('p04_d9b_response_summary',{status:reply.statusCode,items:Array.isArray(value.items)?value.items.length:null});
                else emitEvidence('p04_d9b_response_summary',{status:reply.statusCode,items:Array.isArray(value)?value.length:null});
            }catch{/* Only bounded response metadata is observed. */}
        }
        return payload;
    });

    const auth = makeAuth(pool,cfg,diagnostics?.authLogger??{disabled:false,level:'error',disableColors:true,log(level:string,message:string,...values:unknown[]){
        if(level!=='error')return;
        const signIn=evidenceContext.getStore()?.signIn;
        if(signIn){
            for(const error of values.filter(x=>x instanceof Error).slice(0,2))signIn.error('better_auth',error);
        }
        emitEvidence('p04_d9b_auth_original',{stage:message==='INTERNAL_SERVER_ERROR'?'SESSION_BEFORE_APIERROR_WRAP':'AUTH_ERROR',source:'better-auth',errors:values.filter(x=>x instanceof Error).slice(0,2).map(permissionDiagnostic)});
    }},recovery.active()),csrfName=profiles[cfg.profile].cookiePrefix+'.csrf';
    // Resolve the session before entering a business READ ONLY transaction.
    // Retain the result only for this request, including a rejected session.
    const captureActors = new WeakMap<object,string>();
    const checkedSessions = new WeakMap<object, Awaited<ReturnType<typeof auth.api.getSession>>>();
    // Bind each downloaded projection to the session that supplied its authorized rows.
    // This runs after the existing handler, without another lookup or a new route.
    const localArchiveRoutes = new Set([
        '/api/v1/me', '/api/v1/workspaces', '/api/v1/daily-today', '/api/v1/actions', '/api/v1/notes', '/api/v1/specialties',
        '/api/v1/learning-items', '/api/v1/learning-items/:id', '/api/v1/experiments', '/api/v1/experiments/:id',
        '/api/v1/meetings', '/api/v1/notes/:id', '/api/v1/workspaces/:space/documents', '/api/v1/reminders/rule-page',
    ]);
    app.addHook('preSerialization', async (req,reply,value) => {
        if (dailyCoreWrites && captureOptIn(req.headers) && req.method==='POST') {
            return captureResponse(req,captureActors.get(req),reply.statusCode,value);
        }
        if (dailyCoreWrites && req.method==='GET' && req.headers['x-mwb-local-archive']==='1' &&
            reply.statusCode===200 && localArchiveRoutes.has(req.routeOptions.url || '')) {
            return {archive_actor:checkedSessions.get(req)?.user.id ?? null, value};
        }
        return value;
    });
    const triagePath='/api/v1/daily-today/ai-triage';
    const voicePath='/api/v1/daily-today/ai-voice-triage';
    const isTriage=(path?:string)=>path===triagePath||path===voicePath;
    const sessionLookup = async (req: {headers: Record<string, any>;routeOptions?:{url?:string}}) => {
        const approval = restoredRequests.get(req);
        if (!approval && !isTriage(req.routeOptions?.url)) return auth.api.getSession({headers:headers(req.headers)});
        const session = await pgReadOnly(()=>auth.api.getSession({headers:headers(req.headers),query:{disableRefresh:true,disableCookieCache:true}}));
        return session && (!approval || new Date(session.session.createdAt).getTime() >= approval.approvedAt) ? session : null;
    };
    // Some handlers perform their own pgReadOnly. Bind only Better Auth's session
    // lookup at request entry so its renewal/expiry branch retains normal admission.
    const sessionReaders = new WeakMap<object, () => ReturnType<typeof sessionLookup>>();
    const sessionForRequest = (req: {headers: Record<string, any>}) => {
        if (checkedSessions.has(req)) return Promise.resolve(checkedSessions.get(req) ?? null);
        const reader = sessionReaders.get(req);
        return reader && !admissionCurrent() ? reader() : sessionLookup(req);
    };
    const sessionCookie = (cfg.localHttp ? '' : '__Secure-') + profiles[cfg.profile].cookiePrefix + '.session_token';
    async function csrfScope(req: {headers: Record<string, any>}) {
        if (!cookie(req.headers.cookie, sessionCookie)) return 'anonymous';
        const session = await sessionForRequest(req);
        checkedSessions.set(req, session);
        return session ? 'session:' + session.session.id : 'anonymous';
    }
    function csrfSignature(nonce: string, scope: string) {
        return hashToken('csrf-v2\0' + scope + '\0' + nonce, cfg.secret);
    }
    function validCsrf(value: string | undefined, scope: string): boolean {
        if (!value || !/^[a-f0-9]{48}\.h1:[a-f0-9]{64}$/.test(value)) return false;
        const [nonce, signature] = value.split('.');
        return constantEqual(signature, csrfSignature(nonce, scope));
    }
    const counters = { fake: 0, export: 0 };
    const limits = new Map<string, {
        count: number;
        until: number;
    }>();
    app.addHook('onRequest', async (req, reply) => {
        reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer');
        const key = req.ip + ':' + (req.url.includes('sign-in') || req.url.includes('recovery') ? 'auth' : 'general'), now = Date.now();
        let bucket = limits.get(key);
        if (!bucket || bucket.until < now) {
            bucket = { count: 0, until: now + 60000 };
            limits.set(key, bucket);
        }
        if (++bucket.count > (key.endsWith(':auth') ? 30 : 1000))
            throw new AppError(429, 'RATE_LIMITED');
        if (isPublicHealthRead(req.method, req.routeOptions.url)) return;
        sessionReaders.set(req,AsyncLocalStorage.bind(() => sessionLookup(req)));
        const reading = req.method === 'GET' || req.method === 'HEAD';
        if(restoredRequests.has(req) && !['/api/v1/csrf','/api/auth/sign-in/email'].includes(req.routeOptions.url ?? '')){
            const session=await sessionLookup(req);
            if(!session)throw new AppError(401,'UNAUTHENTICATED');
            checkedSessions.set(req,session);
        }
        if (req.headers.authorization) {
            nativeEnabled(cfg);
            const s = await sessionForRequest(req);
            if (!s) throw new AppError(401,'UNAUTHENTICATED');
            await validateNativeSession(pool,s.user.id,s.session.id);
            if (reading || isTriage(req.routeOptions.url)) checkedSessions.set(req,s);
            if (!isTriage(req.routeOptions.url)) return;
        }
        const route = req.routeOptions.url;
        if (reading && req.headers.cookie && route && (readOnlyRoutes.has(route) ||
            route === '/api/v1/reminders' || route === '/api/v1/task-waiting-summary' || route === '/api/v1/daily-today')) {
            checkedSessions.set(req,await sessionForRequest(req));
        }
        if(req.method==='POST'&&req.url==='/api/v1/native-auth/exchange'){nativeEnabled(cfg);return;}
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
            if (req.headers.origin !== cfg.origin)
                throw new AppError(403, 'ORIGIN_REJECTED');
            const token = cookie(req.headers.cookie, csrfName), sent = req.headers['x-csrf-token'];
            if (!token || typeof sent !== 'string' || !constantEqual(token, sent))
                throw new AppError(403, 'CSRF_REJECTED');
            if (!validCsrf(token, await csrfScope(req)))
                throw new AppError(403, 'CSRF_REJECTED');
        }
        if (route && req.method !== 'OPTIONS') {
            const session = await requireBusinessSession(req.method,route,()=>sessionForRequest(req));
            if (session) checkedSessions.set(req,session);
        }
    });
    let requestFailureEvidenceCount=0;
    app.setNotFoundHandler((_req,reply)=>reply.code(404).send({error:'NOT_FOUND'}));
    app.setErrorHandler((err: any, req, reply) => {
        const route=req.routeOptions.url,diagnostic=permissionDiagnostic(err);
        const source=err instanceof TimeValidationError?'time':err instanceof AppError?'application':'framework';
        const failure=permissionErrorResponse(err,source,route);
        signInCaptures.get(req)?.error('fastify',err);
        traceRequestFailure({code:diagnostic.code,cause:{code:diagnostic.cause_code}});
        const requestId=/^req-[a-z0-9]{1,32}$/.test(req.id)?req.id:null;
        if(route && evidenceRoutes.has(route) && requestFailureEvidenceCount<32){
            requestFailureEvidenceCount++;
            console.error(JSON.stringify({event:'p04_d9b_request_failure',at:new Date().toISOString(),
                request_id:requestId,method:req.method,route,status:failure.status,
                elapsed_ms:Math.round(reply.elapsedTime),...diagnostic}));
        }
        if(failure.status>=500){
            console.error(JSON.stringify({event:'API_REQUEST_FAILED',at:new Date().toISOString(),
                request_id:requestId,status:failure.status,...diagnostic}));
        }
        return reply.code(failure.status).send(failure.body);
    });
    const actor = async (req: any) => {
        const s = await sessionForRequest(req);
        if (!s) throw new AppError(401,'UNAUTHENTICATED');
        checkExpectedActor(req.routeOptions?.url,req.headers['x-mwb-expected-actor'],s.user.id,dailyCoreWrites);
        const checkActor = async () => {
            const user = await pool.query('SELECT quarantined_at FROM authn."user" WHERE id=$1',[s.user.id]);
            if (user.rows[0]?.quarantined_at) throw new AppError(401,'UNAUTHENTICATED');
            const revoked = await transaction(pool,s.user.id,async c =>
                (await c.query('SELECT 1 FROM app.devices WHERE user_id=app.actor() AND session_binding=$1 AND revoked_at IS NOT NULL LIMIT 1',[hashToken(s.session.id,cfg.secret)])).rowCount);
            if (revoked) throw new AppError(401,'DEVICE_REVOKED');
        };
        if ((req.method === 'GET' || req.method === 'HEAD') && !admissionCurrent()) await pgReadOnly(checkActor);
        else await checkActor();
        req.p04SessionBinding=hashToken(s.session.id,cfg.secret);
        if(dailyCoreWrites&&captureOptIn(req.headers))captureActors.set(req,s.user.id);
        return s.user.id;
    };
    const tx = async (req: any, fn: any) => transaction(pool, await actor(req), fn, req.params?.space);
    registerTaskWaitingRoutes(app,pool,actor);
    const deviceIdentity=async(req:any)=>{const id=await actor(req),s=await sessionForRequest(req);if(!s)throw new AppError(401,'UNAUTHENTICATED');return {actor:id,session:hashToken(s.session.id,cfg.secret)};};
    const sessionBinding = (sessionId:string) => hashToken(sessionId,cfg.secret);
    registerSyncRoutes(app,pool,deviceIdentity,sessionBinding);
    registerReminderRoutes(app,pool,deviceIdentity,wechatFixture,()=>!recovery.active());
    registerNativeAuth(app,pool,auth,cfg,req=>sessionForRequest(req));
    const build=runtimeBuild();
    registerHealthRoutes(app, () => pgReadOnly(() => schemaReadiness(pool,'api')), async () => {
        await pgReadOnly(() => pool.query('SELECT 1'));
        return {status:'ok',phase:'P04',mode:'fake',external:false,purpose:cfg.purpose,profile:cfg.profile,instance_id:cfg.instanceId,build,pid:process.pid,service_id:process.env.MWB_SERVICE_ID||null};
    });
    app.get('/api/runtime-status',async()=>{
        if(process.platform==='linux'&&process.env.STORAGE_BACKEND==='local'){
            await pgReadOnly(async()=>{
                await schemaReadiness(pool,'api');
                await purgeStartupGuard(pool,{read:()=>journal.readOnly(),append:()=>{throw Error('JOURNAL_READ_ONLY_CANNOT_APPEND');}});
            });
        }else{
            await pgReadOnly(()=>schemaReadiness(pool,'api'));
            await withRecoverySession(pool,async session=>{await purgeStartupGuard(session,journal);});
        }
        let worker=false;
        try{const entries=JSON.parse(fs.readFileSync(path.join(runtimeRoot,'.local',cfg.profile==='manual'?'processes.json':'e2e-processes.json'),'utf8'));const item=entries.find((x:any)=>x.name==='worker');if(item){process.kill(item.pid,0);worker=validReceipt(JSON.parse(fs.readFileSync(receiptPath(cfg.profile,item.service_id),'utf8')),item,cfg.instanceId);}}catch{/* A stale or incomplete receipt cannot prove readiness. */}
        return {state:worker?'FULLY_READY':'DEGRADED_WORKER_UNAVAILABLE',worker_ready:worker};
    });
    app.get('/api/v1/csrf', async (req, reply) => {
        const scope = await csrfScope(req);
        const previous = cookie(req.headers.cookie, csrfName);
        const nonce = randomBytes(24).toString('hex');
        const token = previous && validCsrf(previous, scope) ? previous : nonce + '.' + csrfSignature(nonce, scope);
        reply.header('Set-Cookie', `${csrfName}=${token}; HttpOnly; SameSite=Strict; Path=/${cfg.localHttp ? '' : '; Secure'}`);
        return { token };
    });
    app.route({ method: ['GET', 'POST'], url: '/api/auth/:action', handler: async (req, reply) => {
            const action = (req.params as any).action;
            if (!['get-session', 'sign-out'].includes(action))
                throw new AppError(404, 'NOT_FOUND');
            const current=action==='sign-out'?await sessionForRequest(req):null;
            // A stale window may not log out a different, now-current account.
            const expected=req.headers['x-mwb-expected-actor'];
            if(action==='sign-out'&&expected!==undefined){
                if(!current)throw new AppError(401,'UNAUTHENTICATED');
                checkExpectedActor('/api/auth/sign-out',expected,current.user.id);
            }
            const res = await auth.handler(new Request(cfg.origin + req.url, { method: req.method, headers: headers(req.headers), ...(req.method === 'POST' ? { body: JSON.stringify(req.body ?? {}) } : {}) }));
            if(!res.ok){
                const retryAfter=res.headers.get('retry-after')??res.headers.get('x-retry-after');
                if(res.status===429 && retryAfter && /^\d{1,8}$/.test(retryAfter))reply.header('Retry-After',retryAfter);
                return reply.code(res.status).type('application/json').send(authErrorBody(res.status,await res.text()));
            }
            for (const [k, v] of res.headers)
                if (k !== 'set-cookie')
                    reply.header(k, v);
            const cookies = res.headers.getSetCookie();
            if (cookies.length)
                reply.header('set-cookie', cookies);
            const raw=await res.text();
            if(res.ok&&action==='get-session'){
                const data=JSON.parse(raw);
                return reply.code(res.status).send(data?{user:{id:data.user.id,name:data.user.name,email:data.user.email},session:{expiresAt:data.session.expiresAt}}:null);
            }
            if(res.ok&&action==='sign-out'&&current)await pool.query("INSERT INTO authn.audit_events(actor,action) VALUES($1,'LOGOUT_SUCCEEDED')",[current.user.id]);
            return reply.code(res.status).send(raw);
        } });
    app.post('/api/auth/sign-in/email', async (req, reply) => {
        const capture=signInCaptures.get(req);
        capture?.mark('route_enter');
        const result=await admittedSignIn(pool,auth,cfg.origin,req,withPgAdmission,capture);
        capture?.mark('reply_build');
        reply.header('Content-Type','application/json');
        if(result.status>=400)return reply.code(result.status).send(authErrorBody(result.status,result.body));
        if(result.cookies.length)reply.header('set-cookie',result.cookies);
        return reply.code(result.status).send(result.body);
    });
    app.post('/api/auth/sign-up/email', async () => { await pool.query("INSERT INTO authn.audit_events(action) VALUES('PUBLIC_SIGNUP_REJECTED')"); throw new AppError(403, 'PUBLIC_SIGNUP_DISABLED'); });
    app.get('/api/v1/bootstrap', async () => { const b = await pool.query('SELECT completed_at FROM authn.bootstrap WHERE singleton=true'); return { available: !b.rows[0]?.completed_at, method: 'LOCAL_CLI_ONLY' }; });
    app.post('/api/v1/bootstrap', async () => { throw new AppError(403, 'LOCAL_CLI_ONLY'); });
    app.get('/api/v1/me', async (req) => {
        const id=await actor(req);
        const s=await sessionForRequest(req);
        if(!s||s.user.id!==id)throw new AppError(401,'UNAUTHENTICATED');
        const mode=process.env.AI_PROVIDER==='qwen'?'qwen':'local';
        if(includeSpaces(dailyCoreWrites,req.headers))
            return pgReadOnly(()=>transaction(pool,id,c=>getDeskAccess(c,s.user,mode)));
        const p=await pgReadOnly(()=>transaction(pool,id,c=>c.query('SELECT timezone,timezone_confirmed,row_version FROM authn.preferences WHERE user_id=app.actor()')));
        return {id,name:s.user.name,email:s.user.email,...p.rows[0],ai_draft_mode:mode};
    });
    const operation = (req: any) => { const v = req.headers['idempotency-key']; if (typeof v !== 'string' || v.length < 16 || v.length > 100)
        throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED'); return v; };
    registerPermissionLifecycle(app,pool,actor,operation,sessionBinding);
    registerActionRoutes(app,pool,actor,operation,pgReadOnly,dailyCoreWrites,documentsEnabled);
    if(documentsEnabled)
        registerDocumentRoutes(app,pool,actor,operation,{root:process.env.MWB_P05_LOCAL_ROOT,secret:cfg.secret,daily:dailyMode});
    registerP03Routes(app,pool,actor,operation,dailyCoreWrites);
    registerTestApprovalRoutes(app,pool,actor,cfg,fixtureProbes);
    const purgeIdentity=async(req:any)=>{const id=await actor(req),s=await sessionForRequest(req);if(!s)throw new AppError(401,'UNAUTHENTICATED');return {actor:id,session:s.session.id};};
    const purgeScope={type:'object',additionalProperties:false,required:['mode'],properties:{mode:{type:'string',enum:['single','selected','scope']},space:uuid,q:{type:'string',maxLength:100},ids:{type:'array',minItems:1,maxItems:50,uniqueItems:true,items:uuid}}};
    app.post('/api/v1/trash/purge/preview',{schema:{body:purgeScope}},async req=>purge.preview(await purgeIdentity(req),req.body as PurgeScope));
    app.post('/api/v1/trash/purge/execute',{schema:{body:{type:'object',additionalProperties:false,required:['preview_id','scope','confirmation'],properties:{preview_id:uuid,scope:purgeScope,confirmation:{type:'string',maxLength:10},risk_confirmation:{type:'string',enum:['高风险删除']}}}}},async req=>{const b=req.body as any,who=await purgeIdentity(req);return withRecoverySession(pool,session=>new PermanentDelete(session,journal,undefined,dailyCoreWrites,purgeDocuments).execute(who,b.preview_id,b.scope,operation(req),b.confirmation,b.risk_confirmation));});
    app.get('/api/v1/trash/purge/operations/:id',{schema:{params:{type:'object',required:['id'],properties:{id:uuid}}}},async req=>purge.result(await purgeIdentity(req),(req.params as any).id));
    app.post('/api/v1/trash/purge/preview/:id/cancel',{schema:{params:{type:'object',required:['id'],properties:{id:uuid}}}},async req=>purge.cancel(await purgeIdentity(req),(req.params as any).id));
    app.patch('/api/v1/me', { schema: { body: { type: 'object', additionalProperties: false, required: ['name', 'timezone', 'base_version'], properties: { name: { type: 'string', minLength: 1, maxLength: 80 }, timezone: { type: 'string', enum: ['Asia/Shanghai', 'UTC', 'America/New_York', 'Europe/London'] }, base_version: { type: 'integer', minimum: 1 } } } } }, async (req) => {
        const id = await actor(req), key = operation(req), input = req.body as any, hash = payloadHash(input);
        return transaction(pool, id, async (c) => {
            await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [id + key]);
            const cached = await c.query('SELECT * FROM authn.receipts WHERE actor=$1 AND key=$2', [id, key]);
            if (cached.rowCount) {
                if (cached.rows[0].payload_hash !== hash)
                    throw new AppError(409, 'IDEMPOTENCY_CONFLICT');
                return cached.rows[0].response;
            }
            const p = await c.query('UPDATE authn.preferences SET timezone=$2,timezone_confirmed=true,row_version=row_version+1 WHERE user_id=$1 AND row_version=$3 RETURNING timezone,timezone_confirmed,row_version', [id, input.timezone, input.base_version]);
            if (!p.rowCount)
                throw new AppError(409, 'VERSION_CONFLICT');
            await c.query('UPDATE authn."user" SET name=$2,"updatedAt"=now() WHERE id=$1', [id, input.name]);
            await c.query('INSERT INTO authn.audit_events(actor,action) VALUES($1,\'PROFILE_UPDATED\')', [id]);
            const response = { name: input.name, ...p.rows[0] };
            await c.query('INSERT INTO authn.receipts(actor,key,payload_hash,response) VALUES($1,$2,$3,$4)', [id, key, hash, JSON.stringify(response)]);
            return response;
        });
    });
    app.post('/api/v1/recovery', { schema: { body: { type: 'object', additionalProperties: false, required: ['code', 'password'], properties: { code: { type: 'string', minLength: 20, maxLength: 100 }, password: { type: 'string', minLength: 14, maxLength: 128 } } } } }, async (req, reply) => {
        const input = req.body as any;
        const recovered = await transaction(pool, '', async (c) => { const r = await c.query('UPDATE authn.recovery_codes SET used_at=now() WHERE code_hash=$1 AND used_at IS NULL RETURNING user_id', [hashToken(input.code, cfg.secret)]); if (!r.rowCount) {
            await c.query("INSERT INTO authn.audit_events(action) VALUES('RECOVERY_REJECTED')");
            return false;
        } const id = r.rows[0].user_id; await c.query('UPDATE authn.account SET password=$2,"updatedAt"=now() WHERE "userId"=$1 AND "providerId"=\'credential\'', [id, await hashPassword(input.password)]); await c.query('DELETE FROM authn."session" WHERE "userId"=$1', [id]); await c.query('INSERT INTO authn.audit_events(actor,action) VALUES($1,\'RECOVERY_USED\')', [id]); return true; });
        return reply.code(recovered ? 200 : 400).send({ status: recovered ? 'RECOVERED' : 'RECOVERY_INVALID' });
    });
    app.get('/api/v1/workspaces', async (req) => tx(req, (c: Parameters<typeof readSpaces>[0])=>readSpaces(c,dailyCoreWrites)));
    async function todayContext(req:FastifyRequest,scope?:string){
        return pgReadOnly(async()=>{
            const id=await actor(req);
            return transaction(pool,id,async c=>{
                if(scope)await requireSpace(c,scope);
                const zone=await businessZone(c);
                const local=(await c.query(`SELECT local_day::text AS date,extract(isodow FROM local_day)::int AS weekday
                    FROM (SELECT (transaction_timestamp() AT TIME ZONE $1)::date AS local_day) d`,[zone])).rows[0];
                const spaces=(await c.query<{id:string;type:string}>(`SELECT w.id,w.type FROM app.workspaces w
                    JOIN app.memberships m ON m.workspace_id=w.id WHERE m.user_id=app.actor() AND m.status='ACTIVE' ORDER BY w.type`)).rows;
                if(!spaces.length || scope && !spaces.some(s=>s.id===scope))throw new AppError(403,'FORBIDDEN');
                return {id,context:{date:String(local.date),weekday:Number(local.weekday),spaces,...(scope?{scope}:{})}};
            });
        });
    }
    if(dailyCoreWrites){
        const textOnce=triageOnce('TRIAGE'),voiceOnce=triageOnce('VOICE');
        app.post(triagePath,async req=>{
            const {text,scope,consent}=req.body as {text:string;scope?:string;consent:boolean};
            noteAiRequest(req,{entry:'TODAY_AI_TRIAGE',characters:Array.from(text).length});
            const {id,context}=await todayContext(req,scope);
            const preview=req.headers['x-mwb-draft-preview'];
            if(!validLocalPreview(preview))throw new AppError(422,'TRIAGE_PREVIEW_REQUIRED');
            return textOnce(id,req.headers['idempotency-key'],reserved=>
                triageTodayInput(process.env,aiRequestRuntime,text,context,consent,preview,reserved));
        });
        app.post(voicePath,{bodyLimit:2_050_000},async req=>{
            const {audio,scope,consent}=req.body as {audio:string;scope?:string;consent:boolean};
            const {id,context}=await todayContext(req,scope);
            return voiceOnce(id,req.headers['idempotency-key'],async reserved=>{
                const input=validateTodayWav(audio);
                noteAiRequest(req,{entry:'TODAY_VOICE_ASR',characters:Math.round(input.seconds)});
                if(input.silent)throw new AppError(422,'VOICE_TRANSCRIPT_EMPTY');
                const result=await triageTodayVoice(process.env,aiRequestRuntime,input,context,consent,reserved);
                noteAiRequest(req,{entry:'TODAY_VOICE_TRIAGE',characters:Array.from(result.transcript).length});
                return result;
            });
        });
    }
    app.get('/api/v1/overview', async (req) => tx(req, async (c: any) => (await c.query(`SELECT ${fields} FROM app.records WHERE record_kind='DEMO_HARD_COMMITMENT' ORDER BY (SELECT CASE w.type WHEN 'WORK' THEN 1 WHEN 'STUDY' THEN 2 ELSE 3 END FROM app.workspaces w WHERE w.id=app.records.workspace_id)`)).rows));
    const params = { type: 'object', required: ['space'], properties: { space: uuid, id: uuid } };
    app.get('/api/v1/workspaces/:space/records', { schema: { params, querystring: { type: 'object', additionalProperties: false, properties: { q: { type: 'string', maxLength: 100 } } } } }, async (req) => tx(req, async (c: any) => { const { space } = req.params as any; await requireSpace(c, space); return (await c.query(`SELECT ${fields} FROM app.records WHERE workspace_id=$1 AND record_kind='NOTE' AND trashed_at IS NULL AND (title ILIKE $2 OR content ILIKE $2) ORDER BY updated_at DESC LIMIT 100`, [space, '%' + ((req.query as any).q ?? '') + '%'])).rows; }));
    app.get('/api/v1/workspaces/:space/records/:id', { schema: { params,querystring:{type:'object',additionalProperties:false,properties:{state:{type:'string',enum:['active','trash']}}} } }, async (req) => tx(req, (c: any) => record(c, (req.params as any).space, (req.params as any).id,(req.query as any).state)));
    const body = { type: 'object', additionalProperties: false, required: ['title', 'content', 'visibility'], properties: { title: { type: 'string', minLength: 1, maxLength: 240 }, content: { type: 'string', maxLength: 10000 }, visibility: { type: 'string', enum: ['OWNER_ONLY', 'WORKSPACE_MEMBERS'] }, base_version: { type: 'integer', minimum: 1 } } };
    for (const method of ['POST', 'PATCH'] as const)
        app.route({ method, url: '/api/v1/workspaces/:space/records' + (method === 'PATCH' ? '/:id' : ''), schema: { params, body: method === 'PATCH' ? { ...body, required: [...body.required, 'base_version'] } : body }, handler: async (req) => { const id = await actor(req); const params=req.params as {space:string;id?:string};
        return transaction(pool,id,c=>onlineOperation(c,id,req,async()=>{
            if(dailyCoreWrites&&params.id)await requireDailyNoteTarget(c,params.space,params.id);
            return writeRecord(c,id,params.space,operation(req),req.body as any,params.id);
        })); } });
    app.get('/api/v1/notes',{schema:{querystring:{type:'object',additionalProperties:false,properties:{space:uuid,q:{type:'string',maxLength:100},state:{type:'string',enum:['active','trash']},sort:{type:'string',enum:['updated','created','title','newest','oldest']},filter:{type:'string',enum:['all','mine','shared','private']},limit:{type:'string',pattern:'^(?:[1-9]|[1-4][0-9]|50)$'},cursor:{type:'string',maxLength:1600,minLength:1}}}}},async req=>tx(req,(c:any)=>listNotes(c,req.query as any)));
    app.get('/api/v1/notes/recent',{schema:{querystring:{type:'object',additionalProperties:false,properties:{space:uuid,limit:{type:'string',pattern:'^[1-5]$'}}}}},async req=>tx(req,(c:any)=>recentNotes(c,req.query as any)));
    app.post('/api/v1/workspaces/:space/records/:id/open',{schema:{params}},async req=>{const id=await actor(req);if(req.body!==undefined&&(req.body===null||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).length))throw new AppError(400,'INVALID_REQUEST');return transaction(pool,id,c=>openNote(c,id,(req.params as any).space,(req.params as any).id,operation(req)));});
    app.get('/api/v1/workspaces/:space/records/:id/sharing',{schema:{params}},async req=>tx(req,(c:any)=>noteSharing(c,(req.params as any).space,(req.params as any).id)));
    for(const action of ['trash','restore'] as const)app.post('/api/v1/workspaces/:space/records/:id/'+action,{schema:{params,body:{type:'object',additionalProperties:false,required:['base_version'],properties:{base_version:{type:'integer',minimum:1}}}}},async req=>{const id=await actor(req);return transaction(pool,id,c=>onlineOperation(c,id,req,async()=>{
        const params=req.params as {space:string;id:string};
        if(action==='restore'&&documentsEnabled){
            const record=await c.query('SELECT 1 FROM app.records WHERE workspace_id=$1 AND id=$2',[params.space,params.id]);
            if(!record.rowCount){
                const restored=await changeDocumentLifecycle(c,id,params.space,params.id,
                    {action:'restore',baseVersion:(req.body as {base_version:number}).base_version},operation(req));
                if(restored)return restored;
            }
        }
        if(dailyCoreWrites)await requireDailyNoteTarget(c,params.space,params.id);
        return changeLifecycle(c,id,params.space,params.id,action,(req.body as any).base_version,operation(req));
    }));});
    app.post('/api/v1/notes/batch',{schema:{body:{type:'object',additionalProperties:false,required:['action','items'],properties:{sync_operations:{type:'array',minItems:1,maxItems:50,items:{type:'object'}},action:{type:'string',enum:['trash','restore']},items:{type:'array',minItems:1,maxItems:50,items:{type:'object',additionalProperties:false,required:['id','workspace_id','base_version'],properties:{id:uuid,workspace_id:uuid,base_version:{type:'integer',minimum:1}}}}}}}},async req=>{const actorId=await actor(req),input=req.body as any,key=operation(req);if(input.sync_operations&&input.sync_operations.length!==input.items.length)throw new AppError(400,'INVALID_BATCH');if(new Set(input.items.map((x:any)=>x.id)).size!==input.items.length)throw new AppError(400,'DUPLICATE_SELECTION');await transaction(pool,actorId,async c=>{const receipt='batch:'+key,hash=payloadHash(input);await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actorId+receipt]);const old=(await c.query('SELECT payload_hash FROM authn.receipts WHERE actor=$1 AND key=$2',[actorId,receipt])).rows[0];if(old&&old.payload_hash!==hash)throw new AppError(409,'IDEMPOTENCY_CONFLICT');if(!old)await c.query('INSERT INTO authn.receipts(actor,key,payload_hash,response) VALUES($1,$2,$3,$4)',[actorId,receipt,hash,JSON.stringify({status:'BATCH_MANIFEST'})]);});const results=[];for(const item of input.items){try{const record=await transaction(pool,actorId,c=>onlineBatchItem(c,actorId,req,item,input.sync_operations?.[input.items.indexOf(item)],()=>changeLifecycle(c,actorId,item.workspace_id,item.id,input.action,item.base_version,key+':'+item.id)));results.push({id:item.id,status:'SUCCESS',record});}catch(e){if(!(e instanceof AppError))throw e;results.push({id:item.id,status:'FAILED',error:e.code});}}return {results};});
    registerPermissionProbes(app, fixtureProbes, params, tx, counters, () => recovery.active());
    app.post('/api/v1/workspaces/:space/invites', { schema: { params } }, async (req) => { await actor(req); throw new AppError(404, 'NOT_FOUND'); });
    app.post('/api/v1/invites/accept', { schema: { body: { type: 'object', additionalProperties: false, required: ['token', 'workspace_id'], properties: { token: { type: 'string', minLength: 20, maxLength: 100 }, workspace_id: uuid } } } }, async (req) => tx(req, async (c: any) => { try {
        const input = req.body as any;
        const r = await c.query('SELECT app.accept_invite($1,$2) workspace_id', [hashToken(input.token, cfg.secret), input.workspace_id]);
        return r.rows[0];
    }
    catch {
        throw new AppError(400, 'INVITE_INVALID');
    } }));
    app.get('/api/v1/workspaces/:space/members', { schema: { params } }, async (req) => tx(req, async (c: any) => { const { space } = req.params as any; const owner = await c.query('SELECT app.space_owner($1) ok', [space]); if (!owner.rows[0].ok)
        throw new AppError(404, 'NOT_FOUND'); return (await c.query(`SELECT m.user_id,m.role,m.status,m.auth_epoch,COALESCE(NULLIF(u.name,''),'未命名成员') AS display_name,
          left(u.email,1)||'***@'||split_part(u.email,'@',2) AS email_hint,
          app.permission_responsibility_reviews(m.workspace_id,m.user_id) AS responsibility_reviews
          FROM app.memberships m JOIN authn."user" u ON u.id=m.user_id
          WHERE m.workspace_id=$1 ORDER BY m.user_id`, [space])).rows; }));
    app.post('/api/v1/workspaces/:space/members/:id/revoke', { schema: { params: { type: 'object', properties: { space: uuid, id: { type: 'string', maxLength: 100 } }, required: ['space', 'id'] } } }, async (req) => { const actorId = await actor(req), key = operation(req); return transaction(pool, actorId, async (c) => { const { space, id } = req.params as any; const owner = await c.query('SELECT app.space_owner($1) ok', [space]); if (!owner.rows[0].ok)
        throw new AppError(404, 'NOT_FOUND'); const version = (req.body as {base_version?:number}|undefined)?.base_version;
        if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) throw new AppError(400,'INVALID_REQUEST');
        const hash = payloadHash({ action: 'REVOKE', space, id, ...(version === undefined ? {} : {base_version:version}) }); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [actorId + key]); const cached = await c.query('SELECT payload_hash,response FROM authn.receipts WHERE actor=$1 AND key=$2', [actorId, key]); if (cached.rowCount) {
        if (cached.rows[0].payload_hash !== hash)
            throw new AppError(409, 'IDEMPOTENCY_CONFLICT');
        return cached.rows[0].response;
    } const response = await revokeWorkspaceMember(c,space,id,version);
    await c.query('INSERT INTO authn.receipts(actor,key,payload_hash,response) VALUES($1,$2,$3,$4)', [actorId, key, hash, JSON.stringify(response)]); return response; }); });
    app.addHook('onClose', async () => pool.end());
    return { app, pool, auth, counters };
}
