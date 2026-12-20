import React,{useLayoutEffect,useRef,useState} from 'react';
import {ApiError,aiOutboundHeaders,message,rawApi} from './shared';
import {draftFailure} from './draft-paragraph';

type Kind='KNOWLEDGE_QA'|'TASK_EXTRACT';
type Draft={kind:Kind;title:string;body:string;token:string;generation_id:string;workspace_id:string;document_id:string;version_id:string;
    mode:'QWEN'|'FAKE';is_synthetic:boolean};
type Selection={kind:Kind;version_id:string;fragment:number;excerpt_hash:string};
type Props={space:string;actor:string;id:string;version:string;fragments:{text:string}[];mode:'qwen'|'local';live:()=>boolean;
    saved:(kind:'TASK'|'LEARNING',id:string)=>void;denied:()=>void};
export function DocumentDraft({space,actor,id,version,fragments,mode,live,saved,denied}:Props){
    const [index,pick]=useState(-1),[shorten,setShorten]=useState(false),[draft,setDraft]=useState<Draft|null>(null),[notice,status]=useState(''),[busy,setBusy]=useState(false);
    const sequence=useRef(0),lock=useRef(false),selection=useRef<Selection|null>(null);
    const active=useRef(live);active.current=live;
    const path='/api/v1/workspaces/'+space+'/documents/'+id+'/draft';
    const line=fragments[index]?.text.split(/\r\n|\r|\n/u).find(s=>s.trim())??'';
    const chars=Array.from(line).slice(0,800);
    const text=(shorten?chars.slice(0,Math.ceil(chars.length/2)):chars).join('');
    useLayoutEffect(()=>()=>{sequence.current++;},[]);
    function choose(value:number,short=false){sequence.current++;pick(value);setShorten(short);selection.current=null;setDraft(null);status('');}
    async function generate(kind:Kind){
        if(lock.current||!live()||!text)return;
        lock.current=true;setBusy(true);status('');setDraft(null);selection.current=null;
        const seq=++sequence.current,current=()=>seq===sequence.current&&active.current();
        const ensure=()=>{if(!current())throw Error('当前资料已变化，请重新选择。');};
        try{
            const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));ensure();
            const s={kind,version_id:version,fragment:index,excerpt_hash:Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')};
            const value=await rawApi<Draft>(path,'POST',{...s,consent:true},crypto.randomUUID(),
                {'X-MWB-Expected-Actor':actor,...(mode==='qwen'?aiOutboundHeaders:{})},ensure,40_000);
            if(!current())return;
            if(value.workspace_id!==space||value.document_id!==id||value.version_id!==version||value.kind!==kind||!value.token||
                !value.title||!value.body||value.mode!==(mode==='qwen'?'QWEN':'FAKE'))throw Error('草稿来源或版本不一致。');
            selection.current=s;setDraft(value);
        }catch(e){if(current()){if(e instanceof ApiError&&e.status===401)denied();
            else status(e instanceof ApiError?draftFailure(e):message(e));}}
        finally{if(seq===sequence.current){lock.current=false;setBusy(false);}}
    }
    async function confirm(){
        const s=selection.current;if(!draft||!s||lock.current||!live()||!draft.title.trim()||!draft.body.trim())return;
        lock.current=true;setBusy(true);status('');
        const seq=++sequence.current,current=()=>seq===sequence.current&&active.current();
        try{
            const record=await rawApi<{id:string;workspace_id:string;kind:'TASK'|'LEARNING'}>(path+'/confirm','POST',{
                ...s,generation_id:draft.generation_id,token:draft.token,title:draft.title.trim(),body:draft.body.trim(),confirmed:true},
                draft.generation_id,{'X-MWB-Expected-Actor':actor},()=>{if(!current())throw Error('请重新核对选段。');});
            if(!current())return;
            if(!record.id||record.workspace_id!==space||record.kind!==(s.kind==='KNOWLEDGE_QA'?'LEARNING':'TASK'))throw Error('保存回执无法核对。');
            setDraft(null);selection.current=null;status(record.kind==='TASK'?'已保存到当前空间的任务。':'已保存到当前空间的学习笔记。');saved(record.kind,record.id);
        }catch(e){if(current()){if(e instanceof ApiError&&[401,404].includes(e.status))denied();else status(message(e));}}
        finally{if(seq===sequence.current){lock.current=false;setBusy(false);}}
    }
    return <section aria-label="从文档生成草稿" className="document-draft">
        <label>选择文档原段<select aria-label="选择文档原段" value={index} disabled={busy} onChange={e=>choose(Number(e.target.value))}>
            <option value={-1}>请选择一段</option>{fragments.map((f,i)=>f.text.trim()&&<option value={i} key={i}>第 {i+1} 段 · {Array.from(f.text).slice(0,28).join('')}</option>)}</select></label>
        {text&&<>{chars.length>1&&<label><input type="checkbox" checked={shorten} disabled={busy} onChange={e=>choose(index,e.target.checked)}/>仅选前半段</label>}
            <blockquote>{text}</blockquote><small>{mode==='qwen'?'仅向BASE-01（OpenAI / Gemini）发送以上选段，':'本地演示将使用以上选段，'}共 {Array.from(text).length} 字。</small></>}
        <div className="learning-buttons"><button type="button" disabled={!text||busy} onClick={()=>void generate('KNOWLEDGE_QA')}>AI 提炼要点</button>
            <button type="button" disabled={!text||busy} onClick={()=>void generate('TASK_EXTRACT')}>AI 拆解待办</button></div>
        {busy&&<p role="status">处理中…</p>}{notice&&<p role="status">{notice}</p>}
        {draft&&<fieldset disabled={busy}><legend>{draft.mode==='QWEN'?(draft.is_synthetic?'BASE-01（OpenAI / Gemini）模拟草稿':'BASE-01（OpenAI / Gemini）草稿'):'本地演示草稿'}</legend>
            <label>候选标题<input aria-label="文档候选标题" maxLength={200} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>
            <label>候选正文<textarea aria-label="文档候选正文" maxLength={4000} value={draft.body} onChange={e=>setDraft({...draft,body:e.target.value})}/></label>
            <div className="learning-buttons"><button type="button" className="primary" disabled={!draft.title.trim()||!draft.body.trim()} onClick={()=>void confirm()}>
                {draft.kind==='KNOWLEDGE_QA'?'确认保存学习笔记':'确认保存任务'}</button><button type="button" onClick={()=>{setDraft(null);selection.current=null;}}>放弃草稿</button></div>
        </fieldset>}
    </section>;
}
