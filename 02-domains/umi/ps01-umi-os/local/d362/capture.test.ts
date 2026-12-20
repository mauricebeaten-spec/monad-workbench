import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CaptureWindow, directInput, linesForReview, checkItems, matchAction, matchSmallReceipt} from '../../apps/web/src/capture-session';

const actor=crypto.randomUUID(), a=crypto.randomUUID(), b=crypto.randomUUID();
const day='2026-12-16',zone='Asia/Shanghai';
const input=directInput(' 合成事项 ',a,day,zone);

test('every window, surface and exact scope has independent memory',()=>{
 const book=new CaptureWindow(),page=book.at('quick','');
 assert.equal(book.dirty(),false);
 const seen:boolean[]=[];
 const stop=book.listen(()=>seen.push(book.dirty()));
 page.edit('合成事项',a);
 page.edit('合成事项二',a);
 assert.equal(book.at('quick','').get().text,'合成事项二');
 assert(book.resume(''));assert(!book.resume(a));
 assert.equal(book.at('quick',a).get().text,'');
 assert.equal(book.at('today','').get().text,'');
 assert.equal(new CaptureWindow().at('quick','').get().text,'');
 assert.deepEqual(seen,[true]);stop();
 page.edit('',a);
 assert(!book.dirty());
});

test('changing the target alone during a save keeps the new draft',()=>{
 const book=new CaptureWindow(),p=book.at('quick','');
 p.edit('合成事项',a);
 const first=p.claim(input)!;
 p.edit('合成事项',b);
 assert.equal(p.accept(first),false);
 assert.equal(p.get().text,'合成事项');assert.equal(p.get().place,b);
 assert.equal(p.get().direct,undefined);
});
test('even editing back to the same text cannot erase new typing',()=>{
 const p=new CaptureWindow().at('today',a);
 p.edit('合成事项',a);
 const first=p.claim(input)!;
 p.edit('别的',a);p.edit('合成事项',a);
 assert(!p.accept(first));assert.equal(p.get().text,'合成事项');
});
test('same body retry is locked across surfaces and keeps the same key after uncertain outcomes',()=>{
 const book=new CaptureWindow(),p=book.at('today',''),q=book.at('quick',a);
 p.edit('合成事项',a);q.edit('合成事项',a);
 const first=p.claim(input)!;
 assert.throws(()=>p.claim(input));assert.throws(()=>q.claim(input));
 p.uncertain(first);assert(!p.get().direct?.busy);
 assert.throws(()=>p.claim(directInput('合成事项',b,day,zone)));
 assert.throws(()=>q.claim(input));
 const next=p.claim(input)!;
 assert.equal(first.key,next.key);assert(!p.accept(first));assert(p.get().direct?.busy);
 assert(p.accept(next));assert.equal(p.get().text,'');
 assert.notEqual(q.claim(input)!.key,next.key);
});
test('unknown response to an older version keeps the newer version and the exact old receipt request',()=>{
 const book=new CaptureWindow(),p=book.at('today','');
 p.edit('合成事项',a);const first=p.claim(input)!;
 p.edit('下一件',b);p.uncertain(first);
 const next=p.claim(p.get().direct!.input)!;
 assert.equal(next.key,first.key);assert.deepEqual(next.input,input);
 assert(!p.accept(next));assert(!p.get().direct);assert.equal(p.get().text,'下一件');
});
test('an explicit reconciliation cannot withdraw in-flight operations',()=>{
 const book=new CaptureWindow(),p=book.at('today','');
 p.edit('合成事项',a);const first=p.claim(input)!;
 p.reconcile();assert(p.get().direct);
 p.uncertain(first);p.reconcile();
 assert(!p.get().direct);assert(!book.dirty());
});
test('retiring a window destroys its references, ignoring delayed writers',()=>{
 const book=new CaptureWindow(),p=book.at('today','');
 p.edit('合成事项',a);const first=p.claim(input)!;
 book.retire();p.uncertain(first);p.edit('迟到',a);
 assert(!p.accept(first));assert.equal(p.get().text,'');assert(!p.get().direct);
 assert.throws(()=>p.claim(input));assert(!book.dirty());
});

