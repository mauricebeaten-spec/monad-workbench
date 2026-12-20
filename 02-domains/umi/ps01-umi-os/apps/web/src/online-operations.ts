import {activeSync} from './offline-runtime';import {canonicalJson} from './offline-store';
type Call=(url:string,method?:string,body?:any,key?:string,headers?:Record<string,string>)=>Promise<any>;
export async function onlineRecordRequest(url:string,method:string,body:any,key:string,call:Call){
 if(!['POST','PATCH'].includes(method)||!activeSync?.device)return {handled:false};
 if(url==='/api/v1/notes/batch'&&method==='POST'){
  if(!navigator.onLine||activeSync.transportUnavailable)throw Error('需要联网完成');
  const hex=async(v:unknown)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(v))))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const operations=[];for(const item of body.items){const seed=await hex({batch:key,id:item.id}),id=seed.slice(0,8)+'-'+seed.slice(8,12)+'-4'+seed.slice(13,16)+'-8'+seed.slice(17,20)+'-'+seed.slice(20,32);
   const op={operation_id:id,device_id:activeSync.device,workspace_id:item.workspace_id,entity_type:'NOTE',entity_id:item.id,operation_type:'POST:/api/v1/notes/batch',base_version:item.base_version,payload_hash:''};
   op.payload_hash=await hex({workspace_id:op.workspace_id,entity_type:op.entity_type,entity_id:op.entity_id,operation_type:op.operation_type,base_version:op.base_version,payload:{base_version:item.base_version,action:body.action}});operations.push(op);
  }return {handled:true,value:await call(url,method,{...body,sync_operations:operations},key)};
 }

 const create=url.match(/^\/api\/v1\/workspaces\/([^/]+)\/(records|actions|specialties)$/),existing=url.match(/^\/api\/v1\/(?:actions|specialties|workspaces\/[^/]+\/records)\/([^/]+)(?:\/(transition|process|archive|focus|trash|restore|series-change|handoffs|commands\/[a-z-]+))?$/);
 if(!create&&!existing)return {handled:false};if(!navigator.onLine||activeSync.transportUnavailable)throw Error('需要联网完成');
 const old=existing?await call('/api/v1/actions/'+existing[1]+(url.endsWith('/restore')?'?state=trash':'')):null;
 const saved=await activeSync.store.get<any>('client_meta','online:'+key),entity=old?.id??saved?.entity_id??crypto.randomUUID();if(!saved)await activeSync.store.set('client_meta','online:'+key,{entity_id:entity});
 const op={operation_id:key,device_id:activeSync.device,workspace_id:old?.workspace_id??create![1],entity_type:old?.record_kind??body.kind??'NOTE',entity_id:entity,operation_type:method+':'+url,base_version:body?.base_version??null,payload_hash:''};
 const digest=canonicalJson({workspace_id:op.workspace_id,entity_type:op.entity_type,entity_id:op.entity_id,operation_type:op.operation_type,base_version:op.base_version,payload:body});op.payload_hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(digest)))].map(x=>x.toString(16).padStart(2,'0')).join('');
 const header=btoa(JSON.stringify(op)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
 const result=await call(url,method,body,key,{'X-MWB-Operation':header});if(!result.sync_result)throw Error('ONLINE_OPERATION_NOT_ACKNOWLEDGED');
 return {handled:true,value:await call('/api/v1/actions/'+result.sync_result.entity_id+(url.endsWith('/trash')||body?.action==='trash'?'?state=trash':''))};
}
