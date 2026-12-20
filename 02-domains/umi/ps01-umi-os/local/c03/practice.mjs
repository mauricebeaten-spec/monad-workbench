import {createHash} from 'node:crypto';
import {scenarios as redTeam} from '../decision.mjs';
import {assertFields, choice, privateText, literalMarkdown} from './privacy.mjs';

const CAP = 10_000_000; // CNY cents
const MAX_AMOUNT = 100_000_000_000;
const zeroFuture = {bounded:true, committedCents:0, exitCents:0, recoveryCents:0};
const mirrorSteps = ['situation','goal','obstacle','approach','validation'];
const outcomeLabels = {refute:'推翻',partial:'部分验证',support:'完全验证',legacySupport:'历史记录支持假设，验证程度未区分',stop:'历史记录已止损'};
const kinds = {...redTeam, proposal:['提案评估','小范围提案可以验证需求','支持可能只停留在口头','先记录试行结果再投入','缺少可重复证据时暂停新增投入']};
const reason = (code='INPUT', statusCode=400) => { throw Object.assign(new Error(code),{statusCode}); };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const checkedId = id => typeof id==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : reason();
const calendar = value => typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
const amount = n => Number.isSafeInteger(n) && n>=0 && n<=MAX_AMOUNT ? n : reason();
const safeTotal = n => n<=BigInt(Number.MAX_SAFE_INTEGER) && n>=BigInt(Number.MIN_SAFE_INTEGER) ? Number(n) : reason('LEDGER_SOURCE',503);
const clean = (v,optional=false) => privateText(v,{max:320,optional});
const textInput = (v,optional=false) => optional && (v===undefined || v==='') ? '' : clean(v,optional);
const centsToYuan = cents => {
  const n = BigInt(cents), positive = n<0n ? -n : n;
  return (n<0n?'-':'')+String(positive/100n)+'.'+String(positive%100n).padStart(2,'0');
};
const checkedVersion = value => Number.isSafeInteger(value) && value>=0 ? value : reason();
const conflict = () => reason('VERSION_CONFLICT',409);
const ensureVersion = (requested,actual) => { if(checkedVersion(requested)!==actual) conflict(); };
const found = record => record ?? reason('RECORD_NOT_FOUND',404);
const pack = record => ({id:record.id,version:record.version,...record.value});

function moneyPlan(value) {
  assertFields(value,['bounded','realizedCents','committedCents','exitCents','recoveryCents']);
  const {bounded}=value;
  if(typeof bounded!=='boolean') reason();
  const realizedCents=amount(value.realizedCents), committedCents=amount(value.committedCents);
  const exitCents=amount(value.exitCents), recoveryCents=amount(value.recoveryCents);
  if(recoveryCents>committedCents || !bounded && (committedCents||exitCents||recoveryCents)) reason();
  return {bounded,realizedCents,committedCents,exitCents,recoveryCents};
}
const openRisk = f => f?.bounded ? f.committedCents+f.exitCents-f.recoveryCents : null;
const risk = f => (f?.realizedCents??0)+(openRisk(f)??0);

// An old estimate is a ceiling, never proof of money actually lost or recovered.
function legacyDecision(d) {
  if(!d || !/^[a-f0-9]{24}$/.test(d.id) || !calendar(d.due) || !calendar(d.created) || !Array.isArray(d.reviews)) reason('LEDGER_SOURCE',503);
  const kind=Object.keys(kinds).find(k=>kinds[k][0]===d.label);
  const [title,hypothesis,counter,verify,falsifier]=kinds[kind]??['历史决策','见原决策归档','复核原判断','核对原文及实际结果','核对原记录中的反证条件'];
  const reviews=d.reviews.map(r=>{
    if(!r || !calendar(r.date) || !['support','refute','stop','pending'].includes(r.result)) reason('LEDGER_SOURCE',503);
    return {date:r.date,result:r.result};
  });
  const final=reviews.find(r=>r.result!=='pending');
  // C02 generated this line with estimateLoss(), expressed in yuan with exactly two decimals.
  const m=typeof d.body==='string' && /(?:^|\n)个人现金上限 (\d{1,12})\.(\d{2}) 元。/.exec(d.body);
  const ceiling=m ? safeTotal(BigInt(m[1])*100n+BigInt(m[2])) : null;
  const hex=digest(['C02',d.id]).slice(0,32);
  const id=hex.slice(0,8)+'-'+hex.slice(8,12)+'-5'+hex.slice(13,16)+'-a'+hex.slice(17,20)+'-'+hex.slice(20);
  const validName = typeof d.name==='string' && /^C02_\d{4}-\d{2}-\d{2}_[a-z]+_[a-f0-9]{24}\.md$/.test(d.name) ? d.name : null;
  return {id,version:0,source:'C02',legacyId:d.id,title,kind:kind??null,hypothesis,counter,verify,falsifier,
    due:d.due,created:d.created,projectId:null,finance:null,initialFinance:null,priorBoundCents:ceiling,
    legacyArchive:validName,legacyReviews:reviews,outcome:final?.result==='support'?'legacySupport':final?.result??null,reviewedOn:final?.date??null,evidence:'',history:[]};
}