test('local splitting takes every nonempty line literally without inferring schedules or recurrence',()=>{
 const result=linesForReview('   每周一复盘 \r\n\r\n明天回电；再约时间\n',b,day);
 assert.deepEqual(result,['每周一复盘','明天回电；再约时间'].map(title=>({kind:'TASK',title,workspace_id:b,due_date:day})));
 assert.equal(linesForReview(Array(8).fill(0).map((_,i)=>String(i)).join('\n'),a,day).length,8);
});
for(const [i,text] of ['  \n唯一一项','核对  \n 核对','核对\n'+('字'.repeat(241)),Array(9).fill(0).map((_,i)=>String(i)).join('\n'),'甲\n乙\t丙','甲\n乙\u0000丙'].entries()){
 test('splitting fails as a whole for unsafe input '+i,()=>assert.throws(()=>linesForReview(text,a,day)));
}
const candidate={kind:'TASK',workspace_id:a,title:'合成事项',due_date:day,time_hm:null};
test('triage only accepts the expected scope and never accepts control fields',()=>{
 assert.deepEqual(checkItems([candidate],a,[a,b]),[candidate]);
 for(const patch of [{workspace_id:b},{attempted:true},{taskId:actor},{kind:'SYSTEM'},{title:''},{key:a},{due_date:'2026-02-29'},{time_hm:'25:15'},{title:'x\u0000'}]){
  assert.throws(()=>checkItems([{...candidate,...patch}],a,[a,b]));
 }
 for(const invalid of [[],null,{},[null],Array(9).fill(candidate)])assert.throws(()=>checkItems(invalid,'',[a,b]));
});

const body=input.body;
const receipt={id:crypto.randomUUID(),row_version:1,record_kind:'TASK',created_by:actor,workspace_id:a,title:body.title,content:'',visibility:body.visibility,data:body.data};
test('a changed record, different actor, different date or empty body does not acknowledge the direct request',()=>{
 assert.equal(matchAction(receipt,actor,a,body),receipt.id);
 for(const patch of [{id:5},{row_version:0},{trashed_at:day},{row_version:'1'},{workspace_id:b},{created_by:b},{record_kind:'NOTE'},{visibility:'SHARED'},{title:'迟到'},{content:'迟到'},{data:{...body.data,due_date:'2026-12-20'}},{data:null}]){
  assert.throws(()=>matchAction({...receipt,...patch},actor,a,body));
 }
 for(const bad of [undefined,null,{},true])assert.throws(()=>matchAction(bad,actor,a,body));
});
test('minimal reminder reply is not a free-form ok',()=>{
 assert.equal(matchSmallReceipt({id:a,row_version:1}),a);
 for(const bad of [undefined,null,{},true,{ok:true},{id:a},{id:'1',row_version:1},{id:a,row_version:1.2}])assert.throws(()=>matchSmallReceipt(bad));
});

