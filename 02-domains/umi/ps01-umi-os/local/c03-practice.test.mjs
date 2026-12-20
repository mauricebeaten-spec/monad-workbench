import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {makeDecision} from './c02/content.mjs';
import {practiceAction} from './c03/practice.mjs';

const today='2026-12-07', future='2026-12-12', note='本次试行验证了假设';
const funds=(committedCents=0,extra={})=>({bounded:true,realizedCents:0,committedCents,exitCents:0,recoveryCents:0,...extra});
const basic=()=>({id:randomUUID(),kind:'proposal',due:today,finance:funds()});
function fixture() {
  let data=new Map(),tail=Promise.resolve();
  const ctx={today,old:[],archiveFiles:new Map(),projectRows:[],uuid:randomUUID,
    projects:async()=>ctx.projectRows,legacyDecisions:async()=>ctx.old,
    list:async kind=>[...(data.get(kind)?.values()??[])].map(structuredCloneEntry),
    get:async(kind,id)=>structuredClone(data.get(kind)?.get(id)??null),
    put:async(kind,id,value,{version})=>{
      if(!data.has(kind)) data.set(kind,new Map());
      const table=data.get(kind),prior=table.get(id);
      if((prior?.version??0)!==version) throw Error('VERSION_CONFLICT');
      if(!Number.isInteger(version)||version<0) throw Error('VERSION_REQUIRED');
      const r={id,value:structuredClone(value),version:version+1,createdAt:ctx.today,updatedAt:ctx.today};
      table.set(id,r);return structuredClone(r);
    },
    archive:async(folder,name,body)=>{
      assert.equal(folder,'decision');
      const old=ctx.archiveFiles.get(name);
      if(old && old!==body) throw Error('VAULT_CONFLICT');
      ctx.archiveFiles.set(name,body);return '02-decision-logs/'+name;
    }};
  const call=(op,input={})=>{
    const result=tail.then(async()=>{
      const snapshot=structuredClone(data);
      try {return await practiceAction('practice.'+op,input,ctx);}
      catch(e){data=snapshot;throw e;}
    });
    tail=result.catch(()=>{});return result;
  };
  return {ctx,call};
}
const structuredCloneEntry=value=>structuredClone(value);
const submitReview=(d,extra={})=>({id:d.id,version:d.version,outcome:'partial',evidence:note,realizedCents:0,...extra});
const legacy=(bounded=true)=>({...makeDecision({kind:'quote',minutes:30,review_day:today,cash_cents:bounded?12345:0,exit_cents:bounded?100:0,
  recovery_cents:bounded?110:0,bounded},'2026-12-01'),reviews:[]});
const mirror=()=>({id:randomUUID(),version:0,projectId:null,situation:'资源有限',goal:'希望先小范围验证',obstacle:'需要澄清验收标准',approach:'小范围试行',
  validation:'如果证据不足，暂停投入',alternative:'另一项学习计划',economics:{upfrontCents:120000,monthlyBenefitCents:50000,monthlyVariableCents:10000,monthlyOpportunityCents:10000,months:6}});
const config=(scene='buyer',extra={})=>({scene,angle:0,pressure:'firm',goal:'clarify',rounds:3,background:'需要澄清验收标准',...extra});
const strong='We can verify the evidence before we agree on the next step.';
const rejects=(p,code)=>assert.rejects(p,e=>e.message===code);

