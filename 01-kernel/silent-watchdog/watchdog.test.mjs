import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnose} from './watchdog.mjs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const now=Date.parse('2026-12-07T00:00:00Z');
const base={observed_at:'2026-12-07T00:00:00Z',expected:20,attempted:20,parsed:20,valid:20,evidenced:20,
  compared:20,added:1,http406:0,repeat_runs:0,window_runs:4,api_cost:2,opportunities:5,converted:1};
const limits={expected:20,max_age_seconds:86400,api_budget:4};
const run=(p={},l=limits)=>diagnose({...base,...p},l,now);
test('healthy; a fresh complete comparison with zero delta is not a failure',()=>{
  assert.equal(run().state,'正常运行');
  const t=run({added:0,converted:0,opportunities:0});
  assert.equal(t.state,'有效核查后真实无变化');
  assert.equal(Object.keys(t.metrics).length,9);
});
test('HTTP 406, partial comparisons, missing evidence and reused snapshots never mean unchanged',()=>{
  for (const bad of [{valid:5,compared:5,evidenced:5,http406:9},{http406:1},
      {compared:19},{evidenced:1},{repeat_runs:1},{api_cost:5},{converted:0},{observed_at:'2026-12-05T23:59:59Z'},
      {opportunities:null},{repeat_runs:null},{api_cost:null},{added:null}])
    assert.equal(run({added:0,...bad}).state,'质量下降');
});
test('no run, severely stale, all failed or contradictory measurements fail closed',()=>{
  for (const bad of [{observed_at:'2026-12-01T00:00:00Z'},{observed_at:'2026-12-08T00:00:00Z'},
      {observed_at:'2026-11-31T00:00:00Z'},{attempted:0},{valid:0},{parsed:0},{expected:-1},
      {http406:'0'},{converted:9},{api_cost:NaN},{expected:2.5},{added:21},{failed:true},{added:false}])
    assert.equal(run(bad).state,'任务失效');
  assert.equal(diagnose(null,limits,now).state,'任务失效');
  assert.equal(run({},{}).state,'任务失效');
});
test('inherited data, getters and proxies are not run receipts',()=>{
  for(const bad of [Object.create(base), {...base,get api_cost(){throw Error();}},new Proxy(base,{ownKeys(){throw Error();}})]){
    assert.equal(diagnose(bad,limits,now).state,'任务失效');
  }
  assert.equal(diagnose(base,Object.create(limits),now).state,'任务失效');
});
test('CLI rejects rounded numbers before coercion and always reports nine metrics',()=>{
  const raw=JSON.stringify({...base,added:0,observed_at:new Date().toISOString()});
  for(const input of ['{',raw.replace('"http406":0','"http406":1e-999'),
    raw.replace('"compared":20','"compared":19.99999999999999999999')]){
    const res=spawnSync(process.execPath,[fileURLToPath(new URL('./watchdog.mjs',import.meta.url)),JSON.stringify(limits)],{input});
    assert.equal(res.status,2);
    assert.equal(Object.keys(JSON.parse(res.stdout).metrics).length,9);
  }
});
