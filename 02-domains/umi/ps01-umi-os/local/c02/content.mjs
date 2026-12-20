import {createHash} from 'node:crypto';
import {day,scenarios,outcomes,estimateLoss} from '../decision.mjs';

export {day,scenarios,outcomes};
export const personas = {
  steward:'Umi 私人大管家',red:'商业红队反方',negotiator:'跨文化谈判与英语幕僚',coach:'个人能力与复盘助手'
};
export const flags = {personas:true,inbox:false,watchdog:true,redTeam:true,brief:true};
export const initial = {persona:'steward',low:false,flags};
const hash=text=>createHash('sha256').update(text).digest('hex').slice(0,24);
export function exact(obj,keys) {
  if(!obj || Object.keys(obj).sort().join('|')!==[...keys].sort().join('|')) throw Error('INPUT');
}
export function pick(dict,key) {
  if(typeof key!=='string' || !Object.hasOwn(dict,key)) throw Error('INPUT');
  return dict[key];
}
function calendar(s) {
  return typeof s==='string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
}
export function makeDecision(input,date=day()) {
  exact(input,['kind','minutes','review_day','cash_cents','exit_cents','recovery_cents','bounded']);
  const {kind,minutes,review_day,cash_cents,exit_cents,recovery_cents,bounded}=input;
  const [label,thesis,counter,verify,stop]=pick(scenarios,kind);
  if(!Number.isInteger(minutes)||minutes<1||minutes>1440 || typeof bounded!=='boolean' ||
    ![cash_cents,exit_cents,recovery_cents].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000) ||
    recovery_cents>cash_cents || !bounded&&(cash_cents+exit_cents+recovery_cents!==0) ||
    !calendar(review_day)||review_day<date) throw Error('INPUT');
  const loss=bounded?'个人现金上限 '+estimateLoss(cash_cents,exit_cents,recovery_cents)+' 元。':'现金敞口待核，先暂停新增支出。';
  const body=['---','type: decision','date: '+date,'review_due: '+review_day,'persona: red-team','tags: [Umi/决策]','---','','# '+label,'',
    '## 要验证的假设',thesis+'。','','## 商业红队反例',counter+'。','','## 最坏损失',loss+' 时间上限 '+minutes+' 分钟。企业损失回原系统核算。','',
    '## 止损线',stop+'。触及个人现金或时间上限即暂停。','','## 验证与复盘',verify+'。在 '+review_day+' 对照实际结果完成复盘。',''].join('\n');
  const id=hash(JSON.stringify([kind,minutes,review_day,cash_cents,exit_cents,recovery_cents,bounded,date]));
  return {id,label,due:review_day,created:date,body,name:'C02_'+date+'_'+kind+'_'+id+'.md'};
}
export function reviewRecord(d,result,date=day()) {
  const label=pick(outcomes,result);
  const name=d.name.slice(0,-3)+'_'+date+'_'+result+'.md';
  const body=['---','type: decision-review','date: '+date,'outcome: '+result,'tags: [Umi/复盘]','---','','# '+d.label+' · 复盘','',
    '原判断 [['+d.name.slice(0,-3)+']]','','约定复核日 '+d.due+'。本次记录的结果为“'+label+'”。',''].join('\n');
  return {name,body};
}
export function dailyCounts(raw) {
  const keys=['today_tasks','focus_tasks','overdue_tasks','open_commitments','tomorrow_items'];
  if(!raw || !calendar(raw.date) || !keys.every(k=>Array.isArray(raw[k])) ||
    !Number.isSafeInteger(raw.review_counts?.done_last_7) || raw.review_counts.done_last_7<0) return null;
  return {date:raw.date,today:raw.today_tasks.length,focus:raw.focus_tasks.length,overdue:raw.overdue_tasks.length,
    commitments:raw.open_commitments.length,tomorrow:raw.tomorrow_items.length,done:raw.review_counts.done_last_7};
}
export function brief(period,date,counts,context) {
  const heading=pick({morning:'早间简报',evening:'晚间复盘'},period);
  const lines=counts ? (period==='morning'?[
    '今天有 '+counts.today+' 件任务，其中重点 '+counts.focus+' 件。',
    '逾期 '+counts.overdue+' 件，待兑现承诺 '+counts.commitments+' 件。'
  ]:['近七天完成 '+counts.done+' 件，当前仍有 '+counts.overdue+' 件逾期。','明日有 '+counts.tomorrow+' 项安排，待兑现承诺 '+counts.commitments+' 件。']):
    ['个人工作台统计暂未核实，请打开「今天」核对。'];
  lines.push(context.due===null?'企业待办待核。':'今天及逾期的企业回链 '+context.due+' 条。',
    context.reviews===null?'决策复盘未启用。':'到期尚待复盘 '+context.reviews+' 条。',
    context.trouble===null?'监工已收起。':context.pending==null||context.disconnected==null?'需关注的工作台 '+context.trouble+' 个。':
      '监工发现异常 '+context.trouble+' 台，待核 '+context.pending+' 台，未连接 '+context.disconnected+' 台。');
  const body=['---','type: '+period+'-brief','date: '+date,'tags: [Umi/简报]','---','','# '+heading,'',...lines.map(s=>'- '+s),''].join('\n');
  return {heading,lines,body,name:'C02_'+date+'_'+period+'_'+hash(body)+'.md'};
}
