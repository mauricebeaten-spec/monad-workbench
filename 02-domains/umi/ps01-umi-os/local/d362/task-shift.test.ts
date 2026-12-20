import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DateTime} from 'luxon';
import type {ActionData,ActionRecord} from '../../packages/contracts/p02';
import {confirmsSchedule,matchesTask} from '../../apps/web/src/task-schedule';
import {taskDeferInput} from '../../apps/web/src/task-shift';

const cn='Asia/Shanghai',la='America/Los_Angeles';
const day='2026-12-17',next='2026-12-18',now=Date.parse(day+'T12:00:00+08:00');
const local=(wall:string,zone:string):ActionData=>({due_kind:'DATE_TIME',due_date:null,due_timezone:zone,
  due_local:wall,due_at:DateTime.fromISO(wall,{zone}).toUTC().toISO()});
const due=(date:string):ActionData=>({due_kind:'DATE_ONLY',due_date:date,due_timezone:cn,due_at:null,due_local:null});
const task=(data:ActionData):ActionRecord=>({id:'short-test-id',record_kind:'TASK',workspace_id:'scope',
  created_by:'one',visibility:'OWNER_ONLY',row_version:7,title:'核对时刻',content:'',created_at:'',updated_at:'',sensitivity:'S1',source:{kind:'MANUAL',available:true},
  data:{due_kind:null,due_date:null,due_at:null,follow_up_kind:null,follow_up_date:null,follow_up_at:null,planned_start_at:null,reminder_at:null,report_back_at:null,task_kind:'STANDARD',state:'READY',is_commitment:false,device_context:'',overdue:true,...data}});
const shift=(record:ActionRecord,target=next,zone=cn,settle=false,at=now)=>
  taskDeferInput(record,target,zone,settle,at);
const chase=task({state:'WAITING',...local('2027-02-08T01:30:00',la),
 follow_up_kind:'DATE_ONLY',follow_up_date:'2026-12-15',follow_up_timezone:cn,
 device_context:'repeat:DAILY:UNTIL:2026-12-16\n原备注'});
const clock=task(local('2026-12-16T21:00:00',la));
const moved=task({...local('2026-12-17T21:00:00',la),overdue:false});
moved.row_version++;

