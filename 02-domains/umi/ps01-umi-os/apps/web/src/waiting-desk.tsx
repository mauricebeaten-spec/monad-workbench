import {useEffect,useRef,useState,type ReactNode} from 'react';
import {DateTime} from 'luxon';
import {waitingViews,type ActionPage,type ActionRecord,type WaitingSnapshot,type WaitingView} from '../../../packages/contracts/p02';
import {stateLabels,taskRepeat,taskRepeatLabel} from '../../../packages/contracts/task-state';
import {waitingError} from './task-workflows';
import {Icon,boardSpaceName,rawApi,type Space,type User} from './shared';
import './waiting-desk.css';

export interface WaitingOverview {
 actor:string; scope:string; revision:number; filtered:boolean; snapshot:WaitingSnapshot;
}
interface Props {
 scope:string; user:User; revision:number; refresh:number; feedback:string;
 view:WaitingView; changeView:(v:WaitingView)=>void; quick?:()=>void;
 sameActor:()=>boolean; contextChanged:(value:{date:string;filter:string;waiting?:WaitingOverview})=>void;
 invalidateOpen:()=>void; row:(item:ActionRecord,snapshot:WaitingSnapshot,pending:boolean)=>ReactNode;
}
const labels:Record<WaitingView,string>={
 ALL:'全部',FOLLOW_UP:'该跟进',UNSCHEDULED:'未设跟进',THEY_PROMISED:'别人答应我',I_PROMISED:'我答应别人',SUBMITTED:'待反馈'
};
const descriptions:Record<WaitingView,string>={
 ALL:'跟进、承诺和已提交的事项',FOLLOW_UP:'等对方回复，已到跟进时间',UNSCHEDULED:'等对方回复，尚未安排跟进',
 THEY_PROMISED:'对方答应的事',I_PROMISED:'我答应的事',SUBMITTED:'已提交，等反馈'
};
const orderNames:Record<string,string>={next:'下一行动时间',due:'截止时间',updated:'最近更新',created:'创建时间',title:'标题'};
const pageSize=30;
type QueuePage=ActionPage & {waiting:WaitingSnapshot};
const stale='等待列表已变化，请重新读取。';
function validSnapshot(data:ActionPage,view:WaitingView,user:User,scope:string):data is QueuePage{
 const w=data.waiting;
 return !!w&&w.view===view&&w.timezone===user.timezone&&/^\d{4}-\d\d-\d\d$/.test(w.date)
  &&Number.isFinite(Date.parse(w.as_of))&&(w.next_change_at===null||Date.parse(w.next_change_at)>Date.parse(w.as_of))
  &&waitingViews.every(k=>Number.isSafeInteger(w.counts?.[k])&&w.counts[k]>=0&&w.counts[k]<=w.counts.ALL)
  &&w.counts.THEY_PROMISED>=w.counts.FOLLOW_UP+w.counts.UNSCHEDULED&&w.counts[view]===data.total
  &&Array.isArray(data.items)&&data.items.every(r=>r.record_kind==='TASK'&&r.data&&(!scope||r.workspace_id===scope))
  &&(data.has_more?typeof data.next_cursor==='string'&&data.next_cursor.length>0:data.next_cursor===null);
}
function listRequest(q:URLSearchParams,actor:string,guard:()=>void){
 return rawApi<ActionPage>('/api/v1/actions?'+q,'GET',undefined,undefined,{'X-Mwb-Expected-Actor':actor},guard,12000);
}
function useQueue(query:string,props:Props,debounce:boolean){
 const {view,user,scope,revision,refresh,sameActor}=props;
 const [result,show]=useState<{query:string;page?:QueuePage;error?:string;busy:boolean;stamp:string}>();
 const [retry,reload]=useState(0);
 const generation=useRef(0);
 const stamp=JSON.stringify([user.id,user.timezone,revision,refresh,retry]);
 const current=result?.query===query?result:null;
 const busy=!current||current.busy||current.stamp!==stamp;
 const page=current?.page;
 async function load(append=false,recover=false):Promise<void>{
  const id=++generation.current;
  const active=()=>generation.current===id&&sameActor();
  const guard=()=>{if(!active())throw Error('账号或筛选范围已变化。');};
  if(!active())return;
  show({query,stamp,page,busy:true});
  try{
   // A refresh preserves depth. A user asking for another page reads just that page.
   const target=append||recover?1:Math.max(1,Math.ceil((page?.items.length??0)/pageSize));
   const entries=append&&page?[...page.items]:[];
   const ids=new Set(entries.map(r=>r.id));
   let batch=append?page:undefined;
   for(let i=0;i<target;i++){
    const q=new URLSearchParams(query);
    if(batch?.next_cursor)q.set('cursor',batch.next_cursor);
    const data=await listRequest(q,user.id,guard);
    guard();
    if(!validSnapshot(data,view,user,scope))throw Error('等待数据与当前页面不一致，请刷新后重试。');
    if(batch&&(batch.total!==data.total||batch.waiting.date!==data.waiting.date||batch.next_cursor===data.next_cursor))throw Error(stale);
    for(const item of data.items){
     if(ids.has(item.id))throw Error(stale);
     ids.add(item.id);entries.push(item);
    }
    if(data.has_more?data.items.length!==pageSize||entries.length>=data.total:entries.length!==data.total)throw Error(stale);
    batch=data;
    if(!data.has_more)break;
   }
   if(batch&&active())show({query,stamp,busy:false,page:{...batch,items:entries}});
  }catch(e){
   if(!active())return;
   if(!recover&&e instanceof Error&&(e.message==='INVALID_CURSOR'||e.message===stale))return void load(false,true);
   show({query,stamp,busy:false,error:waitingError(e)});
  }
 }
 useEffect(()=>{
  const timer=setTimeout(()=>void load(),debounce?180:0);
  return ()=>{clearTimeout(timer);generation.current++;};
 },[query,user.id,user.timezone,revision,refresh,retry]);
 useEffect(()=>{
  if(!page||busy)return;
  // Reclassify at the next timed promise or local midnight. No polling in the background.
  const {as_of,timezone,date,next_change_at}=page.waiting;
  const tomorrow=DateTime.fromISO(date,{zone:timezone}).plus({days:1}).startOf('day').toMillis();
  const now=Date.parse(as_of);
  const boundary=page.items.reduce((next,r)=>{
   const at=r.data.due_at?Date.parse(r.data.due_at):NaN;
   return at>now?Math.min(next,at):next;
  },Math.min(tomorrow,next_change_at?Date.parse(next_change_at):Infinity));
  const delay=boundary-Date.parse(as_of);
  if(!Number.isFinite(delay)||delay<=0)return;
  let deferred=false;
  const resume=()=>{if(!document.hidden&&deferred){deferred=false;reload(v=>v+1);}};
  const timer=setTimeout(()=>{deferred=true;resume();},delay+80);
  document.addEventListener('visibilitychange',resume);
  return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',resume);};
 },[page,busy]);
 return {page,error:busy?undefined:current?.error,busy,retry:()=>reload(v=>v+1),more:()=>void load(true)};
}

