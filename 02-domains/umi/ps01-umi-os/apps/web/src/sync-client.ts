import {OfflineStore,cacheableOperation,clientOperationHash,type PendingOperation} from './offline-store';
import type {SyncOperation,SyncRecord,SyncConflict} from '../../../packages/contracts/p04';
import {nativeAndroid,deviceRuntimeMetadata,nativeIdentity,nativeWipe,reconcileNative} from './native-device';
type Call=(url:string,method?:string,body?:unknown,key?:string)=>Promise<any>;
export class SyncClient{
 store!:OfflineStore;device='';online=false;transportUnavailable=false;running=false;invalidated=false;
 revoked=false;
 private generation=0;
 private connection?:Promise<boolean>;
 private cleanup?:Promise<void>;
 constructor(readonly actor:string,readonly call:Call,readonly changed:()=>void,readonly queued?:()=>void){}
 async initialize(){this.store=await OfflineStore.open(this.actor);if(this.revoked)return;let meta=await this.store.get<any>('client_meta','device');if(this.revoked)return;if(!meta){meta=nativeAndroid()?await nativeIdentity():{installation_id:crypto.randomUUID()};await this.store.set('client_meta','device',meta);}if(this.revoked)return;this.device=meta.device_id??'';await this.connect();}
 invalidateRequests(){this.generation++;this.connection=undefined;}
 disconnected(){this.invalidateRequests();this.online=false;this.transportUnavailable=true;}
 private current(generation:number){return !this.revoked&&generation===this.generation;}
 async connect(){
  if(this.revoked||navigator.onLine===false)return false;
  if(this.connection)return this.connection;
  const generation=this.generation;
  const check=this.register(generation);this.connection=check;
  try{return await check;}finally{if(this.connection===check)this.connection=undefined;}
 }
 private async register(generation:number){
  try{
   const meta=await this.store.get<any>('client_meta','device');
   if(this.revoked||generation!==this.generation)return false;
   const d=await this.call('/api/v1/devices','POST',{installation_id:meta.installation_id,platform:nativeAndroid()?'ANDROID':'WEB',device_label:nativeAndroid()?'Android 合成验收设备':'此浏览器',metadata:deviceRuntimeMetadata()});
   if(this.revoked||generation!==this.generation)return false;
   await this.store.set('client_meta','device',{...meta,device_id:d.id});
   if(this.revoked||generation!==this.generation)return false;
   this.device=d.id;this.online=true;this.transportUnavailable=false;return true;
  }catch(error){
   if(generation!==this.generation)return false;
   this.online=false;
   if(this.isRevoked(error))await this.revoke();
   return false;
  }
 }
 private isRevoked(error:unknown){return error instanceof Error&&(['DEVICE_REVOKED','DEVICE_REAUTH_REQUIRED'].includes(error.message)||Boolean(this.device)&&error.message==='UNAUTHENTICATED');}
 clearRevokedData(){
  this.revoked=true;this.device='';this.disconnected();
  if(!this.cleanup)this.cleanup=(async()=>{const store=this.store??await OfflineStore.open(this.actor);try{await store.wipe(true,true);if(nativeAndroid())await nativeWipe();}finally{if(store!==this.store)store.close();}})();
  return this.cleanup;
 }
 async revoke(){const notify=!this.revoked;try{await this.clearRevokedData();}finally{if(notify)window.dispatchEvent(new Event('mwb-device-revoked'));}}
 async snapshots(spaces:string[]){const generation=this.generation;for(let i=0;i<spaces.length;i+=5){if(!this.current(generation))return;const {results}=await this.call('/api/v1/sync/snapshots-batch','POST',{device_id:this.device,workspace_ids:spaces.slice(i,i+5)});
  for(const first of results){if(!this.current(generation))return;const space=first.workspace_id;if(first.error){if(['NOT_FOUND','FORBIDDEN'].includes(first.error)){await this.store.forgetSpace(space);continue;}throw Error(first.error);}
   await this.store.beginSnapshot(space);let p=first;for(;;){if(!this.current(generation))return;await this.store.stage(p.records,space);if(!this.current(generation))return;if(!p.has_more){await this.store.finishSnapshot(space,p.cursor);break;}p=await this.call(`/api/v1/sync/snapshots/${first.snapshot_id}?device_id=${this.device}&limit=500&after=${p.next_page}`);}
  }
 }}
 async snapshot(space:string){return this.snapshots([space]);}
 async pull(space:string){const generation=this.generation,state=await this.store.get<any>('sync_state',space);if(!this.current(generation))return;if(!state)return this.snapshot(space);try{let more=true,cursor=state.cursor;while(more&&this.current(generation)){const p=await this.call(`/api/v1/sync/pull?device_id=${this.device}&workspace_id=${space}&cursor=${cursor}&limit=500`);if(!this.current(generation))return;await this.store.apply(space,p.changes,p.next_cursor);if(p.refresh_required||p.changes.length)this.invalidated=true;more=p.has_more;cursor=p.next_cursor;}}catch(error){if(!this.current(generation))return;if(/RESET_REQUIRED/.test(String(error))){await this.snapshot(space);this.invalidated=true;}else throw error;}}
 async pullAll(spaces:string[]){
  const generation=this.generation,pending:{workspace_id:string;cursor:string}[]=[],missing:string[]=[];
  for(const space of spaces){const state=await this.store.get<any>('sync_state',space);if(state)pending.push({workspace_id:space,cursor:state.cursor});else missing.push(space);}
  if(missing.length&&this.current(generation))await this.snapshots(missing);
  while(pending.length&&this.current(generation)){const batch=pending.splice(0,5),result=await this.call('/api/v1/sync/pull-batch','POST',{device_id:this.device,scopes:batch});
   for(const p of result.results){if(!this.current(generation))return;if(p.error){if(p.error==='RESET_REQUIRED'){await this.snapshot(p.workspace_id);this.invalidated=true;}else if(['NOT_FOUND','FORBIDDEN'].includes(p.error))await this.store.forgetSpace(p.workspace_id);else throw Error(p.error);continue;}
    await this.store.apply(p.workspace_id,p.changes,p.next_cursor);if(p.refresh_required||p.changes.length)this.invalidated=true;if(p.has_more)pending.push({workspace_id:p.workspace_id,cursor:p.next_cursor});
   }
  }
 }
 async queue(space:string,kind:string,payload:Record<string,any>,old?:SyncRecord,operationType:SyncOperation['operation_type']=old?'UPDATE':'CREATE',identity?:{operation_id:string;entity_id:string}){
  if(this.revoked)throw Error('DEVICE_REVOKED');
  if(!this.device)throw Error('OFFLINE_DEVICE_REGISTRATION_REQUIRED');
  if(!cacheableOperation(payload,old)||!['NOTE','CAPTURE','TASK','EVENT_SERIES'].includes(kind))throw Error('ONLINE_REQUIRED');
  const operation:SyncOperation={operation_id:identity?.operation_id??crypto.randomUUID(),device_id:this.device,workspace_id:space,entity_type:kind,entity_id:identity?.entity_id??old?.id??crypto.randomUUID(),operation_type:operationType,base_version:old?.row_version??null,payload,payload_hash:''};operation.payload_hash=await clientOperationHash(operation);
  const optimistic:SyncRecord={id:operation.entity_id,workspace_id:space,record_kind:kind,row_version:old?.row_version??0,sensitivity:payload.sensitivity??old?.sensitivity??'S1',title:payload.title??old?.title??'',content:payload.content??old?.content??'',visibility:payload.visibility??old?.visibility??'OWNER_ONLY',data:{...old?.data,...payload.data},created_by:old?.created_by??this.actor,created_at:old?.created_at??new Date().toISOString(),updated_at:new Date().toISOString()};
  if(operationType==='TRANSITION')optimistic.data.state=payload.state;
  if(this.revoked)throw Error('DEVICE_REVOKED');await this.store.queue(operation,optimistic);this.queued?.();this.changed();return optimistic;
 }
 async flush(){const generation=this.generation,pending=(await this.store.all<PendingOperation>('outbox_operations')).sort((a,b)=>a.created_at-b.created_at),blocked=new Set<string>();
  for(let index=0;index<pending.length;index++){if(!this.current(generation))return;const item=pending[index],op=item.operation;if(blocked.has(op.entity_id)||['CONFLICT','FAILED'].includes(item.state)){blocked.add(op.entity_id);continue;}
   await this.store.set('outbox_operations',op.operation_id,{...item,state:'SENDING'});
   if(!this.current(generation))return;
   let response;try{response=await this.call('/api/v1/sync/push','POST',{device_id:this.device,operations:[op]},op.operation_id);}catch(e){response=(e as any).data;if(!response?.results)throw e;}
   if(!this.current(generation))return;
   const result=response.results[0];if(['APPLIED','DUPLICATE'].includes(result.status)){
    await this.store.receipt(item,result);
    // Only never-sent dependants can be remapped. A sent operation is retried
    // byte-for-byte; do not silently change its hash after an ambiguous response.
    for(const later of pending.slice(index+1).filter(p=>p.operation.entity_id===op.entity_id&&p.state==='PENDING')){later.operation.entity_id=result.entity_id;later.operation.base_version=result.row_version;later.operation.payload_hash=await clientOperationHash(later.operation);if(!this.current(generation))return;await this.store.set('outbox_operations',later.operation.operation_id,{...later});}
   }else{blocked.add(op.entity_id);if(result.conflict)await this.store.conflict(item,result.conflict);else await this.store.set('outbox_operations',op.operation_id,{...item,state:'FAILED',error:result.error});}
  }
 }
 async hasPending(){return (await this.store.all<PendingOperation>('outbox_operations')).some(p=>!['FAILED','CONFLICT'].includes(p.state));}
 async sync(spaces:string[]){if(this.running||this.revoked)return;if(navigator.onLine===false){this.disconnected();return;}this.running=true;try{
  if((!this.device||!this.online)&&!await this.connect())return;
  const generation=this.generation;
  await this.pullAll(spaces);
  if(!this.current(generation))return;
  const hasPending=await this.hasPending();
  if(this.revoked||generation!==this.generation)return;
  if(hasPending){await this.flush();if(!this.current(generation))return;await this.pullAll(spaces);}if(!this.current(generation))return;this.online=true;this.transportUnavailable=false;
  if(nativeAndroid())await reconcileNative(this.call);
 }catch(e){this.online=false;if(this.isRevoked(e))await this.revoke();throw e;}finally{this.running=false;this.changed();if(!this.revoked&&this.invalidated&&navigator.onLine){this.invalidated=false;window.dispatchEvent(new Event('mwb-data-synced'));}}}
 async resolve(entry:{key:string;operation:SyncOperation;conflict:SyncConflict},action:'SERVER'|'REAPPLY'|'CANCEL'){
  if(action==='CANCEL')return;
  if(action==='SERVER'){await this.store.discardOperation(entry.key);await this.store.apply(entry.operation.workspace_id,entry.conflict.server?[{type:'UPSERT',record:entry.conflict.server}]:[{type:'REMOVE',entity_id:entry.operation.entity_id}],(await this.store.get<any>('sync_state',entry.operation.workspace_id))?.cursor??'');this.changed();return;}
  if(entry.conflict.server_deleted||!entry.conflict.server)throw Error('ONLINE_REQUIRED');
  const server=entry.conflict.server;await this.queue(entry.operation.workspace_id,entry.operation.entity_type,entry.operation.payload,server,entry.operation.operation_type);await this.store.discardOperation(entry.key);this.changed();
 }
}