import {captureResponse} from '../../apps/api/src/capture-response';
import {unpackReceipt} from '../../packages/contracts/capture-receipt';
const dispatch={actor,path:'/api/v1/reminders',key:crypto.randomUUID(),nonce:crypto.randomUUID()};
const request={method:'POST',url:dispatch.path,routeOptions:{url:dispatch.path},headers:{
 'x-mwb-capture':dispatch.nonce,'idempotency-key':dispatch.key
}};
test('successful replies are bound to actor, operation, attempt, path and response body',async()=>{
 const value={id:a,row_version:1},packet=captureResponse(request,actor,201,value);
 const wire=JSON.parse(JSON.stringify(packet));
 assert.deepEqual(await unpackReceipt(dispatch,wire),value);
 for(const change of [{actor:b},{path:'/api/v1/actions'},{key:b},{nonce:b}]){
  await assert.rejects(unpackReceipt({...dispatch,...change},wire));
 }
 for(const bad of [undefined,{},true,[],value,{...wire,value:{...value,id:b}}])await assert.rejects(unpackReceipt(dispatch,bad));
});
test('unrelated protocols, errors and missing actors are never decorated',()=>{
 for(const patch of [{method:'GET'},{headers:{}},{routeOptions:{url:'/api/v1/me'}},{headers:{...request.headers,'idempotency-key':'bad'}}]){
  assert.equal(captureResponse({...request,...patch},actor,200,receipt),receipt);
 }
 assert.equal(captureResponse(request,actor,409,receipt),receipt);
 assert.equal(captureResponse(request,undefined,200,receipt),receipt);
});
import {matchLearning,matchRule,type Review} from '../../apps/web/src/capture-session';
function batch(title='合成事项'):Review{
 return {kind:'lines',stamp:1,original:title,zone,done:0,rows:[{kind:'TASK',title,workspace_id:a,due_date:day,
   key:crypto.randomUUID(),ruleKey:crypto.randomUUID()}]};
}
test('review lock survives unmount and rejects abandoned owners',()=>{
 const book=new CaptureWindow(),p=book.at('quick','');
 p.edit('合成事项',a);
 let r=batch();p.begin(r);const old=p.claimReview(r);
 const again=book.at('quick','');
 const next=again.get().review!;assert.equal(next.saving,old);
 assert.throws(()=>again.claimReview(next));assert(!again.finishReview(next,true));
 p.change(old,x=>({...x,done:1}));p.release(old);
 assert.equal(p.get().review?.done,1);
 const current=p.get().review!;
 p.finishReview(current,false);
 r=batch('另一批');again.begin(r);const active=again.claimReview(r);
 p.change(old,r=>({...r,done:9}));p.release(old);assert(!p.finishReview(old,true));
 assert.equal(again.get().review?.done,0);assert.equal(again.get().review?.saving,active);
 assert(again.finishReview(active,true));
});
test('duplicate items and competing submissions require reconciliation',()=>{
 const book=new CaptureWindow(),p=book.at('quick',''),q=book.at('today','');
 p.edit('合成事项',a);q.edit('合成事项',a);
 const r=batch();r.rows.push(...batch().rows);
 p.begin(r);assert.throws(()=>p.claimReview(r));p.finishReview(r,false);
 const next=batch();p.begin(next);
 const owner=p.claimReview(next);assert.throws(()=>q.claim(input));
 p.change(owner,r=>({...r,rows:r.rows.map(row=>({...row,attempted:true}))}));p.release(owner);
 assert.throws(()=>q.claim(input));p.finishReview(p.get().review!,false);
 const direct=q.claim(input);q.uncertain(direct);
 const due=batch();p.begin(due);assert.throws(()=>p.claimReview(due));
});
test('a valid envelope does not confirm a rule linked to another task',()=>{
 const taskKey=crypto.randomUUID(),key=crypto.randomUUID(),instant='2026-12-16T08:00:00.000Z';
 const value={id:crypto.randomUUID(),row_version:1,user_id:actor,workspace_id:a,source_id:b,task_key:taskKey,operation_key:key,
   offset_minutes:0,importance:'NORMAL',enabled:true,timezone:zone,anchor:'ABSOLUTE',absolute_at:instant};
 const check=(r:unknown)=>matchRule(r,actor,a,b,taskKey,key,instant,zone);
 assert.equal(check(value),value.id);
 for(const patch of [{source_id:a},{workspace_id:b},{enabled:false},{completed_at:instant},{operation_key:b},{user_id:b},
   {absolute_at:'2026-12-16T07:00:00Z'},{absolute_at:'2026-12-16T16:00:00'},{anchor:'DEADLINE'},{timezone:'UTC'}]){
  assert.throws(()=>check({...value,...patch}));
 }
 assert.throws(()=>check({id:a,row_version:1}));
});
test('both wall clock and instant are required for time-of-day tasks',()=>{
 const due_local='2026-12-16T16:00:00',stamp='2026-12-16T08:00:00.000Z';
 const expected={...body,data:{state:'READY',due_kind:'DATE_TIME',due_local,due_timezone:zone,reminder_local:due_local,reminder_timezone:zone}};
 const data={...expected.data,due_at:stamp,reminder_at:stamp};
 const check=(patch:object)=>matchAction({...receipt,data:{...data,...patch}},actor,a,expected);
 assert.equal(check({}),receipt.id);
 for(const patch of [{due_local:null},{due_at:null},{reminder_local:'2026-12-16T08:00:00'},{reminder_at:'2026-12-16T08:01:00Z'}])assert.throws(()=>check(patch));
});
test('learning confirmation requires original content and actor',()=>{
 const data={title:'合成知识',kind:'LEARNING',visibility:'OWNER_ONLY',version_id:b,ability_state:'SEEN',
   learning_type:'SKILL',sections:[{text:'合成测试',content_origin:'PERSONAL_UNDERSTANDING'}]};
 const row={id:crypto.randomUUID(),row_version:1,workspace_id:a,owner_id:actor,data,projection_schema:'learning.v1'};
 const check=(o:object)=>matchLearning(o,actor,a,'合成知识','合成测试');
 assert.equal(check(row),row.id);
 assert.throws(()=>check({...row,owner_id:b}));
 assert.throws(()=>check({...row,data:{...data,sections:[{...data.sections[0],text:'其他'}]}}));
});

