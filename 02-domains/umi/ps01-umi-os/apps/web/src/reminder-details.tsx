import {ReminderRuleList,type ReminderRule} from './reminder-rule-list';
import {useEffect,useState} from 'react';
import {DateTime} from 'luxon';
import {api,Modal,message} from './shared';
import {coreWrites} from './read-only-view';
import type {ReminderAnchor} from '../../../packages/contracts/p04';

type SavedReminder = {
 id: string;
 workspace_id: string;
 source_id: string;
 anchor: ReminderAnchor;
 absolute_at: string | null;
 offset_minutes: number;
 row_version: number;
};

export function cancelReminderRule(rule: SavedReminder) {
 return api('/api/v1/reminders/'+rule.id, 'PATCH', {
  workspace_id: rule.workspace_id,
  source_id: rule.source_id,
  anchor: rule.anchor,
  ...(rule.anchor === 'ABSOLUTE' ? {absolute_at: rule.absolute_at} : {}),
  offset_minutes: rule.offset_minutes,
  base_version: rule.row_version,
  enabled: false,
 });
}

const presetLabels=['1 小时后','今晚 20:00','明早 09:00','下周一 09:00'] as const;
type Preset=typeof presetLabels[number];
function beforeTonightCutoff(now:DateTime) {return now.hour*60+now.minute<19*60+50;}
export function ReminderPresets({timezone,busy,pick,clear}:{timezone:string;busy:boolean;pick:(when:string)=>void;clear?:()=>void}) {
 const [now,setNow]=useState(()=>DateTime.now().setZone(timezone));
 useEffect(()=>{
  const current=DateTime.now().setZone(timezone);
  const boundary=beforeTonightCutoff(current)?current.set({hour:19,minute:50,second:0,millisecond:0}):current.plus({days:1}).startOf('day');
  const refresh=()=>setNow(DateTime.now().setZone(timezone));
  const timer=setTimeout(refresh,Math.max(1,boundary.toMillis()-current.toMillis()));
  window.addEventListener('focus',refresh);
  return ()=>{clearTimeout(timer);window.removeEventListener('focus',refresh);};
 },[now,timezone]);
 function apply(label:Preset) {
  const time=DateTime.now().setZone(timezone).startOf('minute');
  if(label==='今晚 20:00'&&!beforeTonightCutoff(time)){setNow(time);return;}
  const target=label==='1 小时后'?time.plus({hours:1}):label==='今晚 20:00'?time.set({hour:20,minute:0}):
   time.plus({days:label==='明早 09:00'?1:8-time.weekday}).set({hour:9,minute:0});
  pick(target.toFormat("yyyy-MM-dd'T'HH:mm"));
 }
 return <div className="reminder-presets" role="group" aria-label="快捷提醒时间">
  {presetLabels.filter(label=>label!=='今晚 20:00'||beforeTonightCutoff(now)).map(label=>
   <button key={label} className="secondary" type="button" disabled={busy} onClick={()=>apply(label)}>{label}</button>)}
  {clear&&<button className="text-button" type="button" disabled={busy} onClick={clear}>清除提醒</button>}
 </div>;
}

