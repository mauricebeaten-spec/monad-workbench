import {useState} from 'react';
import {DateTime} from 'luxon';
import type {ActionData} from '../../../packages/contracts/p02';
import {deviceText,firstRepeatDate,taskRepeat,withTaskRepeat,type RepeatFrequency,type TaskRepeat} from '../../../packages/contracts/task-state';

function repeatTimes(d:ActionData){
 return [
  {kind:'due',local:d.due_local,at:d.due_at,zone:d.due_timezone},
  {kind:'planned',local:d.planned_local,at:d.planned_start_at,zone:d.planned_timezone},
  {kind:'follow_up',local:d.follow_up_local,at:d.follow_up_at,zone:d.follow_up_timezone},
  {kind:'reminder',local:d.reminder_local,at:d.reminder_at,zone:d.reminder_timezone}
 ] as const;
}
export function repeatExecutionDay(d:ActionData,zone:string){
 if(d.due_kind==='DATE_ONLY'&&d.due_date)return d.due_date;
 for(const item of repeatTimes(d)){
  if(item.kind==='follow_up'&&d.follow_up_kind==='DATE_ONLY'&&d.follow_up_date)return d.follow_up_date;
  const value=item.local||item.at;
  if(value){
   const day=DateTime.fromISO(value,{zone:item.zone||zone}).setZone(zone).toISODate();
   if(day)return day;
  }
 }
 return null;
}
export function startRepeatToday(d:ActionData,today:string,zone:string):Partial<ActionData>{
 const patch:Partial<ActionData>={};
 if(d.due_kind==='DATE_ONLY')patch.due_date=today;
 for(const item of repeatTimes(d)){
  if(item.kind!=='due'&&item.kind!=='planned')continue;
  const value=item.local||item.at;
  if(!value)continue;
  const time=DateTime.fromISO(value,{zone:item.zone||zone});
  if(!time.isValid)continue;
  // Preserve wall time in the anchor's own zone, including when its local date differs from the account date.
  const distance=DateTime.fromISO(today,{zone:'UTC'}).diff(DateTime.fromISO(time.setZone(zone).toISODate()!,{zone:'UTC'}),'days').days;
  const day=DateTime.fromISO(time.toISODate()!,{zone:'UTC'}).plus({days:distance}).toISODate();
  const local=day+'T'+time.toFormat('HH:mm:ss');
  if(item.kind==='due')Object.assign(patch,{due_kind:'DATE_TIME',due_date:null,due_local:local,due_at:null});
  else if(item.kind==='planned')Object.assign(patch,{planned_local:local,planned_start_at:null});
 }
 if(!patch.due_kind&&!patch.due_date&&!patch.planned_local)Object.assign(patch,{due_kind:'DATE_ONLY',due_date:today,due_local:null,due_at:null,due_timezone:zone});
 return patch;
}
export function RepeatSelect({context='',today,effectiveDay,defaultToFirstDate=false,onStartToday,onChange}:{context?:string;today:string;effectiveDay?:string|null;defaultToFirstDate?:boolean;onStartToday?:()=>void;onChange:(value:string)=>void}){
 const rule=taskRepeat(context);
 // Derive a default only when choosing a frequency. Never rewrite an explicit rule.
 const first=defaultToFirstDate&&effectiveDay?DateTime.fromISO(effectiveDay,{zone:'UTC'}):null;
 const anchor=first?.isValid?first:DateTime.fromISO(today,{zone:'UTC'});
 const execution=rule?(effectiveDay||firstRepeatDate(rule,today)):null;
 const [error,setError]=useState('');
 const apply=(next:TaskRepeat|null)=>{
   const value=withTaskRepeat(deviceText(context),next);
   if(next&&!taskRepeat(value)){setError('请输入有效的截止日期。');return;}
   if(value.length>100){setError('设备条件与重复周期合计最多 100 个字符，请先缩短设备条件。');return;}
   setError('');onChange(value);
 };
 return <div className="flow-repeat-fields"><label>重复周期<select aria-label="重复周期" value={rule?.frequency||''} onChange={e=>{
    const frequency=e.target.value as RepeatFrequency;
    apply(frequency?{frequency,...(rule?.until?{until:rule.until}:{}),...(frequency==='WEEKLY'?{day:anchor.weekday}:frequency==='MONTHLY'?{day:anchor.day}:{})}:null);
   }}><option value="">不重复</option><option value="DAILY">每天</option><option value="WEEKDAYS">工作日</option><option value="WEEKLY">每周</option><option value="MONTHLY">每月</option></select></label>
   {rule?.frequency==='WEEKLY'&&<label>每周几<select aria-label="每周几" value={rule.day} onChange={e=>apply({...rule,day:Number(e.target.value)})}>
     {[...'一二三四五六日'].map((v,i)=><option key={v} value={i+1}>周{v}</option>)}</select></label>}
   {rule?.frequency==='MONTHLY'&&<label>每月几号<select aria-label="每月几号" value={rule.day} onChange={e=>apply({...rule,day:Number(e.target.value)})}>
     {Array.from({length:31},(_,i)=><option key={i} value={i+1}>{i+1} 日</option>)}</select><small>当月没有这一天时取月末。</small></label>}
   {rule&&<label>截止日期（可选）<input aria-label="重复截止日期" type="date" value={rule.until||''}
     onChange={e=>apply({...rule,until:e.target.value||undefined})}/></label>}
   {rule?.until&&<button type="button" className="flow-button" onClick={()=>apply({...rule,until:undefined})}>清除重复截止日期</button>}
   {execution&&<div className="flow-repeat-hint" aria-live="polite">{execution===today?'今日安排：会出现在「今日待办」':
     execution>today?'下次进入「今日待办」：'+execution:'本次执行日期：'+execution}
     {execution>today&&onStartToday&&<button type="button" className="flow-button" onClick={onStartToday}>今天就开始</button>}</div>}
   {error&&<p role="alert" className="flow-error">{error}</p>}</div>;
}