import {subject,duplicateItems} from '../../apps/web/src/capture-session';

test('the same kind and title cannot be resubmitted from a different scope while manual confirmation is pending',()=>{
 const book=new CaptureWindow(),wide=book.at('quick',''),narrow=book.at('quick',a);
 const draft={space:a,kind:'TASK' as const,title:body.title,data:{...body.data},content:'合成补充',visibility:'OWNER_ONLY' as const};
 const ticket={draft,key:crypto.randomUUID(),stamp:0,signature:JSON.stringify(draft),subject:subject(a,'TASK',body.title)};
 assert(wide.manual(ticket));
 assert(!narrow.manual({...ticket,key:crypto.randomUUID()}));
 assert(!wide.manual({...ticket,key:b}));
 assert(!wide.manual({...ticket,signature:'changed'}));
 narrow.edit(body.title,a);assert.throws(()=>narrow.claim(input));
 wide.finishManual('mismatch');assert(!narrow.manual(ticket));
 wide.cancelManual(ticket.key);assert(narrow.manual({...ticket,stamp:1}));
 narrow.finishManual(ticket.key);assert(!book.dirty());
});

test('receipts cannot add a commitment, feedback request, schedule, reminder, project, or decision',()=>{
 for(const extra of [{is_commitment:true},{commitment_direction:'I_PROMISED'},{require_feedback:true},
   {project_id:a},{needs_decision:true},{task_kind:'BOSS_ASSIGNMENT'},{device_context:'隔离条件'},
   {planned_start_at:'2026-12-16T08:00:00Z'},{reminder_at:'2026-12-16T08:00:00Z'},
   {priority:2},{due_at:'2026-12-16T08:00:00Z'},{follow_up_kind:'DATE_ONLY'}]){
   assert.throws(()=>matchAction({...receipt,data:{...receipt.data,...extra}},actor,a,body));
 }
 assert.throws(()=>matchAction({...receipt,quarantined_at:day},actor,a,body));
 const requested={...body,data:{...body.data,project_id:b,priority:2,estimated_minutes:35,planned_duration_minutes:60,
   follow_up_kind:'DATE_ONLY',follow_up_date:day,follow_up_timezone:zone}};
 const check=(patch:object)=>matchAction({...receipt,data:{...requested.data,...patch}},actor,a,requested);
 assert.equal(check({}),receipt.id);
 for(const patch of [{estimated_minutes:30},{priority:0},{follow_up_date:'2026-12-17'},{project_id:a},{planned_duration_minutes:61}])assert.throws(()=>check(patch));
});

test('a repeated wall time must confirm the explicitly chosen offset, never the device zone',()=>{
 const data={state:'READY',due_kind:'DATE_TIME',due_local:'2026-11-01T01:30:00',due_timezone:'America/New_York'};
 const check=(due_at:string,ambiguity?:string)=>matchAction({...receipt,data:{...data,due_at}},actor,a,{...body,data:{...data,ambiguity}});
 const first='2026-11-01T05:30:00Z',last='2026-11-01T06:30:00Z';
 assert.equal(check(first,'EARLIER'),receipt.id);assert.equal(check(last,'LATER'),receipt.id);
 assert.throws(()=>check(last,'EARLIER'));assert.throws(()=>check(first,'LATER'));assert.throws(()=>check(first));
 assert.throws(()=>check('2026-11-01T13:30:00','EARLIER'));
 const gap={...data,due_local:'2026-03-08T02:30:00'};
 assert.throws(()=>matchAction({...receipt,data:{...gap,due_at:'2026-03-08T07:30:00Z'}},actor,a,{...body,data:gap}));
});

