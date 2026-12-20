import {checkAttempt,attemptEffect} from './attempt-admission56';
import {beginAdmissionTrace,admissionTraceEvent,runAdmissionTrace,currentAdmissionTrace,traceHelperSpawn,traceErrorFields} from './admission-trace';
import {AsyncLocalStorage} from 'node:async_hooks';
import {spawn,spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
import pg from 'pg';
import {storageSettings,verifiedStorageCommand} from './storage-backend.ts';

// Only the task48 work copy imports this module. No production trust or SQL ledger.
const core=storageSettings().core;
export const store=storageSettings().root;
const contexts=new AsyncLocalStorage<{lease?:Lease;readOnly?:true}>();
// Same-process callers wait before attempting the existing exclusive native lease.
// This queue grants no storage authority; the cross-process lock remains decisive.
let admissionTail:Promise<void>=Promise.resolve(),admissionWaiters=0;
// Observe the entire existing admission lifetime, including queued entry,
// native ACK, original-session close and exit verification. No new authority.
const admissionRuns=new Set<Promise<unknown>>();
let admissionClosing=false,admissionDrain:Promise<void>|undefined;
function checkAdmissionOpen(){checkAttempt();if(admissionClosing)throw Error('PG_ADMISSION_STOPPING');}
export function drainPgAdmissions(timeoutMs=15000):Promise<void>{
 if(admissionDrain)return admissionDrain;
 if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000)return Promise.reject(Error('PG_ADMISSION_DRAIN_BOUND'));
 // Synchronous and irreversible before taking the set of existing lifetimes.
 admissionClosing=true;
 admissionDrain=(async()=>{let timer:ReturnType<typeof setTimeout>|undefined;
  try{await Promise.race([Promise.allSettled([...admissionRuns]),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('PG_ADMISSION_DRAIN_TIMEOUT')),timeoutMs)})]);}
  finally{clearTimeout(timer);}
 })();return admissionDrain;
}
export async function orderedAdmission<T>(fn:()=>Promise<T>):Promise<T>{
 checkAdmissionOpen();if(admissionWaiters>=32)throw Error('PG_ADMISSION_QUEUE_FULL');admissionWaiters++;
 const previous=admissionTail;let release!:()=>void,timer:ReturnType<typeof setTimeout>|undefined;
 const trace=beginAdmissionTrace();
 admissionTail=new Promise<void>(resolve=>{release=resolve});
 try{
  await Promise.race([previous,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('PG_ADMISSION_QUEUE_TIMEOUT')),5000)})]);
  clearTimeout(timer);checkAdmissionOpen();admissionTraceEvent(trace,'QUEUE_GRANTED');return await runAdmissionTrace(trace,fn);
 }catch(e){admissionTraceEvent(trace,'ADMISSION_FAILED',traceErrorFields(e));throw e;
 }finally{
  clearTimeout(timer);
  // A timed-out waiter never executes later and cannot release its predecessor.
  const done=()=>{admissionWaiters--;release();admissionTraceEvent(trace,'QUEUE_RELEASED')};void previous.then(done,done);
 }
}
// Work-copy restriction cannot be disabled by omitting a runtime flag.
export const task48Enabled=()=>true;
export const admissionCurrent=()=>contexts.getStore()?.lease;
export function requirePgAdmission(){const lease=admissionCurrent();if(!lease)throw Error('PG_WRITE_ADMISSION_REQUIRED');lease.assertWritable();return lease;}
export type TransactionOutcome='COMMIT_ACKNOWLEDGED'|'ROLLBACK_CONFIRMED'|'COMMIT_OUTCOME_UNKNOWN';
const transactionOutcomes=new WeakMap<pg.PoolClient,()=>TransactionOutcome|undefined>();
// Only the owning wrapper can prove BEGIN was never issued. This is not a
// transaction outcome and cannot resolve an existing UNKNOWN or durable fence.
const transactionNotStarted=new WeakMap<pg.PoolClient,()=>boolean>();
const idleJournalClients=new WeakMap<pg.PoolClient,()=>boolean>();
export async function admittedJournalCall(client:pg.PoolClient,input:Record<string,string>){
 const lease=requirePgAdmission();
 if(!['journal-load','journal-init','journal-append','journal-compact-append'].includes(input.mode)||lease.clients!==1||lease.fileBusy||idleJournalClients.get(client)?.()!==true)throw Error('JOURNAL_CLIENT_NOT_QUIESCENT');
 lease.fileBusy=true;
 try{const r=await lease.command(input);if(r.status!=='PG_STEP')throw Error('JOURNAL_STEP_FAILED');return r.result;}
 finally{lease.fileBusy=false;}
}
export class CommitOutcomeUnknown extends Error {
 readonly outcome:TransactionOutcome='COMMIT_OUTCOME_UNKNOWN';
 constructor(){super('COMMIT_OUTCOME_UNKNOWN');}
}
// Error cleanup must not send even ROLLBACK on a possibly committed session.
export async function rollbackIfCertain(c:pg.PoolClient){
 if(admissionCurrent()?.uncertain)return;
 // A reliable server ROLLBACK command tag already proves non-commit. Do not
 // turn that evidence into UNKNOWN by attempting a second rollback.
 const trackedOutcome=transactionOutcomes.get(c);
 if(trackedOutcome?.()!==undefined)return;
 if(transactionNotStarted.get(c)?.())return;
 // The wrapped client authorizes only its existing, pre-COMMIT rollback. A
 // fresh business ADMIT would be refused by STOP and strand that transaction.
 try{if(trackedOutcome)await c.query('ROLLBACK');else await attemptEffect('pg-rollback',()=>c.query('ROLLBACK'));}catch(error){admissionCurrent()?.recordRollbackFailure(error,'CLEANUP');}
}
export const pgReadOnly=<T>(fn:()=>Promise<T>)=>contexts.run({readOnly:true},fn);

