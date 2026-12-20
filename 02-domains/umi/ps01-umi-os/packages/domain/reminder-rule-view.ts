import type pg from 'pg';
import {AppError,payloadHash} from './security';

export const ruleStatuses=['PENDING','DUE','ACKNOWLEDGED','COMPLETED','CANCELLED'] as const;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function reminderId(value:unknown):string {
  if(typeof value!=='string'||!uuid.test(value))throw new AppError(400,'INVALID_REMINDER_ID');
  return value;
}

const visibleSource=`JOIN app.records r ON r.id=j.source_id AND r.workspace_id=j.workspace_id
  AND r.deleted_at IS NULL AND r.trashed_at IS NULL AND r.quarantined_at IS NULL`;
export function reminderTitleSql(personalTrial:boolean){
  return `CASE WHEN r.sensitivity IN (${personalTrial?"'S3'":"'S2','S3'"}) THEN '有一项敏感事项需要处理' ELSE r.title END`;
}
// pg maps timestamptz to a millisecond Date. Format persisted instants in SQL so callers
// see the same microseconds PostgreSQL compares when advancing the cursor.
const utc=(column:string)=>`to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const viewFields=(source='source')=>`id,workspace_id,source_id,anchor,${utc('absolute_at')} AS absolute_at,offset_minutes,
  enabled,importance,timezone,row_version,${utc('completed_at')} AS completed_at,channels,schedule_version,
  ${utc('created_at')} AS created_at,${utc('updated_at')} AS updated_at,${source} AS source,${utc('due_at')} AS due_at,status`;
const projection=`WITH rules AS (
  SELECT j.id,j.workspace_id,j.source_id,j.anchor,j.absolute_at,j.offset_minutes,j.enabled,j.importance,
         j.timezone,j.row_version,j.completed_at,j.channels,j.schedule_version,j.created_at,j.updated_at,
         r.sensitivity,${reminderTitleSql(true)} AS title,w.name AS space_name,
         jsonb_build_object('id',r.id,'title',r.title,'record_kind',r.record_kind,'content',r.content) AS source,
         timing.due_at,
         CASE WHEN occurrence.status IN ('DESIRED','QUEUED') THEN occurrence.id END AS occurrence_id,
         CASE WHEN j.completed_at IS NOT NULL THEN 'COMPLETED' WHEN NOT j.enabled THEN 'CANCELLED'
              WHEN occurrence.status='ACKNOWLEDGED' THEN 'ACKNOWLEDGED'
              WHEN occurrence.status='QUEUED' OR timing.due_at<=CURRENT_TIMESTAMP THEN 'DUE'
              ELSE 'PENDING' END AS status
    FROM app.reminder_rules j `+visibleSource+`
    JOIN app.workspaces w ON w.id=j.workspace_id AND app.member(w.id)
    CROSS JOIN LATERAL (SELECT app.reminder_anchor_time(j.source_id,j.anchor,j.absolute_at)-make_interval(mins=>j.offset_minutes) AS due_at) timing
    LEFT JOIN app.reminder_occurrences occurrence ON occurrence.rule_id=j.id
         AND occurrence.schedule_version=j.schedule_version AND occurrence.source_row_version=r.row_version
         AND j.resolved_rule_version=j.row_version AND occurrence.due_at=timing.due_at
   WHERE j.user_id=app.actor() AND ($1::uuid IS NULL OR j.id=$1) AND ($2::uuid IS NULL OR j.source_id=$2)
) `;
export async function reminderDetail(c:pg.PoolClient,id:string) {
  const {rows}=await c.query(projection+'SELECT '+viewFields()+' FROM rules',[reminderId(id),null]);
  if(!rows.length)throw new AppError(404,'NOT_FOUND');
  return rows[0];
}

type PageQuery={view?:string;status?:string;source_id?:string;limit?:number|string;cursor?:string};
type Cursor={date:string|null;id:string;status:string|null;source:string|null};
function parseCursor(encoded:string,status:string|null,source:string|null):Cursor {
  try {
    if(encoded.length>480||!/^[A-Za-z0-9_-]+$/.test(encoded))throw Error();
    const value=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
    if(!value||!uuid.test(value.id)||value.status!==status||value.source!==source)throw Error();
    if(value.date!==null){
      if(typeof value.date!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value.date))throw Error();
      const milli=value.date.slice(0,23)+'Z';
      if(new Date(milli).toISOString()!==milli)throw Error();
    }
    return value;
  }catch{throw new AppError(400,'INVALID_REMINDER_CURSOR');}
}
export async function reminderPage(c:pg.PoolClient,q:PageQuery) {
  const status=q.status??null,source=q.source_id===undefined?null:reminderId(q.source_id);
  const limit=Number(q.limit??20);
  if(!Number.isInteger(limit)||limit<1||limit>100||status!==null&&!ruleStatuses.some(s=>s===status))
    throw new AppError(400,'INVALID_REMINDER_PAGE');
  const desktop=q.view==='desktop';
  if(q.view!==undefined&&!desktop)throw new AppError(400,'INVALID_REMINDER_PAGE');
  const cursorStatus=desktop?'desktop/'+(status??''):status;
  const cursor=q.cursor===undefined?null:parseCursor(q.cursor,cursorStatus,source);
  const trial=process.env.MWB_DAILY_CORE_WRITES==='1';
  const listSource=trial?"CASE WHEN sensitivity='S3' THEN source||jsonb_build_object('title',title,'content','') ELSE source END":'source';
  const fields=desktop?`id,row_version,schedule_version,occurrence_id,${utc('due_at')} AS due_at${trial?',title,space_name':''}`:viewFields(listSource);
  const horizon=desktop?"status IN ('PENDING','DUE') AND due_at<=CURRENT_TIMESTAMP+interval '12 hours' AND":'';
  const {rows}=await c.query(projection+`SELECT ${fields}
    FROM rules WHERE ${horizon} ($3::text IS NULL OR status=$3) AND
      ($4::uuid IS NULL OR (due_at IS NULL AND ($5::timestamptz IS NOT NULL OR id>$4))
       OR (due_at,id)>($5::timestamptz,$4::uuid))
    ORDER BY rules.due_at ASC NULLS LAST,id ASC LIMIT $6`,[null,source,status,cursor?.id??null,cursor?.date??null,limit+1]);
  const last=rows[limit-1];
  const next_cursor=rows.length>limit?Buffer.from(JSON.stringify({date:last.due_at,id:last.id,status:cursorStatus,source})).toString('base64url'):null;
  return {items:rows.slice(0,limit),next_cursor,...(desktop?{view:'desktop'}:{})};
}

export async function completeReminder(c:pg.PoolClient,actor:string,id:string,key:string,base:number) {
  reminderId(id);
  if(!uuid.test(key)||!Number.isSafeInteger(base)||base<1)throw new AppError(400,'INVALID_REMINDER_COMPLETION');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor+':reminder:'+key]);
  const hash=payloadHash({operation:'complete',id,base_version:base});
  const rule=(await c.query(`SELECT j.id,j.row_version,j.enabled,${utc('j.completed_at')} AS completed_at FROM app.reminder_rules j `+visibleSource+
    ' WHERE j.id=$1 AND j.user_id=app.actor() FOR UPDATE OF j',[id])).rows[0];
  if(!rule)throw new AppError(404,'NOT_FOUND');
  const prior=(await c.query('SELECT payload_hash FROM app.reminder_operations WHERE user_id=$1 AND operation_id=$2',[actor,key])).rows[0];
  if(prior&&prior.payload_hash!==hash)throw new AppError(409,'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
  if(!rule.completed_at){
    if(rule.row_version!==base)throw new AppError(409,'VERSION_CONFLICT');
    if(!rule.enabled)throw new AppError(409,'REMINDER_CANCELLED');
    const done=(await c.query(`UPDATE app.reminder_rules SET enabled=false,completed_at=now(),updated_at=now(),
      row_version=row_version+1 WHERE id=$1 RETURNING ${utc('completed_at')} AS completed_at,row_version`,[id])).rows[0];
    Object.assign(rule,done);
    await c.query("UPDATE app.reminder_occurrences SET status='CANCELLED' WHERE rule_id=$1 AND status IN ('DESIRED','QUEUED')",[id]);
    await c.query(`UPDATE app.reminder_deliveries d SET stale=true WHERE d.user_id=$2 AND d.cancel_confirmed_at IS NULL
      AND EXISTS (SELECT FROM app.reminder_occurrences o WHERE o.id=d.occurrence_id AND o.rule_id=$1)`,[id,actor]);
    await c.query("INSERT INTO authn.audit_events(actor,action,object_id) VALUES($1,'REMINDER_RULE_COMPLETED',$2)",[actor,id]);
  }
  if(!prior)await c.query('INSERT INTO app.reminder_operations(user_id,operation_id,payload_hash,result_id,result_version) VALUES($1,$2,$3,$4,$5)',[actor,key,hash,id,rule.row_version]);
  return {id,row_version:rule.row_version,completed_at:rule.completed_at,status:'COMPLETED'};
}
