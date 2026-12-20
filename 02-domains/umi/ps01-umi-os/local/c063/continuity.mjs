// Owner-only emergency CSV ledger export.
import {day} from '../c02/content.mjs';

const unavailable=()=>{throw Object.assign(Error('CONTINUITY_UNAVAILABLE'),{statusCode:503});};
const labels=['分类','事项','来源','状态','日期','备注','原假设','止损条件','实际结果','回链','已损失（元）','已承诺（元）','退出成本（元）','可收回（元）','上限（元）','剩余（元）'];
function cell(value){
  let text=value==null?'':String(value);
  if(/^[\s\uFEFF]*[=+@\-]|^[\t\r\n]/u.test(text))text="'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}
const yuan=v=>Number.isSafeInteger(v)?(v/100).toFixed(2):'待核';
export function ledgerCsv(tasks,personal,{records,budget}){
  const rows=[labels];
  for(const t of tasks)rows.push(['外部待办',t.codename_summary,t.source_domain,'回源核对',t.due_at,'','','','',t.deep_link]);
  for(const t of personal)rows.push(['个人待办',t.title,'个人工作台',t.data?.state??t.status,t.due_at??t.data?.due_at??t.data?.due_date,t.content]);
  for(const d of records)rows.push(['决策日志',d.title,d.source,d.outcome??'待复盘',d.due,d.evidence,d.hypothesis,d.falsifier,d.outcome,'',
    yuan(d.finance?.realizedCents),yuan(d.finance?.committedCents),yuan(d.finance?.exitCents),yuan(d.finance?.recoveryCents)]);
  rows.push(['试错额度','当前额度','个人账本',budget.unknownCount?'有待核金额':'已核算',day(),
    '未结风险 '+yuan(budget.openCents)+' 元；待核 '+budget.unknownCount+' 笔','','','','',yuan(budget.realizedCents),'','','',yuan(budget.capCents),yuan(budget.remainingCents)]);
  return '\uFEFF'+rows.map(row=>labels.map((_,i)=>cell(row[i])).join(',')).join('\r\n')+'\r\n';
}
async function allTasks(read){
  const result=[],seen=new Set();let cursor='';
  do{
    const r=await read('/api/v1/actions?kind=TASK&limit=50'+(cursor?'&cursor='+cursor:''));
    if(r.status!==200||!Array.isArray(r.value?.items))unavailable();
    result.push(...r.value.items);cursor=r.value.has_more?r.value.next_cursor:'';
    if(r.value.has_more&&(!/^[A-Za-z0-9_-]{1,1600}$/.test(cursor)||seen.has(cursor)))unavailable();
    seen.add(cursor);
  }while(cursor);
  return result;
}
export function registerContinuity(owner,{list,read,c03}){
  owner.get('/api/umi/emergency-ledger.csv',async(req,reply)=>{
    const [tasks,personal,decisions]=await Promise.all([list(),allTasks(route=>read(route,req.headers.cookie)),c03.exportLedger(req.headers.cookie)]);
    return reply.header('Content-Type','text/csv; charset=utf-8').header('Cache-Control','private, no-store')
      .header('X-Content-Type-Options','nosniff').header('Content-Disposition','attachment; filename="Monad-workbench-ledger-'+day()+'.csv"')
      .send(Buffer.from(ledgerCsv(tasks,personal,decisions)));
  });
}
