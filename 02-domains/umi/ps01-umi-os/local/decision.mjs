import {createHash} from 'node:crypto';

// Red-team templates are deliberately closed. No typed names, terms, prices or attachments.
export const scenarios={
  trial:['扩大试用','本地通过后，换一台设备也能稳定复现','同机测试可能掩盖异机恢复失败或移动端权限差异','在隔离设备复现场景并恢复一份测试备份','缺任一项证据就维持本机范围'],
  radar:['追加核查','补采能缩小盲区','拦截页可能再次被解析成空结果','逐个核对缺口，保留可比较的双端证据','仍不可比就保持未知，停止据此调策略'],
  quote:['报价评估','报价假设经得起履约风险','退货和汇率压力可能吞掉贡献','回原系统核算压力情景，复核交付条件','贡献或履约边界不清就暂缓正式报价'],
  reject:['拒单评估','放弃订单能保护资源','缩小范围也许可以改善交付且保住合作','回原系统比较缩量、延期与放弃的后果','替代方案没有核过就暂缓拒单'],
  tool:['专项投入评估','预期需求可覆盖不可回收前期投入','合作意向可能没有后续转化，专项投入也无法复用','回原系统核对已确认需求及退出责任','需求或损失上限无法确认就暂停专项投入'],
  budget:['预算评估','新增投入有可验证的收益','近期改善可能来自季节变化，追加投入可能没有回报','核对基线与小范围试行结果','效果无法归因或触及投入上限就停止追加']
};
export const outcomes={pending:'证据未齐，维持待核',support:'实际结果支持假设',refute:'实际结果推翻假设',stop:'已触及止损条件'};
export const day=(ms=Date.now())=>new Date(ms+8*3600000).toISOString().slice(0,10);
function reject(){throw Error('DECISION_REJECTED');}
const choice=(o,s)=>typeof s==='string'&&Object.hasOwn(o,s)?o[s]:reject();
const date=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\d$/.test(s)&&
  Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;

// In cents: all additional committed spending + separate exit cost − secured recovery.
// No revenue forecast, hoped-for resale or unbounded liability belongs in a finite bound.
export function estimateLoss(committed,exit,recovered){
  if (![committed,exit,recovered].every(n=>Number.isSafeInteger(n)&&n>=0)||recovered>committed)reject();
  const cents=BigInt(committed)+BigInt(exit)-BigInt(recovered);
  return String(cents/100n)+'.'+String(cents%100n).padStart(2,'0');
}
const cash={
  none:[0,0,0], personal:[10000,2500,0], unknown:null
};
const hash=body=>createHash('sha256').update(body).digest('hex').slice(0,24);

export function decision(input,today=day()){
  if(Object.keys(input).sort().join(',')!=='exposure,kind,minutes,review_day')reject();
  const {kind,exposure,minutes,review_day}=input;
  const [label,thesis,counter,verify,stop]=choice(scenarios,kind), a=choice(cash,exposure);
  if(![15,30,60,120].includes(minutes)||!date(today)||!date(review_day)||review_day<today)reject();
  const loss=a?'个人试验现金上限 '+estimateLoss(...a)+' 元（新增投入 '+a[0]/100+' + 单独退出支出 '+a[1]/100+' − 保证收回 '+a[2]/100+'）。':'现金敞口未封顶，最大现金损失待核，暂停付费。';
  const body=[
    '# 创业者决策日志 · '+label,'',
    '记录日 '+today+'　复核日 '+review_day+'　负责人 本人　#Umi/决策','',
    '## 当前要判断的事','',
    '是否继续做“'+label+'”的最小验证？当前仅在本机测试。原系统审批和实际业务结果待核。','',
    '## 假设与预期','',thesis+'。预期在复核日前能取得以下证据。'+verify+'。','',
    '## 红队反例与止损','',counter+'。'+stop+'。超过时间或支出上限也立即停止。','',
    '## 这次验证的最大损失','',loss+' 另计最多 '+minutes+' 分钟，时间不折现。',
    '以上是试验假设，未发生费用承诺。企业整体损失仍待核，须在原系统单独测算。','',
    '## 下一步','',verify+'。替代方案是维持现状，暂缓投入。复核时对照假设另存结果，保留本页。',
    '涉及对外承诺、付款或放行，由本人另行决定。',''
  ].join('\n');
  return {body,name:'DEC_'+review_day+'_'+kind+'_'+hash(body)+'.md'};
}
export function meta(name){
  const m=typeof name==='string'&&/^(?:DEC|SQ6)_(\d{4}-\d\d-\d\d)_([a-z]+)_([0-9a-f]{24})\.md$/.exec(name);
  if(!m||!date(m[1])||!Object.hasOwn(scenarios,m[2]))return null;
  return {name,due:m[1],label:scenarios[m[2]][0],hash:m[3]};
}
export function verified(name,body){
  const info=meta(name);
  if(!info||hash(body)!==info.hash)reject();
  const today=/^记录日 (\d{4}-\d\d-\d\d)　/m.exec(body)?.[1];
  const minutes=Number(/另计最多 (\d+) 分钟/.exec(body)?.[1]);
  const kind=name.split('_')[2];
  if(!date(today)||!Object.keys(cash).some(exposure=>
    decision({kind,minutes,exposure,review_day:info.due},today).body===body))reject();
  return info;
}
export function followup(name,result,today=day()){
  if(!meta(name)||!date(today))reject();
  const label=choice(outcomes,result);
  const body='# 创业者决策复盘\n\n'+today+'　#Umi/复盘\n\n原记录 [['+name.slice(0,-3)+']]\n\n'+
    '本机自报结果为“'+label+'”。原始证据留在原系统。复盘不改变企业审批或待办状态。\n';
  return {body,name:name.slice(0,-3)+'_'+today+'_'+result+'.md'};
}
