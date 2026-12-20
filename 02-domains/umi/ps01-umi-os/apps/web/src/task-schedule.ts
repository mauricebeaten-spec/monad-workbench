import {DateTime,IANAZone} from 'luxon';
import type {ActionData,ActionInput,ActionRecord} from '../../../packages/contracts/p02';

export type ListedTask=Pick<ActionRecord,'id'|'workspace_id'|'title'|'row_version'>&{state?:string;created_by?:string};

export function matchesTask(row:ActionRecord,listed:ListedTask,actor:string,version=listed.row_version):boolean {
 return !!actor&&!!listed.id&&!!listed.workspace_id&&typeof listed.title==='string'&&!!listed.title.trim()&&
    Number.isSafeInteger(version)&&version>0&&row?.id===listed.id&&row.workspace_id===listed.workspace_id&&
    (!listed.created_by||listed.created_by===actor)&&row.created_by===actor&&row.row_version===version&&row.title===listed.title&&
    typeof row.content==='string'&&(row.visibility==='OWNER_ONLY'||row.visibility==='WORKSPACE_MEMBERS')&&
    row.record_kind==='TASK'&&!row.trashed_at&&!!row.data?.state&&(!listed.state||listed.state===row.data.state)&&
    typeof row.data.overdue==='boolean'&&typeof row.data.device_context==='string'&&['STANDARD','BOSS_ASSIGNMENT'].includes(row.data.task_kind??'')&&
    ['due_kind','due_date','due_at','follow_up_kind','follow_up_date','follow_up_at','planned_start_at','reminder_at','report_back_at']
      .every(k=>Object.hasOwn(row.data,k))&&
    ['INBOX','READY','IN_PROGRESS','SUBMITTED','WAITING'].includes(row.data.state);
}

export class ScheduleProblem extends Error {}
export class UnconfirmedSchedule extends Error {
 constructor(){super('安排结果未确认，请刷新后先核对原任务。');}
}

export const clocks=['due','follow_up','planned','reminder','report_back'] as const;
type Clock=typeof clocks[number];
export const dayValid=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)&&
 !value.startsWith('0000')&&DateTime.fromISO(value,{zone:'UTC'}).toISODate()===value;
export const zoneValid=(zone:unknown):zone is string=>typeof zone==='string'&&!!zone&&
 !/^(local|system|default)$/i.test(zone)&&IANAZone.isValidZone(zone);
export const wallTime=(instant:DateTime)=>instant.toFormat("yyyy-MM-dd'T'HH:mm:ss");
const atKey=(field:Clock)=>field==='planned'?'planned_start_at' as const:`${field}_at` as const;

// Compare stored instants in their own named zone. Keep an existing fold's exact instant.
export function readClock(d:ActionData,field:Clock):DateTime|null {
 const fail=():never=>{throw new ScheduleProblem('原任务的日期或时刻不完整，请打开任务核对。');};
 const local=d[`${field}_local`],zone=d[`${field}_timezone`],at=d[atKey(field)];
 if(field==='due'||field==='follow_up'){
  const kind=d[`${field}_kind`],date=d[`${field}_date`];
  if(kind==null){if(date!=null||local!=null||at!=null)fail();return null;}
  if(kind==='DATE_ONLY'){if(!dayValid(date)||!zoneValid(zone)||at!=null||local!=null)fail();return null;}
  if(kind!=='DATE_TIME'||date!=null)fail();
 }else if(local==null&&at==null)return null;
 if(!zoneValid(zone)||typeof local!=='string'||typeof at!=='string'||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(local)||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(at))return fail();
 const time=DateTime.fromISO(at,{zone});
 if(!time.isValid||time.year<1||time.millisecond||wallTime(time)!==(local.length===16?local+':00':local))fail();
 return time;
}

// Operation replays return the latest projection. Confirm exactly one revision,
// including preserved dates and fields omitted from the minimal PATCH.
export function confirmsSchedule(row:ActionRecord,before:ActionRecord,actor:string,input:ActionInput):boolean {
 if(!matchesTask(row,before,actor,before.row_version+1)||row.content!==input.content||
    row.visibility!==input.visibility||row.data.overdue!==false||input.base_version!==before.row_version)return false;
 const expected={...before.data,...input.data},saved=row.data;
 const same=(key:keyof ActionData)=>(saved[key]??null)===(expected[key]??null);
 try{
  for(const field of clocks){
   const local=`${field}_local` as const,zone=`${field}_timezone` as const;
   if(!same(local)||!same(zone))return false;
   if((field==='due'||field==='follow_up')&&(!same(`${field}_kind`)||!same(`${field}_date`)))return false;
   const value=readClock(saved,field);
   if(value){
    if(local in input.data){
     if(value.getPossibleOffsets().length!==1)return false;
    }else if(value.toMillis()!==readClock(before.data,field)?.toMillis())return false;
   }
  }
 }catch{return false;}
 return (['state','task_kind','device_context','is_commitment','commitment_direction','counterparty_label',
  'project_id','estimated_minutes','planned_duration_minutes','priority','focus_level','source_text','expected_outcome',
  'collaborators_text','feedback_note','require_feedback','needs_decision','decision_question'] as const).every(same)
   &&(saved.deadline_note??'')===(expected.deadline_note??'');
}
