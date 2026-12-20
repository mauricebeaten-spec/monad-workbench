import type {TaskState} from './p02';
export const taskStates:TaskState[]=['INBOX','READY','IN_PROGRESS','WAITING','SUBMITTED','DONE','CANCELLED'];
export const stateLabels:Record<TaskState,string>={INBOX:'待明确',READY:'待处理',IN_PROGRESS:'进行中',WAITING:'等待中',SUBMITTED:'已提交待反馈',DONE:'已完成',CANCELLED:'已取消'};
export const transitions=Object.fromEntries(taskStates.map(state=>[state,['DONE','CANCELLED'].includes(state)?['READY','IN_PROGRESS']:taskStates.filter(next=>next!==state)])) as Record<TaskState,TaskState[]>;
export type RepeatFrequency='DAILY'|'WEEKDAYS'|'WEEKLY'|'MONTHLY';
export interface TaskRepeat {frequency:RepeatFrequency;day?:number;until?:string}
export const finishSeriesReason='此任务已完结，不再重复';

// Only the first line is reserved. Keep the original device text verbatim after the separator.
const repeatLine=/^repeat:(DAILY|WEEKDAYS|WEEKLY:[1-7]|MONTHLY:(?:[1-9]|[12]\d|3[01]))(?::UNTIL:(\d{4}-\d{2}-\d{2}))?(?:\r?\n|$)/;
export function taskRepeat(context=''):TaskRepeat|null {
 const match=repeatLine.exec(context);
 if(!match||(match[2]&&!calendarDay(match[2])))return null;
 const [frequency,day]=match[1].split(':');
 return {frequency:frequency as RepeatFrequency,...(day?{day:Number(day)}:{}),...(match[2]?{until:match[2]}:{})};
}
export function deviceText(context=''){return taskRepeat(context)?context.replace(repeatLine,''):context;}
export function withTaskRepeat(device:string,rule:TaskRepeat|null){
 if(!rule)return device;
 return 'repeat:'+rule.frequency+(rule.day?':'+rule.day:'')+(rule.until?':UNTIL:'+rule.until:'')+(device?'\n'+device:'');
}
export function taskRepeatLabel(rule:TaskRepeat|null){
 if(!rule)return '';
 const label=rule.frequency==='DAILY'?'每天':rule.frequency==='WEEKDAYS'?'工作日':rule.frequency==='WEEKLY'?'每周'+'一二三四五六日'[rule.day!-1]:'每月 '+rule.day+' 日';
 return rule.until?label+' · 至 '+rule.until.slice(5):label;
}

function calendarDay(isoDate:string):Date|null {
 if(!/^\d{4}-\d{2}-\d{2}$/.test(isoDate))return null;
 const [year,month,day]=isoDate.split('-').map(Number);
 if(year===0)return null;
 // setUTCFullYear keeps four-digit years below 0100 out of the 1900s.
 const value=new Date(Date.UTC(2000,0,1));
 value.setUTCFullYear(year,month-1,day);
 return value.toISOString().slice(0,10)===isoDate?value:null;
}
function matchesCalendar(rule:TaskRepeat,day:Date):boolean {
 const weekday=day.getUTCDay()||7;
 switch(rule.frequency){
  case 'DAILY':return true;
  case 'WEEKDAYS':return weekday<=5;
  case 'WEEKLY':return rule.day===weekday;
  case 'MONTHLY':{
   if(!Number.isInteger(rule.day)||rule.day!<1||rule.day!>31)return false;
   const end=new Date(day.getTime());
   end.setUTCMonth(end.getUTCMonth()+1,0);
   return day.getUTCDate()===Math.min(rule.day!,end.getUTCDate());
  }
  default:return false;
 }
}
export function repeatMatchesDate(rule:TaskRepeat|null,isoDate:string):boolean {
 const day=calendarDay(isoDate);
 return !!rule&&(!rule.until||isoDate<=rule.until)&&!!day&&matchesCalendar(rule,day);
}
export function firstRepeatDate(rule:TaskRepeat,todayIso:string):string {
 const day=calendarDay(todayIso);
 if(day)for(let offset=0;offset<=31;offset++){
  if(day.getUTCFullYear()>9999)break;
  if(matchesCalendar(rule,day))return day.toISOString().slice(0,10);
  day.setUTCDate(day.getUTCDate()+1);
 }
 throw new RangeError('INVALID_TASK_REPEAT_DATE');
}
const calendarRules:TaskRepeat[]=[
 {frequency:'DAILY'},{frequency:'WEEKDAYS'},
 ...Array.from({length:7},(_,i)=>({frequency:'WEEKLY' as const,day:i+1})),
 ...Array.from({length:31},(_,i)=>({frequency:'MONTHLY' as const,day:i+1}))
];
export function nextRepeatDays(today:string):Record<string,string>{
 return Object.fromEntries(calendarRules.map(rule=>[withTaskRepeat('',rule),firstRepeatDate(rule,today)]));
}
/** Exact first-line values accepted for this business date by both read projections. */
export function repeatContextsOnDate(isoDate:string):string[] {
 const day=calendarDay(isoDate);
 return day?calendarRules.filter(rule=>matchesCalendar(rule,day)).map(rule=>withTaskRepeat('',rule)):[];
}

const pinPrefix = '📌 ';
export function isPinnedNote(title: string): boolean { return title.startsWith(pinPrefix); }
export function noteTitle(title: string): string { return isPinnedNote(title) ? title.slice(pinPrefix.length) : title; }
export function withPinnedNote(title: string, pinned: boolean): string {
 const clean = title.replace(/^(?:📌 )+/u, '');
 const value = (pinned ? pinPrefix : '') + clean;
 // The API limits UTF-16 length. Never split a supplementary character at the limit.
 return value.slice(0, 240).replace(/[\uD800-\uDBFF]$/u, '');
}

/** Only the candidate title is shortened. Capture content remains byte-for-byte intact. */
export function captureTitle(content:string){return Array.from(content.split(/\r?\n/).find(line=>line.trim())?.trim()||'').slice(0,80).join('');}

// Titles have a 240 UTF-16 unit limit. Preserve the full text in the task
// body and avoid a dangling high surrogate when deriving the short title.
export function handoffTitle(next:string){
 return next.trim().slice(0,240).replace(/[\uD800-\uDBFF]$/,'').trimEnd();
}
