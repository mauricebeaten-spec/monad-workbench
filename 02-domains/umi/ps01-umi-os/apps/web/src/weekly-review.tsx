import {useEffect,useImperativeHandle,useRef,useState,type ReactNode} from 'react';
import {DateTime} from 'luxon';
import {noteTitle} from '../../../packages/contracts/task-state';
import {boardSpaceName,spaceTone,Modal,message,type Space,type User} from './shared';
import type {LifecycleNote} from './note-list';
import {lostAccess,progress,readMore,readReview,requireCurrentDay,ReviewMismatch,verifyReview,weekSummary,type List,type ReviewData,type WaitingItem} from './weekly-review-data';
import {WeekArchive,type ArchiveHandle} from './weekly-archive';
import {copyLocalText} from './workflow-clipboard';
import {TaskTools,taskRef} from './task-workflows';
import {deferChoices,deferTask,scheduleMessage} from './task-defer';
import './weekly-review.css';

export interface WeeklyReviewProps {
    user:User;
    spaces:Space[];
    scope:string;
    revision:number;
    zoneNow:()=>string;
    verify:(force:boolean)=>Promise<boolean>|null;
    leaveRef:{current:((proceed:()=>void)=>void)|null};
    sameActor:()=>boolean;
    close:()=>void;
    openTask:(id:string)=>void;
    openNote:(note:LifecycleNote)=>void;
    draftTaskFromNote:(note:{workspace_id:string;title:string;content:string})=>void;
    saved:()=>void;
}
function ReviewRow({space,title,detail,actions,open,disabled}:{space?:Space;title:string;detail?:string|null;actions?:ReactNode;open?:()=>void;disabled?:boolean}) {
    return <li className={'review-row '+spaceTone(space)}>
        {space&&<span className="dt-space-pill">{boardSpaceName(space)}</span>}
        {open?<button className="review-title" type="button" disabled={disabled} onClick={open}>{title}</button>:<strong>{title}</strong>}
        {(detail||actions)&&<div className="review-row-extra">
            {detail&&<p>{detail}</p>}{actions&&<div className="review-actions">{actions}</div>}
        </div>}
    </li>;
}

