import {SyncClient} from './sync-client';
import {scheduleSync} from './sync-scheduler';
import type {SyncRecord,SyncOperation} from '../../../packages/contracts/p04';
import type {PendingOperation} from './offline-store';
import {OfflineStore,cacheableOperation,clientOperationHash,safeCacheRecord} from './offline-store';
import {DateTime} from 'luxon';
import {firstRepeatDate,repeatMatchesDate,taskRepeat} from '../../../packages/contracts/task-state';
import {readOnlyView} from './read-only-view';
import {nativeWipe} from './native-device';
/** Calculate each cached row's sort fields once, using the account's business day. */
export function sortCachedTasks(rows:SyncRecord[],sort:'next'|'due',zone:string,today:string){
 const dayOf=(at?:string)=>at?DateTime.fromISO(at,{zone}).toISODate():null;
 const stamped=(at?:string)=>at?Date.parse(at):Number.NEGATIVE_INFINITY;
 const keys=rows.map(record=>{
  const d=record.data,closed=d.state==='DONE'?1:d.state==='CANCELLED'?2:0;
  let day:string|null=d.due_date||dayOf(d.due_at);
  let instant:number|null=d.due_at?Date.parse(d.due_at):null;
  if(!closed&&sort==='next'){
   if(d.state==='WAITING'&&(d.follow_up_date||d.follow_up_at)){
    day=d.follow_up_date||dayOf(d.follow_up_at);instant=d.follow_up_at?Date.parse(d.follow_up_at):null;
   }else{
    const rule=taskRepeat(d.device_context);
    if(rule?.until&&day&&day<today&&['INBOX','READY','IN_PROGRESS'].includes(d.state)&&repeatMatchesDate(rule,today))day=today;
    const dates=[day,dayOf(d.planned_start_at),d.follow_up_date||dayOf(d.follow_up_at),dayOf(d.reminder_at)].filter(Boolean).sort();
    day=dates[0]||null;
    if(!day&&rule){
     const next=firstRepeatDate(rule,today);
     if(!rule.until||next<=rule.until)day=next;
    }
    const times=[d.due_at,d.planned_start_at,d.follow_up_at,d.reminder_at].filter(at=>at&&dayOf(at)===day).map(at=>Date.parse(at));
    instant=times.length?Math.min(...times):null;
   }
  }
  return {record,closed,day,instant,priority:[1,2,3].includes(d.priority)?d.priority:2,updated:stamped(record.updated_at),created:stamped(record.created_at)};
 });
 const nullable=<T extends string|number>(a:T|null,b:T|null)=>a===b?0:a===null?1:b===null?-1:a<b?-1:1;
 keys.sort((a,b)=>a.closed-b.closed||(a.closed?b.updated-a.updated:
  nullable(a.day,b.day)||nullable(a.instant,b.instant)||(!a.day&&!b.day?(a.priority-b.priority||b.updated-a.updated||b.created-a.created):0))
  ||b.record.id.localeCompare(a.record.id));
 return keys.map(k=>k.record);
}
type Call=(url:string,method?:string,body?:any,key?:string)=>Promise<any>;
export let activeSync:SyncClient|null=null;
let spaces:string[]=[];
let scheduler:ReturnType<typeof scheduleSync>|undefined;
let preparing:{client:SyncClient;ready:Promise<SyncClient>}|undefined;
export const requestSync=()=>scheduler?.request();
const changed=()=>window.dispatchEvent(new Event('mwb-sync-state'));
export async function prepareSync(actor:string,call:Call,readOnly=readOnlyView){
 if(readOnlyView||readOnly){stopSync();return null;}
 if(activeSync?.actor===actor)return preparing?.client===activeSync?preparing.ready:activeSync;
 stopSync();
 const client:SyncClient=new SyncClient(actor,call,changed,()=>{if(activeSync===client)requestSync();});
 activeSync=client;
 const ready=client.initialize().then(()=>client);
 preparing={client,ready};
 try{return await ready;}finally{if(preparing?.client===client)preparing=undefined;if(activeSync!==client)client.store?.close();}
}
export async function startSync(actor:string,authorized:string[],call:Call,readOnly=readOnlyView){
 const client=await prepareSync(actor,call,readOnly);
 if(!client||activeSync!==client||client.revoked)return client;
 const removed=spaces.filter(id=>!authorized.includes(id));spaces=authorized;
 if(removed.length)client.invalidateRequests();
 for(const id of removed)await client.store.forgetSpace(id);
 if(scheduler||activeSync!==client||client.revoked)return client;
 // Device registration has not changed any business data. The initial page
 // already loads its authorized view; pull/flush emit invalidation on changes.
 // Cold offline pages may have rendered before IndexedDB opened.
 if(!navigator.onLine)window.dispatchEvent(new Event('mwb-data-synced'));
 scheduler=scheduleSync(client,()=>spaces,changed);return client;
}
export function stopSync(){scheduler?.stop();scheduler=undefined;activeSync?.invalidateRequests();activeSync?.store?.close();activeSync=null;preparing=undefined;spaces=[];}
export async function rememberIdentity(user:any,authorized:any[],current=()=>true){const store=await OfflineStore.open('shell');try{if(!current())return;await store.set('client_meta','last',{user:{id:user.id,name:user.name,email:'',timezone:user.timezone,timezone_confirmed:user.timezone_confirmed,row_version:user.row_version},spaces:authorized.map(s=>({id:s.id,name:s.name,type:s.type,role:s.role,auth_epoch:s.auth_epoch}))});}finally{store.close();}}
export async function offlineIdentity(){if(navigator.onLine)return null;const store=await OfflineStore.open('shell');try{return await store.get<any>('client_meta','last')??null;}finally{store.close();}}
export async function rememberedActor(){const store=await OfflineStore.open('shell');try{return (await store.get<{user:{id:string}}>('client_meta','last'))?.user.id;}finally{store.close();}}
export async function forgetIdentity(){const store=await OfflineStore.open('shell');try{await store.wipe(true);}finally{store.close();}}
export async function clearSync(){if(activeSync)await activeSync.store.wipe(false,true);await forgetIdentity();stopSync();}
let revoking:Promise<void>|undefined;
export function revokeLocalDevice(actor?:string){
 if(revoking)return revoking;
 const client=activeSync;
 revoking=(async()=>{
  try{
   if(client)await client.clearRevokedData();
   else{
    const id=actor??await rememberedActor();
    if(id){const store=await OfflineStore.open(id);try{await store.wipe(true,true);}finally{store.close();}await nativeWipe();}
   }
  }finally{try{await forgetIdentity();}finally{if(activeSync===client)stopSync();revoking=undefined;}}
 })();
 return revoking;
}
function eligible(kind:string,payload:any,old?:SyncRecord){
 if(!cacheableOperation(payload??{},old))return false;
 if(!['NOTE','CAPTURE','TASK','EVENT_SERIES'].includes(kind))return false;
 const d=payload?.data??{},before=old?.data??{};
 if(kind==='TASK'&&(d.task_kind&&d.task_kind!=='STANDARD'||before.task_kind&&before.task_kind!=='STANDARD'||d.project_id||before.project_id||d.is_commitment||before.is_commitment||d.needs_decision||d.require_feedback||d.source_text))return false;
 if(kind==='EVENT_SERIES'&&(d.recurrence_rule?.frequency&&d.recurrence_rule.frequency!=='NONE'||before.recurrence_frequency&&before.recurrence_frequency!=='NONE'))return false;
 return true;
}
export async function offlineRequest(url:string,method:string,body:any,key:string,call:Call){
 const client=activeSync;if(client?.revoked)throw Error('DEVICE_REVOKED');if(!client?.store||url.startsWith('/api/v1/sync/')||url.startsWith('/api/v1/devices'))return {handled:false};
 const offline=!navigator.onLine||client.transportUnavailable;
 const path=url.split('?')[0],create=path.match(/^\/api\/v1\/workspaces\/([^/]+)\/(records|actions)$/),edit=path.match(/^\/api\/v1\/(?:workspaces\/[^/]+\/records|actions)\/([^/]+)$/);
 const transition=path.match(/^\/api\/v1\/actions\/([^/]+)\/transition$/);
 if(transition&&method==='POST'&&offline){const old=await client.store.get<SyncRecord>('cache_records',transition[1]);if(!old||!eligible('TASK',{},old))throw Error('需要联网完成');const payload={...body};delete payload.base_version;const result=await client.queue(old.workspace_id,'TASK',payload,old,'TRANSITION');return {handled:true,value:{...result,pending_sync:true}};}
 if((method==='POST'&&create)||(method==='PATCH'&&edit)){
  let old:SyncRecord|undefined;if(edit){old=await client.store.get('cache_records',edit[1]);if(!old&&!offline){try{old=await call('/api/v1/actions/'+edit[1]);}catch{/* Original route returns the authorized error. */}}}
  const kind=body?.kind??old?.record_kind??(create?.[2]==='records'?'NOTE':''),space=create?.[1]??old?.workspace_id;
  if(space&&eligible(kind,body,old)){
   const payload={...body,data:body.data??{}};delete payload.kind;delete payload.base_version;
   if(offline){const saved=await client.store.get<any>('client_meta','online:'+key);const identity={operation_id:key,entity_id:edit?.[1]??saved?.entity_id??crypto.randomUUID()};if(!saved)await client.store.set('client_meta','online:'+key,{entity_id:identity.entity_id});const result=await client.queue(space,kind,payload,old?{...old,row_version:body.base_version}:undefined,edit?'UPDATE':'CREATE',identity);return {handled:true,value:{...result,pending_sync:true}};}
   if(!client.device&&!await client.connect())throw Error('OFFLINE_DEVICE_REGISTRATION_REQUIRED');
   // Online edits also use the same idempotent server envelope. Their DTO is
   // read through the existing projection, preserving the accepted editors.
   // Hashing uses the same store module that is already needed above.
   const op:SyncOperation={operation_id:key,device_id:client.device,workspace_id:space,entity_type:kind,entity_id:edit?.[1]??crypto.randomUUID(),operation_type:edit?'UPDATE':'CREATE',base_version:edit?body.base_version:null,payload,payload_hash:''};
   // Keep the client entity identity stable across retry of the same operation.
   const saved=await client.store.get<any>('client_meta','online:'+key);if(saved)op.entity_id=saved.entity_id;else await client.store.set('client_meta','online:'+key,{entity_id:op.entity_id});
   op.payload_hash=await clientOperationHash(op);
   let response;try{response=await call('/api/v1/sync/push','POST',{device_id:client.device,operations:[op]},key);}catch(error){const data=(error as any).data;if(data?.results?.[0]?.error==='ONLINE_REQUIRED')return {handled:false};if(data?.results?.[0]?.conflict){const pending:PendingOperation={operation:op,state:'CONFLICT',created_at:Date.now()};await client.store.conflict(pending,data.results[0].conflict);changed();throw Error('VERSION_CONFLICT');}throw error;}
   const result=response.results[0];if(!['APPLIED','DUPLICATE'].includes(result.status))throw Error(result.error??'SYNC_WRITE_FAILED');
   return {handled:true,value:await call('/api/v1/actions/'+result.entity_id)};
  }
  if(offline)throw Error('需要联网完成');
 }
 if(offline){
  if(method!=='GET'){if(path.endsWith('/open'))return {handled:true,value:{offline:true}};throw Error('需要联网完成');}
  const cached=(await client.store.all<SyncRecord>('cache_records')).filter(row=>spaces.includes(row.workspace_id)&&safeCacheRecord(row));
  if(edit){const found=cached.find(r=>r.id===edit[1]);if(!found)throw Error('需要联网完成');return {handled:true,value:found};}
  if(path==='/api/v1/actions'||path==='/api/v1/notes'){
   const p=new URL(url,location.origin).searchParams;if(p.get('state')==='trash')throw Error('需要联网查看回收站');
   if([...p.keys()].some(k=>!['space','kind','q','sort','filter','limit','cursor','state','status','task_kind'].includes(k))||p.get('cursor')||p.get('state')&&!['active','trash'].includes(p.get('state')!))throw Error('需要联网完成此筛选');
   let rows=cached.filter(r=>(!p.get('space')||r.workspace_id===p.get('space'))&&(!p.get('kind')||r.record_kind===p.get('kind'))&&(path!=='/api/v1/notes'||r.record_kind==='NOTE'));
   const q=(p.get('q')??'').toLocaleLowerCase();rows=rows.filter(r=>(r.title+' '+r.content).toLocaleLowerCase().includes(q));
   if(p.get('status'))rows=rows.filter(r=>(r.data.state??r.data.status)===p.get('status'));if(p.get('task_kind'))rows=rows.filter(r=>r.data.task_kind===p.get('task_kind'));
   const filter=p.get('filter');if(filter==='mine')rows=rows.filter(r=>r.created_by===client.actor);else if(filter==='shared')rows=rows.filter(r=>r.created_by!==client.actor);else if(filter==='private')rows=rows.filter(r=>r.visibility==='OWNER_ONLY');else if(filter&&filter!=='all')throw Error('需要联网完成此筛选');
   const sort=p.get('sort')??'updated';if(!['updated','created','title','next'].includes(sort)&&!(sort==='due'&&p.get('kind')==='TASK'))throw Error('需要联网完成此排序');
   if((sort==='next'||sort==='due')&&p.get('kind')==='TASK'){
    const zone=(await offlineIdentity())?.user.timezone??'Asia/Shanghai';
    rows=sortCachedTasks(rows,sort,zone,DateTime.now().setZone(zone).toISODate()!);
   }else rows.sort((a,b)=>(sort==='title'?(a.title<b.title?-1:a.title>b.title?1:0):sort==='created'?(b.created_at??'').localeCompare(a.created_at??''):(b.updated_at??'').localeCompare(a.updated_at??''))||b.id.localeCompare(a.id));
   return {handled:true,value:{items:rows,total:rows.length,has_more:false,next_cursor:null,offline_cache_only:true}};
  }
  if(path==='/api/v1/notes/recent')return {handled:true,value:{items:[]}};
  throw Error('需要联网完成');
 }
 return {handled:false};
}
