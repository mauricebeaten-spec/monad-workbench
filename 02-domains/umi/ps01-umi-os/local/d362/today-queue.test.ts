import test from 'node:test';
import assert from 'node:assert/strict';
import type {ActionPage,ActionRecord} from '../../packages/contracts/p02';
import {mergeQueue,QueueChanged,unscheduled} from '../../apps/web/src/today-queue-data';
const owner='one',boundary={scope:'',owner,spaces:[{id:'here'},{id:'there'}]};
const row=(n:number):ActionRecord=>({
 id:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),workspace_id:'here',row_version:1,
 created_by:owner,title:'合成待办 '+n,record_kind:'TASK',content:'',visibility:'OWNER_ONLY',
 data:{due_kind:null,due_date:null,due_at:null,follow_up_kind:null,follow_up_date:null,follow_up_at:null,planned_start_at:null,reminder_at:null,report_back_at:null,task_kind:'STANDARD',overdue:false,state:'READY',device_context:''},
 source:{kind:'MANUAL',available:true},sensitivity:'S1',created_at:'',updated_at:''
});
const all=Array.from({length:123},(_,i)=>row(i+1));
const part=(n:number):ActionPage=>({total:123,items:all.slice(n,n+50),has_more:n<100,next_cursor:n<100?'more-'+n:null});
const pins=new Map([[all[0].id,all[0]]]);
const first=mergeQueue(part(0),'',null,boundary,pins);
const second=mergeQueue(part(50),'',first,boundary,pins);
test('three pages preserve order without changing the pinned revision or old pages',()=>{
 const final=mergeQueue(part(100),'',second,boundary,pins);
 assert.deepEqual(final.items,all);
 assert.equal(first.items.length,50);assert.equal(first.visited.size,1);
 assert.equal(final.next,null);assert.equal(final.visited.size,2);
 assert.ok(pins.get(all[0].id)===all[0]);
 assert.throws(()=>mergeQueue(part(100),'',final,boundary,pins),QueueChanged);
});
test('query and workspace cannot be changed on the next page',()=>{
 assert.throws(()=>mergeQueue(part(50),'new',first,boundary,pins),QueueChanged);
 assert.throws(()=>mergeQueue(part(50),'',first,{...boundary,scope:'there'},pins),QueueChanged);
});
for(const [name,over] of Object.entries({
 'changed total':{total:121},'empty page':{items:[]},'missing last item':{items:all.slice(50,99)},
 'duplicate within page':{items:[all[52],...all.slice(51,100)]},'duplicate across pages':{items:[all[0],...all.slice(51,100)]},
 'cursor cycle':{next_cursor:'more-0'},'missing cursor':{next_cursor:null},'bad cursor':{next_cursor:'a + b'},
 'oversize cursor':{next_cursor:'x'.repeat(1601)},'contradictory more flag':{has_more:false},
 'non-integer total':{total:123.1},'negative total':{total:-1}
})){
 test('reject '+name,()=>assert.throws(()=>mergeQueue({...part(50),...over},'',first,boundary,pins),QueueChanged));
}
for(const [name,over] of Object.entries({
 'other owner':{created_by:'guest'},'other workspace':{workspace_id:'there'},'changed version':{row_version:2},
 'renamed':{title:'不同标题'},'visibility changed':{visibility:'WORKSPACE_MEMBERS'},'content changed':{content:'别的内容'}
})){
 test('new search cannot repin '+name,()=>{
  const item={...all[0],...over} as ActionRecord;
  assert.throws(()=>mergeQueue({total:1,items:[item],has_more:false,next_cursor:null},'合成',null,boundary,pins),QueueChanged);
 });
}
for(const [name,change] of Object.entries({
 'repeat':{device_context:'repeat:WEEKDAYS'},'already focused':{today_focus_date:'2026-12-18'},
 'has a reminder':{reminder_at:'2026-12-15T16:00:00Z',reminder_local:'2026-12-16T00:00:00',reminder_timezone:'Asia/Shanghai'},
 'has a deadline':{due_kind:'DATE_ONLY',due_date:'2026-12-18',due_timezone:'Asia/Shanghai'},
 'has a chase':{follow_up_kind:'DATE_ONLY',follow_up_date:'2026-12-18',follow_up_timezone:'Asia/Shanghai'},
 'planned':{planned_start_at:'2026-12-15T16:00:00Z',planned_local:'2026-12-16T00:00:00',planned_timezone:'Asia/Shanghai'},
 'overdue':{overdue:true},'waiting':{state:'WAITING'},'submitted':{state:'SUBMITTED'},'finished':{state:'DONE'},
 'damaged':{due_local:'2026-12-18T13:00:00'},'missing state':{state:undefined}
})){
 test('do not offer to schedule a row that is '+name,()=>{
  assert.equal(unscheduled({...all[0],data:{...all[0].data,...change}} as ActionRecord,boundary),false);
 });
}
test('a report-back alone does not make a task scheduled',()=>{
 const item={...all[0],data:{...all[0].data,report_back_at:'2026-12-15T05:00:00Z',
   report_back_local:'2026-12-15T13:00:00',report_back_timezone:'Asia/Shanghai'}};
 assert.equal(unscheduled(item,boundary,true),true);
});
test('a teammate is visible and never editable',()=>{
 const other={...all[0],created_by:'guest'};
 assert.ok(!unscheduled(other,boundary));
 const guest={...other,visibility:'WORKSPACE_MEMBERS' as const};
 assert.ok(unscheduled(guest,boundary));assert.ok(!unscheduled(guest,boundary,true));
 assert.ok(!unscheduled({...guest,workspace_id:'unknown'},boundary));
 assert.ok(!unscheduled({...guest,id:'../wrong'},boundary));
});
