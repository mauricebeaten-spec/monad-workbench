import {bindingBytes,previewBytes} from '../../../packages/contracts/triage-text';
import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {voiceMessage,type VoiceClip} from './today-voice';
import {businessDate} from './action-common';
import type {TodayCandidate} from '../../../packages/contracts/task-waiting';
import {authorizationKey} from './tab-account';
import {ApiError,boardSpaceName,message,type Space,type User} from './shared';
import {coreWrites} from './read-only-view';
import {confirmVisibleAccess} from './tab-account';
import {useCaptureVoice} from './use-capture-voice';
import {CaptureConfirm,ListenBack} from './capture-confirm';
import type {CaptureReview as ReviewEditor} from './capture-review';
import {checkItems,directInput,linesForReview,matchAction,sameRequest,type CapturePage,type DirectInput,
 type CaptureRow as Draft,type Review} from './capture-session';
import {capturePost,saveDraft,validation} from './capture-submit';
export {localTaskDue,uniqueTaskInstant} from './capture-submit';
export {stopOtherCaptureVoice} from './use-capture-voice';
import type {CapturePreview} from './capture-preview';
import {dateStamp,plannedLines} from './capture-dates';
import './capture.css';
import './capture-dates.css';

type Props={
 Preview:typeof CapturePreview;
 ReviewEditor:typeof ReviewEditor;
 spaces:Space[];scope:string;space:string;user:User;date:string;slot:CapturePage;globalCapture?:boolean;
 busy:boolean;sameActor:()=>boolean;beforeWrite?:()=>void;reject?:()=>void;workingChanged?:(value:boolean)=>void;
 directDone:(place:string,clear:boolean,active:boolean,savedDay:string)=>void;completed:(clear:boolean)=>Promise<void>
};
type Send=({kind:'text';text:string}|{kind:'audio';take:VoiceClip})&{stamp:number;date:string};
export function TodayTriage(props:Props){
 const identity=JSON.stringify([props.slot.id,props.user.id,props.scope,props.user.timezone,authorizationKey(props.spaces)]);
 return <BoundCapture key={identity} {...props}/>;
}

// A fixed mobile toolbar can cover a focused suggestion even when the whole
// button intersects the viewport. Move only the daily field being edited.
function revealChoice(form:HTMLFormElement|null){
 if(!form||!form.closest('.daily-board')||window.innerWidth>=1024||document.querySelector('dialog[open]'))return;
 const focus=document.activeElement;
 const choice=form.querySelector<HTMLElement>('.cap-dates-open');
 if(!choice||!(focus instanceof HTMLElement)||!form.contains(focus))return;
 const field=form.querySelector('textarea');
 const target=field===focus?choice:focus;
 const screen=window.visualViewport;
 if(screen&&screen.scale!==1)return;
 const offset=screen?.offsetTop??0;
 const bar=document.querySelector('.app-shell .bottom-nav')?.getBoundingClientRect();
 const head=document.querySelector('.app-shell .topbar')?.getBoundingClientRect();
 const top=Math.max(offset,head?.bottom??0)+4;
 const bottom=Math.min(offset+(screen?.height??window.innerHeight),bar?.height?bar.top:Infinity)-4;
 const box=target.getBoundingClientRect();
 if(bottom-top<box.height)return;
 if(box.bottom>bottom&&focus===field&&field.getBoundingClientRect().top-top<box.bottom-bottom)return;
 if(box.bottom>bottom||box.top<top)window.scrollBy({top:box.bottom>bottom?Math.ceil(box.bottom-bottom):Math.floor(box.top-top),behavior:'instant'});
}

