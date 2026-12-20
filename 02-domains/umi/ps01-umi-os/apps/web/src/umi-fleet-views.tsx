import {accountRead} from './tab-account';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {dueTime,enterprise,monthDay,stationNames,taskGroups,taskRefs,taskStation,urgency} from './umi-fleet';
import type {FleetTask} from './umi-fleet';
import './umi-fleet.css';
import {umiRequest} from './umi-request';

type Destination={availability:'online'|'auth'|'offline'|'unverified'|'unready';url:string;key:string};
type Guide={label:string;result?:Destination;message:string;path:string};
function sourceHint(result:Destination){
  if(result.availability==='unready')return '来源服务已响应但尚未就绪，请稍后重新检查。';
  if(result.availability==='unverified')return '来源服务身份待核，核实前请勿直连。';
  if(result.availability!=='offline')return '';
  return '来源服务当前未连接，确认可用后重新检查。';
}
function SourceGuide({guide,close,retry}:{guide:Guide;close:()=>void;retry:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [copied,setCopied]=useState('');
  useEffect(()=>{
    const before=document.activeElement as HTMLElement|null;
    const el=dialog.current;el?.showModal();
    return ()=>{el?.close();if(before?.isConnected)before.focus({preventScroll:true});};
  },[]);
  const copy=async()=>{
    if(!guide.result)return;
    try{await navigator.clipboard.writeText(guide.result.url);setCopied('已复制地址');}
    catch{
      const field=document.createElement('textarea');
      field.value=guide.result.url;field.setAttribute('aria-hidden','true');field.className='umi-copy-buffer';
      dialog.current?.append(field);field.select();
      try{setCopied(document.execCommand('copy')?'已复制地址':'请允许浏览器复制地址后重试。');}
      catch{setCopied('请允许浏览器复制地址后重试。');}
      finally{field.remove();}
    }
  };
  const result=guide.result,verified=result&&['online','auth'].includes(result.availability);
  const blockedPopup=verified&&result.key!=='3';
  return <dialog ref={dialog} className="mwb-drawer umi-drawer umi-source-guide" aria-label={guide.label+'入口'} onCancel={e=>{e.preventDefault();close();}}>
    <header><h2>{guide.label}</h2><button type="button" aria-label="关闭入口引导" onClick={close}>关闭</button></header>
    <div className="mwb-drawer-body"><p>{guide.message}</p>{verified&&<p className="umi-note">总控菜单 <kbd>[{result.key}]</kbd> · {new URL(result.url).host}</p>}</div>
    <footer className="mwb-decision-bar">{copied&&<span role="status">{copied}</span>}
      {verified&&<button type="button" className="mwb-btn-secondary" onClick={()=>void copy()}>复制地址</button>}
      {blockedPopup?<a className="mwb-btn-primary" href={result.url} target="_blank" rel="noopener noreferrer" onClick={close}>打开来源</a>:
      <button type="button" className="mwb-btn-secondary" onClick={retry}>重新检查</button>}</footer>
  </dialog>;
}
export function useSourceLaunch(unverifiedAt?:string|null,onDispatch?:()=>void){
  const [guide,setGuide]=useState<Guide|null>(null),[loading,setLoading]=useState(false);
  const generation=useRef(0),locked=useRef(false),suspended=useRef(false),sent=useRef(false);
  const [receipt,setReceipt]=useState('');
  useLayoutEffect(()=>{
    // Unmount can lag a visibility event by a render. Invalidate any lookup
    // or pending CSRF read in the event itself, before its promise resumes.
    const pause=()=>{
      suspended.current=true;
      // The desktop may already be opening. Never unlock an in-flight
      // dispatch just because focus moved to the requested window.
      if(sent.current)return;
      generation.current++;locked.current=false;
      setGuide(null);setLoading(false);
    };
    const resume=()=>{suspended.current=document.visibilityState!=='visible';};
    const visibility=()=>{if(document.visibilityState!=='visible')pause();else resume();};
    resume();
    window.addEventListener('pagehide',pause);
    window.addEventListener('pageshow',resume);
    document.addEventListener('visibilitychange',visibility);
    return ()=>{
      suspended.current=true;
      window.removeEventListener('pagehide',pause);
      window.removeEventListener('pageshow',resume);
      document.removeEventListener('visibilitychange',visibility);
    };
  },[]);
  useLayoutEffect(()=>()=>{generation.current++;locked.current=false;sent.current=false;},[unverifiedAt]);
  useLayoutEffect(()=>{
    setLoading(false);
    // Keep a safe retry dialog readable. Retire links confirmed by an earlier observation.
    setGuide(last=>last?.result&&['online','auth'].includes(last.result.availability)?null:last);
  },[unverifiedAt]);
  useEffect(()=>{
    if(!receipt||loading||guide)return;
    let timer:ReturnType<typeof setTimeout>;
    const pause=()=>clearTimeout(timer);
    const resume=()=>{pause();if(!suspended.current)timer=setTimeout(()=>setReceipt(''),6000);};
    resume();
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('pageshow',resume);
    window.addEventListener('pagehide',pause);
    return ()=>{
      pause();document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('pageshow',resume);window.removeEventListener('pagehide',pause);
    };
  },[receipt,loading,guide]);
  const launch=async(path:string,label:string)=>{
    if(locked.current||suspended.current||document.visibilityState!=='visible')return;
    locked.current=true;
    const seq=++generation.current;
    setLoading(true);setGuide(null);setReceipt('');
    try{
      const response=await accountRead(path,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(7000)});
      if(!response.ok)throw Error(response.status===404?'这条来源记录已不可用。':'暂时无法核实入口，请重新检查。');
      const result:Destination=await response.json();response.checkAccount();
      if(seq!==generation.current)return;
      if(result.availability==='online'||result.availability==='auth'){
        const tab=window.open('about:blank','_blank');
        if(tab){tab.opener=null;tab.location.replace(result.url);return;}
      }
      const message=sourceHint(result)||'入口地址已确认，点击打开来源。';
      setGuide({label,result,path,message});
    }catch(e){if(seq===generation.current)setGuide({label,path,message:e instanceof Error&&e.message.startsWith('这条来源')?e.message:'暂时无法核实入口，请重新检查。'});}
    finally{if(seq===generation.current){sent.current=false;locked.current=false;setLoading(false);}}
  };
  return {launch,loading,receipt,guide:guide?<SourceGuide key={guide.path} guide={guide} close={()=>setGuide(null)} retry={()=>void launch(guide.path,guide.label)}/>:null};
}
export function TaskRows({tasks,date,limit,allTasks=tasks}:{tasks:FleetTask[];date:string;limit?:number;allTasks?:FleetTask[]}){
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set());
  const {launch,guide,loading,receipt}=useSourceLaunch(),groups=taskGroups(tasks);
  const labels=useMemo(()=>taskRefs(allTasks),[allTasks]);
  const single=(task:FleetTask)=>{
    const due=urgency(task.due_at,date),station=taskStation(task),id=task.deep_link.split('/').at(-1)!;
    return <button type="button" key={task.deep_link} className={'mwb-row umi-row umi-task '+(station==='external'?'tone-governance':station==='ops'?'tone-ops':'tone-work')}
      data-id={id} disabled={loading} onClick={()=>void launch('/api/umi/task-source/'+task.source_domain+'/'+id,stationNames[station])}>
      <span className="mwb-row-copy"><strong>{task.codename_summary} <span className="mwb-ref-code">{labels.get(task.deep_link)}</span></strong>
        <span className="mwb-row-meta"><time dateTime={task.due_at}>{dueTime(task.due_at)}</time><span>{stationNames[station]} ↗</span></span></span>
      <span className={'mwb-status-pill '+due.tone}>{due.text}</span></button>;
  };
  return <div className="umi-task-groups" aria-busy={loading}>{groups.slice(0,limit??groups.length).map(({key,rows})=>{
    const t=rows[0];if(rows.length===1)return single(t);
    const open=expanded.has(key),station=taskStation(t),desk=stationNames[station];
    return <section className="umi-task-cluster" key={key}><button type="button" className="mwb-cluster-toggle" aria-expanded={open}
      onClick={()=>setExpanded(prev=>{const next=new Set(prev);if(next.has(key))next.delete(key);else next.add(key);return next;})}>
      <span><strong>{enterprise(t)} · {t.codename_summary}</strong><small>{rows.length} 项｜最早 {monthDay(t.due_at)}到期</small></span>
      <span className="umi-cluster-action">{open?'收起':'展开逐条处理'} {open?'−':'＋'}</span></button>
      <button type="button" className="umi-source-link" disabled={loading} onClick={()=>void launch('/api/umi/stations/'+station,desk)}>直达{desk} ↗</button>
      {open&&<div className="umi-cluster-rows">{rows.map(single)}</div>}</section>;
  })}{loading&&!receipt&&<small role="status">正在检查来源入口…</small>}{receipt&&<small role="status">{receipt}</small>}{guide}</div>;
}