export async function readOnlyJournalSnapshot(instance:string):Promise<Record<string,string>>{
 checkAdmissionOpen();
 if(!contexts.getStore()?.readOnly||admissionCurrent())throw Error('JOURNAL_READ_ONLY_CONTEXT_REQUIRED');
 if(instance!=='f7fa9e7e-2b73-464a-981e-985c6aa4c3ed')throw Error('JOURNAL_INSTANCE_REFUSED');
 const backend=verifiedStorageCommand();
 if(backend.backend!=='local')throw Error('JOURNAL_READ_ONLY_BACKEND_UNAVAILABLE');
 const result=await attemptEffect('journal-readonly',()=>new Promise<Record<string,string>>((resolve,reject)=>{
  const child=spawn(backend.command,backend.args,{windowsHide:true,stdio:['pipe','pipe','pipe']});
  const chunks:Buffer[]=[];let bytes=0,failure:Error|undefined;
  const stop=(error:Error)=>{if(failure)return;failure=error;child.kill('SIGTERM');};
  const timer=setTimeout(()=>stop(Error('JOURNAL_READ_ONLY_TIMEOUT')),15000);
  child.stderr!.resume();child.stdin!.on('error',()=>{});
  child.stdout!.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>32768)stop(Error('JOURNAL_READ_ONLY_RESPONSE_LIMIT'));else chunks.push(chunk);});
  child.once('error',error=>{clearTimeout(timer);reject(error);});
  child.once('close',code=>{
   clearTimeout(timer);
   if(failure){reject(failure);return;}
   try{
    checkAdmissionOpen();
    const reply=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(reply.error){if(typeof reply.error!=='string'||!/^[A-Z][A-Z0-9_]{1,90}$/.test(reply.error))throw Error('JOURNAL_READ_ONLY_PROTOCOL');const refused=Error(reply.error);attachTimeoutHolderEvidence(refused,reply);throw refused;}
    if(code!==0||Object.keys(reply).length!==2||reply.status!=='JOURNAL_READ_ONLY'||!reply.result||typeof reply.result!=='object'||Array.isArray(reply.result))throw Error('JOURNAL_READ_ONLY_PROTOCOL');
    resolve(reply.result);
   }catch(error){reject(error);}
  });
  child.stdin!.end(JSON.stringify({mode:'journal-readonly',instance})+'\n');
 }));
 checkAdmissionOpen();return result;
}

export const inPgContext=<T>(fn:()=>Promise<T>)=>contexts.getStore()?fn():withPgAdmission(fn);
export function requirePhysicalPgBoundary():void{
 checkAdmissionOpen();
 const backend=verifiedStorageCommand();
 const r=spawnSync(backend.command,backend.args,{windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:32768,input:JSON.stringify({mode:'physical-check',owner:'0'.repeat(64),seal_key:'1'.repeat(64)})+'\n'});
 if(r.status!==0||r.error||JSON.parse(r.stdout.trim()).physical!=='PASS'){
  let cause='PG_PHYSICAL_CAPACITY_BOUNDARY_NOT_ESTABLISHED';
  try{const code=JSON.parse(r.stdout.trim()).error;if(typeof code==='string'&&/^[A-Z][A-Z0-9_]{2,100}$/.test(code))cause=code;}catch{/* Preserve refusal, never infer PASS. */}
  throw Object.assign(Error('PG_PHYSICAL_CAPACITY_BOUNDARY_NOT_ESTABLISHED'),{cause:Object.assign(Error(cause),{code:cause})});
 }
}

