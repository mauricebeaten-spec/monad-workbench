import {randomUUID} from 'node:crypto';
import type pg from 'pg';
import {DateTime} from 'luxon';
import {AppError,payloadHash} from './security';
import {actionOperation,bumpAction,businessZone,choice,dateFields,integer,projectAction,saveSimpleAction,text,typedInsert,typedUpdate,zone} from './actions';
import {projectActions} from './action-projection';
import {createP03Record,p03Base,p03Data,p03Reference,requireP03Space,validateP03Input} from './p03-common';
import {professionalCommandFields,professionalFields,professionalKinds,financeKinds,type ProfessionalKind} from '../contracts/p03-professional';
import type {P03Input,P03Record} from '../contracts/p03';
import {bossGroup,bossReportGroup,confirmedDeadline,contractTransition,decimalMoney,explicitBoolean,financeTransition,professionalDate,professionalInstant,requiredText,sharingTransition} from './p03-professional-rules';
export {professionalKinds};
export const professionalTables:Record<ProfessionalKind,string>={CONTRACT_VERSION:'contract_versions',OBLIGATION:'obligations',FINANCE_ITEM:'finance_items',CAPITAL_MILESTONE:'capital_milestones',LEGAL_ENTRY:'legal_entries',CAPITAL_PARTICIPANT:'capital_participants',CAPITAL_MATERIAL_REQUEST:'capital_material_requests',CAPITAL_CONDITION:'capital_conditions',CAPITAL_ISSUE:'capital_issues',CAPITAL_DECISION:'capital_decisions'};
const references:Partial<Record<ProfessionalKind,string[]>>={CONTRACT_VERSION:['contract_record_id','supersedes_version_id','replacement_version_id'],OBLIGATION:['contract_version_id','linked_task_id'],FINANCE_ITEM:['linked_task_id'],CAPITAL_MILESTONE:['project_id','linked_task_id'],LEGAL_ENTRY:['project_id','source_record_id'],CAPITAL_PARTICIPANT:['project_id'],CAPITAL_MATERIAL_REQUEST:['project_id','linked_task_id'],CAPITAL_CONDITION:['project_id'],CAPITAL_ISSUE:['project_id'],CAPITAL_DECISION:['project_id']};
async function projectReference(c:pg.PoolClient,space:string,id:unknown,kind:string){const r=await p03Reference(c,space,id,['PROJECT']);const p=(await c.query('SELECT project_kind FROM app.projects WHERE id=$1',[r.id])).rows[0];if(p?.project_kind!==kind)throw new AppError(400,'PROJECT_KIND_REQUIRED');return r.id;}
async function optionalReference(c:pg.PoolClient,space:string,id:unknown,kinds:readonly string[],existing?:string|null){if(id===undefined||id===null||id==='')return null;if(existing&&id===existing)return existing;return (await p03Reference(c,space,id,kinds)).id;}
async function stateAudit(c:pg.PoolClient,r:any,field:string,oldValue:unknown,newValue:unknown,reason='',basis=''){await typedInsert(c,'professional_state_changes',{id:randomUUID(),workspace_id:r.workspace_id,record_id:r.id,field,old_value:oldValue===null||oldValue===undefined?null:String(oldValue),new_value:String(newValue),reason,basis,changed_by:r.created_by});}

export async function professionalProject(c:pg.PoolClient,row:any,deep=true):Promise<P03Record>{
 if(['TASK','PROJECT'].includes(row.record_kind))return await projectAction(c,row.id,!!row.trashed_at) as unknown as P03Record;
 const projected=(await professionalListProject(c,[row]))[0],data=projected.data;
 if(row.record_kind==='OBLIGATION'){
  if(deep){const history=await professionalHistory(c,row.id,{kind:'confirmations'});data.confirmation_history=history.items;data.confirmation_history_total=history.total;data.confirmation_history_next_cursor=history.next_cursor;}
 }
 if(deep&&['CONTRACT_VERSION','FINANCE_ITEM','CAPITAL_MATERIAL_REQUEST','CAPITAL_CONDITION'].includes(row.record_kind)){const history=await professionalHistory(c,row.id,{kind:'states'});data.state_history=history.items;data.state_history_total=history.total;data.state_history_next_cursor=history.next_cursor;}
 return {...projected,data};
}