function ProjectFilter({value,change,user,scope,revision,refresh,sameActor}:Pick<Props,'user'|'scope'|'revision'|'refresh'|'sameActor'>&{value:string;change:(id:string)=>void}){
 const [list,setList]=useState<ActionPage>(),[error,setError]=useState(''),[busy,setBusy]=useState(true);
 const generation=useRef(0);
 async function request(cursor?:string){
  const id=++generation.current,active=()=>generation.current===id&&sameActor();
  setBusy(true);setError('');
  const q=new URLSearchParams({kind:'PROJECT',limit:'50',sort:'title'});
  if(scope)q.set('space',scope);
  if(cursor)q.set('cursor',cursor);
  try{
   const data=await listRequest(q,user.id,()=>{if(!active())throw Error('范围已切换。');});
   if(active())setList({...data,items:cursor&&list?[...list.items,...data.items.filter(r=>!list.items.some(p=>p.id===r.id))]:data.items});
  }catch(e){if(active()){setError(waitingError(e));setList(undefined);}}
  finally{if(active())setBusy(false);}
 }
 useEffect(()=>{setList(undefined);void request();return ()=>{generation.current++;};},[user.id,scope,revision,refresh]);
 return <div className="wait-project">
  <label>项目<select aria-label="任务项目筛选" value={value} onChange={e=>change(e.target.value)}>
   <option value="">全部项目</option>
   {value&&!list?.items.some(r=>r.id===value)&&<option value={value}>已选项目</option>}
   {list?.items.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}
  </select></label>
  {busy?<small>读取项目中…</small>:error?<button type="button" title={error} onClick={()=>void request()}>重新读取项目</button>:
    list?.next_cursor&&<button type="button" onClick={()=>void request(list.next_cursor!)}>更多项目 · {list.items.length} / {list.total}</button>}
 </div>;
}
export function WaitingDesk(props:Props){
 const {user,view,scope,revision,quick,changeView,contextChanged}=props;
 const [search,type]=useState(''),[status,setStatus]=useState(''),[project,setProject]=useState(''),
  [due,setDue]=useState(''),[sort,setSort]=useState('next'),[expanded,expand]=useState(false);
 const q=new URLSearchParams({kind:'TASK',state:'active',task_bucket:'waiting',waiting_view:view,sort,limit:String(pageSize)});
 if(scope)q.set('space',scope);
 if(status)q.set('status',status);
 if(project)q.set('project_id',project);
 if(due)q.set('due_date',due);
 if(search.trim())q.set('q',search.trim());
 const query=q.toString();
 const {page,busy,error,more,retry}=useQueue(query,props,!!search.trim());
 useEffect(()=>()=>props.invalidateOpen(),[query]);
 const snapshot=page?.waiting;
 const filters=[status,project,due,sort==='next'?'':sort].filter(Boolean).length;
 const filtered=!!(search.trim()||status||project||due);
 function reset(){type('');setDue('');setProject('');setStatus('');setSort('next');}
 useEffect(()=>{
  contextChanged({date:'',filter:'',waiting:snapshot&&!busy?{snapshot,actor:user.id,scope,revision,filtered}:undefined});
 },[snapshot,user.id,scope,revision,filtered,contextChanged,busy]);
 return <div className="wait-desk" aria-label="等待与承诺">
  <div className="wait-bar">
   <div className="wait-search">
    <Icon name="search" size={18}/>
    <input type="search" aria-label="查找事项" maxLength={100} placeholder="找人、标题或正文" value={search} onChange={e=>type(e.target.value)}/>
   </div>
   <button type="button" className="wait-toggle" aria-label="筛选与排序" aria-expanded={expanded} aria-controls="waiting-filters" onClick={()=>expand(!expanded)}>
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M2 5h3m4 0h9M2 15h9m4 0h3"/><circle cx="7" cy="5" r="2"/><circle cx="13" cy="15" r="2"/>
    </svg><span>筛选</span>{filters>0&&<b>{filters}</b>}
   </button>
   {quick&&<button type="button" className="wait-add" onClick={quick}><Icon name="plus" size={16}/>记录承诺</button>}
  </div>
  <div id="waiting-filters" hidden={!expanded}>
   {expanded&&<div className="wait-filters">
    <label>状态<select aria-label="任务状态筛选" value={status} onChange={e=>setStatus(e.target.value)}>
     <option value="">全部未完成</option>{Object.entries(stateLabels).filter(([v])=>!['DONE','CANCELLED'].includes(v)).map(([v,l])=><option key={v} value={v}>{l}</option>)}
    </select></label>
    <ProjectFilter {...props} value={project} change={setProject}/>
    <label>截止日期<input aria-label="截止日期筛选" type="date" value={due} onChange={e=>setDue(e.target.value)}/></label>
    <label>排序<select aria-label="事项排序" value={sort} onChange={e=>setSort(e.target.value)}>
     {Object.entries(orderNames).map(([v,l])=><option key={v} value={v}>{l}</option>)}
    </select></label>
   </div>}
  </div>
  <div className="wait-views" role="group" aria-label="等待视图">
   {waitingViews.map(v=><button type="button" key={v} data-wait-view={v} aria-pressed={view===v} title={descriptions[v]} onClick={()=>changeView(v)}>
    <span>{labels[v]}</span><b>{snapshot?.counts[v]??'–'}</b>
   </button>)}
  </div>
  <div className="wait-status">
   <span role="status" data-saved={!!props.feedback&&!error}>{error?'未能读取等待事项':props.feedback?props.feedback:busy?'正在读取…':descriptions[view]+(page?.has_more?' · 已显示 '+page.items.length+' / '+page.total:'')}</span>
   {(filters>0||search)&&<button type="button" onClick={reset}>清除筛选</button>}
  </div>
  {error?<div role="alert" className="error-banner">{error} <button type="button" onClick={retry}>重试</button></div>:
    page&&snapshot&&(page.items.length?<div className="action-list" aria-busy={busy}
       onClickCapture={e=>{if((e.target as Element).closest('.flow-row-controls,.row-more'))props.invalidateOpen();}}>{page.items.map(r=>props.row(r,snapshot,busy))}</div>:
    <div className="wait-empty"><Icon name="check" size={24}/>
      <h3>{filtered?'没有匹配的事项':view==='FOLLOW_UP'?'暂时没有到点的跟进':view==='UNSCHEDULED'?'没有漏排的跟进':'这里暂时没有等待事项'}</h3>
      {filtered?<button type="button" onClick={reset}>重置筛选</button>:view!=='ALL'?<button type="button" onClick={()=>changeView('ALL')}>查看全部</button>:
       <p>记录谁答应了什么，再给自己定一个跟进日期。</p>}
    </div>)}
  {page?.next_cursor&&<button type="button" className="secondary load-more" disabled={busy} onClick={more}>加载更多事项</button>}
 </div>;
}

