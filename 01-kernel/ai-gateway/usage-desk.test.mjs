import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize} from './usage.mjs';

test('desk pools cover every distinct request in the active mode, independently of recent display rows', () => {
  const rows=Array.from({length:43},(_,i)=>({
    mode:'live',desk:i===0?'ops_worker':'umi',provider:i%2?'gemini':'openai',
    request_id:'run-'+i,at:new Date(1000*i).toISOString(),status:'succeeded',
    usage:{input_tokens:8,output_tokens:3,cost_usd:1,cost_cny:7},private_text:'synthetic secret marker',
  }));
  rows.push({...rows[0],status:'failed',usage:null});
  rows.push({...rows[0],mode:'deterministic_stub',request_id:'fixture',desk:'umi'});
  rows.push({...rows[1],desk:'sync_agent',request_id:'portal'});
  rows.push({...rows[1],desk:'review_agent',request_id:'desk'});
  const data=summarize(rows,'live');
  assert.equal(data.calls,45);
  assert.equal(data.recent.length,30);
  assert.ok(data.recent.every(row=>row.desk!=='ops_worker'));
  assert.equal(data.by_desk.ops_worker.calls,1);
  assert.equal(data.by_desk.ops_worker.by_provider.openai.unknown_cost_calls,1);
  assert.equal(data.by_desk.ops_worker.by_provider.openai.known_cost_cny,0);
  assert.equal(data.by_desk.umi.by_provider.gemini.calls,21);
  assert.equal(data.by_desk.umi.by_provider.openai.known_cost_cny,147);
  assert.equal(data.by_desk.umi.by_provider.bailian.calls,0);
  assert.equal(data.by_desk.review_agent.calls,1);
  assert.equal(data.by_desk.sync_agent.calls,1);
  assert.equal(data.by_desk['unused-agent'],undefined);
  assert.ok(!/private_text|synthetic secret marker|request_id|recent/.test(JSON.stringify(data.by_desk)));
});

test('历史美元按已存人民币或有来源的汇率汇总，未知与重复回执不会覆盖已核小计',()=>{
  const base={mode:'live',desk:'umi',provider:'openai',at:'2026-12-01T00:00:00Z'};
  const rows=[
    {...base,request_id:'a',status:'succeeded',usage:{cost_usd:2,cost_cny:15}},
    {...base,request_id:'b',status:'succeeded',usage:{cost_usd:1,cost_cny:null}},
    {...base,request_id:'b',status:'pending',usage:null},
    {...base,request_id:'c',status:'pending',usage:null},
    {...base,request_id:'d',status:'succeeded',usage:{cost_usd:0.5,fx_rate_used:6,cost_cny:null}}
  ];
  for(const [config,fx] of [[undefined,7.25],[{billing:{usd_to_cny:8}},8]]) {
    const s=summarize(rows,'live',undefined,config);
    for(const group of [s,s.by_desk.umi,s.by_provider.openai,s.by_desk.umi.by_provider.openai]) {
      assert.equal(group.calls,4); assert.equal(group.unknown_cost_calls,1); assert.equal(group.unknown_cny_calls,1);
      assert.equal(group.known_cost_usd,3.5); assert.equal(group.known_cost_cny,18+fx);
    }
    assert.equal(s.recent.find(row=>row.cost_usd===1).fx_rate_used,fx);
    assert.match(s.recent.find(row=>row.cost_usd===1).fx_rate_source,/_on_read$/);
  }
  assert.equal(rows[1].usage.cost_cny,null);
});
