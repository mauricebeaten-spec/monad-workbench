import {evidencePath} from '../../../ops/evidence-context.mjs';
import {verifyInstance} from '../../../ops/test-target';
import { loadConfig, runtimeProfile } from '../../../packages/domain/config';
import { poolFor, verifyRuntimeRole } from '../../../packages/domain/database';
import {pgReadOnly,withPgAdmission} from '../../../packages/domain/pg-admission';
import {assertWorkerMayConsume} from '../../../packages/domain/recovery-target';
import {installLocalNetworkBoundary,networkStats} from '../../../packages/domain/local-network';
import {mkdir,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {safeFailure,schemaReadiness,runtimeBuild,runtimeRoot,receiptPath,installShutdown} from '../../../ops/service-runtime.mjs';
installLocalNetworkBoundary();
export async function runWorker(cfg = loadConfig(runtimeProfile())){
const pool = poolFor(cfg.workerUrl);
try { await assertWorkerMayConsume(pool); } catch (error) { await pool.end(); throw error; }
let observations=0,retentionTicks=0;
const startedAt=new Date().toISOString();
const serviceId=process.env.MWB_SERVICE_ID||randomUUID(),healthFile=receiptPath(cfg.profile,serviceId),build=runtimeBuild();
let beats=0,stopping=false,timer:ReturnType<typeof setTimeout>|undefined,inFlight:Promise<void>=Promise.resolve();
const publish=async(status:string)=>writeFile(healthFile,JSON.stringify({status,pid:process.pid,parent_pid:process.ppid,service_id:serviceId,instance_id:cfg.instanceId,build,started_at:startedAt,heartbeat_at:new Date().toISOString(),beats}));
const beat = async () => {
    await assertWorkerMayConsume(pool);
    await withPgAdmission(async () => {
        await pool.query("SELECT app.consume_local_outbox()");
        if(retentionTicks++%6===0)await pool.query("SELECT app.sync_prune_expired()");
        // External dispatch remains disabled; P04 only queues local reminders.
        await pool.query("INSERT INTO app.worker_health(id,heartbeat_at,mode) VALUES('p01',now(),'LOCAL_REMINDER_QUEUE_ONLY') ON CONFLICT(id) DO UPDATE SET heartbeat_at=now(),mode=EXCLUDED.mode");
    });
    // Only isolated automation workers publish non-secret measurement evidence.
    // This observes the real worker lifetime; it is not a notification adapter.
    if(cfg.purpose==='automation'){
        const measurement=process.env.MWB_SERVICE_ID&&!process.env.EVIDENCE_OUTPUT_ROOT?path.join(runtimeRoot,'.local/logs',`worker-network-${serviceId}.json`):evidencePath(`evidence/worker-network-${cfg.profile}.json`);
        await mkdir(path.dirname(measurement),{recursive:true});
        await writeFile(measurement,JSON.stringify({profile:cfg.profile,purpose:cfg.purpose,pid:process.pid,started_at:startedAt,measured_at:new Date().toISOString(),observations:++observations,mode:'LOCAL_REMINDER_QUEUE_ONLY',network:{...networkStats},notification_dispatches:0},null,2));
    }
    if(!stopping){beats++;await publish('RUNNING');}
};
const close=async()=>{stopping=true;clearTimeout(timer);await inFlight.catch(()=>{});await pool.end();await publish('STOPPED');};
const uninstall=installShutdown(serviceId,close);
const fail=async(error:unknown)=>{if(stopping)return;stopping=true;clearTimeout(timer);uninstall();console.error(JSON.stringify({event:'worker_failed',pid:process.pid,service_id:serviceId,elapsed_ms:Date.now()-Date.parse(startedAt),...safeFailure(error)}));await publish('FAILED').catch(()=>{});await pool.end().catch(()=>{});process.exitCode=1;};
pool.on('error',error=>{void fail(error);});
try{
await pgReadOnly(async()=>{
await verifyRuntimeRole(pool);
await verifyInstance(pool,cfg,true);
await schemaReadiness(pool,'worker');
});
// Limit ordinary beat starts to one every 14 seconds, retaining the post-beat pause.
const nextBeatDelay = (beganAt: number) =>
    Math.max(10_000, Math.ceil(14_000 - (performance.now() - beganAt)));
const firstBeatStartedAt = performance.now();
await beat();
if (stopping) return;
console.log('WORKER_READY LOCAL_REMINDER_QUEUE_ONLY');
const tick = () => {
    if (stopping) return;
    const beatStartedAt = performance.now();
    inFlight = beat();
    void inFlight.then(() => {
        if (!stopping) timer = setTimeout(tick, nextBeatDelay(beatStartedAt));
    }).catch(fail);
};
timer = setTimeout(tick, nextBeatDelay(firstBeatStartedAt));
}catch(error){await fail(error);}
}
if(import.meta.main)try{await runWorker();}catch(error){console.error(JSON.stringify({event:'worker_boot_failed',pid:process.pid,...safeFailure(error)}));process.exitCode=1;}
