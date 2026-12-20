import {useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import {DateTime} from 'luxon';
import {Modal,rawApi} from './shared';
import type {ActionData,ActionRecord} from '../../../packages/contracts/p02';
import {stateLabels,taskRepeat} from '../../../packages/contracts/task-state';

import {dates} from './task-workflows';

export interface Review {
 kind:'follow'|'return';id:string;space:string;version:number;today:string;zone:string;
}
export function FollowReview({review,busy,describe,denied,expectedActor,sameActor,blocked,error,stale,close,submit}:{
 review:Review;busy:boolean;denied?:()=>void;describe:(cause:unknown)=>string;expectedActor:string;blocked:boolean;stale:boolean;error:string;sameActor:()=>boolean;
 close:()=>void;submit:(preview:ActionRecord,values:ActionData,stamp?:string)=>void;
}){
 const {id,version,kind,today,zone}=review;
 const [record,show]=useState<ActionRecord>(),[issue,fail]=useState(''),[retry,reload]=useState(0);
 const [day,setDay]=useState(''),[hm,setTime]=useState(''),[actionError,warn]=useState('');
 const returning=kind==='return';
 useEffect(()=>{
  let active=true;
  const guard=()=>{if(!active||!sameActor())throw Error('会话或页面已切换。');};
  fail('');
  void rawApi<ActionRecord>('/api/v1/actions/'+id,'GET',undefined,undefined,{'X-Mwb-Expected-Actor':expectedActor},guard,12000,denied)
   .then(item=>{
    guard();
    if(item.id!==id||item.workspace_id!==review.space||item.row_version!==version||item.record_kind!=='TASK'||item.created_by!==expectedActor||item.trashed_at)
      throw Error('事项已变化，请关闭后刷新列表。');
    const d=item.data,instant=d.follow_up_at?DateTime.fromISO(d.follow_up_at,{zone}):null;
    const before=instant?.toISODate()||d.follow_up_date||'';
    setDay(dates(before>today?before:today)[1]);
    setTime(instant?.toFormat('HH:mm')??'');
    show(item);
   }).catch(e=>{if(active&&sameActor())fail(describe(e));});
  return ()=>{active=false;};
 },[id,version,expectedActor,today,zone,review.space,retry]);
 const d=record?.data;
 const local=(at?:string|null)=>at?DateTime.fromISO(at,{zone}).toFormat('yyyy-MM-dd HH:mm'):null;
 const deadline=local(d?.due_at)||d?.due_date;
 const previous=local(d?.follow_up_at)||d?.follow_up_date;
 const repeatEnd=taskRepeat(d?.device_context)?.until;
 const previousDate=previous?.slice(0,10)||'';
 const base=previousDate>today?previousDate:today;
 const choices=dates(base);
 const validDay=/^\d{4}-\d\d-\d\d$/.test(day)&&DateTime.fromISO(day,{zone}).toISODate()===day;
 const selected=day+(hm?' '+hm:'');
 const past=!!previous&&selected<previous;
 const clockChanged=()=>DateTime.now().setZone(zone).toISODate()!==today;
 function save(log:boolean){
  if(blocked||stale||!record||!sameActor())return;
  if(clockChanged())return warn('日期已经变化，请关闭后重新查看。');
  if(returning){
   submit(record,{state:'READY',is_commitment:false,commitment_direction:null,counterparty_label:'',
    follow_up_kind:null,follow_up_date:null,follow_up_local:null,follow_up_at:null,
    due_kind:'DATE_ONLY',due_date:today,due_timezone:zone});
   return;
  }
  if(!validDay||day<today)return warn('请选择今天或之后的跟进日期。');
  const next=DateTime.fromISO(day+'T'+hm,{zone});
  if(hm&&(!next.isValid||next.toFormat('HH:mm')!==hm||next.toMillis()<=Date.now()))return warn('请选一个还未到的有效时间。');
  if(hm&&next.getPossibleOffsets().length!==1)return warn('此时刻在账户时区中有两种解释，请改选时刻。');
  const values:ActionData=hm?{follow_up_kind:'DATE_TIME',follow_up_date:null,follow_up_local:day+'T'+hm,follow_up_timezone:zone}:
    {follow_up_kind:'DATE_ONLY',follow_up_date:day,follow_up_timezone:zone};
  submit(record,values,log?'['+today.slice(5)+' 已跟进，下次跟进 '+selected+']':undefined);
 }
 const problem=stale?'事项或工作日期已变，请关闭后重新核对。':issue||actionError||error;
 return createPortal(<Modal title={returning?'转回待办':'安排跟进'} className="wait-review" close={()=>{if(!busy)close();}}>
  <section className="wait-review-body">
   {!record&&!issue&&!stale&&<p role="status">正在核对跟进与截止时间…</p>}
   {record&&d&&<>
    <h3>{record.title}</h3>
    <div className="wait-summary">
     <p>{d.commitment_direction==='I_PROMISED'?'我答应':d.commitment_direction==='THEY_PROMISED'?'等对方':'事项状态'}<b>{d.counterparty_label||stateLabels[d.state??'WAITING']}</b></p>
     <p>原跟进时间<b>{previous||'未设置'}</b></p>
     <p>原截止时间<b>{deadline||'未设置'}</b></p>
    </div>
    {returning?<div className="wait-caution">
      <strong>截止改为今天（{today}），不设具体时刻。</strong>
      <p>状态改为待处理，清除承诺方向、对方名称及跟进时间。正文和已有跟进记录保留。</p>
      {repeatEnd&&today>repeatEnd&&<p>重复周期原到 {repeatEnd}，会延长到今天。</p>}
     </div>:<>
      <fieldset disabled={blocked||stale}>
       <legend>下次跟进</legend>
       <div className="wait-presets">
        {(base>today?['延 1 天','延 3 天','次周一']:['明天','3 天后','下周一']).map((label,i)=><button type="button" key={label}
         aria-pressed={day===choices[i]} title={choices[i]} onClick={()=>{setDay(choices[i]);warn('');}}>{label}</button>)}
       </div>
       <div className="wait-inputs">
        <label>日期<input type="date" required aria-label="下次跟进日期" value={day} min={today} max="9999-12-31"
          onChange={e=>{setDay(e.target.value);warn('');}}/></label>
        <label>时刻（可选）<input type="time" aria-label="下次跟进时刻" value={hm} onChange={e=>{setTime(e.target.value);warn('');}}/></label>
       </div>
      </fieldset>
      {validDay&&(past||!!d.follow_up_at&&!hm)&&<p className="wait-caution">{past?'跟进将提前。':''}{d.follow_up_at&&!hm?'原来的具体时刻将清除。':''}</p>}
      <p className="wait-hint">只改时间会保留正文。选择“已跟进并记录”会在正文末尾加一行跟进记录。</p>
     </>}
    <p className="wait-zone">工作台时区 · {zone}</p>
   </>}
   {problem&&<p role="alert" className="flow-error">{problem}</p>}
  </section>
  <footer>
   <button type="button" className="secondary" data-autofocus onClick={close} disabled={busy}>取消</button>
   {issue&&!stale&&<button type="button" className="secondary" onClick={()=>reload(v=>v+1)}>重试</button>}
   {record&&(returning?<button type="button" className="primary" disabled={blocked||stale} onClick={()=>save(false)}>确认转回今日</button>:<>
    <button type="button" className="primary" onClick={()=>save(false)} disabled={blocked||stale||!validDay||previous===selected}>只改时间</button>
    <button type="button" className="secondary" onClick={()=>save(true)} disabled={blocked||stale||!validDay}>已跟进并记录</button>
   </>)}
  </footer>
 </Modal>,document.querySelector('.app-shell')||document.body);
}
