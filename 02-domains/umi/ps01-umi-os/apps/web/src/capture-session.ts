import {TodayEdits,TodayWrites} from './today-edits';
import {capturePlan} from './capture-payload';
import {handoffTitle} from '../../../packages/contracts/task-state';
import {DateTime} from 'luxon';
import type {ActionInput,ActionRecord} from '../../../packages/contracts/p02';
import {triageKinds,type TodayCandidate} from '../../../packages/contracts/task-waiting';

type Surface='quick'|'today';
export type CaptureRow=TodayCandidate & {
 key:string;ruleKey:string;taskId?:string;attempted?:boolean;error?:string;repeatContext?:string;autoDate?:boolean;
};
export type Review={
 saving?:string;rows:CaptureRow[];kind:'text'|'audio'|'lines'|'calendar';calendarDay?:string;original:string;stamp:number;zone:string;done:number;confirmed?:string[];
};
type Ticket={input:ReturnType<typeof directInput>;stamp:number;key:string;busy:boolean};
export type ManualTicket={subject:string;draft:ActionInput&{space:string};key:string;signature:string;stamp:number};
type Snapshot={
 text:string;place:string;stamp:number;direct?:Ticket;review?:Review;manual?:ManualTicket;
};
const fresh=():Snapshot=>({text:'',place:'',stamp:0});
export function directInput(text:string,space:string,date:string,zone:string){
 return {space,body:{kind:'TASK',title:text.trim(),content:'',visibility:'OWNER_ONLY',
  data:{state:'READY',due_kind:'DATE_ONLY',due_date:date,due_timezone:zone}} as const};
}
export type DirectInput=ReturnType<typeof directInput>;
export function sameRequest(left:DirectInput,right:DirectInput){
 return left.space===right.space&&left.body.title===right.body.title&&
  left.body.data.due_date===right.body.data.due_date&&left.body.data.due_timezone===right.body.data.due_timezone;
}

// While a write is unresolved, protect the same subject in other capture surfaces.
export function subject(space:string,kind:string,title:string){
 return JSON.stringify([space,kind,title.trim()]);
}
function rowSubject(row:CaptureRow,zone:string){
 const plan=capturePlan(row,zone);
 return subject(row.workspace_id,plan.kind,plan.body.title);
}
function payloadOf(row:CaptureRow,zone:string){return JSON.stringify(capturePlan(row,zone));}
export function duplicateItems(items:CaptureRow[],zone:string,confirmed:string[]=[]){
 const seen=new Set(confirmed);
 for(const row of items){
  const fingerprint=payloadOf(row,zone);
  if(seen.has(fingerprint))return true;
  seen.add(fingerprint);
 }
 return false;
}

// One grant in one window. Never serialise text to disk, shared caches or browser storage.
export class CaptureWindow {
 readonly boardWrites=new TodayWrites();
 private pages=new Map<string,CapturePage>();
 private listeners=new Set<()=>void>();
 private retired=false;
 private summary='';
 listen=(listener:()=>void)=>{this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};};
 active=()=>!this.retired;
 dirty=()=>!!this.summary;
 resume=(scope:string)=>!!this.pages.get('quick/'+scope)?.dirty();
 private notify=()=>{
  const next=JSON.stringify([...this.pages].filter(([,p])=>p.dirty()||p.board.dirty()).map(([key])=>key));
  const value=next==='[]'?'':next;
  if(this.summary===value)return;
  this.summary=value;this.listeners.forEach(fn=>fn());
 };
 private conflict=(page:CapturePage,input:string)=>{
  for(const other of this.pages.values()){
   if(other===page)continue;
   const {direct,manual,review}=other.get();
   if(direct&&subject(direct.input.space,'TASK',direct.input.body.title)===input||manual?.subject===input)return true;
   if(review&&review.rows.some(row=>(review.saving||row.attempted)&&rowSubject(row,review.zone)===input))return true;
  }
  return false;
 };
 at(surface:Surface,scope:string){
  const key=surface+'/'+scope;
  if(!this.pages.has(key)){
   const p=new CapturePage(this.notify,this.conflict);
   if(this.retired)p.retire();else this.pages.set(key,p);
   return p;
  }
  return this.pages.get(key)!;
 }
 retire(){
  this.retired=true;this.boardWrites.retire();
  for(const page of this.pages.values())page.retire();
  this.pages.clear();this.notify();this.listeners.clear();
 }
}

