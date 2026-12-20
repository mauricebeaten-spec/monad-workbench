import assert from 'node:assert/strict';
import test from 'node:test';
import {localWatch} from './c04/watch.mjs';

const policy={expected:2,max_age_seconds:60,api_budget:0};

test('local brief, owner state and AI view distinguish known failures, unknown evidence and disconnected channels',async t=>{
  const {default:Fastify}=await import('fastify');
  const {registerConsole}=await import('./c02/console.mjs');
  const {briefProjection}=await import('./c06/brief.mjs');
  const app=Fastify({logger:false});
  t.after(()=>app.close());
  const config={origin:'http://127.0.0.1:4349',ownerId:'synthetic',origins:{},policies:{umi:policy}};
  const conn={release(){},async query(){return {rows:[]};}};
  let enabled=true;
  const store={read:(key,base)=>key==='preferences'?{...base,flags:{...base.flags,watchdog:enabled}}:base,decisions:()=>[]};
  const watches=[
    {id:'umi',label:'甲',state:'质量下降'},
    {id:'work',label:'乙',state:'任务失效'},
    {id:'ops',label:'丙',state:'待核',reachability:'unverified',raw:'synthetic-private'},
    {id:'external',label:'丁',state:'待核',reachability:'offline'},
    {id:'radar',label:'戊',state:'正常运行',reachability:'auth',at:'2026-12-15T01:00:00Z',freshness:'current',validForMs:8000}
  ];
  const monitor=localWatch('.');
  registerConsole(app,{cfg:config,keys:{},store,pool:{connect:async()=>conn},localMonitor:{refresh:()=>monitor.refresh(),report:()=>watches},
    readUpstream:async()=>({status:200,value:{id:'synthetic'}})});
  const read=async()=>{
    const response=await app.inject({url:'/api/umi/state',headers:{host:'127.0.0.1:4349',cookie:'synthetic=owner'}});
    assert.equal(response.statusCode,200);
    return response.json();
  };
  const state=await read();
  assert.equal(state.context.trouble,2);
  assert.equal(state.context.pending,1);
  assert.equal(state.context.disconnected,1);
  for(const b of Object.values(state.briefs))assert.match(b.body,/异常 2 台.*待核 1 台.*未连接 1 台/);
  const ai=briefProjection(state,null,{contactDue:null});
  assert.deepEqual(ai.stations.map(w=>w.status),['质量下降','任务失效','待核','未连接']);
  assert.doesNotMatch(JSON.stringify(ai),/synthetic-private|戊|unverified/);
  enabled=false;
  const off=await read();
  assert.equal(off.context.pending,null);
  assert.deepEqual(off.watches,[]);
  assert.match(off.briefs.morning.body,/已收起/);
  assert.equal(briefProjection(off,null,{}).stations,null);
});

test('clock and probe remaining budgets only shrink in transit, expired rows cannot stay green',async()=>{
  const {watchGroup,ageWatches}=await import('../apps/web/src/umi-watch-status.ts');
  let now=Date.parse('2026-12-15T01:00:00Z');
  const monitor=localWatch('.',{clock:()=>now});
  const self={id:'umi',label:'个人工作台',state:'正常运行',at:new Date(now).toISOString(),reachability:'online'};
  const signed={umi:{observed_at:new Date(now).toISOString()}};
  const policies={umi:policy};
  const row=monitor.report(self,signed,policies)[0];
  assert.equal(row.validForMs,8000);
  const cached={...row,validForMs:5100};
  assert.equal(watchGroup(ageWatches([cached],5099)[0]),'正常运行');
  const expired=ageWatches([cached],5100)[0];
  assert.equal(expired.state,'待核');
  assert.equal(watchGroup(expired),'待核');
  assert.equal(expired.reachability,'unverified');
  assert.equal(watchGroup(ageWatches([row],-1)[0]),'待核');
  for(const freshness of [undefined,'missing','aged','unknown','expired','invalid']){
    assert.equal(watchGroup({...row,freshness}),'待核');
  }
  now+=59950;
  const ending=monitor.report(self,signed,policies)[0];
  assert.ok(ending.validForMs>0&&ending.validForMs<=101);
  assert.equal(watchGroup(ageWatches([ending],110)[0]),'待核');
});

test('time spent in private aggregation or in the export lock cannot revive an expired all-clear',async t=>{
  const {default:Fastify}=await import('fastify');
  const {registerConsole}=await import('./c02/console.mjs');
  const app=Fastify({logger:false});
  t.after(()=>app.close());
  const origin='http://127.0.0.1:34391',ownerId='synthetic';
  const cfg={origin,ownerId,origins:{},policies:{umi:policy}};
  const headers={host:new URL(origin).host,origin,cookie:'synthetic=owner','x-csrf-token':'synthetic'};
  const archives=[];
  const store={read:(key,base)=>key==='preferences'?{...base,flags:{...base.flags,watchdog}}:base,decisions:()=>[],archive:(_type,name)=>{archives.push(name);return 'synthetic';}};
  let slowHome=false,slowArchive=false,slowCommit=false,connections=0,watchdog=true,changeFlag=false;
  const delay=()=>new Promise(ok=>setTimeout(ok,160));
  const pool={async connect(){
    connections++;
    if(slowArchive&&connections===2)await delay();
    if(changeFlag&&connections===2)watchdog=false;
    return {release(){},async query(sql){
      if(slowCommit&&connections===1&&sql==='COMMIT')await delay();
      return {rows:[]};
    }};
  }};
  const watch={id:'work',label:'合成工作台',at:'2026-12-15T01:00:00.000Z',state:'正常运行',
    reachability:'online',freshness:'current',validForMs:100,metrics:{},reasons:[]};
  const localMonitor={refresh:async()=>{},report:()=>[watch]};
  const c03={home:async()=>{if(slowHome)await delay();return {due:[]};}};
  const readUpstream=async()=>({status:200,value:{id:ownerId,token:'synthetic'}});
  registerConsole(app,{cfg,keys:{},store,pool,c03,localMonitor,readUpstream});
  const dashboard=async()=>{
    const value=await app.inject({url:'/api/umi/state',headers});
    assert.equal(value.statusCode,200);
    return value.json();
  };
  const fresh=await dashboard();
  assert.equal(fresh.context.pending,0);
  slowHome=true;
  const slow=await dashboard();
  assert.equal(slow.context.pending,1);
  assert.equal(slow.watches[0].expiredReading,true);
  assert.notEqual(slow.briefs.morning.name,fresh.briefs.morning.name);
  slowHome=false;
  const save=()=>app.inject({method:'POST',url:'/api/umi/brief/export',headers,
    payload:{period:'morning',preview:fresh.briefs.morning.name}});
  connections=0;slowArchive=true;
  const expired=await save();
  assert.equal(expired.statusCode,409);
  assert.equal(expired.json().error,'PREVIEW_CHANGED');
  assert.deepEqual(archives,[]);
  slowArchive=false;slowCommit=true;connections=0;
  assert.equal((await save()).statusCode,409);
  assert.deepEqual(archives,[]);
  connections=0;
  const afterCommit=await dashboard();
  assert.ok(afterCommit.watchServerMs>=100);
  assert.equal(afterCommit.context.pending,1);
  slowCommit=false;connections=0;changeFlag=true;
  assert.equal((await save()).statusCode,409);
  assert.deepEqual(archives,[]);
  watchdog=true;changeFlag=false;
  assert.equal((await save()).statusCode,200);
  assert.deepEqual(archives,[fresh.briefs.morning.name]);
});