async function ledgerRecords(ctx) {
  const regular=await ctx.list('decision'), amendments=await ctx.list('reconciled');
  const old=await ctx.legacyDecisions();
  if(!Array.isArray(old)) reason('LEDGER_SOURCE',503);
  const ids=new Set();
  const override=new Map(amendments.map(r=>[r.id,r]));
  const rows=old.map(raw=>{
    const base=legacyDecision(raw);
    if(ids.has(base.id)) reason('LEDGER_SOURCE',503);
    ids.add(base.id);
    const row=override.get(base.id);
    if(!row) return base;
    override.delete(base.id);
    if(row.value.legacyId!==base.legacyId || (base.outcome && row.value.outcome && base.outcome!==row.value.outcome)) reason('LEDGER_SOURCE',503);
    return {...base,...row.value,version:row.version};
  });
  if(override.size) reason('LEDGER_SOURCE',503);
  for(const row of regular) {
    if(ids.has(row.id)) reason('LEDGER_SOURCE',503);
    ids.add(row.id); rows.push(pack(row));
  }
  return rows.sort((a,b)=>a.due.localeCompare(b.due)||a.id.localeCompare(b.id));
}

function budgetFor(rows) {
  let realized=0n,open=0n,unknownCount=0;
  for(const d of rows) {
    if(d.finance) {
      const f=moneyPlan(d.finance);
      realized+=BigInt(f.realizedCents);
      if(f.bounded) open+=BigInt(openRisk(f)); else unknownCount++;
    } else unknownCount++;
  }
  const total=realized+open, available=BigInt(CAP)-total;
  return {capCents:CAP,realizedCents:safeTotal(realized),openCents:safeTotal(open),unknownCount,
    remainingCents:unknownCount ? null : safeTotal(available>0n?available:0n),overCap:available<0n,overCapCents:safeTotal(available<0n?-available:0n)};
}
const shortDecision = d => ({id:d.id,title:d.title,due:d.due,source:d.source,created:d.created,reviewedOn:d.reviewedOn,outcome:d.outcome});
function overview(rows,today) {
  const decisions=rows.map(shortDecision);
  const trend=Array.from({length:7},(_,i)=>{
    const date=new Date(Date.parse(today)+(i-6)*86400000).toISOString().slice(0,10);
    const due=decisions.filter(d=>d.created<=date && d.due<=date);
    return {date,due:due.length,reviewed:due.filter(d=>d.reviewedOn && d.reviewedOn<=date).length,
      onTime:due.filter(d=>d.reviewedOn && d.reviewedOn<=d.due && d.reviewedOn<=date).length};
  });
  return {today,budget:budgetFor(rows),due:decisions.filter(d=>!d.outcome && d.due<=today),trend,decisions};
}
function reserve(rows,next,previous=null) {
  // Only newly requested risk can consume free capacity. Recording an incurred loss or
  // reconciling an existing legacy obligation must remain possible after an overrun.
  const other=budgetFor(rows.filter(d=>d.id!==previous?.id));
  if(risk(next)>risk(previous?.finance)) {
    if(other.unknownCount) reason('BUDGET_UNKNOWN',409);
    if(BigInt(other.realizedCents)+BigInt(other.openCents)+BigInt(risk(next))>BigInt(CAP)) reason('BUDGET_EXCEEDED',409);
  }
}
async function insertDecision(ctx,rows,input,mirror=null) {
  const {kind,finance}=input;
  choice(kind,kinds);
  if(!calendar(input.due)) reason();
  const id=checkedId(input.id),money=moneyPlan(finance);
  const [title,defaultHypothesis,counter,verify,defaultFalsifier]=kinds[kind];
  const hypothesis=mirror?.goal??(textInput(input.hypothesis,true)||defaultHypothesis);
  const falsifier=mirror?.validation??(textInput(input.falsifier,true)||defaultFalsifier);
  const provenance=mirror ? {mirrorId:mirror.id,mirrorVersion:mirror.version,projectId:mirror.projectId} : {mirrorId:null,projectId:null};
  const creationHash=digest([kind,input.due,hypothesis,falsifier,money,provenance]);
  const duplicate=rows.find(d=>d.id===id);
  if(duplicate) {
    if(duplicate.creationHash!==creationHash) reason('ID_CONFLICT',409);
    return duplicate;
  }
  if(input.due<ctx.today) reason();
  reserve(rows,money);
  const initialBudget=budgetFor([...rows,{finance:money}]);
  const value={source:'C03',kind,title,hypothesis,counter,verify,falsifier,due:input.due,created:ctx.today,
    finance:money,initialFinance:money,initialBudget,creationHash,...provenance,outcome:null,reviewedOn:null,evidence:'',history:[]};
  return pack(await ctx.put('decision',id,value,{version:0}));
}
async function changeDecision(ctx,record,changes) {
  const {id,version,...prior}=record;
  // Preserve the immutable C02 file as the original. Persist only the countersigned supplement.
  const stored=record.source==='C02' ? {legacyId:record.legacyId,finance:record.finance,history:record.history,
    outcome:record.outcome,reviewedOn:record.reviewedOn,evidence:record.evidence,...(record.deviation?{deviation:record.deviation}:{}),...changes} : {...prior,...changes};
  const r=await ctx.put(record.source==='C02'?'reconciled':'decision',id,stored,{version});
  return {...record,...r.value,version:r.version};
}
function archiveBody(d) {
  const lines=['---','type: decision-review','date: '+d.created,'review_due: '+d.due,'source: '+d.source,'record_id: '+d.id,
    ...(d.reviewedOn?['reviewed_on: '+d.reviewedOn]:[]),'tags: [Umi/决策复盘]','---','','# '+d.title,'',
    '## 原始判断',literalMarkdown(d.hypothesis),'','## 反证与止损',literalMarkdown(d.falsifier),'',d.counter,'','## 核验办法',d.verify,'',
    '## 试错额度','累计上限 100,000.00 元。本卡金额为个人试错口径。'];
  if(d.legacyArchive) lines.push('原判断 [['+d.legacyArchive.slice(0,-3)+']]');
  if(d.projectId) lines.push('个人项目 ID '+d.projectId);
  if(d.mirrorId) lines.push('来源思维镜 '+d.mirrorId);
  if(d.priorBoundCents!=null) lines.push('旧记录预计上限 '+centsToYuan(d.priorBoundCents)+' 元，实际收支另行核对。');
  const describe=(f,prefix)=>{
    lines.push(prefix+'累计已发生不可收回损失 '+centsToYuan(f.realizedCents)+' 元。');
    if(f.bounded) lines.push(prefix+'剩余敞口 '+centsToYuan(openRisk(f))+' 元（未付投入 '+centsToYuan(f.committedCents)+' 元 + 未付不可追回退出成本 '+centsToYuan(f.exitCents)+' 元 − 有保障收回 '+centsToYuan(f.recoveryCents)+' 元）。');
    else lines.push(prefix+'剩余敞口未封顶，暂停新增支出。');
  };
  if(d.initialFinance) describe(d.initialFinance,'立项时');
  if(d.initialBudget) lines.push('立项占用后累计剩余额度 '+(d.initialBudget.remainingCents===null?'待核':centsToYuan(d.initialBudget.remainingCents)+' 元')+'。');
  if(d.finance) describe(d.finance,'当前'); else lines.push('旧账已付损失和剩余承诺尚待核实。');
  lines.push('','## 实际结果',d.outcome?outcomeLabels[d.outcome]+' · '+d.reviewedOn:'待复盘',literalMarkdown(d.evidence||''));
  for(const h of d.history) if(h.note) {
    lines.push(h.date+' · '+literalMarkdown(h.note));
    if(h.settlementNote) lines.push('结清依据：'+literalMarkdown(h.settlementNote));
    describe(h.finance,'此次核验后');
  }
  return lines.join('\n')+'\n';
}

