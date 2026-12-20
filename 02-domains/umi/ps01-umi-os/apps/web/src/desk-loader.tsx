import {useEffect,useSyncExternalStore,type ComponentType} from 'react';
import {Modal} from './shared';
import './desk-loader.css';

type Phase='idle'|'loading'|'slow'|'delayed'|'failed';
type Load<T>=T|Phase;

// Each entry owns its code, one in-flight import and its own retry history.
// No callbacks, accounts, drafts or API results are part of this shared state.
export function deskLoader<T extends object>(request:()=>Promise<T>,revision?:string){
  const listeners=new Set<()=>void>();
  let state:Load<T>='idle',retries=0;
  let prepared:Promise<T>|undefined,failedOnce=false;
  const snapshot=()=>state;
  function subscribe(listener:()=>void){
    listeners.add(listener);
    return ()=>{listeners.delete(listener);};
  }
  function announce(next:Load<T>){
    state=next;
    for(const notify of listeners)notify();
  }
  function read():Promise<T>{
    if(failedOnce){
      const url=new URL(import.meta.url);
      const installed=url.searchParams.get('v'),version=revision??installed;
      if(installed&&/^[0-9a-f]{20}$/.test(installed)&&version&&/^[0-9a-f]{20}$/.test(version)){
        // A rejected module URL can be remembered by the browser. Retry only
        // this installed code. A fragment never changes the server request.
        url.pathname=url.pathname.replace(/[^/]+$/,'desk-sections-'+version+'.js');
        url.search='?v='+version;
        url.hash='attempt-'+(++retries);
        return import(/* @vite-ignore */url.href);
      }
    }
    return request();
  }
  // A retiring window may pin definitions while its tab is still alive.
  // Use the same retry URL as an explicit open. Do not mount, open a dialog
  // or replay a pending user intent just because this code became available.
  function prepare(){
    return prepared??=read().catch((error:unknown)=>{
      failedOnce=true;
      prepared=undefined;
      throw error;
    });
  }
  function retain(){
    // One retry for a transient static-file failure before the next release.
    return prepare().catch(()=>prepare());
  }
  function load(){
    if(state!=='idle'&&state!=='failed')return;
    const result=prepare();
    announce('loading');
    const timer=setTimeout(()=>announce('slow'),160);
    const deadline=setTimeout(()=>announce('delayed'),12000);
    function finish(next:T|'failed'){
      clearTimeout(timer);clearTimeout(deadline);announce(next);
    }
    void result.then(finish,()=>finish('failed'));
  }
  function useCode(active:boolean){
    const value=useSyncExternalStore(subscribe,snapshot);
    useEffect(()=>{if(active&&value==='idle')load();},[active,value]);
    return value;
  }
  function Progress({label,phase,close}:{label:string;phase:Phase;close?:()=>void}){
    if(!close&&(phase==='idle'||phase==='loading'))return null;
    const body=<div className="mwb-desk-load" data-autofocus tabIndex={-1}>
      {phase==='failed'?<>
        <p role="alert">{label}载入失败，请检查连接后重试。</p>
        <p className="small muted">若仍无法打开，请先保存其他输入，再重开工作台。</p>
        <button className={close?'primary':'secondary'} type="button"
          aria-label={'重新加载'+label} onClick={load}>重新加载</button>
      </>:phase==='delayed'?<>
        <p role="alert">{label}仍在等待响应。</p>
        <p className="small muted">可以先用其他功能。如果一直打不开，请先保存输入，再从总控坞重开工作台。</p>
      </>:<p role="status">正在打开{label}…</p>}
    </div>;
    return close?<Modal handoff className="mwb-desk-dialog" title={label} close={close}>{body}</Modal>:body;
  }
  function deferred<Props extends object>(label:string,pick:(module:T)=>ComponentType<Props>){
    return function OnDemand(props:Props){
      const value=useCode(true);
      if(typeof value==='object'){
        const View=pick(value);
        return <View {...props}/>;
      }
      const close='close' in props&&typeof props.close==='function'?props.close as ()=>void:undefined;
      return <Progress label={label} phase={value} close={close}/>;
    };
  }
  return {deferred,useCode,Progress,retain};
}