test('dedupe uses only actual writable values after changing kind',()=>{
 for(const kind of ['NOTE','LEARNING'] as const){
  const first={...batch().rows[0],kind,content:'',time_hm:'12:00',counterparty_label:'合成测试'};
  const other={...batch().rows[0],kind,content:first.title,due_date:null};
  assert(duplicateItems([first,other],zone));
  assert(!duplicateItems([first,{...other,workspace_id:b}],zone));
  assert(!duplicateItems([first,{...other,content:'另一段正文'}],zone));
 }
});

test('a partially completed batch cannot recreate a finished row',()=>{
 const p=new CaptureWindow().at('quick','');
 p.edit('合成多行',a);
 const first=batch(),row=first.rows[0];
 first.rows.push(batch('请修改').rows[0]);
 p.begin(first);const token=p.claimReview(first);
 p.completeRow('not owner',row);assert.equal(p.get().review?.done,0);
 p.completeRow(token,row);p.completeRow(token,row);p.release(token);
 const next=p.get().review!;assert.equal(next.done,1);assert.equal(next.rows.length,1);
 p.change(next,r=>({...r,rows:[{...r.rows[0],title:row.title}]}));
 const changed=p.get().review!;
 assert.throws(()=>p.claimReview(changed));
 p.change(changed,r=>({...r,rows:[{...r.rows[0],title:'已经修正'}]}));
 const renewed=p.claimReview(p.get().review!);p.completeRow(renewed,p.get().review!.rows[0]);
 assert.equal(p.get().review?.done,2);assert(p.finishReview(renewed,true));assert(!p.dirty());
});

test('invalid opt-ins leave the legacy reply unchanged',()=>{
 for(const field of ['idempotency-key','x-mwb-capture']){
  for(const invalid of [a.slice(0,32),['unparsed'],'aaaaaaaa-aaaa-1aaa-9aaa-aaaaaaaaaaaa','00000000-0000-4000-0000-000000000000']){
   const headers={...request.headers,[field]:invalid};
   assert.equal(captureResponse({...request,headers},actor,200,receipt),receipt);
  }
 }
});

test('an inline project handoff receipt cannot be reused for a different project or attempt',async()=>{
 const path='/api/v1/actions/'+a+'/handoffs';
 const target={...request,url:path,routeOptions:{url:'/api/v1/actions/:id/handoffs'}};
 const entry={id:a,row_version:2,handoffs:[{project_id:a,next_step_text:'合成节点'}]};
 const wire=JSON.parse(JSON.stringify(captureResponse(target,actor,200,entry)));
 assert.deepEqual(await unpackReceipt({...dispatch,path},wire),entry);
 for(const other of [{path:'/api/v1/actions/'+b+'/handoffs'},{nonce:crypto.randomUUID()},{actor:b}])
  await assert.rejects(unpackReceipt({...dispatch,path,...other},wire));
 for(const patch of [{method:'GET'},{method:'PATCH'},{headers:{}},{routeOptions:{url:'/api/v1/actions/:id/handoffs/:handoff'}}]){
  assert.equal(captureResponse({...target,...patch},actor,200,entry),entry);
 }
});
test('nested board drafts are independent from the daily input. Scope and retirement bound their lifetime',()=>{
 const book=new CaptureWindow(),page=book.at('today',''),board=page.board;
 assert.equal(book.dirty(),false);
 board.handoff(a,{text:'续接',version:2,task:true});
 board.split(b,'拆待办');
 board.update({previewDraft:{title:'预览',date:'2026-12-18',space:a,time:'11:15'}});
 assert.equal(book.dirty(),true);
 assert.equal(book.resume(''),false);
 page.edit('输入',a);page.edit('',a);
 assert.equal(book.dirty(),true);
 assert.equal(book.at('today',a).board.dirty(),false);
 assert.equal(book.at('quick','').board.dirty(),false);
 assert.equal(book.at('today','').board.get().handoffs.get(a)?.task,true);
 board.split(b);board.handoff(a);board.update({previewDraft:null});
 assert.equal(book.dirty(),false);
 board.split(a,'不留');
 book.retire();board.split(b,'迟到');
 assert.equal(board.get().splits.size,0);
 assert.equal(book.dirty(),false);
 assert.equal(book.at('today','').board.dirty(),false);
});

