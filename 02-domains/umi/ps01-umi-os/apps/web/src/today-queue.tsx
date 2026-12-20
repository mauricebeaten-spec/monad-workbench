import {useEffect,useRef,useState} from 'react';
import type {ActionPage,ActionRecord} from '../../../packages/contracts/p02';
import {ApiError,Icon,Modal,rawApi} from './shared';
import {todaySchedule} from './task-workflows';
import {accessDenied,applySchedule} from './task-defer';
import {ScheduleProblem} from './task-schedule';
import {mergeQueue,queueLimit,QueueChanged,unscheduled,type QueuePage} from './today-queue-data';
import {useTaskBatch,PlanDate,SpaceName,BatchProgress,type PlanContext} from './today-batch';

type Lookup={term:string;prior:QueuePage|null};
export function UnscheduledPicker(props:PlanContext&{available:boolean}){
 const {today,timezone,scope,spaces,owner}=props;
 const [page,setPage]=useState<QueuePage|null>(null);
 const [chosen,setChosen]=useState(new Map<string,ActionRecord>());
 const [find,setFind]=useState(''),[review,setReview]=useState(false);
 const [loading,setLoading]=useState(true);
 const [retry,setRetry]=useState<Lookup|null>(null),[error,setError]=useState('');
 const entry=useRef<HTMLInputElement>(null),list=useRef<HTMLUListElement>(null);
 const visit=useRef(0),reading=useRef(false),composing=useRef(false);
 const batch=useTaskBatch(props,()=>{visit.current++;setError('');});
 const hidden=chosen.size-(page?.items.filter(t=>chosen.has(t.id)).length??0);
 const rows=review?[...chosen.values()]:page?.items??[];
 const blocked=batch.busy||loading||!props.available;
 const pending=find.trim()!==(page?.term??'');
 async function read({term,prior}:Lookup){
  if(reading.current||batch.busy||!props.sameActor())return;
  const n=++visit.current,current=()=>n===visit.current&&props.sameActor();
  const q=new URLSearchParams({kind:'TASK',task_bucket:'unscheduled',sort:'created',limit:String(queueLimit)});
  if(scope)q.set('space',scope);
  if(term)q.set('q',term);
  if(prior?.next)q.set('cursor',prior.next);
  reading.current=true;setLoading(true);setError('');setRetry(null);
  try{
   const result=await rawApi<ActionPage>('/api/v1/actions?'+q,'GET',undefined,undefined,
     {'X-MWB-Expected-Actor':owner},undefined,12000,props.denied);
   if(!current())return;
   const next=mergeQueue(result,term,prior,props,chosen);
   setPage(next);setReview(false);
   requestAnimationFrame(()=>{
    if(!current()||!list.current)return;
    if(!prior){list.current.scrollTop=0;return;}
    const first=list.current.children[prior.items.length] as HTMLElement|undefined;
    first?.focus({preventScroll:true});
    first?.scrollIntoView({block:'nearest'});
   });
  }catch(e){
   if(!current())return;
   if(accessDenied(e)){props.denied();return;}
   if(e instanceof QueueChanged||e instanceof ApiError&&e.status>=400&&e.status<500&&e.status!==408&&e.status!==429){
    setPage(null);setChosen(new Map());setReview(false);
    setError('待安排清单有变化，请重新读取后再选。');
    setRetry({term,prior:null});
   }else{
    setError(prior?'暂时读不到下一页，已保留勾选。':'暂时读不到清单，请检查连接。');
    setRetry({term,prior});
   }
  }finally{if(current()){reading.current=false;setLoading(false);}}
 }
 useEffect(()=>{
  void read({term:'',prior:null});
  return ()=>{visit.current++;reading.current=false;};
 },[]);
 function toggle(task:ActionRecord,checked:boolean){
  if(blocked||reading.current||!unscheduled(task,props,true))return;
  const next=new Map(chosen);
  if(checked)next.set(task.id,task);else next.delete(task.id);
  setChosen(next);if(!next.size)setReview(false);
 }
 function submit(picked:ActionRecord[]){
  if(blocked||reading.current||pending||!page||!picked.length)return;
  void batch.run(picked,today,(row,step)=>{
   if(!unscheduled(row,props,true))throw new ScheduleProblem('原任务已变化，请重新读取。');
   return applySchedule(row,{kind:'TASK',title:row.title,content:row.content,visibility:row.visibility,
     base_version:row.row_version,data:todaySchedule(today,timezone)},crypto.randomUUID(),step);
  });
 }
 const view=(value:boolean)=>{
  setReview(value);
  if(list.current)list.current.scrollTop=0;
  if(value)requestAnimationFrame(()=>list.current?.querySelector<HTMLElement>('li')?.focus({preventScroll:true}));
 };
 return <Modal title="从待安排挑选" close={batch.close} className="dt-plan">
  <div className="dt-picker">
   <PlanDate date={today} timezone={timezone} verb="排入今日"/>
   <form role="search" aria-label="搜索待安排" className="dt-pick-find" onSubmit={e=>{
    e.preventDefault();if(composing.current||loading||batch.busy)return;
    const term=find.trim();setFind(term);void read({term,prior:null});
   }}>
    <label><Icon name="search" size={17}/>
     <input ref={entry} data-autofocus="" aria-label="搜索待安排任务" value={find} maxLength={100}
      autoComplete="off" placeholder="标题、正文或预期结果" readOnly={batch.busy||loading||review}
      onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
      onKeyDown={e=>{if(e.key==='Enter'&&(e.nativeEvent.isComposing||e.keyCode===229))e.preventDefault();}}
      onChange={e=>{setFind(e.target.value);setRetry(null);setError('');}}/>
    </label>
    {(!!find||!!page?.term)&&<button type="button" aria-label="清除搜索" disabled={batch.busy||loading||review} onClick={()=>{
     setFind('');entry.current?.focus();if(page?.term||!page)void read({term:'',prior:null});
    }}><Icon name="close" size={16}/></button>}
    <button type="submit" disabled={batch.busy||loading||review}>搜索</button>
   </form>
   <div className="dt-pick-summary">
    <span role="status">{loading?'正在读取…':pending?'按回车搜索':review?'核对已选项':page?
      (page.term?'匹配 ':'最新在前 · ')+page.items.length+' / '+page.total:'待重新读取'}</span>
    {chosen.size>0&&<button type="button" className="dt-pick-selected" aria-pressed={review}
     disabled={batch.busy||loading||pending} onClick={()=>view(!review)}>{review?'返回清单':'已选 '+chosen.size+(hidden?' · 含其他结果 '+hidden:'')}</button>}
   </div>
   {error&&<div role="alert" className="dt-pick-error">{error}
    {retry&&<button type="button" disabled={loading||batch.busy} onClick={()=>void read(retry)}>重新读取</button>}
   </div>}
   <ul ref={list} className="dt-pick-list" aria-label={review?'已选任务':'待安排任务'} aria-busy={loading}>
    {rows.map(row=>{
     const own=row.created_by===owner,selected=chosen.has(row.id);
     return <li tabIndex={-1} key={row.id} data-pick-task={row.id}>
      <label><input type="checkbox" checked={selected} disabled={!own||blocked||pending}
       onChange={e=>toggle(row,e.target.checked)}/>
       <span><strong>{row.title}</strong>
        <small><SpaceName space={spaces.find(s=>s.id===row.workspace_id)}/>
         {row.data.estimated_minutes?<span>约 {row.data.estimated_minutes} 分钟</span>:null}
         {row.data.is_commitment&&<span>承诺</span>}</small>
       </span>
      </label>
      {!own?<small>他人负责</small>:!review&&(!chosen.size||selected&&chosen.size===1)&&
        <button type="button" className="dt-pick-one" disabled={blocked||pending} onClick={()=>submit([row])}>排入今日</button>}
     </li>;
    })}
    {!review&&page?.next&&!retry&&<li className="dt-pick-more">
      <button type="button" disabled={blocked||pending} onClick={()=>void read({term:page.term,prior:page})}>
       {loading?'正在读取…':'继续读取 '+Math.min(queueLimit,page.total-rows.length)+' 项'}
      </button>
    </li>}
    {page&&!rows.length&&!loading&&<li className="dt-pick-empty">{page.term?'没有匹配的待办。':'当前范围没有待安排任务。'}</li>}
   </ul>
   <footer className={review&&!batch.busy?'dt-confirm-picked':''}>{batch.busy?<BatchProgress batch={batch}/>:<>
    {review?null:chosen.size>0?<button type="button" disabled={loading} onClick={()=>{setChosen(new Map());view(false);}}>清空选择</button>:
     <button type="button" onClick={batch.close}>取消</button>}
    {!review&&hidden?
      <button type="button" key="review" className="dt-primary" disabled={blocked||pending} onClick={()=>view(true)}>核对已选 {chosen.size} 项</button>:
      <button type="button" key="commit" className="dt-primary" disabled={blocked||pending||!chosen.size||!page}
       onKeyDown={e=>{if(e.repeat&&(e.key==='Enter'||e.key===' '))e.preventDefault();}}
       onClick={()=>submit([...chosen.values()])}>
       {chosen.size?'排入今日 · '+chosen.size+' 项':'将所选排入今日'}
      </button>}
   </>}</footer>
  </div>
 </Modal>;
}