for(const [name,zone,origin,wall,goal,want,stamp] of [
 ['Shanghai to LA',cn,la,'2026-12-16T21:00:00',next,'2026-12-17T21:00:00',now],
 ['LA to Shanghai',la,cn,'2026-12-17T03:15:00',next,'2026-12-19T03:15:00',now],
 ['daylight saving shifted midnight',cn,la,'2026-03-06T08:30:00','2026-03-09','2026-03-09T08:30:00',Date.parse('2026-03-08T12:00+08:00')],
 ['two-day calendar difference','Pacific/Kiritimati','Pacific/Pago_Pago','2026-12-15T23:25:00',next,'2026-12-16T23:25:00',now],
 ['leap day midnight',cn,cn,'2028-02-28T00:00:00','2028-02-29','2028-02-29T00:00:00',now],
] as const)for(const settle of [true,false]){
 test(name+' settle='+settle,()=>{
   const patch=shift(task(local(wall,origin)),goal,zone,settle,stamp)!;
   assert.equal(patch.base_version,7);
   assert.equal(patch.data.due_local,want);
   assert.equal(DateTime.fromISO(want,{zone:origin}).setZone(zone).toISODate(),goal);
   assert.equal(patch.data.due_timezone,origin);
   assert.ok(!Object.hasOwn(patch.data,'due_at'));
 });
}
test('keep a future primary in its business day',()=>{
 assert.throws(()=>shift(task(local('2026-12-18T21:00:00',la))),/更晚/);
});
test('wait only moves the chase, even after the end of a repeat',()=>{
 const {data}=shift(chase)!;
 assert.equal(data.follow_up_date,next);
 assert.ok(Object.keys(data).every(k=>k.startsWith('follow_up_')));
});
test('a date-only chase today cannot make an expired repeat current',()=>{
 assert.throws(()=>shift(chase,day,cn,true),/重复/);
});
test('a real future time today remains valid on that expired repeat',()=>{
 const r=task({...chase.data,follow_up_kind:'DATE_TIME',follow_up_date:null,
  follow_up_local:'2026-12-15T18:00:00',follow_up_at:'2026-12-15T10:00:00Z'});
 assert.equal(shift(r,day,cn,true)?.data.follow_up_local,day+'T18:00:00');
});
test('settling today cannot keep an already passed clock time',()=>{
 const d=shift(task(local('2026-12-15T09:30:00',cn)),day,cn,true)!.data;
 assert.equal(d.due_kind,'DATE_ONLY');assert.equal(d.due_date,day);
 assert.equal(d.due_local,null);
});
test('the repeat limit follows the requested business day, preserving the device note',()=>{
 const original=task({...clock.data,device_context:'repeat:WEEKLY:4:UNTIL:2026-12-17\n设备'});
 assert.equal(shift(original)!.data.device_context,'repeat:WEEKLY:4:UNTIL:2026-12-18\n设备');
});
test('calendar skip, spring gap and fall fold require user resolution',()=>{
 for(const [zone,stamp,goal] of [['Pacific/Apia','2011-12-28T15:00:00','2011-12-30'],
    [la,'2026-03-06T02:45:00','2026-03-08'],[la,'2026-10-31T01:15:00','2026-11-01']]){
   assert.throws(()=>shift(task(local(stamp,zone)),goal,zone));
 }
});
test('a resolved existing fold stays exactly as stored when moving the chase',()=>{
 const old=task({...chase.data,...local('2026-11-01T01:30:00',la),due_at:'2026-11-01T09:30:00Z'});
 const patch=shift(old)!;
 assert.ok(!Object.hasOwn(patch.data,'due_local'));
 const saved={...old,row_version:8,data:{...old.data,...patch.data,overdue:false}};
 assert.equal(confirmsSchedule(saved,old,'one',patch),true);
 assert.equal(confirmsSchedule({...saved,data:{...saved.data,due_at:'2026-11-01T08:30:00Z'}},old,'one',patch),false);
});
for(const [name,invalid] of Object.entries({
 'missing instant':{due_at:null},'unknown offset':{due_at:'2026-12-17T05:00:00'},
 'corrupt instant':{due_at:'2026-12-17T05:00:01Z'},'conflict with date':{due_date:day},
 'invalid zone':{due_timezone:'local'},'missing local':{due_local:null},'orphan local':{due_kind:null},
 'unknown zone':{due_timezone:'Bad/Zone'},'broken reminder':{reminder_at:'invalid'},
 'date with time':{due_kind:'DATE_ONLY',due_date:day}
})){
 test('reject damaged original '+name,()=>{
  assert.throws(()=>shift(task({...clock.data,...invalid} as ActionData)));
 });
}
test('an unchanged overdue row must never be counted as a success',()=>{
 assert.throws(()=>shift(task(due(day)),day,cn,true));
 assert.equal(shift(task({...due(day),overdue:false}),day,cn,true),null);
});
test('a positive receipt needs the correct account, revision and complete schedule',()=>{
 const patch=shift(clock)!;
 assert.ok(matchesTask(clock,clock,'one'));
 assert.equal(confirmsSchedule(moved,clock,'one',patch),true);
 assert.equal(confirmsSchedule(moved,clock,'two',patch),false);
 assert.equal(confirmsSchedule({...moved,row_version:9},clock,'one',patch),false);
});
for(const [name,change] of Object.entries({
 'wrong instant':{due_at:'2026-12-18T05:03:00.000Z'},'missing instant':{due_at:null},
 'extra precision':{due_date:next},'new followup':{follow_up_kind:'DATE_ONLY',follow_up_date:day},
 'lost zone':{due_timezone:undefined},'still overdue':{overdue:true},'no projection':{overdue:undefined},
 'different state':{state:'WAITING'},'changed time':{due_local:next+'T16:15:00'},'unexpected reminder':{reminder_local:day+'T12:42:00'},
 'device changed':{device_context:'repeat:DAILY'},'commitment changed':{is_commitment:true}
})){
 test('reject receipt with '+name,()=>{
  assert.equal(confirmsSchedule({...moved,data:{...moved.data,...change} as ActionData},clock,'one',shift(clock)!),false);
 });
}

test('a later finite deadline would hide a moved follow-up from the target list',()=>{
 for(const state of ['INBOX','READY','IN_PROGRESS'] as const){
  const late=task({...due('2026-12-20'),state,device_context:'repeat:DAILY:UNTIL:2026-12-31',
    follow_up_kind:'DATE_ONLY',follow_up_date:'2026-12-16',follow_up_timezone:cn});
  assert.throws(()=>shift(late,day,cn,true),/目标日不会显示/);
  assert.throws(()=>shift(late),/目标日不会显示/);
  const plain=task({...late.data,device_context:''});
  assert.equal(shift(plain,day,cn,true)?.data.follow_up_date,day);
  assert.equal(shift(plain,day,cn,true)?.data.due_date,undefined);
 }
});

test('a truncated body is not a safe source for a PATCH',()=>{
 for(const key of ['due_kind','due_date','due_at','follow_up_kind','follow_up_date','follow_up_at',
     'planned_start_at','reminder_at','report_back_at','overdue','device_context'] as const){
  const damaged={...chase,data:{...chase.data}};
  delete damaged.data[key];
  assert.equal(matchesTask(damaged,chase,'one'),false);
 }
 assert.equal(matchesTask(chase,{...chase,state:'READY'},'one'),false);
});

test('a later follow-up without a deadline does not hide a moved plan',()=>{
 const plan=task({device_context:'repeat:DAILY:UNTIL:2026-12-31',
   follow_up_kind:'DATE_ONLY',follow_up_date:'2026-12-20',follow_up_timezone:cn,
   planned_local:day+'T15:00:00',planned_timezone:cn,planned_start_at:day+'T07:00:00Z'});
 const patch=shift(plan)!;
 assert.deepEqual(patch.data,{planned_local:next+'T15:00:00',planned_timezone:cn});
 const ending=task({...plan.data,device_context:'repeat:DAILY:UNTIL:2026-12-17'});
 const late=shift(ending)!;
 assert.deepEqual(late.data,{...patch.data,device_context:'repeat:DAILY:UNTIL:'+next});
});