// Observations only: no capacity authority, persistence, release or recovery.
// Track before sending the native request: missing admission ACK is UNKNOWN too.
// Only verified pre-admission refusal, or PG_CLOSED AND native exit 0, resolves it.
const outstandingLeases=new Set<Lease>();let startedLeases=0,admittedLeases=0,closedLeases=0,refusedLeases=0;
type NativeIoEvidence={schema:'p04-pg-native-io/v1';operation:string;stage:string;hresult_hex:string;win32_error:number|null};
type RollbackErrorEvidence=Readonly<{stage:'QUERY'|'CLEANUP';name:string;code:string;message_sha256:string;sqlstate?:string}>;
function rollbackErrorEvidence(error:unknown,stage:'QUERY'|'CLEANUP'):RollbackErrorEvidence{
 const e=error!==null&&typeof error==='object'?error as {name?:unknown;code?:unknown;message?:unknown;severity?:unknown}:{};
 const message=typeof e.message==='string'?e.message:'';
 const name=typeof e.name==='string'&&['Error','error','TypeError','RangeError','DatabaseError','CommitOutcomeUnknown'].includes(e.name)?e.name:'Error';
 const code=typeof e.code==='string'&&/^[A-Z0-9_]{2,40}$/.test(e.code)?e.code:/^PG_[A-Z0-9_]{1,37}$/.test(message)?message:'UNCLASSIFIED';
 const sqlstate=typeof e.code==='string'&&/^[A-Z0-9]{5}$/.test(e.code)&&typeof e.severity==='string'&&['ERROR','FATAL','PANIC'].includes(e.severity)?e.code:undefined;
 // Free-form database text can contain SQL/credentials. Preserve its exact
 // digest; only stable identifiers enter the existing bounded lease receipt.
 return Object.freeze({stage,name,code,message_sha256:createHash('sha256').update(message).digest('hex'),...(sqlstate?{sqlstate}:{})});
}

function attachTimeoutHolderEvidence(error:Error,reply:Record<string,unknown>):void {
 try {
  if(reply.error!=='PG_CAPACITY_LOCK_TIMEOUT')return;
  const s=reply.lock_snapshot as Record<string,unknown>|undefined;
  const integer=(x:unknown)=>Number.isSafeInteger(x)&&Number(x)>=0;
  if(!s||s.schema!=='capacity-lock-timeout/v1'||typeof s.capture_code!=='string'||!/^CAPACITY_LOCK_SNAPSHOT_[A-F0-9]+_[A-F0-9]+$/.test(s.capture_code)||s.capture_code.length>90
   ||!integer(s.reader_pid)||!integer(s.device_major)||!integer(s.device_minor)||!integer(s.inode)
   ||!['READ','WRITE'].includes(String(s.requested_mode))||typeof s.at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s.at)
   ||typeof s.monotonic_ns!=='string'||!/^\d{1,24}$/.test(s.monotonic_ns)
   ||!['CAPTURED','PARTIAL','NO_HOLDER_AT_CAPTURE','UNAVAILABLE'].includes(String(s.status))
   ||!Array.isArray(s.holders)||s.holders.length>4)return;
  const holders=s.holders.map((v:unknown)=>{
   if(!v||typeof v!=='object')throw Error('DIAGNOSTIC_SHAPE');
   const h=v as Record<string,unknown>;
   if(!integer(h.pid)||h.mode!=='WRITE'||h.lock_type!=='FLOCK'||!Array.isArray(h.cmdline)
    ||!['UNAVAILABLE','VERIFIED_SAME_PROCESS','PID_CHANGED','EXITED_OR_UNREADABLE'].includes(String(h.metadata)))throw Error('DIAGNOSTIC_SHAPE');
   const cmdline=JSON.stringify(h.cmdline);
   if(!['["<redacted>"]','["python3","-I","local-storage.py","<manifest>","<storage_root>"]'].includes(cmdline))throw Error('DIAGNOSTIC_CMDLINE');
   return {pid:h.pid,mode:'WRITE',lock_type:'FLOCK',metadata:h.metadata,
    ...(integer(h.ppid)?{ppid:h.ppid}:{}),...(integer(h.uid)?{uid:h.uid}:{}),
    ...(typeof h.start_ticks==='string'&&/^\d{1,24}$/.test(h.start_ticks)?{start_ticks:h.start_ticks}:{}),
    ...(typeof h.cmdline_sha256==='string'&&/^[a-f0-9]{64}$/.test(h.cmdline_sha256)?{cmdline_sha256:h.cmdline_sha256}:{}),
    cmdline:h.cmdline,listed_on_recheck:h.listed_on_recheck===true};
  });
  const observed={event:'capacity_lock_timeout_holder',schema:s.schema,capture_code:s.capture_code,
   reader_pid:s.reader_pid,requested_mode:s.requested_mode,device_major:s.device_major,device_minor:s.device_minor,
   inode:s.inode,at:s.at,monotonic_ns:s.monotonic_ns,status:s.status,holders};
  // The same cause code is recorded by the existing API error/request-id logger.
  error.cause=Object.assign(Error(s.capture_code),{code:s.capture_code});
  console.error(JSON.stringify(observed));
 }catch{/* A diagnostic failure cannot replace or relax the original refusal. */}
}

