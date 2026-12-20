import type {ActionPage,ActionRecord} from '../../../packages/contracts/p02';
import {taskRepeat} from '../../../packages/contracts/task-state';
import {clocks,matchesTask,readClock} from './task-schedule';

export const queueLimit=50;
type Boundary={scope:string;owner:string;spaces:ReadonlyArray<{id:string}>};
export type QueuePage={
 term:string;items:ActionRecord[];total:number;next:string|null;visited:ReadonlySet<string>;
};
export class QueueChanged extends Error {}
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function unscheduled(row:ActionRecord,boundary:Boundary,own=false):boolean {
 if(!row||typeof row.id!=='string'||!uuid.test(row.id)||typeof row.created_by!=='string'||!row.created_by.trim()||
    !boundary.owner||row.created_by!==boundary.owner&&(own||row.visibility!=='WORKSPACE_MEMBERS')||
    !matchesTask(row,row,row.created_by)||
    boundary.scope&&boundary.scope!==row.workspace_id||!boundary.spaces.some(s=>s.id===row.workspace_id))return false;
 const d=row.data;
 if(!['INBOX','READY','IN_PROGRESS'].includes(d.state??'')||d.overdue!==false||
   d.today_focus_date!=null||d.today_focus_rank!=null||d.focus_rank!=null||row.focus_rank!=null||
   d.due_kind!=null||d.follow_up_kind!=null||taskRepeat(d.device_context))return false;
 try{
  // An independent report-back can coexist with an otherwise unscheduled task.
  for(const field of clocks)if(readClock(d,field)&&field!=='report_back')return false;
 }catch{return false;}
 return true;
}

// Keep page membership and the exact selected revision together. A lookup in a
// different query cannot silently replace the task attached to a checkbox.
export function mergeQueue(page:ActionPage,term:string,prior:QueuePage|null,boundary:Boundary,
 selected:ReadonlyMap<string,ActionRecord>):QueuePage {
 if(!Array.isArray(page?.items)||!Number.isSafeInteger(page.total)||page.total<0||
    prior&&(prior.term!==term||!prior.next||page.total!==prior.total))throw new QueueChanged();
 const previous=prior?.items??[];
 const end=previous.length+page.items.length,more=end<page.total;
 const visited=new Set(prior?.visited);
 if(page.items.length!==Math.min(queueLimit,page.total-previous.length)||page.has_more!==more)throw new QueueChanged();
 if(more){
  const cursor=page.next_cursor;
  if(typeof cursor!=='string'||!/^[A-Za-z0-9_-]{1,1600}$/.test(cursor)||visited.has(cursor))throw new QueueChanged();
  visited.add(cursor);
 }else if(page.next_cursor!==null)throw new QueueChanged();
 const ids=new Set(previous.map(row=>row.id));
 for(const row of page.items){
   if(!unscheduled(row,boundary)||ids.has(row.id))throw new QueueChanged();
   const old=selected.get(row.id);
   if(old&&(!matchesTask(row,old,boundary.owner)||row.visibility!==old.visibility||
      row.content!==old.content||row.data.state!==old.data.state))throw new QueueChanged();
   ids.add(row.id);
 }
 return {items:previous.concat(page.items),term,visited,total:page.total,next:page.next_cursor};
}
