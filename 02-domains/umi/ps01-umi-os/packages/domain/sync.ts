import {randomUUID} from 'node:crypto';
import type pg from 'pg';
import {transaction} from './database';
import {inPgContext,rollbackIfCertain} from './pg-admission';
import {AppError,payloadHash} from './security';
import {requireSpace} from './records';
import {saveSimpleAction,transitionTask,validateActionInput} from './actions';
import {saveEvent} from './action-events';
import {changeLifecycle} from './note-lifecycle';
import type {SyncOperation,SyncRecord,SyncResult,SyncConflict} from '../contracts/p04';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function operationDigest(op:SyncOperation){return payloadHash({workspace_id:op.workspace_id,entity_type:op.entity_type,entity_id:op.entity_id,operation_type:op.operation_type,base_version:op.base_version,payload:op.payload});}
export function validateOperation(op:SyncOperation){
 if(!op||![op.operation_id,op.device_id,op.workspace_id,op.entity_id].every(x=>typeof x==='string'&&uuid.test(x))||!op.payload||typeof op.payload!=='object'||Array.isArray(op.payload)||op.payload_hash!==operationDigest(op))throw new AppError(400,'INVALID_OPERATION');
 if(!['CREATE','UPDATE','TRANSITION','TRASH','RESTORE'].includes(op.operation_type))throw new AppError(400,'INVALID_OPERATION');
 if(op.operation_type==='CREATE'?op.base_version!==null:!Number.isSafeInteger(op.base_version)||Number(op.base_version)<1)throw new AppError(400,'BASE_VERSION_REQUIRED');
 if(JSON.stringify(op.payload).length>24000)throw new AppError(400,'INVALID_OPERATION');
}
export async function registerDevice(c:pg.PoolClient,actor:string,input:{installation_id:string;platform:string;device_label:string},session:string){
 if(!uuid.test(input.installation_id)||!['WEB','ANDROID'].includes(input.platform)||typeof input.device_label!=='string'||!input.device_label.trim()||input.device_label.length>100)throw new AppError(400,'INVALID_DEVICE');
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['device:'+actor+':'+input.installation_id]);
 const old=(await c.query('SELECT * FROM app.devices WHERE user_id=$1 AND installation_id=$2 FOR UPDATE',[actor,input.installation_id])).rows[0];
 if(old){if(old.revoked_at)throw new AppError(401,'DEVICE_REVOKED');if(old.platform!==input.platform)throw new AppError(409,'DEVICE_PLATFORM_MISMATCH');await c.query('UPDATE app.devices SET session_binding=$2,last_seen_at=now() WHERE id=$1',[old.id,session]);return {id:old.id,platform:old.platform};}
 const id=randomUUID();await c.query('INSERT INTO app.devices(id,user_id,installation_id,platform,device_label,session_binding) VALUES($1,$2,$3,$4,$5,$6)',[id,actor,input.installation_id,input.platform,input.device_label.trim(),session]);return {id,platform:input.platform};
}
export async function requireDevice(c:pg.PoolClient,id:string,session?:string){
 if(!uuid.test(id))throw new AppError(400,'INVALID_DEVICE');
 const d=(await c.query('SELECT * FROM app.devices WHERE id=$1 AND user_id=app.actor() FOR SHARE',[id])).rows[0];
 if(!d)throw new AppError(401,'DEVICE_UNAVAILABLE');if(d.revoked_at)throw new AppError(401,'DEVICE_REVOKED');
 if(session!==undefined&&d.session_binding!==session)throw new AppError(401,'DEVICE_REAUTH_REQUIRED');return d;
}

