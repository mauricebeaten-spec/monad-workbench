import {EventEmitter} from 'node:events';
import pg from 'pg';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {registerConsole} from '../c02/console.mjs';

const one={source_domain:'work',codename_summary:'核验批次',due_at:'2026-10-20T09:00:00Z',
  deep_link:'/internal/work/tasks/00000000-0102-4000-a010-000000000012'};
const command='/api/umi/commands';
const origin='http://127.0.0.1:34391',ownerId='test-owner';
const headers={host:new URL(origin).host,origin,cookie:'synthetic=owner','x-mwb-expected-actor':ownerId};
function setup(t,flags={},...override){
  const app=Fastify({logger:false});
  t.after(()=>app.close());
  const scope={auth:ownerId,access:200,flags:{personas:true,redTeam:true,inbox:true,...flags},rows:[one],
    preferences:0,steps:[],other:[],calls:[],release:0};
  const readUpstream=async(_,url)=>{
    scope.calls.push(url);
    return {status:scope.access,value:{id:scope.auth}};
  };
  const pool={connect:async()=>({
    async query(sql){
      scope.steps.push(sql);
      await scope.before?.(sql);
      if(sql.startsWith('SELECT source_domain'))return {rows:scope.rows};
      return {rows:[]};
    },
    release(){scope.release++;}
  })};
  const localMonitor={
    async refresh(){scope.other.push('probe');},
    report(){scope.other.push('monitor');return [];}
  };
  const store={
    read(key,base){
      if(key!=='preferences'){scope.other.push(key);return base;}
      scope.preferences++;
      return {...base,unrelated:'unrelated preference',flags:{...base.flags,...scope.flags}};
    },
    decisions(){scope.other.push('decisions');return [];},
    save(){scope.other.push('write');}
  };
  const c03={async home(){scope.other.push('private');return {due:[]};}};
  registerConsole(app,{cfg:{origin,ownerId:override.length?override[0]:ownerId,origins:{},policies:{}},keys:{},store,pool,readUpstream,c03,localMonitor});
  scope.send=(options={})=>app.inject({url:command,headers,...options});
  return scope;
}
const begin=['BEGIN','SELECT pg_advisory_xact_lock(80602,1)'];
const query='SELECT source_domain,codename_summary,due_at,deep_link FROM umi_core.umi_task ORDER BY due_at,deep_link';
test('picker has a dedicated owner-only view and never hydrates the dashboard',async t=>{
  const f=setup(t);
  const r=await f.send();
  assert.equal(r.statusCode,200);
  assert.equal(r.headers['cache-control'],'no-store');
  assert.deepEqual(r.json(),{flags:f.flags,tasks:[one]});
  assert.deepEqual(f.calls,['/api/v1/me']);
  assert.deepEqual(f.other,[]);
  assert.deepEqual(f.steps,[...begin,query,'COMMIT']);
  assert.equal(f.release,1);
});
test('switches are read under the same lock and disabled inbox never selects a row',async t=>{
  const f=setup(t,{inbox:false,redTeam:false});
  const answer=await f.send();
  assert.equal(answer.statusCode,200);
  assert.deepEqual(answer.json(),{flags:f.flags,tasks:[]});
  assert.deepEqual(f.steps,[...begin,'COMMIT']);
  f.flags.inbox=true;
  assert.deepEqual((await f.send()).json(),{flags:f.flags,tasks:[one]});
  assert.equal(f.release,2);
  assert.deepEqual(f.other,[]);
});
test('strict projection rejects invalid preferences, labels, dates, fields and source links',async t=>{
  const f=setup(t);
  for(const patch of [{codename_summary:'invalid text'},{due_at:'2026-02-30T09:00:00Z'},
    {extra:'invalid text'},{source_domain:'external'},{deep_link:one.deep_link+'?more'}]){
    f.rows=[one,{...one,...patch}];
    const r=await f.send();
    assert.equal(r.statusCode,400);
    assert.doesNotMatch(r.body,/invalid text|核验批次|source_domain/);
    assert.equal(f.steps.at(-1),'ROLLBACK');
  }
  f.flags.inbox='false';f.rows=[one];
  const r=await f.send();
  assert.equal(r.statusCode,503);
  assert.doesNotMatch(r.body,/核验|inbox/);
  assert.equal(f.steps.at(-1),'ROLLBACK');
  assert.equal(f.release,6);
  assert.deepEqual(f.other,[]);
});
test('missing, mismatched and cross-origin identity never read a command',async t=>{
  const f=setup(t);
  for(const [change,code] of [[{cookie:''},401],[{host:'else.invalid'},403],[{origin:'https://else.invalid'},403],
    [{'sec-fetch-site':'cross-site'},403],[{'x-mwb-expected-actor':'other'},403]]){
    assert.equal((await f.send({headers:{...headers,...change}})).statusCode,code);
  }
  f.auth='other';
  assert.equal((await f.send()).statusCode,403);
  f.access=401;
  assert.equal((await f.send()).statusCode,401);
  f.access=503;
  assert.equal((await f.send()).statusCode,503);
  assert.equal((await f.send({url:command+'?q=forbidden'})).statusCode,400);
  assert.ok((await f.send({method:'POST'})).statusCode>=400);
  assert.equal(f.release,0);
  assert.deepEqual(f.steps,[]);
  assert.deepEqual(f.other,[]);
});

