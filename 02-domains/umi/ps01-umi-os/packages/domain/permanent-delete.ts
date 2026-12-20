import {createHash,randomUUID} from 'node:crypto';
import type pg from 'pg';
import {transaction} from './database';
import {AppError,payloadHash} from './security';
import {type JournalAccess,type JournalEvent,purgeStartupGuard} from './purge-journal';
import {lifecycleKinds} from './note-lifecycle';
import {confirmTrashDocument,documentLifecycleJoin,documentRevision,documentTrashed} from './document-lifecycle';
import type {DocumentStore} from './document-store';
export type PurgeScope={mode:'single'|'selected'|'scope';space?:string;q?:string;ids?:string[]};
type Item={id:string;workspace_id:string;row_version:number;record_kind?:string;auth_epoch?:number;dependency_of?:string;dependency_version?:number;risk?:string;source_version?:number};
type Session={actor:string;session:string};
type DocumentUpload={object_id:string;size_bytes:number;sha256:string};
export class PermanentDelete{
 // Internal test harness may kill its isolated child process at durable boundaries.
 // No HTTP/config/environment switch exposes fault injection in the application.
 constructor(readonly pool:pg.Pool,readonly journal:JournalAccess,
             readonly checkpoint?:(point:string,item:Item)=>void|Promise<void>,readonly trashedOnly=false,
             private readonly documents?:Pick<DocumentStore,'removeConfirmedTrashUpload'>){}
 async preview(who:Session,input:PurgeScope){
  return transaction(this.pool,who.actor,async c=>{
   const params:unknown[]=[who.actor,lifecycleKinds];let where="created_by=$1 AND record_kind=ANY($2::text[]) AND trashed_at IS NOT NULL AND deleted_at IS NULL AND quarantined_at IS NULL";
   if(input.space){params.push(input.space);where+=` AND workspace_id=$${params.length}`;}
   if(input.q){params.push('%'+input.q.replace(/[\\%_]/g,'\\$&')+'%');where+=` AND (title ILIKE $${params.length} ESCAPE '\\' OR content ILIKE $${params.length} ESCAPE '\\')`;}
   if(input.mode!=='scope'){if(!input.ids?.length||input.ids.length>50||(input.mode==='single'&&input.ids.length!==1))throw new AppError(400,'INVALID_REQUEST');params.push(input.ids);where+=` AND id=ANY($${params.length}::uuid[])`;}
   const rows=(await c.query(`SELECT id,workspace_id,row_version,record_kind,title,visibility,(SELECT auth_epoch FROM app.memberships m WHERE m.workspace_id=records.workspace_id AND m.user_id=app.actor()) auth_epoch FROM app.records WHERE ${where} ORDER BY workspace_id,id`,params)).rows;
   if(this.documents){
    const values:unknown[]=[who.actor];
    const bind=(value:unknown)=>{values.push(value);return '$'+values.length;};
    const conditions=['d.owner_id=$1',documentTrashed];
    if(input.space)conditions.push(`d.workspace_id=${bind(input.space)}::uuid`);
    if(input.q)conditions.push(`u.filename ILIKE ${bind('%'+input.q.replace(/[\\%_]/g,'\\$&')+'%')} ESCAPE '\\'`);
    if(input.mode!=='scope')conditions.push(`d.id=ANY(${bind(input.ids)}::uuid[])`);
    const documents=(await c.query(`
        SELECT d.id,d.workspace_id,${documentRevision} AS row_version,d.latest AS source_version,
               'DOCUMENT' AS record_kind,u.filename AS title,'OWNER_ONLY' AS visibility,m.auth_epoch
        FROM app.document_files d
        JOIN app.document_versions v ON (v.workspace_id,v.document_id,v.owner_id,v.version_no)=(d.workspace_id,d.id,d.owner_id,d.latest)
        JOIN app.document_uploads u ON u.id=v.id AND u.completed
        JOIN app.memberships m ON m.workspace_id=d.workspace_id AND m.user_id=d.owner_id AND m.status='ACTIVE'
        ${documentLifecycleJoin} WHERE ${conditions.join(' AND ')}`,values)).rows;
    rows.push(...documents);
   }
   if(!rows.length)throw new AppError(409,'PURGE_EMPTY');
   if(input.mode!=='scope'&&rows.length!==new Set(input.ids).size)throw new AppError(404,'NOT_FOUND');
   const fixed=new Map(rows.map(row=>[row.id,row]));
   if(fixed.size!==rows.length)throw new AppError(409,'PURGE_SCOPE_CHANGED');
   for(const series of [...fixed.values()].filter(row=>row.record_kind==='EVENT_SERIES')){
    // Freeze descendants with their own versions. Never regenerate the series
    // or silently discover more deletion candidates during execute/retry.
    const children=(await c.query(`SELECT r.id,r.workspace_id,r.row_version,r.record_kind,r.title,r.visibility,$4::integer auth_epoch
     FROM app.event_occurrences e JOIN app.records r ON r.workspace_id=e.workspace_id AND r.id=e.id
     WHERE e.workspace_id=$1 AND e.series_id=$2 AND r.created_by=$3 AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
       AND (NOT $5::boolean OR r.trashed_at IS NOT NULL) ORDER BY r.id`,[series.workspace_id,series.id,who.actor,series.auth_epoch,this.trashedOnly])).rows;
    for(const child of children)fixed.set(child.id,{...child,dependency_of:series.id,dependency_version:series.row_version});
   }
   const candidates=[...fixed.values()].sort((a,b)=>Number(a.record_kind==='EVENT_SERIES')-Number(b.record_kind==='EVENT_SERIES')||a.workspace_id.localeCompare(b.workspace_id)||a.id.localeCompare(b.id));
   for(const candidate of candidates){if(candidate.record_kind==='DOCUMENT')continue;const risk=(await c.query('SELECT app.p03_purge_risk($1,$2) risk',[candidate.workspace_id,candidate.id])).rows[0].risk;if(risk!=='NONE')candidate.risk=risk;}
   const id=randomUUID(),expires=new Date(Date.now()+300000),manifest=candidates.map(({id,workspace_id,row_version,auth_epoch,record_kind,dependency_of,dependency_version,risk,source_version})=>({id,workspace_id,row_version,auth_epoch,record_kind,...(dependency_of?{dependency_of,dependency_version}:{}),...(risk?{risk}:{}),...(source_version!==undefined?{source_version}:{})}));
   await c.query('INSERT INTO app.purge_previews(id,actor,session_hash,context_hash,mode,manifest,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,who.actor,payloadHash(who.session),payloadHash(input),input.mode,JSON.stringify(manifest),expires]);
   // Keep the accepted NOTE-only DTO exact. Typed entries label their identity
   // and the safe project behavior without disclosing other creators' tasks.
   const items=candidates.map(row=>{const item={...row};if(item.record_kind==='NOTE')delete item.record_kind;if(item.record_kind==='PROJECT')item.deletion_effect='KEEP_TASKS_UNLINK_PROJECT';return item;});
   return {preview_id:id,candidate_count:candidates.length,expires_at:expires,items};
  });
 }
 async execute(who:Session,id:string,input:PurgeScope,key:string,confirmation:string,riskConfirmation?:string){
  // PostgreSQL session lock serializes journal writers, across API processes too.
  const lock=await this.pool.connect();
  try{
   await lock.query("SELECT pg_advisory_lock(hashtextextended('mwb-purge-journal',0))");
   await purgeStartupGuard(this.pool,this.journal);
   const preview=await transaction(this.pool,who.actor,async c=>{
    const p=(await c.query('SELECT * FROM app.purge_previews WHERE id=$1 FOR UPDATE',[id])).rows[0];
    if(!p||p.session_hash!==payloadHash(who.session))throw new AppError(404,'NOT_FOUND');
    if(p.cancelled_at)throw new AppError(409,'PURGE_PREVIEW_CANCELLED');
    if(p.context_hash!==payloadHash(input))throw new AppError(409,'PURGE_SCOPE_CHANGED');
    if(p.operation_key&&p.operation_key!==key)throw new AppError(409,'IDEMPOTENCY_CONFLICT');
    if(!p.operation_key&&new Date(p.expires_at).getTime()<Date.now())throw new AppError(409,'PURGE_PREVIEW_EXPIRED');
    if(confirmation!==(p.mode==='single'?'CONFIRM':'删除'))throw new AppError(400,'PURGE_CONFIRMATION_REQUIRED');
    if(p.manifest.some((item:Item)=>item.risk?.startsWith('HIGH_'))&&riskConfirmation!=='高风险删除')throw new AppError(400,'PURGE_HIGH_RISK_CONFIRMATION_REQUIRED');
    if(riskConfirmation==='高风险删除')await c.query('UPDATE app.purge_previews SET high_risk_ack=true WHERE id=$1',[id]);
    await c.query('UPDATE app.purge_previews SET operation_key=$2 WHERE id=$1',[id,key]);return p;
   });
   const manifest=preview.manifest as Item[];
   if(this.documents&&manifest.some(item=>item.record_kind==='DOCUMENT'))
    return await this.executeDocumentBatch(who,id,manifest);
   for(const item of preview.manifest as Item[]){
    const done=await transaction(this.pool,who.actor,c=>c.query('SELECT 1 FROM app.purge_results WHERE preview_id=$1 AND record_id=$2',[id,item.id]));if(done.rowCount)continue;
    const event={operation:id,record:item.id,space:item.workspace_id,actor:who.actor};
    await this.checkpoint?.('before-journal',item);
    let seq:number|undefined;
    try{seq=await this.appendJournalEvent({kind:'INTENT',...event});}
    catch(error){
     if(error instanceof Error&&['JOURNAL_BYTE_BUDGET','JOURNAL_ENTRY_BUDGET'].includes(error.message))
      return {...await this.result(who,id),journal_limit:true};
     throw error;
    }
    let status='FAILED';
    try{status=await transaction(this.pool,who.actor,async c=>{
     if(seq!==undefined)await c.query('UPDATE public.mwb_purge_anchor SET journal_seq=$1 WHERE singleton',[seq]);
     const session=await c.query('SELECT id FROM authn.session WHERE id=$1 AND "userId"=$2 AND "expiresAt">now() FOR SHARE',[who.session,who.actor]);
     const user=await c.query('SELECT id FROM authn."user" WHERE id=$1 AND quarantined_at IS NULL FOR SHARE',[who.actor]);
     let result='SKIPPED';
     if(session.rowCount&&user.rowCount){const r=await c.query('SELECT app.purge_record($1,$2,$3,$4) ok',[item.workspace_id,item.id,item.row_version,id]);if(r.rows[0].ok)result='DELETED';}
     await c.query('INSERT INTO app.purge_results(preview_id,record_id,workspace_id,actor,status) VALUES($1,$2,$3,$4,$5)',[id,item.id,item.workspace_id,who.actor,result]);await this.checkpoint?.('before-commit',item);return result;
    });}catch{
     // A transaction error rolls back every content mutation. Store a no-content
     // failure receipt. If even that cannot commit, leave INTENT unresolved and stop.
     await transaction(this.pool,who.actor,c=>c.query("INSERT INTO app.purge_results(preview_id,record_id,workspace_id,actor,status) VALUES($1,$2,$3,$4,'FAILED')",[id,item.id,item.workspace_id,who.actor]));
    }
    await this.checkpoint?.('after-commit',item);
    await this.finishJournalEvent({...event,status});
    await this.checkpoint?.('after-result',item);
   }
   return await this.result(who,id);
  }finally{try{await lock.query("SELECT pg_advisory_unlock(hashtextextended('mwb-purge-journal',0))");}finally{lock.release();}}
 }
 private async appendJournalEvent(event:JournalEvent){
  if(!this.journal.compact)return this.journal.append(event);
  if(!this.journal.appendCompact)throw Error('JOURNAL_COMPACT_REQUIRED');
  await this.journal.appendCompact(event);
 }
 private async finishJournalEvent(event:Omit<JournalEvent,'kind'>){
  const end=await this.appendJournalEvent({kind:'RESULT',...event});
  if(end!==undefined)await this.pool.query('UPDATE public.mwb_purge_anchor SET journal_seq=$1 WHERE singleton',[end]);
 }
 private async executeDocumentBatch(who:Session,preview:string,manifest:Item[]){
  const before=await this.result(who,preview);
  if(before.pending===0)return before;
  if(before.pending!==manifest.length)throw Error('DOCUMENT_PURGE_INCOMPLETE_RECEIPT');
  // Both journal formats bind one confirmation to the same authorized set.
  const members=manifest.map(item=>`${item.record_kind==='DOCUMENT'?'D':'R'}:${item.workspace_id}:${item.id}`).sort();
  const digest=createHash('sha256').update(`trash-confirmation/v2/${preview}/${who.actor}\n${members.join('\n')}`).digest('hex');
  const record=`${digest.slice(0,8)}-${digest.slice(8,12)}-${digest.slice(12,16)}-${digest.slice(16,20)}-${digest.slice(20,32)}`;
  if(manifest.some(item=>item.id===record))throw Error('DOCUMENT_PURGE_GROUP_ID_COLLISION');
  const event={operation:preview,record,space:manifest[0].workspace_id,actor:who.actor};
  await this.checkpoint?.('before-journal',manifest[0]);
  let seq:number|undefined;
  try{seq=await this.appendJournalEvent({kind:'INTENT',...event});}
  catch(error){
   if(error instanceof Error&&['JOURNAL_BYTE_BUDGET','JOURNAL_ENTRY_BUDGET'].includes(error.message))
    return {...before,journal_limit:true};
   throw error;
  }
  let work:string[];
  try{
   work=await transaction(this.pool,who.actor,async c=>{
    if(seq!==undefined)await c.query('UPDATE public.mwb_purge_anchor SET journal_seq=$1 WHERE singleton',[seq]);
    const session=await c.query(`SELECT s.id FROM authn.session s JOIN authn."user" u ON u.id=s."userId"
        WHERE s.id=$1 AND u.id=$2 AND s."expiresAt">now() AND u.quarantined_at IS NULL FOR SHARE OF s,u`,
      [who.session,who.actor]);
    if(!session.rowCount)throw new AppError(409,'PURGE_SCOPE_CHANGED');
    const receipts:string[]=[];
    for(const item of manifest){
     if(item.record_kind==='DOCUMENT'){
      if(item.source_version===undefined||item.auth_epoch===undefined)throw new AppError(409,'PURGE_SCOPE_CHANGED');
      const receipt=await confirmTrashDocument(c,item.workspace_id,item.id,item.source_version,item.row_version,
        item.auth_epoch,preview,who.session);
      if(!receipt)throw new AppError(409,'PURGE_SCOPE_CHANGED');
      receipts.push(receipt);
     }else{
      const result=await c.query('SELECT app.purge_record($1,$2,$3,$4) ok',
         [item.workspace_id,item.id,item.row_version,preview]);
      if(!result?.rows[0]?.ok)throw new AppError(409,'PURGE_SCOPE_CHANGED');
     }
    }
    await this.checkpoint?.('before-commit',manifest[0]);
    return receipts;
   });
  }catch(error){
   const status=error instanceof AppError&&error.code==='PURGE_SCOPE_CHANGED'?'SKIPPED':'FAILED';
   await transaction(this.pool,who.actor,c=>this.writeBatchPurgeResults(c,who,preview,manifest,status));
   await this.finishJournalEvent({...event,status});
   return await this.result(who,preview);
  }
  // Metadata and individual recovery events are committed. Keep INTENT open
  // until every file has been durably erased and the whole group verifies.
  await this.checkpoint?.('after-commit',manifest[0]);
  for(const receipt of work)await this.finishDocument(who,receipt);
  await transaction(this.pool,who.actor,async c=>{
   // While the pair is open, check just the immutable per-item receipts.
   const proof=await c.query<{ok:boolean}>(this.journal.compact
    ?'SELECT app.purge_content_applied($1,$2) ok':'SELECT app.purge_restore_applied($1,$2) ok',[record,preview]);
   if(proof.rows[0]?.ok!==true)throw Error('DOCUMENT_PURGE_RESTORE_PROOF_MISSING');
   await this.writeBatchPurgeResults(c,who,preview,manifest,'DELETED');
  });
  await this.finishJournalEvent({...event,status:'DELETED'});
  await this.checkpoint?.('after-result',manifest[0]);
  return await this.result(who,preview);
 }
 private writeBatchPurgeResults(c:pg.PoolClient,who:Session,preview:string,manifest:Item[],status:string){
  return c.query(`INSERT INTO app.purge_results(preview_id,record_id,workspace_id,actor,status)
      SELECT $1,id,space,$4,$5 FROM unnest($2::uuid[],$3::uuid[]) AS member(id,space)`,
    [preview,manifest.map(item=>item.id),manifest.map(item=>item.workspace_id),who.actor,status]);
 }
 private async finishDocument(who:Session,receipt:string){
  const store=this.documents;
  if(!store)throw Error('DOCUMENT_STORE_UNAVAILABLE');
  const removeOne=()=>transaction(this.pool,who.actor,async c=>{
   const {rows:[file]}=await c.query<DocumentUpload>('SELECT * FROM app.next_data_deletion_file($1)',[receipt]);
   if(!file)return false;
   await store.removeConfirmedTrashUpload(file.object_id,{size_bytes:file.size_bytes,sha256:file.sha256});
   await c.query('SELECT app.finish_data_deletion_file($1,$2)',[receipt,file.object_id]);
   return true;
  });
  while(await removeOne()) { /* Each acknowledged file is durably absent. */ }
 }
 async cancel(who:Session,id:string){return transaction(this.pool,who.actor,async c=>{
  const r=await c.query('UPDATE app.purge_previews SET cancelled_at=now() WHERE id=$1 AND session_hash=$2 AND operation_key IS NULL RETURNING id',[id,payloadHash(who.session)]);
  if(!r.rowCount)throw new AppError(409,'PURGE_PREVIEW_UNAVAILABLE');return {cancelled:true};
 });}
 async result(who:Session,id:string){
  return transaction(this.pool,who.actor,async c=>{
   const p=(await c.query('SELECT session_hash,manifest FROM app.purge_previews WHERE id=$1',[id])).rows[0];
   if(!p||p.session_hash!==payloadHash(who.session))throw new AppError(404,'NOT_FOUND');
   const r=await c.query('SELECT status,count(*)::integer count FROM app.purge_results WHERE preview_id=$1 GROUP BY status',[id]);
   const counts=Object.fromEntries(r.rows.map(x=>[x.status,x.count]));
   // Only aggregate status survives revocation. Item IDs require current scope
   // authorization, with no historical title/body or revoked workspace name.
   const items=(await c.query('SELECT record_id AS id,status FROM app.purge_results WHERE preview_id=$1 AND app.member(workspace_id) ORDER BY record_id',[id])).rows;
   return {operation_id:id,total:p.manifest.length,deleted:counts.DELETED||0,skipped:counts.SKIPPED||0,failed:counts.FAILED||0,pending:p.manifest.length-r.rows.reduce((n,r)=>n+r.count,0),items};
  });
 }
}
