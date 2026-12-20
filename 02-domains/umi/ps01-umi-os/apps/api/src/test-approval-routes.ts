import {attemptEffect} from '../../../packages/domain/attempt-admission56';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type pg from 'pg';
import {spawn} from 'node:child_process';
import {createHmac,createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {Config} from '../../../packages/domain/config';
import {transaction} from '../../../packages/domain/database';
import {AppError} from '../../../packages/domain/security';
import {withPgAdmission,admissionCurrent,pgReadOnly,requirePgAdmission} from '../../../packages/domain/pg-admission';

const root=path.resolve('.'),task=path.resolve('../core');
const bin=path.join(task,'bin/build-06/WorkbenchApprovalBridge.exe');
const manifest=path.join(task,'bin/build-06/bridge-build.json');
export const receiptResponseLimit=24576;
const scenarios=['valid','bad-signature','wrong-identity','indeterminate'];
const idSchema={type:'object',required:['id'],additionalProperties:false,properties:{id:{type:'string',pattern:'^[a-f0-9]{16}$'}}};
type Row={id:string;seq:string;scenario:string;preparation:string;created_at:Date};
type Cursor={v:1;owner:string;instance:string;snapshot:string;after:string;limit:number;issued:number;expires:number};
const serial=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const bounded=(v:unknown,max:number,fallback='UNKNOWN')=>typeof v==='string'&&v.length<=max?v:fallback;

/** Existing Owner session and CSRF on the explicitly enabled Windows test fixture. */
export function registerTestApprovalRoutes(app:FastifyInstance,pool:pg.Pool,actor:(req:FastifyRequest)=>Promise<string>,cfg:Config,fixtureProbes:boolean){
 if(!fixtureProbes||process.platform!=='win32'||cfg.profile!=='e2e'||cfg.purpose!=='automation'||process.env.MWB_P04_TEST_APPROVAL!=='app48')return;
 const sealKey=createHmac('sha256',cfg.secret).update('p04-app41-lookup-seal-v1').digest('hex');
 const cursorKey=createHmac('sha256',cfg.secret).update('p04-app41-pagination-v1').digest();
 let running=0;
 async function permitted(req:FastifyRequest){
  const user=await actor(req);
  const owns=await transaction(pool,user,async c=>(await c.query("SELECT 1 FROM app.memberships WHERE user_id=app.actor() AND role='OWNER' AND status='ACTIVE' LIMIT 1")).rowCount);
  if(!owns)throw new AppError(403,'OWNER_REQUIRED');return user;
 }
 const ownerHash=(user:string)=>createHash('sha256').update(user).digest('hex');
 function encode(c:Cursor){const data=Buffer.from(JSON.stringify(c)).toString('base64url');return data+'.'+createHmac('sha256',cursorKey).update(data).digest('base64url');}
 function decode(raw:string,user:string,limit?:number):Cursor{
  try{
   if(raw.length>1024||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(raw))throw Error();
   const[data,tag]=raw.split('.'),expected=createHmac('sha256',cursorKey).update(data).digest();
   const actual=Buffer.from(tag,'base64url');if(actual.length!==expected.length||!timingSafeEqual(actual,expected))throw Error();
   const c=JSON.parse(Buffer.from(data,'base64url').toString('utf8')) as Cursor;
   if(Object.keys(c).sort().join(',')!=='after,expires,instance,issued,limit,owner,snapshot,v'||c.v!==1||c.owner!==ownerHash(user)||c.instance!==cfg.instanceId||!serial(c.after)||!serial(c.snapshot)||BigInt(c.after)>=BigInt(c.snapshot)||!Number.isInteger(c.limit)||c.limit<1||c.limit>50||(limit!==undefined&&limit!==c.limit)||!Number.isSafeInteger(c.issued)||!Number.isSafeInteger(c.expires)||c.expires-c.issued!==900000||Date.now()<c.issued||Date.now()>=c.expires)throw Error();
   return c;
  }catch{throw new AppError(400,'INVALID_RECEIPT_CURSOR');}
 }
 function response<T>(value:T):T{if(Buffer.byteLength(JSON.stringify(value),'utf8')>=receiptResponseLimit)throw new AppError(503,'RECEIPT_RESPONSE_LIMIT');return value;}
 async function invoke(user:string,input:Record<string,string>){
  const lease=admissionCurrent();if(lease)return lease.bridge(input);
  if(running>=4)throw new AppError(409,'TEST_EXECUTOR_BUSY');
  const build=JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,'')) as {sha256:string};
  if(createHash('sha256').update(fs.readFileSync(bin)).digest('hex')!==build.sha256)throw new AppError(503,'TEST_EXECUTOR_BUILD_MISMATCH');
  running++;
  try{return await attemptEffect('executor-query',()=>new Promise<Record<string,any>>((resolve,reject)=>{
   const tmpDir=path.join(root,'.local/temp');const child=spawn(bin,[],{cwd:root,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,TEMP:tmpDir,TMP:tmpDir}});const chunks:Buffer[]=[];let bytes=0,exceeded=false;
   const timer=setTimeout(()=>{exceeded=true;child.kill();},30000);
   child.stdout.on('data',(v:Buffer)=>{bytes+=v.length;if(bytes>32768){exceeded=true;child.kill();}else chunks.push(v);});child.stderr.resume();
   child.once('error',()=>{clearTimeout(timer);reject(new AppError(503,'TEST_EXECUTOR_UNAVAILABLE'));});
   child.once('close',code=>{clearTimeout(timer);if(exceeded)return reject(new AppError(503,'INDETERMINATE_QUERY_ONLY'));
    try{const result=JSON.parse(Buffer.concat(chunks).toString('utf8').trim());if(code!==0||result.error){const reason=String(result.error||'TEST_EXECUTOR_STOP');return reject(new AppError(409,/^[A-Z0-9_]{1,100}$/.test(reason)?reason:'TEST_EXECUTOR_STOP'));}resolve(result);}catch{reject(new AppError(503,'INDETERMINATE_QUERY_ONLY'));}
   });
   child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify({...input,owner:ownerHash(user),seal_key:sealKey})+'\n');
  }));}finally{running--;}
 }
 async function rowFor(user:string,id:string):Promise<Row>{
  const row=await transaction(pool,user,async c=>(await c.query('SELECT id,seq,scenario,preparation,created_at FROM app.p04_receipt_index WHERE owner_id=app.actor() AND id=$1',[id])).rows[0]);
  if(!row)throw new AppError(404,'OPERATION_NOT_FOUND');return row;
 }
 async function query(user:string,row:Row,detail=false){
  let r:Record<string,any>;
  try{r=await invoke(user,{mode:'query',id:row.id});}
  catch(e){r={state:'INDETERMINATE',reason:e instanceof AppError?e.code:'QUERY_UNAVAILABLE',index_integrity:'PERSISTED_RECORD_UNVERIFIABLE',effect_present:null};}
  const verified=r.index_integrity==='VERIFIED_BINDING';
  const summary={id:row.id,operation_id:bounded(r.operation_id,35,row.id),scenario:row.scenario,created:row.created_at.toISOString(),preparation:row.preparation,
   state:bounded(r.state,32,'INDETERMINATE'),reason:bounded(r.reason,100),effect_present:typeof r.effect_present==='boolean'?r.effect_present:null,
   index_integrity:verified?(row.preparation==='READY'?'VERIFIED_BINDING':'VISIBLE_FROM_VERIFIED_PERSISTENCE_INDEX_PHASE_LAG'):bounded(r.index_integrity,64),archive_state:bounded(r.archive_state,64),read_only:true,formal_authorized:false};
  return response(detail?{...summary,evidence:Array.isArray(r.evidence)?r.evidence.slice(0,20):[],evidence_total:r.evidence_total??0,evidence_truncated:r.evidence_truncated??false}:summary);
 }
 app.get('/api/v1/test-approval/capability',async req=>pgReadOnly(async()=>{await actor(req);return {enabled:true,scope:'TEST_ONLY',formal_authorized:false};}));
 app.get('/api/v1/test-approval/operations',{schema:{querystring:{type:'object',additionalProperties:false,properties:{limit:{type:'string',pattern:'^(?:[1-9]|[1-4][0-9]|50)$'},cursor:{type:'string',maxLength:1024}}}}},async req=>{
  return pgReadOnly(async()=>{
  const user=await permitted(req),q=req.query as {limit?:string;cursor?:string},limit=q.limit===undefined?undefined:Number(q.limit);
  let cursor=q.cursor?decode(q.cursor,user,limit):undefined;
  const rows=await transaction(pool,user,async c=>{
   if(!cursor){const max=(await c.query('SELECT coalesce(max(seq),0)::text n FROM app.p04_receipt_index WHERE owner_id=app.actor()')).rows[0].n;const issued=Date.now();cursor={v:1,owner:ownerHash(user),instance:cfg.instanceId,snapshot:max,after:'0',limit:limit??20,issued,expires:issued+900000};}
   else{const valid=(await c.query('SELECT 1 FROM app.p04_receipt_index WHERE owner_id=app.actor() AND seq=$1',[cursor.after])).rowCount;if(!valid)throw new AppError(400,'INVALID_RECEIPT_CURSOR');}
   return (await c.query('SELECT id,seq,scenario,preparation,created_at FROM app.p04_receipt_index WHERE owner_id=app.actor() AND seq>$1 AND seq<=$2 ORDER BY seq,id LIMIT $3',[cursor.after,cursor.snapshot,cursor.limit+1])).rows as Row[];
  });
  const page=cursor!;const items:unknown[]=[];let last=page.after,more=rows.length>page.limit;
  for(const row of rows.slice(0,page.limit)){
   const item=await query(user,row),next=encode({...page,after:row.seq});
   // Reserve the full cursor/envelope even on the final page. UTF-8, not JS character count.
   if(Buffer.byteLength(JSON.stringify({items:[...items,item],next_cursor:next,has_more:true,page_size:page.limit,response_limit:receiptResponseLimit}),'utf8')>=receiptResponseLimit){more=true;break;}
   items.push(item);last=row.seq;
  }
  if(rows.length&&items.length===0)throw new AppError(503,'RECEIPT_RESPONSE_LIMIT');
  return response({items,next_cursor:more?encode({...page,after:last}):null,has_more:more,page_size:page.limit,response_limit:receiptResponseLimit});
  });
 });
 app.post('/api/v1/test-approval/operations',{schema:{body:{type:'object',required:['scenario'],additionalProperties:false,properties:{scenario:{type:'string',enum:scenarios}}}}},async req=>{
  const user=await pgReadOnly(()=>permitted(req)),id=randomBytes(8).toString('hex'),scenario=(req.body as {scenario:string}).scenario;
  return withPgAdmission(async()=>{
  // Capacity reservation and durable crash fence PRECEDE the first SQL write.
  // PREPARING is a lookup state, not a global file/PG transaction or execution.
  await transaction(pool,user,async c=>{await c.query('SELECT app.p04_register_receipt($1,$2)',[id,scenario]);});
  try{await invoke(user,{mode:'prepare',id,scenario});await transaction(pool,user,async c=>{await c.query("UPDATE app.p04_receipt_index SET preparation='READY' WHERE id=$1",[id]);});}
  catch(e){requirePgAdmission();await transaction(pool,user,async c=>{await c.query("UPDATE app.p04_receipt_index SET preparation='PREPARE_FAILED' WHERE id=$1",[id]);});return response({...(await query(user,await rowFor(user,id),true)),preparation_error:e instanceof AppError?e.code:'PREPARATION_INTERRUPTED'});}
  return query(user,await rowFor(user,id),true);
  },{owner:ownerHash(user),seal_key:sealKey});
 });
 app.post('/api/v1/test-approval/operations/:id/submit',{schema:{params:idSchema,body:{type:'object',additionalProperties:false}}},async req=>{
  const user=await pgReadOnly(()=>permitted(req));
  return withPgAdmission(async()=>{const row=await rowFor(user,(req.params as {id:string}).id);
  if(row.preparation!=='READY')throw new AppError(409,'PREPARATION_NOT_COMMITTED_NO_EXECUTION');
  const result=await invoke(user,{mode:'execute',id:row.id});return response({...result,receipt:await query(user,row,true)});
  },{owner:ownerHash(user),seal_key:sealKey});
 });
 app.get('/api/v1/test-approval/operations/:id',{schema:{params:idSchema}},async req=>pgReadOnly(async()=>{const user=await permitted(req);return query(user,await rowFor(user,(req.params as {id:string}).id),true);}));
}