export class CapturePage {
 readonly board=new TodayEdits(()=>this.changed());
 readonly id=crypto.randomUUID();
 active=()=>!this.retired;
 private snapshot=fresh();
 private listeners=new Set<()=>void>();
 private retired=false;
 constructor(private changed:()=>void,private conflict:(owner:CapturePage,input:string)=>boolean){}
 get=()=>this.snapshot;
 dirty=()=>!!(this.snapshot.text||this.snapshot.direct||this.snapshot.review||this.snapshot.manual);
 listen=(listener:()=>void)=>{this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};};
 private update(value:Snapshot){
  if(this.retired)return;
  this.snapshot=value;
  this.changed();this.listeners.forEach(fn=>fn());
 }
 edit(text:string,place:string){
  const s=this.snapshot;
  if(s.text!==text||s.place!==place)this.update({...s,text,place,stamp:s.stamp+1});
 }
 claim(input:DirectInput){
  const s=this.snapshot,old=s.direct;
  if(this.retired||s.review||s.manual||old?.busy)throw Error('请先核对上一笔记录。');
  if(old&&!sameRequest(input,old.input))throw Error('请先核对上一笔保存结果，再提交新内容。');
  if(!old&&(!input.body.title||input.body.title!==s.text.trim()||input.space!==s.place))throw Error('输入已变化，请重新核对。');
  if(this.conflict(this,subject(input.space,'TASK',input.body.title)))throw Error('另一处速记正在保存或等待核对相同的待办，请回原处核对。');
  const ticket:Ticket={input,stamp:old?.stamp??s.stamp,key:old?.key??crypto.randomUUID(),busy:true};
  this.update({...s,direct:ticket});
  return ticket;
 }
 unsent(ticket:Ticket){
  if(this.snapshot.direct===ticket)this.update({...this.snapshot,direct:undefined});
 }
 uncertain(ticket:Ticket){
  if(this.snapshot.direct===ticket)this.update({...this.snapshot,direct:{...ticket,busy:false}});
 }
 private finish(stamp:number,clear=true){
  const s=this.snapshot,untouched=s.stamp===stamp&&clear;
  this.update(untouched?{...fresh(),stamp:s.stamp+1}:{text:s.text,place:s.place,stamp:s.stamp});
  return untouched;
 }
 accept(ticket:Ticket){
  if(ticket!==this.snapshot.direct||!ticket.busy)return false;
  return this.finish(ticket.stamp);
 }
 reconcile(){
  const d=this.snapshot.direct;
  if(d&&!d.busy)this.finish(d.stamp);
 }
 manual(ticket:ManualTicket){
  const prev=this.snapshot.manual;
  if(this.retired||this.snapshot.direct||this.snapshot.review||
   (prev&&(prev.key!==ticket.key||prev.signature!==ticket.signature))||this.conflict(this,ticket.subject))return false;
  this.update({...this.snapshot,manual:ticket});return true;
 }
 cancelManual(key:string){
  if(this.snapshot.manual?.key===key)this.update({...this.snapshot,manual:undefined});
 }
 finishManual(key:string){
  const m=this.snapshot.manual;
  if(m&&m.key===key)this.finish(m.stamp);
 }
 begin(review:Review){
  const s=this.snapshot;
  if(s.direct||s.manual||s.review||review.stamp!==s.stamp||this.retired)throw Error('速记已变化，请重新核对。');
  this.update({...s,review});
 }
 claimReview(review:Review){
  if(this.retired||this.snapshot.review!==review||review.saving||!review.rows.length)throw Error('本组正在保存或内容已变化。');
  if(duplicateItems(review.rows,review.zone,review.confirmed))throw Error('有完全相同的事项，请核对本批已保存的记录和剩余项。');
  for(const row of review.rows){
   const input=rowSubject(row,review.zone);
   if(this.conflict(this,input))throw Error('另一处速记中有同名事项正在保存或待核对，请先回原处确认。');
  }
  const saving=crypto.randomUUID();
  this.update({...this.snapshot,review:{...review,saving}});
  return saving;
 }
 private owns(owner:Review|string){
  const r=this.snapshot.review;
  if(!r||this.retired)return false;
  return typeof owner==='string'?r.saving===owner:owner===r&&!r.saving;
 }
 change(owner:Review|string,fn:(value:Review)=>Review){
  const s=this.snapshot;
  if(s.review&&this.owns(owner))this.update({...s,review:fn(s.review)});
 }
 completeRow(owner:string,row:CaptureRow){
  this.change(owner,r=>r.rows.some(d=>d.key===row.key)?{
   ...r,done:r.done+1,rows:r.rows.filter(d=>d.key!==row.key),
   confirmed:[...(r.confirmed??[]),payloadOf(row,r.zone)]
  }:r);
 }
 release(owner:string){
  this.change(owner,r=>({...r,saving:undefined}));
 }
 finishReview(owner:Review|string,saved:boolean){
  const r=this.snapshot.review;
  if(!r||!this.owns(owner))return false;
  return this.finish(r.stamp,saved&&r.kind!=='audio');
 }
 retire(){this.retired=true;this.snapshot=fresh();this.board.retire();this.listeners.clear();}
}