/** One typed query per represented kind, then one permission-filtered source query. */
export async function professionalListProject(c:pg.PoolClient,rows:any[]):Promise<P03Record[]>{
 if(!rows.length)return [];
 const typedById=new Map<string,Record<string,any>>();
 for(const kind of professionalKinds){const ids=rows.filter(row=>row.record_kind===kind).map(row=>row.id);if(!ids.length)continue;
  const typed=(await c.query(`SELECT * FROM app.${professionalTables[kind]} WHERE id=ANY($1::uuid[])`,[ids])).rows;
  for(const value of typed)typedById.set(value.id,p03Data(value));
 }
 const sourceIds=[...new Set(rows.flatMap(row=>{const data=typedById.get(row.id);if(!data)throw new AppError(404,'NOT_FOUND');return (references[row.record_kind as ProfessionalKind]||[]).map(field=>data[field]).filter(Boolean);}))];
 const visible=sourceIds.length?(await c.query('SELECT id,workspace_id,title FROM app.records WHERE id=ANY($1::uuid[]) AND trashed_at IS NULL',[sourceIds])).rows:[],visibleById=new Map(visible.map(value=>[value.id,value]));
 return rows.map(row=>{
  const data=typedById.get(row.id)!;
  for(const field of references[row.record_kind as ProfessionalKind]||[]){const candidate=visibleById.get(data[field]),ref=candidate?.workspace_id===row.workspace_id?candidate:undefined;data[field+'_available']=!!ref;if(data[field]&&!ref)data[field]=null;else if(ref)data[field+'_title']=ref.title;}
  if(row.record_kind==='OBLIGATION')data.deadline_label=data.deadline_status==='CONFIRMED'?'已人工确认期限':data.deadline_status==='NOT_APPLICABLE'?'不适用':'待核验期限';
  if(row.record_kind==='FINANCE_ITEM')data.authoritative_source_notice='原财务系统与正式账表为权威来源；工作台只记录人工核验与跟进，不执行收付款。';
  return {...row,data};
 });
}

