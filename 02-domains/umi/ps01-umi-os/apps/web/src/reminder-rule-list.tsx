import {useEffect,useRef,useState} from 'react';
import {api,message} from './shared';
import {RuleDetail,labels,dateLabel,type ReminderRule} from './reminder-rule-detail';
export type {ReminderRule} from './reminder-rule-detail';

type RulePage={items:ReminderRule[];next_cursor:string|null};

export function ReminderRuleList({sourceId,timezone,revision,busy,edit,cancel,changed}:{sourceId?:string;timezone:string;revision:number;
 busy:boolean;edit:(rule:ReminderRule)=>void;cancel:(rule:ReminderRule)=>void;changed:()=>void}){
 const [status,setStatus]=useState(''),[items,setItems]=useState<ReminderRule[]>([]),[cursor,setCursor]=useState<string|null>(null);
 const [detail,setDetail]=useState<string|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const generation=useRef(0);
 function pageUrl(after?:string){const query=new URLSearchParams();if(sourceId)query.set('source_id',sourceId);
  if(status)query.set('status',status);if(after)query.set('cursor',after);return '/api/v1/reminders/rule-page?'+query;}
 useEffect(()=>{const seq=++generation.current;setError('');setCursor(null);setItems([]);setLoading(true);
  api<RulePage>(pageUrl()).then(p=>{if(seq===generation.current){setItems(p.items);setCursor(p.next_cursor);}})
   .catch(e=>{if(seq===generation.current)setError(message(e));}).finally(()=>{if(seq===generation.current)setLoading(false);});
  return()=>{generation.current++;};
 },[status,sourceId,revision]);
 async function next(){if(!cursor||loading)return;const seq=generation.current;setLoading(true);setError('');
  try{const p=await api<RulePage>(pageUrl(cursor));if(seq===generation.current){
   setItems(old=>{const known=new Set(old.map(x=>x.id));return [...old,...p.items.filter(x=>!known.has(x.id))];});setCursor(p.next_cursor);}}
  catch(e){if(seq===generation.current)setError(message(e));}finally{if(seq===generation.current)setLoading(false);}
 }
 return <section className="reminder-rule-list" aria-label="我的提醒规则"><h3>我的提醒规则</h3>
  <label>提醒状态<select value={status} onChange={e=>setStatus(e.target.value)}><option value="">全部状态</option>
   {Object.entries(labels).map(([s,label])=><option key={s} value={s}>{label}</option>)}</select></label>
  {error&&<p role="alert">{error}</p>}{!loading&&!error&&!items.length&&<p className="muted">没有符合条件的提醒</p>}
  {items.map(r=>{
   const summary=r.source.content?.trim();
   return <article key={r.id} className="reminder-rule">
    <div className="reminder-rule-copy">
     <strong>{r.source.title}</strong>
     {summary&&<p className="reminder-rule-summary">{summary}</p>}
     <div className="reminder-rule-meta"><span>{labels[r.status]}</span>
      {r.due_at&&<time dateTime={r.due_at}>{dateLabel(r.due_at,timezone)}</time>}
     </div>
    </div>
    <div className="reminder-rule-actions">
     <button type="button" onClick={()=>setDetail(r.id)}>提醒详情</button>
     {r.status!=='COMPLETED'&&<button type="button" disabled={busy} onClick={()=>edit(r)}>修改提醒</button>}
     {r.enabled&&<button type="button" disabled={busy} onClick={()=>cancel(r)}>取消提醒</button>}
    </div>
   </article>;
  })}
  {cursor&&<button type="button" disabled={loading} onClick={()=>void next()}>加载下一页</button>}
  {detail&&<RuleDetail key={detail} id={detail} timezone={timezone} close={()=>setDetail(null)} changed={changed}/>}
 </section>;
}