function scheduleLabel(date:string|null|undefined,at:string|null|undefined,w:WaitingSnapshot){
 const day=at?DateTime.fromISO(at,{zone:w.timezone}):date?DateTime.fromISO(date,{zone:w.timezone}):null;
 if(!day?.isValid)return null;
 const today=DateTime.fromISO(w.date,{zone:w.timezone});
 const delta=Math.round(day.startOf('day').diff(today,'days').days);
 const time=at?' '+day.toFormat('HH:mm'):'';
 const tag=delta===0?'今天':delta===1?'明天':delta===-1?'昨天':day.toFormat(day.year===today.year?'M 月 d 日':'yyyy-MM-dd');
 const reached=at?Date.parse(at)<=Date.parse(w.as_of):delta<=0;
 return {text:tag+time,title:day.toFormat('yyyy-MM-dd')+time+(at?' · '+w.timezone:''),delta,reached};
}
export function WaitingTitle({item,w,space}:{item:ActionRecord;w:WaitingSnapshot;space?:Space}){
 const d=item.data,they=d.commitment_direction==='THEY_PROMISED',mine=d.commitment_direction==='I_PROMISED';
 const follow=scheduleLabel(d.follow_up_date,d.follow_up_at,w),due=scheduleLabel(d.due_date,d.due_at,w);
 const repeat=taskRepeatLabel(taskRepeat(d.device_context));
 const who=d.counterparty_label?.trim();
 const state=d.state&&stateLabels[d.state];
 const caption=they?'等对方':mine?'我答应':state||'待跟进';
 const reached=they&&follow?.reached;
 return <span className="wait-copy">
  <span className="wait-item">
   <strong title={item.title}>{item.title}</strong>
   <span className="wait-author">
    {space&&<span className="workspace-tag dt-space-pill">{boardSpaceName(space)}</span>}
    <span>{caption}{who&&' · '+who}</span>
    {(they||mine)&&state&&d.state!=='WAITING'&&<span>{state}</span>}
    {repeat&&<span>↻ {repeat}</span>}
    {item.project?.status==='TRASHED'&&<span>项目在回收站</span>}
    {item.project?.status==='UNAVAILABLE'&&<span>项目不可访问</span>}
   </span>
  </span>
  <span className="wait-dates">
   {follow?<span data-due={!!reached} title={follow.title}>{reached&&follow.delta<0?'已过 '+(-follow.delta)+' 天 · ':''}{follow.text} 跟进</span>:
    they&&<span className="wait-unscheduled">未设跟进</span>}
   {due&&<span title={due.title} data-late={due.delta<0||!!d.due_at&&due.reached}>{due.text} 截止</span>}
   {d.planned_start_at&&<span>计划 {scheduleLabel(null,d.planned_start_at,w)?.text}</span>}
  </span>
 </span>;
}

export function WaitingRail({overview}:{overview?:WaitingOverview}){
 const counts=overview?.snapshot.counts;
 const unplanned=counts?.UNSCHEDULED??0,ready=counts?.FOLLOW_UP??0,total=counts?.THEY_PROMISED??0;
 const phases=[['已到跟进时间',ready],['稍后跟进',total-ready-unplanned],['未设跟进时间',unplanned]] as const;
 return <section className="rail-section wait-rail" aria-label="对方承诺的跟进安排">
  <h2>等对方回复 <strong>{counts?total:'–'}</strong></h2>
  {counts&&<>
   <div className="wait-scale" aria-hidden="true">{phases.map(([key,n])=><span key={key} style={{flexGrow:n}}/>)}</div>
   {phases.map(([name,n])=><p className="rail-count" key={name}><span>{name}</span><strong>{n}</strong></p>)}
  </>}
  <p>{overview?.filtered?'按当前筛选统计。':''}跟进只记在工作台，不会向对方发送消息。</p>
 </section>;
}