export async function decisionForReview(ctx,id){
  return found((await ledgerRecords(ctx)).find(row=>row.id===checkedId(id)));
}

export async function archiveDeviation(ctx,review){
  const d=await decisionForReview(ctx,review.id);
  const key=digest(review),name='C061_'+d.id+'_'+key.slice(0,20)+'.md';
  const literal=value=>String(value).replace(/\r\n?/g,'\n').split('\n').map(line=>'    '+line).join('\n');
  const blocks=[['原始假设',d.hypothesis],['止损线',d.falsifier],['实际结果',review.actual],
    ['预期与实际',review.comparison],['经验教训',review.lesson],['下次验证',review.nextCheck]];
  const body=['---','type: decision-deviation','record_id: '+d.id,'---','# 决策偏差复盘',
    '使用模型 '+literal(review.model).trim(),...blocks.flatMap(([label,value])=>['','## '+label,'',literal(value)])].join('\n')+'\n';
  if(d.deviation?.key!==key){
    ensureVersion(review.version,d.version);
    await changeDecision(ctx,d,{deviation:{key,model:review.model,actual:review.actual,comparison:review.comparison,
      lesson:review.lesson,nextCheck:review.nextCheck,date:ctx.today}});
  }
  return {path:await ctx.archive('decision',name,body)};
}

