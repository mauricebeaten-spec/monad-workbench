import type pg from 'pg';
import {randomUUID} from 'node:crypto';
import {AppError,payloadHash} from './security';
import {fields,requireSpace} from './records';
import {p03Kinds} from '../contracts/p03';
export const lifecycleKinds=['NOTE','CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT',...p03Kinds] as const;
async function lifecycleEvidence(c:pg.PoolClient,actor:string,space:string,r:any,action:'trash'|'restore'){
 await c.query('INSERT INTO app.record_versions(workspace_id,record_id,row_version,title,content,actor) VALUES($1,$2,$3,$4,$5,$6)',[space,r.id,r.row_version,r.title,r.content,actor]);
 const seq=(await c.query('UPDATE app.workspace_counters SET next_seq=next_seq+1 WHERE workspace_id=$1 RETURNING next_seq',[space])).rows[0].next_seq;
 await c.query('INSERT INTO app.change_log(workspace_id,seq,record_id,row_version,visibility,tombstone) VALUES($1,$2,$3,$4,$5,$6)',[space,seq,r.id,r.row_version,r.visibility,action==='trash']);
 const event=r.record_kind+(action==='trash'?'_TRASHED':'_RESTORED');
 await c.query('INSERT INTO app.outbox(id,workspace_id,record_id,event,row_version) VALUES($1,$2,$3,$4,$5)',[randomUUID(),space,r.id,event,r.row_version]);
 await c.query('INSERT INTO authn.audit_events(actor,action,object_id) VALUES($1,$2,$3)',[actor,event,r.id]);
}
export async function changeLifecycle(c:pg.PoolClient,actor:string,space:string,id:string,action:'trash'|'restore',version:number,key:string){
 await requireSpace(c,space);
 const membership=await c.query('SELECT app.document_lock_member($1) allowed',[space]);
 if(!membership.rows[0].allowed)throw new AppError(404,'NOT_FOUND');
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${actor}:${key}`]);
 const parent=(await c.query(`SELECT r.trashed_at,(e.retired_generation OR e.original_start_local>=s.termination_before_local) retired_generation
  FROM app.event_occurrences e JOIN app.records r ON r.workspace_id=e.workspace_id AND r.id=e.series_id JOIN app.event_series s ON s.id=e.series_id
  WHERE e.workspace_id=$1 AND e.id=$2 FOR SHARE OF r`,[space,id])).rows[0];
 if(parent?.trashed_at&&action==='restore')throw new AppError(409,'SERIES_IN_TRASH');
 if(parent?.retired_generation&&action==='restore')throw new AppError(409,'OCCURRENCE_RETIRED');
 const old=(await c.query(`SELECT ${fields},trashed_at FROM app.records WHERE workspace_id=$1 AND id=$2 AND created_by=$3 AND record_kind=ANY($4::text[]) FOR UPDATE`,[space,id,actor,lifecycleKinds])).rows[0];
 if(!old||(old.record_kind==='EVENT_OCCURRENCE'&&!parent))throw new AppError(404,'NOT_FOUND');
 const hash=payloadHash({space,id,action,version}),cached=(await c.query('SELECT payload_hash,response FROM app.operations WHERE actor=$1 AND operation_id=$2',[actor,key])).rows[0];
 if(cached){if(cached.payload_hash!==hash)throw new AppError(409,'IDEMPOTENCY_CONFLICT');return {...cached.response,created_at:cached.response.created_at??old.created_at};}
 if(old.row_version!==version)throw new AppError(409,'VERSION_CONFLICT');
 if((action==='trash')===!!old.trashed_at)throw new AppError(409,old.record_kind==='NOTE'?'INVALID_NOTE_STATE':'INVALID_RECORD_STATE');
 const r=(await c.query(`UPDATE app.records SET trashed_at=${action==='trash'?'now()':'NULL'},trashed_by=${action==='trash'?'$3':'NULL'},visibility=${action==='restore'?"'OWNER_ONLY'":'visibility'},row_version=row_version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND created_by=$3 RETURNING ${fields},trashed_at`,[space,id,actor])).rows[0];
 await lifecycleEvidence(c,actor,space,r,action);
 await c.query('INSERT INTO app.operations(actor,operation_id,payload_hash,response,workspace_id) VALUES($1,$2,$3,$4,$5)',[actor,key,hash,JSON.stringify(r),space]);return r;
}
export type NoteQuery={space?:string;q?:string;state?:string;cursor?:string;sort?:string;filter?:string;limit?:string};
type NoteCursor={v:1|2;context:string;value:string;id:string;pinned?:boolean};
export function notePageQuery(q:NoteQuery,actor:string){
 const sort=q.sort==='newest'||!q.sort?'updated':q.sort,state=q.state||'active',filter=q.filter||'all';
 if(!['updated','created','title','oldest'].includes(sort)||!['active','trash'].includes(state)||!['all','mine','shared','private'].includes(filter))throw new AppError(400,'INVALID_REQUEST');
 const limit=q.limit===undefined?30:Number(q.limit);
 if(!Number.isInteger(limit)||limit<1||limit>50)throw new AppError(400,'INVALID_REQUEST');
 const context=payloadHash({actor,space:q.space||null,q:q.q||'',state,sort,filter});
 let cursor:NoteCursor|undefined;
 if(q.cursor){
  try{
   if(q.cursor.length>1600||!/^[-_A-Za-z0-9]+$/.test(q.cursor))throw new Error();
   cursor=JSON.parse(Buffer.from(q.cursor,'base64url').toString('utf8'));
   if(!cursor||!(cursor.v===1||cursor.v===2&&typeof cursor.pinned==='boolean')||cursor.context!==context||typeof cursor.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(cursor.id)||typeof cursor.value!=='string')throw new Error();
   if(sort==='title'){
    if(!cursor.value.length||cursor.value.includes('\0')||[...cursor.value].length>240)throw new Error();
   }else{
    if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$/.test(cursor.value)||cursor.value.startsWith('0000')||!Number.isFinite(Date.parse(cursor.value))||new Date(cursor.value).toISOString().slice(0,19)!==cursor.value.slice(0,19))throw new Error();
   }
  }catch{throw new AppError(400,'INVALID_CURSOR');}
 }
 return {sort,state,filter,limit,context,cursor};
}
export async function listNotes(c:pg.PoolClient,q:NoteQuery){
 if(q.space)await requireSpace(c,q.space);
 const actor=(await c.query('SELECT app.actor() actor')).rows[0].actor;
 const {sort,state,filter,limit,context,cursor}=notePageQuery(q,actor),trash=state==='trash';
 const col=sort==='title'?'title COLLATE "C"':sort==='created'?'created_at':trash?'trashed_at':'updated_at';
 const ascending=sort==='title'||sort==='oldest',dir=ascending?'ASC':'DESC',cmp=ascending?'>':'<',cast=sort==='title'?'text':'timestamptz';
 const value=sort==='title'?'title':`to_char(${col} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
 const predicates={all:'TRUE',mine:'created_by=app.actor()',shared:"created_by<>app.actor() AND visibility='WORKSPACE_MEMBERS'",private:"created_by=app.actor() AND visibility='OWNER_ONLY'"};
 const pinFirst=!trash&&cursor?.v!==1;
 const pinExpression="(title LIKE '📌 %')";
 const seek=`(${col},id) ${cmp} ($3::${cast}${sort==='title'?' COLLATE "C"':''},$4::uuid)`;
 const position=pinFirst?`(${pinExpression} < $6::boolean OR (${pinExpression} = $6::boolean AND ${seek}))`:seek;
 const args:unknown[]=[q.space||null,'%'+(q.q||'').replace(/[\\%_]/g,'\\$&')+'%',cursor?.value||null,cursor?.id||null,limit+1];
 if(pinFirst)args.push(cursor?.pinned??false);
 const rows=(await c.query(`SELECT ${fields},trashed_at,${value} page_value,${pinExpression} page_pinned FROM app.records
  WHERE record_kind='NOTE' AND deleted_at IS NULL AND quarantined_at IS NULL AND trashed_at IS ${trash?'NOT ':''}NULL
  ${trash?'AND created_by=app.actor()':''} AND ${predicates[filter as keyof typeof predicates]}
  AND ($1::uuid IS NULL OR workspace_id=$1) AND (title ILIKE $2 ESCAPE '\\' OR content ILIKE $2 ESCAPE '\\')
  AND ($3::${cast} IS NULL OR ${position})
  ORDER BY ${pinFirst?pinExpression+' DESC,':''}${col} ${dir},id ${dir} LIMIT $5`,args)).rows;
 const has_more=rows.length>limit,items=rows.slice(0,limit),last=items.at(-1);
 const next_cursor=has_more?Buffer.from(JSON.stringify({v:cursor?.v===1?1:2,context,value:last.page_value,id:last.id,...(cursor?.v===1?{}:{pinned:last.page_pinned})})).toString('base64url'):null;
 for(const row of items){delete row.page_value;delete row.page_pinned;}
 return {items,has_more,next_cursor};
}
export async function openNote(c:pg.PoolClient,actor:string,space:string,id:string,key:string){
 await requireSpace(c,space);
 const membership=await c.query("SELECT user_id FROM app.memberships WHERE workspace_id=$1 AND user_id=$2 AND status='ACTIVE'",[space,actor]);
 if(!membership.rowCount)throw new AppError(404,'NOT_FOUND');
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${actor}:${key}`]);
 const note=await c.query("SELECT id FROM app.records WHERE workspace_id=$1 AND id=$2 AND record_kind='NOTE' AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL",[space,id]);
 if(!note.rowCount)throw new AppError(404,'NOT_FOUND');
 const hash=payloadHash({action:'NOTE_OPENED',space,id});
 const cached=(await c.query('SELECT payload_hash,response FROM app.operations WHERE actor=$1 AND operation_id=$2',[actor,key])).rows[0];
 if(cached){if(cached.payload_hash!==hash)throw new AppError(409,'IDEMPOTENCY_CONFLICT');return cached.response;}
 const visit=(await c.query(`INSERT INTO app.note_visits(user_id,workspace_id,record_id,last_opened_at) VALUES($1,$2,$3,clock_timestamp())
  ON CONFLICT(user_id,workspace_id,record_id) DO UPDATE SET last_opened_at=GREATEST(app.note_visits.last_opened_at,EXCLUDED.last_opened_at)
  RETURNING record_id AS id,workspace_id,last_opened_at`,[actor,space,id])).rows[0];
 await c.query("INSERT INTO authn.audit_events(actor,action,object_id) VALUES($1,'NOTE_OPENED',$2)",[actor,id]);
 await c.query('INSERT INTO app.operations(actor,operation_id,payload_hash,response,workspace_id) VALUES($1,$2,$3,$4,$5)',[actor,key,hash,JSON.stringify(visit),space]);
 return visit;
}
export async function recentNotes(c:pg.PoolClient,q:{space?:string;limit?:string}){
 if(q.space)await requireSpace(c,q.space);
 const limit=q.limit===undefined?5:Number(q.limit);
 if(!Number.isInteger(limit)||limit<1||limit>5)throw new AppError(400,'INVALID_REQUEST');
 const projection=fields.split(',').map(field=>'r.'+field).join(',');
 const items=(await c.query(`SELECT ${projection},v.last_opened_at FROM app.note_visits v
  JOIN app.records r ON r.workspace_id=v.workspace_id AND r.id=v.record_id
  WHERE v.user_id=app.actor() AND ($1::uuid IS NULL OR v.workspace_id=$1)
  AND r.record_kind='NOTE' AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
  ORDER BY v.last_opened_at DESC,r.id DESC LIMIT $2`,[q.space||null,limit])).rows;
 return {items};
}
export async function noteSharing(c:pg.PoolClient,space:string,id:string){
 const r=(await c.query('SELECT app.note_shared_member_count($1,$2) AS shared_member_count',[space,id])).rows[0];
 if(r.shared_member_count===null)throw new AppError(404,'NOT_FOUND');
 return {id,workspace_id:space,shared_member_count:r.shared_member_count};
}