test('different scopes can retry the same board write without losing the original key',async()=>{
 const book=new CaptureWindow(),writes=book.boardWrites;
 const sent:string[]=[];
 const ok=async(key:string)=>{sent.push(key);};
 const lost=async(key:string)=>{await ok(key);throw Error('LOST');};
 await assert.rejects(writes.run('first','',day,zone,lost),/LOST/);
 await writes.run('first',a,day,zone,ok);
 await writes.run('first','',day,zone,ok);
 assert.equal(sent.length,3);
 assert.equal(new Set(sent).size,1);
 await writes.run('first','',day,zone,ok);
 assert.notEqual(sent[3],sent[0]);
});
test('repeated clicks, grants, late confirmations and midnight are independent',async()=>{
 const book=new CaptureWindow(),writes=book.boardWrites,keys:string[]=[];
 let release!:()=>void;
 const held=new Promise<void>(done=>{release=done;});
 const send=async(key:string)=>{keys.push(key);};
 const first=writes.run('one','',day,zone,async k=>{keys.push(k);await held;});
 await assert.rejects(writes.run('one',a,day,zone,send),/正在保存/);
 release();await first;
 await assert.rejects(writes.run('one',a,'2026-12-17',zone,send),/上次提交日期/);
 await assert.rejects(writes.run('one',a,day,'UTC',send),/上次提交日期/);
 await assert.rejects(writes.run('one',a,day,zone,send,crypto.randomUUID()),/已结束/);
 assert.equal(keys.length,1);
 await writes.run('one',a,day,zone,send,keys[0]);
 assert.equal(keys[0],keys[1]);
 await assert.rejects(writes.run('one',a,day,zone,send,keys[0]),/已结束/);
 book.retire();
 await assert.rejects(writes.run('one',a,day,zone,send),/已结束/);
 assert.equal(keys.length,2);
});

for(const moment of ['before','after']){
 test('a dismissed sibling releases only its claim '+moment+' confirmation',async()=>{
   const {boardWrites:w}=new CaptureWindow(),seen:string[]=[];
   let release!:()=>void;
   const held=new Promise<void>(r=>{release=r;});
   const send=async(key:string)=>{seen.push(key);};
   const start=w.run('one','',day,zone,async k=>{await send(k);await held;},undefined,'split');
   await assert.rejects(w.run('one',a,day,zone,send,undefined,'split'),/正在保存/);
   w.release(a,'another');
   if(moment==='before')w.release(a,'split');
   release();await start;
   if(moment==='after')w.release(a,'split');
   await w.run('one','',day,zone,send,undefined,'split');
   assert.equal(seen.length,2);
   assert.notEqual(seen[0],seen[1]);
 });
}
test('cancelling a lost write releases its editor but cannot erase the only recovery token',async()=>{
 const {boardWrites:w}=new CaptureWindow(),seen:string[]=[];
 await assert.rejects(w.run('one',a,day,zone,async key=>{seen.push(key);throw Error('LOST');},undefined,'split'),/LOST/);
 w.release(a,'split');
 await w.run('one','',day,zone,async key=>{seen.push(key);},undefined,'split');
 await w.run('one','',day,zone,async key=>{seen.push(key);},undefined,'split');
 assert.equal(seen.length,3);
 assert.equal(seen[0],seen[1]);
 assert.notEqual(seen[0],seen[2]);
});

import {matchHandoff} from '../../apps/web/src/capture-session';
for(const sep of [' ','😀']){
 test('a split title at the UTF16 boundary keeps the complete handoff '+sep,()=>{
  const prefix='甲'.repeat(239),next=prefix+sep+'乙';
  const body={base_version:1,next_step_text:next,create_task:true,source_refs:[],task_date:day,task_timezone:zone};
  const value={id:a,workspace_id:b,created_by:actor,record_kind:'PROJECT',row_version:2,
   handoffs:[{project_id:a,next_step_text:next}],handoff_task_id:b,tasks:[{
    id:b,row_version:1,workspace_id:b,created_by:actor,record_kind:'TASK',title:prefix,content:next,
    visibility:'OWNER_ONLY',data:{project_id:a,state:'READY',due_kind:'DATE_ONLY',due_date:day,due_timezone:zone}
   }]};
  assert.equal(matchHandoff(value as unknown as Parameters<typeof matchHandoff>[0],actor,b,a,body),a);
  value.tasks[0].content=prefix;
  assert.throws(()=>matchHandoff(value as unknown as Parameters<typeof matchHandoff>[0],actor,b,a,body));
 });
}