test('累计十万元按分；开放敞口含退出成本、仅扣有保障回收；等于上限可保存，再多一分拒绝',async()=>{
  const {call}=fixture(),a=basic(),b=basic();
  a.finance=funds(6_000_000,{exitCents:800,recoveryCents:300,realizedCents:100});
  const first=await call('decision.create',a);
  assert.equal(first.initialBudget.remainingCents,3_999_400);
  b.finance=funds(3_999_400);
  await call('decision.create',b);
  const {budget}=await call('summary');
  assert.deepEqual(budget,{capCents:10_000_000,realizedCents:100,openCents:9_999_900,unknownCount:0,remainingCents:0,overCap:false,overCapCents:0});
  assert.equal((await call('ledger')).records.find(r=>r.id===first.id).initialBudget.remainingCents,3_999_400);
  await rejects(call('decision.create',{...basic(),finance:funds(1)}),'BUDGET_EXCEEDED');
  await rejects(call('decision.create',{...basic(),finance:funds(1,{recoveryCents:2})}),'INPUT');
  await rejects(call('decision.create',{...basic(),finance:funds(Number.MAX_SAFE_INTEGER)}),'INPUT');
  await rejects(call('decision.create',{...basic(),finance:funds(1.5)}),'INPUT');
});
test('重复新建或相同命令可重试，不同内容复用 ID 或并发超额度均拒绝',async()=>{
  const {call}=fixture(),a={...basic(),finance:funds(6_000_000)};
  const [first,replay]=await Promise.all([call('decision.create',a),call('decision.create',a)]);
  assert.equal(first.id,replay.id);assert.equal(replay.version,1);
  await rejects(call('decision.create',{...a,kind:'quote'}),'ID_CONFLICT');
  const pair=await Promise.allSettled([call('decision.create',{...basic(),finance:funds(3_000_000)}),call('decision.create',{...basic(),finance:funds(3_000_000)})]);
  assert.equal(pair.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(pair.find(x=>x.status==='rejected').reason.message,'BUDGET_EXCEEDED');
});
test('六万元决策部分验证且实际损失为零仍占用六万元；复盘后对账再释放及结清',async()=>{
  const {call}=fixture(),a={...basic(),finance:funds(5_000_000,{exitCents:1_000_000})};
  const d=await call('decision.create',a);
  const command=submitReview(d),review=await call('decision.review',command);
  assert.equal(review.outcome,'partial');assert.equal(review.finance.exitCents,1_000_000);
  assert.equal((await call('summary')).budget.openCents,6_000_000);
  await rejects(call('decision.create',{...basic(),finance:funds(4_000_001)}),'BUDGET_EXCEEDED');
  const reconcile={id:d.id,version:review.version,finance:funds(1_000_000,{realizedCents:500_000,exitCents:100_000}),note};
  const updated=await call('decision.reconcile',reconcile);
  assert.equal((await call('summary')).budget.remainingCents,8_400_000);
  assert.equal((await call('decision.review',command)).version,updated.version);
  assert.equal((await call('decision.reconcile',reconcile)).version,updated.version);
  await rejects(call('decision.reconcile',{...reconcile,note:'核实实际结果'}),'VERSION_CONFLICT');
  await rejects(call('decision.reconcile',{...reconcile,version:updated.version,finance:funds(0,{realizedCents:499999})}),'INPUT');
  assert.equal((await call('decision.reconcile',{id:d.id,version:updated.version,finance:funds(0,{realizedCents:500_000}),note})).outcome,'partial');
  assert.equal((await call('summary')).budget.remainingCents,9_500_000);
});
test('真实损失超预算照实入账；不自动结清，超额后冻结新敞口；显式结清写入独立依据',async()=>{
  const {ctx,call}=fixture();
  const d=await call('decision.create',{...basic(),finance:funds(1_000_000)});
  await rejects(call('decision.review',submitReview(d,{settled:true})),'PRIVACY_BLOCKED');
  const r=await call('decision.review',submitReview(d,{outcome:'refute',realizedCents:12_000_000,settled:true,settlementNote:'核实实际结果'}));
  const s=await call('summary');assert.equal(s.budget.openCents,0);assert.equal(s.budget.realizedCents,12_000_000);assert.equal(s.budget.overCapCents,2_000_000);
  assert.equal(s.budget.remainingCents,0);
  await rejects(call('decision.create',{...basic(),finance:funds(1)}),'BUDGET_EXCEEDED');
  await rejects(call('decision.review',submitReview(r,{outcome:'support',realizedCents:12_000_000})),'REVIEW_CLOSED');
  const archived=await call('decision.archive',{id:r.id,version:r.version});
  assert.deepEqual(await call('decision.archive',{id:r.id,version:r.version}),archived);assert.equal(ctx.archiveFiles.size,1);
  const body=[...ctx.archiveFiles.values()][0];assert.match(body,/120000\.00 元/);assert.match(body,/结清依据/);assert.match(body,/^---\ntype: decision-review/);
});
test('未封顶和历史已复盘未核收支均冻结可用额，旧版预计元换算为分且不可当作实际亏损',async()=>{
  const {ctx,call}=fixture(),old=legacy(),unbounded=legacy(false);
  old.reviews=[{date:'2026-12-05',result:'support'}];ctx.old=[old,unbounded];
  let l=await call('ledger');
  assert.equal(l.budget.remainingCents,null);assert.equal(l.budget.unknownCount,2);
  const closed=l.records.find(r=>r.legacyId===old.id),open=l.records.find(r=>r.legacyId===unbounded.id);
  assert.equal(closed.priorBoundCents,12335);assert.equal(closed.outcome,'legacySupport');assert.equal(closed.finance,null);
  assert.equal(l.due.length,1);
  await rejects(call('decision.create',{...basic(),finance:funds(1)}),'BUDGET_UNKNOWN');
  await rejects(call('decision.review',submitReview(open)),'BUDGET_UNKNOWN');
  await call('decision.reconcile',{id:closed.id,version:0,finance:funds(100,{realizedCents:300}),note});
  const checked=await call('decision.reconcile',{id:open.id,version:0,finance:funds(200,{realizedCents:100}),note});
  l=await call('ledger');assert.equal(l.budget.realizedCents,400);assert.equal(l.budget.openCents,300);assert.equal(l.budget.remainingCents,9_999_300);
  await call('decision.review',submitReview(checked,{realizedCents:100}));
  assert.equal((await call('summary')).due.length,0);
  ctx.old=[unbounded];await rejects(call('summary'),'LEDGER_SOURCE');
});
test('未封顶记录可固定复盘但继续占用未知；核实余款才恢复额度；收紧与释放可审计',async()=>{
  const {call}=fixture();
  const d=await call('decision.create',{...basic(),finance:funds(0,{bounded:false,realizedCents:88})});
  assert.equal((await call('summary')).budget.remainingCents,null);
  const r=await call('decision.review',submitReview(d,{realizedCents:88}));
  assert.equal(r.finance.bounded,false);
  await rejects(call('decision.create',{...basic(),finance:funds(100)}),'BUDGET_UNKNOWN');
  await call('decision.reconcile',{id:r.id,version:r.version,finance:funds(1000,{realizedCents:88}),note});
  assert.equal((await call('summary')).budget.remainingCents,9_998_912);
});
test('固定复盘日期及近七日曲线按真实建立日和复盘日重建，保留历史逾期',async()=>{
  const {ctx,call}=fixture();
  ctx.today='2026-12-02';const d=await call('decision.create',{...basic(),due:'2026-12-04'});
  ctx.today='2026-12-06';await call('decision.review',submitReview(d));
  ctx.today=today;await call('decision.create',{...basic(),due:future});
  const s=await call('summary');
  assert.deepEqual(s.trend.map(d=>[d.due,d.reviewed]),[[0,0],[0,0],[0,0],[1,0],[1,0],[1,1],[1,1]]);
  assert.equal(s.trend[6].onTime,0);assert.equal(s.due.length,0);
});
test('五步镜验证真实私域项目、ROI 分母、机会成本与回本门槛及一次性转决策',async()=>{
  const {ctx,call}=fixture(),m=mirror(),p=randomUUID();m.projectId=p;
  await rejects(call('mirror.save',m),'INPUT');ctx.projectRows=[{id:p,title:'学习计划'}];
  const saved=await call('mirror.save',m);
  assert.deepEqual(saved.result,{marginCents:40000,monthlyNetCents:30000,horizonNetCents:60000,roiPercent:'50.00',paybackMonths:4,monthlyBreakEvenBenefitCents:40000});
  assert.equal((await call('mirror.save',m)).version,1);
  const noReturn=await call('mirror.preview',{economics:{...m.economics,monthlyBenefitCents:1000}});
  assert.equal(noReturn.paybackMonths,null);assert.equal(noReturn.roiPercent,'-195.00');
  const noCapital=await call('mirror.preview',{economics:{...m.economics,upfrontCents:0}});
  assert.equal(noCapital.roiPercent,null);assert.equal(noCapital.paybackMonths,0);
  assert.equal((await call('mirror.preview',{economics:{...m.economics,upfrontCents:1,monthlyBenefitCents:100_000_000_000,monthlyOpportunityCents:0,monthlyVariableCents:0,months:120}})).roiPercent,'1199999999999900.00');
  const command={id:m.id,version:saved.version,kind:'proposal',due:future,finance:funds(1000)};
  const d=await call('mirror.convert',command);
  assert.equal(d.projectId,p);assert.equal(d.hypothesis,saved.goal);assert.equal(d.falsifier,saved.validation);
  assert.equal((await call('mirror.convert',command)).id,d.id);assert.equal((await call('ledger')).records.length,1);
  const updated=(await call('mirror.list')).records[0];
  await rejects(call('mirror.save',{...m,version:updated.version,goal:'小范围试行'}),'REVIEW_CLOSED');
});
test('四个训练场景可各自改焦点、施压、背景和轮数；逐轮中英策略与红线跟随作答，恢复后保留评分',async()=>{
  const {call}=fixture(),set=new Set();const list=await call('dialogue.list');
  for(const scene of Object.keys(list.scenes)) {
    const start=await call('dialogue.start',{id:randomUUID(),config:config(scene,{rounds:2,angle:1})});
    set.add(start.next.challenge);
    const cmd={id:start.id,version:start.version,turnId:randomUUID(),move:'evidence',reply:strong};
    const first=await call('dialogue.turn',cmd);assert.ok(first.turns[0].score.total>20);
    assert.ok(first.next.challengeEn);assert.notEqual(first.next.en,start.next.en);assert.notEqual(first.next.redLine,start.next.redLine);
    assert.deepEqual(await call('dialogue.get',{id:start.id}),first);
    assert.equal((await call('dialogue.turn',cmd)).turns.length,1);
    await rejects(call('dialogue.turn',{...cmd,move:'concede'}),'ID_CONFLICT');
    await rejects(call('dialogue.turn',{...cmd,turnId:randomUUID()}),'VERSION_CONFLICT');
    const done=await call('dialogue.turn',{id:start.id,version:first.version,turnId:randomUUID(),move:'concede',reply:'I agree.'});
    assert.equal(done.next,null);assert.equal(done.turns[1].score.crossed,true);assert.ok(done.turns[1].score.total<done.turns[0].score.total);
    assert.equal(done.average,Math.round((done.turns[1].score.total+done.turns[0].score.total)/2));
    await rejects(call('dialogue.turn',{...cmd,version:done.version,turnId:randomUUID()}),'DIALOGUE_COMPLETE');
  }
  assert.equal(set.size,4);
  const a=await call('dialogue.start',{id:randomUUID(),config:config('etiquette',{background:'双方对时差理解不同'})});
  const b=await call('dialogue.start',{id:randomUUID(),config:config('etiquette',{background:'资源有限',pressure:'ultimatum'})});
  assert.notEqual(a.next.challenge,b.next.challenge);
  const cmd={version:1,turnId:randomUUID(),move:'ask',reply:strong};
  const agreed=await call('dialogue.turn',{id:a.id,...cmd}),weak=await call('dialogue.turn',{id:b.id,...cmd,reply:'I agree.'});
  assert.notEqual(agreed.next.challenge,weak.next.challenge);assert.notEqual(agreed.turns[0].score.total,weak.turns[0].score.total);
  const pledged=await call('dialogue.turn',{id:a.id,version:agreed.version,turnId:randomUUID(),move:'evidence',reply:'We guarantee the outcome.'});
  assert.equal(pledged.turns[1].score.crossed,true);assert.equal(pledged.turns[1].score.points.boundary,0);
  assert.match(pledged.next.redLine,/承诺/);
});
test('可持久化自定义模板及幂等修改，拒绝有敏感字段的背景、逐轮答复、思维镜和复盘材料',async()=>{
  const {call}=fixture(),c=config(),id=randomUUID();
  const t=await call('dialogue.template.save',{id,version:0,title:'复盘学习计划',config:c});
  assert.equal((await call('dialogue.list')).templates.length,1);
  const change={id,version:t.version,title:'小范围试行',config:{...c,pressure:'ultimatum',goal:'pause'}};
  assert.equal((await call('dialogue.template.save',change)).version,2);
  assert.equal((await call('dialogue.template.save',change)).version,2);
  await rejects(call('dialogue.template.save',{...change,config:c}),'VERSION_CONFLICT');
  for(const background of ['客户实名 测试某企业','unit price 12 USD','sk-'+ 'x'.repeat(22),'合同原件']) {
    await rejects(call('dialogue.start',{id:randomUUID(),config:{...c,background}}),'PRIVACY_BLOCKED');
  }
  await rejects(call('decision.create',{...basic(),company_id:'2'}),'PRIVACY_BLOCKED');
  await rejects(call('mirror.save',{...mirror(),alternative:'报价 128 元'}),'PRIVACY_BLOCKED');
  const s=await call('dialogue.start',{id:randomUUID(),config:c});
  await rejects(call('dialogue.turn',{id:s.id,version:s.version,turnId:randomUUID(),move:'ask',reply:'unit price 12 USD'}),'PRIVACY_BLOCKED');
  const d=await call('decision.create',basic());
  await rejects(call('decision.review',submitReview(d,{evidence:'某客户合同原件'})),'PRIVACY_BLOCKED');
  assert.equal((await call('dialogue.get',{id:s.id})).turns.length,0);
});