test('a queued reader observes switches after acquiring the lock',async t=>{
  const f=setup(t);
  let signal,unlock;
  const waiting=new Promise(resolve=>{signal=resolve;});
  const turn=new Promise(resolve=>{unlock=resolve;});
  f.before=async sql=>{if(sql===begin[1]){signal();await turn;}};
  const queued=f.send().then(r=>r);
  try{
    await Promise.race([waiting,queued.then(()=>{throw Error('lock missing');})]);
    assert.equal(f.preferences,0);
    f.flags.inbox=false;
  }finally{unlock();}
  const r=await queued;
  assert.equal(r.statusCode,200);
  assert.deepEqual(r.json(),{flags:f.flags,tasks:[]});
  assert.deepEqual(f.steps,[...begin,'COMMIT']);
  assert.equal(f.release,1);
});
test('a failed query or commit never answers with tasks, even if rollback fails',async t=>{
  for (const fault of [query,'COMMIT']){
    const f=setup(t);
    f.before=async sql=>{if(sql===fault||sql==='ROLLBACK')throw Error('storage problem');};
    const r=await f.send();
    assert.equal(r.statusCode,503);
    assert.deepEqual(r.json(),{error:'SERVICE_UNAVAILABLE'});
    assert.equal(f.steps.at(-1),'ROLLBACK');
    assert.equal(f.release,1);
  }
});
test('an unset or malformed owner cannot match an equally empty profile',async t=>{
  for (const value of [undefined,'',null,'   ',42]){
    const f=setup(t,{},value);f.auth=value;
    const {host,cookie}=headers;
    assert.equal((await f.send({headers:{host,cookie}})).statusCode,403);
    assert.deepEqual(f.steps,[]);
  }
});

test('a failed rollback evicts the session, a successful rollback allows reuse',async t=>{
  const app=Fastify({logger:false});
  let created=0,ended=0,fail=true;
  class MemoryClient extends EventEmitter {
    _queryable=true;
    number=++created;
    connect(done){queueMicrotask(done);}
    async query(sql){if(sql==='ROLLBACK'&&fail)throw Error('rollback');return {rows:[]};}
    end(done){ended++;queueMicrotask(done);}
  }
  const pool=new pg.Pool({Client:MemoryClient,max:1,idleTimeoutMillis:0,connectionTimeoutMillis:1000});
  assert.equal(pool.Client,MemoryClient);
  t.after(async()=>{await app.close();await pool.end();});
  const {lock}=registerConsole(app,{cfg:{origin,ownerId},store:{},keys:{},pool,readUpstream:async()=>{throw Error('unexpected');}});
  const failure=Error('query');
  const reject=async()=>{throw failure;};
  await assert.rejects(lock(reject),e=>e===failure);
  assert.equal(pool.totalCount,0);
  assert.equal(ended,1);
  fail=false;
  assert.equal(await lock(async c=>c.number),2);
  await assert.rejects(lock(reject),e=>e===failure);
  assert.equal(pool.idleCount,1);
  assert.equal(await lock(async c=>c.number),2);
  assert.equal(created,2);
});