const record=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&!!value&&!Array.isArray(value);
const identifier=(s:unknown):s is string=>typeof s==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s);
function unconfirmed():never{throw Error('UNCONFIRMED_RECORD');}
export function matchSmallReceipt(value:unknown){
 if(!record(value)||!identifier(value.id)||typeof value.row_version!=='number'||!Number.isSafeInteger(value.row_version)||
    value.row_version<1||value.trashed_at!=null||value.deleted_at!=null||value.quarantined_at!=null||value.error)return unconfirmed();
 return value.id;
}
type Expected={kind:string;title?:string;content:string;visibility:string;data?:object};
const instantPattern=/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
function instantMillis(value:unknown){
 if(typeof value!=='string'||!instantPattern.test(value))return unconfirmed();
 const parsed=DateTime.fromISO(value,{setZone:true});
 if(!parsed.isValid||parsed.year<1)return unconfirmed();
 return parsed.toMillis();
}

const taskDefaults:Record<string,unknown>={
 needs_decision:false,decision_question:'',task_kind:'STANDARD',expected_outcome:'',source_text:'',
 collaborators_text:'',feedback_note:'',require_feedback:false,is_commitment:false,commitment_direction:null,
 counterparty_label:'',project_id:null,estimated_minutes:null,planned_duration_minutes:null,device_context:'',
 focus_level:'',priority:0,due_kind:null,due_date:null,deadline_note:'',follow_up_kind:null,follow_up_date:null
};
const projectDefaults:Record<string,unknown>={
 project_kind:'STANDARD',goal:'',stage:'',recent_outcome:'',blocker:'',next_step_text:'',acceptance_criteria:''
};
function confirmTimes(requested:Record<string,unknown>,data:Record<string,unknown>){
 for(const field of ['due','reminder','planned','follow_up','report_back']){
  const local=requested[field+'_local'],zone=requested[field+'_timezone'];
  const instant=data[field==='planned'?'planned_start_at':field+'_at'];
  if(!local){
   if(data[field+'_local']!=null||instant!=null)return unconfirmed();
   continue;
  }
  if(typeof local!=='string'||typeof zone!=='string'||data[field+'_local']!==local||data[field+'_timezone']!==zone)return unconfirmed();
  const wall=DateTime.fromISO(local,{zone});
  const format=local.length===16?"yyyy-MM-dd'T'HH:mm":"yyyy-MM-dd'T'HH:mm:ss";
  if(!wall.isValid||wall.toFormat(format)!==local)return unconfirmed();
  const options=wall.getPossibleOffsets().map(x=>x.toMillis()).sort((a,b)=>a-b);
  if(options.length>1&&requested.ambiguity!=='EARLIER'&&requested.ambiguity!=='LATER')return unconfirmed();
  if(instantMillis(instant)!==(requested.ambiguity==='LATER'?options.at(-1):options[0]))return unconfirmed();
 }
}
export function matchAction(value:unknown,actor:string,space:string,body:Expected){
 const id=matchSmallReceipt(value);
 if(!record(value)||value.created_by!==actor||value.workspace_id!==space||value.record_kind!==body.kind||
    value.title!==body.title||value.content!==body.content||value.visibility!==body.visibility)return unconfirmed();
 const data=value.data;
 if(body.kind==='TASK'||body.kind==='PROJECT'){
  if(!record(data))return unconfirmed();
  const requested=(body.data??{}) as Record<string,unknown>;
  if(body.kind==='TASK')confirmTimes(requested,data);
  for(const [field,expected] of Object.entries(requested)){
   if(expected==null||field==='ambiguity'||field==='commitment_direction'&&!requested.is_commitment)continue;
   if(field.endsWith('_timezone')){
    const prefix=field.slice(0,-9);
    if(!requested[prefix+'_kind']&&!requested[prefix+'_local'])continue;
   }
   if(data[field]!==expected)return unconfirmed();
  }
  for(const [field,fallback] of Object.entries(body.kind==='TASK'?taskDefaults:projectDefaults)){
   const omitted=field==='commitment_direction'&&!requested.is_commitment||requested[field]==null;
   if(omitted&&data[field]!==undefined&&data[field]!==fallback)return unconfirmed();
  }
 }
 return id;
}
export type BoardHandoff={base_version:number;next_step_text:string;source_refs:string[];
 create_task?:boolean;task_date?:string;task_timezone?:string};
