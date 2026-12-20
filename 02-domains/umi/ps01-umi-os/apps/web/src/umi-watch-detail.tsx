import {useState,type ComponentType} from 'react';
import {UsagePanel} from './umi-ai-panels';
import {businessReasons,rejectedFeed,watchGroup,watchTitle,type Watch} from './umi-watch-status';
import {desks,labels,name,tone} from './umi-watch-labels';

const metricNames=['数据新鲜度','采集覆盖率','有效率','连续重复率','实质新增率','证据完整性','结构可解析性','API 成本异常','下游业务转化'];
const shanghai=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function stamp(value?:string|null){
  return value&&Number.isFinite(Date.parse(value))?<time dateTime={value}>{shanghai.format(new Date(value))}</time>:'未取得';
}
function service(w:Watch){
  if(w.expiredReading)return '等待重查';
  if(w.id==='umi')return '本机自检';
  if(w.probeStale)return '探测已过期';
  if(w.reachability==='offline')return '未连接';
  if(w.reachability==='unready')return '未就绪';
  if(w.reachability==='auth')return '可达 · 需登录';
  if(w.reachability==='online')return '可达';
  return '身份待核';
}
function evidence(w:Watch){
  if(!w.at)return '尚无凭据';
  if(w.freshness==='invalid')return '时间异常';
  if(w.freshness==='expired'||w.freshness==='aged')return '已过期';
  if(w.lastOnly)return '上次记录';
  if(w.freshness==='current')return '时限内';
  return '时效待核';
}
function advice(w:Watch){
  const group=watchGroup(w);
  if(w.expiredReading)return '页面会自动重查。下方记录仅供回看。';
  if(rejectedFeed(w))return '请在来源端核对回执时间和内容，暂缓采信下方指标。';
  if(w.probeStale||w.reachability==='unverified')return '来源服务身份待核，确认前请勿直连。';
  if(group==='未连接')return '来源服务当前未连接，如需使用请先确认服务已启动。';
  if(group==='待核')return w.lastOnly?'上次记录仅供参考，请等下一轮回报。':
    !w.at?'等待本轮回报，页面会自动更新。':'请核对系统时钟和核查基准。';
  if(group==='任务失效')return w.freshness==='expired'?'核对最近一次运行，确认监工是否中断。':
    w.id==='umi'?'检查本机自检与数据库连接，稍后核对下一轮结果。':'请核对本轮执行记录。';
  if(group==='质量下降')return '请核对下方缺项，避免把未覆盖的部分当成零。';
  return group==='真实无变化'?'本轮与上轮对照后未发现变化。':'本轮核查通过，范围见下方说明。';
}

type LaunchButton=ComponentType<{w:Watch;submitted:(target:string)=>void}>;
function WatchRecord({w,submitted,Launch}:{w:Watch;submitted:(target:string)=>void;Launch:LaunchButton}){
  const [usageOpen,setUsageOpen]=useState(false);
  const desk=desks[w.id],self=w.id==='umi',group=watchGroup(w);
  const warning=group==='待核'||group==='未连接'||w.freshness==='expired'||w.freshness==='aged';
  const scope=w.evidence==='签名运行回执'?'仅核对来源签名回执中的运行指标':desk?.scope;
  const reasons=businessReasons(w);
  return <>
    <section className={'umi-watch-verdict '+tone(w)} aria-label="监工结论">
      <div className="umi-inspection" role="status" aria-atomic="true">
        <h3>{name(w)}</h3><span className={'mwb-status-pill '+tone(w)}>{watchTitle(w)}</span>
      </div>
      {reasons.length>0&&<ul className="umi-fleet-alerts">{reasons.map(reason=><li key={reason}>{reason}</li>)}</ul>}
      <p>{advice(w)}</p>
      {!self&&<Launch w={w} submitted={submitted}/>}
    </section>
    <dl className="umi-fleet-facts" aria-label="最近核查 · 北京时间">
      <div><dt>本机服务</dt><dd>{service(w)}{!w.expiredReading&&!w.probeStale&&w.probeMs!=null&&<small> · {w.probeMs} ms</small>}</dd></div>
      <div><dt>{self?'自检时间':'探测时间'} · 北京</dt><dd>{stamp(self?w.at:w.probeAt)}</dd></div>
      <div><dt>凭据时效</dt><dd>{evidence(w)}{w.windowSeconds!=null&&<small> · 时限 {w.windowSeconds} 秒</small>}</dd></div>
      <div><dt>回执时间 · 北京</dt><dd>{stamp(w.at)}</dd></div>
    </dl>
    <div className="umi-watch-evidence">
      <h4>{warning?(w.at?'上次指标 · 仅供核对':'等待凭据'):'本轮指标'}<small>{w.evidence??'等待来源回报'}{w.durationMs!=null?' · '+w.durationMs+' ms':''}</small></h4>
      {scope&&<p>{scope}</p>}
      <dl className="umi-fleet-metrics" aria-label="九项指标">{metricNames.map((key,i)=>{
        const raw=w.metrics[key]||'待核';
        const value=self&&i===8?'不适用':i===8&&raw==='本轮无到期机会'?'本轮无机会记录':raw;
        return <div key={key}><dt>{key}</dt><dd className={value==='待核'?'is-unknown':''}>{value}</dd></div>;
      })}</dl>
    </div>
    {desk&&<><button type="button" className="mwb-btn-secondary" aria-expanded={usageOpen}
      onClick={()=>setUsageOpen(!usageOpen)}>{usageOpen?'收起':'查看'}本台 AI 分池用量</button>
      {usageOpen&&<UsagePanel desk={desk.pool} label={desk.name}/>}</>}
  </>;
}

export function WatchDetails({rows,id,select,current=true,unavailable=false,Launch}:{
 rows:Watch[];id?:string;select:(id:string)=>void;Launch:LaunchButton;current?:boolean;unavailable?:boolean;
}){
  const [sent,markSent]=useState('');
  const w=rows.find(row=>row.id===id);
  if(unavailable)return <p role="status">监工状态待核，正在等待下一次更新。</p>;
  if(!current)return <p role="status">正在重新核对监工状态…</p>;
  if(!id&&!w)return <p>尚无监工记录。</p>;
  return <div className="umi-watch-detail">
    <div role="group" aria-label="监工工作台" className="umi-watch-switch">
      {rows.map(r=><button type="button" key={r.id} aria-pressed={r.id===id} className={tone(r)}
        aria-label={(r.id==='umi'?'中枢 · ':'')+name(r)+' · '+watchTitle(r)} onClick={()=>select(r.id)}>
        <span>{desks[r.id]?.short??r.label}</span><small>{labels[watchGroup(r)]}</small></button>)}
    </div>
    {sent&&<p role="status" className="umi-note">已提交打开「{sent}」的请求，切台无法撤回。请核对来源窗口。</p>}
    {w?<WatchRecord key={[w.id,w.reachability,w.probeStale===true,w.expiredReading===true].join('/')} w={w} submitted={markSent} Launch={Launch}/>:
      <p role="status">{id&&desks[id]?.name||'所选工作台'}本轮数据暂缺。可选择其他台，或等待更新。</p>}
  </div>;
}
