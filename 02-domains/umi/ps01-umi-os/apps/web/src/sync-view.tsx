import {useEffect,useState,useRef} from 'react';
import {DateTime} from 'luxon';
import {WechatPushCard} from './wechat-push-card';
import {ReminderRuleList,type ReminderRule} from './reminder-rule-list';
import {cancelReminderRule} from './reminder-details';
import {activeSync} from './offline-runtime';
import {api,rawApi,message,Modal,type Space} from './shared';
import {nativeAndroid,nativeLocalNotificationAdapter} from './native-device';
import {readOnlyView,dailyMode,coreWrites} from './read-only-view';
export {SyncStatus} from './sync-status';
export function SyncView({spaces,timezone:accountTimezone}:{spaces:Space[];timezone:string}){
 const timezone=coreWrites&&!accountTimezone?'Asia/Shanghai':accountTimezone;
 const android=nativeAndroid();
 const[editingRule,setEditingRule]=useState<ReminderRule|null>(null),[importance,setImportance]=useState('NORMAL');
 const[serverReady,setServerReady]=useState(false),[serverError,setServerError]=useState('');
 const formHeading=useRef<HTMLHeadingElement>(null);
 const[ops,setOps]=useState<any[]>([]),[conflicts,setConflicts]=useState<any[]>([]),[devices,setDevices]=useState<any[]>([]),[reminders,setReminders]=useState<any[]>([]),[error,setError]=useState(''),[confirm,setConfirm]=useState<any>(null),[records,setRecords]=useState<any[]>([]),[source,setSource]=useState(''),[anchor,setAnchor]=useState('ABSOLUTE'),[when,setWhen]=useState(''),[offset,setOffset]=useState(0),[busy,setBusy]=useState(false),[sourceQuery,setSourceQuery]=useState(''),[sourcePage,setSourcePage]=useState<string|null>(null),[rulesRevision,setRulesRevision]=useState(0),[delivery,setDelivery]=useState<Record<string,any[]>>({});
 async function findSources(after?:string){if(!navigator.onLine)return;const p=await api<any>('/api/v1/reminders/sources?q='+encodeURIComponent(sourceQuery)+(after?'&after='+after:''));setRecords(old=>after?[...old,...p.items]:p.items);setSourcePage(p.next_page);}
 async function load(){
  const c=activeSync;if(c?.store){setOps(await c.store.all('outbox_operations'));setConflicts(await c.store.all('sync_conflicts'));}
  if(!navigator.onLine){setServerReady(false);return;}
  try{
   const[d,r]=await Promise.all([coreWrites?Promise.resolve([]):api<any[]>('/api/v1/devices'),api<any>('/api/v1/reminders')]);
   setDevices(d);setReminders(r.items);
   const states:Record<string,any[]>={};
   for(const device of d.filter(x=>x.platform==='ANDROID'&&!x.revoked_at))states[device.id]=await api(`/api/v1/devices/${device.id}/reminders/status`);
   setDelivery(states);setServerReady(true);setServerError('');
  }catch(e){setServerReady(false);if(coreWrites)setServerError(message(e));else setError(message(e));}
 }
 useEffect(()=>{void findSources().catch(e=>setError(message(e)));},[]);
 useEffect(()=>{
  if(!coreWrites)return;
  const reconnect=()=>void load(),disconnect=()=>setServerReady(false);
  window.addEventListener('online',reconnect);window.addEventListener('offline',disconnect);
  return()=>{window.removeEventListener('online',reconnect);window.removeEventListener('offline',disconnect);};
 },[]);
 useEffect(()=>{if(coreWrites&&editingRule)formHeading.current?.focus();},[editingRule]);
 useEffect(()=>{void load();const refresh=()=>{const c=activeSync;if(c?.store)void Promise.all([c.store.all('outbox_operations'),c.store.all('sync_conflicts')]).then(([o,f])=>{setOps(o);setConflicts(f);});};window.addEventListener('mwb-sync-state',refresh);const reload=()=>void load();window.addEventListener('mwb-reminders-changed',reload);const interval=setInterval(reload,coreWrites?60000:10000);return()=>{clearInterval(interval);window.removeEventListener('mwb-reminders-changed',reload);window.removeEventListener('mwb-sync-state',refresh);};},[]);
 async function run(fn:()=>Promise<any>){setBusy(true);setError('');try{await fn();setRulesRevision(v=>v+1);await load();}catch(e){setError(message(e));}finally{setBusy(false);}}
 function clearRule(){
  setEditingRule(null);setSource('');
  if(coreWrites){setAnchor('ABSOLUTE');setWhen('');setOffset(0);setImportance('NORMAL');}
 }
 function saveRule(){
  const item=editingRule??records.find(record=>record.id===source);
  if(!item||busy)return;
  void run(async()=>{
   const at=DateTime.fromISO(when,{zone:timezone});
   if(anchor==='ABSOLUTE'&&(!at.isValid||at.toFormat("yyyy-MM-dd'T'HH:mm")!==when||at.getPossibleOffsets().length!==1))
    throw Error('请使用业务时区中明确且唯一的提醒时刻');
   await api(editingRule?'/api/v1/reminders/'+editingRule.id:'/api/v1/reminders',editingRule?'PATCH':'POST',{
    source_id:editingRule?.source_id??item.id,workspace_id:item.workspace_id,anchor,importance,offset_minutes:offset,
    ...(editingRule?{base_version:editingRule.row_version,enabled:true}:{}),
    ...(anchor==='ABSOLUTE'?{absolute_at:at.toUTC().toISO()}:{})
   });
   clearRule();if(!coreWrites)setWhen('');
  });
 }
 return <section className="sync-view"><p>{coreWrites?'所有记录实时保存在你的工作台服务器。':'服务器保存共享事实。离线仅缓存允许的普通资料；敏感正文、永久删除和关键确认需要联网。'}</p>{(error||serverError)&&<p role="alert" className="error">{error||serverError}</p>}
 {readOnlyView&&!coreWrites&&<p className="muted">只读查看不会注册设备、上传同步操作或更新提醒投递状态。</p>}
 {!coreWrites&&<button className="secondary" disabled={readOnlyView||busy||!navigator.onLine} onClick={()=>void run(()=>activeSync!.sync(spaces.map(s=>s.id)))}>立即同步</button>}
 {(!coreWrites||ops.length>0)&&<h2>待同步 · {ops.length}</h2>}
 {coreWrites&&!ops.length&&!conflicts.length&&serverReady&&navigator.onLine&&<p className="muted">所有更改已同步。</p>}
 {coreWrites&&!navigator.onLine&&<p role="status">工作台暂时离线。</p>}
 {!coreWrites&&!ops.length&&<p className="muted">没有待上传操作</p>}
 {ops.map(o=><p key={o.operation.operation_id}>{o.operation.payload.title||'事项修改'} · {o.state==='CONFLICT'?'需要处理冲突':o.state==='FAILED'?`未上传：${o.error}`:'待服务器确认'}</p>)}
 {conflicts.map(entry=><article className="sync-conflict" key={entry.key}><h3>修改冲突</h3><p>冲突字段：{entry.conflict.conflicting_fields.join('、')}</p><div><h4>我的修改</h4><pre>{JSON.stringify(entry.operation.payload,null,2)}</pre><h4>服务器值</h4><pre>{entry.conflict.server?JSON.stringify(entry.conflict.server,null,2):'记录已删除或不可用'}</pre></div><button onClick={()=>void run(()=>activeSync!.resolve(entry,'SERVER'))}>保留服务器</button><button disabled={entry.conflict.server_deleted} onClick={()=>setConfirm(entry)}>重新应用我的修改</button><button onClick={()=>setConfirm(null)}>取消</button></article>)}
 {coreWrites&&<WechatPushCard timezone={timezone}/>}
 <h2>站内提醒</h2><p className="muted">{coreWrites?'工作台页面打开期间，到点会自动弹出提醒；关闭页面或电脑休眠时不会弹窗。':'这里只查询已存提醒，不运行对账；空列表不证明没有待生成提醒。电脑休眠、关机或关闭工作台时不承诺提醒；Web Push 未启用。'}</p>
 {reminders.length?reminders.map(r=><article key={r.id}><strong>{r.title}</strong>{coreWrites&&r.space_name&&<span>{r.space_name}</span>}<time>{new Date(r.due_at).toLocaleString(undefined,coreWrites?{timeZone:timezone}:undefined)}</time><button disabled={r.status==='ACKNOWLEDGED'} onClick={()=>void run(()=>api(`/api/v1/reminders/${r.id}/ack`,'POST',coreWrites?{base_version:r.schedule_version}:{}))}>{r.status==='ACKNOWLEDGED'?'已知道':'知道了'}</button><small>知道了不会完成任务。</small></article>):(!coreWrites||serverReady)&&<p className="muted">当前没有待处理站内提醒</p>}
 <h3 ref={formHeading} tabIndex={-1}>{coreWrites?(editingRule?'修改提醒':'新建提醒'):'设置明确提醒'}</h3>
 <label>查找提醒事项<input value={sourceQuery} onChange={e=>setSourceQuery(e.target.value)}/></label><button onClick={()=>void run(()=>findSources())}>查找事项</button>{sourcePage&&<button onClick={()=>void run(()=>findSources(sourcePage))}>加载更多事项</button>}
 <form onSubmit={e=>{e.preventDefault();saveRule();}}>
 <label>事项<select aria-label="事项" required disabled={!!editingRule} value={coreWrites&&editingRule?editingRule.source_id:source} onChange={e=>setSource(e.target.value)}>
 {coreWrites&&editingRule?<option value={editingRule.source_id}>{editingRule.source.title}</option>:<>
  <option value="">{coreWrites?'选择事项':editingRule?'保留此规则原事项':'选择有权访问的事项'}</option>{records.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}
 </>}</select></label>
 <label>提醒依据<select aria-label="提醒依据" value={anchor} onChange={e=>setAnchor(e.target.value)}>{[['ABSOLUTE','明确时刻'],['PLANNED_START','计划开始'],['DUE','截止时刻'],['EVENT_START','日程开始'],['CONFIRMED_DEADLINE','已确认法律期限']].map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
 {anchor==='ABSOLUTE'&&<label>提醒时间<input required type="datetime-local" value={when} onChange={e=>setWhen(e.target.value)}/></label>}<label>提前分钟数<input type="number" step="1" min="0" max="525600" value={offset} onChange={e=>setOffset(Number(e.target.value))}/></label><label>重要程度<select value={importance} onChange={e=>setImportance(e.target.value)}><option value="NORMAL">普通</option><option value="IMPORTANT">{coreWrites?'重要':'我明确指定为重要'}</option></select></label>
 <p className="muted">{coreWrites?`按 ${timezone} 时间提醒，不会改动原事项的时间安排。`:`时间按 ${timezone}。不会改变事项时间，也不启用 Web Push。`}</p>
 <button className="primary" disabled={busy||!navigator.onLine}>{editingRule?'保存提醒修改':'保存提醒'}</button>{editingRule&&<button type="button" disabled={coreWrites&&busy} onClick={clearRule}>取消修改</button>}</form>
 <ReminderRuleList timezone={timezone} revision={rulesRevision} busy={busy} changed={()=>{setRulesRevision(v=>v+1);void load();}}
  edit={r=>{setEditingRule(r);setSource('');setAnchor(r.anchor);setOffset(r.offset_minutes);setImportance(r.importance);setWhen(r.absolute_at?DateTime.fromISO(r.absolute_at).setZone(timezone).toFormat("yyyy-MM-dd'T'HH:mm"):'');}}
  cancel={r=>void run(()=>cancelReminderRule(r))}/>
 {(!coreWrites||android||devices.length>0)&&<h2>设备</h2>}{android&&<button onClick={()=>void run(()=>nativeLocalNotificationAdapter.requestPermission())}>允许此手机通知</button>}{devices.map(d=><article key={d.id}><strong>{d.device_label}</strong><span>{d.revoked_at?'已撤销':d.platform==='ANDROID'?(d.notification_permission==='denied'?'Android · 通知权限关闭':'Android · 安装状态须由设备回查确认'):'此浏览器'}</span>{(delivery[d.id]??[]).map(r=><small key={r.occurrence_id}>{d.notification_permission==='denied'?'通知权限关闭，不能保证显示':r.cancel_confirmed_at?'手机取消已回查':r.state==='DEVICE_REPORTED'&&!r.stale&&r.installed_schedule_version===r.desired_schedule_version&&Date.parse(r.coverage_through)>Date.now()?'手机已安装':r.stale?'待手机同步，旧提醒可能仍存在':'设备可能过期'}</small>)}{!d.revoked_at&&<button disabled={busy} onClick={()=>void run(()=>api(`/api/v1/devices/${d.id}/revoke`,'POST',{}))}>撤销设备</button>}</article>)}
 {confirm&&<Modal title="明确重新应用修改" close={()=>setConfirm(null)}><div className="search-body"><p>请核对服务器最新值。此操作将以最新版本重新提交，关键日期和删除冲突不会自动合并。</p><button onClick={()=>setConfirm(null)}>取消</button><button onClick={()=>void run(async()=>{await activeSync!.resolve(confirm,'REAPPLY');setConfirm(null);})}>确认重新应用</button></div></Modal>}
 </section>;
}
