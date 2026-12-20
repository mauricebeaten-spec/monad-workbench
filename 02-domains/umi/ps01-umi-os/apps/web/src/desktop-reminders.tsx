import {useEffect, useRef, useState} from 'react';
import {api} from './shared';
import {accountRead} from './tab-account';
import {RuleDetail} from './reminder-rule-detail';
import {DueNotices} from './due-notices';
import {readDeadline} from './session-access';

type Due = {id:string; row_version:number; due_at:string; occurrence_id:string|null; schedule_version:number; title?:string; space_name?:string};
type Feed = {view:string; items:Due[]; next_cursor:string|null};
type Seen = Record<string, 'shown'|'ack'>;
const minute = 60_000;
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const keyOf = (r:Due) => r.id+'/'+r.row_version+'/'+Date.parse(r.due_at);
const marker = (actor:string) => 'mwb.desktop-reminders.v1/'+encodeURIComponent(actor)+'/';
const notificationTitle=(row:Due)=>row.title||'工作台提醒';
function timeLabel(at:string,timezone:string){
  return new Date(at).toLocaleString('zh-CN',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
}
function readSeen(key:string,strict=false):Seen {
  try{
    const value=JSON.parse(localStorage.getItem(key)||'{}');
    if(!value||typeof value!=='object'||Array.isArray(value)||
       Object.values(value).some(v=>v!=='shown'&&v!=='ack'))throw Error('INVALID_DELIVERY_MARKERS');
    return value;
  }catch(e){if(strict)throw e;return {};}
}

async function notifications(tag?:string){
  const reg=await navigator.serviceWorker?.getRegistration();
  return reg?reg.getNotifications(tag?{tag}:{}):[];
}
// This channel only closes old views. It carries no content, credentials or
// permissions and cannot sign a user in. Reopening always requires a fresh read.
const accountChannel='mwb-reminder-owner-ended-v1';
const documentId=globalThis.crypto?.randomUUID?.()??String(performance.timeOrigin)+'/'+performance.now();
export function watchAccountEnd(actor:string,closed:()=>void){
  try{
    const channel=new BroadcastChannel(accountChannel);
    channel.onmessage=e=>{if(e.data?.actor===actor&&e.data.source!==documentId)closed();};
    return ()=>channel.close();
  }catch{return ()=>{};}
}
export async function dismissAccountReminders(actor:string|null|undefined,announce=true){
  if(!actor)return;
  window.dispatchEvent(new CustomEvent('mwb-reminder-account-ended',{detail:actor}));
  if(announce){
    // BroadcastChannel also delivers to other channel objects in this same
    // document. A per-document marker prevents a refresh invalidating itself.
    try{
      const channel=new BroadcastChannel(accountChannel);
      channel.postMessage({actor,source:documentId});channel.close();
    }catch{/* The fresh read under the lock still rejects a stale principal. */}
  }
  if(!('serviceWorker' in navigator))return;
  const scope=marker(actor);
  const close=async()=>{for(const n of await readDeadline(notifications(),5000))if(n.tag.startsWith(scope))n.close();};
  if(navigator.locks)await navigator.locks.request(scope,{signal:AbortSignal.timeout(18000)},close);
  else await close();
}

async function getDue(actor:string,session:AbortSignal):Promise<Due[]|null> {
  const signal=AbortSignal.any([session,AbortSignal.timeout(12000)]);
  const ids=new Set<string>(),pages=new Set<string>();
  const rows:Due[]=[];
  let cursor:string|null=null;
  do {
    const query=new URLSearchParams({view:'desktop',limit:'100'});
    if(cursor){
      if(pages.has(cursor))throw Error('REMINDER_PAGE_REPEATED');
      pages.add(cursor);query.set('cursor',cursor);
    }
    const res=await accountRead('/api/v1/reminders/rule-page?'+query,{signal,credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'X-MWB-Expected-Actor':actor}});
    if(res.headers.get('x-mwb-release-access')!=='daily-core'||res.status===401||res.status===403)return null;
    if(!res.ok)throw Error('REMINDER_FEED_UNAVAILABLE');
    const page=await res.json() as Feed;
    if(page.view!=='desktop'||!Array.isArray(page.items)||page.items.length>100||
       page.next_cursor!==null&&(!page.items.length||typeof page.next_cursor!=='string'||!page.next_cursor))return null;
    for(const row of page.items){
      if(!uuid.test(row.id)||ids.has(row.id)||!Number.isSafeInteger(row.row_version)||row.row_version<1||
         typeof row.due_at!=='string'||!Number.isFinite(Date.parse(row.due_at))||
         row.title!=null&&typeof row.title!=='string'||row.space_name!=null&&typeof row.space_name!=='string')return null;
      ids.add(row.id);
    }
    rows.push(...page.items);cursor=page.next_cursor;
  } while(cursor);
  return rows;
}

