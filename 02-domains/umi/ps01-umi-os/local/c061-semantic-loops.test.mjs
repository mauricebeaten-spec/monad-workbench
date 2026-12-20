import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {registerLoops} from './c06/semantic-loops.mjs';
import {wireSchema,conforms} from '../../../../01-kernel/ai-gateway/protocol.mjs';
import {browserCommand} from './browser.mjs';

function fixture(){
  const routes=new Map(),calls=[],tasks=new Map(),saved=[],d={id:randomUUID(),due:'2020-01-01',version:1,hypothesis:'小批量试行能够提高渠道周转',falsifier:'渠道库存不降就停止投入'};
  const output={comparison:'库存没有达到原始目标。',lesson:'补采周转证据。',nextCheck:'复查两周结果。'};
  registerLoops({post:(url,...args)=>routes.set(url,args.at(-1))},{
    enabled:()=>true,decision:async(_,id)=>id===d.id?d:null,saveReview:async(_,r)=>{saved.push(r);return {saved:true};},
    defaultWorkspace:async()=>d.id,writeTask:async(_,__,id,row)=>{
      if(tasks.has(id))assert.deepEqual(tasks.get(id),row);tasks.set(id,row);return {saved:true};
    },
    run:async request=>{
      calls.push(request);wireSchema(request.schema);
      const json=request.slot==='FAST_TRIAGE'?{tasks:[{title:'复核渠道库存',party:'老张',days_from_today:-1,priority:2}]}:output;
      assert.ok(conforms(json,request.schema));return {json,model_used:'test-model',mode:'transport_test'};
    }});
  const post=(key,p)=>routes.get('/api/umi/ai/'+key)({body:Buffer.from(JSON.stringify(p))});
  return {d,saved,calls,tasks,output,post};
}
test('口述先得到可编辑草稿，确认后才写任务；保留无日期并允许同一操作重试',async()=>{
  const f=fixture();
  const {tasks:[r]}=await f.post('task-drafts',{confirmed:true,source:'请老张核对商务交付清单，日期待定。'});
  assert.equal(r.due,'');assert.equal(f.tasks.size,0);
  await assert.rejects(f.post('confirm-task',{...r,confirmed:false}));
  for(let i=0;i<2;i++)await f.post('confirm-task',{...r,title:'请老张核对交付清单',confirmed:true});
  assert.equal(f.tasks.size,1);assert.equal(f.tasks.get(r.id).party,'老张');
  await assert.rejects(f.post('confirm-task',{...r,due:'2027-02-30',confirmed:true}));
});
test('决策复盘从原始记录取假设和止损线，未到期、篡改回执、高危模型输出均不可归档',async()=>{
  const f=fixture(),input={confirmed:true,id:f.d.id,actual:'试行后库存没有下降。'};
  const preview=await f.post('decision-deviation',input);
  const content=JSON.parse(f.calls[0].input);assert.equal(content.stop,f.d.falsifier);assert.equal(content.hypothesis,f.d.hypothesis);
  assert.equal(f.saved.length,0);
  await assert.rejects(f.post('confirm-deviation',{confirmed:true,review:{...preview.review,actual:'修改结果'},receipt:preview.receipt}),/PREVIEW_STALE/);
  await f.post('confirm-deviation',{confirmed:true,review:preview.review,receipt:preview.receipt});
  assert.equal(f.saved.length,1);
  f.output.lesson='测试凭证 sk-'+'A'.repeat(35);
  await assert.rejects(f.post('decision-deviation',input),/PRIVACY_BLOCKED/);
  f.d.due='2099-01-01';await assert.rejects(f.post('decision-deviation',input),/REVIEW_NOT_DUE/);
  assert.equal(f.calls.length,2);
});
test('桌面启动复用普通浏览器，只有显式测试参数进入独立配置',()=>{
  const url='http://127.0.0.1:4349/umi#'+'a'.repeat(64);
  for(const [platform,tool] of [['win32','rundll32.exe'],['darwin','open'],['linux','xdg-open']]){
    const [command,args]=browserCommand(url,{platform});assert.ok(command.endsWith(tool));assert.ok(args.includes(url));
    assert.ok(!args.some(a=>a.startsWith('--user-data-dir')));
  }
  assert.ok(browserCommand(url,{isolated:true,profile:'fixture'})[1].includes('--user-data-dir=fixture'));
  assert.throws(()=>browserCommand('https://example.com'));
});