function nativeLeaseFailure(reply:Record<string,unknown>,operation:string):Error&{code:string;nativeIo?:NativeIoEvidence}{
 if(typeof reply.error!=='string'||!/^[A-Z][A-Z0-9_]{1,90}$/.test(reply.error))throw Error('PG_NATIVE_IO_EVIDENCE_INVALID');
 const error:Error&{code:string;nativeIo?:NativeIoEvidence}=Object.assign(Error(reply.error),{code:reply.error});
  attachTimeoutHolderEvidence(error,reply);
 if(reply.native_io===undefined)return error;
 const d=reply.native_io as NativeIoEvidence;
 if(reply.error!=='STORAGE_IO_ERROR'||!d||typeof d!=='object'||Object.keys(d).length!==5||d.schema!=='p04-pg-native-io/v1'||d.operation!==operation||!['PG_OPEN_SESSION','PG_BEGIN','PG_CHECK','PG_STEP','PG_COMPLETE'].includes(d.stage)||typeof d.hresult_hex!=='string'||!/^[0-9A-F]{8}$/.test(d.hresult_hex))throw Error('PG_NATIVE_IO_EVIDENCE_INVALID');
 const hr=Number.parseInt(d.hresult_hex,16),win32=Math.floor(hr/65536)===0x8007?hr%65536:null;
 if(d.win32_error!==win32)throw Error('PG_NATIVE_IO_EVIDENCE_INVALID');
 const code='NATIVE_'+d.stage+'_HRESULT_'+d.hresult_hex;
 error.cause=Object.assign(Error(code),{code});error.nativeIo=d;return error;
}
export function pgLeaseClosureSnapshot(){return {schema:'task56-lease-observation/v1',state:outstandingLeases.size?'UNKNOWN':'CONFIRMED',started:startedLeases,admitted:admittedLeases,closed:closedLeases,refused:refusedLeases,
 outstanding:[...outstandingLeases].map(x=>({operation:x.operation,reason:x.uncertaintyReason||'PG_LEASE_STILL_ACTIVE',close_acknowledged:x.closeAcknowledged,...(x.nativeIo?{native_io:x.nativeIo}:{}),...(x.rollbackError?{rollback_error:x.rollbackError}:{})}))};}