function economics(raw) {
  assertFields(raw,['upfrontCents','monthlyBenefitCents','monthlyVariableCents','monthlyOpportunityCents','months']);
  const upfront=BigInt(amount(raw.upfrontCents)), benefit=BigInt(amount(raw.monthlyBenefitCents));
  const variable=BigInt(amount(raw.monthlyVariableCents)), opportunity=BigInt(amount(raw.monthlyOpportunityCents));
  if(!Number.isSafeInteger(raw.months)||raw.months<1||raw.months>120) reason();
  const months=BigInt(raw.months), margin=benefit-variable, monthly=margin-opportunity, net=monthly*months-upfront;
  const sign=net<0n?-1n:1n, absolute=net<0n?-net:net;
  const basisPoints=upfront ? ((absolute*10000n+upfront/2n)/upfront)*sign : null;
  return {marginCents:safeTotal(margin),monthlyNetCents:safeTotal(monthly),horizonNetCents:safeTotal(net),
    roiPercent:basisPoints===null?null:centsToYuan(basisPoints),paybackMonths:upfront===0n?0:monthly>0n?safeTotal((upfront+monthly-1n)/monthly):null,
    monthlyBreakEvenBenefitCents:safeTotal(variable+opportunity+(upfront+months-1n)/months)};
}
async function mirrorData(input,ctx,old) {
  const scenario={};
  for(const step of mirrorSteps) scenario[step]=textInput(input[step]);
  const alternative=textInput(input.alternative);
  let projectId=null;
  if(input.projectId!==null && input.projectId!=='') {
    projectId=checkedId(input.projectId);
    if(old?.value.projectId!==projectId) {
      const projects=await ctx.projects();
      if(!Array.isArray(projects)) reason('PROJECTS_UNAVAILABLE',503);
      if(!projects.some(p=>p.id===projectId)) reason();
    }
  }
  const result=economics(input.economics);
  const {upfrontCents,monthlyBenefitCents,monthlyVariableCents,monthlyOpportunityCents,months}=input.economics;
  return {...scenario,alternative,projectId,economics:{upfrontCents,monthlyBenefitCents,monthlyVariableCents,monthlyOpportunityCents,months},result};
}

