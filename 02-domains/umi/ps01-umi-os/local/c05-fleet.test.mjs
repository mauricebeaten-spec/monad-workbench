import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import {taskRef,taskRefs,taskGroups,urgency} from '../apps/web/src/umi-fleet.ts';
import {localEntry,localWatch} from './c04/watch.mjs';
import {registerConsole} from './c02/console.mjs';

const task=(n,domain='external',label='复核合同',due='2026-12-29T06:00:00Z')=>({
  source_domain:domain,codename_summary:label,due_at:due,
  deep_link:'/internal/'+domain+'/tasks/12345678-aaaa-4abc-8def-'+n.toString(16).padStart(12,'0')
});
test('four-character refs, Shanghai day boundaries and the 2/3 group threshold',()=>{
  const t=task(0x8f2a);
  assert.equal(taskRef(t),'EX · #8F2A');
  assert.deepEqual(urgency(t.due_at,'2026-12-07'),{days:22,tone:'is-quiet',text:'12月29日 · 余 22 天'});
  assert.equal(urgency('2026-12-07T15:59:59Z','2026-12-07').text,'今日到期');
  assert.equal(urgency('2026-12-07T16:00:00Z','2026-12-07').text,'余 1 天');
  assert.equal(urgency('2026-12-06T15:59:59Z','2026-12-07').text,'已逾期 1 天');
  assert.equal(urgency('2026-12-14T00:00:00Z','2026-12-07').tone,'is-warn');
  assert.equal(urgency('2026-12-15T00:00:00Z','2026-12-07').tone,'is-quiet');
  assert.equal(urgency('2027-01-07T00:00:00Z','2026-12-07').tone,'is-unknown');
  const mixed=[task(2),task(3,'work'),task(5),task(6,'work'),task(0x10002)];
  const groups=taskGroups(mixed);
  assert.deepEqual(groups.map(g=>g.rows.length),[3,1,1]);
  assert.equal(taskRef(mixed[0]),taskRef(mixed[4]));
  assert.equal(new Set(groups.flatMap(g=>g.rows.map(t=>t.deep_link))).size,mixed.length);
  assert.deepEqual(taskGroups(mixed.slice(0,2)).map(g=>g.rows.length),[1,1]);
});

test('same owner, label, due minute and both short codes colliding still distinguish every record',()=>{
  const a=task(104*65536+0x8f2a),b=task(130*65536+0x8f2a),other=task(0x8f2a,'work');
  const labels=taskRefs([a,other,b]);
  assert.equal(a.due_at,b.due_at);assert.equal(a.codename_summary,b.codename_summary);
  assert.equal(labels.get(other.deep_link),'WK · #8F2A');
  assert.ok(labels.get(a.deep_link).startsWith('EX · #8F2A · '));
  assert.ok(labels.get(b.deep_link).startsWith('EX · #8F2A · '));
  assert.notEqual(labels.get(a.deep_link),labels.get(b.deep_link));
  assert.deepEqual(labels,taskRefs([b,other,a]));
});

test('standalone localWatch reports self-health only and exposes zero sibling stations',async()=>{
  let now=Date.parse('2026-12-07T06:00:00Z');
  const monitor=localWatch('.',{clock:()=>now});
  await monitor.refresh();
  const initial=monitor.report({id:'umi'},{},{});
  assert.equal(initial.length,1);
  assert.equal(initial[0].id,'umi');
  assert.equal(initial[0].state,'待核');
  assert.equal(localEntry('work'),null);
  const healthy=monitor.report({id:'umi',state:'正常运行',at:new Date(now).toISOString(),reachability:'online'},
    {umi:{observed_at:new Date(now).toISOString()}},{umi:{max_age_seconds:60}});
  assert.equal(healthy[0].freshness,'current');
  assert.equal(healthy[0].validForMs,8000);
});

test('owner-only entry checks accept only exact stored task links and reject unknown stations',async t=>{
  let enabled=true;
  const sample=task(0xbbaa),id=sample.deep_link.split('/').at(-1);
  const config={origin:'http://127.0.0.1:4349',ownerId:'owner',origins:{external:'http://127.0.0.1:4485'},policies:{}};
  const conn={release(){},async query(sql,args){return {rows:sql.includes('FROM umi_core.umi_task')&&(!args||args[0]===sample.deep_link)?[sample]:[]};}};
  const localMonitor=localWatch('.');
  const app=Fastify({logger:false});
  t.after(()=>app.close());
  registerConsole(app,{cfg:config,keys:{},store:{read:(key,defaultValue)=>key==='preferences'?{...defaultValue,flags:{...defaultValue.flags,inbox:enabled}}:defaultValue},
    pool:{connect:async()=>conn},localMonitor,readUpstream:async()=>({status:200,value:{id:'owner'}})});
  const get=(url,owner=true)=>app.inject({url,headers:{host:'127.0.0.1:4349',...(owner?{cookie:'synthetic=owner'}:{})}});
  const entry='/api/umi/task-source/external/'+id;
  assert.equal((await get(entry,false)).statusCode,401);
  assert.equal((await get(entry.replace(id,id.replace('bbaa','cccc')))).statusCode,404);
  assert.deepEqual((await get('/api/umi/tasks')).json().tasks,[sample]);
  assert.equal((await get('/api/umi/stations/__proto__')).statusCode,404);
  assert.equal((await get('/api/umi/stations/work')).statusCode,404);
  enabled=false;assert.equal((await get(entry)).statusCode,403);assert.deepEqual((await get('/api/umi/tasks')).json().tasks,[]);
});