export class Lease {
 nativeIo:NativeIoEvidence|undefined;
 alive=true; clients=0;
 fileBusy=false;
 maintenanceBusy=false;
 private blocked:string|undefined; private closing=false;closeAcknowledged=false;private admitted=false;private started=false;private refusal:string|undefined;
 private rollbackFailure:RollbackErrorEvidence|undefined;
 get rollbackError(){return this.rollbackFailure;}
 recordRollbackFailure(error:unknown,stage:'QUERY'|'CLEANUP'){
  if(this.blocked==='COMMIT_OUTCOME_UNKNOWN')return;
  this.rollbackFailure??=rollbackErrorEvidence(error,stage);this.fence('PG_ROLLBACK_UNCONFIRMED');
 }
 get uncertaintyReason(){return this.blocked;}
 markStarting(){if(this.started)throw Error('PG_LEASE_ALREADY_STARTED');this.started=true;startedLeases++;outstandingLeases.add(this);}
 markAdmitted(){if(!this.started||this.admitted)throw Error('PG_LEASE_ADMISSION_STATE');this.admitted=true;admittedLeases++;}
 confirmExit(code:number|null){
  if(!this.started)return;
  if(!this.admitted){
   // These exact native BeginPg capacity errors precede pending publication and
   // any PG connection. An error/EOF after possibly admitted is not a refusal.
   if(this.refusal&&code===20&&!this.uncertain){if(outstandingLeases.delete(this))refusedLeases++;return;}
   this.fence('PG_ADMISSION_OUTCOME_UNKNOWN');throw Error('PG_LEASE_OUTCOME_UNKNOWN');
  }
  if(code!==0||!this.closeAcknowledged||this.uncertain){this.fence('PG_LEASE_EXIT_UNCONFIRMED');throw Error('PG_LEASE_OUTCOME_UNKNOWN');}
  if(outstandingLeases.delete(this))closedLeases++;
 }
 get uncertain(){return this.blocked!==undefined;}
 // Compatibility for the bounded fixture setup; uncertainty is irreversible.
 set uncertain(value:boolean){if(value)this.fence('PG_UNCONFIRMED');else throw Error('PG_FENCE_CANNOT_CLEAR');}
 fence(reason:string){this.blocked??=reason;}
 // Refusing a new operation at STOP is not evidence of an unknown transaction.
 // Actual native/session/COMMIT failures still fence this lease irreversibly.
 assertWritable(){checkAdmissionOpen();if(this.blocked==='COMMIT_OUTCOME_UNKNOWN')throw new CommitOutcomeUnknown();if(this.blocked)throw Error(this.blocked);if(!this.alive||this.closing)throw Error('PG_ADMISSION_LOST');}
 private chain:Promise<unknown>=Promise.resolve();
 constructor(readonly operation:string,readonly child:ReturnType<typeof spawn>,private lines:AsyncIterableIterator<string>){
  child.on('exit',()=>{this.alive=false});child.on('error',()=>{this.alive=false});
 }
 async read(admission=false){const next=await this.lines.next();if(next.done)throw Error('PG_ADMISSION_PROCESS_EXITED');if(next.value.length>32768)throw Error('PG_ADMISSION_RESPONSE_LIMIT');const r=JSON.parse(next.value);
  if(r.error){
   // A native I/O refusal is not a reusable session. Fence before any later
   // callback/finish can send commands or infer closure from an exit alone.
   if(r.error==='STORAGE_IO_ERROR'||r.native_io!==undefined)this.fence('STORAGE_IO_ERROR');
   let failure:ReturnType<typeof nativeLeaseFailure>;
   try{failure=nativeLeaseFailure(r,this.operation);}catch(e){this.fence('PG_NATIVE_PROTOCOL_UNKNOWN');throw e;}
   this.nativeIo=failure.nativeIo;
   const io=r.linux_io;
   if(process.platform==='linux'&&['STORAGE_IO_ERROR','PG_CAPACITY_LOCK_TIMEOUT'].includes(r.error)&&io
    &&/^[a-f0-9]{32}$/.test(this.operation)&&/^[a-z_]{1,40}$/.test(io.stage)
    &&['capacity_lock','runtime','storage_entry','storage_scope'].includes(io.object_role)
    &&/^[a-f0-9]{16}$/.test(io.path_fingerprint)&&typeof io.lock_contention==='boolean'
    &&(io.errno===null||Number.isSafeInteger(io.errno))&&(io.errno_name===null||/^[A-Z0-9_]{1,40}$/.test(io.errno_name))
    &&Number.isSafeInteger(io.line)){
    try{console.error(JSON.stringify({event:'linux_lease_io',error:r.error,operation_id:this.operation,
     step:admission?'acceptAdmission':'read',stage:io.stage,line:io.line,errno:io.errno,errno_name:io.errno_name,
     object_role:io.object_role,path_fingerprint:io.path_fingerprint,lock_contention:io.lock_contention}));}catch{/* Diagnostics cannot change the lease result. */}
   }
   if(admission&&this.started&&!this.admitted&&Object.keys(r).length===1&&['STORAGE_CAPACITY_INSUFFICIENT','TOTAL_STORAGE_BUDGET'].includes(r.error))this.refusal=r.error;
   throw failure;
  }return r;}
 // Record a valid admission ACK even if STOP arrived while it was in flight.
 // openPgAdmission checks STOP before the body, with finally now able to close it.
 async acceptAdmission(){const ready=await this.read(true);if(ready.status!=='PG_ADMITTED'||ready.operation!==this.operation||ready.reserved_bytes!==16777216)throw Error('PG_ADMISSION_REFUSED');this.markAdmitted();}
 command(input:Record<string,string>){
  const next=this.chain.then(async()=>{this.assertWritable();const r=await attemptEffect('native-command',async()=>{this.assertWritable();this.child.stdin!.write(JSON.stringify(input)+'\n');return this.read();});this.assertWritable();return r;});
  this.chain=next.catch(()=>{});return next;
 }
 async check(){const r=await this.command({mode:'check'});if(r.status!=='PG_STEP'||r.result?.status!=='PG_CAPACITY_CHECKED')throw Error('PG_CAPACITY_NOT_CONFIRMED');}
 async bridge(input:Record<string,string>){this.assertWritable();if(this.clients!==0)throw Error('PG_TRANSACTION_STILL_ACTIVE');const r=await this.command(input);if(r.status!=='PG_STEP')throw Error('PG_BRIDGE_STEP_FAILED');return r.result;}
 private finishPromise:Promise<void>|undefined;
 finish(){return this.finishPromise??=this.finishExisting();}
 private async finishExisting(){
  // Closing the scope invalidates detached callbacks before releasing capacity.
  // This exact admitted native session may close after STOP, but no new lease,
  // journal operation or PG statement is admitted through this cleanup path.
  this.closing=true;await this.chain;
  if(!this.started||!this.admitted)this.fence('PG_ADMISSION_NOT_CONFIRMED');
  if(this.clients!==0||this.fileBusy||this.maintenanceBusy)this.fence('PG_CLIENT_STILL_ACTIVE');
  if(!this.alive)this.fence('PG_ADMISSION_PROCESS_EXITED');
  if(this.uncertain)throw Error('PG_LEASE_OUTCOME_UNKNOWN');
  try{this.child.stdin!.write(JSON.stringify({mode:'close',operation:this.operation})+'\n');
   const r=await this.read();if(r.status!=='PG_CLOSED')throw Error('PG_CLOSE_UNCONFIRMED');this.closeAcknowledged=true;}
  catch(e){this.fence('PG_CLOSE_UNCONFIRMED');throw e;}
 }
}