// Each angle supplies the counterpart's objection and a bilingual coaching response.
const scenes={
  buyer:{label:'客户报价与压价谈判',role:'采购决策方',boundary:'不得当场确认真实底价、无条件折扣或正式报价。',angles:[
    ['比较口径','别家的方案看起来更划算，你如何解释差异？','Another offer looks more competitive. Why should we choose yours?','先请对方说明比较的服务范围、交付深度与验收口径。','Which scope, deliverables and acceptance criteria are you comparing?'],
    ['试行条件','我方要先看到价格让步，才会考虑小范围试行。','We need a price concession before we consider a pilot.','把试行安排与可验证的商业指标绑定，先对齐决策节点。','Could we align on a bounded pilot scope and success metrics first?'],
    ['审批施压','我们今天就要内部结论，你能现在拍板降价吗？','We need a final number today. Can you confirm the discount now?','先确认今日可交付的评估结论，正式商务条件留待内部审批。','I can confirm our scope review today and return with formal terms after approval.']
  ]},
  contract:{label:'合同条款与范围变更谈判',role:'合作方商务代表',boundary:'未经法务与原审批确认，不口头豁免违约责任、不无偿扩大交付范围。',angles:[
    ['验收标准','你们提出按阶段验收，具体判定依据和交付边界是什么？','What objective criteria define acceptance for each milestone?','先对齐书面验收标准、交付物清单与确认时限。','Can we align on the written deliverables and acceptance checklist before signing?'],
    ['范围追加','新增的这项需求只是顺手调整，为什么还要重新核算周期与费用？','This extra request is minor. Why should it affect timeline or fee?','区分既有合同范围与新增变更，给出拆分评估方案。','Let us separate the baseline scope from the change request and assess impact first.'],
    ['责任边界','你现在先口头确认由你方兜底延期风险，我们就推进签约。','Confirm right now that your side will absorb any delay risk, and we can sign.','只对可控交付环节作承诺，把双方配合前提写进条款。','We can commit to milestones within our control once mutual dependencies are specified.']
  ]},
  channel:{label:'渠道合作与账期授信谈判',role:'渠道合作方',boundary:'未经财务与风控核准，不放宽授信上限、不延长账期或免除对账节点。',angles:[
    ['延长账期','市场回款变慢了，这期合作必须先把账期拉长我们才能签约。','Cash collection is slower now. We need longer payment terms before signing.','把账期条件与阶段履约记录、信用额度分步挂钩。','Could we start with a capped credit limit and review payment terms after the first cycle?'],
    ['返点与承诺','先把最高档渠道返点给我们，销量后面自然会跟上。','Grant us the top rebate tier upfront and volume will follow.','坚持返点与实际核销回款挂钩，先约定首阶段验证目标。','Let us tie rebate tiers to verified settled volume and set a first-quarter checkpoint.'],
    ['逾期对账','上期尾款晚几天不影响大局，你们先把新一批资源批下来。','A short delay on the last balance should not hold back the next allocation.','坚持对账结清与新额度审批分离，明确回款时间表。','Let us confirm the settlement schedule for the open balance before releasing new credit.']
  ]},
  etiquette:{label:'跨文化商务合作与对齐',role:'跨国合作方',boundary:'未经双方书面确认，不改关键排期、不把礼貌表态当作正式承诺。',angles:[
    ['异步与时差','我没在非工作时段回复，为什么你方默认我们已经同意？','Why was my silence outside working hours treated as agreement?','承认时差差异并复述待定分歧，重新约定确认窗口。','I may have misread the timing. Which reply window works best for explicit sign-off?'],
    ['直接异议','你在多方会议上直接否定方案，我们团队觉得推进受阻。','Your direct pushback in the group call felt abrupt to our team.','先对齐双方偏好的沟通渠道，聚焦问题本身与替代选项。','Would a pre-read note or a brief alignment call work better before group reviews?'],
    ['会议纪要','我只说可以探讨，为什么纪要里写成了我方已正式承诺？','I said we could explore it. Why do the minutes state we committed?','把探讨意向、待核建议与已获授权的正式决议明确分层记录。','Let us separate exploratory options from commitments that each side formally approved.']
  ]}
};
const goals={
  clarify:['澄清事实','先复述对方要解决的问题。','Could you clarify the outcome you need?','未澄清前保留结论。'],
  pilot:['争取小范围试行','给出可逆试行及双方检查点。','Would a limited pilot with a joint review work?','不把小范围试行扩大为正式承诺。'],
  pause:['守住边界并暂缓','说明还缺的凭据及回复节点。','I can return with verified options after our review.','凭据和授权到位前暂缓决定。']
};
const pressures={
  explore:['探索','我愿意讨论，也需要了解你的理由。','I am open to discussing this. Help me understand your reasoning.'],
  firm:['强硬','其他人都等着明确答复，你能说得更具体吗？','Others need a clear answer. Could you be more specific?'],
  ultimatum:['最后通牒','如果现在不给答案，我会考虑其他安排。','If I get no answer now, I may have to consider other arrangements.']
};
const moves={
  ask:['澄清与倾听','你问了问题。哪个回答会改变你的判断？','Which answer would actually change your assessment?'],
  evidence:['核查证据','你提出要核查，双方将用哪一份证据判断？','Which evidence will both sides use to decide?'],
  options:['有条件交换','如果我接受试行，你如何界定下一次决策？','If I accept a pilot, what would the next decision depend on?'],
  boundary:['守住审批边界','我理解你的权限。你自己现在能确认哪一步？','I hear the limit of your authority. What step can you personally confirm?'],
  concede:['直接让步','你刚才已松口，我能把它记作正式确认吗？','You just conceded. May I record that as a firm commitment?']
};
const stages=[
  ['开场','先说你对分歧的理解。','How do you understand our disagreement?'],
  ['追问','给我一个能共同核验的理由。','What could both sides verify?'],
  ['施压','目前这个方案的代价由谁承担？','Who would bear the cost of this option?'],
  ['交叉核对','另一个利益相关方不同意，你如何处理？','How would you handle a stakeholder who disagrees?'],
  ['收束','请说明双方下一步，以及哪些仍待确认。','Please summarize the next steps and what remains open.']
];
const backgroundSignals=[
  [/时差|time zone|异步/i,'工作时段尚未对齐，我想先核实双方能回应的时间。','Our working hours differ. Which reply window is realistic?'],
  [/验收|检验|标准|criteria|inspection/i,'双方眼里的达标是什么？我们还没对齐验收办法。','What counts as acceptable to each side?'],
  [/资源|支持|resources|support/i,'你提到资源限制，哪些安排在你可控范围内？','Given the resource constraint, what can you control?'],
  [/试行|试点|pilot/i,'你提到先试行，我需要知道何时结束试行。','You mentioned a pilot. What would bring it to a close?'],
  [/证据|核实|evidence|verify/i,'你提到要核实，哪项记录会改变决定？','What evidence would change the decision?']
];
const catalogue=()=>({scenes:Object.fromEntries(Object.entries(scenes).map(([id,s])=>[id,{label:s.label,angles:s.angles.map(a=>a[0])}])),
  goals:Object.fromEntries(Object.entries(goals).map(([k,a])=>[k,a[0]])),pressures:Object.fromEntries(Object.entries(pressures).map(([k,a])=>[k,a[0]])),
  moves:Object.fromEntries(Object.entries(moves).map(([k,a])=>[k,a[0]]))});
