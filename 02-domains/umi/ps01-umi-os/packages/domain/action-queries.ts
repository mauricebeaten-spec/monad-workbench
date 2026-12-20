import {conflictQuery} from './action-events';
import type pg from 'pg';
import {DateTime} from 'luxon';
import {AppError,payloadHash} from './security';
import {requireSpace} from './records';
import {actionBase,actionKinds,businessZone,projectAction,realDate} from './actions';
import type {ActionPage,ActionRecord,TodayData,TrashedDocument,WorkbenchEntry} from '../contracts/p02';
import {documentLifecycleJoin,documentRevision,documentTrashed} from './document-lifecycle';
import {projectActions} from './action-projection';
import {lifecycleKinds} from './note-lifecycle';
import {p03Today} from './p03-today';
import {nextRepeatDays,repeatContextsOnDate} from '../contracts/task-state';
import {waitingViews,type WaitingView} from '../contracts/p02';
import {followUpDueSql,taskClock,taskRepeatJoin,todayTaskSql} from './task-waiting';

export type ActionQuery={waiting_view?:WaitingView;task_bucket?:string;kind?:string;space?:string;q?:string;state?:string;status?:string;direction?:string;project_id?:string;task_kind?:string;sort?:string;cursor?:string;limit?:string;from?:string;until?:string;due_date?:string};
export function validateWaitingView(q:ActionQuery){
 if(q.waiting_view!==undefined&&(!waitingViews.includes(q.waiting_view)||q.kind!=='TASK'||q.task_bucket!=='waiting'||
     q.state==='trash'||q.direction!==undefined||q.from!==undefined||q.until!==undefined))throw new AppError(400,'INVALID_REQUEST');
}
// The parent authorization check is essential: a restored/private series must
// never leave its previously shared occurrence identities readable in lists.
const taskNoAnchor='t.planned_start_at IS NULL AND d.due_date IS NULL AND d.due_at IS NULL AND t.follow_up_date IS NULL AND t.follow_up_at IS NULL AND t.reminder_at IS NULL';
const authorizedParent=`(r.record_kind<>'EVENT_OCCURRENCE' OR EXISTS(SELECT 1 FROM app.event_occurrences eo JOIN app.records pr ON pr.id=eo.series_id AND pr.workspace_id=eo.workspace_id WHERE eo.id=r.id AND pr.trashed_at IS NULL AND NOT eo.retired_generation))`;
export function listActions(c:pg.PoolClient,q:ActionQuery):Promise<ActionPage>;
export function listActions(c:pg.PoolClient,q:ActionQuery,documentsEnabled:boolean):Promise<ActionPage<WorkbenchEntry>>;
export async function listActions(c:pg.PoolClient,q:ActionQuery,documentsEnabled=false):Promise<ActionPage<WorkbenchEntry>>{
 return readActionPage(c,q,documentsEnabled,true);
}
async function readActionPage(c:pg.PoolClient,q:ActionQuery,documentsEnabled:boolean,paginate:boolean):Promise<ActionPage<WorkbenchEntry>>{
 validateWaitingView(q);
 if(q.space)await requireSpace(c,q.space);
 if(q.project_id){const parent=await actionBase(c,q.project_id,{anyState:true});if(parent.record_kind!=='PROJECT')throw new AppError(404,'NOT_FOUND');}
 if(q.kind&&!actionKinds.includes(q.kind as any))throw new AppError(400,'INVALID_ACTION_KIND');
 if(q.state&&!['active','trash'].includes(q.state))throw new AppError(400,'INVALID_REQUEST');
 const limit=q.limit===undefined?30:Number(q.limit);if(!Number.isInteger(limit)||limit<1||limit>100)throw new AppError(400,'INVALID_REQUEST');
 if(q.from)realDate(q.from);if(q.until)realDate(q.until);
 const sort=q.sort||'updated';if(!['updated','due','next','created','title'].includes(sort))throw new AppError(400,'INVALID_REQUEST');
 const actor=(await c.query('SELECT app.actor() actor')).rows[0].actor,context=payloadHash({...q,cursor:undefined,limit:undefined,actor}),trash=q.state==='trash';
 let offset=0,previousBasis:unknown;if(q.cursor){try{const cursor=JSON.parse(Buffer.from(q.cursor,'base64url').toString('utf8'));if(cursor.context!==context||!Number.isSafeInteger(cursor.offset)||cursor.offset<0||cursor.offset>1000000)throw Error();offset=cursor.offset;previousBasis=cursor.basis;}catch{throw new AppError(400,'INVALID_CURSOR');}}
 if(q.due_date)realDate(q.due_date);
 if(q.task_bucket&&(!['today','unscheduled','waiting'].includes(q.task_bucket)||q.kind!=='TASK'||trash))throw new AppError(400,'INVALID_REQUEST');
 const view=q.waiting_view,picking=paginate&&q.task_bucket==='unscheduled';
 // Join only tables used by the selected filter. RLS still applies to every
 // relation; visible series are materialized once instead of checked per row.
 const includeDocuments=documentsEnabled&&trash&&!q.kind;
 const kinds=includeDocuments?[...lifecycleKinds,'DOCUMENT']:trash?lifecycleKinds:actionKinds;
 const values:unknown[]=[],bind=(v:unknown)=>{values.push(v);return '$'+values.length;},clauses=[`r.record_kind=ANY(${bind(kinds)}::text[])`,'r.deleted_at IS NULL','r.quarantined_at IS NULL',`r.trashed_at IS ${trash?'NOT ':''}NULL`];
 const taskPossible=!q.kind||q.kind==='TASK',projectPossible=!q.kind||q.kind==='PROJECT',capturePossible=!q.kind||q.kind==='CAPTURE';
 const taskSort=!trash&&taskPossible&&(sort==='next'||sort==='due');
 const taskJoin=taskPossible&&!!(q.task_bucket||q.q||q.status||q.direction||q.project_id||q.task_kind||sort==='next'||taskSort),projectJoin=projectPossible&&!!(q.q||q.status),captureJoin=capturePossible&&!!q.status,deadlineJoin=taskSort||!!q.task_bucket||!!q.due_date||sort==='due',eventJoin=q.kind==='EVENT_OCCURRENCE'||!!q.from||!!q.until;
 const trashSources=`FROM (
   SELECT id,workspace_id,created_by,title,content,record_kind,created_at,updated_at,trashed_at,
       deleted_at,quarantined_at,NULL::integer AS document_revision
   FROM app.records
   UNION ALL
   SELECT d.id,d.workspace_id,d.owner_id,u.filename,'','DOCUMENT',v.created_at,
       lifecycle.created_at,lifecycle.created_at,NULL::timestamptz,NULL::timestamptz,${documentRevision}
   FROM app.document_files d
   JOIN app.document_versions v ON (v.workspace_id,v.document_id,v.owner_id,v.version_no)=(d.workspace_id,d.id,d.owner_id,d.latest)
   JOIN app.document_uploads u ON u.id=v.id AND u.completed
   ${documentLifecycleJoin}
   WHERE d.owner_id=app.actor() AND ${documentTrashed}
 ) r`;
 const parts=[includeDocuments?trashSources:'FROM app.records r'];if(taskJoin)parts.push('LEFT JOIN app.tasks t ON t.id=r.id');if(projectJoin)parts.push('LEFT JOIN app.projects p ON p.id=r.id');if(captureJoin)parts.push('LEFT JOIN app.captures cp ON cp.id=r.id');if(deadlineJoin)parts.push('LEFT JOIN app.deadlines d ON d.task_id=r.id');if(eventJoin)parts.push('LEFT JOIN app.event_occurrences eo ON eo.id=r.id');
 const parentsNeeded=!trash&&(!q.kind||q.kind==='EVENT_OCCURRENCE'),cte=parentsNeeded?"WITH visible_event_parents AS MATERIALIZED (SELECT id FROM app.records WHERE record_kind='EVENT_SERIES' AND trashed_at IS NULL) ":'';
 if(trash)clauses.push('r.created_by=app.actor()');else if(parentsNeeded)clauses.push(eventJoin?"(r.record_kind<>'EVENT_OCCURRENCE' OR (NOT eo.retired_generation AND eo.series_id IN(SELECT id FROM visible_event_parents)))":"(r.record_kind<>'EVENT_OCCURRENCE' OR r.id IN(SELECT e.id FROM app.event_occurrences e WHERE NOT e.retired_generation AND e.series_id IN(SELECT id FROM visible_event_parents)))");
 if(q.space)clauses.push('r.workspace_id='+bind(q.space)+'::uuid');if(q.kind)clauses.push('r.record_kind='+bind(q.kind));
 if(q.q){const pattern=bind('%'+q.q.replace(/[\\%_]/g,'\\$&')+'%');clauses.push('('+['r.title','r.content',...(taskJoin?['t.expected_outcome']:[]),...(view?['t.counterparty_label']:[]),...(projectJoin?['p.goal']:[])].map(col=>`${col} ILIKE ${pattern} ESCAPE '\\'`).join(' OR ')+')');}
 if(q.status){const status=[...(taskJoin?['t.state']:[]),...(captureJoin?['cp.status']:[]),...(projectJoin?['p.status']:[])];clauses.push(status.length?`COALESCE(${status.join(',')},NULL)=${bind(q.status)}`:'false');}
 for(const [value,column,cast]of [[q.direction,'t.commitment_direction',''],[q.project_id,'t.project_id','::uuid'],[q.task_kind,'t.task_kind','']] as const)if(value)clauses.push(taskJoin?column+'='+bind(value)+cast:'false');
 if(q.direction&&!q.status&&!trash)clauses.push("t.state NOT IN('DONE','CANCELLED')");
 const needsClock=!!view||taskSort||q.task_bucket==='today'||q.task_bucket==='unscheduled';
 const zone=needsClock?await businessZone(c):null;
 const businessDay=zone?(view||picking?await taskClock(c,zone):DateTime.now().setZone(zone)).toISODate()!:null;
 if(q.task_bucket==='today'||q.task_bucket==='unscheduled'||taskSort&&sort==='next')parts.push(taskRepeatJoin);
 if(q.task_bucket==='waiting'){
  clauses.push("t.state NOT IN('DONE','CANCELLED') AND (t.state IN('WAITING','SUBMITTED') OR t.is_commitment)");
 }else if(q.task_bucket){
  const day=bind(businessDay);
  const focused=`EXISTS(SELECT 1 FROM app.task_focus f WHERE f.task_id=r.id AND f.workspace_id=r.workspace_id AND f.user_id=app.actor() AND f.focus_date=${day}::date)`;
  if(q.task_bucket==='unscheduled'){
   clauses.push("t.state IN('INBOX','READY','IN_PROGRESS')",taskNoAnchor,`NOT ${focused}`,'repeat_base IS NULL');
  }else{
   clauses.push(`EXISTS(SELECT 1 FROM (SELECT t.state,d.due_date,d.due_at,t.follow_up_at,t.follow_up_date,
      t.planned_start_at,t.reminder_at,CASE WHEN ${focused} THEN 1 END AS today_focus_rank,
      recurrence.repeat_base,recurrence.repeat_until) s
      CROSS JOIN (SELECT ${day}::date AS day,${bind(zone)}::text AS zone,now() AS instant,
       ${bind(repeatContextsOnDate(businessDay!))}::text[] AS rules) clock
      CROSS JOIN LATERAL (${todayTaskSql.time}) times
      WHERE s.state NOT IN ('DONE','CANCELLED') AND ${todayTaskSql.eligible} AND NOT (${todayTaskSql.past})
       AND (${todayTaskSql.date} OR ${todayTaskSql.routine} OR times.today_time IS NOT NULL))`);
  }
 }
 // The bundled IANA/accepted ISO offsets are within two days of UTC. Coarse
 // index bounds retain the original per-row timezone overlap tests below.
 let fromBound:string|undefined;
 if(q.from){const p=bind(q.from);fromBound=p;clauses.push(`((eo.is_all_day AND eo.end_date>${p}::date) OR (NOT eo.is_all_day AND eo.end_at>(${p}::date::timestamp AT TIME ZONE eo.timezone) AND eo.end_at>((${p}::date - 2)::timestamp AT TIME ZONE 'UTC')))`);}
 if(q.until){const p=bind(q.until);clauses.push(`((eo.is_all_day AND eo.start_date<${p}::date) OR (NOT eo.is_all_day AND eo.start_at<(${p}::date::timestamp AT TIME ZONE eo.timezone) AND eo.start_at<((${p}::date + 2)::timestamp AT TIME ZONE 'UTC')))`);
  // Redundant combined bounds let the existing composite indexes use both
  // ends together. The exact timezone predicates above remain authoritative.
  if(fromBound)clauses.push(`((eo.is_all_day AND eo.end_date>${fromBound}::date AND eo.start_date<${p}::date) OR (NOT eo.is_all_day AND eo.end_at>((${fromBound}::date - 2)::timestamp AT TIME ZONE 'UTC') AND eo.start_at<((${p}::date + 2)::timestamp AT TIME ZONE 'UTC')))`);
 }
 if(q.due_date){
  const p=bind(q.due_date),dueZone=view?bind(zone)+'::text':'d.due_timezone';
  clauses.push(`(d.due_date=${p}::date OR (d.due_at AT TIME ZONE ${dueZone})::date=${p}::date)`);
 }
 const timezone=sort==='due'||(sort==='next'&&taskJoin)?bind(zone??await businessZone(c)):null;
 // Date-only values keep date precision and follow timed items on the same
 // business day. Timed entries sort by real UTC instant across original zones.
 let order=sort==='title'?'r.title COLLATE "C" ASC':sort==='created'?'r.created_at DESC':sort==='due'?`COALESCE(d.due_date,(d.due_at AT TIME ZONE ${timezone})::date) ASC NULLS LAST,d.due_at ASC NULLS LAST`:sort==='next'&&taskJoin?`COALESCE((COALESCE(t.planned_start_at,t.follow_up_at) AT TIME ZONE ${timezone})::date,t.follow_up_date) ASC NULLS LAST,COALESCE(t.planned_start_at,t.follow_up_at) ASC NULLS LAST`:trash?'r.trashed_at DESC':'r.updated_at DESC';
 if(taskSort){
  const local=(field:string)=>`(${field} AT TIME ZONE ${timezone})::date`;
  const dueDate=`COALESCE(d.due_date,${local('d.due_at')})`;
  parts.push(`CROSS JOIN LATERAL (SELECT CASE t.state WHEN 'DONE' THEN 1 WHEN 'CANCELLED' THEN 2 ELSE 0 END AS closed_rank) lifecycle`);
  if(sort==='next'){
   const day=bind(businessDay);
   const nextByRule=bind(nextRepeatDays(businessDay!));
   const matching=bind(repeatContextsOnDate(businessDay!));
   parts.push(`CROSS JOIN LATERAL (SELECT t.state='WAITING' AND (t.follow_up_at IS NOT NULL OR t.follow_up_date IS NOT NULL) AS waiting_follow,
      CASE WHEN t.state IN ('INBOX','READY','IN_PROGRESS') AND repeat_until>=${day}::date AND ${dueDate}<${day}::date
        AND repeat_base=ANY(${matching}::text[]) THEN ${day}::date ELSE ${dueDate} END AS rank_due,
      CASE WHEN ${taskNoAnchor} THEN (${nextByRule}::jsonb->>repeat_base)::date END AS next_rule_day) schedule
     CROSS JOIN LATERAL (SELECT CASE WHEN waiting_follow THEN COALESCE(t.follow_up_date,${local('t.follow_up_at')})
       ELSE COALESCE(LEAST(rank_due,${local('t.planned_start_at')},COALESCE(t.follow_up_date,${local('t.follow_up_at')}),${local('t.reminder_at')}),
          CASE WHEN repeat_until IS NULL OR next_rule_day<=repeat_until THEN next_rule_day END) END AS effective_date) dates
     CROSS JOIN LATERAL (SELECT CASE WHEN waiting_follow THEN t.follow_up_at ELSE
        (SELECT min(at_time) FROM unnest(ARRAY[d.due_at,t.planned_start_at,t.follow_up_at,t.reminder_at]) at_time
         WHERE ${local('at_time')}=effective_date) END AS effective_instant) times`);
  }else parts.push(`CROSS JOIN LATERAL (SELECT ${dueDate} AS effective_date,d.due_at AS effective_instant) dates`);
  order=`closed_rank ASC,CASE WHEN closed_rank=0 THEN effective_date END ASC NULLS LAST,
   CASE WHEN closed_rank=0 THEN effective_instant END ASC NULLS LAST,
   CASE WHEN closed_rank=0 AND effective_date IS NULL THEN CASE WHEN t.priority BETWEEN 1 AND 3 THEN t.priority ELSE 2 END END ASC,
   CASE WHEN closed_rank<>0 OR effective_date IS NULL THEN r.updated_at END DESC,
   CASE WHEN closed_rank=0 AND effective_date IS NULL THEN r.created_at END DESC`;
 }
 const joins=parts.join(' '),where=clauses.join(' AND ');
 // Materialize the authorized matching IDs once for count and page. RLS,
 // predicates and deterministic ordering are unchanged; scalar count also
 // preserves the total when the requested offset is beyond the last row.
 const prefix=cte?cte.trimEnd()+', ':'WITH ';
 const document=includeDocuments?`CASE WHEN r.record_kind='DOCUMENT' THEN
   jsonb_build_object('id',r.id,'workspace_id',r.workspace_id,'created_by',r.created_by,'title',r.title,
       'record_kind','DOCUMENT','visibility','OWNER_ONLY','row_version',r.document_revision,
       'updated_at',r.updated_at,'trashed_at',r.trashed_at) END`:'NULL::jsonb';
 // Tabs overlap: a submitted item may still be someone else's overdue promise.
 // Compute all tab counts over the same scoped, filtered set as this page. Never
 // return identities or projections for rows outside the requested tab and page.
 let flags='',selected='',snapshot='';
 if(view){
  const day=bind(businessDay),tz=bind(zone),key=bind(view);
  const predicates:Record<WaitingView,string>={
   ALL:'true',FOLLOW_UP:'follow_up',UNSCHEDULED:'no_follow_up',SUBMITTED:"state='SUBMITTED'",
   THEY_PROMISED:"direction='THEY_PROMISED'",I_PROMISED:"direction='I_PROMISED'"
  };
  flags=`,r.row_version,t.state,t.commitment_direction AS direction,(${followUpDueSql(day)}) AS follow_up,
    (t.commitment_direction='THEY_PROMISED' AND t.follow_up_kind IS NULL) AS no_follow_up,
    CASE WHEN t.commitment_direction='THEY_PROMISED' AND t.follow_up_kind='DATE_TIME'
      AND t.follow_up_at>now() THEN t.follow_up_at END AS upcoming`;
  selected=' WHERE '+predicates[view];
  const counts=waitingViews.map(v=>`'${v}',count(*) FILTER(WHERE ${predicates[v]})`).join(',');
  snapshot=`,(SELECT jsonb_build_object('view',${key}::text,'date',${day}::date,
      'timezone',${tz}::text,'as_of',now(),'next_change_at',min(upcoming),
      'counts',jsonb_build_object(${counts})) FROM matched) AS waiting,
    (SELECT encode(sha256(convert_to(string_agg(id::text||':'||row_version::text,',' ORDER BY position),'UTF8')),'hex')
     FROM matched${selected}) AS basis`;
 }else if(picking){
  flags=',r.row_version';
  snapshot=`,(SELECT encode(sha256(convert_to(string_agg(id::text||':'||row_version::text,',' ORDER BY position),'UTF8')),'hex')
     FROM matched) AS basis`;
 }
 const page=(await c.query(`${prefix}matched AS MATERIALIZED (
 SELECT r.id,r.record_kind,${document} AS document,row_number() OVER(ORDER BY ${order},r.id DESC) AS position${flags}
 ${joins} WHERE ${where}${timezone?` AND ${timezone}::text IS NOT NULL`:''}
 ) SELECT (SELECT count(*)::int FROM matched${selected}) n${snapshot},
 COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.position) FROM (
 SELECT id,record_kind,position,document${picking?',row_version':''} FROM matched${selected} ORDER BY position LIMIT $${values.length+1} OFFSET $${values.length+2}
 ) p),'[]'::jsonb) items`,[...values,limit+1,offset])).rows[0];
 // Detect insertion, rescheduling, revocation or a new day before appending to an old screen.
 // Keep the ordered IDs inside PostgreSQL. The cursor contains only a context-bound digest.
 const basisAt=(start:number)=>view?payloadHash({context,zone,businessDay,rows:page.basis,counts:page.waiting.counts}):
    picking?payloadHash({context,zone,businessDay,rows:page.basis,start}):undefined;
 if((view||picking)&&q.cursor&&previousBasis!==basisAt(offset))throw new AppError(400,'INVALID_CURSOR');
 const total=page.n,ids=page.items as {id:string;record_kind:string;document:TrashedDocument|null;row_version?:number}[];
 const has_more=ids.length>limit,pageRows=ids.slice(0,limit);
 const recordIds=pageRows.filter(row=>(actionKinds as readonly string[]).includes(row.record_kind)).map(row=>row.id);
 let regular:ActionRecord[];
 try{regular=await projectActions(c,recordIds,trash);}
 catch(error){
  if(picking&&error instanceof AppError&&error.status===404&&error.code==='NOT_FOUND')throw new AppError(400,'INVALID_CURSOR');
  throw error;
 }
 const byId=new Map(regular.map(row=>[row.id,row]));
 for(const row of pageRows.filter(row=>!row.document&&!(actionKinds as readonly string[]).includes(row.record_kind))){const {projectSpecialty}=await import('./p03');byId.set(row.id,{...await projectSpecialty(c,row.id,trash),source:{kind:'MANUAL',available:true}} as unknown as ActionRecord);}
 if(picking&&pageRows.length){
  // Projection reads several tables at READ COMMITTED. Do not attach newer details to the earlier selection.
  const versions=await c.query<{id:string;row_version:number}>(`SELECT id,row_version FROM app.records
    WHERE id=ANY($1::uuid[]) AND record_kind='TASK' AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL`,
    [pageRows.map(r=>r.id)]);
  const after=new Map(versions.rows.map(row=>[row.id,row.row_version]));
  if(pageRows.some(row=>!Number.isInteger(row.row_version)||byId.get(row.id)?.row_version!==row.row_version||
      after.get(row.id)!==row.row_version))throw new AppError(400,'INVALID_CURSOR');
 }
 const items=pageRows.map(row=>row.document??byId.get(row.id)!);
 const next=offset+limit;
 return {items,total,has_more,...(view?{waiting:page.waiting}:{}),next_cursor:paginate&&has_more?Buffer.from(JSON.stringify({context,offset:next,basis:basisAt(next)})).toString('base64url'):null};
}
export async function actionToday(c:pg.PoolClient,space?:string):Promise<TodayData>{
 if(space)await requireSpace(c,space);
 const timezone=await businessZone(c),now=DateTime.now().setZone(timezone),date=now.toISODate()!,start=now.startOf('day').toUTC().toISO(),end=now.plus({days:1}).startOf('day').toUTC().toISO();
 async function projectIds(sql:string,values:any[]=[],deep=false){const rows=(await c.query(sql,values)).rows;if(!deep)return projectActions(c,rows.map(row=>row.id));const result:ActionRecord[]=[];for(const {id}of rows)result.push(await projectAction(c,id,false,true));return result;}
 const focus=await projectIds(`SELECT r.id FROM app.task_focus f JOIN app.tasks t ON t.id=f.task_id JOIN app.records r ON r.id=t.id WHERE f.user_id=app.actor() AND f.focus_date=$1 AND r.trashed_at IS NULL AND t.state NOT IN('DONE','CANCELLED') AND ($2::uuid IS NULL OR r.workspace_id=$2) ORDER BY f.rank`,[date,space||null]);
 const hard=await projectIds(`SELECT r.id FROM app.event_occurrences e JOIN app.records r ON r.id=e.id WHERE r.trashed_at IS NULL AND e.status='SCHEDULED' AND e.firmness='HARD' AND ${authorizedParent} AND ((e.is_all_day AND e.start_date<=$1::date AND e.end_date>$1::date) OR (NOT e.is_all_day AND e.start_at<$3::timestamptz AND e.end_at>$2::timestamptz)) ORDER BY e.start_local,r.id`,[date,start,end]);
 const deadlines=await projectIds(`SELECT r.id FROM app.tasks t JOIN app.records r ON r.id=t.id JOIN app.deadlines d ON d.task_id=t.id WHERE r.trashed_at IS NULL AND t.state NOT IN('DONE','CANCELLED') AND ($2::uuid IS NULL OR r.workspace_id=$2) AND ((d.due_kind='DATE_ONLY' AND d.due_date=$1::date) OR (d.due_kind='DATE_TIME' AND d.due_at>=$3::timestamptz AND d.due_at<$4::timestamptz)) ORDER BY d.due_at NULLS LAST,r.id`,[date,space||null,start,end]);
 const waiting=await projectIds(`SELECT r.id FROM app.tasks t JOIN app.records r ON r.id=t.id LEFT JOIN app.deadlines d ON d.task_id=t.id WHERE r.trashed_at IS NULL AND t.state NOT IN('DONE','CANCELLED') AND ($2::uuid IS NULL OR r.workspace_id=$2) AND (t.state IN('WAITING','SUBMITTED') OR (t.commitment_direction='THEY_PROMISED' AND ((t.follow_up_kind='DATE_ONLY' AND t.follow_up_date<=$1::date) OR (t.follow_up_kind='DATE_TIME' AND t.follow_up_at<=now()))) OR (t.commitment_direction='I_PROMISED' AND ((d.due_kind='DATE_ONLY' AND d.due_date<=$1::date+1) OR (d.due_kind='DATE_TIME' AND d.due_at<$3::timestamptz)))) ORDER BY r.updated_at DESC`,[date,space||null,end]);
 const projects=await projectIds(`SELECT r.id FROM app.projects p JOIN app.records r ON r.id=p.id WHERE r.trashed_at IS NULL AND p.status IN('ACTIVE','HOLD') AND ($1::uuid IS NULL OR r.workspace_id=$1) AND EXISTS(SELECT 1 FROM app.handoffs h WHERE h.project_id=p.id) ORDER BY r.updated_at DESC,r.id DESC LIMIT 3`,[space||null],true);
 const nextIds=(await c.query(`SELECT r.id,t.planned_start_at action_at FROM app.tasks t JOIN app.records r ON r.id=t.id WHERE r.trashed_at IS NULL AND t.state NOT IN('DONE','CANCELLED') AND t.planned_start_at>=now() AND ($1::uuid IS NULL OR r.workspace_id=$1)
 UNION ALL SELECT r.id,e.start_at-make_interval(mins=>e.prep_minutes+e.travel_minutes) action_at FROM app.event_occurrences e JOIN app.records r ON r.id=e.id WHERE r.trashed_at IS NULL AND ${authorizedParent} AND e.status='SCHEDULED' AND e.firmness='HARD' AND NOT e.is_all_day AND e.end_at>=now() ORDER BY action_at LIMIT 1`,[space||null])).rows;
 const aggregate=(await c.query(`SELECT count(*) FILTER(WHERE cp.status='UNPROCESSED')::int unprocessed,count(*) FILTER(WHERE t.commitment_direction='I_PROMISED' AND t.state NOT IN('DONE','CANCELLED'))::int i_promised,count(*) FILTER(WHERE t.commitment_direction='THEY_PROMISED' AND t.state NOT IN('DONE','CANCELLED'))::int they_promised,count(*) FILTER(WHERE p.status='ACTIVE')::int active_projects,count(*) FILTER(WHERE p.status='HOLD')::int hold_projects FROM app.records r LEFT JOIN app.tasks t ON t.id=r.id LEFT JOIN app.captures cp ON cp.id=r.id LEFT JOIN app.projects p ON p.id=r.id WHERE r.record_kind IN('CAPTURE','TASK','PROJECT') AND r.trashed_at IS NULL AND ($1::uuid IS NULL OR r.workspace_id=$1)`,[space||null])).rows[0];
 const totalFocus=(await c.query("SELECT count(*)::int n FROM app.task_focus f JOIN app.records r ON r.id=f.task_id JOIN app.tasks t ON t.id=f.task_id WHERE f.user_id=app.actor() AND f.focus_date=$1 AND r.trashed_at IS NULL AND t.state NOT IN('DONE','CANCELLED')",[date])).rows[0].n;
 const tasks=await listActions(c,{kind:'TASK',space,task_bucket:'today',limit:'6',sort:'due'});
 // This three-row preview never appends another page. Avoid a snapshot of the full backlog here.
 const preview=await readActionPage(c,{kind:'TASK',space,task_bucket:'unscheduled',limit:'3',sort:'created'},false,false);
 const unscheduled=preview.items.filter((row):row is ActionRecord=>row.record_kind==='TASK');
 const conflicts=(await conflictQuery(c,date,now.plus({days:1}).toISODate()!,space)).items;
 return {p03:await p03Today(c,space),date,timezone,focus,today_tasks:tasks.items,unscheduled_tasks:unscheduled.filter(r=>Date.parse(r.created_at)>=Date.parse(start!)&&Date.parse(r.created_at)<Date.parse(end!)),conflicts,next_action:nextIds.length?await projectAction(c,nextIds[0].id):null,deadlines,hard_events:hard.filter(r=>!space||r.workspace_id===space),other_hard_events:space?hard.filter(r=>r.workspace_id!==space):[],waiting,projects,counts:{today_tasks:tasks.total,unscheduled_tasks:preview.total,conflicts:conflicts.length,...aggregate,focus:totalFocus,due_soon:deadlines.length,follow_up:waiting.filter(r=>r.data.commitment_direction==='THEY_PROMISED').length}};
}
