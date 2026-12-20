import {flatJSON} from '../privacy-gate/gate.mjs';
import {types} from 'node:util';

const names=['数据新鲜度','采集覆盖率','有效率','连续重复率','实质新增率','证据完整性','结构可解析性','API 成本异常','下游业务转化'];
const counts=['expected','attempted','parsed','valid','evidenced','compared','added','http406','repeat_runs','window_runs','api_cost','opportunities','converted'];
const whole=n=>Number.isSafeInteger(n)&&n>=0;
function snapshot(value,keys) {
  if(!value || types.isProxy(value) || Object.getPrototypeOf(value)!==Object.prototype) return null;
  const result=Object.create(null);
  for(const k of Reflect.ownKeys(value)){
    const d=Object.getOwnPropertyDescriptor(value,k);
    if(!keys.includes(k) || !Object.hasOwn(d,'value'))return null;
    result[k]=d.value;
  }
  return result;
}
const utc=s=>typeof s==='string' && /^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === (s.includes('.')?s:s.replace('Z','.000Z'));

export function diagnose(run,policy,now=Date.now()){
  run=snapshot(run,[...counts,'observed_at','failed']);
  policy=snapshot(policy,['expected','api_budget','max_age_seconds']);
  const metrics=Object.fromEntries(names.map(n=>[n,'待核']));
  const reasons=[];
  const out=(state,why)=>({state,metrics,reasons:why?[why,...reasons]:reasons});
  const fail=why=>out('任务失效',why);
  if (!policy || !whole(policy.expected) || !policy.expected || !whole(policy.max_age_seconds) ||
      !policy.max_age_seconds || !whole(policy.api_budget) || !whole(now)) return fail('任务基准无效');
  if (!run) return fail('没有本轮运行凭据');
  if (run.failed===true) return fail('执行报错');
  if (run.failed!=null && run.failed!==false ||
      !utc(run.observed_at) || Date.parse(run.observed_at)>now ||
      counts.some(k=>run[k]!=null&&!whole(run[k]))) return fail('凭据格式或时间异常');
  const {expected,attempted,parsed,valid,evidenced,compared,added,http406,repeat_runs,window_runs,api_cost,opportunities,converted}=run;
  const age=(now-Date.parse(run.observed_at))/1000;
  const ratio=(n,d)=>n==null||d==null||!d?'待核':n+'/'+d;
  const values=[Math.floor(age)+' 秒',ratio(attempted,policy.expected),ratio(valid,attempted),ratio(repeat_runs,window_runs),
    ratio(added,compared),ratio(evidenced,valid),ratio(parsed,attempted),
    api_cost==null?'待核':api_cost+' / '+policy.api_budget+' 分',
    converted===0&&opportunities===0?'本轮无到期机会':ratio(converted,opportunities)];
  names.forEach((name,i)=>{metrics[name]=values[i];});
  if (http406>0) reasons.push('HTTP 406 拒绝 '+http406+' 次，受阻部分未知');
  if (expected!==policy.expected || window_runs===0 ||
      [[attempted,expected],[parsed,attempted],[valid,parsed],[valid,attempted],[evidenced,valid],
       [compared,valid],[added,compared],[added,valid],[repeat_runs,window_runs],[converted,opportunities]]
        .some(([a,b])=>a!=null&&b!=null&&a>b)) return fail('分母或计数矛盾');
  if (age>2*policy.max_age_seconds) return fail('超过两个核查窗口');
  if (!attempted || parsed===0 || !valid) return fail('没有可用对象');
  if (age>policy.max_age_seconds) reasons.push('数据过期');
  if (counts.some(k=>run[k]==null)) reasons.push('有指标待核');
  if (attempted<expected || valid<expected || parsed<expected) reasons.push('采集、解析或有效对象不全');
  if (compared!==expected || evidenced!==expected) reasons.push('对照基线或逐项证据不全');
  if (repeat_runs>0) reasons.push('重复使用旧采集凭据');
  if (api_cost>policy.api_budget) reasons.push('API 费用超出本轮预算');
  if (opportunities>0 && converted===0) reasons.push('到期机会尚无下游转化');
  if (reasons.length) return out('质量下降');
  return out(added===0?'有效核查后真实无变化':'正常运行');
}

// Supply a trusted policy separately. Report only counts and fixed reason strings.
if (import.meta.main) {
  try {
    let buf='';
    for await(const part of process.stdin.setEncoding('utf8')) {
      buf+=part;
      if(buf.length>8192)throw Error();
    }
    const report=diagnose(buf.trim()?flatJSON(buf):null,flatJSON(process.argv[2]));
    console.log(JSON.stringify(report));
    process.exitCode=report.state==='任务失效'?2:report.state==='质量下降'?1:0;
  } catch { console.log(JSON.stringify({...diagnose(null,null),reasons:['指标输入异常']}));process.exitCode=2; }
}
