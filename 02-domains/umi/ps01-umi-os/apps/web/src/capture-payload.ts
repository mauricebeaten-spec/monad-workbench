import type {TodayCandidate} from '../../../packages/contracts/task-waiting';
import {taskRepeat} from '../../../packages/contracts/task-state';
import type {CaptureRow} from './capture-session';

type TaskWallTime=Pick<TodayCandidate,'due_date'|'time_hm'>;
export function localTaskDue(draft:TaskWallTime,zone:string){
 if(!draft.due_date)return {};
 if(!draft.time_hm)return {due_kind:'DATE_ONLY',due_date:draft.due_date,due_timezone:zone};
 return {due_kind:'DATE_TIME',due_local:draft.due_date+'T'+draft.time_hm+':00',due_timezone:zone};
}

// Build exactly what is sent. Type changes may leave hidden editing fields on a row.
// Those fields must affect neither the request nor duplicate detection.
export function capturePlan(d:CaptureRow,zone:string){
 const root='/api/v1/workspaces/'+d.workspace_id;
 const title=d.title.trim(),content=d.content||'',common={title,content,visibility:'OWNER_ONLY'};
 if(d.kind==='NOTE')return {kind:d.kind,path:root+'/records',body:{...common,content:content||title}} as const;
 if(d.kind==='LEARNING')return {kind:d.kind,path:'/api/v1/learning-items',body:{
  workspace_id:d.workspace_id,title,learning_type:'SKILL',ability_state:'SEEN',
  content_origin:'PERSONAL_UNDERSTANDING',text:content||title,source_refs:[]}} as const;
 if(d.kind==='PROJECT')return {kind:d.kind,path:root+'/actions',body:{
  ...common,kind:'PROJECT',data:{status:'ACTIVE',...(d.goal?{goal:d.goal}:{}),...(d.next_step_text?{next_step_text:d.next_step_text}:{})}}} as const;
 const waiting=d.kind==='WAIT_ME'||d.kind==='WAIT_THEM';
 const data={state:d.kind==='WAIT_THEM'?'WAITING':'READY',...localTaskDue(d,zone),
  ...(d.kind==='TASK'&&taskRepeat(d.repeatContext)?{device_context:d.repeatContext}:{}),
  ...(d.kind==='REMINDER'?{reminder_local:d.due_date+'T'+d.time_hm+':00',reminder_timezone:zone}:{}),
  ...(waiting?{is_commitment:true,commitment_direction:d.kind==='WAIT_ME'?'I_PROMISED':'THEY_PROMISED',
   ...(d.counterparty_label?{counterparty_label:d.counterparty_label}:{})}:{})};
 return {kind:'TASK',path:root+'/actions',body:{...common,kind:'TASK',data}} as const;
}
