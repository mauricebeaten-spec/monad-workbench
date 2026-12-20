import {useEffect,useState} from 'react';
import {rawApi,message} from './shared';
import type {TaskWaitingSummary} from '../../../packages/contracts/task-waiting';

export function TaskWaitingRail({route,scope,revision}:{route:string;scope:string;revision:number}){
 const [snapshot,setSnapshot]=useState<{scope:string;data?:TaskWaitingSummary;error?:string}|null>(null);
 useEffect(()=>{
  let active=true;setSnapshot(null);
  void rawApi<TaskWaitingSummary>('/api/v1/task-waiting-summary'+(scope?'?space='+encodeURIComponent(scope):''))
   .then(data=>{if(active)setSnapshot({scope,data});})
   .catch(error=>{if(active)setSnapshot({scope,error:message(error)});});
  return()=>{active=false;};
 },[scope,route,revision]);
 const current=snapshot?.scope===scope?snapshot:null,counts=current?.data?.counts;
 const rows:([string,number|undefined])[]=route==='/tasks'?
  [['未完成任务',counts?.tasks],['等待／已提交',counts?.waiting]]:
  [['我答应别人（未完成）',counts?.i_promised],['别人答应我（未完成）',counts?.they_promised],['等待／已提交',counts?.waiting],['已到跟进时间',counts?.follow_up]];
 return <section className="rail-section" aria-label="任务与等待只读统计">
  <h2>{route==='/tasks'?'当前空间任务':'当前空间等待'}</h2>
  <p>仅统计已存任务；日历/冲突未计算。</p>
  {current?.error?<p role="alert">读取失败：{current.error}</p>:rows.map(([label,value])=><p className="rail-count" key={label}><span>{label}</span><strong>{value??'读取中'}</strong></p>)}
 </section>;
}
