import {type ReactNode,useId,useLayoutEffect,useRef,useState} from 'react';
import {triageKinds,type TriageKind} from '../../../packages/contracts/task-waiting';
import {firstRepeatDate,taskRepeat} from '../../../packages/contracts/task-state';
import {RepeatSelect} from './task-repeat-fields';
import {boardSpaceName,type Space} from './shared';
import type {CapturePage,CaptureRow as Draft,Review} from './capture-session';
import {dateStamp} from './capture-dates';
import {CaptureConfirm} from './capture-confirm';

const kindNames:Record<TriageKind,string>={
 TASK:'任务',WAIT_ME:'等待·我答应别人',WAIT_THEM:'等待·别人答应我',PROJECT:'项目',NOTE:'备忘',REMINDER:'提醒',LEARNING:'知识条目'
};
type Props={review:Review;date:string;scope:string;spaces:Space[];slot:CapturePage;working:boolean;disabled:boolean;error:string;
 close:()=>void;discard:()=>void;confirm:()=>void;dayCheck?:ReactNode};
export function CaptureReview(props:Props){
 const {review,working,slot,close:dismiss}=props;
 const {rows:drafts,original,kind,done}=review,attempted=drafts.some(d=>d.attempted);
 const [abandon,setAbandon]=useState(false);
 const calendar=kind==='calendar',shifted=calendar&&review.calendarDay!==props.date;
 const dialog=useRef<HTMLDialogElement>(null),captureId=useId();
 useLayoutEffect(()=>{
  const node=dialog.current!;
  node.showModal();
  node.querySelector<HTMLButtonElement>('header button')?.focus({preventScroll:true});
  return ()=>node.close();
 },[]);
 useLayoutEffect(()=>{
  if(working)return;
  const node=dialog.current;
  const error=node?.querySelector<HTMLElement>('[role="alert"]');
  if(error)error.scrollIntoView({block:'nearest'});
 },[working,props.error]);
 function update(key:string,patch:Partial<Draft>){
  slot.change(review,r=>({...r,rows:r.rows.map(d=>d.key===key&&!d.attempted?{...d,...patch}:d)}));
 }
 function changeRepeat(d:Draft,context:string){
   if(context.length>100){update(d.key,{error:'设备条件与周期合计最多 100 个字符。'});return;}
   const rule=taskRepeat(context),patch:Partial<Draft>={repeatContext:context,error:''};
   if(rule&&(!d.due_date||d.autoDate)){
     patch.due_date=firstRepeatDate(rule,props.date);
     patch.autoDate=true;
   }else if(!rule&&d.autoDate){patch.due_date=null;patch.autoDate=false;}
   update(d.key,patch);
 }
 const plannedKind=(d:Draft)=>d.kind==='TASK'||d.kind==='REMINDER'||d.kind.startsWith('WAIT_');
 function cardDay(d:Draft){
  if(!plannedKind(d))return <span className="cap-date-block cap-date-none">{kindNames[d.kind]}</span>;
  if(!d.due_date)return <span className="cap-date-block cap-date-none">待安排</span>;
  const [full,week]=dateStamp(d.due_date,props.date).split(' ');
  return <time className="cap-date-block" dateTime={d.due_date}>
   {full.length>5&&<span>{full.slice(0,4)} 年</span>}
   <b>{full.slice(-5)}</b>{week}
  </time>;
 }
 function meta(d:Draft){
  const planned=plannedKind(d);
  const when=calendar||!planned?'':d.due_date===props.date?'今日':d.due_date||'未定日期';
  const rule=d.kind==='TASK'?taskRepeat(d.repeatContext):null;
  const cycle=!rule?'':rule.frequency==='DAILY'?'每天':rule.frequency==='WEEKDAYS'?'工作日':
    rule.frequency==='MONTHLY'?'每月 '+rule.day+' 日':'每周'+(rule.day?'一二三四五六日'[rule.day-1]:'待核对');
  const limit=rule&&rule.until?'至 '+rule.until:'';
  return [boardSpaceName(props.spaces.find(s=>s.id===d.workspace_id)),calendar&&!planned?'':kindNames[d.kind],when,
   planned?d.time_hm:'',cycle,limit,d.kind.startsWith('WAIT_')?d.counterparty_label:''].filter(Boolean).join(' · ');
 }
 const [editing,setEditing]=useState('');
 const focusIndex=useRef<number|null>(null);
 useLayoutEffect(()=>{
  const index=focusIndex.current;
  if(index===null)return;
  focusIndex.current=null;
  const button=dialog.current?.querySelectorAll<HTMLButtonElement>('.cap-row')[index];
  button?.focus({preventScroll:true});
  button?.scrollIntoView({block:'nearest'});
 },[drafts]);
 const [removed,setRemoved]=useState<{d:Draft;i:number;done:number}>();
 function remove(d:Draft,i:number){
  if(working||d.attempted||drafts.length<2)return;
  focusIndex.current=Math.min(i,drafts.length-2);
  slot.change(review,r=>({...r,rows:r.rows.filter(x=>x.key!==d.key)}));
  setRemoved({d,i,done});setEditing('');
 }
 function restore(){
  if(!removed||working||removed.done!==done)return;
  focusIndex.current=removed.i;
  slot.change(review,r=>({...r,rows:[...r.rows.slice(0,removed.i),removed.d,...r.rows.slice(removed.i)]}));
  setRemoved(undefined);
 }
 function changeKind(d:Draft,kind:TriageKind){
   const date=d.autoDate?null:d.due_date;
   update(d.key,{kind,error:'',repeatContext:'',autoDate:false,due_date:date,...(kind==='REMINDER'?{due_date:date||props.date,time_hm:d.time_hm||'09:00'}:{})});
 }
 return <dialog ref={dialog} aria-labelledby={captureId+'-heading'} className="dt-drawer cap-review" data-calendar={calendar||undefined}
    onCancel={e=>{e.stopPropagation();e.preventDefault();if(!working)dismiss();}}>
   <header><div><h2 id={captureId+'-heading'}>{calendar?'核对日期':kind==='lines'?'逐行核对':kind==='audio'?'核对听写':'确认分拣'}</h2>
    <p role="status">{done>0?'已保存 '+done+' 项 · ':''}待核对 {drafts.length} 项{calendar?' · '+(review.zone==='Asia/Shanghai'?'北京时间':review.zone):kind==='lines'?' · 本机拆分':''}</p></div>
    <button type="button" aria-label="收起核对" disabled={working} onClick={dismiss}>×</button></header>
   <div className="dt-drawer-scroll">
    {props.error&&<p className="dt-card-error" role="alert">{props.error}</p>}
    <details className="dt-original"><summary>{kind==='audio'?'查看识别文字':'查看原文'}</summary><p>{original}</p></details>
    {kind==='lines'&&<p className="cap-hint">默认今日 · 仅自己可见 · 点开单项修改</p>}
    {calendar&&<div className="cap-calendar-hint">
     <p>以 {review.calendarDay} 为今天 · 保留原文</p>
     <p>点开可改日期和时刻。改标题不重算日期。</p>
     <p>{drafts.some(d=>plannedKind(d)&&!d.due_date)?'待安排项无日期。':''}普通任务不设提醒。</p>
     {shifted&&<p className="cap-date-stale" role="status">今天已是 {props.date}，原日期未变。</p>}
    </div>}
    {!calendar&&kind!=='lines'&&<p className="cap-hint">点开可修改空间、日期和重复周期。</p>}
       {drafts.map((d,i)=><article className={'dt-candidate'+(editing===d.key?' cap-open':'')} key={d.key} aria-label={d.title||'未命名事项'}>
         <button type="button" className="cap-row" disabled={working} aria-expanded={editing===d.key}
          onClick={()=>setEditing(editing===d.key?'':d.key)}>
           {calendar?cardDay(d):<span className="cap-num" aria-hidden="true">{String(i+1).padStart(2,'0')}</span>}
           <span className="cap-copy">
             <strong>{d.title||'填写标题'}</strong><small>{meta(d)}</small>
             {d.content&&d.content!==d.title&&<span>{d.content}</span>}
             {d.kind==='PROJECT'&&d.goal&&<span>目标 · {d.goal}</span>}
             {d.kind==='PROJECT'&&d.next_step_text&&<span>下一步 · {d.next_step_text}</span>}
           </span>
           <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d="M5 8l5 5 5-5"/></svg>
         </button>
         {editing===d.key&&<div className="cap-edit">
         <div className="dt-picks"><label><span className="dt-sr">归属空间</span><select aria-label="归属空间" value={d.workspace_id} disabled={!!working||d.attempted}
             onChange={e=>update(d.key,{workspace_id:e.target.value})}>{props.spaces.filter(s=>!props.scope||s.id===props.scope).map(s=><option value={s.id} key={s.id}>{boardSpaceName(s)}</option>)}</select></label>
           <label><span className="dt-sr">事项类型</span><select aria-label="事项类型" value={d.kind} disabled={!!working||d.attempted}
             onChange={e=>changeKind(d,e.target.value as TriageKind)}>{triageKinds.map(k=><option key={k} value={k}>{kindNames[k]}</option>)}</select></label>
           <button type="button" aria-label={'剔除 '+d.title} disabled={working||!!d.attempted||drafts.length===1}
             onClick={()=>remove(d,i)}>×</button></div>
         <fieldset disabled={!!working||d.attempted}><label>标题<input value={d.title} maxLength={240} required onChange={e=>update(d.key,{title:e.target.value})}/></label>
           {(d.kind==='TASK'||d.kind==='REMINDER'||d.kind.startsWith('WAIT_'))&&<div className="dt-date-pair">
             <label>日期<input type="date" value={d.due_date||''} required={d.kind==='REMINDER'} onChange={e=>update(d.key,{due_date:e.target.value,autoDate:false})}/></label>
             <label>时刻<input type="time" value={d.time_hm||''} required={d.kind==='REMINDER'} onChange={e=>update(d.key,{time_hm:e.target.value})}/></label></div>}
           {d.kind==='TASK'&&<RepeatSelect context={d.repeatContext} today={props.date} effectiveDay={d.due_date} defaultToFirstDate={calendar&&!d.autoDate} onChange={value=>changeRepeat(d,value)} onStartToday={()=>update(d.key,{due_date:props.date,autoDate:false})}/>}
           {d.kind.startsWith('WAIT_')&&<label>对方称呼<input maxLength={120} required={d.kind==='WAIT_THEM'} value={d.counterparty_label||''} onChange={e=>update(d.key,{counterparty_label:e.target.value})}/></label>}
           {d.kind==='PROJECT'&&<><label>项目目标<input maxLength={500} value={d.goal||''} onChange={e=>update(d.key,{goal:e.target.value})}/></label>
             <label>下一步<input maxLength={500} value={d.next_step_text||''} onChange={e=>update(d.key,{next_step_text:e.target.value})}/></label></>}
           {<label>补充正文<textarea rows={2} maxLength={2000} value={d.content||''} onChange={e=>update(d.key,{content:e.target.value})}/></label>}
         </fieldset></div>}
         {d.error&&<p className="dt-card-error" role="alert">{d.taskId?'待办已保存，提醒状态待核对。重试只核对提醒规则。':d.error}</p>}
       </article>)}
    {removed&&removed.done===done&&<button type="button" className="cap-undo" disabled={working} onClick={restore}>撤销上次剔除</button>}
    <button type="button" className="cap-abandon" disabled={working} onClick={()=>setAbandon(true)}>
     {attempted||done?'结束核对':'放弃本次整理'}
    </button>
   </div>
   <footer><button type="button" disabled={working} onClick={dismiss}>稍后继续</button>
    <button type="button" className="dt-primary" disabled={working||props.disabled} onClick={props.confirm}>
     {working?'保存中…':attempted?'重试未确认项':'确认保存 '+drafts.length+' 项'}</button></footer>
    {props.dayCheck}
   {abandon&&<CaptureConfirm title={attempted||done?'已核对原处？':'放弃本次整理？'} submit={attempted||done?'结束核对':'放弃整理'}
     close={()=>setAbandon(false)} confirm={props.discard}>
    {attempted||done?'结束后会清除本组内容和重试编号，已提交的事项不会撤销。请先核对原处。':
     kind==='audio'?'识别文字和修改将清除，录音前的文字不受影响。':'清除整理结果和修改，原文仍留在速记框。'}
   </CaptureConfirm>}
 </dialog>;
}