async function values(c:pg.PoolClient,actor:string,space:string,kind:ProfessionalKind,d:Record<string,any>,old?:Record<string,any>){
 const out:Record<string,any>={};
 if(kind==='CONTRACT_VERSION'){
  out.contract_record_id=await projectReference(c,space,d.contract_record_id,'LEGAL_CONTRACT');out.version_label=requiredText(d.version_label,'VERSION_LABEL_REQUIRED',100);out.source_location_text=requiredText(d.source_location_text,'VERSION_SOURCE_REQUIRED');out.effective_date=professionalDate(d.effective_date);out.signed_date=professionalDate(d.signed_date);out.notes=text(d.notes);
  out.supersedes_version_id=await optionalReference(c,space,d.supersedes_version_id,['CONTRACT_VERSION']);
  if(out.supersedes_version_id){const previous=(await c.query('SELECT contract_record_id FROM app.contract_versions WHERE id=$1',[out.supersedes_version_id])).rows[0];if(previous?.contract_record_id!==out.contract_record_id)throw new AppError(400,'CONTRACT_VERSION_CONTAINER_MISMATCH');}
 }else if(kind==='OBLIGATION'){
  out.contract_version_id=await optionalReference(c,space,d.contract_version_id,['CONTRACT_VERSION'],old?.contract_version_id);
  if(!out.contract_version_id&&!old)throw new AppError(400,'CONTRACT_VERSION_REQUIRED');
  for(const f of ['source_page_or_clause','trigger_condition','calculation_method'])out[f]=text(d[f]);
  out.candidate_date=professionalDate(d.candidate_date);out.timezone=zone(d.timezone||'Asia/Shanghai');out.linked_task_id=await optionalReference(c,space,d.linked_task_id,['TASK'],old?.linked_task_id);
  if(old?.deadline_status==='CONFIRMED'&&['contract_version_id','source_page_or_clause','trigger_condition','calculation_method','timezone'].some(f=>out[f]!==old[f]))throw new AppError(409,'USE_DEADLINE_REVISION');
 }else if(kind==='FINANCE_ITEM'){
  out.finance_kind=choice(d.finance_kind,financeKinds,'OTHER');out.accounting_period=text(d.accounting_period,100);out.amount_numeric=decimalMoney(d.amount_numeric);out.currency_code=requiredText(d.currency_code,'CURRENCY_CODE_REQUIRED',3);
  if(!/^[A-Z]{3}$/.test(out.currency_code))throw new AppError(400,'CURRENCY_CODE_REQUIRED');
  if(['PAYMENT','RECEIPT','INVOICE'].includes(out.finance_kind)&&out.amount_numeric?.startsWith('-'))throw new AppError(400,'NONNEGATIVE_AMOUNT_REQUIRED');
  for(const f of ['source_label','source_version','notes'])out[f]=text(d[f]);
  out.responsible_user_id=d.responsible_user_id?text(d.responsible_user_id,200):null;
  if(out.responsible_user_id&&out.responsible_user_id!==old?.responsible_user_id&&!(await c.query("SELECT 1 FROM app.memberships WHERE workspace_id=$1 AND user_id=$2 AND status='ACTIVE'",[space,out.responsible_user_id])).rowCount)throw new AppError(400,'RESPONSIBLE_MEMBER_UNAVAILABLE');
  out.linked_task_id=await optionalReference(c,space,d.linked_task_id,['TASK'],old?.linked_task_id);
  if(old&&old.finance_kind!==out.finance_kind)throw new AppError(409,'FINANCE_KIND_IMMUTABLE');
  if(old&&['BANK_PAID','COUNTERPARTY_CONFIRMED','RECEIVED','CONFIRMED_RECONCILED'].includes(old.workflow_status)&&['amount_numeric','currency_code'].some(f=>out[f]!==old[f]))throw new AppError(409,'RECORDED_PAYMENT_AMOUNT_PROTECTED');
  if(!old)out.workflow_status=out.finance_kind==='PAYMENT'?'REQUEST_PREPARED':out.finance_kind==='RECEIPT'?'EXPECTED':'OPEN';
  else if(['amount_numeric','currency_code','source_label','source_version'].some(f=>out[f]!==old[f]))Object.assign(out,{verification_status:'UNVERIFIED',verified_by:null,verified_at:null,verification_note:''});
 }else{
  out.project_id=old&&old.project_id===d.project_id?old.project_id:await projectReference(c,space,d.project_id,kind==='LEGAL_ENTRY'?'LEGAL_MATTER':'CAPITAL');
  if(old&&old.project_id!==out.project_id)throw new AppError(409,'PROJECT_CONTAINER_IMMUTABLE');
  if(kind==='CAPITAL_MILESTONE'){
   out.stage=text(d.stage,240);out.status=choice(d.status,['OPEN','IN_PROGRESS','WAITING','DONE','CANCELLED'],'OPEN');out.key_condition=text(d.key_condition);out.decision_needed=d.decision_needed===undefined?false:explicitBoolean(d.decision_needed);out.decision_question=out.decision_needed?requiredText(d.decision_question,'DECISION_QUESTION_REQUIRED'):text(d.decision_question);out.linked_task_id=await optionalReference(c,space,d.linked_task_id,['TASK'],old?.linked_task_id);
   const time=dateFields({...d,due_at:null,due_kind:d.due_local?'DATE_TIME':d.due_date?'DATE_ONLY':null,due_timezone:d.timezone||'Asia/Shanghai'},'due',d.timezone||'Asia/Shanghai');Object.assign(out,{due_date:time.due_date||null,due_at:time.due_at||null,due_local:time.due_local||null,timezone:time.due_timezone});
  }else if(kind==='LEGAL_ENTRY'){
   out.entry_kind=choice(d.entry_kind,['FACT','MATERIAL','PROFESSIONAL_OPINION','OPTION','DECISION','NEXT_STEP'],'FACT');out.occurred_date=professionalDate(d.occurred_date);out.source_label=requiredText(d.source_label,'LEGAL_SOURCE_REQUIRED');out.source_record_id=await optionalReference(c,space,d.source_record_id,['CAPTURE','NOTE']);out.notes=text(d.notes);
  }else if(kind==='CAPITAL_PARTICIPANT'){out.role_text=text(d.role_text,240);out.notes=text(d.notes);
  }else if(kind==='CAPITAL_MATERIAL_REQUEST'){
   out.requested_from=requiredText(d.requested_from,'REQUESTED_FROM_REQUIRED',240);out.requested_at=d.requested_at?professionalInstant(d.requested_at):new Date().toISOString();out.due_date=professionalDate(d.due_date);out.status=choice(d.status,['REQUESTED','PARTIAL','RECEIVED','CANCELLED'],'REQUESTED');out.source_version=text(d.source_version,240);out.source_location_text=text(d.source_location_text);out.linked_task_id=await optionalReference(c,space,d.linked_task_id,['TASK'],old?.linked_task_id);
   if(old&&old.sharing_status!=='INTERNAL'&&['source_version','source_location_text'].some(f=>out[f]!==old[f]))throw new AppError(409,'SHARED_VERSION_IMMUTABLE_CREATE_NEW_REQUEST');
  }else if(kind==='CAPITAL_CONDITION'){
   out.condition_text=requiredText(d.condition_text);out.source_label=text(d.source_label);out.owner_label=text(d.owner_label,240);if(old?.confirmed&&['condition_text','source_label'].some(f=>out[f]!==old[f]))throw new AppError(409,'UNCONFIRM_CONDITION_BEFORE_EDIT');
  }else if(kind==='CAPITAL_ISSUE'){out.owner_label=text(d.owner_label,240);out.status=choice(d.status,['OPEN','IN_PROGRESS','WAITING','RESOLVED','CANCELLED'],'OPEN');out.next_step=text(d.next_step);
  }else if(kind==='CAPITAL_DECISION'){out.question=requiredText(d.question,'DECISION_QUESTION_REQUIRED');out.options_text=text(d.options_text);out.decision=requiredText(d.decision,'EXPLICIT_DECISION_REQUIRED');out.source_note=requiredText(d.source_note,'DECISION_SOURCE_REQUIRED');out.decided_by=actor;}
 }
 return out;
}

