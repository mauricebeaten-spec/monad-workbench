import {useEffect,useRef,useState} from 'react';
import {coreWrites} from './read-only-view';
import {api,Modal} from './shared';
import type {ReminderAnchor} from '../../../packages/contracts/p04';

export const labels={PENDING:'待到期',DUE:'已到期未知晓',ACKNOWLEDGED:'已知晓',COMPLETED:'已完成',CANCELLED:'已取消'};
type Status=keyof typeof labels;
export type ReminderRule={
 id:string;workspace_id:string;source_id:string;anchor:ReminderAnchor;absolute_at:string|null;offset_minutes:number;
 enabled:boolean;importance:string;row_version:number;status:Status;completed_at:string|null;due_at:string|null;
 source:{id:string;record_kind:string;title:string;content:string};
};
export const dateLabel=(value:string|null,timezone:string)=>value?new Date(value).toLocaleString(undefined,{timeZone:timezone}):'时间待确定';

async function lookupRule(id:string){
 const rule=await api<ReminderRule>('/api/v1/reminders/'+id,'GET',undefined,undefined,12000);
 if(rule?.id!==id||!Number.isSafeInteger(rule.row_version)||rule.row_version<1||
    typeof rule.enabled!=='boolean'||!Object.hasOwn(labels,rule.status)||
    !rule.source||typeof rule.source.title!=='string'||rule.source.id!==rule.source_id||
    rule.source.content!=null&&typeof rule.source.content!=='string'||
    rule.due_at!==null&&!Number.isFinite(Date.parse(rule.due_at))||
    rule.completed_at!==null&&!Number.isFinite(Date.parse(rule.completed_at))||
    rule.enabled&&['CANCELLED','COMPLETED'].includes(rule.status))throw Error('INVALID_RULE');
 return rule;
}

export function RuleDetail({id,timezone,close,changed}:{id:string;timezone:string;close:()=>void;changed:()=>void}){
 const [rule,setRule]=useState<ReminderRule|null>(null),[error,setError]=useState(''),[saving,setSaving]=useState(false);
 const [attempt,reload]=useState(0),sequence=useRef(0),pending=useRef(false);
 const readable=rule?.id===id?rule:null;
 useEffect(()=>{
   const request=++sequence.current;
   setRule(null);setError('');setSaving(false);pending.current=false;
   void lookupRule(id).then(value=>{if(sequence.current===request)setRule(value);},
     ()=>{if(sequence.current===request)setError('暂时无法核对这条提醒。');});
   return()=>{sequence.current++;};
 },[id,attempt]);
 async function complete(){
   if(!readable?.enabled||pending.current)return;
   const request=sequence.current;
   const current=()=>request===sequence.current;
   pending.current=true;setSaving(true);setError('');
   try{
     // A lost response is not a failed completion. Always read back the
     // rule before showing a result or enabling a fresh manual action.
     try{
       await api('/api/v1/reminders/'+id+'/complete','POST',{base_version:readable.row_version},undefined,16000);
     }catch{/* Verify the rule even if no receipt reached the browser. */}
     if(!current())return;
     const fresh=await lookupRule(id);
     if(!current())return;
     setRule(fresh);
     if(fresh.status!=='COMPLETED')setError('最新状态仍未完成，请核对这条提醒。');
   }catch{
     if(!current())return;
     setRule(null);
     setError('完成结果待核对。请重新读取状态，系统不会自动重发。');
   }finally{
     if(current()){pending.current=false;setSaving(false);changed();}
   }
 }
 return <Modal title="提醒详情" close={()=>{if(!saving)close();}}><div className="search-body">
  {error&&<p role="alert">{error}</p>}
  {readable?<><h3 style={{overflowWrap:'anywhere'}}>{readable.source.title}</h3>
   {readable.source.content?.trim()&&<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{readable.source.content}</p>}
   <dl className="reminder-fields"><dt>状态</dt><dd>{labels[readable.status]}</dd><dt>到期时间</dt><dd>{dateLabel(readable.due_at,timezone)}</dd>
    {readable.completed_at&&<><dt>完成时间</dt><dd>{dateLabel(readable.completed_at,timezone)}</dd></>}</dl>
   {readable.enabled&&<button type="button" className="primary" disabled={saving||(!coreWrites&&!navigator.onLine)} onClick={()=>void complete()}>{saving?'正在核对…':'完成提醒'}</button>}
  </>:error?<button type="button" className="secondary" onClick={()=>reload(n=>n+1)}>重新读取状态</button>:<p role="status">读取中…</p>}
 </div></Modal>;
}
