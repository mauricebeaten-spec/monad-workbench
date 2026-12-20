import {useEffect,useRef,useState} from 'react';
import {taskRepeat} from '../../../packages/contracts/task-state';
import {DateTime} from 'luxon';
import type {DailyTodayTask} from '../../../packages/contracts/task-waiting';
import type {ActionRecord} from '../../../packages/contracts/p02';
import {boardSpaceName,spaceTone,Modal,type Space} from './shared';
import {accessDenied,deferTask,scheduleMessage} from './task-defer';
import {ScheduleProblem} from './task-schedule';

export type PlanContext={
 owner:string;today:string;timezone:string;scope:string;spaces:Space[];
 beforeWrite:()=>void;sameActor:()=>boolean;denied:()=>void;close:()=>void;
 completed:(done:number,notice:string,warning:boolean)=>void;
};
type Step={actor:string;sameActor:()=>boolean;beforeWrite:()=>void;settleOverdue:boolean;denied:()=>void};
type Progress={done:number;total:number;stopping:boolean};

// One explicit click creates one sequence. Do not start another write after
// cancellation, loss of access, an interrupted request, or an unverified receipt.
export function useTaskBatch(props:PlanContext,onStart?:()=>void){
 const alive=useRef(false),locked=useRef(false),halt=useRef(false);
 const [progress,setProgress]=useState<Progress|null>(null);
 function stop(){halt.current=true;setProgress(p=>p&&{...p,stopping:true});}
 useEffect(()=>{
  alive.current=true;
  const leave=()=>{if(locked.current)stop();};
  window.addEventListener('pagehide',leave);
  return ()=>{alive.current=false;halt.current=true;window.removeEventListener('pagehide',leave);};
 },[]);
 async function run<T extends ActionRecord|DailyTodayTask>(rows:T[],target:string,save:(item:T,step:Step)=>Promise<unknown>){
  if(locked.current||!rows.length||!alive.current||!props.sameActor())return;
  const current=()=>alive.current&&props.sameActor();
  const guard=()=>{
   if(!current()||halt.current)throw new ScheduleProblem('已停止，未提交。');
   props.beforeWrite();
  };
  const total=rows.length;
  let done=0,issue='',waiting=0;
  locked.current=true;halt.current=false;onStart?.();
  setProgress({total,done,stopping:false});
  try{
   const seen=new Set<string>();
   for(const row of rows){
    if(!current()||halt.current)break;
    try{
     guard();
     if(seen.has(row.id)||row.created_by!==props.owner||props.scope&&row.workspace_id!==props.scope||
       !props.spaces.some(s=>s.id===row.workspace_id))throw new ScheduleProblem('任务范围已变，请重新核对。');
     seen.add(row.id);
     await save(row,{actor:props.owner,sameActor:current,beforeWrite:guard,denied:props.denied,settleOverdue:true});
     done++;
     if('state' in row&&row.state==='WAITING')waiting++;
     if(current())setProgress({total,done,stopping:halt.current});
    }catch(e){
     if(accessDenied(e)){props.denied();return;}
     const remaining=total-done-1;
     if(current())issue='「'+row.title+'」'+scheduleMessage(e)+(remaining?'另有 '+remaining+' 项未提交。':'');
     break;
    }
   }
   const partial=done<total;
   const result='已安排 '+done+(partial?' / '+total:'')+' 项至 '+target+'。'+(waiting?'其中 '+waiting+' 项仍在等待。':'');
   if(current())props.completed(done,result+(issue||(partial?'已停止，其余任务未提交。':'')),partial);
   else if(props.sameActor())props.completed(done,'先前页面的安排已停止，请刷新核对。',true);
  }finally{locked.current=false;if(alive.current)setProgress(null);}
 }
 function close(){if(!locked.current)props.close();}
 return {run,close,progress,busy:!!progress,stop};
}

