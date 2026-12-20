import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {briefProjection} from './c06/brief.mjs';
import {registerAi} from './c06/ai-routes.mjs';

async function harness(t){
  const seen=[],preferences={persona:'red',low:true,flags:{brief:true,personas:true,redTeam:true}};
  const output={text:'先核对证据。Review the evidence.'};
  const app=Fastify();t.after(()=>app.close());
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json',{parseAs:'buffer',bodyLimit:8192},(_,buffer,done)=>done(null,buffer));
  const runAI=async options=>{
    seen.push(options);
    return {text:output.text,json:options.schema?{chinese:'先核对证据。',english:output.text}:undefined,usage:output.usage,provider_used:'openai',model_used:'fixture',mode:'deterministic_stub',latency_ms:0};
  };
  registerAi(app,{prefs:()=>preferences,briefContext:async()=>({personalToday:1,enterpriseDue:2}),load:async()=>({runAI})});
  const send=async(action,input)=>app.inject({url:'/api/umi/ai/run',method:'POST',payload:{action,input}});
  return {send,seen,preferences,output,app};
}
test('分身使用真实开关、低精力和只读汇总；客户端不能追加笔记或替换系统指令',async t=>{
  const {send,seen,preferences}=await harness(t);
  assert.equal((await send('brief',{period:'morning'})).statusCode,200);
  assert.deepEqual(JSON.parse(seen[0].input),{period:'morning',low:true,personalToday:1,enterpriseDue:2});
  assert.equal(seen[0].slot,'DEEP_REASONING_AND_LEGAL');
  assert.equal((await send('brief',{period:'morning',notes:'不得转发'})).statusCode,400);
  preferences.flags.redTeam=false;await send('brief',{period:'morning'});assert.equal(seen[1].slot,'FAST_TRIAGE');
  assert.equal((await send('red',{judgment:'先验证假设',confirmed:true})).statusCode,403);
  assert.equal(seen.length,2);
});
test('多轮接受正常英文，过滤受限的历史对手表述，高危凭证、控制字和真实报价均拦截',async t=>{
  const {send,seen}=await harness(t);
  const params={scene:'买方请求小范围试行',message:'What evidence would make the trial worthwhile?',confirmed:true,
    history:[{reply:'Let us discuss the pilot.',opponent:'对方声称采购单价 37 元'}]};
  assert.equal((await send('dialogue',params)).statusCode,200);
  assert.doesNotMatch(seen[0].input,/37 元/);assert.match(seen[0].input,/上一轮/);
  for(const message of ['sk-'+ 'x'.repeat(22),'对方的采购单价 8 元','control\u0001character','客户名称：合成']){
    assert.equal((await send('dialogue',{...params,message})).statusCode,400);
  }
  const out=(await send('dialogue',{...params,message:'I guarantee delivery unconditionally.'})).json();
  assert.deepEqual([out.boundary.crossed,out.boundary.points],[true,0]);
  assert.equal(seen.length,2);
});

test('语音回执只投影核算需要的四个数值',async t=>{
  const {app,output}=await harness(t);
  output.usage={audio_seconds:15,cost_usd:0.0015,cost_cny:0.010875,fx_rate_used:7.25,private_input:'不可返回'};
  const result=await app.inject({method:'POST',url:'/api/umi/ai/transcribe',payload:{mime:'audio/wav',data:'AA==',confirmed:true}});
  assert.equal(result.statusCode,200);
  assert.deepEqual(result.json().usage,{audio_seconds:15,cost_usd:0.0015,cost_cny:0.010875,fx_rate_used:7.25});
});
test('四类商务谈判场景的对手与评分标准由场景驱动',async t=>{
  const {send,seen}=await harness(t);
  for(const [scene,role,criterion] of [['压价谈判','采购决策方','交换条件'],['合同条款与验收变更','合作方商务代表','合同范围'],
    ['跨文化时差与纪要对齐','跨国合作方','真实理解'],['渠道账期博弈','渠道合作方','信用敞口']]){
    const r=await send('dialogue',{scene,message:'先核实证据再审批。',history:[],confirmed:true});
    assert.equal(r.statusCode,200);
    assert.equal(r.json().boundary.role,role);assert.ok(r.json().boundary.criterion.includes(criterion));
    assert.equal(JSON.parse(seen.at(-1).input).role,role);assert.doesNotMatch(seen.at(-1).system,/向供方压价/);
  }
});

