import {useRef,useState} from 'react';
import {ActualModelBadge,useRunModel,umiRequest,type AiRunResult} from './umi-ai-controls';
import {AiText} from './umi-ai-text';

type TaskDraft={id:string;title:string;party:string;due:string;priority:number};
type Item=TaskDraft&{selected:boolean;saved:boolean};
type Review={id:string;version:number;actual:string;model:string;comparison:string;lesson:string;nextCheck:string};
type ReviewResult=AiRunResult&{review:Review;receipt:string};
const message=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请重试。';
const levels=['普通','低','中','高'];

export function TaskExtractor({source}:{source:string}){
  const model=useRunModel('FAST_TRIAGE');
  const [rows,setRows]=useState<Item[]>([]),[result,setResult]=useState<AiRunResult>(),[original,setOriginal]=useState('');
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const lock=useRef(false);
  const visible=original===source&&rows.length>0,created=visible&&rows.some(r=>r.saved);
  function edit(id:string,patch:Partial<Item>){setRows(all=>all.map(r=>r.id===id?{...r,...patch}:r));}
  async function extract(){
    if(lock.current||!source.trim())return;
    lock.current=true;setBusy(true);setNotice('');
    try{
      const r=await umiRequest<AiRunResult&{tasks:TaskDraft[]}>('ai/task-drafts',{source,override:model.override,confirmed:true});
      setResult(r);setRows(r.tasks.map(t=>({...t,selected:true,saved:false})));setOriginal(source);
    }catch(e){setNotice(message(e));}finally{lock.current=false;setBusy(false);}
  }
  async function save(){
    if(lock.current)return;
    lock.current=true;setBusy(true);setNotice('');
    try{
      for(const row of rows.filter(r=>r.selected&&!r.saved)){
        const {id,title,party,due,priority}=row;
        await umiRequest('ai/confirm-task',{id,title,party,due,priority,confirmed:true});
        edit(id,{saved:true});
      }
      setNotice('已写入 Umi 任务清单。到期事项也会出现在「今日」。');
    }catch(e){setNotice(message(e)+' 已保存的事项会保留，可继续确认其余事项。');}
    finally{lock.current=false;setBusy(false);}
  }
  if(!source.trim())return null;
  return <section className="umi-panel-form" aria-label="口述拆解">
    <div className="umi-actions">{model.selector}<button type="button" className="dt-btn" disabled={busy||!model.ready||!!created} onClick={()=>void extract()}>{busy?'处理中…':visible?'用所选模型重新提取':'一键提取待办事项草稿'}</button></div>
    {visible&&<>{result&&<ActualModelBadge result={result}/>}
      {rows.map((r,i)=><fieldset key={r.id} className="mwb-brief-card umi-panel-form" disabled={busy||r.saved}>
        <legend><label><input type="checkbox" checked={r.selected} onChange={e=>edit(r.id,{selected:e.target.checked})}/> {r.saved?'已写入':'待办 '+(i+1)}</label></legend>
        <label className="umi-field">事项<input maxLength={180} value={r.title} onChange={e=>edit(r.id,{title:e.target.value})}/></label>
        <label className="umi-field">承诺方或标签<input maxLength={80} value={r.party} onChange={e=>edit(r.id,{party:e.target.value})}/></label>
        <div className="mwb-kv-grid"><label className="umi-field">建议截止日<input type="date" value={r.due} onChange={e=>edit(r.id,{due:e.target.value})}/></label>
          <label className="umi-field">优先级<select value={r.priority} onChange={e=>edit(r.id,{priority:Number(e.target.value)})}>{levels.map((p,n)=><option key={p} value={n}>{p}</option>)}</select></label></div>
      </fieldset>)}
      <button type="button" className="dt-btn dt-primary" disabled={busy||!rows.some(r=>r.selected&&!r.saved)||rows.some(r=>r.selected&&!r.title.trim())} onClick={()=>void save()}>确认写入 Umi 今日/任务清单</button></>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}

export function DecisionDeviation({id,previous,reload}:{id:string;previous?:Pick<Review,'comparison'|'lesson'|'nextCheck'|'actual'|'model'>;reload:()=>Promise<void>}){
  const model=useRunModel('DEEP_REASONING_AND_LEGAL');
  const [actual,setActual]=useState(previous?.actual??''),[result,setResult]=useState<ReviewResult>(),[notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false),[saved,setSaved]=useState(false),lock=useRef(false);
  async function perform(confirm:boolean){
    if(lock.current||!actual.trim())return;
    lock.current=true;setBusy(true);setNotice('');
    try{
      if(confirm&&result){
        await umiRequest('ai/confirm-deviation',{review:result.review,receipt:result.receipt,confirmed:true});
        setSaved(true);setNotice('已归档至 Umi-归档 / 02-decision-logs。');await reload();
      }else{
        setResult(await umiRequest<ReviewResult>('ai/decision-deviation',{id,actual,override:model.override,confirmed:true}));setSaved(false);
      }
    }catch(e){setNotice(message(e));}finally{lock.current=false;setBusy(false);}
  }
  const review=result?.review??(actual===previous?.actual?previous:undefined);
  return <section className="umi-panel-form" aria-label="到期偏差复盘"><h3>实际结果与原假设</h3>
    <label className="umi-field">实际观察到的结果<textarea maxLength={1600} rows={3} value={actual} disabled={busy} onChange={e=>{setActual(e.target.value);setResult(undefined);setSaved(false);setNotice('');}}/></label>
    <div className="umi-actions">{model.selector}<button type="button" className="dt-btn" disabled={busy||!model.ready||!actual.trim()} onClick={()=>void perform(false)}>AI 对照原假设复盘</button></div>
    {review&&<article className="mwb-brief-card">{result?<ActualModelBadge result={result}/>:<small>已归档 · {review.model}</small>}
      <h4>预期与实际</h4><AiText text={review.comparison}/><h4>经验教训</h4><AiText text={review.lesson}/><h4>下次验证</h4><AiText text={review.nextCheck}/>
      {result&&<button type="button" className="dt-btn dt-primary" disabled={busy||saved} onClick={()=>void perform(true)}>确认归档偏差复盘</button>}</article>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
