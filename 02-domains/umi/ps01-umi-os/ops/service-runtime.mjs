import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {storageSettings} from '../packages/domain/storage-backend.ts';
import {permissionDiagnostic} from '../apps/api/src/permission-error-format.ts';
export const runtimeRoot=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
export function runtimeBuild(){
 const hash=createHash('sha256');
 for(const file of ['package.json','apps/api/src/main.ts','apps/api/src/app.ts','apps/worker/src/main.ts','ops/service-runtime.mjs'])hash.update(file).update(fs.readFileSync(path.join(runtimeRoot,file)));
 return hash.digest('hex');
}
export function safeFailure(error){
 const failure=permissionDiagnostic(error),code=failure.code??'UNCLASSIFIED_RUNTIME_ERROR';
 const known={42883:'Required database function is missing', '42P01':'Required database table is missing', '42501':'Database role permission denied', '28P01':'Database authentication refused',ECONNREFUSED:'Local database connection refused'};
 return {code,summary:known[code]||code,frames:[],cause_code:failure.cause_code};
}
export async function schemaReadiness(client,role){
 const tables=role==='worker'?['app.worker_health','app.local_outbox_jobs','app.reminder_occurrences']:['authn.user','authn.session','app.devices','app.sync_receipts','app.reminder_rules'];
 const missing=[];
 for(const name of tables){const r=await client.query('SELECT to_regclass($1)::text name',[name]);if(!r.rows[0]?.name)missing.push(name);
  else if(role==='api'&&!(await client.query("SELECT has_table_privilege(current_user,$1,'SELECT') allowed",[name])).rows[0]?.allowed)throw new Error('API_DATABASE_PERMISSION_REFUSED');}
 if(role==='worker')for(const name of ['app.consume_local_outbox()','app.sync_prune_expired()']){
  const r=await client.query('SELECT to_regprocedure($1)::text name',[name]);
  if(!r.rows[0]?.name)missing.push(name);
  else if(!(await client.query("SELECT has_function_privilege(current_user,$1,'EXECUTE') allowed",[name])).rows[0]?.allowed)throw new Error('WORKER_DATABASE_PERMISSION_REFUSED');
 }
 if(missing.length)throw Object.assign(new Error('RUNTIME_SCHEMA_MISMATCH'),{missing});
}
export function validReceipt(receipt,item,instanceId,now=Date.now()){
 return Boolean(item?.service_id&&item.created&&receipt?.status==='RUNNING'&&receipt.pid===item.pid&&receipt.service_id===item.service_id&&receipt.instance_id===instanceId&&receipt.build===runtimeBuild()&&receipt.beats>=2&&Date.parse(receipt.started_at)>=Date.parse(item.created)-2000&&Date.parse(receipt.heartbeat_at)>now-30000&&Date.parse(receipt.heartbeat_at)<=now+2000);
}
export function receiptPath(profile,serviceId){
 if(!['manual','integration','e2e','closure'].includes(profile)||!/^[a-f0-9-]{36}$/.test(serviceId))throw new Error('SERVICE_IDENTITY_REFUSED');
 return path.join(storageSettings().root,'logs',`worker-${profile}-${serviceId}-health.json`);
}
export function installShutdown(serviceId,close){
 if(!serviceId)return ()=>{};
 if(!/^[a-f0-9-]{36}$/.test(serviceId))throw new Error('SERVICE_IDENTITY_REFUSED');
 const file=path.join(storageSettings().root,'logs',`stop-${serviceId}.json`);let closing=false;
 const stop=()=>{if(closing)return;closing=true;clearInterval(timer);void close().then(()=>process.exit(0)).catch(error=>{console.error(JSON.stringify({event:'shutdown_failed',...safeFailure(error)}));process.exitCode=1;});};
 const timer=setInterval(()=>{if(!fs.existsSync(file))return;try{const request=JSON.parse(fs.readFileSync(file,'utf8'));if(request.pid===process.pid&&request.service_id===serviceId)stop();}catch{/* Incomplete request is never an instruction. */}},250);timer.unref();
 process.on('SIGINT',stop);process.on('SIGTERM',stop);
 return ()=>{clearInterval(timer);process.off('SIGINT',stop);process.off('SIGTERM',stop);};
}