test('红队与思维镜保留业务量级和术语、替换合作方及联系方式，实际凭证与底价离开本机前被拒',async t=>{
  const {send,seen}=await harness(t);
  const judgment='核心业务评估新项目合作，试错额度 ¥100000，专项投入 3.5 万，目标毛利与 BOM 怎么验证？联系合成科技有限公司、Paperbird Trading GmbH、robot@example.invalid、13800138000。';
  for(const action of ['mirror','red']){
    assert.equal((await send(action,{judgment,confirmed:true})).statusCode,200);
    const text=JSON.parse(seen.at(-1).input).judgment;
    assert.match(text,/¥100000/);assert.match(text,/3\.5 万/);assert.match(text,/专项投入/);assert.match(text,/BOM/);
    assert.match(text,/\[外部合作方\]/);assert.match(text,/\[联系方式已隐去\]/);
    assert.doesNotMatch(text,/GmbH|Paperbird|科技|robot|13800138000/);
    const before=seen.length;
    for(const input of ['sk-'+'A'.repeat(25),'供应商报价 27 元','合同条款原文','银行卡 4111-1111-1111-1111']){
      assert.equal((await send(action,{judgment:input,confirmed:true})).statusCode,400);
    }
    assert.equal(seen.length,before);
  }
});

test('早晚简报只投影到期代号、相对天数、异常台名、私人回访数与到期决策标题',()=>{
  const makeTask=(code,due_at)=>({source_domain:'external',codename_summary:'复核合同',
    deep_link:'/internal/external/tasks/12345678-aaaa-4abc-8def-00000000'+code,due_at});
  const flags={watchdog:true,inbox:true};
  const tasks=[makeTask('c510','2026-12-06T16:01:00Z'),makeTask('b111','2026-12-07T16:00:00Z'),makeTask('c112','2026-12-08T16:00:00Z')];
  const state={date:'2026-12-08',settings:{flags},tasks,watches:[{label:'合成工作台',state:'质量下降',raw:'内部原始数据'},
    {label:'合成停机台',state:'待核',reachability:'offline'},{label:'合成失效台',state:'任务失效'},{id:'umi',label:'健康台',state:'正常运行',at:'2026-12-08T02:00:00Z',freshness:'current',validForMs:8000}]};
  const details={contactDue:2,dueTitles:['专项投入评估','追加核查'],contactName:'Alex Chen'};
  const report=briefProjection(state,{date:state.date,today:3,focus:1},details);
  assert.equal(report.contactDue,2);assert.deepEqual(report.decisionTitles,['专项投入评估','追加核查']);
  assert.deepEqual(report.dueTasks,[{source_domain:'external',codename_summary:'复核合同',ref:'EX · #C510',days_remaining:-1},
    {source_domain:'external',codename_summary:'复核合同',ref:'EX · #B111',days_remaining:0}]);
  assert.equal(report.stations.length,3);assert.deepEqual(report.stations[1],{name:'合成停机台',status:'未连接'});
  assert.doesNotMatch(JSON.stringify(report),/deep_link|12345678|Alex Chen|内部原始数据|健康台|#C112/);
  assert.throws(()=>briefProjection({...state,tasks:[{...tasks[0],unit_price:35}]},null,details),/PRIVACY_BLOCKED/);
  const off=briefProjection({...state,settings:{flags:{watchdog:false,inbox:false}}},null,{contactDue:0,dueTitles:null});
  assert.equal(off.dueTasks,null);assert.equal(off.stations,null);assert.equal(off.decisionTitles,null);
});
