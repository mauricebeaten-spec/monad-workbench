import {DateTime} from 'luxon';
import type {ActionData,ActionInput,ActionRecord} from '../../../packages/contracts/p02';
import {deviceText,taskRepeat,withTaskRepeat} from '../../../packages/contracts/task-state';
import {clocks,dayValid,readClock,ScheduleProblem,wallTime,zoneValid} from './task-schedule';

// A day in the business zone can cover two (occasionally three) local dates.
// Keep the original wall clock only if exactly one instant fits that day.
function onDay(original:DateTime,day:string,timezone:string):DateTime {
 const zone=original.zoneName!,suffix=wallTime(original).slice(10);
 const target=DateTime.fromISO(day,{zone:'UTC'});
 const matches:DateTime[]=[];
 for(const offset of zone===timezone?[0]:[-2,-1,0,1,2]){
  const local=target.plus({days:offset}).toISODate()+suffix;
  const candidate=DateTime.fromISO(local,{zone});
  if(!candidate.isValid||wallTime(candidate)!==local)continue;
  const options=candidate.getPossibleOffsets();
  if(options.some(t=>t.setZone(timezone).toISODate()===day))matches.push(...options);
 }
 if(matches.length!==1)throw new ScheduleProblem('目标日的当地时刻不存在或有歧义，请打开任务手动选择时间。');
 return matches[0];
}

export function taskDeferInput(record:ActionRecord,targetDate:string,timezone:string,settleOverdue=false,now=Date.now()):ActionInput|null {
 if(record.record_kind!=='TASK'||record.trashed_at||record.data.state==='DONE'||record.data.state==='CANCELLED')
  throw new ScheduleProblem('这项任务已结束或不可编辑。');
 if(!dayValid(targetDate)||!zoneValid(timezone)||DateTime.fromISO(targetDate,{zone:timezone}).toISODate()!==targetDate)
  throw new ScheduleProblem('请核对业务日期和时区。');
 const source=record.data,data:ActionData={};
 const chasing=source.state==='WAITING'&&!!source.follow_up_kind;
 const primary=chasing||!source.due_kind&&source.follow_up_kind?'follow_up':'due';
 const rule=taskRepeat(source.device_context);
 let keptLater=false;
 function setDate(field:'due'|'follow_up',zone:string){
  data[`${field}_kind`]='DATE_ONLY';data[`${field}_date`]=targetDate;
  data[`${field}_local`]=null;data[`${field}_timezone`]=zone;
 }
 for(const field of clocks){
  const original=readClock(source,field);
  // A follow-up must never resubmit a later deadline or extend its series.
  if(chasing&&field!=='follow_up'||field==='report_back')continue;
  if(!original){
   if(field!=='due'&&field!=='follow_up')continue;
   const date=source[`${field}_date`];
   if(!date&&field!==primary)continue;
   if(date&&date>=targetDate){
    if(date>targetDate&&field===primary)keptLater=true;
    continue;
   }
   setDate(field,field==='due'?timezone:source.follow_up_timezone||timezone);
   continue;
  }
  const day=original.setZone(timezone).toISODate()!;
  if(day>targetDate){if(field===primary)keptLater=true;continue;}
  const moved=day===targetDate?original:onDay(original,targetDate,timezone);
  // Preserve every future clock. A passed time today stays overdue unless
  // explicitly settled at date precision.
  if(settleOverdue&&(field==='due'||field==='follow_up')&&moved.toMillis()<=now){
   setDate(field,timezone);continue;
  }
  if(moved===original)continue;
  data[`${field}_local`]=wallTime(moved);
  data[`${field}_timezone`]=source[`${field}_timezone`];
  if(field==='due'||field==='follow_up'){
   data[`${field}_kind`]='DATE_TIME';data[`${field}_date`]=null;
  }
 }
 // Finite series with a later deadline are deliberately excluded from Today
 // even if a reminder or a follow-up would otherwise land on the requested day.
 if(rule?.until&&primary==='due'&&keptLater&&Object.keys(data).length&&['INBOX','READY','IN_PROGRESS'].includes(source.state??''))
  throw new ScheduleProblem('这项重复任务的截止日更晚，目标日不会显示它。请打开任务核对。');
 if(rule?.until&&targetDate>rule.until){
  if(!chasing&&(!keptLater||primary!=='due'&&Object.keys(data).length))
   data.device_context=withTaskRepeat(deviceText(source.device_context),{...rule,until:targetDate});
  if(chasing&&targetDate<=DateTime.fromMillis(now,{zone:timezone}).toISODate()!&&
      (data.follow_up_kind??source.follow_up_kind)==='DATE_ONLY')
   throw new ScheduleProblem('重复任务已到期。请选择明天，或打开任务核对跟进时刻。');
 }
 if(!Object.keys(data).length){
  if(keptLater)throw new ScheduleProblem('原安排在更晚日期，本次未改动。');
  if(source.overdue!==false)throw new ScheduleProblem('仍需核对原任务的逾期原因，本次未改动。');
  return null;
 }
 return {kind:'TASK',title:record.title,content:record.content,visibility:record.visibility,base_version:record.row_version,data};
}
