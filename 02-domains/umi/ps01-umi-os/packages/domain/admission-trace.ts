import fs from 'node:fs';
import path from 'node:path';
import {AsyncLocalStorage} from 'node:async_hooks';

// D25 observation only: no admission/lease authority, no retry, no payload/SQL.
type RequestMeta={request_id:string|null;method:string|null;route:string|null};
type Trace=RequestMeta&{admission_id:string;predecessor_admission_id:string|null;helper_pid:number|null;helper_start_ticks:string|null;operation_id:string|null};
type Fields={error_code?:string|null;cause_code?:string|null;exit_code?:number|null};
const requests=new AsyncLocalStorage<RequestMeta>(), admissions=new AsyncLocalStorage<Trace>();
const routes=new Set(['/api/health','/api/runtime-status','/api/v1/devices','/api/v1/reminders','/api/v1/reminders/rules','/api/v1/sync/pull','/api/v1/sync/pull-batch','/api/v1/sync/push','/api/v1/me','/api/v1/workspaces']);
const phases=new Set(['QUEUE_ENQUEUED','QUEUE_GRANTED','ADMISSION_FAILED','QUEUE_RELEASED','HELPER_SPAWN_OBSERVED','NATIVE_REQUEST_SENT','NATIVE_ADMITTED','BODY_ENTER','BODY_OR_NATIVE_FAILED','BODY_OR_NATIVE_FINISHED','CLOSE_START','CLOSE_ACK','CLOSE_FAILED','HELPER_EXIT_OBSERVED','EXIT_CONFIRMED','EXIT_UNCONFIRMED','REQUEST_FAILED']);
const critical=new Set(['ADMISSION_FAILED','BODY_OR_NATIVE_FAILED','CLOSE_FAILED','EXIT_UNCONFIRMED','REQUEST_FAILED']);
const MAX_BYTES=1048576, NORMAL_BYTES=786432, NORMAL_EVENTS=3000, MAX_EVENTS=3400;
let closureDirectory:string|undefined;
let fd:number|undefined,bytes=0,count=0,normalCount=0,dropped=0,seq=0,tail:string|null=null;
const boot=process.pid.toString(16)+'-'+process.hrtime.bigint().toString(16);
const empty:RequestMeta={request_id:null,method:null,route:null};
function closeTrace(){if(fd!==undefined){try{fs.closeSync(fd);}catch{}fd=undefined;}}
try{
 const dir=process.env.MWB_ADMISSION_TRACE_DIR;
 if(dir){
  const resolved=path.resolve(dir),s=fs.lstatSync(resolved);
  // Exact task-private output; no fallback into storage TEMP or general logs.
  if(process.platform==='linux'&&resolved==='/home/ubuntu/mvp06-p04-d25-20261107-01/trace'&&s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid?.()&&(s.mode&0o077)===0){
   let diagnosticDirectory=resolved;
   if(process.env.STORAGE_BACKEND==='local'&&process.argv[1]&&
      path.resolve(process.argv[1])===path.resolve('apps/worker/src/main.ts')){
    const folder=path.join(resolved,'closure-proofs');
    try{fs.mkdirSync(folder,{mode:0o700});}catch(error){
     if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    }
    const proofDir=fs.lstatSync(folder);
    if(!proofDir.isDirectory()||proofDir.isSymbolicLink()||proofDir.uid!==s.uid||
       (proofDir.mode&0o777)!==0o700||proofDir.dev!==s.dev)throw Error('WORKER_CLOSURE_DIRECTORY_UNSAFE');
    closureDirectory=folder;
    diagnosticDirectory=folder;
   }
   fd=fs.openSync(path.join(diagnosticDirectory,'admission-'+boot+'.ndjson'),fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_APPEND|fs.constants.O_NOFOLLOW,0o600);
  }
 }
}catch{/* Observation unavailable never changes business result. */}
export function traceErrorFields(error:unknown):Fields{
 try{
  const own=(v:unknown,k:string)=>v&&typeof v==='object'?Object.getOwnPropertyDescriptor(v,k)?.value:undefined;
  const code=(v:unknown)=>{const c=own(v,'code')??own(v,'message');return typeof c==='string'&&/^(?:PG_|STORAGE_|TOTAL_|JOURNAL_|PURGE_|RECOVERY_|CAPACITY_LOCK_SNAPSHOT_)[A-Z0-9_]{1,100}$/.test(c)?c:null;};
  return {error_code:code(error),cause_code:code(own(error,'cause'))};
 }catch{return {error_code:null,cause_code:null};}
}
export function withAdmissionTraceRequest<T>(id:string,method:string,route:string,fn:()=>T):T{
 const meta:RequestMeta={request_id:/^[a-zA-Z0-9_-]{1,80}$/.test(id)?id:null,method:['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].includes(method)?method:null,route:routes.has(route)?route:null};
 return requests.run(meta,fn);
}
const closureStages=['NATIVE_ADMITTED','CLOSE_ACK','HELPER_EXIT_OBSERVED','EXIT_CONFIRMED','QUEUE_RELEASED'];
const closureRows=new WeakMap<Trace,string[]|null>();

// Save the very same event rows needed by rotation. Each file is keyed by the
// new operation and outside the counted storage tree. A partial file cannot
// become archive evidence. No prior file is reopened or replaced.
function recordWorkerClosure(trace:Trace,phase:string,line:string,fields:Fields){
 if(!closureDirectory||!trace.operation_id||!trace.helper_pid||!trace.helper_start_ticks)return;
 const index=closureStages.indexOf(phase),rows=closureRows.get(trace);
 if(rows===null)return;
 if(phase==='CLOSE_FAILED'||phase==='EXIT_UNCONFIRMED'||
    (index>=0&&index!==(rows?.length??0))||
    (phase==='HELPER_EXIT_OBSERVED'&&fields.exit_code!==0)){
  closureRows.set(trace,null);return;
 }
 if(index<0)return;
 const chain=rows??[];
 chain.push(line);closureRows.set(trace,chain);
 if(chain.length!==closureStages.length)return;
 const leaf=path.join(closureDirectory,'closure-'+trace.operation_id+'.ndjson');
 const temporary=leaf+'.'+boot+'.tmp';
 let created=false;
 try{
  const proofFd=fs.openSync(temporary,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
  created=true;
  try{fs.writeFileSync(proofFd,chain.join(''));fs.fsyncSync(proofFd);}
  finally{fs.closeSync(proofFd);}
  fs.linkSync(temporary,leaf);
  fs.unlinkSync(temporary);created=false;
  const parent=fs.openSync(closureDirectory,fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW|fs.constants.O_RDONLY);
  try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
 }catch{/* Incomplete or inaccessible evidence never authorizes archive. */}
 finally{if(created)try{fs.unlinkSync(temporary);}catch{/* Preserve the diagnostic prefix. */}}
}

export function admissionTraceEvent(trace:Trace|undefined,phase:string,fields:Fields={}){
 if(fd===undefined&&!closureDirectory)return;
 try{
  if(!phases.has(phase))return;
  const urgent=critical.has(phase);
  const diagnostic=fd!==undefined&&count<MAX_EVENTS&&bytes<MAX_BYTES&&
    (urgent||(normalCount<NORMAL_EVENTS&&bytes<NORMAL_BYTES));
  const closure=closureDirectory&&trace&&(closureStages.includes(phase)||phase==='CLOSE_FAILED'||phase==='EXIT_UNCONFIRMED');
  if(!diagnostic&&!closure){dropped++;return;}
  const event={schema:'p04-admission-chain/v1',at:new Date().toISOString(),monotonic_ns:process.hrtime.bigint().toString(),api_pid:process.pid,
   ...requests.getStore()??empty,...trace,phase,dropped_events:dropped,
   ...(fields.error_code!==undefined?{error_code:fields.error_code}:{}),
   ...(fields.cause_code!==undefined?{cause_code:fields.cause_code}:{}),
   ...(fields.exit_code!==undefined?{exit_code:fields.exit_code}:{})};
  const line=JSON.stringify(event)+'\n',size=Buffer.byteLength(line);
  if(closure&&size<=2048)recordWorkerClosure(trace,phase,line,fields);
  if(!diagnostic||fd===undefined||size>2048||bytes+size>MAX_BYTES||(!urgent&&bytes+size>NORMAL_BYTES)){dropped++;return;}
  const data=Buffer.from(line);let offset=0;while(offset<data.length){const n=fs.writeSync(fd,data,offset,data.length-offset);if(n<=0)throw Error('TRACE_SHORT_WRITE');offset+=n;}
  bytes+=size;count++;if(!urgent)normalCount++;
 }catch{closeTrace();}
}
export function beginAdmissionTrace():Trace|undefined{
 if(fd===undefined&&!closureDirectory)return;
 try{
  const trace:Trace={...(requests.getStore()??empty),admission_id:boot+'-'+(++seq),predecessor_admission_id:tail,helper_pid:null,helper_start_ticks:null,operation_id:null};
  tail=trace.admission_id;admissionTraceEvent(trace,'QUEUE_ENQUEUED');return trace;
 }catch{closeTrace();return;}
}
export function runAdmissionTrace<T>(trace:Trace|undefined,fn:()=>T):T{return trace?admissions.run(trace,fn):fn();}
export function currentAdmissionTrace(){return admissions.getStore();}
export function traceHelperSpawn(trace:Trace|undefined,pid:number|undefined,operation:string){
 if(!trace||(fd===undefined&&!closureDirectory))return;
 try{
  trace.helper_pid=Number.isSafeInteger(pid)&&pid!>0?pid!:null;
  trace.operation_id=/^[a-f0-9]{32}$/.test(operation)?operation:null;
  if(trace.helper_pid!==null&&process.platform==='linux'){
   try{const s=fs.readFileSync('/proc/'+trace.helper_pid+'/stat','utf8');const ticks=s.slice(s.lastIndexOf(')')+2).split(' ')[19];trace.helper_start_ticks=/^[0-9]{1,30}$/.test(ticks)?ticks:null;}catch{/* PID identity remains explicitly unknown. */}
  }
  admissionTraceEvent(trace,'HELPER_SPAWN_OBSERVED');
 }catch{closeTrace();}
}
export function traceRequestFailure(error:unknown){admissionTraceEvent(undefined,'REQUEST_FAILED',traceErrorFields(error));}
