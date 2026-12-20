import {DateTime} from 'luxon';
import type {ActionInput,ActionRecord} from '../../../packages/contracts/p02';
import {ApiError,rawApi} from './shared';
import {matchesTask,confirmsSchedule,ScheduleProblem,UnconfirmedSchedule,type ListedTask} from './task-schedule';

import {taskDeferInput} from './task-shift';
export {taskDeferInput};

export function deferChoices(date:string) {
 const day=DateTime.fromISO(date,{zone:'UTC'}),tomorrow=day.plus({days:1});
 const monday=day.plus({days:8-day.weekday});
 return [{label:'明天',date:tomorrow.toISODate()!},tomorrow.weekday===1
   ? {label:'后天',date:tomorrow.plus({days:1}).toISODate()!}
   : {label:'下周一',date:monday.toISODate()!}];
}

export const accessDenied=(e:unknown)=>e instanceof ApiError&&(e.status===401||e.status===403);
export const scheduleConflict=(e:unknown)=>e instanceof ApiError?e.status===409:e instanceof Error&&e.message==='VERSION_CONFLICT';
export function scheduleMessage(e:unknown){
 if(e instanceof ScheduleProblem||e instanceof UnconfirmedSchedule)return e.message;
 if(scheduleConflict(e))return '任务已有更新，请刷新后重新核对。';
 if(accessDenied(e))return '请重新核对访问权限。';
 return '请重新读取并核对时间与权限。';
}

type DeferContext={actor:string;sameActor:()=>boolean;beforeWrite:()=>void;settleOverdue:boolean;denied?:()=>void};

export async function deferTask(listed:ListedTask,targetDate:string,timezone:string,context:DeferContext):Promise<ActionRecord> {
 const {actor,sameActor,beforeWrite,settleOverdue}=context;
 const {id}=listed;
 const guard=()=>{if(!sameActor())throw Error('会话已切换。');};
 guard();
 const path='/api/v1/actions/'+encodeURIComponent(id);
 const headers={'X-Mwb-Expected-Actor':actor};
 const latest=await rawApi<ActionRecord>(path,'GET',undefined,undefined,headers,guard,12000,context.denied);
 guard();
 beforeWrite();
 if(!matchesTask(latest,listed,actor))throw Error('VERSION_CONFLICT');
 const input=taskDeferInput(latest,targetDate,timezone,settleOverdue);
 if(!input)return latest;
 // Keep the existing operation identity, including the distinction between a single move and an overdue settlement.
 const signature=new TextEncoder().encode(JSON.stringify(['defer-task',id,latest.row_version,targetDate,timezone,...(!settleOverdue?[]:[input.data])]));
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',signature));
 bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
 const hex=Array.from(bytes.slice(0,16),b=>b.toString(16).padStart(2,'0')).join('');
 const key=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
 return applySchedule(latest,input,key,context);
}

export async function applySchedule(latest:ActionRecord,input:ActionInput,key:string,context:DeferContext):Promise<ActionRecord>{
 const {actor,sameActor,beforeWrite}=context;
 const guard=()=>{if(!sameActor())throw Error('会话已切换。');};
 guard();beforeWrite();
 const path='/api/v1/actions/'+encodeURIComponent(latest.id);
 const headers={'X-Mwb-Expected-Actor':actor};
 let dispatched=false;
 try{
   const saved=await rawApi<ActionRecord>(path,'PATCH',input,key,headers,()=>{
     guard();beforeWrite();dispatched=true;
   },12000,context.denied);
   guard();
   if(!confirmsSchedule(saved,latest,actor,input))throw new UnconfirmedSchedule();
   return saved;
 }catch(e){
   if(!dispatched||e instanceof ApiError&&e.status>=400&&e.status<500&&e.status!==408)throw e;
   throw new UnconfirmedSchedule();
 }
}
