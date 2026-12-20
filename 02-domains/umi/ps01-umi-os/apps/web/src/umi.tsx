import {umiRequest as request} from './umi-request';
import {PersonalPanel,useSections,SectionsProgress} from './on-demand';
import {useCallback,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import type {UmiCommand} from './umi-command-types';
import {Icon} from './shared';
import './umi-records.css';
import type {FleetTask as Task,TaskFeed} from './umi-fleet';
import {TaskRows} from './umi-fleet-views';
import {WatchCounts,WatchDetails,WatchLead,WatchRows} from './umi-watch';
import {ageWatches,type Watch} from './umi-watch-status';

export type Person='steward'|'red'|'negotiator'|'coach';
export type View='watch'|'brief'|'inbox'|'roles'|'settings'|'crm'|'capture'|'ledger'|'dialogue'|'mirror'|'index'|'routing'|'usage'|'vault'|'continuity';
type Brief={heading:string;lines:string[];name:string;body:string};
export type Point={date:string;due:number|null;total:number|null;percent:number|null};
type Decision={id:string;title:string;due:string;source:string};
type Preference={minutes:number;risk:string;version:number};
type Home={focus:number|null;personalToday:number|null;preferences:Preference;role:string;layers:{name:string;title:string;lines:string[]}[];
  due:Decision[];budget:{capCents:number;remainingCents:number|null;unknownCount:number}|null;trend:Point[];contacts:number;contactDue:number};
export type State={date:string;settings:{low:boolean;persona:Person;flags:Record<string,boolean>};watches:Watch[];tasks:Task[];
  personas:Record<Person,string>;briefs:Record<string,Brief>;context:{due:number|null;trouble:number|null;reviews:number|null};c03:Home};
export type Nav={navigate:(path:string)=>void};
const titles:Record<View,string>={continuity:'离线应急账本',routing:'AI 模型路由与额度流水',usage:'AI 用量监工',vault:'本机 Obsidian 笔记',watch:'静默监工 · 九项指标',brief:'早晚简报',inbox:'外部同步待办',roles:'分身的四层边界',settings:'工作台设置',crm:'私人人脉',capture:'语音与文字捕获',ledger:'创业者决策日志',dialogue:'高难对话模拟',mirror:'经济学与战略思维镜',index:'待办与复盘指数'};
const dateOf=(s:string)=>new Date(Date.parse(s)+8*3600000).toISOString().slice(0,10);
const maxWatchAge=12000;
type Sample={wall:number;monotonic:number};
function useWatchSample(input:Watch[]|undefined,sample:Sample|null){
  const [revision,tick]=useState(0);
  const elapsed=sample?Date.now()-sample.wall:Infinity;
  const age=sample&&elapsed>=0?Math.max(elapsed,performance.now()-sample.monotonic):Infinity;
  const current=age<maxWatchAge;
  const rows=current?ageWatches(input??[],age):[];
  // Re-render only at the next actual deadline. Never extend a probe by network or sleep time.
  const remaining=rows.reduce((n,w)=>w.validForMs!=null&&w.validForMs>0?Math.min(n,w.validForMs):n,maxWatchAge-age);
  useEffect(()=>{
    if(!current)return;
    const timer=setTimeout(()=>tick(n=>n+1),Math.max(1,Math.ceil(remaining)));
    return ()=>clearTimeout(timer);
  },[sample,current,remaining,revision]);
  return {rows,current,briefCurrent:current&&!rows.some(w=>w.expiredReading)};
}
function useLive<T>(path:string,enabled=true){
  const [data,setData]=useState<T>(),[error,setError]=useState('');
  const sequence=useRef(0),pending=useRef(false);
  const [settled,setSettled]=useState(false);
  const monitor=path==='watch'||path==='state';
  const [sample,record]=useState<Sample|null>(null);
  const refresh=useCallback(async(manual=true)=>{
    if(!enabled||(!manual&&pending.current))return;
    const id=++sequence.current,started={wall:Date.now(),monotonic:performance.now()};
    pending.current=true;
    try{
      const next=await request<T>(path);
      if(id===sequence.current){
        setSettled(true);setData(next);setError('');
        if(monitor){
          // The server already charged its own processing time against the individual lifetimes.
          // Never credit more than either clock measured for this specific request.
          const server=(next as {watchServerMs?:number})?.watchServerMs;
          const credit=typeof server==='number'&&Number.isSafeInteger(server)?
            Math.max(0,Math.min(server,Date.now()-started.wall,performance.now()-started.monotonic)):0;
          record(document.visibilityState==='visible'?{wall:started.wall+credit,monotonic:started.monotonic+credit}:null);
        }
      }
    }catch(e){
      if(id===sequence.current){
        setSettled(true);setData(undefined);record(null);setError(e instanceof Error&&e.message?e.message:'工作台待核');
      }
    }finally{if(id===sequence.current)pending.current=false;}
  },[path,enabled,monitor]);
  useEffect(()=>{
    if(!enabled)return;
    const poll=()=>{if(document.visibilityState==='visible')void refresh(false);};
    const suspend=()=>{
      if(!monitor)return;
      ++sequence.current;pending.current=false;record(null);
    };
    const visibility=()=>{if(document.visibilityState==='visible')poll();else suspend();};
    const restore=(event:PageTransitionEvent)=>{if(event.persisted){suspend();poll();}};
    poll();
    const timer=setInterval(poll,5000);
    document.addEventListener('visibilitychange',visibility);
    if(monitor){window.addEventListener('pagehide',suspend);window.addEventListener('pageshow',restore);}
    return ()=>{
      ++sequence.current;pending.current=false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',suspend);window.removeEventListener('pageshow',restore);
    };
  },[enabled,refresh,monitor]);
  const reload=useCallback(()=>refresh(),[refresh]);
  return {data,error,refresh:reload,sample,settled};
}
const callPrivate=(action:string,input:unknown={})=>request<any>('c03/'+action,input);
function Drawer({title,close,children}:{title:string;close:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const opener=document.activeElement as HTMLElement|null,el=ref.current;if(el&&!el.open)el.showModal();
    return()=>{el?.close();if(opener?.isConnected)opener.focus({preventScroll:true});};},[]);
  return <dialog className="mwb-drawer dt-drawer umi-drawer" ref={ref} aria-label={title} onCancel={e=>{e.preventDefault();close();}}>
    <header><h2>{title}</h2><button className="icon-button" type="button" aria-label="关闭抽屉" onClick={close}><Icon name="close" size={20}/></button></header>
    <div className="mwb-drawer-body dt-drawer-scroll">{children}</div></dialog>;
}
export function TodayPrivateCapture({disabled=false}:{disabled?:boolean}){
  const [open,setOpen]=useState(false);
  return <><button type="button" disabled={disabled} aria-label="语音与文字捕获到 Obsidian" onClick={()=>setOpen(true)}>私记归档</button>
    {open&&<Drawer title={titles.capture} close={()=>setOpen(false)}><PersonalPanel view="capture" call={callPrivate} refresh={()=>{}}/></Drawer>}</>;
}
export function UmiWatchStrip({navigate}:Nav){
  const {data,error,sample}=useLive<{enabled:boolean;watches:Watch[]}>('watch'),[open,setOpen]=useState(false);
  const {rows,current}=useWatchSample(data?.watches,sample);
  useEffect(()=>{if(data?.enabled===false)setOpen(false);},[data?.enabled]);
  if(data&&!data.enabled)return null;
  return <><button type="button" className="umi-watch-strip" onClick={()=>setOpen(true)}>
    <span><Icon name="clock" size={16}/><strong>静默监工</strong>{data&&current&&<WatchLead rows={rows}/>}</span>
    {data&&current?<WatchCounts rows={rows}/>:<span className="umi-caption">{error?'状态待核':'核对中'}</span>}<Icon name="arrow" size={15}/></button>
    {open&&<Drawer title={titles.watch} close={()=>setOpen(false)}>
      <WatchDetails current={current} rows={rows} unavailable={!!error}/>
      <button className="mwb-btn-secondary" onClick={()=>{setOpen(false);navigate('/umi');}}>打开 Umi 总控台</button>
    </Drawer>}</>;
}
export function TodayTaskList({scoped,count,pick,children}:{
  scoped:boolean;count:number;pick:ReactNode;children:ReactNode;
}){
  const {data,error}=useLive<TaskFeed>('tasks',!scoped);
  const [enterprise,showEnterprise]=useState(false);
  const available=!scoped&&data?.enabled!==false;
  const viewing=available&&enterprise;
  const rows=data?.enabled?data.tasks.filter(t=>!data.low||dateOf(t.due_at)<=data.date):[];
  const urgent=!!data&&rows.some(t=>dateOf(t.due_at)<data.date);
  return <>
    <header className="dt-heading">
      <h2 className="dt-sr">今日待办</h2>
      <div className="dt-queue-nav" role="group" aria-label="待办列表">
        <button type="button" aria-pressed={!viewing} onClick={()=>showEnterprise(false)}>今日待办 <b>{count}</b></button>
        {available&&<button type="button" aria-pressed={viewing} onClick={()=>showEnterprise(true)}
          title={urgent?'有外部待办已过期':'外部同步待办'}>外部 <b className={urgent?'dt-late':''}>{data?rows.length:error?'待核':'…'}</b>
          {urgent&&<span className="dt-sr">有逾期</span>}</button>}
      </div>
      {pick}
    </header>
    <ul className="dt-scroll" aria-label="今日待办" hidden={viewing}>{children}</ul>
    {viewing&&<ul className="dt-scroll" aria-label="外部同步待办">
      <li className="umi-today-inbox"><h3>外部同步待办 · 北京时间</h3>
        {rows.length&&data?<TaskRows tasks={rows} allTasks={data.tasks} date={data.date}/>:
          <p className="umi-note">{error||(!data?'正在读取…':data.low&&data.tasks.length?'未来到期的事项已折叠。':'暂无已签收的外部待办。')}</p>}
      </li>
    </ul>}
  </>;
}

