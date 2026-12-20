import {createContext,useContext,useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {Review} from './task-dialogs';
import {DateTime} from 'luxon';
import {ApiError,Modal,message,rawApi} from './shared';
import type {ActionData,ActionRecord,TaskState} from '../../../packages/contracts/p02';
import type {DailyTodayOverview} from '../../../packages/contracts/task-waiting';
import {stateLabels,transitions,finishSeriesReason,repeatMatchesDate,taskRepeat,taskRepeatLabel} from '../../../packages/contracts/task-state';
import './task-workflows.css';

// The daily desktop injects the versioned lazy editor. Other builds use
// their existing synchronous entry without creating another download.
export const FollowEditor=createContext<typeof import('./task-dialogs').FollowReview|null>(null);
export const reopenReason='重新打开，继续处理';
interface TaskRef extends Pick<ActionData,'due_date'|'due_at'|'planned_start_at'|'follow_up_date'|'follow_up_at'|'reminder_at'|'device_context'|'feedback_note'> {
 id:string;workspace_id:string;title:string;row_version:number;state:string;today_focus_rank?:number|null;focus_rank?:number|null;
 counterparty_label?:string;require_feedback?:boolean;task_kind?:string;
}
export const taskRef=(r:ActionRecord):TaskRef=>({...r,...r.data,state:r.data.state||'INBOX'});
export const todaySchedule=(today:string,timezone:string):ActionData=>({due_kind:'DATE_ONLY',due_date:today,due_timezone:timezone});
export function onTodayList(task:TaskRef,today:string,timezone:string){
 if(['WAITING','DONE','CANCELLED'].includes(task.state))return false;
 const rule=taskRepeat(task.device_context);
 const atDay=(at?:string|null)=>at?DateTime.fromISO(at,{zone:timezone}).toISODate():null;
 const due=task.due_date||atDay(task.due_at);
 if(rule?.until){
  if(today>rule.until)return false;
  if(['INBOX','READY','IN_PROGRESS'].includes(task.state)){
   if(due&&due>today||task.follow_up_date&&task.follow_up_date<today||task.follow_up_at&&Date.parse(task.follow_up_at)<Date.now())return false;
   if(task.due_at&&atDay(task.due_at)===rule.until&&Date.parse(task.due_at)<Date.now())return false;
   if(due&&due<today&&repeatMatchesDate(rule,today))return true;
  }
 }
 const finiteOpen=!!rule?.until&&['INBOX','READY','IN_PROGRESS'].includes(task.state);
 if(!finiteOpen&&(task.due_date&&task.due_date<today||task.due_at&&Date.parse(task.due_at)<Date.now()||
    task.follow_up_date&&task.follow_up_date<today||task.follow_up_at&&Date.parse(task.follow_up_at)<Date.now()||
    task.due_date!==today&&[task.planned_start_at,task.reminder_at].some(at=>{const day=atDay(at);return !!day&&day<today;})))return false;
 if(task.today_focus_rank||task.due_date===today||task.follow_up_date===today)return true;
 const instants=[task.due_at,task.planned_start_at,task.follow_up_at,task.reminder_at];
 if(instants.some(at=>at&&DateTime.fromISO(at,{zone:timezone}).toISODate()===today))return true;
 return ['INBOX','READY','IN_PROGRESS'].includes(task.state)&&!task.due_date&&!task.follow_up_date
    &&!instants.some(Boolean)&&repeatMatchesDate(taskRepeat(task.device_context),today);
}
export function needsCompletionFeedback(task:TaskRef){
 return task.task_kind==='BOSS_ASSIGNMENT'&&task.require_feedback&&!(task.state==='SUBMITTED'&&task.feedback_note?.trim());
}
type Guard=()=>void;
type Claim=()=>Guard|undefined;
type Write=(method:string,path:string,body:unknown,replayOnly?:boolean,atDispatch?:Guard)=>Promise<ActionRecord>;
type Run=(operation:(write:Write,guard:Guard)=>Promise<ActionRecord>)=>Promise<false|ActionRecord>;
export function waitingError(cause:unknown,writing=false){
 const code=cause instanceof Error?cause.message:'';
 if(code==='FORBIDDEN'||code==='UNAUTHENTICATED')return '账号或权限已变化，请重新打开工作台核对。';
 if(code==='VERSION_CONFLICT')return '事项已被更新，本次改动没有覆盖它。请核对最新内容。';
 const label=message(cause);
 if(/[一-鿿]/.test(label))return label;
 return writing?'尚未确认是否保存。请先核对列表，或保持相同内容重试。':'暂时无法读取，请检查本机工作台是否在线后重试。';
}
function useTaskWrite(sameActor:()=>boolean,saved:(r:ActionRecord)=>void,refresh?:()=>void,beforeWrite?:()=>void,expectedActor?:string,
 describe:(cause:unknown)=>string=message,denied?:()=>void,claim?:Claim){
 const alive=useRef(true),locked=useRef(false),retry=useRef({signature:'',key:''});
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const run:Run=async operation=>{
   if(locked.current||!sameActor())return false;
   const release=claim?.();
   if(claim&&!release)return false;
   locked.current=true;setBusy(true);setError('');
   const guard=()=>{if(!alive.current||!sameActor())throw Error('会话或页面已切换。');beforeWrite?.();};
   const write:Write=(method,path,body,replayOnly=false,atDispatch)=>{
    guard();const signature=JSON.stringify([method,path,body]);
    // A stale version may only replay the exact in-flight request with its original key.
    if(replayOnly&&retry.current.signature!==signature)throw Error('VERSION_CONFLICT');
    if(retry.current.signature!==signature)retry.current={signature,key:crypto.randomUUID()};
    return rawApi<ActionRecord>(path,method,body,retry.current.key,
      expectedActor?{'X-Mwb-Expected-Actor':expectedActor}:{},()=>{guard();atDispatch?.();},expectedActor?12000:undefined,denied);
   };
   try{
     const record=await operation(write,guard);
     if(!alive.current||!sameActor())return false;
     retry.current={signature:'',key:''};saved(record);
     return record;
   }catch(cause){
     // The CSRF request itself may be denied before the action is dispatched.
     if(denied&&cause instanceof ApiError&&(cause.status===401||cause.status===403)){
       if(sameActor())denied();
       return false;
     }
     if(alive.current&&sameActor()){setError(describe(cause));if(cause instanceof Error&&['VERSION_CONFLICT','TODAY_FOCUS_SLOT_USED','TODAY_FOCUS_DATE_REQUIRED','NOT_FOUND','FORBIDDEN'].includes(cause.message))refresh?.();}
     return false;
   }finally{release?.();locked.current=false;if(alive.current)setBusy(false);}
 };
 return {busy,error,run};
}

export function dates(today:string){
 const day=DateTime.fromISO(today,{zone:'UTC'});
 return [day.plus({days:1}),day.plus({days:3}),day.plus({days:8-day.weekday})].map(t=>t.toISODate()!);
}

function WaitDialog({today,title,person='',busy,disabled=false,error,close,submit}:{disabled?:boolean;today:string;title:string;person?:string;busy:boolean;error:string;
 close:()=>void;submit:(person:string,date:string)=>void}){
 const options=dates(today),[who,setWho]=useState(person),[preset,setPreset]=useState('0'),[custom,setCustom]=useState('');
 const date=preset==='custom'?custom:options[Number(preset)];
 return createPortal(<Modal title="转等待" close={()=>{if(!busy)close();}}>
   <form className="flow-wait" onKeyDown={e=>{if(e.key==='Enter'&&(e.nativeEvent.isComposing||e.keyCode===229))e.preventDefault();}} onSubmit={e=>{e.preventDefault();e.stopPropagation();if(who.trim()&&date&&!busy&&!disabled)submit(who,date);}}>
    <strong>{title}</strong>
    <label>等待对象<input data-autofocus required maxLength={200} value={who} onChange={e=>setWho(e.target.value)}/></label>
    <fieldset><legend>下次跟进</legend><div className="flow-choices">{['明天','3天后','下周一','自定义日期'].map((label,i)=>{
      const key=i===3?'custom':String(i);
      return <button key={key} type="button" aria-pressed={key===preset} onClick={()=>setPreset(key)}>{label}</button>;
    })}</div>{preset==='custom'?<input required type="date" aria-label="自定义跟进日期" value={custom} onChange={e=>setCustom(e.target.value)}/>:<time dateTime={date}>{date}</time>}</fieldset>
    {error&&<p role="alert" className="error">{error}</p>}
    <footer><button type="button" className="secondary" disabled={busy} onClick={close}>取消</button><button className="primary" disabled={busy||disabled||!who.trim()||!date}>确认转等待</button></footer>
   </form></Modal>,document.querySelector('.app-shell')||document.body);
}

const waitData=(person:string,date:string,timezone:string):ActionData=>({state:'WAITING',is_commitment:true,
 commitment_direction:'THEY_PROMISED',counterparty_label:person.trim(),follow_up_kind:'DATE_ONLY',follow_up_date:date,follow_up_timezone:timezone});

export function TaskBadge({state,context}:{state?:string;context?:string}){
 const repeat=taskRepeatLabel(taskRepeat(context));
 return <span className="flow-badges">{state&&<span className={'flow-state state-'+state.toLowerCase()}>{stateLabels[state as TaskState]||state}</span>}
  {repeat&&<span className="flow-repeat">↻ {repeat}</span>}</span>;
}
export function ProjectTaskCount({count,active=true}:{count?:number;active?:boolean}){
 if(typeof count!=='number')return null;
 return <span data-open-tasks={count} className={'flow-project-count'+(!count&&active?' empty':'')}>{count?count+' 项待办':'暂无待办'}</span>;
}
export function TaskTools({task:listed,today,timezone,mode,report,beforeWrite,denied,claim,expectedActor,disabled=false,sameActor,saved,refresh,openEditor,waiver='',focusEnabled=true}:{
 report?:(note:string)=>void;claim?:Claim;denied?:()=>void;task:TaskRef;today:string;timezone:string;mode:'today'|'list'|'waiting'|'editor'|'weekly';expectedActor?:string;
 disabled?:boolean;beforeWrite?:()=>void;sameActor:()=>boolean;saved:(r:ActionRecord)=>void;refresh?:()=>void;openEditor?:(finishSeries?:boolean)=>void;waiver?:string;focusEnabled?:boolean;
}){
 const [confirmed,setConfirmed]=useState<TaskRef|null>(null);
 // A list refresh can arrive after the user takes their next action. Only our own acknowledged version may supersede it.
 const task=confirmed?.id===listed.id&&confirmed.row_version>listed.row_version?confirmed:listed;
 const {error,busy,run}=useTaskWrite(sameActor,r=>{setConfirmed(taskRef(r));saved(r);},refresh,beforeWrite,expectedActor,
    mode==='waiting'||mode==='today'&&task.state==='WAITING'?e=>waitingError(e,true):message,denied,claim);
 const FollowReview=useContext(FollowEditor);
 const [waiting,setWaiting]=useState<{task:TaskRef;day:string;zone:string}>();
 const openWait=()=>setWaiting({task,day:today,zone:timezone});
 const changed=!!waiting&&(waiting.task.id!==task.id||waiting.task.workspace_id!==task.workspace_id||
   waiting.task.row_version!==task.row_version||waiting.day!==today||waiting.zone!==timezone);
 const trigger=useRef<HTMLElement|null>(null);
 const closeReview=()=>{
   const target=trigger.current;
   setReview(null);
   requestAnimationFrame(()=>{
     const active=document.activeElement;
     if(target?.isConnected&&sameActor()&&(active===document.body||active?.matches('.quick-trigger,.page-heading .primary')))
       target.focus({preventScroll:true});
   });
 };
 const [review,setReview]=useState<Review|null>(null);
 const reviewChanged=!!review&&(review.version!==task.row_version||review.id!==task.id||review.space!==task.workspace_id||review.today!==today||review.zone!==timezone);
 const ask=(kind:Review['kind'],button:HTMLElement)=>{
   trigger.current=button;
  report?.('');
  setReview({kind,id:task.id,space:task.workspace_id,version:task.row_version,today,zone:timezone});
 };
 const path='/api/v1/actions/'+task.id,closed=['DONE','CANCELLED'].includes(task.state),blocked=disabled||busy||(mode==='waiting'&&task!==listed);
 const patch=(values:ActionData,stamp?:string,checkedDay?:string,preview?:ActionRecord)=>run(async(write,guard)=>{
   const current=await rawApi<ActionRecord>(path,'GET',undefined,undefined,expectedActor?{'X-Mwb-Expected-Actor':expectedActor}:{},guard,checkedDay||expectedActor?12000:undefined,denied);
   guard();
   if(denied&&(current.created_by!==expectedActor||current.workspace_id!==task.workspace_id||
       current.record_kind!=='TASK'||current.trashed_at))throw Error('FORBIDDEN');
   if(checkedDay){
    if(DateTime.now().setZone(timezone).toISODate()!==checkedDay)throw Error('日期已经变化，请关闭后重新查看。');
    if(current.id!==task.id||current.created_by!==expectedActor||current.record_kind!=='TASK'||current.trashed_at)throw Error('FORBIDDEN');
   }
   const source=preview??current;
   const stale=current.row_version!==task.row_version;
   if((stale&&!preview)||source.id!==task.id||source.row_version!==task.row_version)throw Error('VERSION_CONFLICT');
   let content=source.content;
   if(stamp){
    content+=(content&&!content.endsWith('\n')?'\n':'')+stamp;
    if(content.length>10000)throw Error('正文加上跟进记录将超过 10000 个字符。请先编辑正文，再记录这次跟进。');
   }
   const verifyTime=()=>{
    if(!checkedDay||stale)return;
    const now=DateTime.now().setZone(timezone);
    if(now.toISODate()!==checkedDay)throw Error('日期已经变化，请关闭后重新查看。');
    if(values.follow_up_local&&DateTime.fromISO(values.follow_up_local,{zone:timezone}).toMillis()<=now.toMillis())
     throw Error('已到所选时刻，请另选时间再保存。');
   };
   return write('PATCH',path,{kind:'TASK',title:source.title,content,visibility:source.visibility,base_version:task.row_version,data:values},stale,verifyTime);
 });
 const move=(state:TaskState,reason?:string)=>run(write=>write('POST',path+'/transition',{base_version:task.row_version,state,
    ...(reason?{reason}:closed?{reason:reopenReason}:{}),...(state==='DONE'&&waiver.trim()?{waiver_reason:waiver.trim()}:{})}));
 const focus=()=>run(async(write,guard)=>{
   const view=await rawApi<DailyTodayOverview>('/api/v1/daily-today','GET',undefined,undefined,
     expectedActor?{'X-Mwb-Expected-Actor':expectedActor}:{},guard,12000,denied);
   guard();
   if(denied&&(view.date!==today||view.timezone!==timezone))throw Error('日期或时区已有变化，请刷新核对。');
   const rank=(task.focus_rank??task.today_focus_rank)?null:[1,2,3].find(value=>!view.focus_used_ranks.includes(value));
   if(rank===undefined)throw Error('今日重点最多 3 项，可先取消一项再添加');
   return write('POST',path+'/focus',{base_version:task.row_version,date:view.date,rank});
 });
 const waitingRow=mode==='waiting'||mode==='today'&&task.state==='WAITING';
 const complete=()=>openEditor&&needsCompletionFeedback(task)?openEditor():void move('DONE');
 return <div className="flow-tools" data-task-tools={task.id}>
   {mode==='editor'&&<div role="group" className="flow-choices" aria-label="常用状态">
     {(['READY','IN_PROGRESS','WAITING','DONE'] as const).map(s=><button type="button" key={s} disabled={blocked||s===task.state||!transitions[task.state as TaskState]?.includes(s)}
       aria-pressed={s===task.state} onClick={()=>s==='WAITING'?openWait():void move(s)}>{s==='WAITING'?'等待反馈':stateLabels[s]}</button>)}</div>}
   {closed?<button type="button" className="flow-button" disabled={blocked} onClick={()=>void move('READY')}>重新打开</button>:<>
    {mode!=='weekly'&&taskRepeat(task.device_context)&&<button type="button" className="flow-button"
      disabled={blocked} onClick={()=>openEditor&&needsCompletionFeedback(task)&&!waiver.trim()?openEditor(true):void move('DONE',finishSeriesReason)}>此任务已完结</button>}
    {mode==='list'&&<button type="button" className="flow-button" disabled={blocked} aria-label={'完成 '+task.title} onClick={complete}>完成</button>}
    {mode==='list'&&task.state!=='WAITING'&&!onTodayList(task,today,timezone)&&<button type="button" className="flow-button" disabled={blocked}
      onClick={()=>void patch(todaySchedule(today,timezone))}>排入今日</button>}
    {focusEnabled&&task.state!=='WAITING'&&(mode==='editor'||mode==='today'||mode==='list')&&<button type="button" className="flow-button focus-star" aria-pressed={!!task.today_focus_rank}
       aria-label={(task.today_focus_rank?'移除今日重点 ':'加入今日重点 ')+task.title} disabled={blocked} onClick={()=>void focus()}>
       {task.today_focus_rank?'★':'☆'}{mode==='editor'?' 今日重点':''}</button>}
    {mode!=='weekly'&&!waitingRow&&task.state!=='WAITING'&&<button type="button" className="flow-button" disabled={blocked} onClick={openWait}>转等待</button>}
    {waitingRow&&<>
      <button type="button" className="flow-button flow-follow" disabled={blocked||!expectedActor} onClick={e=>ask('follow',e.currentTarget)}>跟进</button>
      <button type="button" className="flow-button" disabled={blocked||!expectedActor} onClick={e=>ask('return',e.currentTarget)}>转回待办</button>
      <button type="button" className="flow-button" disabled={blocked} onClick={complete}>完成</button></>}
   </>}
   {review&&expectedActor&&FollowReview&&<FollowReview busy={busy} review={review} describe={waitingError} denied={denied} expectedActor={expectedActor} sameActor={sameActor}
     blocked={blocked} error={error} stale={reviewChanged} close={closeReview}
     submit={(preview,data,stamp)=>{if(!reviewChanged&&!blocked)void patch(data,stamp,review.today,preview).then(ok=>{
       if(!ok)return;
       closeReview();
       // Replaying a receipt returns the current record, which may have been edited again.
       const d=ok.data;
       const held=ok.id===preview.id&&ok.row_version===preview.row_version+1&&
        (review.kind==='return'?d.state==='READY'&&d.due_date===review.today&&!d.is_commitment&&!d.follow_up_kind:
         d.follow_up_timezone===data.follow_up_timezone&&d.follow_up_kind===data.follow_up_kind&&
         (d.follow_up_kind==='DATE_ONLY'?d.follow_up_date===data.follow_up_date:d.follow_up_local?.slice(0,16)===data.follow_up_local)&&
         (!stamp||ok.content.endsWith(stamp)));
       const at=d.follow_up_date||d.follow_up_local?.slice(0,16).replace('T',' ');
       report?.(!held?'事项另有更新，请核对最新安排。':review.kind==='return'?'已转回今日待办':(stamp?'已记录跟进，下次为 ':'跟进改为 ')+at);
     });}}/>}
   {error&&!waiting&&!review&&<span className="flow-error" role="alert">{error}</span>}
   {waiting&&<WaitDialog title={waiting.task.title} today={waiting.day} person={waiting.task.counterparty_label}
      busy={busy} disabled={blocked||changed} error={changed?'任务或日期有更新，请关闭后重新核对。':error} close={()=>setWaiting(undefined)}
      submit={(person,date)=>{
        if(!blocked&&!changed)void patch(waitData(person,date,waiting.zone)).then(ok=>{if(ok)setWaiting(undefined);});
      }}/>}
  </div>;
}

export type WaitingNote={id?:string;row_version?:number;workspace_id:string;title:string;content:string};
export function WaitingFromNote({note,timezone,sameActor,close,saved}:{note:WaitingNote;timezone:string;sameActor:()=>boolean;
  close:()=>void;saved:(r:ActionRecord)=>void}){
 const {run,busy,error}=useTaskWrite(sameActor,saved);
 return <WaitDialog title={note.title} today={DateTime.now().setZone(timezone).toISODate()!} busy={busy} error={error} close={close} submit={(person,date)=>{
   void run(async(write,guard)=>{
     const source=note.id?await rawApi<WaitingNote>('/api/v1/workspaces/'+note.workspace_id+'/records/'+note.id,'GET',undefined,undefined,{},guard):note;
     if(source.row_version!==note.row_version)throw Error('VERSION_CONFLICT');
     return write('POST','/api/v1/workspaces/'+source.workspace_id+'/actions',{kind:'TASK',title:source.title,content:source.content,visibility:'OWNER_ONLY',data:waitData(person,date,timezone)});
   });
 }}/>;
}
export function ProjectTaskInline({project,today,timezone,sameActor,saved,beforeWrite,disabled=false}:{project:{id:string;workspace_id:string;title:string};
 today:string;timezone:string;sameActor:()=>boolean;saved:(r:ActionRecord)=>void;beforeWrite?:()=>void;disabled?:boolean}){
 const [open,setOpen]=useState(false),[title,setTitle]=useState('');
 const {run,busy,error}=useTaskWrite(sameActor,r=>{setTitle('');setOpen(false);saved(r);},undefined,beforeWrite);
 const create=()=>{if(!disabled&&title.trim())void run(write=>write('POST','/api/v1/workspaces/'+project.workspace_id+'/actions',{
  kind:'TASK',title:title.trim(),content:'',visibility:'OWNER_ONLY',
  data:{state:'READY',project_id:project.id,due_kind:'DATE_ONLY',due_date:today,due_timezone:timezone}}));};
 return <ProjectTaskFields {...{project,open,setOpen,title,setTitle,create,disabled,busy,error}}/>;
}

export function ProjectTaskFields({project,open,setOpen,title,setTitle,create,disabled,busy,error,label='创建待办',focus=true}:{
 project:{title:string};open:boolean;setOpen:(value:boolean)=>void;title:string;setTitle:(value:string)=>void;
 create:()=>void;disabled:boolean;busy:boolean;error?:string;label?:string;focus?:boolean;
}){
 return <div className="flow-split">{open?<><input aria-label={'拆待办 '+project.title} autoFocus={focus} disabled={busy} maxLength={240} value={title}
    onChange={e=>setTitle(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();create();}}}/>
   <button type="button" className="flow-button" disabled={disabled||busy||!title.trim()} onClick={create}>{label}</button>
   <button type="button" className="flow-button" disabled={busy} onClick={()=>setOpen(false)}>取消</button></>:
   <button type="button" className="flow-button" disabled={disabled} onClick={()=>setOpen(true)}>+ 拆待办</button>}
   {error&&<span className="flow-error" role="alert">{error}</span>}</div>;
}