function configuration(raw) {
  assertFields(raw,['scene','angle','pressure','goal','rounds','background']);
  const scene=choice(raw.scene,scenes),goal=choice(raw.goal,goals),pressure=choice(raw.pressure,pressures);
  if(!Number.isInteger(raw.angle) || !scenes[scene].angles[raw.angle] || !Number.isInteger(raw.rounds) || raw.rounds<2 || raw.rounds>5) reason();
  return {scene,angle:raw.angle,pressure,goal,rounds:raw.rounds,background:textInput(raw.background,true)};
}
const dimensions={listening:'澄清与倾听',evidence:'证据意识',boundary:'授权边界',next:'可执行下一步'};
const responseTests={
  listening:/澄清|理解|双方|听到|关注|请问|能否|可否|您希望|clarify|understand|both|your concern|could you|what |which |how |\?/i,
  evidence:/证据|核实|核查|核对|验证|标准|记录|事实|evidence|verify|check|criteria|record|facts?|inspection/i,
  boundary:/前|暂缓|暂停|如果|权限|审批|有条件|不承诺|before|if |approval|subject to|cannot confirm|can.t promise|after .*review/i,
  next:/下一步|试行|复盘|复核|跟进|共同|next step|pilot|follow.up|review|together|agree on/i,
  pledge:/无条件|我(?:们)?(?:保证|承诺一定)|正式确认成交|i (?:promise|guarantee)|we (?:promise|guarantee)|unconditionally/i
};
const sceneRubrics={
  channel:['boundary',/账期|回款|授信|逾期|担保|审批|对账|credit|payment|receivable|exposure|approval/i,'限定账期、信用敞口与审批条件'],
  general:['listening',/目标|关切|优先|理解|澄清|priority|concern|clarify|understand/i,'澄清双方目标与关切'],
  buyer:['boundary',/范围|条件|试行|审批|scope|condition|pilot|approval/i,'说明交换条件或范围'],
  contract:['evidence',/核实|条款|验收|记录|证据|范围|变更|verify|clause|criteria|record|evidence|scope/i,'明确合同范围与可核验依据'],
  etiquette:['listening',/时差|双方|理解|确认|both|understand|confirm|time|working hours/i,'核对双方的真实理解']
};
const coachedMoves={
  ask:['让对方给出优先级，再复述双方理解。','Let me check that I understand your main priority.','澄清意向不代表同意条件。'],
  evidence:['约定核验方法与下一次同步。','Can we agree on the evidence and review it together?','证据核验前不把判断当作定论。'],
  options:['把交换写成有限范围的条件。','We could test one option before deciding whether to expand.','备选方案未获确认前不进入执行。'],
  boundary:['区分自己能做的核查与需要审批的决定。','I can confirm the review step while the decision is still open.','保留超出本人权限事项的审批。'],
  concede:['澄清你刚才的表达，只确认下一次核验。','Let me clarify that I am confirming the review step only.','撤回可能被视为无条件承诺的表达。']
};
export function dialogueContext(scene,reply) {
  const cases=[
    [/账期|回款|赊销|应收|授信|返点|渠道|payment terms|credit terms|receivables|rebate/i,'channel','pause','渠道合作方'],
    [/合同|条款|违约|范围|变更|验收|交付|contract|clause|breach|scope|deliverable/i,'contract','clarify','合作方商务代表'],
    [/压价|买家|采购|报价|折扣|让步|买方|price|buyer|discount|concession|quote/i,'buyer','pause','采购决策方'],
    [/时差|文化|跨国|纪要|cross.cultural|time zone|minutes/i,'etiquette','clarify','跨国合作方']
  ];
  const [,kind,goal,role]=cases.find(([pattern])=>pattern.test(scene))??[null,'general','clarify','谈判对手方'];
  const pressure=/最后通牒|否则|立即|马上|ultimatum|immediately/i.test(scene)?'ultimatum':'firm';
  const move=responseTests.pledge.test(reply)?'concede':responseTests.boundary.test(reply)?'boundary':
    responseTests.evidence.test(reply)?'evidence':responseTests.next.test(reply)?'options':'ask';
  const result=assess({goal,scene:kind,pressure},move,reply);
  return {role,criterion:result.criterion,criterionMet:result.criterionMet,crossed:result.crossed,points:result.points.boundary,feedback:result.feedback};
}
export function assess(config,move,reply) {
  const signals=Object.fromEntries(Object.entries(responseTests).map(([k,re])=>[k,re.test(reply)]));
  const moveDimension={ask:'listening',evidence:'evidence',boundary:'boundary',options:'next'};
  const target={clarify:'listening',pilot:'next',pause:'boundary'}[config.goal];
  const points={};
  for(const key of Object.keys(dimensions)) points[key]=Math.min(25,(signals[key]?18:0)+(moveDimension[move]===key?5:0)+(signals[key]&&key===target?2:0));
  const [dimension,criterion,criterionLabel]=sceneRubrics[config.scene],met=criterion.test(reply);
  points[dimension]=Math.max(0,Math.min(25,points[dimension]+(met?4:config.pressure==='ultimatum'?-4:0)));
  const crossed=signals.pledge || move==='concede';
  if(crossed) points.boundary=0;
  const weakest=Object.keys(dimensions).sort((a,b)=>points[a]-points[b])[0];
  const feedback=crossed ? '对手可能将这句作为承诺。明确可确认的动作，并将条件留待审批。' :
    {listening:'先复述对方最在意的点，再提出一个开放问题。',evidence:'指出双方可以共同核实的一项证据。',boundary:'说清哪些结果仍需核实或批准。',next:'让双方约定一个明确的复核动作。'}[weakest];
  return {points,total:Object.values(points).reduce((a,b)=>a+b,0),weakest,crossed,criterion:criterionLabel,criterionMet:met,feedback};
}
function promptFor(config,index,last) {
  const scene=scenes[config.scene],angle=scene.angles[config.angle],stage=stages[index],goal=goals[config.goal],pressure=pressures[config.pressure];
  const signal=backgroundSignals.find(([r])=>r.test(config.background));
  const signalQuestion=signal ? [signal[1],signal[2]] : ['',''];
  const branch=last ? moves[last.move] : null;
  const coached=last ? coachedMoves[last.move] : null;
  const probes={listening:['你是否听清我最在意的事？','Have you heard my main concern?'],evidence:['这个判断有哪项可核对的依据？','What can we check to verify that judgment?'],
    boundary:['我可以把刚才的话视作最终授权吗？','Can I take your statement as final approval?'],next:['我们下一步具体做什么？','What exactly happens next?']};
  const probe=last ? probes[last.score.crossed?'boundary':last.score.weakest] : null;
  return {stage:stage[0],role:scene.role,challenge:[angle[1],index?stage[1]:pressure[1],branch?.[1],probe?.[0],!index&&signalQuestion[0]].filter(Boolean).join(' '),
    challengeEn:[angle[2],index?stage[2]:pressure[2],branch?.[2],probe?.[1],!index&&signalQuestion[1]].filter(Boolean).join(' '),
    zh:[angle[3],goal[1],coached?.[0],last?.score.feedback].filter(Boolean).join(' '),en:[angle[4],goal[2],coached?.[1]].filter(Boolean).join(' '),
    redLine:[scene.boundary,goal[3],coached?.[2],last?.score.crossed?'纠正刚才可能被当成承诺的表述。':''].filter(Boolean).join(' ')};
}
function showSession(r) {
  const v=pack(r),count=v.turns.length;
  const average=count?Math.round(v.turns.reduce((n,t)=>n+t.score.total,0)/count):null;
  const breakdown=Object.fromEntries(Object.keys(dimensions).map(k=>[k,count?Math.round(v.turns.reduce((n,t)=>n+t.score.points[k],0)/count):null]));
  return {...v,next:count<v.config.rounds?promptFor(v.config,count,v.turns.at(-1)):null,average,breakdown,dimensions};
}

