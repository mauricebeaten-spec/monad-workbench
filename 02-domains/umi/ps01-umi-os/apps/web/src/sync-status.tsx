import {useEffect,useState,useRef} from 'react';
import {activeSync} from './offline-runtime';
import {rawApi} from './shared';
import {readOnlyView,dailyMode,coreWrites} from './read-only-view';

export function SyncStatus({open}:{open:()=>void}){
 if(coreWrites)return <button type="button" className="text-button" onClick={open} aria-label="同步与提醒" title="查看与设置提醒"><span><span className="toolbar-wide">同步与</span>提醒</span></button>;
 return <SyncIndicators open={open}/>;
}
function SyncIndicators({open}:{open:()=>void}){
 const[state,setState]=useState({pending:0,conflicts:0,online:navigator.onLine});const[due,setDue]=useState<number|null>(null),[dueError,setDueError]=useState(false);const dueRequest=useRef<Promise<{items:{status:string}[]}>|null>(null);
 useEffect(()=>{let alive=true;const poll=async()=>{if(document.hidden||!navigator.onLine)return;const request=dueRequest.current??rawApi<{items:{status:string}[]}>('/api/v1/reminders');dueRequest.current=request;try{const result=await request;if(alive){setDue(result.items.filter(r=>r.status!=='ACKNOWLEDGED').length);setDueError(false);}}catch{if(alive){setDue(null);setDueError(true);}}finally{if(dueRequest.current===request)dueRequest.current=null;}};void poll();const timer=setInterval(()=>void poll(),10000);return()=>{alive=false;clearInterval(timer);};},[]);
 useEffect(()=>{let live=true;const read=async()=>{const c=activeSync,ops=c?.store?await c.store.all<any>('outbox_operations'):[];if(live)setState({pending:ops.length,conflicts:ops.filter(o=>o.state==='CONFLICT').length,online:navigator.onLine&&!c?.transportUnavailable});};const refresh=()=>void read();window.addEventListener('mwb-sync-state',refresh);window.addEventListener('online',refresh);window.addEventListener('offline',refresh);refresh();return()=>{live=false;window.removeEventListener('mwb-sync-state',refresh);window.removeEventListener('online',refresh);window.removeEventListener('offline',refresh);};},[]);
 return <button className="text-button" onClick={open} aria-label="同步与提醒" title="仅查询已存提醒，不运行对账；不表示完整提醒覆盖。">{dailyMode&&'日常模式（待实测） · '}{readOnlyView?'只读查看 · 设备与同步未启动':!state.online?'离线 · 仅显示安全缓存':state.conflicts?`${state.conflicts} 项同步冲突`:state.pending?`${state.pending} 项待同步`:due===null?(dueError?'提醒读取失败':'提醒读取中…'):`同步与提醒 · 已存 ${due} 项（未对账）`}</button>;
}
