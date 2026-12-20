import {DateTime} from 'luxon';
import {taskRepeat} from '../../../packages/contracts/task-state';
import type {TodayCandidate} from '../../../packages/contracts/task-waiting';
import {unpackReceipt} from '../../../packages/contracts/capture-receipt';
import {capturePlan} from './capture-payload';
export {localTaskDue} from './capture-payload';
import {coreWrites} from './read-only-view';
import {rawApi,type Space} from './shared';
import {matchAction,matchLearning,matchRule,type CaptureRow as Draft} from './capture-session';

export async function capturePost<T=unknown>(path:string,body:unknown,key:string,actor:string,guard:()=>void,
    extra:Record<string,string>={},timeout=16000,onDispatch?:()=>void):Promise<T>{
 guard();
 const dispatch=()=>{guard();onDispatch?.();};
 if(!coreWrites)return rawApi<T>(path,'POST',body,key,extra,dispatch,timeout);
 const nonce=crypto.randomUUID();
 const reply=await rawApi<unknown>(path,'POST',body,key,{...extra,'X-MWB-Expected-Actor':actor,'X-MWB-Capture':nonce},dispatch,timeout);
 return unpackReceipt<T>({key,actor,path,nonce},reply);
}

type TaskWallTime=Pick<TodayCandidate,'due_date'|'time_hm'>;

export function uniqueTaskInstant(draft:TaskWallTime,zone:string){
 const local=draft.due_date+'T'+draft.time_hm;
 const value=DateTime.fromISO(local,{zone});
 if(!value.isValid||value.toFormat("yyyy-MM-dd'T'HH:mm")!==local)throw Error('此时刻在账户时区中不存在，请修改。');
 if(value.getPossibleOffsets().length!==1)throw Error('此时刻在账户时区中有两种解释，请改选时刻。');
 return value.toUTC().toISO()!;
}
export function validation(d:Draft,zone:string,spaces:Space[]){
 if(!spaces.some(s=>s.id===d.workspace_id))return '请选择已授权的空间。';
 if(!d.title.trim()||d.title.length>240)return '请填写 1 至 240 字的标题。';
 if(d.due_date&&!DateTime.fromISO(d.due_date,{zone}).isValid)return '日期无效，请修改。';
 const repeat=d.kind==='TASK'&&taskRepeat(d.repeatContext);
 if(repeat&&repeat.until&&d.due_date&&d.due_date>repeat.until)return '截止日期不能早于第一次执行。';
 if(d.kind==='WAIT_THEM'&&!d.counterparty_label?.trim())return '请填写答应你的对方称呼。';
 if(d.kind==='REMINDER'&&(!d.due_date||!d.time_hm))return '请填写提醒的日期和时刻。';
 if(d.kind==='TASK'||d.kind.startsWith('WAIT_')||d.kind==='REMINDER'){
   if(d.time_hm&&!d.due_date)return '填写时刻时请同时选择日期。';
   if(d.time_hm&&d.due_date){try{uniqueTaskInstant(d,zone);}catch(e){return (e as Error).message;}}
 }
 return '';
}
export async function saveDraft(d:Draft,zone:string,actor:string,guard:()=>void,rememberTask:(id:string)=>void,onDispatch:()=>void){
 const plan=capturePlan(d,zone);
 const write=()=>capturePost(plan.path,plan.body,d.key,actor,guard,{},16000,onDispatch);
 if(plan.kind==='NOTE'){
  const value=await write();
  matchAction(value,actor,d.workspace_id,{...plan.body,kind:'NOTE'});return;
 }
 if(plan.kind==='LEARNING'){
  const result=await write();
  matchLearning(result,actor,d.workspace_id,plan.body.title,plan.body.text);return;
 }
 const absolute_at=d.kind==='REMINDER'?uniqueTaskInstant(d,zone):null;
 let id=d.taskId;
 if(!id){
  const reply=await write();
  id=matchAction(reply,actor,d.workspace_id,plan.body);
  if(absolute_at)rememberTask(id);
 }
 if(!absolute_at)return;
 // 044 creates the rule with the task. A lost second receipt must never create a new task.
 const rule=await capturePost('/api/v1/reminders',{source_id:id,workspace_id:d.workspace_id,anchor:'ABSOLUTE',absolute_at,
  offset_minutes:0,enabled:true,importance:'NORMAL'},d.ruleKey,actor,guard,{'X-MWB-Source-Task-Key':d.key},16000,onDispatch);
 matchRule(rule,actor,d.workspace_id,id,d.key,d.ruleKey,absolute_at,zone);
}