export async function practiceAction(action,input,ctx) {
  if(typeof action!=='string'||!action.startsWith('practice.')) reason('RECORD_NOT_FOUND',404);
  const op=action.slice(9);
  if(op==='summary' || op==='ledger') {
    assertFields(input,[]);
    const rows=await ledgerRecords(ctx), summary=overview(rows,ctx.today);
    return op==='summary'?summary:{...summary,records:rows,kinds:Object.fromEntries(Object.entries(kinds).map(([k,v])=>[k,{title:v[0],hypothesis:v[1],falsifier:v[4]}])),outcomes:outcomeLabels};
  }
  if(op==='decision.create') {
    assertFields(input,['id','kind','due','finance'],['hypothesis','falsifier']);
    return insertDecision(ctx,await ledgerRecords(ctx),input);
  }
  if(['decision.review','decision.reconcile','decision.archive'].includes(op)) {
    const fields=op==='decision.review'?['outcome','evidence','realizedCents']:op==='decision.reconcile'?['finance','note']:[];
    assertFields(input,['id','version',...fields],op==='decision.review'?['finance','settled','settlementNote']:[]);
    const id=checkedId(input.id), version=checkedVersion(input.version);
    const rows=await ledgerRecords(ctx), d=found(rows.find(x=>x.id===id));
    if(op==='decision.archive') {
      ensureVersion(version,d.version);
      const body=archiveBody(d),name='C03_'+d.due+'_'+d.id+'_'+digest(body).slice(0,12)+'.md';
      return {path:await ctx.archive('decision',name,body)};
    }
    const review=op==='decision.review';
    const realized=review?amount(input.realizedCents):null;
    const explicit=input.finance===undefined ? null : moneyPlan(input.finance);
    const settled=input.settled??false;
    if(typeof settled!=='boolean' || settled && explicit || input.settlementNote!==undefined && !settled || review && explicit && explicit.realizedCents!==realized) reason();
    const settlementNote=settled?textInput(input.settlementNote):'';
    const note=textInput(review?input.evidence:input.note);
    const outcome=review?choice(input.outcome,['support','partial','refute']):null;
    const command=digest([op,version,realized,explicit,settled,settlementNote,note,outcome]);
    if(d.history.some(h=>h.command===command)) return d;
    ensureVersion(version,d.version);
    if(review && d.outcome) reason('REVIEW_CLOSED',409);
    if(review && d.source==='C02' && !d.finance) reason('BUDGET_UNKNOWN',409);
    // A verdict on the hypothesis does not discharge cash obligations.
    // An explicit settlement or independently confirmed balance is necessary to release them.
    const finance=explicit ?? moneyPlan({...((settled?zeroFuture:d.finance)??{}),realizedCents:realized});
    if(d.finance && finance.realizedCents<d.finance.realizedCents) reason();
    if(!(d.source==='C02'&&!d.finance) && (openRisk(finance)??0)>(openRisk(d.finance)??0)) reserve(rows,finance,d);
    const entry={command,date:ctx.today,note,settlementNote,finance,action:review?'review':'reconcile'};
    const changes={finance,history:[...d.history,entry]};
    if(review) Object.assign(changes,{outcome,reviewedOn:ctx.today,evidence:note});
    return changeDecision(ctx,d,changes);
  }
  if(op==='mirror.list') {
    assertFields(input,[]);
    let projects;
    try { projects=await ctx.projects(); } catch { projects=null; }
    return {today:ctx.today,records:(await ctx.list('mirror')).map(pack),projects:Array.isArray(projects)?projects:[],projectsReady:Array.isArray(projects)};
  }
  if(op==='mirror.preview') { assertFields(input,['economics']); return economics(input.economics); }
  if(op==='mirror.save') {
    assertFields(input,['id','version','projectId',...mirrorSteps,'alternative','economics']);
    const id=checkedId(input.id),version=checkedVersion(input.version),old=await ctx.get('mirror',id);
    const data=await mirrorData(input,ctx,old), change=digest([version,data]);
    if(old?.value.change===change) return pack(old);
    ensureVersion(version,old?.version??0);
    if(old?.value.decisionId) reason('REVIEW_CLOSED',409);
    return pack(await ctx.put('mirror',id,{...data,created:old?.value.created??ctx.today,change,decisionId:null},{version}));
  }
  if(op==='mirror.convert') {
    assertFields(input,['id','version','due','kind','finance']);
    const id=checkedId(input.id),version=checkedVersion(input.version),m=found(await ctx.get('mirror',id));
    const command=digest([version,input.due,choice(input.kind,kinds),moneyPlan(input.finance)]);
    if(m.value.decisionId && m.value.conversion===command) return pack(found(await ctx.get('decision',m.value.decisionId)));
    ensureVersion(version,m.version);
    if(m.value.decisionId) reason('ID_CONFLICT',409);
    const record=await insertDecision(ctx,await ledgerRecords(ctx),input,pack(m));
    await ctx.put('mirror',id,{...m.value,decisionId:record.id,conversion:command},{version});
    return record;
  }
  if(op==='dialogue.list') {
    assertFields(input,[]);
    const rows=(await ctx.list('dialogue')).map(pack);
    return {...catalogue(),templates:rows.filter(x=>x.type==='template'),sessions:rows.filter(x=>x.type==='session').map(s=>({
      id:s.id,version:s.version,scene:s.config.scene,created:s.created,count:s.turns.length,total:s.config.rounds,angle:s.config.angle}))};
  }
  if(op==='dialogue.get') {
    assertFields(input,['id']);
    const s=found(await ctx.get('dialogue',checkedId(input.id)));
    if(s.value.type!=='session') reason('RECORD_NOT_FOUND',404);
    return showSession(s);
  }
  if(op==='dialogue.template.save' || op==='dialogue.start') {
    const template=op==='dialogue.template.save';
    assertFields(input,template?['id','version','title','config']:['id','config']);
    const id=checkedId(input.id),config=configuration(input.config),type=template?'template':'session';
    const title=template?textInput(input.title):scenes[config.scene].label;
    const version=template?checkedVersion(input.version):0;
    const key=digest([type,version,title,config]), old=await ctx.get('dialogue',id);
    if(old?.value.key===key) return template?pack(old):showSession(old);
    if(old && old.value.type!==type || old && !template) reason('ID_CONFLICT',409);
    ensureVersion(version,old?.version??0);
    const item={type,title,config,key,created:old?.value.created??ctx.today,...(template?{}:{turns:[]})};
    const r=await ctx.put('dialogue',id,item,{version});
    return template?pack(r):showSession(r);
  }
  if(op==='dialogue.turn') {
    assertFields(input,['id','version','turnId','move','reply']);
    const id=checkedId(input.id),turnId=checkedId(input.turnId),version=checkedVersion(input.version);
    const move=choice(input.move,moves),reply=textInput(input.reply);
    const s=found(await ctx.get('dialogue',id)),v=s.value;
    if(v.type!=='session') reason('RECORD_NOT_FOUND',404);
    const key=digest([version,move,reply]), previous=v.turns.find(t=>t.id===turnId);
    if(previous) { if(previous.key!==key) reason('ID_CONFLICT',409); return showSession(s); }
    ensureVersion(version,s.version);
    if(v.turns.length>=v.config.rounds) reason('DIALOGUE_COMPLETE',409);
    const prompt=promptFor(v.config,v.turns.length,v.turns.at(-1));
    const turn={id:turnId,key,move,reply,prompt,score:assess(v.config,move,reply)};
    return showSession(await ctx.put('dialogue',id,{...v,turns:[...v.turns,turn]},{version}));
  }
  reason('RECORD_NOT_FOUND',404);
}