export async function withPgAdmission<T>(fn:()=>Promise<T>,identity={owner:'0'.repeat(64),seal_key:'1'.repeat(64)}):Promise<T>{
 checkAdmissionOpen();
 const existing=admissionCurrent();if(existing){await existing.check();return fn();}
 if(contexts.getStore()?.readOnly)throw Error('READ_ONLY_CONTEXT_CANNOT_WRITE');
 const run=orderedAdmission(()=>openPgAdmission(fn,identity));admissionRuns.add(run);
 void run.then(()=>admissionRuns.delete(run),()=>admissionRuns.delete(run));return run;
}
async function openPgAdmission<T>(fn:()=>Promise<T>,identity:{owner:string;seal_key:string}):Promise<T>{
 checkAdmissionOpen();
 if(outstandingLeases.size>=32)throw Error('PG_LEASE_OBSERVATION_BOUND');
 const backend=verifiedStorageCommand();
 const fault=process.env.MWB_P04_CAPACITY_REFUSAL;
 if(fault&&fault!=='storage_capacity'&&fault!=='storage_quota')throw Error('INVALID_CAPACITY_REFUSAL_FIXTURE');
 if(fault&&backend.backend==='local')throw Error('LOCAL_NATIVE_FIXTURE_UNAVAILABLE');
 // This test option can only force rejection; it cannot relax a budget.
 const admittedStart=await attemptEffect('lease-start',()=>{checkAdmissionOpen();const child=spawn(fault?path.join(core,'PgAcceptance.exe'):backend.command,fault?[fault]:backend.args,{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,TEMP:store+'/temp',TMP:store+'/temp'}});
 child.stderr!.resume();child.stdin!.on('error',()=>{});
 const exit=new Promise<number|null>(resolve=>{child.once('exit',code=>resolve(code));child.once('error',()=>resolve(null))});
 const operation=randomBytes(16).toString('hex'),lease=new Lease(operation,child,readline.createInterface({input:child.stdout!})[Symbol.asyncIterator]());
 lease.markStarting();return {child,exit,operation,lease};});
 const {child,exit,operation,lease}=admittedStart;
 const trace=currentAdmissionTrace();traceHelperSpawn(trace,child.pid,operation);
 let admitted=false,primary:unknown;
 try{
  // The separate grant is still the existing Attempt fence, not new capacity
  // authority. STOP between spawn and request cannot send a late lease request.
  await attemptEffect('lease-request',()=>{checkAdmissionOpen();child.stdin!.write(JSON.stringify({mode:'pg-lease',operation,...identity})+'\n');});
  admissionTraceEvent(trace,'NATIVE_REQUEST_SENT');
  await lease.acceptAdmission();admitted=true;admissionTraceEvent(trace,'NATIVE_ADMITTED');
  lease.assertWritable();admissionTraceEvent(trace,'BODY_ENTER');return await contexts.run({lease},fn);
 }catch(e){admissionTraceEvent(trace,'BODY_OR_NATIVE_FAILED',traceErrorFields(e));primary=e;throw e;
 }finally{
  admissionTraceEvent(trace,'BODY_OR_NATIVE_FINISHED');
  // Never clear the durable fence while a backend may still commit. Unknown
  // completion needs explicit reconciliation, not automatic operation retry.
  let closeError:unknown;
  try{if(admitted){admissionTraceEvent(trace,'CLOSE_START');await lease.finish();admissionTraceEvent(trace,'CLOSE_ACK');}}catch(e){admissionTraceEvent(trace,'CLOSE_FAILED',traceErrorFields(e));closeError=e;}
  finally{try{child.stdin!.end();}catch(e){lease.fence('PG_INPUT_CLOSE_UNKNOWN');closeError??=e;}const code=await exit;admissionTraceEvent(trace,'HELPER_EXIT_OBSERVED',{exit_code:code});try{lease.confirmExit(code);admissionTraceEvent(trace,'EXIT_CONFIRMED');}catch(e){admissionTraceEvent(trace,'EXIT_UNCONFIRMED',traceErrorFields(e));closeError??=e;}}
  // Preserve the original COMMIT/operation failure; the irreversible lease
  // observation still reaches service shutdown even if a route catches it.
  if(closeError&&!primary)throw closeError;
 }
}

/** The only application pool factory in this candidate. Outside admission,
 * callers can only opt into a real PostgreSQL READ ONLY transaction. No SQL
 * prefix detector grants write authority. Raw unclassified writes get admission.
 */