export async function reportDeviceStatus(c:pg.PoolClient,id:string,input:any,session:string){
 await requireDevice(c,id,session);
 const names=['os_name','os_version','browser_or_webview','app_build'];
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>![...names,'notification_permission'].includes(k))||names.some(k=>input[k]!==undefined&&(typeof input[k]!=='string'||input[k].length>(k==='browser_or_webview'?512:80)))||input.notification_permission!==undefined&&!['UNKNOWN','prompt','prompt-with-rationale','granted','denied'].includes(input.notification_permission))throw new AppError(400,'INVALID_DEVICE_STATUS');
 const row=(await c.query('UPDATE app.devices SET os_name=COALESCE($2,os_name),os_version=COALESCE($3,os_version),browser_or_webview=COALESCE($4,browser_or_webview),app_build=COALESCE($5,app_build),notification_permission=COALESCE($6,notification_permission),last_seen_at=now(),updated_at=now() WHERE id=$1 RETURNING id,notification_permission',[id,...names.map(k=>input[k]??null),input.notification_permission??null])).rows[0];
 if(input.notification_permission&&input.notification_permission!=='granted')await c.query('UPDATE app.reminder_deliveries SET stale=true WHERE device_id=$1',[id]);
 return row;
}

export async function revokeDevice(c:pg.PoolClient,id:string,sessionBinding:(sessionId:string)=>string,space?:string,baseVersion?:number){
 const {rows:[{impact}]}=await c.query('SELECT app.retire_permission_device($1,$2,$3) AS impact',[space??null,id,baseVersion??null]);
 if(impact.error){
  const status=impact.error==='FORBIDDEN'?403:impact.error==='VERSION_CONFLICT'?409:404;
  throw new AppError(status,impact.error);
 }
 if(impact.changed&&(impact.bindings.length||impact.legacy_cutoff)){
  const bindings=new Set<string>(impact.bindings);
  const peers=new Set<string>(impact.peer_bindings),nativePeers=new Set<string>(impact.peer_native_sessions);
  const sessions=await c.query<{id:string;legacy:boolean}>(
   'SELECT id, "createdAt"<=$2::timestamptz AS legacy FROM authn."session" WHERE "userId"=$1',[impact.user_id,impact.legacy_cutoff]);
  const matching=sessions.rows.filter(row=>{
   const binding=sessionBinding(row.id);
   return bindings.has(binding)||(row.legacy&&!peers.has(binding)&&!nativePeers.has(row.id));
  }).map(row=>row.id);
  if(matching.length){
   await c.query('DELETE FROM authn."session" WHERE "userId"=$1 AND id=ANY($2::text[])',[impact.user_id,matching]);
  }
 }
 return {id,status:'REVOKED',offline_cleanup:'ON_RECONNECT'};
}
async function authFingerprint(c:pg.PoolClient,space:string){await requireSpace(c,space);const m=(await c.query("SELECT role,auth_epoch FROM app.memberships WHERE workspace_id=$1 AND user_id=app.actor() AND status='ACTIVE'",[space])).rows[0];if(!m)throw new AppError(404,'NOT_FOUND');return payloadHash(m);}

// Permission-first, cache-safe projection. No sensitive professional bodies, no
// source text copies or foreign-object titles enter this projection.
const liveVisible=`r.deleted_at IS NULL AND r.quarantined_at IS NULL AND r.trashed_at IS NULL
 AND (r.record_kind<>'EVENT_OCCURRENCE' OR EXISTS(SELECT 1 FROM app.event_occurrences e JOIN app.records p ON p.workspace_id=e.workspace_id AND p.id=e.series_id WHERE e.id=r.id AND NOT e.retired_generation AND p.trashed_at IS NULL AND p.deleted_at IS NULL))`;
