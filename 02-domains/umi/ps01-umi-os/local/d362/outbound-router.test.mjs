import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {createOutboundRouter} from './outbound-router.mjs';

function board(overrides={}){
  const replies=[],sent=[];
  const router=createOutboundRouter({
    enabled:()=>true,allowSender:async()=>true,
    dispatch:async(...args)=>{sent.push(args[0]);return {sent:true};},
    answer:m=>replies.push(m),...overrides});
  return {...router,replies,sent};
}
const task=(kind='completion')=>({kind,outboundId:randomUUID(),entry:null,payload:{}});
const cancel=m=>({kind:'cancel',outboundId:m.outboundId});

test('only a ready, live host accepts known actions and a current sender',async()=>{
  const gate=board({enabled:kind=>kind!=='wechat'});
  await gate.accept(task('wechat'));
  await gate.accept(task('unknown'));
  await gate.accept({outboundId:'invalid',kind:'completion'});
  assert.deepEqual(gate.replies.map(m=>m.error),['OUTBOUND_DISABLED','OUTBOUND_DISABLED']);
  assert.deepEqual(gate.sent,[]);
  const denied=board({allowSender:async()=>false});
  await denied.accept(task('wechat'));
  assert.deepEqual(denied.sent,[]);
  assert.ok(denied.replies[0].error);
});

test('host rechecks lifetime and cancellation after sender lookup',async()=>{
  for(const exit of ['cancel','stop','offline','keep']){
    const marker=Promise.withResolvers();
    let online=true;
    const gate=board({enabled:()=>online,allowSender:()=>marker.promise});
    const m=task('wechat'),p=gate.accept(m);
    gate.accept(m);
    if(exit==='cancel')gate.accept(cancel(m));
    if(exit==='stop')gate.close();
    if(exit==='offline')online=false;
    marker.resolve(true);
    await p;
    online=true;
    await gate.accept(m);
    assert.deepEqual(gate.sent,exit==='keep'?['wechat']:[]);
    assert.equal(gate.replies.length,1);
    assert.equal(!!gate.replies[0].error,exit!=='keep');
  }
});

test('host keeps all eight slots until upstream settles, suppresses late success and duplicate IDs',async()=>{
  const wait=Promise.withResolvers();
  let started=0,continued=0;
  const gate=board({dispatch:async(_k,_e,_p,active)=>{
    started++;
    await wait.promise;
    if(active())continued++;
    return {choices:[]};
  }});
  const tasks=Array.from({length:8},()=>task());
  const running=tasks.map(m=>gate.accept(m));
  for(const m of tasks)gate.accept(cancel(m));
  gate.accept(tasks[0]);
  const refused=task();
  gate.accept(refused);
  assert.equal(started,8);
  assert.equal(gate.replies[0].error,'OUTBOUND_DISABLED');
  wait.resolve();
  await Promise.all(running);
  assert.equal(continued,0);
  assert.equal(gate.replies.length,9);
  assert.ok(gate.replies.every(m=>m.error&&!m.data));
  for(const m of [...tasks,refused])await gate.accept(m);
  const stale=task();
  gate.accept(cancel(stale));
  await gate.accept(stale);
  assert.equal(started,8);
  await gate.accept(task());
  assert.equal(started,9);
  assert.equal(continued,1);
  assert.ok(gate.replies.at(-1).data);
});

test('close during asynchronous dispatch, ended pipe and host failures never retry',async()=>{
  const queue=Promise.withResolvers();
  let count=0;
  const gate=board({dispatch:async(_k,_e,_p,active)=>{
    await queue.promise;
    if(active())count++;
    throw Error('ignored');
  },answer:()=>{throw Error('pipe ended');}});
  const p=gate.accept(task());
  gate.close();
  queue.resolve();
  await p;
  await gate.accept(task());
  assert.equal(count,0);
});