export function matchHandoff(value:ActionRecord&{handoff_task_id?:string|null},actor:string,space:string,project:string,body:BoardHandoff){
 const first=value?.handoffs?.[0];
 if(matchSmallReceipt(value)!==project||value.record_kind!=='PROJECT'||value.created_by!==actor||
    value.workspace_id!==space||value.row_version!==body.base_version+1||
    first?.project_id!==project||first.next_step_text!==body.next_step_text)return unconfirmed();
 if(body.create_task){
  const child=value.tasks?.find(row=>row.id===value.handoff_task_id);
  if(!body.task_date||!body.task_timezone||child?.row_version!==1)return unconfirmed();
  matchAction(child,actor,space,{kind:'TASK',title:handoffTitle(body.next_step_text),content:body.next_step_text,
    visibility:'OWNER_ONLY',data:{project_id:project,state:'READY',due_kind:'DATE_ONLY',due_date:body.task_date,due_timezone:body.task_timezone}});
 }
 return project;
}
export function matchRule(value:unknown,actor:string,space:string,source:string,taskKey:string,ruleKey:string,instant:string,zone:string){
 const id=matchSmallReceipt(value);
 if(!record(value)||value.user_id!==actor||value.workspace_id!==space||value.source_id!==source||
   value.task_key!==taskKey||value.operation_key!==ruleKey||value.anchor!=='ABSOLUTE'||
   value.offset_minutes!==0||value.importance!=='NORMAL'||value.enabled!==true||value.completed_at||value.timezone!==zone||
   instantMillis(value.absolute_at)!==instantMillis(instant))return unconfirmed();
 return id;
}
export function matchLearning(value:unknown,actor:string,space:string,title:string,text:string){
 const id=matchSmallReceipt(value);
 if(!record(value)||value.owner_id!==actor||value.workspace_id!==space||value.projection_schema!=='learning.v1'||!record(value.data)||
    value.data.kind!=='LEARNING'||value.data.title!==title||value.data.visibility!=='OWNER_ONLY'||
    !identifier(value.data.version_id)||value.data.learning_type!=='SKILL'||value.data.ability_state!=='SEEN'||
    !Array.isArray(value.data.sections)||value.data.sections.length!==1||!record(value.data.sections[0])||
    value.data.sections[0].content_origin!=='PERSONAL_UNDERSTANDING'||value.data.sections[0].text!==text)return unconfirmed();
 return id;
}

export function linesForReview(text:string,space:string,day:string):TodayCandidate[]{
 const lines=text.split(/\r\n?|\n/u).map(s=>s.trim()).filter(Boolean);
 if(lines.length<2||lines.length>8)throw Error('每次可拆 2 至 8 行，空行不计。请分段处理，原文已保留。');
 if(new Set(lines).size!==lines.length)throw Error('有内容完全相同的行，请核对后再拆分。');
 if(lines.some(s=>s.length>240||/[\u0000-\u001f\u007f-\u009f]/u.test(s)))throw Error('每行最多 240 字，请去掉制表符等特殊字符。');
 return lines.map(title=>({kind:'TASK',title,workspace_id:space,due_date:day}));
}
function invalid():never{throw Error('INVALID_CAPTURE_RESULT');}
export function checkItems(items:unknown,scope:string,spaces:string[]):TodayCandidate[]{
 if(!Array.isArray(items)||!items.length||items.length>8)return invalid();
 return items.map(row=>{
  if(!record(row)||typeof row.workspace_id!=='string'||!spaces.includes(row.workspace_id)||scope&&scope!==row.workspace_id||
    !triageKinds.some(k=>k===row.kind)||typeof row.title!=='string'||!row.title.trim()||row.title.length>240||/[\r\n\t]/u.test(row.title))return invalid();
  const allowed:Record<string,number>={title:240,kind:20,content:2000,workspace_id:64};
  if(['TASK','WAIT_ME','WAIT_THEM','REMINDER'].includes(String(row.kind))){
   allowed.due_date=10;allowed.time_hm=5;
   const day=row.due_date,t=row.time_hm;
   if(day!=null&&(typeof day!=='string'||!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||
     new Date(day).toISOString().slice(0,10)!==day))return invalid();
   if(t!=null&&(typeof t!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)))return invalid();
  }
  if(row.kind==='WAIT_ME'||row.kind==='WAIT_THEM')allowed.counterparty_label=120;
  if(row.kind==='PROJECT'){allowed.goal=500;allowed.next_step_text=500;}
  for(const [name,v] of Object.entries(row)){
   if(!Object.hasOwn(allowed,name))return invalid();
   if(v===null&&(name==='due_date'||name==='time_hm'))continue;
   if(typeof v!=='string'||v.length>allowed[name]||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(v))return invalid();
  }
  return row as unknown as TodayCandidate;
 });
}
