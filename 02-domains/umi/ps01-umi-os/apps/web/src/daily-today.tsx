import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {DateTime} from 'luxon';
import type {DailyTodayDay,DailyTodayOverview,DailyTodayProject,DailyTodayTask} from '../../../packages/contracts/task-waiting';
import type {ActionRecord} from '../../../packages/contracts/p02';
import {isPinnedNote,noteTitle} from '../../../packages/contracts/task-state';
import {ApiError,boardSpaceName,spaceTone,Icon,message,rawApi,type Space,type User} from './shared';
import {TaskBadge,TaskTools,ProjectTaskFields,ProjectTaskCount,needsCompletionFeedback} from './task-workflows';
import {CapturePreview} from './on-demand';
import {CaptureReview,UnscheduledPicker,OverduePicker} from './desk-views';
import type {PlanContext,OverdueSelection} from './today-batch';
import {TodayTriage,localTaskDue,uniqueTaskInstant} from './today-triage';
import {deferChoices,deferTask,scheduleMessage,accessDenied} from './task-defer';
import {UnconfirmedSchedule} from './task-schedule';
import {TodayRows,section} from './today-rows';
import {TodayTaskList,TodayPrivateCapture} from './umi';
import {matchAction,matchHandoff,type BoardHandoff,type CaptureWindow} from './capture-session';
import {capturePost} from './capture-submit';
import {OtherDay,CheckBoard,type HandoffDraft,type PreviewDraft} from './today-edits';
import type {LifecycleNote} from './note-list';
import './daily-today.css';

interface Props {
 captureBook:CaptureWindow;rejectCaptures:()=>void;
 verify:(force:boolean)=>Promise<boolean>|null;
 user:User; spaces:Space[]; scope:string; space:string; revision:number; noteRevision:number; greeting:string;
 openNote:(note:LifecycleNote)=>void; newNote:()=>void; allNotes:()=>void;
 openProject:(id:string)=>void; openTask:(id:string,finishSeries?:boolean)=>void; openWeeklyReview:()=>void; allProjects:()=>void; sameActor:()=>boolean;
 saved:(space?:string)=>void; reportError:(error:string)=>void;
}
type Pending={task:DailyTodayTask;timer:ReturnType<typeof setTimeout>;sending:boolean;key:string};
const accountDay=(zone:string)=>DateTime.now().setZone(zone).toISODate()??'';

function Percent({value}:{value:number}) {
 const [shown,setShown]=useState(value);
 const last=useRef(value);
 useEffect(()=>{
   const from=last.current;
   if(from===value||matchMedia('(prefers-reduced-motion: reduce)').matches){last.current=value;setShown(value);return;}
   const start=performance.now();let frame=0;
   const tick=(now:number)=>{const fraction=Math.min(1,(now-start)/280);
     last.current=Math.round(from+(value-from)*fraction);setShown(last.current);
     if(fraction<1)frame=requestAnimationFrame(tick);
   };
   frame=requestAnimationFrame(tick);return()=>cancelAnimationFrame(frame);
 },[value]);
 return <strong className="dt-percent" aria-label={value+'%'}>{shown}<small>%</small></strong>;
}
const dayText=(day:DailyTodayDay)=>day.label+' · 按期 '+day.scheduled_on_time+'，阶段完成 '+day.stage_completed+'，延误 '+day.delayed;
function Metrics({data}:{data:DailyTodayOverview}) {
 const [index,setIndex]=useState<number|null>(null);
 const m=data.metrics,max=Math.max(1,...m.days.map(d=>d.scheduled_on_time+d.stage_completed+d.delayed));
 return <>
   <section className="dt-glass dt-stat dt-week" aria-label="近 7 日完成率与延误率">
     <h2>近 7 日完成率 <span>/ 延误率</span></h2>
     <div className="dt-stat-content"><div><Percent value={m.on_time_rate}/><p className="dt-rate-delay">延误 {m.delay_rate}%</p></div>
       <div className="dt-chart" onMouseLeave={()=>setIndex(null)}>{m.days.map((d,i)=><button type="button" key={d.date}
         aria-label={d.date+' '+dayText(d)} onFocus={()=>setIndex(i)} onBlur={()=>setIndex(null)} onMouseEnter={()=>setIndex(i)} onClick={()=>setIndex(i)}>
         <span className="dt-bar">{(['delayed','stage_completed','scheduled_on_time'] as const).map(k=><i key={k} className={'dt-seg '+k} style={{height:(d[k]/max*100)+'%'}}/>)}</span>
         <small>{d.label.slice(-1)}</small></button>)}</div></div>
     <div className="dt-chart-caption" aria-live="polite">{index===null?<><i/>按期 <i/>阶段完成 <i/>延误</>:dayText(m.days[index])}</div>
   </section>
   <section className="dt-glass dt-stat dt-advance" aria-label="项目推进率"><h2>项目推进率</h2>
     <Percent value={data.project_advancement_rate}/><div className="dt-project-ratio">正常 {data.active_projects.length} <span>·</span> 停滞 {data.stagnant_projects.length}</div>
     <div className="dt-slots" aria-hidden="true">{data.project_slots.map((s,i)=><i key={i} className={s}/>)}</div></section>
 </>;
}
function noteExcerpt(note:LifecycleNote){
 const lines=note.content.trim().split(/\r\n?|\n/);
 if(lines[0].trim()===noteTitle(note.title).trim())lines.shift();
 return lines.join(' ').replace(/\s+/gu,' ').trim();
}

function SpacePill({space}:{space?:Space}){
 return <span className={'dt-space-pill '+spaceTone(space)}>{boardSpaceName(space)}</span>;
}

function DailyCapture({props,date,working,ready,beforeWrite,onNotice,reject}:{
 props:Props;date:string;working:string;ready:boolean;beforeWrite:()=>void;onNotice:(text:string)=>void;reject:()=>void;
}){
 const {user,scope,space}=props;
 return <TodayTriage Preview={CapturePreview} ReviewEditor={CaptureReview} user={user} spaces={props.spaces} scope={scope} space={space} date={date}
    slot={props.captureBook.at('today',scope)} busy={!ready||!!working} sameActor={props.sameActor}
    beforeWrite={beforeWrite} reject={reject} directDone={(target,_,active,savedDay)=>{
      if(active)onNotice('已加入 '+(date===savedDay?savedDay.slice(5).replace('-','/'):savedDay)+' · '+boardSpaceName(props.spaces.find(s=>s.id===target)));
      props.saved(active?target:undefined);
    }} completed={async()=>{props.saved();}}/>;
}

