import {randomUUID} from 'node:crypto';
import type pg from 'pg';
import {DateTime,IANAZone} from 'luxon';
import {AppError,payloadHash} from './security';
import {fields,requireSpace,writeRecord} from './records';
import type {ActionData,ActionInput,ActionKind,ActionRecord,TaskState,HandoffPage} from '../contracts/p02';
import {normalizeActionTime} from './action-time';
import {handoffTitle,deviceText,firstRepeatDate,finishSeriesReason,taskRepeat,withTaskRepeat,type TaskRepeat} from '../contracts/task-state';

export const actionKinds=['CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT','NOTE'] as const;
import {transitions} from '../contracts/task-state';
export {transitions} from '../contracts/task-state';
export const typedTables:Partial<Record<ActionKind,string>>={CAPTURE:'captures',TASK:'tasks',PROJECT:'projects',EVENT_SERIES:'event_series',EVENT_OCCURRENCE:'event_occurrences'};
export const text=(v:unknown,max=10000)=>{if(v===undefined||v===null)return '';if(typeof v!=='string'||v.length>max||v.includes('\0'))throw new AppError(400,'INVALID_REQUEST');return v;};
export const integer=(v:unknown,min:number,max:number,defaultValue:number|null=null)=>{if(v===undefined||v===null||v==='')return defaultValue;if(typeof v!=='number'||!Number.isInteger(v)||v<min||v>max)throw new AppError(400,'INVALID_REQUEST');return v;};
export const choice=<T extends string>(v:unknown,allowed:readonly T[],fallback:T):T=>{if(v===undefined)return fallback;if(typeof v!=='string'||!allowed.includes(v as T))throw new AppError(400,'INVALID_REQUEST');return v as T;};
export function realDate(v:unknown){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!DateTime.fromISO(v,{zone:'UTC'}).isValid)throw new AppError(400,'INVALID_DATE');return v;}
export function zone(v:unknown){if(typeof v!=='string'||v.length>100||!IANAZone.isValidZone(v)||['local','system','default'].includes(v.toLowerCase()))throw new AppError(400,'INVALID_TIMEZONE');return v;}
export async function businessZone(c:pg.PoolClient){return (await c.query('SELECT timezone FROM authn.preferences WHERE user_id=app.actor()')).rows[0]?.timezone||'Asia/Shanghai';}
const scalarAllowed=new Set(['needs_decision','decision_question','project_kind','capture_kind','status','state','task_kind','expected_outcome','source_text','collaborators_text','feedback_note','require_feedback','planned_start_at','planned_duration_minutes','planned_local','planned_timezone','due_kind','due_date','due_at','due_local','due_timezone','deadline_note','reminder_at','reminder_local','reminder_timezone','follow_up_kind','follow_up_date','follow_up_at','follow_up_local','follow_up_timezone','report_back_at','report_back_local','report_back_timezone','is_commitment','commitment_direction','counterparty_label','project_id','estimated_minutes','device_context','focus_level','priority','goal','stage','recent_outcome','blocker','next_step_text','acceptance_criteria','timezone','is_all_day','start_local','end_local','firmness','location_text','prep_minutes','travel_minutes','recurrence_rule','ambiguity']);
export const actionDataFields:Record<string,string[]>={CAPTURE:['capture_kind','status'],NOTE:[],PROJECT:['project_kind','goal','stage','status','recent_outcome','blocker','next_step_text','acceptance_criteria'],EVENT_SERIES:['timezone','ambiguity','is_all_day','start_local','end_local','firmness','location_text','prep_minutes','travel_minutes','recurrence_rule','reminder_at','reminder_local','reminder_timezone'],TASK:[...scalarAllowed].filter(k=>!['project_kind','capture_kind','status','goal','stage','recent_outcome','blocker','next_step_text','acceptance_criteria','timezone','is_all_day','start_local','end_local','firmness','location_text','prep_minutes','travel_minutes','recurrence_rule'].includes(k))};
export function validateActionInput(v:any,updating=false):ActionInput{
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['kind','title','content','visibility','data','base_version'].includes(k)))throw new AppError(400,'INVALID_REQUEST');
 if(!actionKinds.includes(v.kind)||v.kind==='EVENT_OCCURRENCE')throw new AppError(400,'INVALID_ACTION_KIND');
 if(!v.data||typeof v.data!=='object'||Array.isArray(v.data)||Object.keys(v.data).some(k=>!scalarAllowed.has(k)))throw new AppError(400,'INVALID_REQUEST');
 if(Object.keys(v.data).some(k=>!actionDataFields[v.kind].includes(k)))throw new AppError(400,'INVALID_KIND_FIELDS');
 for(const [k,value]of Object.entries(v.data)){if(['needs_decision','require_feedback','is_commitment','is_all_day'].includes(k)&&typeof value!=='boolean')throw new AppError(400,'INVALID_REQUEST');}
 const content=text(v.content),title=text(v.title,240).trim()||content.split(/\r?\n/).find(line=>line.trim())?.trim().slice(0,240)||'';
 if(!title||(!content&&v.kind==='CAPTURE'))throw new AppError(400,'CONTENT_REQUIRED');
 if(updating)integer(v.base_version,1,2147483647);if(updating&&!v.base_version)throw new AppError(400,'BASE_VERSION_REQUIRED');
 return {...v,title,content,visibility:choice(v.visibility,['OWNER_ONLY','WORKSPACE_MEMBERS'],'OWNER_ONLY')};
}
export async function actionBase(c:pg.PoolClient,id:string,options:{trash?:boolean;anyState?:boolean;lock?:boolean;owner?:boolean}={}){
 const r=(await c.query(`SELECT ${fields},trashed_at FROM app.records WHERE id=$1 AND record_kind=ANY($2::text[]) ${options.anyState?'':`AND trashed_at IS ${options.trash?'NOT ':''}NULL`} ${options.owner?'AND created_by=app.actor()':''} ${options.lock?'FOR UPDATE':''}`,[id,actionKinds])).rows[0];
 if(!r)throw new AppError(404,'NOT_FOUND');
 if(r.record_kind==='EVENT_OCCURRENCE'){
  const parent=(await c.query('SELECT r.trashed_at,e.retired_generation FROM app.event_occurrences e JOIN app.records r ON r.workspace_id=e.workspace_id AND r.id=e.series_id WHERE e.id=$1',[id])).rows[0];
  if(!parent||(!options.trash&&!options.anyState&&(parent.trashed_at||parent.retired_generation)))throw new AppError(404,'NOT_FOUND');
 }
 return r;
}
export async function actionOperation<T>(c:pg.PoolClient,actor:string,key:string,payload:unknown,fn:()=>Promise<{id:string;workspace_id:string}>,read:(id:string)=>Promise<T>):Promise<T>{
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${actor}:${key}`]);
 const hash=payloadHash(payload),cached=(await c.query('SELECT payload_hash,response FROM app.operations WHERE actor=$1 AND operation_id=$2',[actor,key])).rows[0];
 if(cached){if(cached.payload_hash!==hash)throw new AppError(409,'IDEMPOTENCY_CONFLICT');return read(cached.response.id);}
 const result=await fn();
 // Receipts store identifiers only. Source text is never duplicated here.
 await c.query('INSERT INTO app.operations(actor,operation_id,payload_hash,response,workspace_id) VALUES($1,$2,$3,$4,$5)',[actor,key,hash,JSON.stringify({id:result.id,workspace_id:result.workspace_id}),result.workspace_id]);
 return read(result.id);
}
export async function actionChange(c:pg.PoolClient,r:any,event:string){
 await c.query('INSERT INTO app.record_versions(workspace_id,record_id,row_version,title,content,actor) VALUES($1,$2,$3,$4,$5,app.actor())',[r.workspace_id,r.id,r.row_version,r.title,r.content]);
 const seq=(await c.query('UPDATE app.workspace_counters SET next_seq=next_seq+1 WHERE workspace_id=$1 RETURNING next_seq',[r.workspace_id])).rows[0].next_seq;
 await c.query('INSERT INTO app.change_log(workspace_id,seq,record_id,row_version,visibility,tombstone) VALUES($1,$2,$3,$4,$5,$6)',[r.workspace_id,seq,r.id,r.row_version,r.visibility,!!r.trashed_at]);
 await c.query('INSERT INTO app.outbox(id,workspace_id,record_id,event,row_version) VALUES($1,$2,$3,$4,$5)',[randomUUID(),r.workspace_id,r.id,event,r.row_version]);
 await c.query('INSERT INTO authn.audit_events(actor,action,object_id) VALUES(app.actor(),$1,$2)',[event,r.id]);
}
export async function bumpAction(c:pg.PoolClient,id:string,version:number,event:string,base?:{title?:string;content?:string;visibility?:string}){
 const r=(await c.query(`UPDATE app.records SET title=COALESCE($3,title),content=COALESCE($4,content),visibility=COALESCE($5,visibility),row_version=row_version+1,updated_at=clock_timestamp() WHERE id=$1 AND row_version=$2 AND created_by=app.actor() AND trashed_at IS NULL RETURNING ${fields},trashed_at`,[id,version,base?.title??null,base?.content??null,base?.visibility??null])).rows[0];
 if(!r)throw new AppError(409,'VERSION_CONFLICT');await actionChange(c,r,event);return r;
}
export async function typedInsert(c:pg.PoolClient,table:string,values:Record<string,unknown>){const cols=Object.keys(values);if(!cols.every(k=>/^[a-z_]+$/.test(k))||!/^[a-z_]+$/.test(table))throw Error('INTERNAL_QUERY');await c.query(`INSERT INTO app.${table}(${cols.join(',')}) VALUES(${cols.map((_,i)=>'$'+(i+1)).join(',')})`,Object.values(values));}
export async function typedUpdate(c:pg.PoolClient,table:string,id:string,values:Record<string,unknown>){const cols=Object.keys(values);if(!cols.every(k=>/^[a-z_]+$/.test(k))||!/^[a-z_]+$/.test(table))throw Error('INTERNAL_QUERY');await c.query(`UPDATE app.${table} SET ${cols.map((k,i)=>k+'=$'+(i+2)).join(',')} WHERE id=$1`,[id,...Object.values(values)]);}
export function instantFields(d:any,prefix:string,tz:string,prior?:ActionData){
 const timezone=zone(d[prefix+'_timezone']||tz),local=d[prefix+'_local'];
 if(!local){if(d[prefix+'_at']||d[prefix+'_start_at'])throw new AppError(400,'LOCAL_TIME_REQUIRED');return {[prefix==='planned'?'planned_start_at':prefix+'_at']:null,[prefix+'_local']:null,[prefix+'_timezone']:timezone};}
 const at=prefix==='planned'?'planned_start_at':prefix+'_at',previous=prior as Record<string,unknown>|undefined;
 // A stored fold was resolved when it was first saved. Retain that instant when only other fields change.
 if(!d.ambiguity&&previous?.[at]&&previous[prefix+'_local']===local&&previous[prefix+'_timezone']===timezone&&(!d[at]||d[at]===previous[at]))
  return {[at]:previous[at],[prefix+'_local']:local,[prefix+'_timezone']:timezone};
 const normalized=normalizeActionTime({kind:'DATE_TIME',local:text(local,40),timezone,ambiguity:d.ambiguity,...(d[prefix==='planned'?'planned_start_at':prefix+'_at']?{at:d[prefix==='planned'?'planned_start_at':prefix+'_at']}: {})});
 return {[prefix==='planned'?'planned_start_at':prefix+'_at']:(normalized as any).at,[prefix+'_local']:local,[prefix+'_timezone']:timezone};
}
export function dateFields(d:any,prefix:string,tz:string,prior?:ActionData){const kind=d[prefix+'_kind'],timezone=zone(d[prefix+'_timezone']||tz);if(!kind)return {[prefix+'_kind']:null,[prefix+'_date']:null,[prefix+'_at']:null,[prefix+'_local']:null,[prefix+'_timezone']:timezone};
 choice(kind,['DATE_ONLY','DATE_TIME'],'DATE_ONLY');if(kind==='DATE_ONLY'){if(d[prefix+'_at']||d[prefix+'_local'])throw new AppError(400,'DATE_ONLY_PRECISION');return {[prefix+'_kind']:kind,[prefix+'_date']:realDate(d[prefix+'_date']),[prefix+'_at']:null,[prefix+'_local']:null,[prefix+'_timezone']:timezone};}
 if(d[prefix+'_date'])throw new AppError(400,'DATE_TIME_DATE_CONFLICT');const fields=instantFields(d,prefix,tz,prior);if(!fields[prefix+'_at'])throw new AppError(400,'LOCAL_TIME_REQUIRED');return {...fields,[prefix+'_kind']:kind,[prefix+'_date']:null};}
export async function validateProjectLink(c:pg.PoolClient,space:string,id:unknown){if(!id)return null;if(typeof id!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw new AppError(400,'INVALID_REQUEST');const r=(await c.query("SELECT r.id FROM app.projects p JOIN app.records r ON r.id=p.id AND r.workspace_id=p.workspace_id WHERE r.workspace_id=$1 AND r.id=$2 AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL",[space,id])).rows[0];if(!r)throw new AppError(404,'PROJECT_UNAVAILABLE');return id;}
export async function taskValues(c:pg.PoolClient,d:ActionData,space:string,tz:string,existingProject?:string|null,prior?:ActionData){
 const commitment=!!d.is_commitment,direction=commitment?choice(d.commitment_direction,['I_PROMISED','THEY_PROMISED'],'I_PROMISED'):null,counterparty=text(d.counterparty_label,200);
 if(direction==='THEY_PROMISED'&&!counterparty.trim())throw new AppError(400,'COUNTERPARTY_REQUIRED');
 if(d.needs_decision&&d.task_kind!=='BOSS_ASSIGNMENT')throw new AppError(400,'BOSS_ASSIGNMENT_REQUIRED');
 if(d.needs_decision&&!text(d.decision_question).trim())throw new AppError(400,'DECISION_QUESTION_REQUIRED');
 if(d.needs_decision&&!(await c.query("SELECT 1 FROM app.workspaces WHERE id=$1 AND type='GOVERNANCE'",[space])).rowCount)throw new AppError(400,'GOVERNANCE_REQUIRED');
 const values={needs_decision:!!d.needs_decision,decision_question:text(d.decision_question),task_kind:choice(d.task_kind,['STANDARD','BOSS_ASSIGNMENT'],'STANDARD'),expected_outcome:text(d.expected_outcome),source_text:text(d.source_text),collaborators_text:text(d.collaborators_text),feedback_note:text(d.feedback_note),require_feedback:!!d.require_feedback,
 ...instantFields(d,'planned',tz,prior),planned_duration_minutes:integer(d.planned_duration_minutes,1,10080),...instantFields(d,'reminder',tz,prior),...dateFields(d,'follow_up',tz,prior),...instantFields(d,'report_back',tz,prior),
 is_commitment:commitment,commitment_direction:direction,counterparty_label:counterparty,project_id:existingProject&&d.project_id===existingProject?existingProject:await validateProjectLink(c,space,d.project_id),estimated_minutes:integer(d.estimated_minutes,1,10080),device_context:text(d.device_context,100),focus_level:text(d.focus_level,100),priority:integer(d.priority,0,3,0)};
 return values;
}
async function saveDeadline(c:pg.PoolClient,r:any,d:ActionData,tz:string,prior?:ActionData){
 const old=(await c.query('SELECT * FROM app.deadlines WHERE task_id=$1',[r.id])).rows[0],value:Record<string,any>={...dateFields(d,'due',tz,prior),deadline_note:text(d.deadline_note)};
 const oldValue=old?Object.fromEntries(Object.keys(value).map(k=>[k,old[k] instanceof Date?old[k].toISOString():old[k]])):null;
 if(JSON.stringify(oldValue)===JSON.stringify(value.due_kind?value:null))return;
 if(!value.due_kind){if(old)await c.query('DELETE FROM app.deadlines WHERE task_id=$1',[r.id]);}
 else if(old){await typedUpdate(c,'deadlines',old.id,{...value,row_version:old.row_version+1});}
 else await typedInsert(c,'deadlines',{id:randomUUID(),workspace_id:r.workspace_id,task_id:r.id,...value});
 await typedInsert(c,'task_changes',{id:randomUUID(),workspace_id:r.workspace_id,task_id:r.id,field:'DEADLINE',old_value:oldValue,new_value:value.due_kind?value:null,changed_by:r.created_by});
}
type InitialSensitivity='S0'|'S1'|'S2'|'S3';
export async function insertActionBase(c:pg.PoolClient,actor:string,space:string,input:ActionInput,id=randomUUID(),initialSensitivity:InitialSensitivity='S1'){
 await requireSpace(c,space);
 const r=(await c.query(`INSERT INTO app.records(id,workspace_id,created_by,title,content,visibility,record_kind,sensitivity) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${fields},trashed_at`,[id,space,actor,input.title,input.content,input.visibility,input.kind,initialSensitivity])).rows[0];
 return r;
}
export async function saveSimpleAction(c:pg.PoolClient,actor:string,space:string,key:string,raw:ActionInput,id?:string,initialSensitivity?:InitialSensitivity){
 const input=validateActionInput(raw,!!id);if(!['CAPTURE','TASK','PROJECT','NOTE'].includes(input.kind))throw new AppError(400,'USE_EVENT_SERVICE');
 if(initialSensitivity!==undefined && (id || !['TASK','PROJECT'].includes(input.kind)))throw new AppError(400,'INVALID_INITIAL_SENSITIVITY');
 if(input.kind==='NOTE')return projectAction(c,(await writeRecord(c,actor,space,key,{title:input.title!,content:input.content,visibility:input.visibility,base_version:input.base_version},id)).id);
 return actionOperation(c,actor,key,{space,id,input,...(initialSensitivity && initialSensitivity!=='S1'?{initialSensitivity}:{})},async()=>{
  const old=id?await actionBase(c,id,{owner:true,lock:true}):null;if(old&&(old.workspace_id!==space||old.record_kind!==input.kind))throw new AppError(404,'NOT_FOUND');
  if(old&&old.row_version!==input.base_version)throw new AppError(409,'VERSION_CONFLICT');
  const tz=await businessZone(c),prior=old?(await projectAction(c,old.id,false,false)).data:{},d=mergeActionData(prior,input.data);
  const r=old?await bumpAction(c,id!,input.base_version!,'P02_'+input.kind+'_SAVED',input):await insertActionBase(c,actor,space,input,undefined,initialSensitivity);
  if(input.kind==='TASK'){
   const previous=old?(await c.query('SELECT * FROM app.tasks WHERE id=$1',[r.id])).rows[0]:null;
   const repeat=taskRepeat(d.device_context);
   const explicitDate=input.data.due_local&&d.due_kind==='DATE_TIME'
    ?DateTime.fromISO(input.data.due_local,{zone:d.due_timezone||tz}).setZone(tz).toISODate():input.data.due_date;
   if(repeat?.until&&explicitDate&&explicitDate>repeat.until){
    d.device_context=withTaskRepeat(deviceText(d.device_context),{...repeat,until:explicitDate});
   }
   const clearedDeadline=old&&Object.hasOwn(input.data,'due_kind')&&input.data.due_kind===null;
   if(repeat&&(d.state??previous?.state)!=='WAITING'&&!clearedDeadline&&!d.due_kind&&!d.planned_local&&!d.planned_start_at
       &&!d.follow_up_kind&&!d.reminder_local&&!d.reminder_at){
    d.due_kind='DATE_ONLY';
    const first=firstRepeatDate(repeat,DateTime.now().setZone(tz).toISODate()!);
    d.due_date=repeat.until&&first>repeat.until?repeat.until:first;
    d.due_timezone=tz;
   }
   const moving=previous&&d.state&&d.state!==previous.state;
   if(moving){
    const enteringWait=d.state==='WAITING'&&!['DONE','CANCELLED'].includes(previous.state)
     &&d.is_commitment&&d.commitment_direction==='THEY_PROMISED'&&d.follow_up_kind==='DATE_ONLY'&&d.follow_up_date;
    const returningToday=!['DONE','CANCELLED'].includes(previous.state)&&(previous.state==='WAITING'||previous.state==='SUBMITTED'||previous.is_commitment)&&d.state==='READY'&&!d.is_commitment&&!d.follow_up_kind
     &&d.due_kind==='DATE_ONLY'&&d.due_date===DateTime.now().setZone(tz).toISODate();
    const startingRepeat=previous.state==='INBOX'&&d.state==='READY'&&!!repeat?.until&&!taskRepeat(previous.device_context)?.until;
    if(!enteringWait&&!returningToday&&!startingRepeat)throw new AppError(400,'USE_STATE_TRANSITION');
   }
   if(previous?.task_kind==='BOSS_ASSIGNMENT'&&previous.require_feedback&&(d.task_kind!=='BOSS_ASSIGNMENT'||d.require_feedback!==true))throw new AppError(409,'FEEDBACK_REQUIREMENT_PROTECTED');
   const values=await taskValues(c,d,space,tz,previous?.project_id,prior);
   if(d.source_text?.trim()&&(await c.query('SELECT target_id FROM app.action_sources WHERE target_id=$1',[r.id])).rowCount)throw new AppError(400,'CAPTURE_SOURCE_TEXT_NOT_DUPLICATED');
   if(old){
    const reminderAt=(values as Record<string,unknown>).reminder_at;
    if(typeof reminderAt==='string'&&Date.parse(reminderAt)!==previous.reminder_at?.getTime()){
     // A newly chosen time re-arms a completed task reminder before 044 enables the same rule.
     await c.query(`UPDATE app.reminder_rules SET completed_at=NULL WHERE user_id=app.actor() AND workspace_id=$1
       AND source_id=$2 AND legacy_intent AND completed_at IS NOT NULL`,[space,r.id]);
    }
    await typedUpdate(c,'tasks',r.id,{...values,...(moving?{state:d.state}:{})});
    if(moving&&d.state==='WAITING'){
     await c.query('DELETE FROM app.task_focus WHERE task_id=$1 AND user_id=app.actor() AND focus_date=$2',[r.id,DateTime.now().setZone(tz).toISODate()]);
    }
    if(moving)await typedInsert(c,'task_state_changes',{id:randomUUID(),workspace_id:space,task_id:r.id,old_state:previous.state,new_state:d.state,changed_by:actor,reason:d.state==='WAITING'?'转为等待对方跟进':'转回我做，安排到今天'});
   }else {const state=choice(d.state,['INBOX','READY','WAITING'],d.commitment_direction==='THEY_PROMISED'?'WAITING':'INBOX');await typedInsert(c,'tasks',{id:r.id,workspace_id:space,...values,state});await typedInsert(c,'task_state_changes',{id:randomUUID(),workspace_id:space,task_id:r.id,old_state:null,new_state:state,changed_by:actor,reason:'CREATED'});}
   if(values.needs_decision!==!!previous?.needs_decision||values.decision_question!==(previous?.decision_question||''))await typedInsert(c,'professional_state_changes',{id:randomUUID(),workspace_id:space,record_id:r.id,field:'needs_decision',old_value:previous?String(previous.needs_decision):null,new_value:String(values.needs_decision),reason:values.decision_question,basis:'用户明确编辑',changed_by:actor});
   await saveDeadline(c,r,d,tz,prior);
  }else if(input.kind==='CAPTURE'){
   if(old&&d.status&&d.status!==(await c.query('SELECT status FROM app.captures WHERE id=$1',[r.id])).rows[0].status)throw new AppError(400,'USE_CAPTURE_PROCESS');
   if(!old)await typedInsert(c,'captures',{id:r.id,workspace_id:space,capture_kind:choice(d.capture_kind,['MANUAL_TEXT','PASTE','LINK','OTHER'],'MANUAL_TEXT')});
  }else {const project_kind=choice(d.project_kind,['STANDARD','LEGAL_CONTRACT','LEGAL_MATTER','CAPITAL'],'STANDARD');
   if(project_kind!=='STANDARD'&&!(await c.query("SELECT 1 FROM app.workspaces WHERE id=$1 AND type='GOVERNANCE'",[space])).rowCount)throw new AppError(400,'GOVERNANCE_REQUIRED');
   if(prior.project_kind&&prior.project_kind!=='STANDARD'&&project_kind!==prior.project_kind)throw new AppError(409,'PROJECT_KIND_IMMUTABLE');
   if(project_kind!==(prior.project_kind||'STANDARD'))await typedInsert(c,'professional_state_changes',{id:randomUUID(),workspace_id:space,record_id:r.id,field:'project_kind',old_value:prior.project_kind||'STANDARD',new_value:project_kind,reason:'用户明确选择用途',basis:'',changed_by:actor});
   const values={project_kind,goal:text(d.goal),stage:text(d.stage,240),status:choice(d.status,['ACTIVE','HOLD','DONE','ARCHIVED'],'ACTIVE'),recent_outcome:text(d.recent_outcome),blocker:text(d.blocker),next_step_text:text(d.next_step_text),acceptance_criteria:text(d.acceptance_criteria)};if(old)await typedUpdate(c,'projects',r.id,values);else await typedInsert(c,'projects',{id:r.id,workspace_id:space,...values});}
  if(!old)await actionChange(c,r,'P02_'+input.kind+'_CREATED');
  if(input.kind==='PROJECT'&&d.project_kind&&d.project_kind!=='STANDARD')await c.query('SELECT app.raise_professional_project_sensitivity($1)',[r.id]);
  return r;
 },newId=>projectAction(c,newId));
}
// PATCH omissions retain data. Only supplied local-time changes invalidate the
// old computed instant; DATE_ONLY/DATE_TIME switches remove incompatible precision.
export function mergeActionData(previous:ActionData,supplied:ActionData):ActionData{
 const merged:any={...previous,...supplied};
 for(const prefix of ['planned','reminder','report_back','due','follow_up']){const at=prefix==='planned'?'planned_start_at':prefix+'_at';if((Object.hasOwn(supplied,prefix+'_local')||Object.hasOwn(supplied,prefix+'_timezone'))&&!Object.hasOwn(supplied,at))merged[at]=null;}
 for(const prefix of ['due','follow_up'])if(Object.hasOwn(supplied,prefix+'_kind')){if(merged[prefix+'_kind']==='DATE_ONLY'){if(!Object.hasOwn(supplied,prefix+'_local'))merged[prefix+'_local']=null;if(!Object.hasOwn(supplied,prefix+'_at'))merged[prefix+'_at']=null;}else if(!Object.hasOwn(supplied,prefix+'_date'))merged[prefix+'_date']=null;}
 return merged;
}
function serializeRow(row:any){const data={...row};for(const key of ['id','workspace_id','kind'])delete data[key];for(const [key,value]of Object.entries(data)){if(value instanceof Date)data[key]=key.endsWith('_date')||key==='recurrence_until'?value.toISOString().slice(0,10):value.toISOString();}return data;}
/** Use the final deadline for a finite series and keep a waiting task on its follow-up clock. */
export function taskOverdue(d:ActionData,today:string,zone:string,now=Date.now()){
 if(d.state==='DONE'||d.state==='CANCELLED')return false;
 const until=taskRepeat(d.device_context)?.until;
 const followPast=!!(d.follow_up_at&&Date.parse(d.follow_up_at)<now||d.follow_up_date&&d.follow_up_date<today);
 if(d.state==='WAITING'&&(d.follow_up_at||d.follow_up_date)){
  const future=d.follow_up_at?Date.parse(d.follow_up_at)>=now:d.follow_up_date!>today;
  return followPast||!!(until&&today>until&&!future);
 }
 if(until&&today>until)return true;
 if(until&&['INBOX','READY','IN_PROGRESS'].includes(d.state||'')){
  return followPast||!!(d.due_at&&DateTime.fromISO(d.due_at,{zone}).toISODate()===until&&Date.parse(d.due_at)<now);
 }
 const duePast=!!(d.due_date&&d.due_date<today||d.due_at&&Date.parse(d.due_at)<now);
 if(d.state==='WAITING')return duePast;
 return duePast||followPast||d.due_date!==today&&[d.planned_start_at,d.reminder_at].some(at=>{
  const day=at?DateTime.fromISO(at,{zone}).toISODate():null;
  return !!day&&day<today;
 });
}
export async function projectAction(c:pg.PoolClient,id:string,trash=false,deep=true):Promise<ActionRecord>{
 const r=await actionBase(c,id,{trash}),table=typedTables[r.record_kind as ActionKind];let data:any=table?serializeRow((await c.query(`SELECT * FROM app.${table} WHERE id=$1`,[id])).rows[0]):{};
 if(r.record_kind==='TASK'){
  const deadline=(await c.query('SELECT due_kind,to_char(due_date,\'YYYY-MM-DD\') due_date,due_at,due_local,due_timezone,deadline_note FROM app.deadlines WHERE task_id=$1',[id])).rows[0];data={...data,...(deadline?serializeRow(deadline):{due_kind:null,due_date:null,due_at:null})};
  const tz=await businessZone(c),today=DateTime.now().setZone(tz).toISODate()!;
  const focus=(await c.query('SELECT to_char(focus_date,\'YYYY-MM-DD\') today_focus_date,rank today_focus_rank FROM app.task_focus WHERE task_id=$1 AND user_id=app.actor() AND focus_date=$2',[id,today])).rows[0];Object.assign(data,focus||{today_focus_date:null,today_focus_rank:null});
  data.focus_rank=data.today_focus_rank;
  data.overdue=taskOverdue(data,today,tz);
 }
 if(r.record_kind==='EVENT_SERIES')data.recurrence_rule={frequency:data.recurrence_frequency,interval:data.recurrence_interval,...(data.recurrence_frequency==='WEEKLY'?{weekdays:data.recurrence_weekdays}:{}),...(data.recurrence_count?{count:data.recurrence_count}:{}),...(data.recurrence_until?{until:data.recurrence_until}: {})};
 if(r.record_kind==='EVENT_OCCURRENCE'){
  const series=(await c.query('SELECT recurrence_frequency,recurrence_interval,recurrence_weekdays,recurrence_count,to_char(recurrence_until,\'YYYY-MM-DD\') recurrence_until FROM app.event_series WHERE id=$1',[data.series_id])).rows[0];
  if(!series)throw new AppError(404,'NOT_FOUND');data.recurrence_rule={frequency:series.recurrence_frequency,interval:series.recurrence_interval,...(series.recurrence_frequency==='WEEKLY'?{weekdays:series.recurrence_weekdays}:{}),...(series.recurrence_count?{count:series.recurrence_count}:{}),...(series.recurrence_until?{until:series.recurrence_until}:{})};
  data.must_act_at=data.firmness==='HARD'&&!data.is_all_day?DateTime.fromISO(data.start_at).minus({minutes:data.prep_minutes+data.travel_minutes}).toUTC().toISO():null;
 }
 const source=(await c.query('SELECT s.source_capture_id,r.id visible_id,r.title FROM app.action_sources s LEFT JOIN app.records r ON r.id=s.source_capture_id AND r.workspace_id=s.workspace_id AND r.trashed_at IS NULL WHERE s.target_id=$1 OR s.target_id=$2::uuid ORDER BY (s.target_id=$1) DESC LIMIT 1',[id,r.record_kind==='EVENT_OCCURRENCE'?data.series_id:null])).rows[0];
 const result:ActionRecord={...r,data,source:source?{kind:'CAPTURE',id:source.visible_id||null,available:!!source.visible_id,...(source.visible_id?{title:source.title}:{}),status:source.visible_id?'AVAILABLE':'DELETED_OR_UNAVAILABLE'}:{kind:'MANUAL',available:true}};
 if(r.record_kind==='TASK')result.focus_rank=data.focus_rank;
 if(data.project_id){const p=(await c.query('SELECT id,title,trashed_at FROM app.records WHERE id=$1',[data.project_id])).rows[0];result.project=p?{id:p.id,title:p.title,status:p.trashed_at?'TRASHED':'ACTIVE'}:{id:data.project_id,status:'UNAVAILABLE'};}
 if(deep&&r.record_kind==='CAPTURE')result.derived=(await c.query('SELECT r.id,r.title,r.record_kind FROM app.action_sources s JOIN app.records r ON r.id=s.target_id AND r.workspace_id=s.workspace_id WHERE s.source_capture_id=$1 AND r.trashed_at IS NULL ORDER BY r.created_at',[id])).rows;
 if(deep&&r.record_kind==='PROJECT'){
  const history=await listProjectHandoffs(c,id,{state:trash?'trash':'active'});
  result.handoffs=history.items;result.handoff_total=history.total;result.handoff_next_cursor=history.next_cursor;
  const taskIds=(await c.query('SELECT t.id FROM app.tasks t JOIN app.records r ON r.id=t.id WHERE t.project_id=$1 AND r.trashed_at IS NULL ORDER BY r.updated_at DESC,r.id DESC LIMIT 30',[id])).rows;
  const counts=(await c.query("SELECT count(*)::int total,count(*) FILTER (WHERE t.state NOT IN('DONE','CANCELLED'))::int remaining FROM app.tasks t JOIN app.records r ON (r.workspace_id,r.id)=(t.workspace_id,t.id) WHERE t.project_id=$1 AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL",[id])).rows[0];
  result.task_total=counts.total;result.data.remaining_tasks=counts.remaining;result.data.open_task_count=counts.remaining;result.open_task_count=counts.remaining;
  const {projectActions}=await import('./action-projection');result.tasks=await projectActions(c,taskIds.map(t=>t.id));
 }
 return result;
}

export async function transitionTask(c:pg.PoolClient,actor:string,id:string,key:string,input:{base_version:number;state:TaskState;reason?:string;feedback_note?:string;waiver_reason?:string},dailyCoreWrites=false){
 return actionOperation(c,actor,key,{id,transition:input},async()=>{
  const r=await actionBase(c,id,{lock:true,owner:true});if(r.record_kind!=='TASK')throw dailyCoreWrites?new AppError(403,'RELEASE_READ_ONLY'):new AppError(404,'NOT_FOUND');
  if(r.row_version!==input.base_version)throw new AppError(409,'VERSION_CONFLICT');
  const old=(await c.query('SELECT * FROM app.tasks WHERE id=$1',[id])).rows[0];
  if(!transitions[old.state as TaskState].includes(input.state))throw new AppError(409,'INVALID_TASK_TRANSITION');
  const reason=text(input.reason,1000),feedback=text(input.feedback_note??old.feedback_note),waiver=text(input.waiver_reason,1000);
  if(['DONE','CANCELLED'].includes(old.state)&&!reason.trim())throw new AppError(400,'REOPEN_REASON_REQUIRED');
  if(input.state==='DONE'&&old.task_kind==='BOSS_ASSIGNMENT'&&old.require_feedback&&!(old.state==='SUBMITTED'&&feedback.trim())&&!waiver.trim())throw new AppError(409,'FEEDBACK_OR_EXPLICIT_WAIVER_REQUIRED');
  const endSeries=input.state==='DONE'&&reason.trim()===finishSeriesReason;
  const updated=await bumpAction(c,id,input.base_version,'P02_TASK_STATE_CHANGED');
  await typedUpdate(c,'tasks',id,{state:input.state,feedback_note:feedback});
  await typedInsert(c,'task_state_changes',{id:randomUUID(),workspace_id:r.workspace_id,task_id:id,old_state:old.state,new_state:input.state,changed_by:actor,reason:endSeries?finishSeriesReason:waiver?`EXPLICIT_WAIVER: ${waiver}`:reason});
  if(endSeries&&waiver.trim())await typedInsert(c,'task_changes',{id:randomUUID(),workspace_id:r.workspace_id,task_id:id,field:'FEEDBACK_WAIVER',old_value:null,new_value:{reason:waiver},changed_by:actor});
  if(input.state==='DONE'||input.state==='CANCELLED'||input.state==='WAITING'){
   const tz=await businessZone(c),date=DateTime.now().setZone(tz).toISODate()!;
   await c.query('DELETE FROM app.task_focus WHERE task_id=$1 AND user_id=app.actor() AND focus_date=$2',[id,date]);
   if(input.state==='DONE'&&!endSeries&&taskRepeat(old.device_context))await createNextOccurrence(c,actor,r,old,tz,date);
  }
  return updated;
 },newId=>projectAction(c,newId));
}

export function nextRepeatDate(rule:TaskRepeat,anchor:DateTime) {
 const next=anchor.plus({days:1});
 if(rule.frequency==='DAILY')return next;
 if(rule.frequency==='WEEKDAYS')return next.weekday===6?next.plus({days:2}):next.weekday===7?next.plus({days:1}):next;
 if(rule.frequency==='WEEKLY')return anchor.plus({days:(rule.day!-anchor.weekday+7)%7||7});
 const monthDay=(day:DateTime)=>day.set({day:Math.min(rule.day!,day.daysInMonth!)});
 const current=monthDay(anchor);
 return current>anchor?current:monthDay(anchor.startOf('month').plus({months:1}));
}

/** Advance wall times by calendar days. An explicit stored instant resolves a repeated clock hour. */
function planNextTask(source:ActionData,zone:string,today:string) {
 const rule=taskRepeat(source.device_context);
 if(!rule)return null;
 const dayOf=(stamp:string|null|undefined)=>stamp?DateTime.fromISO(stamp,{zone}).toISODate():null;
 const due=source.due_kind==='DATE_ONLY'?source.due_date:dayOf(source.due_at);
 const original=[due,dayOf(source.planned_start_at)].filter((d):d is string=>!!d).sort().at(-1)||today;
 // UTC here represents an ordinal calendar day, independent of a 23/25-hour DST day.
 const calendar=(date:string)=>DateTime.fromISO(date,{zone:'UTC'});
 const next=nextRepeatDate(rule,calendar(original>today?original:today)),days=next.diff(calendar(original),'days').days;
 if(rule.until&&next.toISODate()!>rule.until)return null;
 const shifted:ActionData={...source,state:'READY'};
 for(const prefix of ['due','follow_up'] as const){
   const key=`${prefix}_date` as const;
   if(source[key])shifted[key]=prefix==='due'?next.toISODate():calendar(source[key]!).plus({days}).toISODate();
 }
 for(const prefix of ['planned','due','follow_up','reminder','report_back'] as const){
   const at=prefix==='planned'?'planned_start_at':`${prefix}_at` as const;
   const local=`${prefix}_local` as const;
   if(!source[local])continue;
   const timezone=source[`${prefix}_timezone`]||zone;
   const originalWall=DateTime.fromISO(source[local]!,{zone:'UTC'});
   const wall=prefix==='due'||prefix==='planned'?next.toISODate()+'T'+originalWall.toFormat('HH:mm:ss'):
    originalWall.plus({days}).toFormat("yyyy-MM-dd'T'HH:mm:ss");
   const resolved=DateTime.fromISO(wall,{zone:timezone});
   if(!resolved.isValid||resolved.toFormat("yyyy-MM-dd'T'HH:mm:ss")!==wall)throw new AppError(409,'NONEXISTENT_LOCAL_TIME');
   const previousOffset=source[at]?DateTime.fromISO(source[at]!,{zone:timezone}).offset:undefined;
   const possible=resolved.getPossibleOffsets().sort((a,b)=>a.toMillis()-b.toMillis());
   const selected=possible.find(time=>time.offset===previousOffset)||possible[0];
   shifted[local]=wall;shifted[at]=selected.toUTC().toISO();
 }
 if(!source.due_kind&&!source.planned_start_at){shifted.due_kind='DATE_ONLY';shifted.due_date=next.toISODate();shifted.due_timezone=zone;}
 return {data:shifted,days};
}

export function repeatTaskData(source:ActionData,zone:string,today:string):ActionData|null {
 return planNextTask(source,zone,today)?.data??null;
}

async function copyRepeatReminders(c:pg.PoolClient,workspace:string,source:string,child:string,days:number){
 // 044 has already materialized the child's own task reminder. Each additional rule belongs to its actor.
 // Try the old UTC offset first when a local clock hour occurs twice. Keep PostgreSQL's timestamp precision.
 const {rows}=await c.query(`WITH eligible AS (
   SELECT j.*, (j.absolute_at AT TIME ZONE j.timezone)+make_interval(days=>$4) AS next_wall,
     j.absolute_at+$4*interval '24 hours' AS same_offset_at
   FROM app.reminder_rules j
   WHERE j.user_id=app.actor() AND j.workspace_id=$1 AND j.source_id=$2
     AND j.enabled AND j.completed_at IS NULL AND NOT j.legacy_intent
     AND (j.anchor='ABSOLUTE' OR (j.anchor IN ('DUE','PLANNED_START')
       AND app.reminder_anchor_time($3,j.anchor,NULL) IS NOT NULL))
  ), shifted AS (
   SELECT e.*,CASE WHEN (same_offset_at AT TIME ZONE timezone)=next_wall THEN same_offset_at
      ELSE next_wall AT TIME ZONE timezone END AS next_at FROM eligible e
  ), inserted AS (
   INSERT INTO app.reminder_rules(id,user_id,workspace_id,source_id,anchor,absolute_at,offset_minutes,timezone,importance,channels)
    SELECT gen_random_uuid(),user_id,workspace_id,$3,anchor,next_at,offset_minutes,timezone,importance,channels FROM shifted
    WHERE anchor<>'ABSOLUTE' OR (next_at AT TIME ZONE timezone)=next_wall RETURNING id
  ), audited AS (
   INSERT INTO authn.audit_events(actor,action,object_id) SELECT app.actor(),'REMINDER_RULE_SAVED',id FROM inserted
  )
  SELECT EXISTS(SELECT FROM shifted WHERE anchor='ABSOLUTE' AND (next_at AT TIME ZONE timezone)<>next_wall) AS nonexistent`,
  [workspace,source,child,days]);
 if(rows[0].nonexistent)throw new AppError(409,'NONEXISTENT_LOCAL_TIME');
}

async function createNextOccurrence(c:pg.PoolClient,actor:string,source:any,task:Record<string,unknown>,tz:string,date:string){
 // The caller holds the source record lock through commit. This durable marker also survives removal of the child.
 const emitted=await c.query("SELECT 1 FROM app.task_changes WHERE workspace_id=$1 AND task_id=$2 AND field='REPEAT_NEXT' LIMIT 1",[source.workspace_id,source.id]);
 if(emitted.rowCount)return;
 const sourceData=(await projectAction(c,source.id,false,false)).data;
 const next=planNextTask(sourceData,tz,date);
 if(!next)return;
 const {data,days}=next;
 if(data.project_id)await validateProjectLink(c,source.workspace_id,data.project_id);
 const child=await insertActionBase(c,actor,source.workspace_id,{kind:'TASK',title:source.title,content:source.content,visibility:source.visibility,data:{}},undefined,source.sensitivity);
 const values=Object.fromEntries(Object.keys(task).filter(k=>actionDataFields.TASK.includes(k)).map(k=>[k,data[k as keyof ActionData]]));
 await typedInsert(c,'tasks',{id:child.id,workspace_id:child.workspace_id,...values,state:'READY',feedback_note:''});
 if(data.due_kind){
  const original=(await c.query('SELECT kind FROM app.deadlines WHERE task_id=$1',[source.id])).rows[0];
  await typedInsert(c,'deadlines',{id:randomUUID(),workspace_id:child.workspace_id,task_id:child.id,
   kind:original?.kind||'INTERNAL',due_kind:data.due_kind,due_date:data.due_date??null,due_at:data.due_at??null,
   due_local:data.due_local??null,due_timezone:data.due_timezone||tz,deadline_note:data.deadline_note||''});
 }
 await copyRepeatReminders(c,child.workspace_id,source.id,child.id,days);
 await c.query(`INSERT INTO app.action_sources(workspace_id,target_id,source_capture_id,source_kind)
  SELECT s.workspace_id,$2,s.source_capture_id,s.source_kind FROM app.action_sources s
  JOIN app.records available ON (available.workspace_id,available.id)=(s.workspace_id,s.source_capture_id)
  WHERE s.target_id=$1 AND available.trashed_at IS NULL`,[source.id,child.id]);
 await typedInsert(c,'task_state_changes',{id:randomUUID(),workspace_id:child.workspace_id,task_id:child.id,old_state:null,new_state:'READY',changed_by:actor,reason:'重复任务的下一次'});
 await typedInsert(c,'task_changes',{id:randomUUID(),workspace_id:source.workspace_id,task_id:source.id,field:'REPEAT_NEXT',old_value:null,new_value:{id:child.id},changed_by:actor});
 await actionChange(c,child,'P02_TASK_CREATED');
}
export async function archiveCapture(c:pg.PoolClient,actor:string,id:string,key:string,version:number){
 return actionOperation(c,actor,key,{id,archive:version},async()=>{const r=await actionBase(c,id,{lock:true,owner:true});if(r.record_kind!=='CAPTURE')throw new AppError(404,'NOT_FOUND');const updated=await bumpAction(c,id,version,'P02_CAPTURE_ARCHIVED');await c.query("UPDATE app.captures SET status='ARCHIVED',archived_at=now() WHERE id=$1",[id]);return updated;},newId=>projectAction(c,newId));
}
export async function setTaskFocus(c:pg.PoolClient,actor:string,id:string,key:string,input:{base_version:number;date:string;rank:number|null}){
 const date=realDate(input.date),rank=integer(input.rank,1,3);
 if(date!==DateTime.now().setZone(await businessZone(c)).toISODate())throw new AppError(400,'TODAY_FOCUS_DATE_REQUIRED');
 return actionOperation(c,actor,key,{id,focus:input},async()=>{
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor+':focus:'+date]);
  const r=await actionBase(c,id,{lock:true,owner:true});if(r.record_kind!=='TASK')throw new AppError(404,'NOT_FOUND');
  const state=(await c.query('SELECT state FROM app.tasks WHERE id=$1',[id])).rows[0].state;if(['DONE','CANCELLED','WAITING'].includes(state)&&rank!==null)throw new AppError(409,'CLOSED_TASK_FOCUS');
  await c.query("DELETE FROM app.task_focus f WHERE user_id=$1 AND focus_date=$2 AND NOT EXISTS(SELECT 1 FROM app.tasks t JOIN app.records r ON r.id=t.id WHERE t.id=f.task_id AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL AND t.state NOT IN('DONE','CANCELLED','WAITING'))",[actor,date]);
  if(rank!==null&&(await c.query('SELECT task_id FROM app.task_focus WHERE user_id=$1 AND focus_date=$2 AND rank=$3 AND task_id<>$4',[actor,date,rank,id])).rowCount)throw new AppError(409,'TODAY_FOCUS_SLOT_USED');
  const updated=await bumpAction(c,id,input.base_version,'P02_TODAY_FOCUS_CHANGED');
  await c.query('DELETE FROM app.task_focus WHERE user_id=$1 AND task_id=$2 AND focus_date=$3',[actor,id,date]);
  if(rank!==null)await typedInsert(c,'task_focus',{user_id:actor,workspace_id:r.workspace_id,task_id:id,focus_date:date,rank});return updated;
 },newId=>projectAction(c,newId));
}
export async function appendHandoff(c:pg.PoolClient,actor:string,id:string,key:string,input:any){
 const allowed=['base_version','session_goal','confirmed_decisions','latest_version_text','open_questions','protected_boundaries','next_step_text','source_refs','create_task','task_date','task_timezone'];
 if(!input||Object.keys(input).some(k=>!allowed.includes(k)))throw new AppError(400,'INVALID_REQUEST');
 if(input.create_task!==undefined&&typeof input.create_task!=='boolean')throw new AppError(400,'INVALID_REQUEST');
 if(input.create_task&&!text(input.next_step_text).trim())throw new AppError(400,'CONTENT_REQUIRED');
 if(!Array.isArray(input.source_refs)||input.source_refs.length>20||new Set(input.source_refs).size!==input.source_refs.length)throw new AppError(400,'INVALID_SOURCE_REFS');
 // Older clients request the server's current day. A board with a displayed
 // day must send both fields, which also become part of the operation hash.
 const scheduled=Object.hasOwn(input,'task_date')||Object.hasOwn(input,'task_timezone');
 if(scheduled){
  if(!input.create_task)throw new AppError(400,'INVALID_REQUEST');
  realDate(input.task_date);zone(input.task_timezone);
 }
 return actionOperation(c,actor,key,{id,handoff:input},async()=>{
  const r=await actionBase(c,id,{lock:true,owner:true});if(r.record_kind!=='PROJECT')throw new AppError(404,'NOT_FOUND');
  for(const source of input.source_refs){const s=await actionBase(c,source);if(s.workspace_id!==r.workspace_id||!['CAPTURE','NOTE','TASK'].includes(s.record_kind))throw new AppError(400,'INVALID_SOURCE_REFS');}
  const updated=await bumpAction(c,id,input.base_version,'P02_HANDOFF_APPENDED'),handoff=randomUUID();
  await typedInsert(c,'handoffs',{id:handoff,workspace_id:r.workspace_id,project_id:id,created_by:actor,...Object.fromEntries(handoffFields.map(k=>[k,text(input[k])]))});
  for(let i=0;i<input.source_refs.length;i++)await typedInsert(c,'handoff_sources',{workspace_id:r.workspace_id,handoff_id:handoff,ordinal:i,source_id:input.source_refs[i]});
  if(input.create_task){
   const tz=await businessZone(c),next=text(input.next_step_text).trim(),day=DateTime.now().setZone(tz).toISODate()!;
   if(scheduled&&(day!==input.task_date||tz!==input.task_timezone))throw new AppError(409,'HANDOFF_DAY_CHANGED');
   await saveSimpleAction(c,actor,r.workspace_id,key+':next-task',{kind:'TASK',title:handoffTitle(next),content:next,
    visibility:'OWNER_ONLY',data:{project_id:r.id,state:'READY',due_kind:'DATE_ONLY',due_date:day,due_timezone:tz}},undefined,r.sensitivity);
  }
  return updated;
 },async newId=>{
  const project=await projectAction(c,newId);
  if(!scheduled)return project;
  // A task can already have moved outside the visible page. Only link the
  // exact child operation when it is also in the actor's project projection.
  const child=await c.query('SELECT response FROM app.operations WHERE actor=$1 AND operation_id=$2 AND workspace_id=$3',
    [actor,key+':next-task',project.workspace_id]);
  const taskId=child.rows[0]?.response?.id;
  const visible=project.tasks?.some(task=>task.id===taskId&&task.workspace_id===project.workspace_id&&task.created_by===actor);
  return {...project,handoff_task_id:visible?taskId:null};
 });
}

const handoffFields=['session_goal','confirmed_decisions','latest_version_text','open_questions',
                     'protected_boundaries','next_step_text'] as const;
type HandoffEdit={base_version:number} & Partial<Record<(typeof handoffFields)[number],string>>;

export async function changeHandoff(c:pg.PoolClient,actor:string,id:string,handoff:string,key:string,
                                    action:'edit'|'delete',input:HandoffEdit){
 return actionOperation(c,actor,key,{id,handoff,action,input},async()=>{
  const project=await actionBase(c,id,{lock:true,owner:true});
  if(project.record_kind!=='PROJECT')throw new AppError(404,'NOT_FOUND');
  if(project.row_version!==input.base_version)throw new AppError(409,'VERSION_CONFLICT');
  const original=(await c.query('SELECT * FROM app.handoffs WHERE workspace_id=$1 AND project_id=$2 AND id=$3',
      [project.workspace_id,id,handoff])).rows[0];
  if(!original)throw new AppError(404,'NOT_FOUND');
  if(action==='edit'){
   const patch=Object.fromEntries(handoffFields.filter(field=>Object.hasOwn(input,field))
      .map(field=>[field,text(input[field])]));
   if(!Object.keys(patch).length)throw new AppError(400,'INVALID_REQUEST');
   if(!handoffFields.some(field=>String(patch[field]??original[field]).trim()) &&
      !(await c.query('SELECT 1 FROM app.handoff_sources WHERE handoff_id=$1 LIMIT 1',[handoff])).rowCount)
    throw new AppError(400,'EMPTY_HANDOFF');
   const names=Object.keys(patch);
   const changed=await c.query(`UPDATE app.handoffs SET ${names.map((name,i)=>name+'=$'+(i+4)).join(',')}
       WHERE workspace_id=$1 AND project_id=$2 AND id=$3`,[project.workspace_id,id,handoff,...Object.values(patch)]);
   if(changed.rowCount!==1)throw new AppError(404,'NOT_FOUND');
  }else{
   const removed=await c.query('DELETE FROM app.handoffs WHERE workspace_id=$1 AND project_id=$2 AND id=$3',
        [project.workspace_id,id,handoff]);
   if(removed.rowCount!==1)throw new AppError(404,'NOT_FOUND');
  }
  return bumpAction(c,id,input.base_version,action==='edit'?'P02_HANDOFF_UPDATED':'P02_HANDOFF_DELETED');
 },newId=>projectAction(c,newId));
}
export async function processCapture(c:pg.PoolClient,actor:string,id:string,key:string,input:{base_version:number;input:ActionInput},saveEvent:(c:pg.PoolClient,actor:string,space:string,key:string,input:ActionInput)=>Promise<ActionRecord>){
 const target=validateActionInput(input.input);if(!['TASK','EVENT_SERIES','NOTE','PROJECT'].includes(target.kind))throw new AppError(400,'INVALID_PROCESS_TARGET');
 return actionOperation(c,actor,key,{id,process:input},async()=>{
  const capture=await actionBase(c,id,{lock:true,owner:true});if(capture.record_kind!=='CAPTURE')throw new AppError(404,'NOT_FOUND');
  if(capture.row_version!==input.base_version)throw new AppError(409,'VERSION_CONFLICT');
  // Linked original text stays solely in Capture. A manual boss source is only
  // accepted when the task has no Capture provenance.
  if(target.kind==='TASK')target.data.source_text='';
  const made=target.kind==='EVENT_SERIES'?await saveEvent(c,actor,capture.workspace_id,key+':target',target):await saveSimpleAction(c,actor,capture.workspace_id,key+':target',target);
  await typedInsert(c,'action_sources',{workspace_id:capture.workspace_id,target_id:made.id,source_capture_id:id,source_kind:'CAPTURE'});
  await bumpAction(c,id,input.base_version,'P02_CAPTURE_PROCESSED');
  await c.query("UPDATE app.captures SET status='PROCESSED',processed_at=now() WHERE id=$1",[id]);
  return made;
 },async newId=>{await actionBase(c,id);return projectAction(c,newId);});
}

/** Immutable (created_at,id) keyset; cursor context binds actor, project and state.
 * PostgreSQL text timestamps preserve microseconds, unlike JS Date serialization.
 */
export async function listProjectHandoffs(c:pg.PoolClient,id:string,q:{cursor?:string;limit?:string;state?:string}={}):Promise<HandoffPage>{
 const project=await actionBase(c,id,{trash:q.state==='trash'});
 if(project.record_kind!=='PROJECT')throw new AppError(404,'NOT_FOUND');
 const limit=q.limit===undefined?30:Number(q.limit);
 if(!Number.isInteger(limit)||limit<1||limit>30)throw new AppError(400,'INVALID_REQUEST');
 const actor=(await c.query('SELECT app.actor() actor')).rows[0].actor;
 const context=payloadHash({actor,id,state:q.state||'active'});let boundary:{time:string;id:string}|null=null;
 if(q.cursor){try{if(q.cursor.length>1600||!/^[-_A-Za-z0-9]+$/.test(q.cursor))throw Error();const parsed=JSON.parse(Buffer.from(q.cursor,'base64url').toString('utf8'));
  if(parsed.context!==context||typeof parsed.time!=='string'||!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::\d{2})?)$/.test(parsed.time)||!DateTime.fromISO(parsed.time.replace(' ','T'),{setZone:true}).isValid||typeof parsed.id!=='string'||! /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(parsed.id))throw Error();
  boundary={time:parsed.time,id:parsed.id};
 }catch{throw new AppError(400,'INVALID_CURSOR');}}
 const hasContent=`(concat_ws('',session_goal,confirmed_decisions,latest_version_text,
  open_questions,protected_boundaries,next_step_text) ~ '[^[:space:]]'
  OR EXISTS(SELECT 1 FROM app.handoff_sources s WHERE s.workspace_id=handoffs.workspace_id AND s.handoff_id=handoffs.id))`;
 const total=(await c.query(`SELECT count(*)::int n FROM app.handoffs WHERE project_id=$1 AND ${hasContent}`,[id])).rows[0].n;
 const rows=(await c.query(`SELECT id,project_id,created_at,created_at::text cursor_time,session_goal,confirmed_decisions,latest_version_text,open_questions,protected_boundaries,next_step_text
  FROM app.handoffs WHERE project_id=$1 AND ${hasContent} AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
  ORDER BY created_at DESC,id DESC LIMIT $4`,[id,boundary?.time||null,boundary?.id||null,limit+1])).rows;
 const has_more=rows.length>limit,selected=rows.slice(0,limit),last=selected.at(-1);
 const sources=(await c.query(`SELECT s.handoff_id,r.id,r.title,(r.id IS NOT NULL) available FROM app.handoff_sources s
  LEFT JOIN app.records r ON r.id=s.source_id AND r.workspace_id=s.workspace_id AND r.trashed_at IS NULL
  WHERE s.handoff_id=ANY($1::uuid[]) ORDER BY s.handoff_id,s.ordinal`,[selected.map(h=>h.id)])).rows;
 const items=selected.map(({cursor_time:_time,...h})=>({...h,source_refs:sources.filter(s=>s.handoff_id===h.id).map(({handoff_id:_id,...source})=>source)}));
 return {items:items as HandoffPage['items'],total,has_more,next_cursor:has_more?Buffer.from(JSON.stringify({context,time:last.cursor_time,id:last.id})).toString('base64url'):null};
}