type PanelProps=Nav&{searching:boolean;userName:string;greeting:string;command?:UmiCommand;onCommandHandled?:(command:UmiCommand)=>void};
// Reuse the controls already mounted on Today without a reverse import
// from the independently retriable sections file into the daily entry.
const controls={Drawer,TaskRows,WatchCounts,WatchLead,WatchRows,WatchDetails,titles,dateOf,callPrivate};
export type BoardProps=PanelProps&{
  permits:(command:UmiCommand)=>boolean;
  controls:typeof controls;
  live:ReturnType<typeof useLive<State>>;
  watch:ReturnType<typeof useWatchSample>;
};
export function UmiPanel(props:PanelProps){
  // Fetch the current account view in parallel with the optional board.
  // A failed import or data check must not queue a persona change for a future retry.
  const code=useSections(true);
  const live=useLive<State>('state');
  const watch=useWatchSample(live.data?.watches,live.sample);
  const {command,onCommandHandled}=props;
  const interrupted=props.searching||code==='failed'||code==='delayed'||live.settled&&!live.data?.c03;
  // Consume an interrupted intent. Only a *new* object chosen by the owner
  // can re-arm this slot. Losing the page also cancels a pending CSRF wait.
  const ticket=useRef<UmiCommand|undefined>(undefined);
  const permits=useCallback((item:UmiCommand)=>
    ticket.current===item&&document.visibilityState==='visible',[]);
  useLayoutEffect(()=>{
    const cancel=()=>{ticket.current=undefined;};
    const visibility=()=>{if(document.visibilityState!=='visible')cancel();};
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',cancel);
    return ()=>{
      cancel();
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',cancel);
    };
  },[]);
  useLayoutEffect(()=>{
    if(command)ticket.current=document.visibilityState==='visible'?command:undefined;
  },[command]);
  useLayoutEffect(()=>{
    if(interrupted)ticket.current=undefined;
    if(command&&!permits(command))onCommandHandled?.(command);
  },[interrupted,command,onCommandHandled,permits]);
  if(typeof code!=='object')return <section className="daily-board umi-board" aria-label="Umi 总控台">
    <header className="dt-intro page-heading"><h1>Umi 总控台</h1></header>
    <SectionsProgress label="总控台" phase={code}/>
  </section>;
  return <code.UmiBoard {...props} command={interrupted?undefined:command} live={live} controls={controls} watch={watch} permits={permits}/>;
}