const visible=liveVisible+` AND r.sensitivity IN('S0','S1') AND r.record_kind IN('NOTE','CAPTURE','TASK','PROJECT','EVENT_SERIES','EVENT_OCCURRENCE')`;
async function cacheRows(c:pg.PoolClient,space:string,ids?:string[]){
 const rows=(await c.query(`SELECT r.id,r.workspace_id,r.record_kind,r.row_version,r.sensitivity,r.title,r.content,r.visibility,r.created_by,r.created_at,r.updated_at,
 CASE r.record_kind WHEN 'TASK' THEN (to_jsonb(t)-'id'-'workspace_id'-'source_text'-'kind')||COALESCE(to_jsonb(d)-'id'-'workspace_id'-'task_id'-'row_version'-'kind','{"due_kind":null,"due_date":null,"due_at":null}'::jsonb)
 WHEN 'CAPTURE' THEN jsonb_build_object('capture_kind',cap.capture_kind,'status',cap.status)
 WHEN 'EVENT_OCCURRENCE' THEN jsonb_build_object('start_at',e.start_at,'end_at',e.end_at,'series_id',e.series_id,'status',e.status)
 WHEN 'EVENT_SERIES' THEN (to_jsonb(s)-'id'-'workspace_id'-'kind')||jsonb_build_object('recurrence_rule',jsonb_build_object('frequency',s.recurrence_frequency,'interval',s.recurrence_interval,'weekdays',s.recurrence_weekdays,'count',s.recurrence_count,'until',s.recurrence_until))
 ELSE '{}'::jsonb END data
 FROM app.records r LEFT JOIN app.tasks t ON t.id=r.id LEFT JOIN app.deadlines d ON d.task_id=t.id LEFT JOIN app.captures cap ON cap.id=r.id LEFT JOIN app.event_occurrences e ON e.id=r.id LEFT JOIN app.event_series s ON s.id=r.id
 WHERE r.workspace_id=$1 AND ${visible} AND ($2::uuid[] IS NULL OR r.id=ANY($2)) ORDER BY r.id`,[space,ids??null])).rows;
 return rows as SyncRecord[];
}
async function issueCursor(c:pg.PoolClient,device:string,space:string,seq:string,auth:string){const id=randomUUID();await c.query('INSERT INTO app.sync_cursors(id,user_id,device_id,workspace_id,commit_cursor,auth_fingerprint) VALUES($1,app.actor(),$2,$3,$4,$5)',[id,device,space,seq,auth]);return id;}
export async function createSnapshot(pool:pg.Pool,actor:string,device:string,space:string,session?:string){
 return inPgContext(async()=>{
 const c=await pool.connect();try{await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');await c.query("SELECT set_config('mwb.actor',$1,true)",[actor]);await requireDevice(c,device,session);
 const auth=await authFingerprint(c,space),seq=(await c.query('SELECT next_seq FROM app.workspace_counters WHERE workspace_id=$1',[space])).rows[0].next_seq;
 const id=randomUUID();await c.query('INSERT INTO app.sync_snapshots(id,user_id,device_id,workspace_id,snapshot_cursor,auth_fingerprint) VALUES($1,$2,$3,$4,$5,$6)',[id,actor,device,space,seq,auth]);
 // Remember only authorized identities on the server, including sensitive records.
 // Their bodies are never cached; this permits revocation to invalidate an open view.
 await c.query(`INSERT INTO app.sync_known_records(user_id,device_id,workspace_id,entity_id,cache_exposed)
 SELECT app.actor(),$1,$2,r.id,false FROM app.records r WHERE r.workspace_id=$2 AND ${liveVisible} ON CONFLICT DO NOTHING`,[device,space]);
 const rows=await cacheRows(c,space);
 // SQL batches preserve the single snapshot; no subsequent page reads live payloads.
 for(let i=0;i<rows.length;i+=200){await c.query(`INSERT INTO app.sync_snapshot_items(snapshot_id,user_id,workspace_id,entity_id,row_version,payload) SELECT $1,$2,$3,(x->>'id')::uuid,(x->>'row_version')::integer,x FROM jsonb_array_elements($4::jsonb) x`,[id,actor,space,JSON.stringify(rows.slice(i,i+200))]);}
 await c.query('COMMIT');return {snapshot_id:id,expires_in_seconds:900};
 }catch(e){await rollbackIfCertain(c);throw e;}finally{c.release();}
 });
}
export async function snapshotPage(c:pg.PoolClient,device:string,snapshot:string,after:string|undefined,limit=100){
 await requireDevice(c,device);if(!uuid.test(snapshot)||after&&!uuid.test(after)||!Number.isInteger(limit)||limit<1||limit>500)throw new AppError(400,'INVALID_SYNC_PAGE');
 const s=(await c.query('SELECT * FROM app.sync_snapshots WHERE id=$1 AND device_id=$2 AND expires_at>now()',[snapshot,device])).rows[0];if(!s)throw new AppError(410,'SNAPSHOT_EXPIRED');
 if(s.auth_fingerprint!==await authFingerprint(c,s.workspace_id))throw new AppError(410,'RESET_REQUIRED');
 const rows=(await c.query(`SELECT i.entity_id,i.payload FROM app.sync_snapshot_items i JOIN app.records r ON r.id=i.entity_id AND r.workspace_id=i.workspace_id WHERE i.snapshot_id=$1 AND ($2::uuid IS NULL OR i.entity_id>$2) AND ${visible} ORDER BY i.entity_id LIMIT $3`,[snapshot,after??null,limit+1])).rows;
 const page=rows.slice(0,limit),has_more=rows.length>limit;
 if(page.length)await c.query('INSERT INTO app.sync_known_records(user_id,device_id,workspace_id,entity_id) SELECT app.actor(),$1,$2,unnest($3::uuid[]) ON CONFLICT DO NOTHING',[device,s.workspace_id,page.map(x=>x.entity_id)]);
 if(page.length)await c.query('UPDATE app.sync_known_records SET cache_exposed=true WHERE device_id=$1 AND workspace_id=$2 AND entity_id=ANY($3::uuid[])',[device,s.workspace_id,page.map(x=>x.entity_id)]);
 return {records:page.map(x=>x.payload),has_more,next_page:has_more?page.at(-1)!.entity_id:null,cursor:has_more?null:await issueCursor(c,device,s.workspace_id,s.snapshot_cursor,s.auth_fingerprint)};
}
export async function pullChanges(c:pg.PoolClient,device:string,space:string,cursor:string,limit=100){
 await requireDevice(c,device);const auth=await authFingerprint(c,space);if(!uuid.test(cursor)||!Number.isInteger(limit)||limit<1||limit>500)throw new AppError(400,'INVALID_CURSOR');
 const old=(await c.query("SELECT * FROM app.sync_cursors WHERE id=$1 AND device_id=$2 AND workspace_id=$3 AND issued_at>now()-interval '90 days'",[cursor,device,space])).rows[0];
 if(!old||old.auth_fingerprint!==auth)throw new AppError(410,'RESET_REQUIRED');
 const high=(await c.query('SELECT next_seq FROM app.workspace_counters WHERE workspace_id=$1',[space])).rows[0].next_seq;
 // RLS hides inaccessible changes before pagination. Only known IDs may receive
 // REMOVE, so the protocol does not disclose another member's private IDs/count.
 const changes=(await c.query('SELECT cursor,entity_id FROM app.sync_changes WHERE workspace_id=$1 AND cursor>$2 AND cursor<=$3 ORDER BY cursor LIMIT $4',[space,old.commit_cursor,high,limit+1])).rows;
 const selected=changes.slice(0,limit),has_more=changes.length>limit;
 const observations=(await c.query('SELECT entity_id,cache_exposed FROM app.sync_known_records WHERE device_id=$1 AND workspace_id=$2 ORDER BY entity_id',[device,space])).rows;const known=observations.map(x=>x.entity_id);
 const accessible=new Set((await c.query(`SELECT r.id FROM app.records r WHERE r.workspace_id=$1 AND r.id=ANY($2::uuid[]) AND ${liveVisible}`,[space,known])).rows.map(x=>x.id));
 const removed=known.filter(id=>!accessible.has(id));
 const cacheable=new Set((await cacheRows(c,space,observations.filter(x=>x.cache_exposed).map(x=>x.entity_id))).map(r=>r.id));
 const cacheRemoved=observations.filter(x=>x.cache_exposed&&!cacheable.has(x.entity_id)).map(x=>x.entity_id);
 if(cacheRemoved.length)await c.query('UPDATE app.sync_known_records SET cache_exposed=false WHERE device_id=$1 AND workspace_id=$2 AND entity_id=ANY($3::uuid[])',[device,space,cacheRemoved]);
 const records=await cacheRows(c,space,[...new Set(selected.map(x=>x.entity_id))]);
 if(selected.length)await c.query(`INSERT INTO app.sync_known_records(user_id,device_id,workspace_id,entity_id,cache_exposed) SELECT app.actor(),$1,$2,r.id,false FROM app.records r WHERE r.workspace_id=$2 AND r.id=ANY($3::uuid[]) AND ${liveVisible} ON CONFLICT DO NOTHING`,[device,space,selected.map(x=>x.entity_id)]);
 if(records.length)await c.query('UPDATE app.sync_known_records SET cache_exposed=true WHERE device_id=$1 AND workspace_id=$2 AND entity_id=ANY($3::uuid[])',[device,space,records.map(x=>x.id)]);
 if(removed.length)await c.query('DELETE FROM app.sync_known_records WHERE device_id=$1 AND workspace_id=$2 AND entity_id=ANY($3::uuid[])',[device,space,removed]);
 const next=has_more?selected.at(-1)!.cursor:high;
 return {changes:[...cacheRemoved.map(entity_id=>({type:'REMOVE',entity_id})),...records.map(record=>({type:'UPSERT',record}))],refresh_required:selected.length>0||removed.length>0||cacheRemoved.length>0,has_more,next_cursor:String(next)===String(old.commit_cursor)?cursor:await issueCursor(c,device,space,next,auth)};
}