export function WeeklyReview(props:WeeklyReviewProps) {
    return <ReviewPanel key={props.user.id+'/'+props.scope} {...props}/>;
}
function ReviewPanel(props:WeeklyReviewProps) {
    const {user,scope,spaces,revision}=props;
    const current=useRef(props);current.current=props;
    const mounted=useRef(true),writing=useRef(false);
    const [data,setData]=useState<ReviewData|null>(null),[reload,setReload]=useState(0),[loading,setLoading]=useState(true);
    const [error,setError]=useState(''),[feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false);
    const request=useRef(0),archive=useRef<ArchiveHandle>(null);
    const moreInFlight=useRef(false);
    const columns=useRef<HTMLDivElement>(null);
    function jump(target:string){
        const heading=columns.current?.querySelector<HTMLElement>('[data-target="'+target+'"]');
        heading?.focus({preventScroll:true});
        heading?.scrollIntoView({block:'start'});
    }
    const [more,setMore]=useState<List|null>(null);
    function invalidate(e:unknown){
        if(!mounted.current||!current.current.sameActor())return;
        if(lostAccess(e)){
            request.current++;
            setData(null);setLoading(false);setMore(null);moreInFlight.current=false;
            setError('需要重新核对访问权限，请刷新复盘。');
            void current.current.verify(true);
        }
    }
    const describe=(e:unknown)=>e instanceof ReviewMismatch?e.message:message(e);
    useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
    useEffect(()=>{
        const visit=++request.current,valid=current.current.sameActor;
        if(!valid())return;
        moreInFlight.current=false;setMore(null);
        setLoading(true);setError('');setData(null);
        void readReview(current.current).then(next=>{if(visit===request.current&&valid())setData(next);})
            .catch(e=>{if(visit===request.current&&valid()){
                setError('无法读取本周复盘。'+describe(e));invalidate(e);
            }})
            .finally(()=>{if(visit===request.current&&valid())setLoading(false);});
        return ()=>{request.current++;};
    },[scope,user.timezone,revision,reload]);
    async function nextPage(list:List){
        if(!data||moreInFlight.current||!current.current.sameActor())return;
        const visit=request.current,valid=current.current.sameActor;
        moreInFlight.current=true;setMore(list);setError('');setFeedback('');
        try{
            const updated=await readMore(current.current,data,list);
            if(visit===request.current&&valid())setData(old=>old===data?updated:old);
        }catch(e){
            if(visit!==request.current||!valid())return;
            if(e instanceof ReviewMismatch)setData(null);
            setError('未能继续读取。'+describe(e));invalidate(e);
        }finally{
            if(visit===request.current){moreInFlight.current=false;setMore(null);}
        }
    }
    function endOfList(list:List,empty:string){
        if(!data)return null;
        const hint=progress(data,list);
        if(!hint.text)return data[list].length?null:<p>{empty}</p>;
        const name={done:'已完成任务',waiting:'等待任务',notes:'备忘'}[list];
        return <div className="review-progress">
            <p role="status">{hint.text}</p>
            {hint.more&&<button className="secondary" type="button" disabled={busy||!!more} onClick={()=>void nextPage(list)}>
                {more===list?'正在读取…':'继续读取'+name}</button>}
        </div>;
    }
    function follow(action:()=>void){
        if(writing.current||!current.current.sameActor())return;
        const valid=current.current.sameActor;
        archive.current?.leave(()=>{
            if(writing.current||!mounted.current||!valid())return;
            // openTask/openNote also go through the app's exit guard.
            props.leaveRef.current=null;
            props.close();action();
        });
    }
    useImperativeHandle(props.leaveRef,()=>follow);
    async function tomorrow(task:WaitingItem) {
        if(!data||writing.current||archive.current?.locked()||!current.current.sameActor())return;
        const valid=current.current.sameActor;
        writing.current=true;setBusy(true);setError('');setFeedback('');
        try {
            await verifyReview(current.current);
            requireCurrentDay(data,props.zoneNow());
            const date=deferChoices(data.overview.date)[0].date;
            await deferTask(task,date,user.timezone,{actor:user.id,settleOverdue:true,
                sameActor:()=>mounted.current&&valid(),beforeWrite:()=>requireCurrentDay(data,props.zoneNow()),
                denied:()=>{if(mounted.current&&valid())setData(null);}});
            if(valid()) {
                if(mounted.current){setFeedback('已顺延到明天');setReload(n=>n+1);}
                current.current.saved();
            }
        } catch(e) {
            if(mounted.current&&valid()){
                setError(e instanceof ReviewMismatch?e.message:scheduleMessage(e));invalidate(e);
            }
        }
        finally {writing.current=false;if(mounted.current)setBusy(false);}
    }
    const spaceFor=(id:string)=>spaces.find(s=>s.id===id);
    const open=(id:string)=>()=>follow(()=>props.openTask(id));
    const postpone=(task:WaitingItem)=><button type="button" disabled={busy} onClick={()=>void tomorrow(task)}>顺延明天</button>;
    const noteCount=data?.overview.review_counts.notes_last_7??0;
    const completedCount=data?.overview.review_counts.done_last_7??0;
    const day=DateTime.fromISO(data?.overview.date??'',{zone:user.timezone}).setLocale('zh-CN');
    const range=data?day.minus({days:6}).toFormat('M月d日')+' 至 '+day.toFormat('M月d日'):'';
    async function copySummary() {
        if(!data||!current.current.sameActor())return;
        const valid=current.current.sameActor,visit=request.current;
        setFeedback('');setError('');
        try{
            await verifyReview(current.current);
            if(!mounted.current||!valid()||visit!==request.current)return;
            requireCurrentDay(data,props.zoneNow());
            await copyLocalText(weekSummary(data,range));
            if(mounted.current&&valid())setFeedback('已复制复盘摘要');
        }catch(e){
            if(mounted.current&&valid())setError(e instanceof ReviewMismatch?e.message:'复制失败，请检查浏览器的剪贴板权限。');
        }
    }
    return <Modal title="本周复盘" close={()=>follow(()=>{})}>
        <div className="weekly-review" aria-busy={loading}>
            <header className="review-tools"><p>{range&&'近七日 · '}{range}{range&&' · '}{boardSpaceName(spaceFor(scope))||'全部空间'}</p>
                <div className="review-actions"><button className="secondary" type="button" disabled={loading||busy} onClick={()=>{setFeedback('');setReload(n=>n+1);}}>刷新复盘</button>
                <button aria-label="复制本周复盘摘要" className="secondary" type="button" disabled={!data||loading||busy} onClick={()=>void copySummary()}>复制摘要</button>
                <button className="primary" type="button" onClick={()=>archive.current?.focus()}>写小结</button></div></header>
            {loading&&<p role="status">正在读取本周复盘…</p>}{error&&<p role="alert" className="error">{error}</p>}
            {feedback&&<p role="status">{feedback}</p>}
            {data&&<><div className="review-metrics" role="group" aria-label="近七日概览与快速定位">
                <div className="review-stat"><span>按期率</span><strong>{data.overview.metrics.on_time_rate}%</strong></div>
                {([['完成任务',completedCount,'done'],['等待与承诺',data.waitingTotal,'waiting'],['更新备忘',noteCount,'notes']] as const)
                    .map(([name,value,target])=><button className="review-stat" type="button" key={target}
                        aria-label={'定位到'+name+'，'+value} onClick={()=>jump(target)}>
                        <span>{name}
                            <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
                                <path d="M8 2v11M3 8l5 5 5-5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5"/>
                            </svg>
                        </span>
                        <strong>{value}</strong>
                    </button>)}
            </div>
            <p className="review-basis">已完成任务和备忘按最近更新时间统计。摘要只列出已读取的明细。</p>
            <div className="review-columns" ref={columns}><section className="review-column" aria-label="逾期与等待">
                <h3>逾期任务 <small>{data.overview.overdue_tasks.length}</small></h3>{data.overview.overdue_tasks.length?<ul>{data.overview.overdue_tasks.map(t=>
                    <ReviewRow key={t.id} title={t.title} detail={t.due_label} space={spaceFor(t.workspace_id)} open={open(t.id)} disabled={busy} actions={t.created_by===user.id&&postpone(t)}/>)}</ul>:<p>暂无逾期任务。</p>}
                <h3 tabIndex={-1} data-target="waiting">等待与承诺</h3>{data.waiting.length?<ul>{data.waiting.map(t=>
                    <ReviewRow key={t.id} title={t.title} detail={t.counterparty_label} space={spaceFor(t.workspace_id)} open={open(t.id)} disabled={busy}/>)}</ul>:null}
                {endOfList('waiting','暂无未结等待或承诺。')}
            </section><section className="review-column" aria-label="完成与项目续接">
                <h3 tabIndex={-1} data-target="done">已完成任务</h3>{data.done.length?<ul>{data.done.map(t=><ReviewRow key={t.id} title={t.title} space={spaceFor(t.workspace_id)} open={open(t.id)} disabled={busy} actions={t.created_by===user.id&&<TaskTools mode="weekly" expectedActor={user.id} task={taskRef(t)} disabled={busy}
                    beforeWrite={()=>requireCurrentDay(data,props.zoneNow())} today={data.overview.date} timezone={user.timezone} sameActor={props.sameActor} saved={()=>{setFeedback('已重新打开任务');setReload(n=>n+1);props.saved();}} refresh={()=>setReload(n=>n+1)}/>}/>)}</ul>:null}
                {endOfList('done','近七日没有更新过的已完成任务。')}
                <h3>活跃项目续接 <small>{data.overview.active_projects.length}</small></h3>{data.overview.active_projects.length?<ul>{data.overview.active_projects.map(p=>
                    <ReviewRow key={p.id} title={p.title} space={spaceFor(p.workspace_id)} detail={p.summary||'暂无续接记录'}/>)}</ul>:<p>暂无活跃项目。</p>}
            </section><section className="review-column" aria-label="近七日备忘">
                <h3 tabIndex={-1} data-target="notes">近七日备忘</h3>{data.notes.length?<ul>{data.notes.map(n=><ReviewRow key={n.id} title={noteTitle(n.title)} space={spaceFor(n.workspace_id)}
                    actions={<><button type="button" disabled={busy} onClick={()=>follow(()=>props.openNote(n))}>打开备忘</button>
                    <button type="button" disabled={busy} onClick={()=>follow(()=>props.draftTaskFromNote({workspace_id:n.workspace_id,title:noteTitle(n.title),content:n.content}))}>转为待办</button></>}/>)}</ul>:null}
                {endOfList('notes','近七日没有更新的备忘。')}
            </section></div></>}
            <WeekArchive ref={archive} account={props} data={data} range={range} invalidate={invalidate} panelBusy={busy}
                openNote={note=>follow(()=>props.openNote(note))}/>
        </div>
    </Modal>;
}
