import {flatJSON} from '../privacy-gate/gate.mjs';
import {diagnose} from './watchdog.mjs';

export const desks = Object.freeze({umi:'个人工作台',work:'业务协同通道',radar:'信息采集通道',ops:'执行核验通道',external:'外部提醒通道'});
const counts = ['expected','attempted','parsed','valid','evidenced','compared','added','http406','repeat_runs','window_runs','api_cost','opportunities','converted'];
export function receipt(raw, now=Date.now()) {
  const run = flatJSON(raw);
  if (typeof run.observed_at !== 'string' || !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(run.observed_at) ||
      !Number.isFinite(Date.parse(run.observed_at)) || Date.parse(run.observed_at)>now ||
      new Date(run.observed_at).toISOString() !== run.observed_at.replace(/(\d\d:\d\d:\d\d)Z$/,'$1.000Z') ||
      Object.keys(run).some(k=> k==='observed_at'?false:k==='failed'?typeof run[k]!=='boolean':
        !counts.includes(k) || (run[k]!==null && !(Number.isSafeInteger(run[k]) && run[k]>=0)))) throw Error('INVALID_RECEIPT');
  run.observed_at=new Date(run.observed_at).toISOString();
  return run;
}
export function fleet(policies, receipts, now=Date.now()) {
  return Object.entries(desks).map(([id,label])=>{
    const run=receipts[id]??null, policy=policies[id];
    const report=diagnose(run,policy,now);
    return {id,label,at:run?.observed_at??null,...report,
      reasons:!policy?['尚未登记本工作台的核查基准']:!run?['尚未收到可信运行凭据']:report.reasons};
  });
}