export async function saveProfessional(c:pg.PoolClient,actor:string,space:string,key:string,raw:P03Input,id?:string){
 const input=validateP03Input(raw,!!id),kind=input.kind as ProfessionalKind;if(!professionalKinds.includes(kind))throw new AppError(400,'INVALID_PROFESSIONAL_KIND');
 if(Object.keys(input.data).some(k=>!professionalFields[kind].includes(k)))throw new AppError(400,'INVALID_PROFESSIONAL_FIELD');
 return actionOperation(c,actor,key,{space,id,input},async()=>{
  await requireP03Space(c,space,'GOVERNANCE');const before=id?await p03Base(c,id,{owner:true,lock:true}):null;
  if(before&&(before.workspace_id!==space||before.record_kind!==kind))throw new AppError(404,'NOT_FOUND');
  if(before&&before.row_version!==input.base_version)throw new AppError(409,'VERSION_CONFLICT');
  if(before&&raw.sensitivity!==undefined&&raw.sensitivity!==before.sensitivity)throw new AppError(409,'SENSITIVITY_IMMUTABLE');
  if(before&&['CONTRACT_VERSION','LEGAL_ENTRY','CAPITAL_DECISION'].includes(kind))throw new AppError(409,'APPEND_ONLY_CREATE_NEW_RECORD');
  const old=before?p03Data((await c.query(`SELECT * FROM app.${professionalTables[kind]} WHERE id=$1`,[id])).rows[0]):undefined;
  const merged={...old,...input.data};
  if(kind==='CAPITAL_MILESTONE'){
   if(Object.hasOwn(input.data,'due_local')&&!Object.hasOwn(input.data,'due_date'))merged.due_date=null;
   if(Object.hasOwn(input.data,'due_date')&&!Object.hasOwn(input.data,'due_local'))merged.due_local=null;
  }
  const data=await values(c,actor,space,kind,merged,old);
  const r=before?await bumpAction(c,id!,input.base_version!,'P03_'+kind+'_SAVED',input):await createP03Record(c,actor,space,input);
  if(before){await typedUpdate(c,professionalTables[kind],r.id,data);if(old?.verification_status==='VERIFIED'&&data.verification_status==='UNVERIFIED')await stateAudit(c,r,'verification_status','VERIFIED','UNVERIFIED','Amount or source changed');}
  else await typedInsert(c,professionalTables[kind],{id:r.id,workspace_id:space,...data});
  return r;
 },async newId=>professionalProject(c,await p03Base(c,newId)));
}