export function ReminderDetails({record,timezone:accountTimezone}:{record:{id:string;workspace_id:string;record_kind:string;trashed_at?:string|null};timezone:string}){
 const timezone=coreWrites&&!accountTimezone?'Asia/Shanghai':accountTimezone;
 const[open,setOpen]=useState(false),[rulesRevision,setRulesRevision]=useState(0),[editing,setEditing]=useState<ReminderRule|null>(null),[anchor,setAnchor]=useState('ABSOLUTE'),[when,setWhen]=useState(''),[offset,setOffset]=useState(0),[importance,setImportance]=useState('NORMAL'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState('');
 function refresh(){setRulesRevision(v=>v+1);}
 function resetDraft(){setEditing(null);setAnchor('ABSOLUTE');setWhen('');setOffset(0);setImportance('NORMAL');setError('');setDone('');}
 function close(){if(busy)return;if(coreWrites)resetDraft();setOpen(false);}
 if(record.trashed_at)return null;
 const options=[['ABSOLUTE','明确时刻'],...record.record_kind==='TASK'?[['PLANNED_START','计划开始'],['DUE','截止时刻']]:[],...['EVENT_OCCURRENCE','EVENT_SERIES'].includes(record.record_kind)?[['EVENT_START','事项开始']]:[],...record.record_kind==='OBLIGATION'?[['CONFIRMED_DEADLINE','已确认法律期限']]:[]];
 return <><button type="button" className="text-button" disabled={!navigator.onLine} onClick={()=>{setDone('');setOpen(true);}}>提醒设置</button>{coreWrites&&!open&&done&&<span role="status">{done}</span>}{open&&<Modal title={coreWrites?(editing?'修改提醒':'新建提醒'):'提醒设置'} close={close}><form className="search-body" onSubmit={e=>{e.preventDefault();e.stopPropagation();if(busy)return;setBusy(true);setError('');setDone('');void(async()=>{try{
  const at=DateTime.fromISO(when,{zone:timezone});if(anchor==='ABSOLUTE'&&(!at.isValid||at.toFormat("yyyy-MM-dd'T'HH:mm")!==when||at.getPossibleOffsets().length!==1))throw Error('请明确填写业务时区中的唯一时刻');
  await api(editing?'/api/v1/reminders/'+editing.id:'/api/v1/reminders',editing?'PATCH':'POST',{source_id:record.id,workspace_id:record.workspace_id,anchor,offset_minutes:offset,importance,...(anchor==='ABSOLUTE'?{absolute_at:at.toUTC().toISO()}:{}),...(editing?{base_version:editing.row_version,enabled:true}:{})});refresh();if(coreWrites)close();else setEditing(null);setDone(coreWrites?'提醒已保存。':'提醒规则已保存；手机安装状态请在同步与提醒中确认。');
 }catch(e){setError(message(e));}finally{setBusy(false);}})();}}>
 <p>{coreWrites?`按 ${timezone} 时间提醒，不会改动原事项的时间安排。`:`提醒不会修改事项时间，也不会自动完成任务。业务时区：${timezone}`}</p>
 <ReminderPresets timezone={timezone} busy={busy} pick={value=>{setAnchor('ABSOLUTE');setWhen(value);setDone('');setError('');}}/>
 <label>提醒依据<select value={anchor} onChange={e=>setAnchor(e.target.value)}>{options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
 {anchor==='ABSOLUTE'&&<label>提醒时刻<input type="datetime-local" required value={when} onChange={e=>setWhen(e.target.value)}/></label>}
 <label>提前分钟数<input type="number" required min="0" max="525600" step="1" value={offset} onChange={e=>setOffset(Number(e.target.value))}/></label>
 <label>重要程度<select value={importance} onChange={e=>setImportance(e.target.value)}><option value="NORMAL">普通</option><option value="IMPORTANT">{coreWrites?'重要':'我明确指定为重要'}</option></select></label>
 {error&&<p role="alert">{error}</p>}{done&&<p role="status">{done}</p>}
 <button type="button" onClick={close} disabled={busy}>关闭</button><button className="primary" disabled={busy}>{coreWrites&&editing?'保存提醒修改':'保存提醒'}</button>
 </form><ReminderRuleList sourceId={record.id} timezone={timezone} revision={rulesRevision} busy={busy} changed={refresh}
  edit={r=>{if(coreWrites){setDone('');setError('');}setEditing(r);setAnchor(r.anchor);setOffset(r.offset_minutes);setImportance(r.importance);setWhen(r.absolute_at?DateTime.fromISO(r.absolute_at).setZone(timezone).toFormat("yyyy-MM-dd'T'HH:mm"):'');}}
  cancel={r=>{setBusy(true);void cancelReminderRule(r).then(refresh).catch(e=>setError(message(e))).finally(()=>setBusy(false));}}/>
</Modal>}</>;
}