function BoundCapture(props:Props){
 const {slot,scope,user,spaces,ReviewEditor:CaptureReview}=props;
 const {text:value,place,direct,review,stamp:entryStamp}=useSyncExternalStore(slot.listen,slot.get);
 // The global composer can remain mounted overnight without a board refresh.
 // A fresh local day is safe for its review only. The board must reload its own data.
 const date=props.globalCapture&&review?.kind==='calendar'?businessDate(user.timezone):props.date;
 const [dayCheck,setDayCheck]=useState<{day:string;version:Review}>();
 const target=scope||place||props.space;
 const captureId=useId(),entry=useRef<HTMLTextAreaElement>(null),locked=useRef(false),mounted=useRef(false);
 const latest=useRef(props);latest.current=props.date===date?props:{...props,date};
 const [working,setWorking]=useState<'triage'|'save'|''>(''),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const [prompt,setPrompt]=useState<Send>(),[discard,setDiscard]=useState<'text'|'ticket'>(),[opened,setOpened]=useState(false);
 const [returning,setReturning]=useState<Review>();
 const current=()=>slot.active()&&mounted.current&&latest.current.sameActor()&&latest.current.slot===slot;
 const disabled=props.busy||!!working||!!direct||!!review||!!prompt||!spaces.length;
 const mic=useCaptureVoice(captureId,!disabled,current,take=>setPrompt({kind:'audio',take,stamp:slot.get().stamp,date}),setNotice);
 const {voice,devices,deviceId,level,quiet,seconds}=mic;
 const inVoice=voice!=='idle';
 useLayoutEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const occupied=!!working||!!direct?.busy||inVoice||!!prompt||!!discard||!!returning||!!(review&&opened);
 useLayoutEffect(()=>{latest.current.workingChanged?.(occupied);},[occupied]);
 const lastOccupied=useRef(false);
 useLayoutEffect(()=>{
  const prev=lastOccupied.current;
  lastOccupied.current=occupied;
  if(!prev||occupied)return;
  queueMicrotask(()=>{
   if(!current()||!entry.current?.isConnected||entry.current.disabled)return;
   const focused=document.activeElement;
   if(focused!==document.body&&focused?.isConnected&&!focused.matches('dialog'))return;
   const dialog=entry.current.closest('dialog');
   if(!dialog&&document.querySelector('dialog[open]'))return;
   entry.current.focus({preventScroll:true});
  });
 },[occupied]);
 useEffect(()=>{
  if(prompt?.kind!=='audio')return;
  const clear=()=>setPrompt(undefined);
  const hide=()=>{if(document.hidden)clear();};
  window.addEventListener('pagehide',clear);document.addEventListener('visibilitychange',hide);
  return ()=>{window.removeEventListener('pagehide',clear);document.removeEventListener('visibilitychange',hide);};
 },[prompt]);
 useEffect(()=>{
  if(!notice)return;
  const t=setTimeout(()=>setNotice(''),6200);
  return ()=>clearTimeout(t);
 },[notice]);
 useLayoutEffect(()=>{
  const node=entry.current;if(!node)return;
  const floor=props.globalCapture?88:24;
  node.style.height=floor+'px';
  if(value)node.style.height=Math.min(props.globalCapture?168:84,Math.max(floor,node.scrollHeight))+'px';
 },[value,props.globalCapture,voice]);
 const display=(space:string)=>boardSpaceName(spaces.find(s=>s.id===space));
 const names=()=>latest.current.spaces.map(s=>s.id);
 const verify=(space?:string)=>{
  const active=latest.current;
  if(!current()||(scope&&!active.spaces.some(s=>s.id===scope))||active.scope!==scope||user.id!==active.user.id||active.user.timezone!==user.timezone||
     (space&&(!active.spaces.some(s=>s.id===space)||scope&&space!==scope)))throw Error('账户或空间已变化，请重新核对。');
  active.beforeWrite?.();
  if(active.date!==date||businessDate(active.user.timezone)!==date)throw Error('日期已变化，请重新打开核对。');
 };
 function failed(e:unknown){
  if(!current())return;
  if(e instanceof ApiError&&[401,403].includes(e.status)&&coreWrites){
   if(props.reject)props.reject();else window.dispatchEvent(new Event('mwb-account-rejected'));
  }
 }
 const proposed=directInput(value,target,date,user.timezone);
 const same=!direct||sameRequest(proposed,direct.input);
 async function addDirect(input:DirectInput=proposed){
  if(locked.current||props.busy||direct?.busy||review||inVoice||prompt||!input.body.title||!input.space)return;
  if(input.body.title.length>240){setNotice('直加待办的标题最多 240 字，请缩短或按行拆分。');return;}
  if(input.body.data.due_timezone!==user.timezone){setError('时区已变化，请先核对原处。');return;}
  const guard=()=>verify(input.space);
  let ticket,sent=false;
  try{guard();ticket=slot.claim(input);}
  catch(e){if(current())setError(e instanceof Error?e.message:'请核对日期和空间。');return;}
  setNotice('');setError('');
  try{
   const reply=await capturePost('/api/v1/workspaces/'+input.space+'/actions',input.body,ticket.key,user.id,guard,{},16000,()=>{sent=true;});
   matchAction(reply,user.id,input.space,input.body);
  }catch(e){
   if(!sent&&!direct){
    slot.unsent(ticket);
    if(current())setError('请求未发出，请确认日期和空间后重试。');
   }else slot.uncertain(ticket);
   failed(e);return;
  }
  if(!props.sameActor())return;
  const clear=slot.accept(ticket);
  if(current()&&props.globalCapture&&!clear)setNotice('上一条已保存。当前输入仍可继续编辑。');
  props.directDone(input.space,clear,current(),input.body.data.due_date);
 }
 const lines=value.split(/\r\n?|\n/u).filter(line=>line.trim()).length;
 function begin(kind:Review['kind'],original:string,items:TodayCandidate[],stamp:number){
  const rows=items.map(item=>({...item,
    key:crypto.randomUUID(),ruleKey:crypto.randomUUID()}));
  slot.begin({kind,original,stamp,rows,zone:user.timezone,done:0,...(kind==='calendar'?{calendarDay:date}:{})});
  setError('');setNotice('');setOpened(true);
 }
 const plan=useMemo(()=>plannedLines(value,target,date),[value,target,date]);
 useLayoutEffect(()=>{
  const form=entry.current?.form;
  if(!form||props.globalCapture||!plan||inVoice||disabled)return;
  const reveal=()=>revealChoice(form);
  reveal();
  window.visualViewport?.addEventListener('resize',reveal);
  return ()=>window.visualViewport?.removeEventListener('resize',reveal);
 },[plan,inVoice,disabled,props.globalCapture]);
 const single=plan?.rows.length===1?plan.rows[0]:undefined;
 function schedule(){
  if(!plan||disabled||inVoice||locked.current||!target)return;
  try{
   verify(target);
   begin('calendar',value,plan.rows,entryStamp);
  }catch(e){setError(e instanceof Error?e.message:'请核对日期和空间。');}
 }
 function split(){
  if(disabled||inVoice||locked.current||!target)return;
  try{verify(target);begin('lines',value,linesForReview(value,target,date),slot.get().stamp);}
  catch(e){setError(e instanceof Error?e.message:'请核对每行内容。');}
 }
 const dayChanged='日期已变化，请核对“今天、明天”等日期并重新预览。';
 useLayoutEffect(()=>{
  if(prompt?.kind==='text'&&prompt.date!==date){
   setPrompt(undefined);setError(dayChanged);
  }
 },[prompt,date]);
 function offer(){
  if(disabled||inVoice||locked.current)return;
  const text=value.replace(/[\r\n\t]+/g,' ').trim();
  if(!text)return;
  setError('');setPrompt({kind:'text',text,stamp:slot.get().stamp,date});
 }
 async function send(input:Send,visible?:string){
  if(locked.current||prompt!==input||props.busy||review||direct||inVoice||!current())return;
  if(input.kind==='text'&&(input.date!==date||input.date!==businessDate(user.timezone))){
   setPrompt(undefined);setError(dayChanged);return;
  }
  setPrompt(undefined);locked.current=true;setWorking('triage');setNotice('');setError('');
  const stamp=input.stamp;
  const guard=()=>{
   verify();
   if(input.date!==date||document.hidden||slot.get().stamp!==stamp||slot.get().review||slot.get().direct)throw Error('CAPTURE_CHANGED');
  };
  try{
   guard();
   if(coreWrites)await confirmVisibleAccess();
   const body={consent:true,...(scope?{scope}:{})};
   const extra:Record<string,string>={};
   if(input.kind==='text'){
    if(!visible)throw Error('PREVIEW_REQUIRED');
    const digest=async(bytes:Uint8Array<ArrayBuffer>)=>{
     const hash=await crypto.subtle.digest('SHA-256',bytes);
     return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
    };
    const tag='v1.'+await digest(previewBytes(visible,!!scope,input.date));
    const binding=await digest(bindingBytes(input.text,scope,input.date,tag));
    extra['X-MWB-Draft-Preview']=tag+'.'+binding;
   }
   const result=await (input.kind==='audio'?
    capturePost<{transcript?:string;items:unknown}>('/api/v1/daily-today/ai-voice-triage',
     {...body,format:'wav',audio:input.take.audio},input.take.key,user.id,guard,{},90000):
    capturePost<{transcript?:string;items:unknown}>('/api/v1/daily-today/ai-triage',
     {...body,text:input.text},crypto.randomUUID(),user.id,guard,extra,65000));
   if(coreWrites)await confirmVisibleAccess();
   verify();
   const original=input.kind==='audio'?result.transcript:input.text;
   if(typeof original!=='string'||!original.trim()||original.length>4000)throw Error('INVALID_CAPTURE_RESULT');
   begin(input.kind,original,checkItems(result.items,scope,names()),stamp);
  }catch(e){
   failed(e);
   if(current()){
    const invalid=e instanceof Error&&['INVALID_CAPTURE_RESULT','UNCONFIRMED_RECORD'].includes(e.message);
    setError(invalid?'结果未通过核对，未写入。请检查原文或直接保存。':
     (input.kind==='audio'?voiceMessage(e):input.date!==businessDate(user.timezone)?dayChanged:
      e instanceof ApiError&&e.message==='TRIAGE_PREVIEW_REQUIRED'?'预览已失效，原文已保留。请重新预览。':'分拣未完成，原文已保留。')+' 不会自动重发。');
   }
  }finally{locked.current=false;if(current())setWorking('');}
 }
 function dismiss(){
  if(locked.current)return;
  setOpened(false);setError('');setDayCheck(undefined);
 }
 function abandon(){
  if(!review||locked.current)return;
  const posted=review.done>0||review.rows.some(row=>row.attempted);
  slot.finishReview(review,posted);dismiss();
  setNotice(posted?'已结束核对。已提交的事项没有撤销。':'已放弃整理。');
 }
 function patch(owner:string,key:string,change:Partial<Draft>){
  slot.change(owner,r=>({...r,rows:r.rows.map(d=>d.key===key?{...d,...change}:d)}));
 }
 function checkCalendar(consent?:{day:string;version:Review}){
  if(!review||!current()||props.busy||locked.current||review.saving||slot.get().review!==review)return;
  if(review.kind==='calendar'){
   const actual=businessDate(user.timezone);
   if(review.zone!==user.timezone){setError('账户时区有变化，请先恢复原时区再核对。');return;}
   if(actual!==date&&!props.globalCapture){
    // Ask the board to revalidate stale permissions and its business day.
    try{verify();}catch{setError('今天已变化，请等今日安排刷新后再核对。');}
   }
   if(actual!==date||(consent?consent.day!==actual||consent.version!==review:review.calendarDay!==actual)){
    setDayCheck({day:actual,version:review});return;
   }
  }
  setDayCheck(undefined);void confirm();
 }
 async function confirm(){
  if(locked.current||!review||!current()||props.busy||!review.rows.length||slot.get().review!==review)return;
  if(review.zone!==user.timezone){setError('账户时区有变化，请先恢复原时区再核对。');return;}
  locked.current=true;setWorking('save');setError('');setNotice('');
  let saved=0,owner='',notified=false,taskSaved=false;
  try{
   verify();
   const errors=review.rows.map(d=>validation(d,user.timezone,spaces));
   if(errors.some(Boolean)){
    slot.change(review,r=>({...r,rows:r.rows.map((d,i)=>({...d,error:errors[i]||d.error}))}));
    setError('请先处理标出的项目，本次尚未提交。');return;
   }
   try{owner=slot.claimReview(review);}catch(e){setError(e instanceof Error?e.message:'请核对重复项。');return;}
   for(const d of review.rows){
    const guard=()=>{verify(d.workspace_id);if(slot.get().review?.saving!==owner)throw Error('CAPTURE_CHANGED');};
    let sent=false;
    guard();patch(owner,d.key,{error:''});
    try{
     await saveDraft(d,review.zone,user.id,guard,id=>{
      taskSaved=true;patch(owner,d.key,{taskId:id});
     },()=>{
      sent=true;patch(owner,d.key,{attempted:true});
     });
     slot.completeRow(owner,d);saved++;
    }catch(e){
     if(!sent&&!d.attempted&&!d.taskId){
      patch(owner,d.key,{attempted:false,error:'请求未发出，请检查连接、日期和空间后重试。'});
      failed(e);
      break;
     }
     const refused=e instanceof ApiError&&[400,422].includes(e.status)&&!d.attempted&&
      ['INVALID_REQUEST','INVALID_DEVICE_CONTEXT','CONTENT_REQUIRED','COUNTERPARTY_REQUIRED','INVALID_CONTENT_ORIGIN'].includes(e.message)&&
      !slot.get().review?.rows.find(row=>row.key===d.key)?.taskId;
     patch(owner,d.key,refused?{attempted:false,error:'未能保存。'+message(e),key:crypto.randomUUID(),ruleKey:crypto.randomUUID()}:
       {attempted:true,error:'结果待核对，请先查看原处。重试沿用本次编号。'});
     failed(e);
     if(!current()||e instanceof ApiError&&[401,403].includes(e.status))break;
    }
   }
   const done=saved===review.rows.length;
   if(done){
    slot.finishReview(owner,true);
    if(current()){setOpened(false);setNotice('已保存 '+(review.done+saved)+' 项。');}
   }
   if((saved||taskSaved)&&props.sameActor()){
    notified=true;
    await props.completed(done&&!slot.dirty()&&current());
   }
  }catch{
   if((saved||taskSaved)&&!notified&&props.sameActor())await props.completed(false).catch(()=>undefined);
   if(current())setError('操作已暂停，请核对日期、空间和已提交的事项。');
  }finally{if(owner)slot.release(owner);locked.current=false;if(current())setWorking('');}
 }
 const blocked=props.busy||!!working||!!direct?.busy;
 const resume=!!review&&!opened;
 const canReturn=resume&&!review.saving&&!review.done&&!review.rows.some(row=>row.attempted||row.taskId);
 return <>
   <form className="dt-quick dt-capture cap-entry" onFocus={e=>revealChoice(e.currentTarget)} data-preview={prompt?.kind==='text'||undefined} onSubmit={e=>{e.preventDefault();offer();}}>
    <div className="dt-capture-source">
     <textarea ref={entry} data-autofocus rows={props.globalCapture?3:1} maxLength={2000}
      aria-label="随手记下想法或待办" placeholder="记一件事，或粘贴多行清单…" value={value}
      readOnly={resume} disabled={!spaces.length||!!working||inVoice}
      onChange={e=>{slot.edit(e.target.value,target);setNotice('');setError('');}}
      onKeyDown={e=>{
       if(e.key!=='Enter'||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;
       if(e.shiftKey&&e.ctrlKey&&!e.metaKey&&!e.altKey&&plan){
         e.preventDefault();if(!e.repeat)schedule();
       }else if(e.altKey&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey){
        e.preventDefault();if(!e.repeat&&same)void addDirect();
       }else if(!e.altKey&&!e.shiftKey&&(e.ctrlKey||e.metaKey)){
        e.preventDefault();if(!e.repeat)offer();
       }
      }}/>
      {props.globalCapture&&value&&!inVoice&&!direct&&!review&&!working&&<button type="button" className="cap-clear"
       aria-label="清空速记" title="清空速记" onClick={()=>setDiscard('text')}>×</button>}
     {devices.length>=2&&!inVoice&&!review&&<select aria-label="选择麦克风" title="选择麦克风"
       value={devices.some(d=>d.deviceId===deviceId)?deviceId:''} onChange={e=>mic.remember(e.target.value)}>
       <option value="">系统麦克风</option>{devices.map((d,i)=><option key={d.deviceId} value={d.deviceId}>{d.label||'麦克风 '+(i+1)}</option>)}
     </select>}
    </div>
    {(lines>1||plan)&&!inVoice&&!review&&!direct&&<div className="cap-split" data-date-option={!!plan||undefined}>
      {plan?<span className="cap-local-date">
       <svg aria-hidden="true" viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <rect x="2.5" y="4" width="15" height="13.5" rx="2.5"/><path d="M3 8h14M6 2v4m8-4v4m-8 6h2m3 0h2"/></svg>
       {single?.due_date?<time dateTime={single.due_date}>{[dateStamp(single.due_date,date),single.time_hm].filter(Boolean).join(' ')}</time>:
        <span>{plan.matched} / {lines} 行有日期</span>}
      </span>:<span>共 {lines} 行 · 本机整理</span>}
      {lines>1&&<button type="button" disabled={disabled} title="每行先排今天，再逐条核对" onClick={split}>按行拆分</button>}
      {plan&&<button type="button" disabled={disabled} aria-keyshortcuts="Control+Shift+Enter" className="cap-dates-open"
        title="在本机按行核对日期，保留原文（Ctrl+Shift+Enter）" onClick={schedule}>核对日期</button>}
    </div>}
    {!review&&<div className={'dt-capture-actions'+(inVoice?' cap-voice':'')}>
     {voice==='finishing'?<span className="dt-voice-time" role="status">正在整理录音…</span>:<>
      <button type="button" className="dt-mic" aria-label="按住说" title="按住说话，松开即停。键盘可用空格开始和结束。" aria-pressed={voice==='recording'}
        disabled={!inVoice&&disabled} onContextMenu={e=>e.preventDefault()} onPointerDown={mic.press} onPointerUp={mic.release}
        onPointerCancel={mic.lost} onLostPointerCapture={mic.lost}
        onKeyDown={e=>{if((e.key==='Enter'||e.key===' ')&&e.repeat)e.preventDefault();}}
        onClick={e=>{if(e.detail===0)mic.toggle();}}>
       <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6">
        <rect x="7" y="2" width="6" height="10" rx="3"/><path d="M4.5 9a5.5 5.5 0 0011 0M10 15v3m-3 0h6"/></svg>按住说</button>
      {voice==='opening'||voice==='recording'?<>
       <span className="dt-voice-time" role="status">{voice==='opening'?'正在打开麦克风…':'00:'+String(seconds).padStart(2,'0')+' / 00:45'}</span>
       <button type="button" disabled={voice==='opening'} onClick={mic.finish}>停止录音</button>
       <button type="button" onClick={mic.cancel}>取消</button></>:<>
       <button type="submit" className="cap-ai" aria-keyshortcuts="Control+Enter Meta+Enter" title="先核对要发送给 BASE-01 的文字（Ctrl+Enter）"
        disabled={disabled||!value.trim()}>{working==='triage'?'分拣中…':'AI 分拣'}</button>
       <select className="dt-direct-target" aria-label="直加保存空间" title="直加待办的保存空间"
        disabled={!!scope||!!working||!spaces.length} value={target} onChange={e=>slot.edit(value,e.target.value)}>
        {spaces.filter(s=>!scope||s.id===scope).map(s=><option key={s.id} value={s.id}>{boardSpaceName(s)}</option>)}
       </select>
       <button type="button" className="dt-add-direct dt-primary" aria-keyshortcuts="Alt+Enter"
        title="仅保存到本机今日待办（Alt+Enter）" disabled={blocked||!value.trim()||!target||!same}
        onClick={()=>void addDirect()}>
        {direct?.busy?'保存中…':direct&&same?'按原内容重试':plan?'直加今日':'直加待办'}</button>
       </>}
     </>}
    </div>}
    {voice==='recording'&&<div className="dt-mic-level">
     <meter min={0} max={100} value={level} aria-label="麦克风实时音量"/>
     {quiet?<span role="status">未检测到声音，请检查麦克风</span>:<span>输入电平 {level}%</span>}
    </div>}
    {resume&&<div className="cap-split cap-resume">
     <span>{review.done?'已保存 '+review.done+' 项':review.kind==='audio'?'听写待核对':'保留在本窗口'}</span>
     {canReturn&&<button type="button" onClick={()=>setReturning(review)}>返回原稿</button>}
     <button type="button" disabled={!!review.saving} onClick={()=>setOpened(true)}>继续核对 {review.rows.length} 项</button>
    </div>}
    {direct&&!direct.busy&&<div className="dt-error cap-warning">
     <div role="alert"><strong>保存结果待核对</strong><span>{display(direct.input.space)} · {direct.input.body.data.due_date}</span></div>
     <p>{direct.input.body.title}</p>
     <div>先查看原处。重试沿用原编号。{direct.stamp!==slot.get().stamp?'当前输入会保留。':''}</div>
     <div>{!same&&<button type="button" disabled={blocked} onClick={()=>void addDirect(direct.input)}>按原内容重试</button>}
      <button type="button" disabled={blocked} onClick={()=>setDiscard('ticket')}>我已核对</button></div>
    </div>}
   </form>
   {notice&&<div role="status" className="dt-capture-notice">{notice}</div>}
   {error&&!opened&&<div className="dt-error cap-warning" role="alert">{error}</div>}
    {prompt?.kind==='text'&&<props.Preview date={prompt.date} paused={props.busy} text={prompt.text} scope={scope?display(scope):'全部已授权空间'}
     close={()=>setPrompt(undefined)} confirm={visible=>void send(prompt,visible)}/>}
    {prompt?.kind==='audio'&&<CaptureConfirm paused={props.busy} title="发送这段录音？" submit="发送并转写"
     close={()=>setPrompt(undefined)} confirm={()=>void send(prompt)} secondary="丢弃录音">
     <p className="cap-duration">录音 {Math.ceil(prompt.take.seconds)} 秒 · 原稿保留</p>
     <ListenBack clip={prompt.take.audio}/>
     <p>将通过 BASE-01 交给 OpenAI 或 Gemini 转写原始录音并分拣。原始录音无法预先隐去称呼和号码，请先试听。</p>
     <p>范围 · {scope?display(scope):'全部已授权空间'}。核对结果后再保存。</p>
    </CaptureConfirm>}
   {discard&&<CaptureConfirm title={discard==='ticket'?'结束这笔核对？':'清空速记？'} close={()=>setDiscard(undefined)} submit={discard==='ticket'?'结束核对':'清空'}
     confirm={()=>{if(discard==='ticket')slot.reconcile();else slot.edit('',target);setDiscard(undefined);setError('');setNotice('');}}>
    {discard==='ticket'?'将清除本笔重试编号和对应原稿，新的输入会保留。已提交的请求不会撤销。':'清空后无法恢复，不影响已保存的事项。'}
   </CaptureConfirm>}
   {returning&&canReturn&&review===returning&&<CaptureConfirm title="放弃这次整理？" submit="放弃整理"
      close={()=>setReturning(undefined)} confirm={()=>{
       if(current()&&slot.get().review===returning)abandon();
       setReturning(undefined);
      }}>
     {review.kind==='audio'?'识别文字和修改会清除，录音前的文字保留。':'清除整理结果和修改，保留输入框中的原文。'}
   </CaptureConfirm>}
   {review&&opened&&<CaptureReview review={review} date={date} scope={scope} spaces={spaces} slot={slot}
    working={working==='save'||!!review.saving} disabled={props.busy} error={error} close={dismiss} discard={abandon} confirm={()=>checkCalendar()}
    dayCheck={dayCheck&&dayCheck.version===review&&dayCheck.day===date&&
     <CaptureConfirm key={dayCheck.day} title="日期已变化" secondary="返回核对" submit="沿用日期并保存"
      paused={blocked||!!review.saving} close={()=>setDayCheck(undefined)} confirm={()=>checkCalendar(dayCheck)}>
      按 {review.calendarDay} 整理，今天已是 {dayCheck.day}。将按列表中的日期保存，已过期的事项不会顺延。
     </CaptureConfirm>}/>}
 </>;
}