export async function professionalCommand(c:pg.PoolClient,actor:string,id:string,key:string,command:string,raw:Record<string,any>){
 const allowed=professionalCommandFields[command as keyof typeof professionalCommandFields] as readonly string[]|undefined;
 if(!allowed||!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>k!=='base_version'&&!allowed.includes(k)))throw new AppError(400,'INVALID_PROFESSIONAL_COMMAND');
 const version=integer(raw.base_version,1,2147483647);if(!version)throw new AppError(400,'BASE_VERSION_REQUIRED');
 return actionOperation(c,actor,key,{id,command,input:raw},async()=>{
  const r=await p03Base(c,id,{owner:true,lock:true});await requireP03Space(c,r.workspace_id,'GOVERNANCE');if(r.row_version!==version)throw new AppError(409,'VERSION_CONFLICT');
  const kind=r.record_kind as ProfessionalKind,table=professionalTables[kind],d=table?(await c.query(`SELECT * FROM app.${table} WHERE id=$1`,[id])).rows[0]:null;
  const requireKind=(expected:string|string[])=>{if(!(Array.isArray(expected)?expected:[expected]).includes(r.record_kind))throw new AppError(400,'COMMAND_KIND_MISMATCH');};
  if(command==='project-kind'){
   requireKind('PROJECT');const project_kind=choice(raw.project_kind,['LEGAL_CONTRACT','LEGAL_MATTER','CAPITAL'],'CAPITAL'),old=(await c.query('SELECT project_kind FROM app.projects WHERE id=$1',[id])).rows[0].project_kind;
   if(old!=='STANDARD'&&old!==project_kind)throw new AppError(409,'PROJECT_KIND_IMMUTABLE');await c.query('UPDATE app.projects SET project_kind=$2 WHERE id=$1',[id,project_kind]);await stateAudit(c,r,'project_kind',old,project_kind);
  }else if(command==='boss-decision'){
   requireKind('TASK');const task=(await c.query('SELECT task_kind,needs_decision FROM app.tasks WHERE id=$1',[id])).rows[0];if(task.task_kind!=='BOSS_ASSIGNMENT')throw new AppError(400,'BOSS_ASSIGNMENT_REQUIRED');const needs_decision=explicitBoolean(raw.needs_decision),decision_question=needs_decision?requiredText(raw.decision_question,'DECISION_QUESTION_REQUIRED'):text(raw.decision_question);await typedUpdate(c,'tasks',id,{needs_decision,decision_question});await stateAudit(c,r,'needs_decision',task.needs_decision,needs_decision,decision_question);
  }else if(command==='contract-status'){
   requireKind('CONTRACT_VERSION');const status=contractTransition(d.status,raw.status,raw.explicit_confirmation),reason=requiredText(raw.reason,'STATUS_REASON_REQUIRED');let replacement_version_id=null;
   const signed_date=status==='SIGNED'?professionalDate(raw.signed_date||d.signed_date):d.signed_date;if(status==='SIGNED'&&!signed_date)throw new AppError(400,'SIGNED_DATE_REQUIRED');
   if(status!=='SIGNED'&&raw.signed_date!==undefined)throw new AppError(400,'SIGNED_DATE_ONLY_AT_SIGNATURE');
   if(status==='SUPERSEDED'){
    replacement_version_id=(await p03Reference(c,r.workspace_id,raw.replacement_version_id,['CONTRACT_VERSION'])).id;const target=(await c.query('SELECT contract_record_id,supersedes_version_id FROM app.contract_versions WHERE id=$1',[replacement_version_id])).rows[0];
    if(replacement_version_id===id||target?.contract_record_id!==d.contract_record_id||target?.supersedes_version_id!==id)throw new AppError(400,'REPLACEMENT_MUST_REFERENCE_OLD_VERSION');
   }
   await typedUpdate(c,table,id,{status,...(replacement_version_id?{replacement_version_id}:{}),...(status==='SIGNED'?{signed_date,confirmed_by:actor,confirmed_at:new Date().toISOString()}: {})});await stateAudit(c,r,'status',d.status,status,reason,replacement_version_id||signed_date||'');
  }else if(command==='confirm-deadline'||command==='revise-deadline'){
   requireKind('OBLIGATION');if(command==='confirm-deadline'&&d.deadline_status!=='UNCONFIRMED')throw new AppError(409,'USE_DEADLINE_REVISION');if(command==='revise-deadline'&&d.deadline_status!=='CONFIRMED')throw new AppError(409,'CONFIRMED_DEADLINE_REQUIRED');
   await p03Reference(c,r.workspace_id,d.contract_version_id,['CONTRACT_VERSION']);const confirmed=confirmedDeadline(raw),reason=command==='revise-deadline'?requiredText(raw.reason,'REVISION_REASON_REQUIRED'):'INITIAL_CONFIRMATION',basis=command==='revise-deadline'?requiredText(raw.basis,'REVISION_BASIS_REQUIRED'):confirmed.source_page_or_clause;
   const confirmationId=randomUUID();await typedInsert(c,'obligation_confirmations',{id:confirmationId,workspace_id:r.workspace_id,obligation_id:id,previous_confirmation_id:d.current_confirmation_id,...confirmed,reason,basis,confirmed_by:actor});
   await typedUpdate(c,table,id,{...confirmed,deadline_status:'CONFIRMED',confirmed_by:actor,confirmed_at:new Date().toISOString(),current_confirmation_id:confirmationId});await stateAudit(c,r,'deadline_status',d.deadline_status,'CONFIRMED',reason,basis);
  }else if(command==='deadline-not-applicable'){
   requireKind('OBLIGATION');if(d.deadline_status!=='UNCONFIRMED')throw new AppError(409,'UNCONFIRMED_DEADLINE_REQUIRED');const reason=requiredText(raw.reason);await typedUpdate(c,table,id,{deadline_status:'NOT_APPLICABLE',confirmation_note:reason});await stateAudit(c,r,'deadline_status',d.deadline_status,'NOT_APPLICABLE',reason);
  }else if(command==='verify-deadline-task'){
   requireKind('OBLIGATION');if(d.deadline_status!=='UNCONFIRMED')throw new AppError(409,'UNCONFIRMED_DEADLINE_REQUIRED');if(d.linked_task_id)throw new AppError(409,'TASK_ALREADY_LINKED');
   const task=await saveSimpleAction(c,actor,r.workspace_id,key+':task',{kind:'TASK',title:'核验期限：'+r.title,content:'手工核验来源、起算条件与计算方法；候选日期尚未确认为法律期限。',visibility:r.visibility,data:{state:'READY'}});await typedUpdate(c,table,id,{linked_task_id:task.id});await c.query('SELECT app.raise_obligation_task_sensitivity($1)',[id]);
  }else if(command==='finance-status'){
   requireKind('FINANCE_ITEM');const workflow_status=financeTransition(d.finance_kind,d.workflow_status,raw.workflow_status),reason=requiredText(raw.reason,'STATUS_REASON_REQUIRED'),source_label=requiredText(raw.source_label||d.source_label,'FINANCE_SOURCE_REQUIRED'),source_version=requiredText(raw.source_version||d.source_version,'FINANCE_SOURCE_VERSION_REQUIRED');
   if(['BANK_PAID','COUNTERPARTY_CONFIRMED','RECEIVED','CONFIRMED_RECONCILED'].includes(workflow_status)&&d.amount_numeric===null)throw new AppError(400,'AMOUNT_REQUIRED');
   const sourceChanged=source_label!==d.source_label||source_version!==d.source_version;
   await typedUpdate(c,table,id,{workflow_status,source_label,source_version,...(sourceChanged?{verification_status:'UNVERIFIED',verified_by:null,verified_at:null,verification_note:''}:{})});await stateAudit(c,r,'workflow_status',d.workflow_status,workflow_status,reason,source_label+' / '+source_version);
   if(sourceChanged&&d.verification_status==='VERIFIED')await stateAudit(c,r,'verification_status','VERIFIED','UNVERIFIED','Authoritative source changed');
  }else if(command==='finance-verification'){
   requireKind('FINANCE_ITEM');const verification_status=choice(raw.verification_status,['UNVERIFIED','VERIFIED','DISPUTED'],'UNVERIFIED'),reason=requiredText(raw.reason,'VERIFICATION_NOTE_REQUIRED');
   if(verification_status==='VERIFIED'&&(!d.source_label.trim()||!d.source_version.trim()||d.amount_numeric===null))throw new AppError(400,'VERIFICATION_AMOUNT_AND_SOURCE_REQUIRED');
   await typedUpdate(c,table,id,{verification_status,verified_by:verification_status==='VERIFIED'?actor:null,verified_at:verification_status==='VERIFIED'?new Date().toISOString():null,verification_note:reason});await stateAudit(c,r,'verification_status',d.verification_status,verification_status,reason);
  }else if(command==='condition-confirm'){
   requireKind('CAPITAL_CONDITION');const confirmed=explicitBoolean(raw.confirmed),source_label=requiredText(raw.source_label||d.source_label,'CONDITION_SOURCE_REQUIRED'),reason=requiredText(raw.reason,'CONFIRMATION_NOTE_REQUIRED');await typedUpdate(c,table,id,{confirmed,source_label,confirmed_by:confirmed?actor:null,confirmed_at:confirmed?new Date().toISOString():null,confirmation_note:reason});await stateAudit(c,r,'confirmed',d.confirmed,confirmed,reason,source_label);
  }else if(command==='sharing-status'){
   requireKind(['CONTRACT_VERSION','CAPITAL_MATERIAL_REQUEST']);const sharing_status=sharingTransition(d.sharing_status,raw.sharing_status),note=requiredText(raw.note,'MANUAL_SHARING_NOTE_REQUIRED');
   if(sharing_status==='APPROVED_FOR_SHARING'&&!text(kind==='CONTRACT_VERSION'?d.version_label:d.source_version).trim())throw new AppError(400,'SHARING_VERSION_REQUIRED');
   await typedUpdate(c,table,id,{sharing_status,sharing_changed_by:actor,sharing_changed_at:new Date().toISOString(),sharing_note:note});await stateAudit(c,r,'sharing_status',d.sharing_status,sharing_status,note);
  }
  const result=await bumpAction(c,id,version,'P03_'+command.toUpperCase().replaceAll('-','_'));
  if(command==='project-kind')await c.query('SELECT app.raise_professional_project_sensitivity($1)',[id]);
  return result;
 },async newId=>professionalProject(c,await p03Base(c,newId)));
}

