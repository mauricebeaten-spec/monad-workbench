import {useLayoutEffect,useState} from 'react';
import {useSourceLaunch} from './umi-fleet-views';
import './umi-ai.css';
import {useSections,SectionsProgress} from './on-demand';
import {priorityWatch,watchCounts,watchRank,watchTitle,type Watch} from './umi-watch-status';

import {desks,labels,launchName,name,tone,tones} from './umi-watch-labels';

export function WatchLead({rows}:{rows:Watch[]}){
  const top=priorityWatch(rows);
  if(!top||watchRank(top)>=4)return null;
  return <span className={'umi-watch-lead '+tone(top)}>先查{name(top)} · {watchTitle(top)}</span>;
}
export function WatchCounts({rows}:{rows:Watch[]}){
  const totals=watchCounts(rows);
  if(!rows.length)return <span className="umi-caption">尚无监工记录</span>;
  return <span className="umi-states">{(Object.keys(totals) as (keyof typeof totals)[]).map(key=>totals[key]>0?
    <span key={key} className={'mwb-status-pill '+tones[key]}><i aria-hidden="true"/>{labels[key]} <b className="mwb-num">{totals[key]}</b></span>:null)}</span>;
}
export function WatchRows({rows,open}:{rows:Watch[];open:(id:string)=>void}){
  return <div className="umi-fleet-rows">{rows.map(w=><button type="button" key={w.id} onClick={()=>open(w.id)}>
    <span>{name(w)}</span><span className={'mwb-status-pill '+tone(w)}>{watchTitle(w)} ›</span></button>)}</div>;
}

type LaunchProps={w:Watch;submitted:(target:string)=>void};
function SourceLaunch({w,submitted}:LaunchProps){
  const destination=launchName(w);
  const available=['online','auth'].includes(w.reachability??'')&&!w.probeStale;
  const {launch,guide,loading,receipt}=useSourceLaunch(available?undefined:w.probeAt,()=>submitted(destination));
  return <>
    <button type="button" className="mwb-btn-secondary umi-watch-open" disabled={loading||w.expiredReading}
        onClick={()=>void launch('/api/umi/stations/'+w.id,destination)}>
        {w.expiredReading?'等待重新核查':loading?'正在检查入口…':available?'打开'+destination+' ↗':'核验后打开'+destination}</button>
    {receipt&&<p role="status">{receipt}</p>}
    {guide}
  </>;
}

// Keep the live summary and current reasons readable even if a cold tab
// cannot retrieve the optional inspector. No launch intent is queued here.
export function WatchDetails(props:{rows:Watch[];initialId?:string;current?:boolean;unavailable?:boolean}){
  const {rows,initialId,unavailable,current=true}=props;
  const part=useSections(true);
  // A stale sample or a slow import must never silently switch the station
  // behind a launch button. Fill the first choice once, then wait for the owner.
  const [choice,choose]=useState(initialId);
  const target=choice??(current&&!unavailable?priorityWatch(rows)?.id:undefined);
  useLayoutEffect(()=>{if(choice===undefined&&target)choose(target);},[choice,target]);
  if(typeof part==='object')return <part.WatchDetails {...props} id={target} select={choose} Launch={SourceLaunch}/>;
  if(unavailable)return <p role="status">监工状态待核，正在等待下一次更新。</p>;
  if(!current)return <p role="status">正在重新核对监工状态…</p>;
  const first=rows.find(r=>r.id===target);
  return <>
    {first&&<section className={'umi-watch-verdict '+tone(first)}>
      <div className="umi-inspection"><h3>{name(first)}</h3><span>{watchTitle(first)}</span></div>
      {first.reasons.length>0&&<ul className="umi-fleet-alerts">{first.reasons.map(s=><li key={s}>{s}</li>)}</ul>}
    </section>}
    {!first&&target&&<p role="status">{desks[target]?.name??'所选工作台'}本轮数据暂缺，正在等待更新。</p>}
    <SectionsProgress label="监工详情" phase={part}/>
  </>;
}
