import {CaptureHub,type GlobalCaptureProps} from './capture-hub';
import {LearningBacklinks} from './on-demand';
import {dailyMode,readOnlyView,coreWrites} from './read-only-view';
import {dailyWriteAction} from '../../../packages/contracts/daily-writes.mjs';
import {nativeAndroid} from './native-device';
import {ReminderDetails,ReminderPresets} from './reminder-details';
import {TaskTools,taskRef,needsCompletionFeedback,ProjectTaskInline,ProjectTaskCount,reopenReason} from './task-workflows';
import {RepeatSelect,repeatExecutionDay,startRepeatToday} from './task-repeat-fields';
import {ProjectTasks} from './project-tasks';
import {deviceText,firstRepeatDate,taskRepeat,withTaskRepeat} from '../../../packages/contracts/task-state';
import {TaskStatePicker} from './task-state-picker';
import {DeletedTaskSources} from './on-demand';
import {captureTitle} from '../../../packages/contracts/task-state';
import {forwardRef,useEffect,useImperativeHandle,useRef,useState} from 'react';
import {DateTime} from 'luxon';
import {capturePost} from './capture-submit';
import {matchAction,subject} from './capture-session';
import {ApiError,api,rawApi,Icon,Modal,message,type Space,type User} from './shared';
import type {ActionData,ActionInput,ActionKind,ActionPage,ActionRecord,Conflict,Handoff,HandoffPage,TaskState} from '../../../packages/contracts/p02';
import {businessDate,instant,kindLabels,stateLabels,transitions} from './action-common';
export type ActionEditorHandle={leave:(next:()=>void)=>void};
type Draft=ActionInput&{space:string};
const writableFields=new Set(['needs_decision','decision_question','capture_kind','status','state','task_kind','expected_outcome','source_text','collaborators_text','feedback_note','require_feedback','planned_start_at','planned_duration_minutes','planned_local','planned_timezone','due_kind','due_date','due_at','due_local','due_timezone','deadline_note','reminder_at','reminder_local','reminder_timezone','follow_up_kind','follow_up_date','follow_up_at','follow_up_local','follow_up_timezone','report_back_at','report_back_local','report_back_timezone','is_commitment','commitment_direction','counterparty_label','project_id','estimated_minutes','device_context','focus_level','priority','goal','stage','recent_outcome','blocker','next_step_text','acceptance_criteria','timezone','is_all_day','start_local','end_local','firmness','location_text','prep_minutes','travel_minutes','recurrence_rule','ambiguity']);
const kindFields:Partial<Record<ActionKind,string[]>>={CAPTURE:['capture_kind'],NOTE:[],PROJECT:['project_kind','goal','stage','status','recent_outcome','blocker','next_step_text','acceptance_criteria'],EVENT_SERIES:['timezone','ambiguity','is_all_day','start_local','end_local','firmness','location_text','prep_minutes','travel_minutes','recurrence_rule','reminder_local','reminder_timezone']};
const writableData=(data:ActionData,kind:ActionKind):ActionData=>{const allowed=kindFields[kind==='EVENT_OCCURRENCE'?'EVENT_SERIES':kind];return Object.fromEntries(Object.entries(data).filter(([key])=>(allowed?allowed.includes(key):writableFields.has(key))&&!['planned_start_at','due_at','reminder_at','follow_up_at','report_back_at'].includes(key)));};
function rebaseLocal(value:string|null|undefined,from:string|null|undefined,to:string|null|undefined){if(!value||!from||!to)return value;const a=DateTime.fromISO(from,{zone:'UTC'}),b=DateTime.fromISO(to,{zone:'UTC'}),v=DateTime.fromISO(value,{zone:'UTC'});if(!a.isValid||!b.isValid||!v.isValid)return value;const shifted=v.plus(b.diff(a));return value.includes('T')?shifted.toFormat("yyyy-MM-dd'T'HH:mm"):shifted.toISODate()!;}
function defaultData(kind:ActionKind,tz:string):ActionData{return kind==='TASK'?{state:'INBOX',task_kind:'STANDARD',due_timezone:tz,planned_timezone:tz,follow_up_timezone:tz,reminder_timezone:tz,report_back_timezone:tz}:kind==='EVENT_SERIES'?{timezone:tz,is_all_day:false,firmness:'HARD',recurrence_rule:{frequency:'NONE',interval:1}}:kind==='PROJECT'?{status:'ACTIVE'}:kind==='CAPTURE'?{capture_kind:'MANUAL_TEXT'}:{};}
export const ActionEditor=forwardRef<ActionEditorHandle,{finishSeries?:boolean;sameActor:()=>boolean;record:ActionRecord|null;kind:ActionKind;space:string;defaults?:Partial<ActionData>;initialText?:{title:string;content:string};globalCapture?:GlobalCaptureProps;spaces:Space[];user:User;close:()=>void;saved:(record:ActionRecord,created:boolean,mainSubmit?:boolean)=>void;open:(id:string)=>void;lifecycle:(record:ActionRecord)=>void;purge:(record:ActionRecord)=>void;showProjectTasks:(record:ActionRecord)=>void}>(function ActionEditor({finishSeries=false,sameActor,record,kind,space,defaults,initialText,globalCapture,spaces,user,close,saved,open,lifecycle,purge,showProjectTasks},ref){
 const restored=globalCapture?.slot.get().manual;
 const captureWorking=useRef(false);
 const initial:Draft=restored?.draft??{kind:record?.record_kind||kind,space:record?.workspace_id||space,title:record?.title||initialText?.title||'',content:record?.content||initialText?.content||'',visibility:record?.visibility||'OWNER_ONLY',data:record?.data||{...defaultData(kind,user.timezone),...defaults}};
 const [scheduleOpen,setScheduleOpen]=useState(()=>Boolean(initial.data.planned_local||initial.data.planned_start_at||
  initial.data.due_kind||initial.data.due_date||initial.data.due_at||initial.data.reminder_local||initial.data.reminder_at));
 const[draft,setDraft]=useState(initial),[baseline,setBaseline]=useState(JSON.stringify(initial)),[current,setCurrent]=useState(record),[busy,setBusy]=useState(false),[error,setError]=useState(''),[success,setSuccess]=useState(''),[confirm,setConfirm]=useState(false),[unavailable,setUnavailable]=useState(false),[latest,setLatest]=useState<ActionRecord|null>(null),[processKind,setProcessKind]=useState<ActionKind|null>(null),[seriesScope,setSeriesScope]=useState<'THIS'|'FUTURE'|'ALL'>('THIS'),[state,setState]=useState<TaskState>('READY'),[reason,setReason]=useState(''),[waiver,setWaiver]=useState(''),[projects,setProjects]=useState<ActionRecord[]>([]),[projectQuery,setProjectQuery]=useState(''),[projectError,setProjectError]=useState(''),[conflicts,setConflicts]=useState<Conflict[]|null>(null),[reviewed,setReviewed]=useState(false),[handoffDialog,setHandoffDialog]=useState<{mode:'add'}|{mode:'edit'|'delete';entry:Handoff}|null>(null);
 const operation=useRef({signature:restored?.signature??'',key:restored?.key??''}),lock=useRef(false),live=useRef(true),pending=useRef<()=>void>(close),panel=useRef<HTMLElement>(null),seriesAnchor=useRef<ActionRecord|null>(null);
 const detailRead=useRef({generation:0,changedProject:false}),[projectReadError,setProjectReadError]=useState(''),[childWriteError,setChildWriteError]=useState('');
 const previous=useRef(document.activeElement as HTMLElement),[narrow,setNarrow]=useState(()=>matchMedia('(max-width:767px)').matches);
 const dailyInspection=coreWrites&&draft.kind!=='TASK'&&draft.kind!=='PROJECT';
 const dirty=JSON.stringify(draft)!==baseline,editable=!dailyInspection&&!unavailable&&!current?.trashed_at&&(!current||current.created_by===user.id),event=draft.kind==='EVENT_SERIES'||draft.kind==='EVENT_OCCURRENCE',feedbackProtected=current?.record_kind==='TASK'&&current.data.task_kind==='BOSS_ASSIGNMENT'&&current.data.require_feedback;
 const update=(patch:Partial<Draft>)=>{setDraft(d=>({...d,...patch}));setSuccess('');setReviewed(false);};
 const autoRepeatDate=useRef<string|null>(null);
 const today=businessDate(user.timezone);
 const data=(patch:Partial<ActionData>)=>{
  if(['due_date','due_local','due_kind','due_timezone','planned_local','follow_up_kind'].some(key=>Object.hasOwn(patch,key)))autoRepeatDate.current=null;
  setDraft(d=>({...d,data:{...d.data,...patch}}));setSuccess('');setReviewed(false);
 };
 const currentRule=taskRepeat(draft.data.device_context);
 const finalDay=draft.data.due_kind==='DATE_ONLY'?draft.data.due_date:draft.data.due_kind==='DATE_TIME'?repeatExecutionDay(draft.data,user.timezone):null;
 function changeRepeat(context:string){
  const rule=taskRepeat(context),d=draft.data;
  const previousRule=taskRepeat(d.device_context);
  const inherit=!previousRule&&rule&&['DAILY','WEEKDAYS'].includes(rule.frequency)&&finalDay&&finalDay>today&&!rule.until;
  if(inherit)context=withTaskRepeat(deviceText(context),{...rule!,until:finalDay!});
  if(context.length>100){setError('设备条件与重复周期合计最多 100 个字符。');return;}
  const nextRule=taskRepeat(context);
  if(!rule&&previousRule?.until){
   const single=startRepeatToday({...d,planned_start_at:null,planned_local:null},previousRule.until,user.timezone);
   data({...single,device_context:context});return;
  }
  if(nextRule?.until&&!previousRule){
   const first=firstRepeatDate(nextRule,today);
   const begin=first>nextRule.until?nextRule.until:first;
   const anchor=startRepeatToday({...d,planned_start_at:null,planned_local:null},begin,user.timezone);
   data({...anchor,device_context:context,...(d.state==='INBOX'?{state:'READY' as const}:{})});return;
  }
  const ownedDate=autoRepeatDate.current!==null&&d.due_kind==='DATE_ONLY'&&d.due_date===autoRepeatDate.current;
  const unscheduled=!d.due_kind&&!d.planned_local&&!d.planned_start_at&&!d.follow_up_kind;
  const patch:Partial<ActionData>={device_context:context};
  if(rule&&!current&&d.state==='INBOX')patch.state='READY';
  if(rule&&(unscheduled||ownedDate)){
   const first=firstRepeatDate(rule,today),date=rule.until&&first>rule.until?rule.until:first;
   data({...patch,due_kind:'DATE_ONLY',due_date:date,due_local:null,due_at:null,due_timezone:user.timezone});
   autoRepeatDate.current=date;
  }else if(!rule&&ownedDate){
   data({...patch,due_kind:null,due_date:null,due_local:null,due_at:null});
  }else data(patch);
 }
 function leave(next=close){if(lock.current||captureWorking.current)return;if(dirty&&!unavailable&&!restored){pending.current=next;setConfirm(true);}else next();}
 const leaveRef=useRef(leave);leaveRef.current=leave;useImperativeHandle(ref,()=>({leave}));
 function invalidate(){setUnavailable(true);setDraft({kind,space:'',title:'',content:'',visibility:'OWNER_ONLY',data:{}});setCurrent(null);setLatest(null);setProjects([]);setConflicts(null);setHandoffDialog(null);setError('此事项已删除或权限已变化，已清除页面中的内容。');}
 useEffect(()=>{live.current=true;const before=(e:BeforeUnloadEvent)=>{if(dirty&&!unavailable){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',before);return()=>{window.removeEventListener('beforeunload',before);};},[dirty,unavailable]);
 useEffect(()=>{return()=>{live.current=false;};},[]);
 useEffect(()=>{const mq=matchMedia('(max-width:767px)'),change=()=>setNarrow(mq.matches);mq.addEventListener('change',change);return()=>mq.removeEventListener('change',change);},[]);
 useEffect(()=>{if(!record||!narrow)return;const background=[...document.querySelectorAll<HTMLElement>('.p011>.sidebar,.p011>.main-shell')].map(el=>({el,inert:el.inert}));for(const {el} of background)el.inert=true;return()=>{for(const {el,inert} of background)el.inert=inert;};},[record?.id,narrow]);
 useEffect(()=>()=>{const target=previous.current;queueMicrotask(()=>{if(target?.isConnected)target.focus({preventScroll:true});});},[]);
 async function refreshDetails(changedProject=false){
  if(!current||!live.current||!sameActor())return;
  const reads=detailRead.current,request=++reads.generation;
  reads.changedProject ||= changedProject;
  const inScope=()=>live.current&&sameActor()&&request===reads.generation;
  try{
   const fresh=await api<ActionRecord>('/api/v1/actions/'+current.id+(current.trashed_at?'?state=trash':''));
   if(!inScope())return;
   // Only refresh projections here. The editor retains the parent version on which its draft was based.
   setCurrent(old=>old?.id===fresh.id?{...old,source:fresh.source,derived:fresh.derived,project:fresh.project,
    handoffs:fresh.handoffs,handoff_total:fresh.handoff_total,handoff_next_cursor:fresh.handoff_next_cursor,
    ...(fresh.record_kind==='PROJECT'?{tasks:fresh.tasks,task_total:fresh.task_total,open_task_count:fresh.open_task_count,
      data:{...old.data,open_task_count:fresh.data.open_task_count,remaining_tasks:fresh.data.remaining_tasks}}:{})}:old);
   setProjectReadError('');
   if(fresh.record_kind==='PROJECT'&&reads.changedProject){reads.changedProject=false;saved(fresh,false);}
  }catch(e){
   if(!inScope())return;
   if(e instanceof Error&&['NOT_FOUND','UNAUTHENTICATED','FORBIDDEN'].includes(e.message))invalidate();
   else if(current.record_kind==='PROJECT')setProjectReadError(message(e));
  }
 }
 useEffect(()=>{
  if(!current)return;
  const check=()=>{void refreshDetails();};
  window.addEventListener('focus',check);
  return()=>{window.removeEventListener('focus',check);++detailRead.current.generation;};
 },[current?.id,user.id]);
 useEffect(()=>{if(draft.kind!=='TASK'||!draft.space||unavailable)return;let active=true;setProjects([]);setProjectError('');const timer=setTimeout(()=>{void api<ActionPage>(`/api/v1/actions?kind=PROJECT&space=${draft.space}&limit=50&q=${encodeURIComponent(projectQuery)}`).then(p=>{if(active)setProjects(p.items);}).catch(e=>{if(active)setProjectError(message(e));});},150);return()=>{active=false;clearTimeout(timer);};},[draft.space,draft.kind,projectQuery,unavailable]);
 useEffect(()=>{if(!record)return;panel.current?.querySelector<HTMLElement>('input,textarea')?.focus();const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.isComposing&&!document.querySelector('dialog[open]')){e.preventDefault();leaveRef.current();}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);},[]);
 async function mutate(path:string,method:string,payload:unknown,projectTask=false){
  if(lock.current||!sameActor())return null;
  lock.current=true;setBusy(true);setError('');setSuccess('');setChildWriteError('');
  const signature=JSON.stringify({path,payload});
  if(restored&&restored.signature!==signature){setError('请按原内容重试或先核对原处。');lock.current=false;setBusy(false);return null;}
  if(operation.current.signature!==signature)operation.current={signature,key:crypto.randomUUID()};
  let dispatched=false;
  const stillHere=()=>live.current&&sameActor()&&(!globalCapture||globalCapture.slot.active());
  const guard=()=>{if(!stillHere())throw Error('会话或页面已切换。');};
  try{
   const capture=coreWrites&&globalCapture&&!current;
   if(capture){
    const requested=payload as ActionInput;
    const slot=globalCapture.slot;
    if((globalCapture.scope&&globalCapture.scope!==draft.space)||!slot.manual({
     draft,...operation.current,stamp:slot.get().stamp,subject:subject(draft.space,requested.kind,requested.title??'')
    })){
     setError('请核对当前空间或另一处速记中尚未确认的同名事项。');return null;
    }
   }
   const result=capture?await capturePost<ActionRecord>(path,payload,operation.current.key,user.id,guard,{},16000,()=>{dispatched=true;}):
    projectTask?await rawApi<ActionRecord>(path,method,payload,operation.current.key,{},guard):
    await api<ActionRecord>(path,method,payload,operation.current.key);
   if(!stillHere())return null;
   if(capture){
    matchAction(result,user.id,draft.space,payload as ActionInput);
    globalCapture.slot.finishManual(operation.current.key);
   }else if(globalCapture&&!current&&!(result as ActionRecord&{pending_sync?:boolean}).pending_sync){
    globalCapture.slot.edit('','');
   }
   operation.current={signature:'',key:''};
   if(projectTask)await refreshDetails(true);else setLatest(null);
   return result;
  }catch(e){
   if(!stillHere())return null;
   if(coreWrites&&globalCapture&&!current){
    if(e instanceof ApiError&&(e.status===401||e.status===403)){
     window.dispatchEvent(new Event('mwb-account-rejected'));return null;
    }
    if(!dispatched&&!restored){
     globalCapture.slot.cancelManual(operation.current.key);
     operation.current={signature:'',key:''};
     setError('请求未发出，请检查连接后重试。');return null;
    }
    if(restored||!(e instanceof ApiError&&[400,422].includes(e.status)&&typeof e.data?.error==='string')){
     setError('');return null;
    }
    globalCapture.slot.cancelManual(operation.current.key);
    operation.current={signature:'',key:''};
   }
   if(projectTask)setChildWriteError(message(e));else setError(message(e));
   if(projectTask){
    if(e instanceof Error&&['VERSION_CONFLICT','NOT_FOUND','FORBIDDEN','UNAUTHENTICATED'].includes(e.message))await refreshDetails();
   }else if(e instanceof Error&&['NOT_FOUND','FORBIDDEN','UNAUTHENTICATED'].includes(e.message))invalidate();
   else if(e instanceof Error&&e.message==='VERSION_CONFLICT'&&current){
    try{const fresh=await api<ActionRecord>('/api/v1/actions/'+current.id);if(stillHere())setLatest(fresh);}
    catch{if(stillHere())invalidate();}
   }
   return null;
  }finally{lock.current=false;if(stillHere())setBusy(false);}
 }
 const canChangeChild=!unavailable&&!current?.trashed_at&&(coreWrites||!dailyMode&&!readOnlyView);
 function toggleProjectTask(task:ActionRecord){
  if(!current||!canChangeChild||lock.current||!sameActor()||task.created_by!==user.id||
     task.workspace_id!==current.workspace_id||task.data.project_id!==current.id)return;
  const closed=task.data.state==='DONE'||task.data.state==='CANCELLED';
  if(!closed&&needsCompletionFeedback(taskRef(task))){open(task.id);return;}
  void mutate('/api/v1/actions/'+task.id+'/transition','POST',
   {base_version:task.row_version,state:closed?'READY':'DONE',...(closed?{reason:reopenReason}:{})},true);
 }
 async function changeSeriesScope(next:'THIS'|'FUTURE'|'ALL'){if(!current||busy||next===seriesScope)return;if(next!=='ALL'&&seriesScope!=='ALL'){setSeriesScope(next);return;}setBusy(true);setError('');lock.current=true;try{const series=seriesAnchor.current||await api<ActionRecord>('/api/v1/actions/'+current.data.series_id);if(!live.current)return;seriesAnchor.current=series;const from=seriesScope==='ALL'?series.data:current.data,to=next==='ALL'?series.data:current.data;setDraft(d=>({...d,data:{...d.data,start_local:rebaseLocal(d.data.start_local,from.start_local,to.start_local)??undefined,end_local:rebaseLocal(d.data.end_local,from.start_local,to.start_local)??undefined}}));setSeriesScope(next);setSuccess('');}catch(e){if(live.current){setError(message(e));if(e instanceof Error&&['NOT_FOUND','FORBIDDEN','UNAUTHENTICATED'].includes(e.message))invalidate();}}finally{lock.current=false;if(live.current)setBusy(false);}}
 async function submit(){if(!editable||busy)return;if((globalCapture?.scope&&draft.space!==globalCapture.scope)||!spaces.some(s=>s.id===draft.space)){setError('请明确选择保存空间。');return;}if(!draft.content.trim()&&!draft.title?.trim()){setError('请先填写正文或标题。');return;}if(event&&(!draft.data.start_local||(!draft.data.is_all_day&&!draft.data.start_local.includes('T')))){setError('请明确日程日期、开始时间，或选择全天。');return;}if(event&&!draft.data.end_local){setError(draft.data.is_all_day?'请明确结束日期；结束日期不包含在日程中。':'请明确日程结束时间。');return;}const payload:ActionInput={kind:processKind||draft.kind,title:draft.title?.trim()||draft.content.trim().split(/\r?\n/)[0].slice(0,240).trim(),content:draft.content,visibility:coreWrites&&current?current.visibility:draft.visibility,data:writableData(draft.data,processKind||draft.kind),...(current?{base_version:current.row_version}:{})};
  let path=current?`/api/v1/actions/${current.id}`:`/api/v1/workspaces/${draft.space}/actions`,method=current?'PATCH':'POST',body:unknown=payload;
  if(processKind&&current){path+='/process';method='POST';body={base_version:current.row_version,input:payload};}
  else if(current?.record_kind==='EVENT_OCCURRENCE'){path+='/series-change';method='POST';body={base_version:current.row_version,scope:seriesScope,action:'edit',input:{...payload,kind:'EVENT_SERIES'}};}
  setConflicts(null);const result=await mutate(path,method,body);if(!result)return;autoRepeatDate.current=null;const next={...draft,kind:result.record_kind,title:result.title,content:result.content,data:result.data};setBaseline(JSON.stringify(next));setDraft(next);setCurrent(processKind?current:result);setSuccess((result as any).pending_sync?'已保存在此设备，待联网同步':`已保存到「${spaces.find(s=>s.id===result.workspace_id)?.name}」`);saved(result,!record||!!processKind,true);
  if(!coreWrites&&(event||draft.data.planned_start_at||draft.data.planned_local)&&!processKind){const from=(draft.data.start_local||draft.data.planned_local||businessDate(user.timezone)).slice(0,10),until=DateTime.fromISO(from,{zone:draft.data.timezone||user.timezone}).plus({days:1}).toISODate()!;try{const c=await api<{items:Conflict[]}>(`/api/v1/action-conflicts?from=${from}&until=${until}`);const relevant=new Set([result.id]);if(result.record_kind==='EVENT_SERIES'){let cursor:string|null=null;do{const p:ActionPage=await api<ActionPage>(`/api/v1/actions?kind=EVENT_OCCURRENCE&from=${from}&until=${until}&limit=50${cursor?'&cursor='+encodeURIComponent(cursor):''}`);for(const n of p.items)if(n.data.series_id===result.id)relevant.add(n.id);cursor=p.next_cursor;}while(cursor&&live.current);}if(live.current)setConflicts(c.items.filter(x=>relevant.has(x.left_id)||!!x.right_id&&relevant.has(x.right_id)));}catch(e){if(live.current)setError('已保存；冲突核对未完成：'+message(e));}}
 }
 function acceptTask(result:ActionRecord){autoRepeatDate.current=null;const next={...draft,data:result.data};setCurrent(result);setDraft(next);setBaseline(JSON.stringify(next));setSuccess('任务已更新。');saved(result,false);}
 async function transition(target:TaskState=state){if(!current)return;const result=await mutate(`/api/v1/actions/${current.id}/transition`,'POST',{base_version:current.row_version,state:target,reason:reason.trim()||(['DONE','CANCELLED'].includes(current.data.state||'')?reopenReason:''),feedback_note:draft.data.feedback_note||'',...(waiver?{waiver_reason:waiver}:{})});if(result)acceptTask(result);}
 async function simpleAction(suffix:string,payload:unknown){if(!current)return;const result=await mutate(`/api/v1/actions/${current.id}/${suffix}`,'POST',payload);if(result){setCurrent(result);setSuccess('已更新。');saved(result,false);}}
 const textField=(label:string,key:keyof ActionData,area=false)=> <label>{label}{area?<textarea value={String(draft.data[key]||'')} onChange={e=>data({[key]:e.target.value})}/>:<input value={String(draft.data[key]||'')} onChange={e=>data({[key]:e.target.value})}/>}</label>;
 const localField=(label:string,key:'planned'|'reminder'|'report_back')=><label>{label}<input aria-label={label} type="datetime-local" value={String(draft.data[`${key}_local`]||'').slice(0,16)} onChange={e=>data({[`${key}_local`]:e.target.value||null,[key==='planned'?'planned_start_at':`${key}_at`]:null,[`${key}_timezone`]:draft.data[`${key}_timezone`]||user.timezone})}/><small>{draft.data[`${key}_timezone`]||user.timezone}</small></label>;
 const dateField=(label:string,prefix:'due'|'follow_up')=> <fieldset className="action-time"><legend>{label}</legend><select aria-label={`${label}精度`} value={draft.data[`${prefix}_kind`]||''} onChange={e=>data({[`${prefix}_kind`]:e.target.value||null,[`${prefix}_date`]:null,[`${prefix}_local`]:null,[`${prefix}_at`]:null})}><option value="">未设置</option><option value="DATE_ONLY">仅日期</option><option value="DATE_TIME">具体时刻</option></select>{draft.data[`${prefix}_kind`]==='DATE_ONLY'?<input aria-label={label} type="date" value={draft.data[`${prefix}_date`]||''} onChange={e=>data({[`${prefix}_date`]:e.target.value||null})}/>:draft.data[`${prefix}_kind`]==='DATE_TIME'?<><input aria-label={label} type="datetime-local" value={(draft.data[`${prefix}_local`]||'').slice(0,16)} onChange={e=>data({[`${prefix}_local`]:e.target.value||null,[`${prefix}_at`]:null})}/><label>业务时区<input aria-label={`${label}时区`} value={draft.data[`${prefix}_timezone`]||user.timezone} onChange={e=>data({[`${prefix}_timezone`]:e.target.value})}/></label></>:null}</fieldset>;
 const editStatus=current?.trashed_at?'回收站 · 只读':current&&current.created_by!==user.id?(coreWrites?'只读':'共享 · 只读'):dailyInspection?'日常版 · 只读':coreWrites?'':'显式保存';
 const relatedTasks=current?.record_kind==='PROJECT'&&<section className="project-context" aria-label="关联任务">
  <h3>关联任务 <ProjectTaskCount count={current.data.open_task_count??current.data.remaining_tasks} active={current.data.status==='ACTIVE'}/></h3>
  {editable&&<ProjectTaskInline project={current} today={today} timezone={user.timezone} sameActor={sameActor} disabled={busy||dirty}
   saved={()=>{void refreshDetails(true);}}/>}
  <ProjectTasks project={current} actor={user.id} canChange={canChangeChild} busy={busy} sameActor={sameActor}
   open={open} toggle={toggleProjectTask} refresh={()=>void refreshDetails()}/>
  {childWriteError&&<p role="alert" className="flow-error">{childWriteError}</p>}
  {projectReadError&&<p role="alert" className="flow-error">关联任务刷新失败。{projectReadError}{' '}
   <button type="button" className="text-button" onClick={()=>void refreshDetails()}>重新读取关联任务</button></p>}
  <button type="button" className="text-button" onClick={()=>leave(()=>showProjectTasks(current))}>查看全部关联任务</button>
 </section>;
 const form=unavailable?<div className="note-editor-form"><p role="alert" className="error">{error}</p><button className="secondary" onClick={close}>关闭</button></div>:<form className="note-editor-form action-editor-form" onSubmit={e=>{e.preventDefault();void submit();}} onKeyDown={e=>{if(e.ctrlKey&&e.key==='Enter'&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.preventDefault();if(!e.repeat)void submit();}}}>
 {processKind&&<><p className="action-source-note">已沿用原始记录，可直接修改或补充。原始记录保持不变。</p><details><summary>查看原始记录（只读）</summary><pre>{current?.content}</pre></details></>}
 {current&&<div className="editor-context"><span>{kindLabels[current.record_kind]}{editStatus&&` · ${editStatus}`}</span><span>{spaces.find(s=>s.id===current.workspace_id)?.name}</span></div>}
 {coreWrites&&relatedTasks}
 <fieldset disabled={!editable||busy||!!restored} className="action-fields"><label>正文<textarea data-autofocus aria-label="正文" maxLength={10000} placeholder="先记下原话，稍后整理…" value={draft.content} onChange={e=>update({content:e.target.value})}/></label>
 {!current&&!coreWrites&&<label>保存为<select aria-label="保存为" value={draft.kind} onChange={e=>{const next=e.target.value as ActionKind;update({kind:next,data:defaultData(next,user.timezone)});}}>{(['CAPTURE','NOTE','TASK','EVENT_SERIES'] as ActionKind[]).map(k=><option value={k} key={k}>{kindLabels[k]}</option>)}{draft.kind==='PROJECT'&&<option value="PROJECT">项目</option>}</select></label>}
 {current?<p>保存到：<strong>{spaces.find(s=>s.id===draft.space)?.name||'不可访问'}</strong></p>:<label>保存到<select aria-label="保存到" disabled={!!globalCapture?.scope} value={draft.space} onChange={e=>update({space:e.target.value})}>{!globalCapture?.scope&&<option value="">请选择保存空间</option>}{spaces.filter(s=>!globalCapture?.scope||s.id===globalCapture.scope).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
 <details open={!!current||!!initialText||event||draft.kind==='PROJECT'}><summary>{coreWrites?'标题':'标题与可见范围'}</summary><label>标题{event?'（必填）':'（可选）'}<input aria-label="标题" maxLength={240} required={event} value={draft.title} onChange={e=>update({title:e.target.value})}/></label>{!coreWrites&&<><label>可见范围<select aria-label="可见范围" value={draft.visibility} onChange={e=>update({visibility:e.target.value as Draft['visibility']})}><option value="OWNER_ONLY">仅自己</option><option value="WORKSPACE_MEMBERS">此空间的所有有效成员</option></select></label><p className="muted">{draft.visibility==='OWNER_ONLY'?'仅自己可见。':'此空间当前及以后加入的有效成员可阅读，只有创建者可编辑。'}</p></>}</details>
 {draft.kind==='TASK'&&<><RepeatSelect context={draft.data.device_context} today={today} effectiveDay={repeatExecutionDay(draft.data,user.timezone)} onChange={changeRepeat} onStartToday={()=>data(startRepeatToday(draft.data,today,user.timezone))}/>{!current&&<label>初始状态<select aria-label="初始状态" value={draft.data.state||'INBOX'} onChange={e=>data({state:e.target.value as TaskState})}>{Object.entries(stateLabels).filter(([value])=>['INBOX','READY','WAITING'].includes(value)).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}
 <details open={draft.data.task_kind==='BOSS_ASSIGNMENT'}><summary>结果与反馈</summary>{textField('预期结果','expected_outcome',true)}{draft.data.task_kind==='BOSS_ASSIGNMENT'&&<>{!current?.source?.id&&textField('原始说明','source_text',true)}<label className="check-label"><input type="checkbox" checked={!!draft.data.needs_decision} onChange={e=>data({needs_decision:e.target.checked})}/>需要决策（本人明确标记）</label>{draft.data.needs_decision&&textField('决策问题','decision_question',true)}{textField('协作人','collaborators_text')}{localField('汇报时间','report_back')}{textField('反馈记录','feedback_note',true)}<label className="check-label"><input type="checkbox" disabled={!!feedbackProtected} checked={!!draft.data.require_feedback} onChange={e=>data({require_feedback:e.target.checked})}/>完成前需要反馈</label>{feedbackProtected&&<p className="muted">此任务的反馈要求已生效。如需免除，请在下方完成操作填写明确原因。</p>}</>}</details>
 <details open={scheduleOpen} onToggle={e=>setScheduleOpen(e.currentTarget.open)}><summary>计划、截止与提醒</summary>{localField('计划处理时间','planned')}<label>计划时长（分钟）<input type="number" min="1" max="1440" value={draft.data.planned_duration_minutes??''} onChange={e=>data({planned_duration_minutes:e.target.value?Number(e.target.value):null})}/></label>{dateField(taskRepeat(draft.data.device_context)?'本次执行日期':'最终截止','due')}{(currentRule?.until||(!currentRule&&finalDay&&finalDay>=today))&&
    <label className="check-label"><input type="checkbox" checked={!!currentRule?.until} onChange={e=>changeRepeat(withTaskRepeat(deviceText(draft.data.device_context),
      e.target.checked?{frequency:'DAILY',until:finalDay!}:null))}/>截止日前每天加入「今日待办」（至 {currentRule?.until||finalDay} 当天）</label>}{textField('截止说明','deadline_note')}{localField('提醒时间','reminder')}
 <ReminderPresets timezone={user.timezone} busy={busy} pick={value=>data({reminder_local:value,reminder_at:null,reminder_timezone:user.timezone})}
  clear={()=>data({reminder_local:null,reminder_at:null,reminder_timezone:user.timezone})}/>
 <p className="reminder-boundary">保存后到点将弹出站内提醒；已开启微信推送时同步发往微信。</p></details>
 <details open={!!draft.data.is_commitment}><summary>承诺与等待</summary><label className="check-label"><input type="checkbox" checked={!!draft.data.is_commitment} onChange={e=>data({is_commitment:e.target.checked,commitment_direction:e.target.checked?'I_PROMISED':null})}/>这是一个承诺</label>{draft.data.is_commitment&&<label>承诺方向<select aria-label="承诺方向" value={draft.data.commitment_direction||'I_PROMISED'} onChange={e=>data({commitment_direction:e.target.value as 'I_PROMISED'|'THEY_PROMISED',...(!current&&e.target.value==='THEY_PROMISED'?{state:'WAITING' as TaskState}:{})})}><option value="I_PROMISED">我答应别人</option><option value="THEY_PROMISED">别人答应我</option></select></label>}{textField('对方','counterparty_label')}{dateField('下次跟进','follow_up')}<p className="muted">跟进到期只表示需要核查，不自动判断违约。</p></details>
 <details><summary>项目与执行条件</summary><label>查找项目<input aria-label="查找项目" value={projectQuery} onChange={e=>setProjectQuery(e.target.value)}/></label>{projectError&&<p className="error">{projectError}</p>}<label>关联项目<select aria-label="关联项目" value={draft.data.project_id||''} onChange={e=>data({project_id:e.target.value||null})}><option value="">不关联项目</option>{draft.data.project_id&&!projects.some(p=>p.id===draft.data.project_id)&&<option value={draft.data.project_id}>{current?.project?.title||'原项目不可访问或不在筛选结果中'}</option>}{projects.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></label><label>设备条件<input aria-label="设备条件" maxLength={taskRepeat(draft.data.device_context)?99-withTaskRepeat('',taskRepeat(draft.data.device_context)).length:100} value={deviceText(draft.data.device_context)} onChange={e=>data({device_context:withTaskRepeat(e.target.value,taskRepeat(draft.data.device_context))})}/></label>{textField('专注程度','focus_level')}<label>估计用时（分钟）<input type="number" min="1" value={draft.data.estimated_minutes??''} onChange={e=>data({estimated_minutes:e.target.value?Number(e.target.value):null})}/></label><label>优先级<select value={draft.data.priority??2} onChange={e=>data({priority:Number(e.target.value)})}><option value="1">高</option><option value="2">普通</option><option value="3">低</option></select></label></details></>}
 {event&&<><label className="check-label"><input type="checkbox" checked={!!draft.data.is_all_day} onChange={e=>data({is_all_day:e.target.checked,start_local:'',end_local:''})}/>全天</label><label>{seriesScope==='ALL'?'系列锚点开始':'开始'}{draft.data.is_all_day?'日期':'时间'}<input required aria-label="日程开始" type={draft.data.is_all_day?'date':'datetime-local'} value={draft.data.start_local||''} onChange={e=>data({start_local:e.target.value})}/></label><label>结束{draft.data.is_all_day?'日期（不含，必填）':'时间（必填）'}<input required aria-label="日程结束" type={draft.data.is_all_day?'date':'datetime-local'} value={draft.data.end_local||''} onChange={e=>data({end_local:e.target.value})}/></label><label>日程时区<input aria-label="日程时区" required value={draft.data.timezone||user.timezone} onChange={e=>data({timezone:e.target.value})}/></label><label>约定强度<select aria-label="约定强度" value={draft.data.firmness||'HARD'} onChange={e=>data({firmness:e.target.value as 'HARD'|'FLEXIBLE'})}><option value="HARD">硬约定 · 已明确</option><option value="FLEXIBLE">计划时间 · 可调整</option></select></label>
 <details><summary>地点、准备与提醒</summary>{textField('地点','location_text')}<label>准备时间（分钟）<input type="number" min="0" max="1440" value={draft.data.prep_minutes??''} onChange={e=>data({prep_minutes:e.target.value?Number(e.target.value):undefined})}/></label><label>路程时间（分钟）<input type="number" min="0" max="1440" value={draft.data.travel_minutes??''} onChange={e=>data({travel_minutes:e.target.value?Number(e.target.value):undefined})}/></label>{localField('提醒时间','reminder')}<p className="reminder-boundary">保存明确提醒规则；手机安装结果以设备回查为准。</p></details>
 <details open={draft.data.recurrence_rule?.frequency!=='NONE'}><summary>重复规则</summary><label>重复<select aria-label="重复频率" value={draft.data.recurrence_rule?.frequency||'NONE'} onChange={e=>data({recurrence_rule:{frequency:e.target.value as 'NONE'|'DAILY'|'WEEKLY'|'MONTHLY',interval:1}})}>{[['NONE','不重复'],['DAILY','每天'],['WEEKLY','每周'],['MONTHLY','每月']].map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></label>{draft.data.recurrence_rule&&draft.data.recurrence_rule.frequency!=='NONE'&&<>{draft.data.recurrence_rule.frequency==='MONTHLY'&&<p className="muted" data-testid="monthly-rule-explanation">每月同日；该月没有这一天时跳过，不顺延到月末。</p>}<label>重复间隔<input aria-label="重复间隔" type="number" min="1" max="99" value={draft.data.recurrence_rule.interval} onChange={e=>data({recurrence_rule:{...draft.data.recurrence_rule!,interval:Number(e.target.value)}})}/></label>{draft.data.recurrence_rule.frequency==='WEEKLY'&&<fieldset className="weekdays"><legend>每周日期</legend>{['一','二','三','四','五','六','日'].map((day,index)=><label key={day}><input type="checkbox" checked={draft.data.recurrence_rule?.weekdays?.includes(index+1)||false} onChange={e=>{const old=draft.data.recurrence_rule?.weekdays||[];data({recurrence_rule:{...draft.data.recurrence_rule!,weekdays:e.target.checked?[...old,index+1]:old.filter(x=>x!==index+1)}});}}/>{day}</label>)}</fieldset>}<label>重复次数<input aria-label="重复次数" type="number" min="1" max="1000" value={draft.data.recurrence_rule.count??''} onChange={e=>data({recurrence_rule:{...draft.data.recurrence_rule!,count:e.target.value?Number(e.target.value):undefined,until:undefined}})}/></label><label>或重复至<input aria-label="重复至" type="date" value={draft.data.recurrence_rule.until||''} onChange={e=>data({recurrence_rule:{...draft.data.recurrence_rule!,until:e.target.value||undefined,count:undefined}})}/></label></>}</details>
 {current?.record_kind==='EVENT_OCCURRENCE'&&<label>本次修改范围<select aria-label="重复日程修改范围" value={seriesScope} onChange={e=>void changeSeriesScope(e.target.value as typeof seriesScope)}><option value="THIS">仅本次</option><option value="FUTURE">本次及之后</option><option value="ALL">整个系列</option></select>{seriesScope==='ALL'&&<small>时间字段显示系列首次开始；未改时间时保留原锚点。已有时间调整按同样偏移应用。</small>}</label>}</>}
 {draft.kind==='PROJECT'&&<>{spaces.find(s=>s.id===draft.space)?.type==='GOVERNANCE'&&<label>项目用途<select aria-label="项目用途" value={draft.data.project_kind||'STANDARD'} onChange={e=>data({project_kind:e.target.value})}><option value="STANDARD">普通项目</option><option value="LEGAL_CONTRACT">法务合同</option><option value="LEGAL_MATTER">法务事项</option><option value="CAPITAL">资本事项（类型由本人定义）</option></select></label>}{textField('项目目标','goal',true)}{textField('当前阶段','stage')}<label>项目状态<select aria-label="项目状态" value={draft.data.status||'ACTIVE'} onChange={e=>data({status:e.target.value})}>{[['ACTIVE','进行中'],['HOLD','暂缓'],['DONE','已完成'],['ARCHIVED','已归档']].map(([v,l])=><option value={v} key={v}>{l}</option>)}</select></label>{textField('近期结果','recent_outcome',true)}{textField('阻塞','blocker',true)}{textField('下一步','next_step_text',true)}{textField('验收标准','acceptance_criteria',true)}</>}
 {(event||draft.kind==='TASK')&&<details><summary>重复时刻处理</summary><label>夏令时回拨时的同名时刻<select aria-label="重复时刻选择" value={draft.data.ambiguity||''} onChange={e=>data({ambiguity:e.target.value?e.target.value as 'EARLIER'|'LATER':undefined})}><option value="">遇到重复时刻时要求明确选择</option><option value="EARLIER">较早的那一次</option><option value="LATER">较晚的那一次</option></select></label><p className="muted">仅在业务时区出现夏令时回拨时使用；不存在的时刻必须修改。</p></details>}
 </fieldset>
 {error&&<p className="error" role="alert">{error}</p>}{success&&<p className="save-success" role="status">{success}</p>}
 {latest&&<section className="conflict-box"><h3>此事项已有新版本</h3><p>当前编辑仍保留。服务端标题：{latest.title}</p><pre>{latest.content}</pre><button type="button" className="secondary" onClick={()=>{setCurrent(latest);setLatest(null);setError('已核对最新版本号；请检查所有字段后再次保存。');}}>核对后使用最新版本号</button></section>}
 {current?.source&&<section className="action-source"><h3>来源</h3>{current.source.kind==='MANUAL'?<p>手工创建</p>:current.source.available&&current.source.id?<button type="button" className="text-button" onClick={()=>leave(()=>open(current.source.id!))}>查看原始记录：{current.source.title||'收件记录'}</button>:<p>来源已删除或不可访问</p>}</section>}
 {current?.derived?.length?<section><h3>已生成事项</h3>{current.derived.map(n=><button type="button" className="rail-link" key={n.id} onClick={()=>leave(()=>open(n.id))}>{kindLabels[n.record_kind]} · {n.title}<Icon name="arrow"/></button>)}</section>:null}
 {current?.record_kind==='CAPTURE'&&editable&&!processKind&&<section className="action-process"><h3>手工整理原始记录</h3><div className="action-buttons">{(['TASK','EVENT_SERIES','NOTE','PROJECT'] as ActionKind[]).map(k=><button type="button" className="secondary" key={k} disabled={busy||dirty} onClick={()=>{setProcessKind(k);update({kind:k,title:captureTitle(current.content),content:current.content,data:{...defaultData(k,user.timezone),...(k==='PROJECT'?{goal:current.content}:{})}});queueMicrotask(()=>panel.current?.querySelector<HTMLTextAreaElement>('[aria-label=正文]')?.focus());}}>处理为{kindLabels[k]}</button>)}<button type="button" className="text-button" disabled={busy||dirty} onClick={()=>void simpleAction('archive',{base_version:current.row_version})}>归档原始记录</button></div><p className="muted">归档不表示完成，也不会移入回收站。</p></section>}
 {current && ['TASK','PROJECT'].includes(current.record_kind) && !dailyMode && !readOnlyView && !nativeAndroid() && <LearningBacklinks space={current.workspace_id} source={current.id}/>}
 {current?.record_kind==='TASK' && !dailyMode && !readOnlyView && !nativeAndroid() && <DeletedTaskSources key={current.id} id={current.id} space={current.workspace_id}/>}
 {current?.record_kind==='TASK'&&editable&&<section className="action-transition"><h3>任务状态 · {stateLabels[current.data.state||'INBOX']}</h3>
   {finishSeries&&needsCompletionFeedback(taskRef(current))&&<p role="status">请填写免除原因，或先提交反馈，再点「此任务已完结」结束本周期。</p>}
   {current.data.require_feedback&&<label>明确免除反馈的原因（可选）<input value={waiver} onChange={e=>setWaiver(e.target.value)}/></label>}
   <TaskTools task={taskRef(current)} today={businessDate(user.timezone)} timezone={user.timezone} mode="editor" disabled={busy||dirty} sameActor={sameActor} saved={acceptTask} waiver={waiver}
    refresh={()=>{void api<ActionRecord>('/api/v1/actions/'+current.id).then(fresh=>{if(live.current&&sameActor())setLatest(fresh);}).catch(()=>{if(live.current&&sameActor())invalidate();});}}/>
   <details><summary>更多状态</summary><TaskStatePicker value={transitions[current.data.state||'INBOX'].includes(state)?state:''} options={transitions[current.data.state||'INBOX']} onChange={setState} disabled={busy||dirty}/>
     <label>变更说明<input aria-label="状态变更说明" value={reason} onChange={e=>setReason(e.target.value)}/></label>
     <button type="button" className="secondary" disabled={busy||dirty||!transitions[current.data.state||'INBOX'].includes(state)} onClick={()=>void transition(state)}>确认变更状态</button></details>
   {current.data.task_kind==='BOSS_ASSIGNMENT'&&current.data.require_feedback&&<p className="completion-guidance">需要反馈的交办须先提交并记录反馈，或填写明确免除反馈的原因。</p>}
   {dirty&&<p className="muted">请先保存字段编辑，再变更状态或今日重点。</p>}</section>}
 {!coreWrites&&relatedTasks}
 {current?.record_kind==='PROJECT'&&<section className="project-context">
  {editable&&<button type="button" className="secondary" disabled={dirty||busy} onClick={()=>setHandoffDialog({mode:'add'})}>追加本次续接</button>}
        <ProjectHistory project={current} timezone={user.timezone} open={id=>leave(()=>open(id))}
         invalidate={invalidate} onEdit={editable&&!dirty&&!busy?entry=>setHandoffDialog({mode:'edit',entry}):undefined}
         onDelete={editable&&!dirty&&!busy?entry=>setHandoffDialog({mode:'delete',entry}):undefined}/></section>}

 {conflicts!==null&&<section className="conflict-box" aria-label="时间冲突核对"><h3>时间冲突核对</h3>{conflicts.length?conflicts.map((c,i)=><div key={i}><p>{c.left_title} ↔ {c.protected?'与另一个受保护约定冲突':c.right_title}</p><p>{instant(c.start_at,user.timezone)} — {instant(c.end_at,user.timezone)} · {c.severity==='HARD'?'硬约定冲突':c.severity==='WARNING'?'硬约定与计划重叠':'计划重叠提示'}{c.includes_buffer?' · 含准备 / 出发缓冲':''}{c.same_workspace===false?' · 跨空间':''}</p>{!c.protected&&c.right_id&&<button type="button" className="text-button" onClick={()=>leave(()=>open(c.right_id!))}>打开另一事项</button>}</div>):<p>此范围未发现可报告的时间冲突。</p>}{conflicts.length>0&&<><button type="button" className="secondary" onClick={()=>{setReviewed(true);setSuccess('已明确保留当前时间，未自动移动任何事项。');}}>保留冲突</button><button type="button" className="text-button" onClick={()=>panel.current?.querySelector<HTMLInputElement>('[aria-label="日程开始"]')?.focus()}>修改当前事项</button>{reviewed&&<p>已保留冲突</p>}</>}</section>}
 <footer className="editor-actions"><span>{dailyInspection?'日常版只读':restored?'保存结果待核对':dirty?'尚未保存':coreWrites?(editable?'Ctrl+Enter 保存':'只读'):'显式保存 · Ctrl+Enter'}</span><button type="button" className="secondary" onClick={()=>leave()}>关闭</button>{editable&&<button type="submit" className="primary" disabled={busy}>{busy?'保存中…':restored?'按原内容重试':processKind?`确认生成${kindLabels[processKind]}`:`保存${kindLabels[draft.kind]}`}</button>}</footer>
 {current&&(current.trashed_at||!coreWrites||current.record_kind==='TASK'||current.record_kind==='PROJECT')&&current.created_by===user.id&&<div className="action-lifecycle"><button type="button" className="text-button danger" disabled={busy} onClick={()=>leave(()=>lifecycle(current))}>{current.trashed_at?(coreWrites?'恢复':'恢复为仅自己'):'移至回收站'}</button>{current.trashed_at&&(!coreWrites||!!dailyWriteAction('POST','/api/v1/trash/purge/preview'))&&<button type="button" className="text-button danger" onClick={()=>purge(current)}>彻底删除</button>}</div>}
 </form>;
 return <>{record?<section className="detail-panel action-detail" ref={panel} role={narrow?'dialog':'region'} aria-modal={narrow?true:undefined} aria-label={`${kindLabels[record.record_kind]}详情`} onKeyDown={e=>{if(e.key!=='Tab')return;const nodes=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary')].filter(n=>n.getClientRects().length);if(e.shiftKey&&document.activeElement===nodes[0]){e.preventDefault();nodes.at(-1)?.focus();}else if(!e.shiftKey&&document.activeElement===nodes.at(-1)){e.preventDefault();nodes[0]?.focus();}}}><header><h2>{kindLabels[record.record_kind]}详情</h2><button className="icon-button" aria-label="关闭事项详情" onClick={()=>leave()}><Icon name="close"/></button></header>{form}{current&&!unavailable&&<ReminderDetails record={current} timezone={user.timezone}/>}</section>:globalCapture?<CaptureHub {...globalCapture} space={space} spaces={spaces} user={user} manual={form} manualBusy={busy} close={()=>leave()} done={close} working={value=>{captureWorking.current=value;}}
    enterManual={(content,target)=>{
     const copy={...initial,space:target,content};
     setDraft(copy);setBaseline(JSON.stringify(copy));setError('');setSuccess('');
    }}
    leaveManual={next=>leave(()=>{setDraft(initial);setBaseline(JSON.stringify(initial));setError('');next();})}/>:<Modal title="快速记录" close={()=>leave()}>{form}</Modal>}
 {confirm&&<Modal title="尚有未保存的修改" close={()=>setConfirm(false)}><div className="leave-options"><p>{coreWrites?'修改尚未保存。':'修改尚未写入数据库。'}</p><button className="primary" onClick={()=>setConfirm(false)}>继续编辑</button><button className="text-button danger" onClick={()=>{setConfirm(false);pending.current();}}>放弃修改并离开</button></div></Modal>}
 {handoffDialog&&current&&(handoffDialog.mode==='delete'
    ?<HandoffDeleteDialog project={current} entry={handoffDialog.entry} close={()=>setHandoffDialog(null)}
        saved={n=>{setCurrent(n);saved(n,false);setHandoffDialog(null);}}/>
    :<HandoffComposer project={current} entry={handoffDialog.mode==='edit'?handoffDialog.entry:undefined}
        close={()=>setHandoffDialog(null)} saved={n=>{setCurrent(n);saved(n,false);setHandoffDialog(null);}}/>)}</>;
});
function ProjectHistory({project,timezone,open,invalidate,onEdit,onDelete}:{
    project:ActionRecord;timezone:string;open:(id:string)=>void;invalidate:()=>void;
    onEdit?:(entry:Handoff)=>void;onDelete?:(entry:Handoff)=>void;
}){
 const[items,setItems]=useState(project.handoffs||[]),[cursor,setCursor]=useState(project.handoff_next_cursor||null),[total,setTotal]=useState(project.handoff_total||0),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const generation=useRef(0),inFlight=useRef(false);
 useEffect(()=>{generation.current++;setItems(project.handoffs||[]);setCursor(project.handoff_next_cursor||null);setTotal(project.handoff_total||0);setError('');setLoading(false);inFlight.current=false;return()=>{generation.current++;};},[project.id,project.handoffs]);
 async function more(){if(!cursor||inFlight.current)return;inFlight.current=true;setLoading(true);setError('');const request=++generation.current;
  try{const page=await api<HandoffPage>(`/api/v1/actions/${project.id}/handoffs?limit=30&cursor=${encodeURIComponent(cursor)}${project.trashed_at?'&state=trash':''}`);if(request!==generation.current)return;setItems(old=>[...old,...page.items.filter(h=>!old.some(x=>x.id===h.id))]);setCursor(page.next_cursor);setTotal(page.total);}
  catch(e){if(request!==generation.current)return;if(e instanceof Error&&['NOT_FOUND','FORBIDDEN','UNAUTHENTICATED'].includes(e.message)){setItems([]);setCursor(null);setTotal(0);invalidate();}else setError(message(e));}
  finally{if(request===generation.current){setLoading(false);inFlight.current=false;}}
 }
 if(!items.length&&!cursor&&!error)return null;
 return <div className="project-history">
  <h3>项目续接</h3>
  {items.map((entry,index)=><HandoffView key={entry.id} handoff={entry} latest={index===0} timezone={timezone}
     open={open} onEdit={onEdit} onDelete={onDelete}/>)}
  <p role="status">已显示 {items.length} / {total} 条续接</p>
  {error&&<p className="error" role="alert">{error}</p>}
  {cursor&&<button type="button" className="secondary" disabled={loading} onClick={()=>void more()}>
    {loading?'正在读取历史…':'查看更早续接'}
  </button>}
 </div>;
}

const handoffLabels=[['session_goal','本次目标'],['confirmed_decisions','已确认决定'],['latest_version_text','最新版本'],
 ['open_questions','未决问题'],['protected_boundaries','不可破坏边界'],['next_step_text','下一步']] as const;

function HandoffView({handoff,latest,timezone,open,onEdit,onDelete}:{
    handoff:Handoff; latest:boolean; timezone:string; open:(id:string)=>void;
    onEdit?:(entry:Handoff)=>void;onDelete?:(entry:Handoff)=>void;
}){
 return <details className="handoff-entry" data-handoff-id={handoff.id} open={latest}>
  <summary>{latest?'最近续接':'历史续接'} · {instant(handoff.created_at,timezone)}</summary>
  {handoffLabels.map(([key,label])=>handoff[key]?.trim()
    ?<div key={key}><strong>{label}</strong><p>{handoff[key]}</p></div>:null)}
  {handoff.source_refs.map((source,index)=>source.available&&source.id
    ?<button type="button" className="text-button" key={source.id} onClick={()=>open(source.id!)}>{source.title||`来源 ${index+1}`}</button>
    :<p key={source.id||`unavailable-${index}`}>来源已删除或不可访问</p>)}
  {onEdit&&<button type="button" className="text-button" onClick={()=>onEdit(handoff)}>编辑续接</button>}
  {onDelete&&<button type="button" className="text-button danger" onClick={()=>onDelete(handoff)}>删除续接</button>}
 </details>;
}

function HandoffDeleteDialog({project,entry,close,saved}:{
    project:ActionRecord; entry:Handoff; close:()=>void; saved:(project:ActionRecord)=>void;
}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const key=useRef(crypto.randomUUID()),inFlight=useRef(false);
 async function remove(){
    if(inFlight.current)return;
    inFlight.current=true;
    setBusy(true);
    setError('');
    try{
        const updated=await api<ActionRecord>(`/api/v1/actions/${project.id}/handoffs/${entry.id}`,'DELETE',
            {base_version:project.row_version},key.current);
        saved(updated);
    }catch(cause){setError(message(cause));}
    finally{inFlight.current=false;setBusy(false);}
 }
 return <Modal title="删除这条续接？" close={()=>{if(!inFlight.current)close();}}>
    <div className="settings-content">
        <p>删除后，这条续接将从项目中移除。</p>
        {error&&<p role="alert" className="error">{error}</p>}
        <button type="button" className="secondary" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="danger-button" disabled={busy} onClick={()=>void remove()}>确认删除续接</button>
    </div>
 </Modal>;
}

function HandoffComposer({project,entry,close,saved}:{
    project:ActionRecord; entry?:Handoff; close:()=>void; saved:(project:ActionRecord)=>void;
}){
 const [fields,setFields]=useState(()=>Object.fromEntries(handoffLabels.map(([key])=>[key,entry?.[key]||'']))),
     [busy,setBusy]=useState(false),[error,setError]=useState(''),[confirm,setConfirm]=useState(false),
     [version,setVersion]=useState(project.row_version),[conflict,setConflict]=useState(false),
     [sourceQuery,setSourceQuery]=useState(''),[sourceKind,setSourceKind]=useState('NOTE'),
     [sources,setSources]=useState<ActionRecord[]>([]),[chosen,setChosen]=useState<{id:string;title:string}[]>([]),
     [sourceError,setSourceError]=useState(''),[createTask,setCreateTask]=useState(false);
 const op=useRef({signature:'',key:''}),locked=useRef(false),live=useRef(true);
 useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
 useEffect(()=>{if(entry)return;let active=true;setSources([]);setSourceError('');const timer=setTimeout(()=>{void api<ActionPage>(`/api/v1/actions?space=${project.workspace_id}&kind=${sourceKind}&q=${encodeURIComponent(sourceQuery)}&limit=30`).then(p=>{if(active)setSources(p.items);}).catch(e=>{if(active)setSourceError(message(e));});},180);return()=>{active=false;clearTimeout(timer);};},[entry,project.workspace_id,sourceQuery,sourceKind]);
 const dirty=handoffLabels.some(([key])=>fields[key]!== (entry?.[key]||''))||chosen.length>0||createTask;
 const leave=()=>{if(!locked.current){if(dirty)setConfirm(true);else close();}};
 useEffect(()=>{if(!dirty)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirty]);
 async function refreshVersion(){try{const fresh=await api<ActionRecord>('/api/v1/actions/'+project.id);if(live.current){setVersion(fresh.row_version);setConflict(false);setError('已核对当前项目版本，续接内容保留。请再次明确保存。');}}catch(e){if(live.current)setError(message(e));}}
 return <Modal title={entry?'编辑项目续接':'追加项目续接'} close={leave}><form className="note-editor-form" onSubmit={async e=>{e.preventDefault();if(locked.current)return;locked.current=true;setBusy(true);setError('');const payload={...fields,base_version:version,...(!entry?{source_refs:chosen.map(n=>n.id),...(createTask?{create_task:true}:{})}:{})},signature=JSON.stringify(payload);if(op.current.signature!==signature)op.current={signature,key:crypto.randomUUID()};try{const r=await api<ActionRecord>(`/api/v1/actions/${project.id}/handoffs${entry?'/'+entry.id:''}`,entry?'PATCH':'POST',payload,op.current.key);if(live.current)saved(r);}catch(e){if(live.current){setError(message(e));setConflict(e instanceof Error&&e.message==='VERSION_CONFLICT');}}finally{locked.current=false;if(live.current)setBusy(false);}}}>
 {handoffLabels.map(([key,label])=><label key={key}>{label}<textarea aria-label={label} required={!entry&&key==='next_step_text'} value={fields[key]} onChange={e=>setFields(v=>({...v,[key]:e.target.value}))}/></label>)}
 {!entry&&<label className="check-label"><input type="checkbox" checked={createTask} onChange={e=>setCreateTask(e.target.checked)}/>同步建为今日待办</label>}
 {!entry&&<details><summary>关联已有来源</summary><label>来源类型<select aria-label="续接来源类型" value={sourceKind} onChange={e=>setSourceKind(e.target.value)}><option value="NOTE">笔记</option><option value="CAPTURE">收件记录</option><option value="TASK">任务</option></select></label><label>搜索来源<input aria-label="搜索续接来源" value={sourceQuery} onChange={e=>setSourceQuery(e.target.value)}/></label><p className="muted">搜索当前项目空间内有权访问的来源，最多关联 20 条。</p>{sourceError&&<p role="alert" className="error">{sourceError}</p>}<div className="handoff-source-options">{sources.map(n=><label className="check-label" key={n.id}><input type="checkbox" checked={chosen.some(x=>x.id===n.id)} disabled={!chosen.some(x=>x.id===n.id)&&chosen.length>=20} onChange={e=>setChosen(old=>e.target.checked?[...old,{id:n.id,title:n.title}]:old.filter(x=>x.id!==n.id))}/>{n.title}</label>)}</div>{chosen.length>0&&<p>已关联：{chosen.map(n=>n.title).join('、')}</p>}</details>}{error&&<p role="alert" className="error">{error}</p>}{conflict&&<button type="button" className="secondary" disabled={busy} onClick={()=>void refreshVersion()}>重新核对项目版本，保留续接内容</button>}<button className="primary" disabled={busy}>{busy?'保存中…':entry?'保存续接':'追加续接'}</button></form>{confirm&&<Modal title="放弃未保存的续接？" close={()=>setConfirm(false)}><div className="leave-options"><button className="primary" onClick={()=>setConfirm(false)}>继续填写</button><button className="text-button danger" onClick={close}>放弃并关闭</button></div></Modal>}</Modal>;
}