/** Aggregates only rows already readable through record RLS, capped per category. */
export async function professionalToday(c:pg.PoolClient,space?:string){
 const rows=async(table:string,condition:string,order:string)=>(await c.query(`SELECT r.* FROM app.${table} t JOIN app.records r ON r.id=t.id AND r.workspace_id=t.workspace_id JOIN app.workspaces w ON w.id=r.workspace_id WHERE w.type='GOVERNANCE' AND r.trashed_at IS NULL AND ($1::uuid IS NULL OR r.workspace_id=$1) AND ${condition} ORDER BY ${order},r.id LIMIT 12`,[space||null])).rows;
 const timezone=await businessZone(c),date=DateTime.now().setZone(timezone).plus({days:14}).toISODate();
 const candidates=await rows('obligations',"t.deadline_status='UNCONFIRMED'",'r.updated_at DESC');
 const confirmed=(await c.query("SELECT r.* FROM app.obligations t JOIN app.records r ON r.id=t.id AND r.workspace_id=t.workspace_id JOIN app.workspaces w ON w.id=r.workspace_id WHERE w.type='GOVERNANCE' AND r.trashed_at IS NULL AND ($1::uuid IS NULL OR r.workspace_id=$1) AND t.deadline_status='CONFIRMED' AND (t.confirmed_date<=$2::date OR (t.confirmed_datetime AT TIME ZONE $3)::date<=$2::date) ORDER BY COALESCE(t.confirmed_date,(t.confirmed_datetime AT TIME ZONE $3)::date),t.confirmed_datetime NULLS LAST,r.id LIMIT 12",[space||null,date,timezone])).rows;
 const finance=await rows('finance_items',"(t.verification_status IN('UNVERIFIED','DISPUTED') OR t.workflow_status IN('SUBMITTED_FOR_APPROVAL','APPROVED','BANK_PAID','EXPECTED','RECEIVED'))",'r.updated_at DESC');
 const milestones=await rows('capital_milestones',"t.status NOT IN('DONE','CANCELLED')",'t.due_date NULLS LAST,t.due_at NULLS LAST');
 const decisions=await rows('tasks',"t.task_kind='BOSS_ASSIGNMENT' AND t.needs_decision AND t.state NOT IN('DONE','CANCELLED')",'r.updated_at DESC');
 const projected=await professionalListProject(c,[...candidates,...confirmed,...finance,...milestones]),byId=new Map(projected.map(row=>[row.id,row])),select=(rows:any[])=>rows.map(row=>byId.get(row.id)!);
 return {legal_candidates:select(candidates),legal_confirmed:select(confirmed),finance:select(finance),milestones:select(milestones),needs_decision:await projectActions(c,decisions.map(r=>r.id))};
}
type ProfessionalPageQuery={q?:string;cursor?:string;limit?:string};
async function pageContext(c:pg.PoolClient,scope:Record<string,unknown>,q:ProfessionalPageQuery){
 const limit=q.limit===undefined?30:Number(q.limit);if(!Number.isInteger(limit)||limit<1||limit>50)throw new AppError(400,'INVALID_REQUEST');
 const actor=(await c.query('SELECT app.actor() actor')).rows[0].actor,context=payloadHash({...scope,q:q.q||'',actor});let time:string|null=null,id:string|null=null;
 if(q.cursor){try{if(q.cursor.length>1600)throw Error();const value=JSON.parse(Buffer.from(q.cursor,'base64url').toString('utf8'));if(value.v!==1||value.context!==context||typeof value.time!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.time)||!DateTime.fromISO(value.time).isValid||typeof value.id!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id))throw Error();time=value.time;id=value.id;}catch{throw new AppError(400,'INVALID_CURSOR');}}
 // Preserve PostgreSQL microseconds: JavaScript Date would collapse adjacent rows.
 return {limit,time,id,next:(hasMore:boolean,last:any)=>hasMore&&last?Buffer.from(JSON.stringify({v:1,context,time:last.cursor_time,id:last.id})).toString('base64url'):null};
}
export async function professionalBossReport(c:pg.PoolClient,space:string,q:ProfessionalPageQuery={}){
 await requireP03Space(c,space,'GOVERNANCE');const page=await pageContext(c,{space,type:'boss-report'},q),query='%'+text(q.q,200).replace(/[\\%_]/g,'\\$&')+'%';
 const from="FROM app.tasks t JOIN app.records r ON r.id=t.id AND r.workspace_id=t.workspace_id WHERE r.workspace_id=$1 AND r.trashed_at IS NULL AND t.task_kind='BOSS_ASSIGNMENT' AND t.state<>'CANCELLED' AND (r.title ILIKE $2 ESCAPE '\\' OR r.content ILIKE $2 ESCAPE '\\')";
 const counts=(await c.query(`SELECT count(*)::int total,count(*) FILTER(WHERE t.state='DONE')::int completed,count(*) FILTER(WHERE t.state NOT IN('DONE','WAITING'))::int in_progress,count(*) FILTER(WHERE t.state='WAITING')::int blocked_waiting,count(*) FILTER(WHERE t.needs_decision AND t.state<>'DONE')::int needs_decision ${from}`,[space,query])).rows[0];
 const rows=(await c.query(`SELECT r.id,t.state,t.needs_decision,to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') cursor_time ${from} AND ($3::timestamptz IS NULL OR (r.created_at,r.id)<($3::timestamptz,$4::uuid)) ORDER BY r.created_at DESC,r.id DESC LIMIT $5`,[space,query,page.time,page.id,page.limit+1])).rows,has_more=rows.length>page.limit;
 const projected=await projectActions(c,rows.slice(0,page.limit).map(row=>row.id));
 return {internal_draft:true,sent:false,total:counts.total,counts:{completed:counts.completed,in_progress:counts.in_progress,blocked_waiting:counts.blocked_waiting,needs_decision:counts.needs_decision},has_more,next_cursor:page.next(has_more,rows[page.limit-1]),items:projected.map(row=>({...row,group:bossGroup(row.data.state!),report_groups:bossReportGroup(row.data.state!,!!row.data.needs_decision)}))};
}
export async function professionalHistory(c:pg.PoolClient,id:string,q:ProfessionalPageQuery&{kind?:string}={}){
 const record=await p03Base(c,id,{anyState:true});await requireP03Space(c,record.workspace_id,'GOVERNANCE');const kind=choice(q.kind,['confirmations','states'],record.record_kind==='OBLIGATION'?'confirmations':'states');
 if(kind==='confirmations'&&record.record_kind!=='OBLIGATION')throw new AppError(400,'CONFIRMATION_HISTORY_REQUIRES_OBLIGATION');
 const page=await pageContext(c,{id,kind,type:'professional-history'},q),table=kind==='confirmations'?'obligation_confirmations':'professional_state_changes',field=kind==='confirmations'?'obligation_id':'record_id',time=kind==='confirmations'?'confirmed_at':'changed_at';
 const total=(await c.query(`SELECT count(*)::int n FROM app.${table} WHERE ${field}=$1`,[id])).rows[0].n;
 const rows=(await c.query(`SELECT *,to_char(${time} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') cursor_time FROM app.${table} WHERE ${field}=$1 AND ($2::timestamptz IS NULL OR (${time},id)<($2::timestamptz,$3::uuid)) ORDER BY ${time} DESC,id DESC LIMIT $4`,[id,page.time,page.id,page.limit+1])).rows,has_more=rows.length>page.limit,selected=rows.slice(0,page.limit);
 const actorIds=[...new Set(selected.map(row=>kind==='confirmations'?row.confirmed_by:row.changed_by))];
 // Only audit actors from the already-authorized history page are resolved.
 const actors=actorIds.length?(await c.query('SELECT id,name FROM authn."user" WHERE id=ANY($1::text[])',[actorIds])).rows:[],actorNames=new Map(actors.map(row=>[row.id,row.name]));
 // Supersession audit stores a controlled source identity. It must have the
 // same current authorization as replacement_version_id on the main DTO.
 const controlledBasis=(row:any)=>kind==='states'&&record.record_kind==='CONTRACT_VERSION'&&row.field==='status'&&row.new_value==='SUPERSEDED';
 const sourceIds=[...new Set(selected.filter(controlledBasis).map(row=>row.basis).filter(value=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)))];
 const visible=sourceIds.length?(await c.query("SELECT id FROM app.records WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND record_kind='CONTRACT_VERSION' AND trashed_at IS NULL",[record.workspace_id,sourceIds])).rows:[],visibleIds=new Set(visible.map(row=>row.id));
 return {kind,total,has_more,next_cursor:page.next(has_more,selected.at(-1)),items:selected.map(({cursor_time:_cursor_time,...row})=>{const item:Record<string,any>={id:row.id,...p03Data(row),actor_name:actorNames.get(kind==='confirmations'?row.confirmed_by:row.changed_by)||'已记录操作者'};if(controlledBasis(row)){item.basis_available=visibleIds.has(row.basis);if(!item.basis_available)item.basis='来源不可用';}return item;})};
}