export function DesktopReminders({actor,timezone,systemNotifications:systemEnabled,showPermissionPrompt=false}:{actor:string;timezone:string;systemNotifications:boolean;showPermissionPrompt?:boolean}) {
  // Without Web Locks keep the in-page delivery path. Never show an
  // uncoordinated OS notification from two competing windows.
  const systemNotifications=systemEnabled&&!!navigator.locks;
  const scope=marker(actor);
  const promptKey='mwb.desktop-permission-dismissed.v1/'+encodeURIComponent(actor);
  const [promptDismissed,setPromptDismissed]=useState(()=>{
    try{return localStorage.getItem(promptKey)==='1';}catch{return false;}
  });
  const [dismissedThisVisit,setDismissedThisVisit]=useState(false);
  const [permissionMessage,setPermissionMessage]=useState('');
  const [available,setAvailable]=useState(false),[due,setDue]=useState<Due[]>([]);
  const [detail,setDetail]=useState<string|null>(null),[busy,setBusy]=useState<string|null>(null);
  const [error,setError]=useState(''),[permission,setPermission]=useState<NotificationPermission|'unsupported'>(
    ()=>!systemNotifications||typeof Notification==='undefined'?'unsupported':Notification.permission);
  const pageAcknowledged=useRef(new Set<string>());
  const ackFlight=useRef(false);
  const [unknown,setUnknown]=useState('');
  const [cleanupNotice,setCleanupNotice]=useState('');
  const register=useRef<Promise<ServiceWorkerRegistration>|null>(null);
  const refresh=useRef<()=>void>(()=>{});
  const currentActor=useRef(actor);currentActor.current=actor;
  useEffect(()=>{
    if(!showPermissionPrompt)setDismissedThisVisit(false);
    function syncDismissed(event:StorageEvent){
      if(event.key!==promptKey&&event.key!==null)return;
      const dismissed=event.key===promptKey&&event.newValue==='1';
      setPromptDismissed(dismissed);
      setDismissedThisVisit(showPermissionPrompt&&dismissed);
    }
    window.addEventListener('storage',syncDismissed);
    return ()=>window.removeEventListener('storage',syncDismissed);
  },[promptKey,showPermissionPrompt]);
  function dismissPrompt(){
    setPromptDismissed(true);
    setDismissedThisVisit(true);
    try{localStorage.setItem(promptKey,'1');}catch{/* This tab can still dismiss the prompt. */}
  }
  async function requestPermission(){
    try{
      const next=await Notification.requestPermission();
      if(currentActor.current!==actor)return;
      setPermission(next);
      setPermissionMessage(next==='denied'?'可在浏览器的网站设置中允许通知。':'');
    }catch{if(currentActor.current===actor)setPermissionMessage('浏览器暂时无法开启系统通知。');}
  }
  function registration(){
    if(!systemNotifications||!('serviceWorker' in navigator)||!isSecureContext)return null;
    return register.current??=(navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready)
      .catch(e=>{register.current=null;throw e;}));
  }
  useEffect(()=>{
    const controller=new AbortController();
    let rows:Due[]=[],valid=false,running=false,again=false,lastRead=0,timer=0;
    const alive=()=>!controller.signal.aborted;
    let inPage=!systemNotifications;
    const lockOptions=()=>({signal:AbortSignal.any([controller.signal,AbortSignal.timeout(18000)])});
    const usePage=()=>{
      if(!alive())return;
      inPage=true;setError('本机暂时无法同步通知，可在此处理提醒。');display();
    };
    const clock=()=>Date.now();
    const active=()=>rows.filter(r=>Date.parse(r.due_at)<=clock());
    function accountEnded(e:Event){
      if((e as CustomEvent<string>).detail!==actor)return;
      controller.abort();clearTimeout(timer);valid=false;rows=[];setAvailable(false);setDue([]);setDetail(null);
    }
    function display(){
      if(!alive())return;
      if(inPage){
        setDue(valid?active().filter(row=>!pageAcknowledged.current.has(keyOf(row))):[]);
        return;
      }
      const seen=readSeen(scope);
      setDue(valid?active().filter(r=>!pageAcknowledged.current.has(keyOf(r))&&seen[keyOf(r)]==='shown'):[]);
    }
    async function deliver(){
      if(!alive()||!valid)return;
      if(inPage){display();return;}
      // Do not hold the cross-tab lock while waiting for worker activation.
      const before=readSeen(scope,true),unseen=active().some(row=>!pageAcknowledged.current.has(keyOf(row))&&!before[keyOf(row)]);
      if(!unseen){display();return;}
      let reg:ServiceWorkerRegistration|null=null;
      if(typeof Notification!=='undefined'&&Notification.permission==='granted'){
        try{
          const ready=registration();
          if(ready)reg=await readDeadline(ready,4000);
        }catch{if(alive())setError('系统通知暂不可用，仍可在这里处理提醒。');}
      }
      if(!alive()||!valid)return;
      await navigator.locks.request(scope,lockOptions(),async()=>{
        if(!alive()||!valid)return;
        const seen=readSeen(scope,true);
        if(reg&&active().some(row=>!seen[keyOf(row)])){
          // A logout or redaction may have won the lock since the poll.
          // Require the latest account-scoped content before calling the OS.
          let checked:Due[]|null;
          try{checked=await getDue(actor,controller.signal);}catch{checked=null;}
          if(!alive()||!valid)return;
          if(!checked){valid=false;rows=[];setDetail(null);setDue([]);setAvailable(false);return;}
          rows=checked;
        }
        const unseen=active().filter(row=>!seen[keyOf(row)]&&!pageAcknowledged.current.has(keyOf(row)));
        if(!unseen.length){display();return;}
        // Commit a complete batch once. Keep every occurrence in the inbox.
        // A backlog after sleep should not produce a storm of OS popups.
        for(const row of unseen)seen[keyOf(row)]='shown';
        localStorage.setItem(scope,JSON.stringify(seen));
        display();
        if(!reg)return;
        const grouped=unseen.length>3;
        for(const row of grouped?unseen.slice(0,1):unseen){
          if(!alive()||!valid)return;
          const key=keyOf(row);
          if(pageAcknowledged.current.has(key))continue;
          const where=[row.space_name,timeLabel(row.due_at,timezone)].filter(Boolean).join(' · ');
          const body=grouped?'另有 '+(unseen.length-1)+' 条到点提醒，打开工作台查看。':where;
          try{
            const sent=reg.showNotification(notificationTitle(row),{body,tag:scope+key,
              data:{kind:'workbench-reminder',actor,rule:row.id},icon:'/favicon.svg'});
            let expired=false;
            void sent.then(async()=>{
              if(!expired&&alive())return;
              for(const n of await notifications(scope+key))n.close();
            }).catch(()=>{});
            try{await readDeadline(sent,4000);}catch(e){expired=true;throw e;}
          }catch{if(alive())setError('系统通知暂不可用，仍可在这里处理提醒。');}
        }
        if(alive())display();
      });
    }
    function schedule(){
      clearTimeout(timer);
      if(!alive())return;
      if(!valid){timer=window.setTimeout(()=>void load(),minute);return;}
      const now=clock(),next=rows.reduce((t,r)=>{const n=Date.parse(r.due_at);return n>now?Math.min(t,n):t;},Infinity);
      // A source can be completed, rescheduled or made private between polling and its due time.
      timer=window.setTimeout(()=>void load(),Math.max(30,Math.min(lastRead+minute,next)-now));
    }
    async function load(){
      if(!alive())return;
      if(running){again=true;return;}
      running=true;clearTimeout(timer);
      try{
        const page=await getDue(actor,controller.signal);
        if(!alive())return;
        valid=page!==null;rows=page??[];lastRead=clock();setAvailable(valid);
        if(!valid){
          setDetail(null);setDue([]);
          timer=window.setTimeout(()=>void load(),minute);
        }
        const keep=new Map(rows.map(row=>[keyOf(row),row]));
        if(valid){
          for(const key of pageAcknowledged.current)if(!keep.has(key))pageAcknowledged.current.delete(key);
          setUnknown(key=>keep.has(key)?key:'');
        }
        if(!systemNotifications){display();schedule();return;}
        if(typeof Notification!=='undefined')setPermission(Notification.permission);
        if('serviceWorker' in navigator&&valid)void registration()?.catch(()=>{});
        try{
          await navigator.locks.request(scope,lockOptions(),async()=>{
            if(!alive())return;
            // A source can become private without changing its delivery identity.
            // Reconcile even if the browser refuses storage writes.
            for(const n of await readDeadline(notifications(),5000)){
              if(!alive())return;
              if(!n.tag.startsWith(scope))continue;
              const row=keep.get(n.tag.slice(scope.length));
              if(!row||n.title!==notificationTitle(row))n.close();
            }
            if(!alive()||inPage)return;
            const seen=readSeen(scope,true);
            let pruned=false;
            for(const id of Object.keys(seen)){
              const dueMs=Number(id.split('/')[2]);
              if(!keep.has(id)&&dueMs<clock()-7*86400000){delete seen[id];pruned=true;}
            }
            // Delivery markers contain no reminder titles or bodies.
            if(pruned)localStorage.setItem(scope,JSON.stringify(seen));
          });
          if(!alive())return;
          display();await deliver();
        }catch{usePage();}
        schedule();
      }catch{
        if(alive()){valid=false;rows=[];setDetail(null);setDue([]);timer=window.setTimeout(()=>void load(),minute);}
      }finally{running=false;if(again&&alive()){again=false;void load();}}
    }
    function storageEvent(e:StorageEvent){if(e.key===scope&&alive())display();}
    function wake(){if(!running&&document.visibilityState==='visible'&&clock()-lastRead>5000)void load();}
    function openRule(id:string){if(uuid.test(id)&&alive())setDetail(id);}
    function clicked(event:MessageEvent){
      if(event.data?.kind==='workbench-reminder'&&event.data.actor===actor)openRule(String(event.data.rule));
    }
    if(systemNotifications){
      const link=new URLSearchParams(location.hash.slice(1)).get('reminder');
      if(link&&uuid.test(link)&&Object.keys(readSeen(scope)).some(k=>k.startsWith(link+'/')))openRule(link);
      window.addEventListener('storage',storageEvent);
      navigator.serviceWorker?.addEventListener('message',clicked);
    }
    refresh.current=()=>void load();
    window.addEventListener('mwb-reminder-account-ended',accountEnded);
    window.addEventListener('mwb-reminders-changed',refresh.current);
    window.addEventListener('pageshow',wake);window.addEventListener('online',refresh.current);
    document.addEventListener('visibilitychange',wake);
    void load();
    return ()=>{
      controller.abort();clearTimeout(timer);
      window.removeEventListener('mwb-reminder-account-ended',accountEnded);
      window.removeEventListener('mwb-reminders-changed',refresh.current);window.removeEventListener('online',refresh.current);
      window.removeEventListener('pageshow',wake);document.removeEventListener('visibilitychange',wake);
      if(systemNotifications){
        window.removeEventListener('storage',storageEvent);
        navigator.serviceWorker?.removeEventListener('message',clicked);
      }
    };
  },[actor,scope,systemNotifications,timezone]);
  async function acknowledge(row:Due){
    if(ackFlight.current)return;
    const key=keyOf(row);
    ackFlight.current=true;setBusy(row.id);setUnknown('');setCleanupNotice('');
    try{
      const result=await api<{id:string;status:string;schedule_version:number}>('/api/v1/reminders/'+row.id+'/ack','POST',
        {target:'rule',base_version:row.row_version,due_at:row.due_at},undefined,16000);
      if(currentActor.current!==actor)return;
      if(result?.status!=='ACKNOWLEDGED'||!uuid.test(result.id)||
         !Number.isSafeInteger(result.schedule_version)||result.schedule_version<1)throw Error('INVALID_ACK');
      pageAcknowledged.current.add(key);
      setDue(old=>old.filter(r=>keyOf(r)!==key));
      if(systemNotifications){
        // A committed acknowledgement is not undone by a refused storage
        // write or a broken service worker. Never retry it automatically.
        void navigator.locks.request(scope,{signal:AbortSignal.timeout(6000)},async()=>{
          try{
            const seen=readSeen(scope,true);seen[key]='ack';localStorage.setItem(scope,JSON.stringify(seen));
          }finally{
            for(const n of await readDeadline(notifications(scope+key),4000))n.close();
          }
        }).catch(()=>setCleanupNotice('已知晓。本机系统通知可能仍需手动关闭。'));
      }
    }catch{
      if(currentActor.current===actor){setUnknown(key);refresh.current();}
    }finally{ackFlight.current=false;setBusy(null);}
  }
  const issue=due.some(row=>keyOf(row)===unknown)?'知晓结果待核对，请先查看提醒状态。':'';
  if(!available)return null;
  const permissionButton=permission!=='unsupported'&&<button type="button" className={promptDismissed?'text-button desktop-reminder-manual':'secondary'}
    onClick={()=>void requestPermission()}>{promptDismissed?'开启电脑系统通知':'允许电脑通知'}</button>;
  return <>
    {showPermissionPrompt&&systemNotifications&&permission!=='granted'&&<>
      {promptDismissed?(!dismissedThisVisit&&permissionButton):<div className="desktop-reminder-permission">
        <span>{permission==='default'?'工作台打开时，到点可收到系统通知。':'系统通知未开启，到点将在页面内提醒。'}</span>
        {permissionButton}
        <button className="text-button" type="button" onClick={dismissPrompt}>暂不提示</button>
      </div>}
      {permissionMessage&&<p role="status">{permissionMessage}</p>}
    </>}
    {due.length>0&&<DueNotices rows={due} timezone={timezone} busy={busy} issue={issue}
      open={setDetail} acknowledge={row=>void acknowledge(row)}/>}
    {issue&&<p role="status">{issue}</p>}
    {cleanupNotice&&<p role="status">{cleanupNotice}</p>}
    {error&&due.length>0&&<p role="status">{error}</p>}
    {detail&&<RuleDetail key={detail} id={detail} timezone={timezone} close={()=>setDetail(null)} changed={()=>refresh.current()}/>}
  </>;
}
