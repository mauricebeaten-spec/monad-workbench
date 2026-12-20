import {useEffect,useState} from 'react';
import type {ActionPage,ActionRecord} from '../../../packages/contracts/p02';
import {stateLabels} from './action-common';
import {message,rawApi} from './shared';
import {needsCompletionFeedback,taskRef} from './task-workflows';

const closedTask=(task:ActionRecord)=>task.data.state==='DONE'||task.data.state==='CANCELLED';
type ExtendedRows={preview:ActionRecord[]|undefined;items?:ActionRecord[];error?:string};

export function ProjectTasks({project,actor,canChange,busy,sameActor,open,toggle,refresh}:{
    project:ActionRecord;actor:string;canChange:boolean;busy:boolean;sameActor:()=>boolean;
    open:(id:string)=>void;toggle:(task:ActionRecord)=>void;refresh:()=>void;
}){
    const preview=project.tasks, total=project.task_total??preview?.length??0;
    const partial=total>(preview?.length??0);
    const [extended,setExtended]=useState<ExtendedRows|null>(null);
    useEffect(()=>{
        if(!partial)return;
        let active=true;
        const guard=()=>{if(!active||!sameActor())throw Error('会话或页面已切换。');};
        async function load(){
            const query=new URLSearchParams({kind:'TASK',space:project.workspace_id,project_id:project.id,sort:'created',limit:'50'});
            const rows=new Map<string,ActionRecord>();
            const cursors=new Set<string>();
            for(;;){
                const page=await rawApi<ActionPage>('/api/v1/actions?'+query,'GET',undefined,undefined,{},guard);
                guard();
                if(page.total!==total||page.items.some(t=>t.record_kind!=='TASK'||t.workspace_id!==project.workspace_id||t.data.project_id!==project.id))
                    throw Error('关联任务已有变化，请重新读取。');
                for(const task of page.items)rows.set(task.id,task);
                if(!page.next_cursor)break;
                if(cursors.has(page.next_cursor))throw Error('关联任务列表未读完整，请重新读取。');
                cursors.add(page.next_cursor);query.set('cursor',page.next_cursor);
            }
            if(rows.size!==total)throw Error('关联任务已有变化，请重新读取。');
            setExtended({preview,items:[...rows.values()]});
        }
        void load().catch(e=>{if(active&&sameActor())setExtended({preview,error:message(e)});});
        return ()=>{active=false;};
    },[project.id,project.workspace_id,preview,total,partial]);

    const completeList=partial&&extended?.preview===preview?extended:null;
    const rows=completeList?.items??preview??[];
    const openRows=rows.filter(t=>!closedTask(t)),closedRows=rows.filter(closedTask);
    const remaining=project.data.open_task_count??project.data.remaining_tasks;
    const closedCount=typeof remaining==='number'?total-remaining:closedRows.length;
    function row(task:ActionRecord){
        const closed=closedTask(task),mine=canChange&&task.created_by===actor;
        return <li key={task.id} className="project-task-row">
            {!closed&&mine?
                <label className="project-task-check" title={needsCompletionFeedback(taskRef(task))?'打开任务填写反馈':undefined}>
                    <input type="checkbox" aria-label={'完成 '+task.title} checked={false}
                        disabled={busy} onChange={()=>toggle(task)}/>
                </label>:<span className="project-task-marker" aria-hidden="true">{task.data.state==='DONE'?'✓':closed?'–':'·'}</span>}
            <button type="button" className="project-task-title" disabled={busy} onClick={()=>open(task.id)}>{task.title}</button>
            <span className="project-task-meta"><small>{stateLabels[task.data.state||'INBOX']}</small>
                {closed&&mine&&<button type="button" className="project-task-reopen" aria-label={'重开 '+task.title}
                    disabled={busy} onClick={()=>toggle(task)}>重开</button>}
            </span>
        </li>;
    }
    return <>
        {openRows.length>0&&<ul className="project-task-list" aria-label="未完成子任务">{openRows.map(row)}</ul>}
        {closedCount>0&&<details className="project-done-tasks">
            <summary>已完成 / 已取消（{closedCount}）</summary>
            {closedRows.length>0&&<ul className="project-task-list">{closedRows.map(row)}</ul>}
        </details>}
        {partial&&!completeList&&<p role="status">正在读取其余关联任务…</p>}
        {completeList?.error&&<p className="flow-error" role="alert">{completeList.error}{' '}
            <button type="button" className="text-button" onClick={refresh}>重新读取关联任务</button></p>}
    </>;
}