export function DailyTodayBoard(props:Props){
 const [blocked,setBlocked]=useState(false),[checking,setChecking]=useState(false);
 if(!blocked)return <TodaySession {...props} reject={()=>setBlocked(true)}/>;
 return <section className="daily-board" aria-label="今日看板">
    <h1>今日</h1>
    <div role="alert" className="dt-error">未能核实访问权限，已停止本页待提交操作。
      <button type="button" disabled={checking} onClick={()=>{
        setChecking(true);
        void props.verify(true)?.then(ok=>{if(ok)setBlocked(false);}).finally(()=>setChecking(false));
      }}>{checking?'核验中…':'重新核验'}</button>
    </div>
 </section>;
}

function ime(e:React.KeyboardEvent){
 if(e.key==='Enter'&&(e.nativeEvent.isComposing||e.keyCode===229))e.preventDefault();
}
// A write can outlive its original scope. Target the single active board
// for its grant, never a newer account or grant.
const visibleBoards=new WeakMap<CaptureWindow,()=>void>();

function TodaySession(input:Props&{reject:()=>void}){
 const access=useRef(true);
 const props={...input,sameActor:()=>access.current&&input.captureBook.active()&&input.sameActor()};
 const {user,scope,space,revision,noteRevision}=props;
 const [greeting,setGreeting]=useState(props.greeting),[glance,setGlance]=useState(false);
 const alertArea=useRef<HTMLElement>(null),notesArea=useRef<HTMLElement>(null),projectArea=useRef<HTMLElement>(null);
 const jump=(area:HTMLElement|null)=>{
   area?.focus({preventScroll:true});
   area?.scrollIntoView({block:'nearest'});
 };
 const noteDates=useMemo(()=>({
   day:new Intl.DateTimeFormat('en-CA',{timeZone:user.timezone,year:'numeric',month:'2-digit',day:'2-digit'}),
   time:new Intl.DateTimeFormat('en-GB',{timeZone:user.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}),
   shortDate:new Intl.DateTimeFormat('en-US',{timeZone:user.timezone,month:'numeric',day:'numeric'})
 }),[user.timezone]);
 const localToday=accountDay(user.timezone);
 const [data,setData]=useState<DailyTodayOverview|null>(null),[error,setError]=useState('');
 const [notes,setNotes]=useState<LifecycleNote[]|null>(null);
 const [overviewError,setOverviewError]=useState(''),[notesError,setNotesError]=useState('');
 const [nextOpen,setNextOpen]=useState(true);
 const edits=props.captureBook.at('today',scope).board;
 const {handoffs,splits,previewDraft,previewError,working}=useSyncExternalStore(edits.listen,edits.get);
 const [original,offerOriginal]=useState<{kind:string;title:string;attempt:OtherDay}>();
 const releaseDraft=(slot:string)=>input.captureBook.boardWrites.release(scope,slot);
 const setPreviewDraft=(value:PreviewDraft|null)=>{
   if(!value)releaseDraft('upcoming');
   edits.update({previewDraft:value});
 };
 const setPreviewError=(value:string)=>edits.update({previewError:value});
 const [previewMode,setPreviewMode]=useState<'tomorrow'|'week'>('tomorrow'),[deferNotice,setDeferNotice]=useState('');
 const projection=useRef<DailyTodayOverview|null>(null);
 const [choice,setChoice]=useState<{basis:string;trigger:HTMLButtonElement;late?:OverdueSelection}|null>(null);
 const warning=useRef<HTMLDivElement>(null);
 const activeChoice=useRef(choice);activeChoice.current=choice;
 const deferring=useRef(new Set<string>());
 const confirmed=useRef(new Map<string,number>());
 const behind=(task:DailyTodayTask)=>task.row_version<(confirmed.current.get(task.id)??0);
 const [,repaint]=useState(0);
 const mounted=useRef(false),generation=useRef(0),queue=useRef(new Map<string,Pending>());
 const latest=useRef(props);latest.current=props;
 const retryKeys=useRef(new Map<string,string>());
 function keyFor(signature:string){const key=retryKeys.current.get(signature)||crypto.randomUUID();retryKeys.current.set(signature,key);return key;}
 const reading=useRef({at:0,day:'',zone:'',active:false,waiting:false});
 const [readAt,setReadAt]=useState(0),[refreshing,setRefreshing]=useState(false);
 const writable=useRef(false);
 const verification=useRef<Promise<boolean>|null>(null);
 const [verifying,setVerifying]=useState(false);
 function blockAccess(){
    // Revoke synchronously. Unmount normally flushes pending checks and may run before the next paint.
    if(!latest.current.sameActor())return;
    if(!mounted.current){
      const current=visibleBoards.get(input.captureBook);
      if(current)current();
      else {
        input.rejectCaptures();
        input.reportError('先前操作的访问权限未确认，请回到今日重新核验。');
      }
      return;
    }
    access.current=false;
    writable.current=false;
    ++generation.current;
    for(const op of queue.current.values())clearTimeout(op.timer);
    queue.current.clear();
    retryKeys.current.clear();
    input.rejectCaptures();
    input.reject();
 }
 const refresh=useCallback(async(verify=false)=>{
    const request=++generation.current, actor=latest.current.sameActor;
    const current=()=>mounted.current && request===generation.current && actor();
    const started={at:Date.now(),day:accountDay(user.timezone),zone:user.timezone,active:true,waiting:true};
    // Identity and today's records settle at different times. A project may
    // move after identity passes. Keep new submits locked through projection.
    reading.current=started;
    setVerifying(true);setRefreshing(true);
    if(verify)setNotes(old=>old?.some(n=>n.created_by!==user.id)?null:old);
    const failed=(e:unknown,notes=false)=>{
      if(!current())return;
      if(e instanceof ApiError&&(e.status===401||e.status===403)){blockAccess();return;}
      if(notes){setNotes(null);setNotesError('暂时无法核对备忘，请重试。');}
      else{
        writable.current=false;
        setOverviewError('读取今日安排失败。'+message(e));
      }
    };
    const gate=latest.current.verify(verify);
    if(gate){
      verification.current=gate;
      const passed=await gate;
      if(gate===verification.current)verification.current=null;
      if(!current())return;
      if(!passed){
        started.waiting=false;started.active=false;setVerifying(false);
        writable.current=false;
        setRefreshing(false);
        let cancelled=0;
        for(const [id,op] of queue.current){
          if(op.sending)continue;
          clearTimeout(op.timer);queue.current.delete(id);cancelled++;
        }
        setOverviewError('暂时无法核验账户和空间，请检查连接后重新读取。'+(cancelled?'已取消 '+cancelled+' 项待提交的勾选。':''));
        return;
      }
    }
    const authorized=new Set(latest.current.spaces.filter(s=>!scope||s.id===scope).map(s=>s.id));
    const allowed=(rows:readonly {workspace_id:string}[])=>rows.every(row=>authorized.has(row.workspace_id));
    const params=new URLSearchParams({sort:'updated',filter:'all',state:'active',limit:'12',...(scope?{space:scope}:{})});
    const read=<T,>(url:string)=>rawApi<T>(url,'GET',undefined,undefined,{'X-MWB-Expected-Actor':user.id},
      ()=>{if(!current())throw Error('读取已取消。');},12000,()=>{if(current())blockAccess();});
    await Promise.all([
      read<DailyTodayOverview>('/api/v1/daily-today'+(scope?'?space='+encodeURIComponent(scope):''))
        .then(overview=>{
          if(!current())return;
          if((overview.scope??'')!==scope||!allowed(overview.today_tasks)||!allowed(overview.focus_tasks??[])||
            !allowed(overview.overdue_tasks)||!allowed(overview.open_commitments)||
            !allowed(overview.active_projects)||!allowed(overview.stagnant_projects)||
            !overview.upcoming_days?.length||!overview.upcoming_days.every(day=>allowed(day.items)))throw new ApiError(403,{});
          if(confirmed.current.size){
            const listed=new Map([...overview.today_tasks,...(overview.focus_tasks??[]),...overview.overdue_tasks].map(t=>[t.id,t.row_version]));
            for(const [id,version] of confirmed.current)if((listed.get(id)??version)>=version)confirmed.current.delete(id);
          }
          const matches=overview.timezone===user.timezone&&overview.date===accountDay(user.timezone);
          writable.current=matches;
          projection.current=overview;setData(overview);setReadAt(Date.now());
          setOverviewError(matches?'':'安排日期与账户时区不一致，请核对本机时间后重试。');
        }).catch(e=>failed(e)).finally(()=>{
          if(current()){started.waiting=false;setVerifying(false);}
        }),
      read<{items:LifecycleNote[];next_cursor:string|null}>('/api/v1/notes?'+params)
        .then(page=>{
          if(!current())return;
          if(!allowed(page.items))throw new ApiError(403,{});
          setNotes(page.items);setNotesError('');
        })
        .catch(e=>failed(e,true))
    ]);
    started.active=false;
    if(mounted.current&&reading.current===started)setRefreshing(false);
 },[scope,user.timezone]);
 function changed(){if(mounted.current)repaint(n=>n+1);}
 const commit=useRef<(p:Pending)=>void>(()=>{});
 commit.current=async p=>{
    if(p.sending||queue.current.get(p.task.id)!==p)return;
    clearTimeout(p.timer);p.sending=true;changed();
    const t=p.task, key='done:'+t.id+':'+t.row_version;
    const body={base_version:t.row_version,state:'DONE'};
    try{
      if(!latest.current.sameActor())return;
      if(verification.current&&!await verification.current)throw Error('账户核验未通过。');
      const guard=()=>{
        if(verification.current||!writable.current||!latest.current.sameActor())throw Error('会话或权限待核实。');
      };
      guard();
      await rawApi('/api/v1/actions/'+t.id+'/transition','POST',body,p.key,{'X-MWB-Expected-Actor':user.id},guard,16000,blockAccess);
      retryKeys.current.delete(key);
      if(latest.current.sameActor()){
        latest.current.saved();
      }
    }catch(e){
      if(e instanceof ApiError&&(e.status===401||e.status===403)){blockAccess();return;}
      if(!latest.current.sameActor())return;
      if(mounted.current)setError('未能完成「'+t.title+'」。'+message(e));
      else latest.current.reportError('先前空间的任务完成状态未确认，请返回核对。');
    }finally{queue.current.delete(t.id);changed();}
 };
 useLayoutEffect(()=>{
    mounted.current=true;
    const book=input.captureBook;
    visibleBoards.set(book,blockAccess);
    const flush=()=>{for(const op of queue.current.values())void commit.current(op);};
    const hidden=()=>{if(document.visibilityState==='hidden')flush();};
    document.addEventListener('visibilitychange',hidden);window.addEventListener('pagehide',flush);
    return ()=>{
      mounted.current=false;generation.current++;
      if(visibleBoards.get(book)===blockAccess)visibleBoards.delete(book);
      document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',flush);
      flush();
    };
 },[]);
 useEffect(()=>{void refresh();},[refresh,revision,noteRevision]);
 // Use the account's calendar. A sleeping device can miss the midnight timer.
 useEffect(()=>{
   let timer:ReturnType<typeof setTimeout>;
   const check=(resume=false)=>{
     clearTimeout(timer);
     const now=DateTime.now().setZone(user.timezone);
     const previous=reading.current;
     const changedDay=previous.day!==now.toISODate()||previous.zone!==user.timezone;
     if(document.visibilityState==='hidden')return;
     setGreeting(now.hour<12?'早上好':now.hour<18?'下午好':'晚上好');
     if(changedDay||resume&&!verification.current)void refresh(true);
     const untilMidnight=now.plus({days:1}).startOf('day').toMillis()-now.toMillis();
     timer=setTimeout(check,Math.min(60000,Math.max(200,untilMidnight+100)));
   };
   const resume=()=>check(true);
   const restored=(event:PageTransitionEvent)=>{if(event.persisted)resume();};
   check();
   document.addEventListener('visibilitychange',resume);
   window.addEventListener('pageshow',restored);
   window.addEventListener('focus',resume);
   window.addEventListener('online',resume);
   return ()=>{
     clearTimeout(timer);
     document.removeEventListener('visibilitychange',resume);
     window.removeEventListener('pageshow',restored);
     window.removeEventListener('focus',resume);
     window.removeEventListener('online',resume);
   };
 },[refresh,user.timezone]);
 const ready=!verifying&&!!data&&data.date===localToday&&data.timezone===user.timezone&&!overviewError;
 useEffect(()=>{
    if(!ready)return;
    const previous=document.title, title='今日 · Monad workbench';
    document.title=title;
    return ()=>{if(document.title===title)document.title=previous;};
 },[ready]);
 function beforeWrite(){
    if(!mounted.current||!latest.current.sameActor())throw Error('会话或页面已切换。');
    const zone=latest.current.user.timezone;
    if(verification.current||reading.current.waiting)throw Error('正在核对账户和今日安排，请稍后重试。');
    if(!writable.current||!data||data.timezone!==zone||data.date!==accountDay(zone)){
      if(!reading.current.active||reading.current.day!==accountDay(zone))void refresh(true);
      throw Error('今日安排已变化，请核对日期后重试。');
    }
 }
 useEffect(()=>{if(!deferNotice)return;const timer=setTimeout(()=>setDeferNotice(''),4500);return()=>clearTimeout(timer);},[deferNotice]);
 function mark(task:DailyTodayTask){
    if(behind(task)||queue.current.has(task.id)||deferring.current.has(task.id)||task.created_by!==user.id)return;
    try{beforeWrite();}catch(e){setError(message(e));return;}
    if(needsCompletionFeedback(task)){props.openTask(task.id);return;}
    setError('');
    const op:Pending={task,sending:false,key:keyFor('done:'+task.id+':'+task.row_version),timer:setTimeout(()=>void commit.current(op),2500)};
    queue.current.set(task.id,op);changed();
 }
 function undo(op:Pending){if(op.sending)return;clearTimeout(op.timer);queue.current.delete(op.task.id);changed();}
 type NewTask={kind:'TASK';title:string;content:'';visibility:'OWNER_ONLY';
   data:ReturnType<typeof localTaskDue>&{state:'READY';project_id?:string}};
 async function save(path:string,body:NewTask|BoardHandoff,
    kind:string,after:()=>void,savedSpace:string,project?:DailyTodayProject,previous?:OtherDay){
    const actor=latest.current.sameActor;
    const valid=()=>actor()&&mounted.current;
    if(edits.get().working||!valid())return;
    const guard=()=>{
      if(!valid())throw Error('会话或页面已切换。');
      beforeWrite();
      if(project){
        const current=projection.current;
        const row=current?.active_projects.find(r=>r.id===project.id)??current?.stagnant_projects.find(r=>r.id===project.id);
        if(!row||row.workspace_id!==savedSpace||row.row_version!==project.row_version||row.created_by!==user.id)
          throw Error('VERSION_CONFLICT');
      }
    };
    const writes=input.captureBook.boardWrites;
    edits.update({working:kind});setError('');
    try{
      guard();
      // Identify an intentional edit independently of the implicit clock. An
      // overnight retry cannot silently submit the same title for another day.
      const task='kind' in body?body:null;
      const intent=task?{...task,data:{...task.data,due_timezone:undefined,...(project?{due_date:undefined}:{})}}:body;
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([user.id,path,intent])));
      if(!valid())return;
      const signature=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
      const day=task?.data.due_date||task?.data.due_local?.slice(0,10)||'';
      await writes.run(signature,scope,day,task?.data.due_timezone||'',async key=>{
        const record=await capturePost<ActionRecord>(path,body,key,user.id,guard,{'X-MWB-Expected-Actor':user.id});
        if('kind' in body)matchAction(record,user.id,savedSpace,body);
        else matchHandoff(record,user.id,savedSpace,kind,body);
      },previous?.key,kind);
      if(actor()){
        if(mounted.current)offerOriginal(undefined);
        after();
        latest.current.saved(mounted.current&&'kind' in body?savedSpace:undefined);
      }
    }catch(e){
      if(!actor())return;
      if(e instanceof ApiError&&(e.status===401||e.status===403)){blockAccess();return;}
      if(mounted.current&&'kind' in body&&e instanceof OtherDay)offerOriginal({kind,title:body.title,attempt:e});
      const msg=e instanceof OtherDay||e instanceof CheckBoard?e.message:e instanceof Error&&e.message==='VERSION_CONFLICT'?'项目已更新，请先核对最新内容。':
        e instanceof Error&&e.message==='HANDOFF_DAY_CHANGED'?'工作日期已更改，未创建待办。请刷新后核对。':
        e instanceof ApiError&&e.status<500?'未能保存。'+message(e):
        '保存结果待核对。请先查看原处，本窗口内可用相同内容重试。';
      if(kind==='upcoming')setPreviewError(msg);
      else if(mounted.current)setError(msg);
      if(!mounted.current)latest.current.reportError('先前空间的保存结果未确认，请返回核对。');
    }
    finally{edits.update({working:''});}
 }
 async function postpone(task:DailyTodayTask,target:string,settleOverdue=false){
   const actor=latest.current.sameActor;
   if(!actor()||behind(task)||deferring.current.has(task.id)||queue.current.has(task.id))return;
   deferring.current.add(task.id);changed();setError('');setDeferNotice('');
   try{
     const saved=await deferTask(task,target,user.timezone,{actor:user.id,sameActor:actor,settleOverdue,beforeWrite,denied:blockAccess});
     if(actor()){
       if(mounted.current)setDeferNotice('「'+saved.title+'」已安排至 '+target+(saved.data.state==='WAITING'?'，仍在等待区。':''));
       latest.current.saved(mounted.current?saved.workspace_id:undefined);
     }
   }catch(e){
     if(accessDenied(e)){blockAccess();return;}
     const detail=(e instanceof UnconfirmedSchedule?'':'未能延期')+'「'+task.title+'」'+scheduleMessage(e);
     if(actor()){if(mounted.current)setError(detail);else latest.current.reportError('先前空间的延期结果未确认，请返回核对。');}
   }finally{deferring.current.delete(task.id);changed();}
 }
 const postponements=data?deferChoices(data.date):[];
 const claimTool=(id:string)=>{
   if(!mounted.current||queue.current.has(id)||deferring.current.has(id))return;
   deferring.current.add(id);changed();
   return ()=>{deferring.current.delete(id);changed();};
 };
 const taskRow=(t:DailyTodayTask,hidden=false)=>{
   const queued=queue.current.has(t.id),busy=!ready||behind(t)||queued||deferring.current.has(t.id);
   return <li hidden={hidden} key={t.id} className={'dt-task'+(queued?' completing':'')} data-task={t.id}>
    <button className="dt-check" disabled={busy||t.created_by!==user.id} aria-label={'完成 '+t.title} onClick={()=>mark(t)}>{queued?'✓':''}</button>
    <div className="dt-text"><button type="button" className="dt-task-link" onClick={()=>props.openTask(t.id)}><strong>{t.title}</strong></button><div className="dt-meta">{t.is_commitment&&<span className={t.commitment_direction==='I_PROMISED'?'dt-owed':'dt-wait'}>{t.commitment_direction==='I_PROMISED'?'我答应别人':'别人答应我'}{t.counterparty_label?' · '+t.counterparty_label:''}</span>}
    {!scope&&<SpacePill space={props.spaces.find(s=>s.id===t.workspace_id)}/>}
    {t.due_label&&t.due_label!==t.timed_hm&&<span>{t.due_label}</span>}<TaskBadge state={t.state} context={t.device_context}/></div>
      {t.created_by===user.id&&<TaskTools task={t} claim={()=>claimTool(t.id)} expectedActor={user.id} denied={blockAccess} today={data!.date} timezone={user.timezone} mode="today" disabled={busy} beforeWrite={beforeWrite} sameActor={props.sameActor} openEditor={finish=>props.openTask(t.id,finish)}
        saved={r=>{
          if(r.id===t.id&&r.workspace_id===t.workspace_id&&r.row_version>t.row_version)confirmed.current.set(t.id,r.row_version);
          props.saved(r.workspace_id);
        }} refresh={()=>void refresh()}/>}</div>
    <div className="dt-task-tail">{t.timed_hm&&<time className="dt-hour">{t.timed_hm}</time>}
      {t.created_by===user.id&&<span className="dt-task-defer" role="group" aria-label={'延期 '+t.title}>{postponements.map(option=><button type="button" key={option.date} disabled={busy} title={'延期到 '+option.date} onClick={()=>void postpone(t,option.date)}>{option.label}</button>)}</span>}
    </div></li>;
 };
 function splitForm(p:DailyTodayProject){
   const id=p.workspace_id+'/'+p.id,kind='split/'+id;
   const title=splits.get(id)??'',busy=working===kind;
   const previous=original?.kind===kind&&original.title===title.trim()?original.attempt:undefined;
   const create=()=>{
     if(!data||!ready||!title.trim()||!!working)return;
     void save('/api/v1/workspaces/'+p.workspace_id+'/actions',{kind:'TASK',title:title.trim(),content:'',visibility:'OWNER_ONLY',
       data:{state:'READY',project_id:p.id,due_kind:'DATE_ONLY',due_date:previous?.day??data.date,due_timezone:previous?.zone??user.timezone}},
       kind,()=>{releaseDraft(kind);edits.split(id);},p.workspace_id,p,previous);
   };
   return <ProjectTaskFields project={p} open={splits.has(id)} title={title} disabled={!ready||!!working}
     busy={busy} focus={false} setTitle={next=>{offerOriginal(undefined);edits.split(id,next);}} create={create}
     label={previous?'按 '+previous.day+' 重试':undefined} error={previous?.message}
     setOpen={value=>{
       offerOriginal(undefined);if(!value)releaseDraft(kind);edits.split(id,value?'':undefined);
       if(value){
         const active=document.activeElement?.closest('li');
         requestAnimationFrame(()=>{if(document.activeElement===document.body)active?.querySelector<HTMLInputElement>('.flow-split input')?.focus();});
       }
     }}/>;
 }
 function handoffForm(p:DailyTodayProject){
   const id=p.workspace_id+'/'+p.id,entry=handoffs.get(id);
   const update=(next?:HandoffDraft)=>{if(!next)releaseDraft(p.id);edits.handoff(id,next);};
   if(!entry)return <button type="button" className="dt-add-handoff" disabled={!!working}
     onClick={e=>{
       const row=e.currentTarget.closest('li');
       update({version:p.row_version,text:'',task:false});
       requestAnimationFrame(()=>{if(document.activeElement===document.body)row?.querySelector<HTMLInputElement>('.dt-inline>input')?.focus();});
     }}>+ 续接</button>;
   const changedDay=entry.task&&(entry.day!==data?.date||entry.zone!==user.timezone);
   const moved=entry.version!==p.row_version||changedDay,busy=working===p.id;
   const disabled=moved||!ready||!entry.text.trim()||!!working;
   return <form className="dt-inline" onKeyDown={ime} aria-label={'续接项目 '+p.title} onSubmit={e=>{
       e.preventDefault();if(disabled)return;
       void save('/api/v1/actions/'+p.id+'/handoffs',
        {base_version:entry.version,next_step_text:entry.text.trim(),source_refs:[],...(entry.task?{create_task:true,task_date:entry.day,task_timezone:entry.zone}:{})},
        p.id,()=>update(),p.workspace_id,p);
     }}>
     <input aria-label={'续接 '+p.title} value={entry.text} maxLength={10000} disabled={busy}
       onChange={e=>update({...entry,text:e.target.value})} placeholder="写下下一步进展"/>
     <label className="flow-handoff-check"><input type="checkbox" disabled={busy} checked={entry.task}
       onChange={e=>update({...entry,task:e.target.checked,day:data?.date,zone:user.timezone})}/>同步建为今日待办</label>
     {moved&&<div className="dt-handoff-review" role="status">{changedDay?'原计划 '+entry.day+' 同步建待办。请先核对项目，确认后将改为 '+data?.date+'。':'项目有更新，请先核对是否已续接。'}
       {p.current_next_step&&<p>当前下一步 · {p.current_next_step}</p>}
       <button type="button" onClick={()=>props.openProject(p.id)}>查看项目</button>
       <button type="button" disabled={busy||!ready} onClick={()=>update({...entry,version:p.row_version,day:data?.date,zone:user.timezone})}>已核对，继续</button>
     </div>}
     <button type="submit" disabled={disabled}>{busy?'保存中…':'保存'}</button>
     <button type="button" disabled={busy} onClick={()=>update()}>取消</button>
   </form>;
 }
 const projectRow=(p:DailyTodayProject,stale:boolean,hidden:boolean)=><li hidden={hidden} key={p.workspace_id+'/'+p.id} className="dt-project" data-project={p.id}>
   <div className="dt-project-head"><button className="dt-project-link" onClick={()=>props.openProject(p.id)}>{p.title}</button>
   <span className={stale?'dt-wait':'dt-updated'}>{stale?p.days_since_activity+' 天未续接':p.days_since_activity?p.days_since_activity+' 天前更新':'今日更新'}</span></div>
   {!scope&&<SpacePill space={props.spaces.find(s=>s.id===p.workspace_id)}/>}
   {p.summary&&<p>{p.summary}</p>}<ProjectTaskCount count={p.open_task_count??p.remaining_tasks}/>
   {p.created_by===user.id&&splitForm(p)}
   {p.created_by===user.id&&handoffForm(p)}</li>;
 const readWarning=(text:string)=>text&&<div className="dt-error" role="alert">{text}<button type="button" disabled={refreshing} onClick={()=>void refresh(true)}>{refreshing?'读取中…':'重新读取'}</button></div>;
 const notesPane=<section ref={notesArea} tabIndex={-1} className="dt-glass dt-notes" aria-label="备忘">
   <header className="dt-heading">
     <h2>备忘</h2>
     <div className="dt-heading-actions">
       <TodayPrivateCapture disabled={!data}/>
       <button type="button" onClick={props.newNote} disabled={!props.spaces.length}>+ 新建</button>
       <span aria-hidden="true">·</span>
       <button type="button" onClick={props.allNotes}>全部备忘 →</button>
     </div>
   </header>
   {readWarning(notesError)}
   <ul className="dt-scroll">{notes?.map(note=>{
     const updated=new Date(note.updated_at);
     const time=noteDates.day.format(updated)===localToday?noteDates.time.format(updated):noteDates.shortDate.format(updated);
     const excerpt=noteExcerpt(note);
     const noteSpace=props.spaces.find(s=>s.id===note.workspace_id);
     return <li key={note.id} className={'dt-note '+spaceTone(noteSpace)}>
       <div className="dt-note-head"><button title={noteTitle(note.title)} onClick={()=>props.openNote(note)}>{noteTitle(note.title)||'无标题备忘'}</button>
         <small className="dt-note-meta">{isPinnedNote(note.title)&&<span className="dt-pin">置顶</span>}{!scope&&<SpacePill space={noteSpace}/>}
           <time dateTime={note.updated_at}>{time}</time></small></div>
       {excerpt&&<p className="dt-note-excerpt">{excerpt}</p>}
     </li>;
   })}
   {notes?.length===0&&<li className="dt-empty">当前范围暂无备忘。</li>}
   {notes===null&&!notesError&&<li className="dt-empty" role="status">正在读取备忘…</li>}</ul>
 </section>;
 const planScope=(p:Props)=>JSON.stringify([p.user.id,p.user.timezone,p.scope,p.spaces.map(s=>[s.id,s.auth_epoch,s.role])]);
 const planKey=planScope(props);
 const basis=planKey+data?.date;
 const active=choice?.basis===basis?choice:null;
 useEffect(()=>{if(choice&&choice.basis!==basis)setChoice(null);},[basis,choice]);
 if(!data)return <section className="daily-board" aria-label="今日看板"><h1>今日</h1>
   {overviewError?readWarning(overviewError):<p role="status">正在读取今日安排…</p>}{notesPane}</section>;
 const alerts=data.overdue_tasks.length+data.stagnant_projects.length;
 const ownedOverdue=data.overdue_tasks.filter(t=>t.created_by===user.id);
 const bulkBusy=!ready||ownedOverdue.some(t=>behind(t)||queue.current.has(t.id)||deferring.current.has(t.id));
 function dismiss(){
  if(!active||activeChoice.current!==active)return;
  setChoice(old=>old===active?null:old);
  requestAnimationFrame(()=>{
   if(!activeChoice.current&&mounted.current&&props.sameActor()&&active.trigger.isConnected)
     active.trigger.focus({preventScroll:true});
  });
 }
 function offer(target:string,trigger:HTMLButtonElement){
  if(bulkBusy)return;
  if(ownedOverdue.length===1)void postpone(ownedOverdue[0],target,true);
  else setChoice({basis,trigger,late:{items:ownedOverdue,target}});
 }
 const plan:PlanContext={
  owner:user.id,today:data.date,timezone:user.timezone,scope,spaces:props.spaces,
  beforeWrite:()=>{
   if(activeChoice.current!==active||planScope(latest.current)!==planKey)throw Error('任务范围已变化。');
   beforeWrite();
  },
  sameActor:props.sameActor,denied:blockAccess,close:dismiss,
  completed:(count,notice,partial)=>{
   if(!props.sameActor())return;
   if(mounted.current&&activeChoice.current===active){
    dismiss();
    setError(partial?notice:'');setDeferNotice(partial?'':notice);
    if(partial)requestAnimationFrame(()=>warning.current?.focus());
   }else if(partial)latest.current.reportError('先前页面的安排已停止，请刷新核对。');
   if(count||partial)latest.current.saved();
  },
 };
 const focused=data.focus_tasks??[],otherToday=data.today_tasks.filter(task=>!focused.some(f=>f.id===task.id));
 const total=focused.length+otherToday.length;
 const timed=otherToday.filter(task=>task.timed_hm).sort((a,b)=>a.timed_hm!.localeCompare(b.timed_hm!));
 const allDay=otherToday.filter(task=>!task.timed_hm);
 const week=data.upcoming_days,firstDay=week?.[0]?.items??data.tomorrow_items;
 const tomorrow=week?.[0]?.date??postponements[0].date;
 const defaultSpace=scope?props.spaces.find(s=>s.id===scope):props.spaces.find(s=>s.id===space)??props.spaces[0];
 const closePreview=()=>{setPreviewDraft(null);setPreviewError('');};
 const draftOutside=previewDraft&&previewDraft.date!==tomorrow&&!week?.some(day=>day.date===previewDraft.date);
 const otherDate=previewDraft&&previewDraft.date!==tomorrow&&previewMode==='tomorrow';
 const shiftedDraft=previewDraft&&(draftOutside||otherDate)?<div className="dt-shifted" role="status">
   <p>{previewDraft.date}{draftOutside?' 已移出预览，草稿仍在。请选择新日期。':' 有一份未保存的草稿。'}</p>
   <strong>{previewDraft.title||'未命名待办'}</strong>
   {!draftOutside&&<button type="button" className="dt-resume-preview" disabled={!!working} onClick={()=>chooseMode('week')}>继续编辑</button>}
   <button type="button" disabled={!!working} onClick={closePreview}>放弃草稿</button>
 </div>:null;
 function openPreview(date:string){
   if(!defaultSpace||edits.get().working||previewDraft?.date===date)return;
   setPreviewError('');
   offerOriginal(undefined);setPreviewDraft(previewDraft?{...previewDraft,date}:{date,space:defaultSpace.id,title:'',time:''});
 }
 function addPreview(draft:PreviewDraft){
   const title=draft.title.trim();
   if(!data||!title||edits.get().working)return;
   if((scope&&draft.space!==scope)||!props.spaces.some(s=>s.id===draft.space)){
     setPreviewError('请选择已授权的空间。');return;
   }
   if(draft.date!==tomorrow&&!week?.some(day=>day.date===draft.date)){
     setPreviewError('预览日期已更新，请重新选择。');return;
   }
   const previous=original?.kind==='upcoming'&&original.title===title?original.attempt:undefined;
   const zone=previous?.zone||data.timezone;
   const wall={due_date:draft.date,time_hm:draft.time};
   if(draft.time){try{uniqueTaskInstant(wall,zone);}catch(e){setPreviewError(message(e));return;}}
   setPreviewError('');
   void save('/api/v1/workspaces/'+draft.space+'/actions',{kind:'TASK',title,content:'',visibility:'OWNER_ONLY',
     data:{state:'READY',...localTaskDue(wall,zone)}},'upcoming',()=>{
       closePreview();if(mounted.current)setDeferNotice('已将「'+title+'」安排至 '+draft.date);
     },draft.space,undefined,previous);
 }
 const previewForm=(date:string)=>{
   const draft=previewDraft;
   if(!draft||draft.date!==date)return null;
   const update=(next:Partial<PreviewDraft>)=>{offerOriginal(undefined);setPreviewDraft({...draft,...next});setPreviewError('');};
   return <form key={date} onKeyDown={ime} aria-label={date+' 新待办'} className="dt-preview-form" onSubmit={e=>{e.preventDefault();addPreview(draft);}}>
     <fieldset disabled={!!working}>
       <label className="dt-preview-title"><span className="dt-sr">待办标题</span>
         <input autoFocus required maxLength={240} value={draft.title} placeholder="待办标题" onChange={e=>update({title:e.target.value})}/></label>
       <label>时间（可选）<input type="time" step={60} value={draft.time} onChange={e=>update({time:e.target.value})}/></label>
       {!scope&&<label>保存空间<select value={draft.space} onChange={e=>update({space:e.target.value})}>
         {props.spaces.map(s=><option key={s.id} value={s.id}>{boardSpaceName(s)}</option>)}</select></label>}
       <footer><time dateTime={date}>{date}</time><button type="button" onClick={closePreview}>取消</button>
         <button type="submit" disabled={!ready||!draft.title.trim()}>{working==='upcoming'?'保存中…':original?.kind==='upcoming'&&original.title===draft.title.trim()?'按原时区重试':'保存'}</button></footer>
     </fieldset>
     {previewError&&<p className="dt-error" role="alert">{previewError}</p>}
   </form>;
 };
 const previewItem=(item:DailyTodayOverview['tomorrow_items'][number]&{source_kind?:string;workspace_id?:string},showSpace:boolean)=><li key={item.id+':'+item.timed_hm} data-preview-id={item.id}>
   <time>{item.time_label}</time>{item.source_kind==='TASK'?<button type="button" className="dt-task-link" onClick={()=>props.openTask(item.id)}>{item.title}</button>:<span>{item.title}</span>}
   {showSpace&&<SpacePill space={props.spaces.find(s=>s.id===item.workspace_id)}/>}
 </li>;
 const chooseMode=(mode:'tomorrow'|'week')=>{setPreviewMode(mode);setNextOpen(true);};
 const stamp=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric',weekday:'long',timeZone:'UTC'}).format(new Date(data.date+'T12:00:00Z'));
 return <section className="daily-board" aria-label="今日看板">
   <div className="dt-beam">
     <header className="dt-intro">
       <div className="dt-dayline">
         <time dateTime={data.date}>{stamp}</time>
         <button type="button" className="dt-freshness" onClick={()=>void refresh(true)} disabled={refreshing}
           aria-label="刷新今日安排和备忘" title={'刷新今日安排和备忘 · 账户时区 '+user.timezone}>
           <svg aria-hidden="true" viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
             <path d="M16.4 8a6.7 6.7 0 1 0-.6 5M16.4 3v5h-5"/>
           </svg>
           <span role="status">{refreshing?'更新中':ready?noteDates.time.format(readAt)+' 更新':'待核对'}</span>
         </button>
       </div>
       <h1>{greeting}，{user.name}</h1>
       <div className="dt-summary">
         <span className="dt-unfinished">今日未完 <b>{total}</b></span>
         <button type="button" className={'dt-attention'+(alerts?' dt-late':'')} onClick={()=>jump(alertArea.current)}>
           待处理 <b>{alerts}</b>
         </button>
         <button className="dt-small-jump" type="button" onClick={()=>jump(notesArea.current)}>备忘</button>
         <button className="dt-small-jump" type="button" onClick={()=>jump(projectArea.current)}>项目</button>
         <button className="dt-small-jump" type="button" aria-expanded={glance} onClick={()=>setGlance(!glance)}>趋势</button>
         <button type="button" className="dt-weekly-review" onClick={props.openWeeklyReview}><Icon name="calendar" size={14}/>本周复盘</button>
       </div>
     </header>
     <div className={'dt-metrics'+(glance?' is-open':'')}><Metrics data={data}/></div>
   </div>
   {readWarning(overviewError||(!ready&&!verifying?'正在核对新一天的安排，核对后即可提交。':''))}
   {error&&<div ref={warning} tabIndex={-1} role="alert" className="dt-error">{error}<button aria-label="关闭错误提示" onClick={()=>setError('')}>×</button></div>}
   <div className="dt-columns">
     <section className="dt-glass dt-tasks">
       <TodayTaskList scoped={!!scope} count={total} pick={
         <button type="button" className="dt-pick-trigger" disabled={!ready} aria-label="从待安排挑选" onClick={e=>setChoice({basis,trigger:e.currentTarget})}>＋ 从待安排挑选</button>
       }>
         {focused.length>0&&<li className="dt-focus-title">★ 今日重点 <span>{data.focus_used_ranks?.length??focused.length}/3</span></li>}
         {focused.map(t=>taskRow(t))}
         <TodayRows label="定时和全天待办" groups={[
           section('定时安排',timed,taskRow,true),section('全天待办',allDay,taskRow,timed.length>0)
         ]}/>
         {!focused.length&&!otherToday.length&&<li className="dt-empty">今天的待办已清。</li>}
       </TodayTaskList>
       <DailyCapture props={props} date={data.date} working={working} ready={ready} beforeWrite={beforeWrite} reject={blockAccess} onNotice={setDeferNotice}/>
     </section>
     <div className="dt-column dt-left">
     <section ref={alertArea} tabIndex={-1} className={'dt-glass dt-alerts '+(alerts?'has-alerts':'is-clear')} aria-label="延期与停滞">
       <header className="dt-heading"><h2>延期与停滞</h2>
         <span className={'dt-status-pill '+(alerts?'has-alerts':'is-clear')}>{alerts?alerts+' 项待处理':'0 项'}</span>
       </header>
       {ownedOverdue.length>0&&<div className="dt-overdue-actions" aria-label="批量安排逾期任务">
         <button type="button" disabled={bulkBusy} onClick={e=>offer(data.date,e.currentTarget)}>{ownedOverdue.length>1?'挑选归入今日':data.overdue_tasks.length>1?'我的任务归入今日':'全部归入今日'}</button>
         <button type="button" disabled={bulkBusy} onClick={e=>offer(postponements[0].date,e.currentTarget)}>{ownedOverdue.length>1?'挑选顺延明天':data.overdue_tasks.length>1?'我的任务顺延明天':'全部顺延明天'}</button>
       </div>}
       {alerts>0?<ul className="dt-scroll"><TodayRows label="逾期和停滞" groups={[
          section('逾期任务',data.overdue_tasks,taskRow),
          section('停滞项目',data.stagnant_projects,(p,h)=>projectRow(p,true,h))
        ]}/></ul>:
         <div className="dt-clear-radar">
           <span className="dt-clear-check" aria-hidden="true">✓</span>
           <strong>当前没有延期事项或停滞项目</strong>
           <p>本次读取未发现需要补排的事项。</p>
         </div>}
     </section>
     {notesPane}</div>
     <div className={'dt-column dt-right'+(previewMode==='week'&&nextOpen?' week-mode':'')}><section ref={projectArea} tabIndex={-1} className="dt-glass dt-projects"><header className="dt-heading"><h2>项目</h2><button onClick={props.allProjects}>全部项目 →</button></header>
       <ul className="dt-scroll"><TodayRows label="活跃项目" groups={[
         section('活跃项目',data.active_projects,(p,h)=>projectRow(p,false,h))
        ]}/>{!data.active_projects.length&&<li className="dt-empty">近 7 天暂无活跃项目。</li>}</ul></section>
       <section className={'dt-tomorrow'+(nextOpen?' expanded':'')}>
         <div className="dt-preview-head"><div className="dt-preview-modes" role="group" aria-label="预览范围">
             <button type="button" disabled={working==='upcoming'} aria-pressed={previewMode==='tomorrow'} onClick={()=>chooseMode('tomorrow')}>明日</button>
             <button type="button" disabled={!week||working==='upcoming'} aria-pressed={previewMode==='week'} onClick={()=>chooseMode('week')}>未来 7 日</button>
           </div><button type="button" disabled={working==='upcoming'} className="dt-heading dt-disclosure" aria-expanded={nextOpen} onClick={()=>setNextOpen(v=>!v)}>
           <h2 className="dt-sr">{previewMode==='tomorrow'?'明日预览':'未来 7 日预览'}</h2><span>{!nextOpen&&previewDraft?'草稿 · ':''}{previewMode==='tomorrow'?firstDay.length:week?.reduce((total,day)=>total+day.count,0)} 项 <i aria-hidden="true">{nextOpen?'−':'＋'}</i></span></button></div>
         {nextOpen&&(previewMode==='tomorrow'?<div className="dt-scroll dt-next-day">{shiftedDraft}
           {previewDraft?.date!==tomorrow&&<button type="button" className="dt-preview-add" disabled={!defaultSpace||!!working}
              onClick={()=>openPreview(tomorrow)}>{previewDraft?'改到明日':'+ 加明日'}</button>}
           {previewForm(tomorrow)}<ul className="dt-preview-items">{firstDay.length?firstDay.map(item=>previewItem(item,false)):<li className="dt-empty">明天暂时没有安排。</li>}</ul></div>:
           <div className="dt-scroll dt-week-days">{shiftedDraft}{week?.map(day=><section key={day.date} className="dt-preview-day" data-date={day.date}>
             <header><h3>{day.label}{day.count===0&&<span className="dt-day-empty"> — 暂无安排</span>}</h3>{day.count>0&&<span>{day.count} 项</span>}
               {previewDraft?.date!==day.date&&<button type="button" className="dt-preview-add" disabled={!defaultSpace||!!working}
                 aria-label={previewDraft?'将草稿改到 '+day.date:'在 '+day.date+' 添加待办'} onClick={()=>openPreview(day.date)}>{previewDraft?'改到此日':'+ 添加'}</button>}</header>
             {previewForm(day.date)}{day.count>0&&<ul>{day.items.map(item=>previewItem(item,true))}</ul>}
           </section>)}</div>)}</section></div></div>
   {active&&(active.late?<OverduePicker {...plan} {...active.late} current={ownedOverdue} available={!bulkBusy}/>:
       <UnscheduledPicker {...plan} available={ready}/>)}
   {deferNotice&&<div className="dt-capture-notice" role="status">{deferNotice}</div>}
   {[...queue.current.values()].some(p=>!p.sending)&&<div className="dt-toasts">{[...queue.current.values()].filter(p=>!p.sending).map(p=><div className="dt-toast" key={p.task.id} role="status"><Icon name="check"/><span>已勾选「{p.task.title}」</span><button onClick={()=>undo(p)}>撤销</button></div>)}</div>}
 </section>;
}
