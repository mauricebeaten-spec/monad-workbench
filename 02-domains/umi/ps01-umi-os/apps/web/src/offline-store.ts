import type {SyncChange,SyncOperation,SyncRecord,SyncConflict} from '../../../packages/contracts/p04';

export type PendingOperation={operation:SyncOperation;state:'PENDING'|'SENDING'|'CONFLICT'|'FAILED';created_at:number;error?:string};
export function canonicalJson(v:any):string{if(Array.isArray(v))return '['+v.map(canonicalJson).join(',')+']';if(v&&typeof v==='object')return '{'+Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>JSON.stringify(k)+':'+canonicalJson(v[k])).join(',')+'}';return JSON.stringify(v);}
export async function clientOperationHash(op:SyncOperation){const bytes=new TextEncoder().encode(canonicalJson({workspace_id:op.workspace_id,entity_type:op.entity_type,entity_id:op.entity_id,operation_type:op.operation_type,base_version:op.base_version,payload:op.payload}));return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');}
const stores=['cache_records','outbox_operations','sync_state','sync_conflicts','device_reminder_state','client_meta','snapshot_staging'] as const;
type StoreName=typeof stores[number];
const request=<T>(r:IDBRequest<T>)=>new Promise<T>((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
const finished=(tx:IDBTransaction)=>new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??new Error('LOCAL_TRANSACTION_ABORTED'));tx.onerror=()=>reject(tx.error);});
export function safeCacheRecord(row:SyncRecord){return ['S0','S1'].includes(row.sensitivity)&&['NOTE','CAPTURE','TASK','PROJECT','EVENT_SERIES','EVENT_OCCURRENCE'].includes(row.record_kind);}
export function cacheableOperation(payload:Record<string,any>,old?:SyncRecord){
 return (!old||safeCacheRecord(old))&&[payload.sensitivity,payload.data?.sensitivity].every(level=>level===undefined||level==='S0'||level==='S1');
}
export class OfflineStore{
 private constructor(readonly db:IDBDatabase){}
 static async open(actor:string){if(!/^[a-zA-Z0-9_-]{1,100}$/.test(actor))throw Error('INVALID_LOCAL_ACTOR');const r=indexedDB.open('mwb-p04-'+actor,1);r.onupgradeneeded=()=>{for(const name of stores)if(!r.result.objectStoreNames.contains(name))r.result.createObjectStore(name,{keyPath:name==='cache_records'||name==='snapshot_staging'?'id':'key'});};return new OfflineStore(await request(r));}
 async all<T>(name:StoreName){const tx=this.db.transaction(name,'readonly');return request<T[]>(tx.objectStore(name).getAll());}
 async get<T>(name:StoreName,key:string){const tx=this.db.transaction(name,'readonly');return request<T|undefined>(tx.objectStore(name).get(key));}
 async set(name:StoreName,key:string,value:Record<string,unknown>){const tx=this.db.transaction(name,'readwrite'),done=finished(tx);tx.objectStore(name).put({...value,key});await done;}
 async queue(operation:SyncOperation,optimistic:SyncRecord){
  if(!cacheableOperation(operation.payload,optimistic)||optimistic.record_kind==='PROJECT'||!['CREATE','UPDATE','TRANSITION','TRASH','RESTORE'].includes(operation.operation_type))throw Error('ONLINE_REQUIRED');
  const tx=this.db.transaction(['cache_records','outbox_operations'],'readwrite'),done=finished(tx);
  tx.objectStore('outbox_operations').add({key:operation.operation_id,operation,state:'PENDING',created_at:Date.now()});
  if(operation.operation_type==='TRASH')tx.objectStore('cache_records').delete(optimistic.id);else tx.objectStore('cache_records').put(optimistic);
  await done;
 }
 async apply(space:string,changes:SyncChange[],cursor:string){
  if(changes.some(change=>change.type==='UPSERT'&&(change.record.workspace_id!==space||!safeCacheRecord(change.record))))throw Error('UNSAFE_CACHE_RECORD');
  const tx=this.db.transaction(['cache_records','sync_state'],'readwrite'),done=finished(tx),cache=tx.objectStore('cache_records');
  for(const change of changes)if(change.type==='REMOVE')cache.delete(change.entity_id);else cache.put(change.record);
  tx.objectStore('sync_state').put({key:space,cursor});await done;
 }
 async stage(records:SyncRecord[],space:string){if(records.some(row=>row.workspace_id!==space||!safeCacheRecord(row)))throw Error('UNSAFE_CACHE_RECORD');const tx=this.db.transaction('snapshot_staging','readwrite'),done=finished(tx);for(const row of records)tx.objectStore('snapshot_staging').put(row);await done;}
 async beginSnapshot(space:string){const tx=this.db.transaction('snapshot_staging','readwrite'),done=finished(tx),store=tx.objectStore('snapshot_staging');store.openCursor().onsuccess=e=>{const cur=(e.target as IDBRequest<IDBCursorWithValue>).result;if(cur){if(cur.value.workspace_id===space)cur.delete();cur.continue();}};await done;}
 async finishSnapshot(space:string,cursor:string){
  // Pending outbox/conflicts are deliberately NOT in the clearing transaction.
  const tx=this.db.transaction(['cache_records','snapshot_staging','sync_state'],'readwrite'),done=finished(tx),cache=tx.objectStore('cache_records'),staging=tx.objectStore('snapshot_staging');
  const clear=cache.openCursor();clear.onsuccess=()=>{const cur=clear.result;if(cur){if(cur.value.workspace_id===space)cur.delete();cur.continue();}else{const copy=staging.openCursor();copy.onsuccess=()=>{const s=copy.result;if(s){if(s.value.workspace_id===space){cache.put(s.value);s.delete();}s.continue();}else tx.objectStore('sync_state').put({key:space,cursor});};}};await done;
 }
 async receipt(op:PendingOperation,result:{entity_id:string;row_version:number}){
  const tx=this.db.transaction(['cache_records','outbox_operations','sync_conflicts'],'readwrite'),done=finished(tx),cache=tx.objectStore('cache_records');
  tx.objectStore('outbox_operations').delete(op.operation.operation_id);tx.objectStore('sync_conflicts').delete(op.operation.operation_id);
  const old=cache.get(op.operation.entity_id);old.onsuccess=()=>{if(old.result){cache.delete(op.operation.entity_id);cache.put({...old.result,id:result.entity_id,row_version:result.row_version});}};await done;
 }
 async conflict(op:PendingOperation,conflict:SyncConflict){
  const server=conflict.server;
  if(!cacheableOperation(op.operation.payload,server??undefined)||server&&(server.workspace_id!==op.operation.workspace_id||server.id!==op.operation.entity_id))throw Error('UNSAFE_CACHE_RECORD');
  const tx=this.db.transaction(['outbox_operations','sync_conflicts'],'readwrite'),done=finished(tx);tx.objectStore('outbox_operations').put({...op,key:op.operation.operation_id,state:'CONFLICT'});tx.objectStore('sync_conflicts').put({key:op.operation.operation_id,operation:op.operation,conflict});await done;
 }
 async discardOperation(id:string){const tx=this.db.transaction(['outbox_operations','sync_conflicts'],'readwrite'),done=finished(tx);tx.objectStore('outbox_operations').delete(id);tx.objectStore('sync_conflicts').delete(id);await done;}
 async forgetSpace(space:string){
  const tx=this.db.transaction(['cache_records','snapshot_staging','sync_state','outbox_operations','sync_conflicts','device_reminder_state'],'readwrite'),done=finished(tx);
  for(const name of ['cache_records','snapshot_staging'] as const)tx.objectStore(name).openCursor().onsuccess=e=>{const cur=(e.target as IDBRequest<IDBCursorWithValue>).result;if(cur){if(cur.value.workspace_id===space)cur.delete();cur.continue();}};
  for(const name of ['outbox_operations','sync_conflicts'] as const)tx.objectStore(name).openCursor().onsuccess=e=>{const cur=(e.target as IDBRequest<IDBCursorWithValue>).result;if(cur){if(cur.value.operation.workspace_id===space)cur.delete();cur.continue();}};
  tx.objectStore('device_reminder_state').openCursor().onsuccess=e=>{const cur=(e.target as IDBRequest<IDBCursorWithValue>).result;if(cur){if(cur.value.workspace_id===space)cur.delete();cur.continue();}};
  tx.objectStore('sync_state').delete(space);await done;
 }
 async wipe(force=false,preserveInstallation=false){
  const tx=this.db.transaction([...stores],'readwrite'),done=finished(tx),meta=tx.objectStore('client_meta');
  const count=tx.objectStore('outbox_operations').count();
  let blocked=false;
  count.onsuccess=()=>{
   if(!force&&count.result){blocked=true;tx.abort();return;}
   const existing=preserveInstallation?meta.get('device'):null;
   for(const name of stores)tx.objectStore(name).clear();
   // Installation identity carries no session authority. Retaining it prevents
   // a revoked device from silently registering with a fresh identity on login.
   if(existing)existing.onsuccess=()=>{const id=existing.result?.installation_id;if(typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))meta.put({key:'device',installation_id:id});};
  };
  try{await done;}catch(error){if(blocked)throw Error('PENDING_OPERATIONS_REQUIRE_DECISION');throw error;}
 }
 close(){this.db.close();}
}