export function gatedPoolFor(config:pg.PoolConfig):pg.Pool {
 const u=new URL(config.connectionString!);
 if(u.hostname!=='127.0.0.1'||u.port!=='55455')throw Error('PG_ADMISSION_TARGET_REFUSED');
 const raw=new pg.Pool({...config,options:'-c default_transaction_read_only=on'});
 const wrapper={} as pg.Pool;
 const errors=new EventEmitter();
 // pg passes the raw idle client as a second argument. Keep it behind the gate.
 raw.on('error',(error:Error)=>{errors.emit('error',error);});
 for(const method of ['on','once','off','removeListener'] as const){
  wrapper[method]=(event:string|symbol,listener:Parameters<EventEmitter['on']>[1])=>{
   if(event!=='error')throw Error('PG_POOL_EVENT_UNSUPPORTED');
   errors[method](event,listener);
   return wrapper;
  };
 }
 wrapper.end=raw.end.bind(raw);
 wrapper.connect=(async()=>{
  checkAdmissionOpen();const context=contexts.getStore();if(!context?.readOnly&&!context?.lease)throw Error('PG_CONNECTION_WITHOUT_ADMISSION');
  const lease=context.lease;if(lease){await lease.check();lease.assertWritable();if(lease.clients!==0)throw Error('PG_LEASE_CLIENT_BUSY');lease.clients++;}
  let c:pg.PoolClient;
  try{c=await attemptEffect('pg-connect',()=>raw.connect());}catch(e){if(lease)lease.clients--;throw e;}
  try{lease?.assertWritable();}catch(e){c.release(true);if(lease)lease.clients--;throw e;}
  let transaction=false,busy=false,released=false,poisoned=false,commitSent=false;
  let outcome:TransactionOutcome|undefined;
  const onError=()=>{poisoned=true;if(commitSent){outcome='COMMIT_OUTCOME_UNKNOWN';lease?.fence(outcome);}else if(transaction)lease?.fence('PG_SESSION_LOST_BEFORE_ROLLBACK');};
  c.on('error',onError);
  const destroy=()=>{poisoned=true;if(!released){released=true;c.release(true);if(lease)lease.clients--;}};
  const client={} as pg.PoolClient;
  transactionOutcomes.set(client,()=>outcome);
  transactionNotStarted.set(client,()=>contexts.getStore()===context&&!transaction&&!busy&&!released&&!poisoned&&!commitSent&&outcome===undefined&&(!lease||lease.alive&&!lease.uncertain&&!lease.fileBusy&&!lease.maintenanceBusy));
  idleJournalClients.set(client,()=>contexts.getStore()===context&&!transaction&&!busy&&!released&&!poisoned&&!commitSent&&!!lease&&!lease.uncertain);
  client.query=(async(...args:any[])=>{
   if(outcome==='COMMIT_OUTCOME_UNKNOWN')throw new CommitOutcomeUnknown();
   if(released||poisoned||busy||lease?.fileBusy||contexts.getStore()!==context)throw Error('PG_CLIENT_CONTEXT_OR_CONCURRENCY');
   if(args.some(x=>typeof x==='function'))throw Error('PG_PROMISE_QUERY_REQUIRED');
   busy=true;
   const text=typeof args[0]==='string'?args[0]:args[0]?.text;
   if(typeof text!=='string'){busy=false;throw Error('PG_QUERY_CONTRACT');}
   const control=text.trim().toUpperCase();
   try{
    // Pre-COMMIT failures may roll back without a fresh quota check. A sent
    // COMMIT is never classified by a subsequent ROLLBACK acknowledgement.
    if(control==='ROLLBACK'){
     if(commitSent)throw new CommitOutcomeUnknown();
     if(lease&&(lease.uncertain||!lease.alive))throw Error('PG_ROLLBACK_ADMISSION_LOST');
     if(!transaction)throw Error('PG_NO_TRANSACTION');
     try{const r=await c.query('ROLLBACK');if(r.command!=='ROLLBACK')throw Error('PG_ROLLBACK_UNCONFIRMED');transaction=false;outcome='ROLLBACK_CONFIRMED';return r;}
     catch(e){lease?.recordRollbackFailure(e,'QUERY');destroy();throw e;}
    }
    checkAdmissionOpen();lease?.assertWritable();
    if(lease)await lease.check();
    lease?.assertWritable();
    if(control==='BEGIN'||control==='BEGIN ISOLATION LEVEL REPEATABLE READ'){
     if(transaction)throw Error('PG_NESTED_TRANSACTION');
     const begin=(control==='BEGIN'?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ')+(context.readOnly?' READ ONLY':' READ WRITE');
     // Set MAY-HAVE-STARTED in the actual issue callback, not before an
     // asynchronous grant that STOP can refuse without sending BEGIN.
     const r=await attemptEffect('pg-begin',()=>{transaction=true;outcome=undefined;return c.query(begin);});
     if(lease){await attemptEffect('pg-session',()=>c.query("SELECT set_config('application_name',$1,true)",['p04-'+lease.operation]));const locked=await attemptEffect('pg-lock',()=>c.query('SELECT pg_try_advisory_xact_lock(484804) AS ok'));if(!locked.rows[0].ok)throw Error('PG_WRITER_BUSY');}
     return r;
    }
    if(control==='COMMIT'){
     if(!transaction)throw Error('PG_NO_TRANSACTION');commitSent=true;
     let r:pg.QueryResult;
     try{r=await attemptEffect('pg-commit',()=>c.query('COMMIT'));if(r.command!=='COMMIT'&&r.command!=='ROLLBACK')throw Error('PG_COMMIT_RESPONSE_UNCONFIRMED');}
     catch{outcome='COMMIT_OUTCOME_UNKNOWN';lease?.fence(outcome);destroy();throw new CommitOutcomeUnknown();}
     transaction=false;commitSent=false;outcome=r.command==='COMMIT'?'COMMIT_ACKNOWLEDGED':'ROLLBACK_CONFIRMED';
     if(outcome==='ROLLBACK_CONFIRMED')throw Error('PG_TRANSACTION_ROLLED_BACK');
     return r;
    }
    if(!transaction)throw Error('PG_EXPLICIT_TRANSACTION_REQUIRED');
    // Disallow embedded transaction control, including changing READ ONLY state.
    // Trusted migrations are deliberately not executed through this runtime API.
    if(/\b(?:COMMIT|ROLLBACK|BEGIN|START\s+TRANSACTION|SET\s+(?:LOCAL\s+)?(?:TRANSACTION|SESSION\s+CHARACTERISTICS|default_transaction_read_only)|DISCARD)\b/i.test(text))throw Error('PG_EMBEDDED_TRANSACTION_CONTROL');
    return await attemptEffect('pg-query',()=>(c.query as any)(...args));
   }finally{busy=false;}
  }) as any;
  client.release=((error?:Error|boolean)=>{
   if(released)return;released=true;c.removeListener('error',onError);
   if(transaction||busy||poisoned||lease?.uncertain){lease?.fence('PG_SESSION_UNCONFIRMED');c.release(true);}else c.release(error);
   if(lease)lease.clients--;
  }) as any;
  return client;
 }) as any;
 wrapper.query=(async(...args:any[])=>{
  const run=async()=>{const c=await wrapper.connect();try{await c.query('BEGIN');const r=await attemptEffect('pg-query',()=>(c.query as any)(...args));await c.query('COMMIT');return r;}catch(e){await rollbackIfCertain(c);throw e;}finally{c.release();}};
  if(contexts.getStore())return run();return withPgAdmission(run);
 }) as any;
 return wrapper;
}

export async function pgWriteTransaction<T>(pool:pg.Pool,fn:(c:pg.PoolClient)=>Promise<T>){
 return withPgAdmission(async()=>{const c=await pool.connect();try{await c.query('BEGIN');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await rollbackIfCertain(c);throw e;}finally{c.release();}});
}

/** Dedicated, explicit first-run provisioning only. CREATE DATABASE and trusted
 * migration scripts cannot use the runtime SQL grammar. They still require the
 * SAME native capacity lease before connection and every statement. An error
 * conservatively fences the whole setup; there is no catch/ROLLBACK/retry path.
 * This is not imported by HTTP routes or the application runtime pool factory.
 */
export function maintenancePool(url:string):pg.Pool {
 const u=new URL(url),lease=requirePgAdmission();
 if(u.hostname!=='127.0.0.1'||u.port!=='55455'||!['mwb55_admin','mwb_e2e_migrator'].includes(u.username)||!['/postgres','/mwb_e2e'].includes(u.pathname)||u.search||u.hash)throw Error('MAINTENANCE_TARGET_REFUSED');
 const raw=new pg.Pool({connectionString:url,max:2,connectionTimeoutMillis:5000});
 const wrapper={} as pg.Pool;
 wrapper.end=raw.end.bind(raw);
 wrapper.connect=(async()=>{
  if(requirePgAdmission()!==lease)throw Error('MAINTENANCE_CONTEXT_CHANGED');await lease.check();
  let c:pg.PoolClient;try{c=await attemptEffect('pg-connect',()=>raw.connect());}catch(e){lease.fence('MAINTENANCE_CONNECTION_UNKNOWN');throw e;}
  lease.clients++;let released=false;
  const poison=()=>lease.fence('MAINTENANCE_OUTCOME_UNKNOWN');c.on('error',poison);
  const client={} as pg.PoolClient;
  client.query=(async(...args:any[])=>{
   if(requirePgAdmission()!==lease||released||lease.maintenanceBusy)throw Error('MAINTENANCE_CONTEXT_OR_CONCURRENCY');
   lease.maintenanceBusy=true;
   try{await lease.check();return await attemptEffect('pg-query',()=>(c.query as any)(...args));}
   catch(e){poison();throw e;}
   finally{lease.maintenanceBusy=false;}
  }) as any;
  client.release=(()=>{if(released)return;released=true;c.removeListener('error',poison);c.release(true);lease.clients--;}) as any;
  return client;
 }) as any;
 wrapper.query=(async(...args:any[])=>{const c=await wrapper.connect();try{return await attemptEffect('pg-query',()=>(c.query as any)(...args));}finally{c.release();}}) as any;
 return wrapper;
}