export function BatchProgress({batch}:{batch:ReturnType<typeof useTaskBatch>}){
 const p=batch.progress;
 if(!p)return null;
 return <div className="dt-batch-progress">
  <span role="status">{p.stopping?'正在停止':'已确认'} {p.done} / {p.total}</span>
  {p.total>1&&<button type="button" disabled={p.stopping} onClick={batch.stop}>停止后续</button>}
 </div>;
}
export function PlanDate({date,timezone,verb}:{date:string;timezone:string;verb:string}){
 const day=DateTime.fromISO(date,{zone:'UTC'}).setLocale('zh-CN');
 return <div className="dt-pick-day"><span>{verb} <time dateTime={date}>{day.toFormat('yyyy年M月d日 ccc')}</time></span>
   <span title={timezone}>{timezone==='Asia/Shanghai'?'北京时间':timezone}</span></div>;
}
export function SpaceName({space}:{space?:Space}){
 return <span className={'dt-space-pill '+spaceTone(space)}>{boardSpaceName(space)}</span>;
}

export type OverdueSelection={items:DailyTodayTask[];target:string};
export function OverduePicker(props:PlanContext&OverdueSelection&{current:DailyTodayTask[];available:boolean}){
 const {items,today,target,spaces}=props;
 const [selected,setSelected]=useState(()=>new Set(items.map(t=>t.id)));
 const batch=useTaskBatch(props);
 const visible=new Map(props.current.map(t=>[t.id,t]));
 const changed=items.some(t=>{
  const row=visible.get(t.id);
  return !row||row.workspace_id!==t.workspace_id||row.title!==t.title||row.state!==t.state||
    row.row_version!==t.row_version||row.created_by!==props.owner;
 });
 const disabled=batch.busy||!props.available||changed;
 const rows=items.filter(t=>selected.has(t.id));
 const extending=rows.some(t=>{
   const until=taskRepeat(t.device_context)?.until;
   return until&&target>until;
 });
 const verb=target===today?'归入今日':'顺延明天';
 function submit(){
  if(!disabled)void batch.run(rows,target,(task,step)=>deferTask(task,target,props.timezone,step));
 }
 return <Modal title="核对逾期任务" close={batch.close} className="dt-plan">
  <div className="dt-picker dt-settle">
   <PlanDate date={target} timezone={props.timezone} verb={verb}/>
   <p className="dt-queue-hint">等待项有跟进日时只改跟进。{today===target?'今天已过的到期或跟进时刻改为全天。':''}{extending?'重复任务可能延长至目标日。':''}</p>
   {changed&&!batch.busy&&<p className="dt-error" role="alert">清单有变化，请关闭后重新选择。</p>}
   <div className="dt-pick-summary">
    <span role="status">已选 {selected.size} / {items.length}</span>
    <button type="button" disabled={disabled} onClick={()=>setSelected(selected.size?new Set():new Set(items.map(t=>t.id)))}>{selected.size?'清空选择':'全部选择'}</button>
   </div>
   <ul className="dt-pick-list" aria-label="我的逾期任务">
    {items.map((task,i)=><li key={task.id} data-pick-task={task.id}>
     <label><input type="checkbox" data-autofocus={i===0?'':undefined} disabled={disabled} checked={selected.has(task.id)}
      onChange={e=>{const next=new Set(selected);if(e.target.checked)next.add(task.id);else next.delete(task.id);setSelected(next);}}/>
      <span><strong>{task.title}</strong>
       <small><SpaceName space={spaces.find(s=>s.id===task.workspace_id)}/>
        {task.state==='WAITING'?'等待跟进':task.is_commitment?'承诺':''} {task.due_label}</small></span></label>
    </li>)}
   </ul>
   <footer>{batch.busy?<BatchProgress batch={batch}/>:<>
    <button type="button" onClick={batch.close}>取消</button>
    <button type="button" className="dt-primary" disabled={disabled||!rows.length} onClick={submit}>确认{verb} · {rows.length} 项</button>
   </>}</footer>
  </div>
 </Modal>;
}