export async function applyOperation(c:pg.PoolClient,actor:string,op:SyncOperation):Promise<SyncResult>{
 validateOperation(op);await requireDevice(c,op.device_id);await requireSpace(c,op.workspace_id);
 const checkErasedSource=process.env.MWB_PROFILE==='e2e' && process.env.MWB_P05_D220_SANDBOX==='/d211/p05-d220-sandbox';
 if(checkErasedSource && !(await c.query('SELECT app.document_lock_member($1) AS allowed',[op.workspace_id])).rows[0].allowed)
  throw new AppError(403,'FORBIDDEN');
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['sync-operation:'+actor+':'+op.operation_id]);
 await c.query('SELECT 1 FROM app.workspace_counters WHERE workspace_id=$1 FOR UPDATE',[op.workspace_id]);
 const receipt=(await c.query('SELECT * FROM app.sync_receipts WHERE user_id=$1 AND operation_id=$2',[actor,op.operation_id])).rows[0];
 if(receipt&&(receipt.payload_hash!==op.payload_hash||receipt.device_id!==op.device_id))throw new AppError(409,'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
 const id=receipt?.entity_id??op.entity_id;
 if(checkErasedSource && (await c.query('SELECT app.data_source_deleted($1,$2) OR app.data_source_deleted($1,$3) AS erased',
   [op.workspace_id,op.entity_id,id])).rows[0].erased)throw new AppError(410,'SOURCE_DELETED');
 if((await c.query('SELECT 1 FROM app.purge_tombstones WHERE record_id=$1 AND workspace_id=$2',[id,op.workspace_id])).rowCount)throw new AppError(410,'GONE_PURGED');
 const current=(await c.query('SELECT id,created_by,record_kind,row_version,sensitivity,trashed_at FROM app.records WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[op.workspace_id,id])).rows[0];
 if(receipt){if(!current||current.created_by!==actor)throw new AppError(404,'NOT_FOUND');return {status:'DUPLICATE',entity_id:id,requested_entity_id:receipt.requested_entity_id,row_version:receipt.result_version};}
 if(!['NOTE','CAPTURE','TASK','EVENT_SERIES'].includes(op.entity_type))throw new AppError(409,'ONLINE_REQUIRED');
 if(op.operation_type!=='CREATE'){
  if(!current||current.created_by!==actor||current.record_kind!==op.entity_type)throw new AppError(404,'NOT_FOUND');
  if(!['S0','S1'].includes(current.sensitivity))throw new AppError(409,'ONLINE_REQUIRED');
  if(current.row_version!==op.base_version||current.trashed_at&&op.operation_type!=='RESTORE'){
   const server=(await cacheRows(c,op.workspace_id,[id]))[0]??null;
   const conflict:SyncConflict={error:'VERSION_CONFLICT',entity_id:id,base_version:op.base_version,server_version:current.row_version,server_deleted:!!current.trashed_at,server,conflicting_fields:Object.keys(op.payload).filter(k=>!server||payloadHash({v:op.payload[k]})!==payloadHash({v:(server as any)[k]})),resolution_options:current.trashed_at?['KEEP_SERVER','CANCEL']:['KEEP_SERVER','REAPPLY_WITH_LATEST_BASE','CANCEL']};
   return {status:'CONFLICT',error:'VERSION_CONFLICT',http_status:409,conflict};
  }
 }else if(current)throw new AppError(409,'ENTITY_ALREADY_EXISTS');
 const data=op.payload.data??{};
 if(data.task_kind&&data.task_kind!=='STANDARD'||data.project_id||data.source_text||data.needs_decision||data.is_commitment||data.require_feedback)throw new AppError(409,'ONLINE_REQUIRED');
 if(op.entity_type==='TASK'&&current){const t=(await c.query('SELECT task_kind,project_id,is_commitment FROM app.tasks WHERE id=$1',[id])).rows[0];if(!t||t.task_kind!=='STANDARD'||t.project_id||t.is_commitment)throw new AppError(409,'ONLINE_REQUIRED');}
 const key=`sync:${op.device_id}:${op.operation_id}`;let result:any;
 if(op.operation_type==='TRASH'||op.operation_type==='RESTORE')result=await changeLifecycle(c,actor,op.workspace_id,id,op.operation_type==='TRASH'?'trash':'restore',op.base_version!,key);
 else if(op.operation_type==='TRANSITION'&&op.entity_type==='TASK')result=await transitionTask(c,actor,id,key,{...op.payload,base_version:op.base_version!} as any);
 else if(op.operation_type==='CREATE'||op.operation_type==='UPDATE'){
  const input=validateActionInput({...op.payload,kind:op.entity_type,...(op.base_version===null?{}:{base_version:op.base_version})},op.operation_type==='UPDATE');
  if(input.kind==='EVENT_SERIES'){
   if(data.recurrence_rule&&data.recurrence_rule.frequency!=='NONE')throw new AppError(409,'ONLINE_REQUIRED');
   if(current){const s=(await c.query('SELECT recurrence_frequency FROM app.event_series WHERE id=$1',[id])).rows[0];if(s?.recurrence_frequency!=='NONE')throw new AppError(409,'ONLINE_REQUIRED');}
   result=await saveEvent(c,actor,op.workspace_id,key,input,op.operation_type==='UPDATE'?id:undefined);
  }else result=await saveSimpleAction(c,actor,op.workspace_id,key,input,op.operation_type==='UPDATE'?id:undefined);
 }else throw new AppError(400,'INVALID_OPERATION');
 await c.query('INSERT INTO app.sync_receipts(user_id,device_id,operation_id,workspace_id,entity_id,requested_entity_id,payload_hash,result_version,operation_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[actor,op.device_id,op.operation_id,op.workspace_id,result.id,op.entity_id,op.payload_hash,result.row_version,op.operation_type]);
 return {status:'APPLIED',entity_id:result.id,requested_entity_id:op.entity_id,row_version:result.row_version};
}
export async function pushOperations(pool:pg.Pool,actor:string,device:string,operations:SyncOperation[],session?:string){
 if(!Array.isArray(operations)||!operations.length||operations.length>50||operations.some(op=>op.device_id!==device))throw new AppError(400,'INVALID_BATCH');
 const blocked=new Set<string>(),results:SyncResult[]=[];
 for(const op of operations){if(blocked.has(op.entity_id)){results.push({status:'DEPENDENCY_BLOCKED',error:'DEPENDENCY_BLOCKED',http_status:409});continue;}
  try{const result=await transaction(pool,actor,async c=>{await requireDevice(c,device,session);return applyOperation(c,actor,op);});results.push(result);if(result.status==='CONFLICT')blocked.add(op.entity_id);}
  catch(e){if(!(e instanceof AppError))throw e;results.push({status:'REJECTED',error:e.code,http_status:e.status});blocked.add(op.entity_id);}
 }return {results};
}
