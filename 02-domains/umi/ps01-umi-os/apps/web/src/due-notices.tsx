import {useEffect,useRef,useState} from 'react';
import {Icon,Modal} from './shared';
import './due-notices.css';

type Notice={id:string;row_version:number;due_at:string;title?:string;space_name?:string};
type Props<T extends Notice>={
    rows:T[];timezone:string;busy:string|null;issue:string;
    open:(id:string)=>void;acknowledge:(row:T)=>void;
};
const label=(n:Notice)=>n.title?.trim()||'工作台提醒';
const identity=(n:Notice)=>n.id+'/'+n.row_version+'/'+n.due_at;
function headerDate(value:string,zone:string){
    const t=new Date(value);
    const year=(date:Date)=>new Intl.DateTimeFormat('zh-CN',{year:'numeric',timeZone:zone}).format(date);
    return new Intl.DateTimeFormat('zh-CN',{timeZone:zone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',
        hourCycle:'h23',...(year(t)!==year(new Date())?{year:'numeric'}:{})}).format(t);
}
function Bell(){
    return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.65"
      strokeLinecap="round" strokeLinejoin="round"><path d="M5.4 10a6.6 6.6 0 0 1 13.2 0v2.6l2 3.2c.4.8-.1 1.7-1 1.7H4.4c-.9 0-1.4-.9-1-1.7l2-3.2V10ZM10 20.4a3 3 0 0 0 4 0M12 3.4V2"/></svg>;
}
const batch=12;
export function DueNotices<T extends Notice>({rows,timezone,busy,issue,open,acknowledge}:Props<T>){
    const [expanded,setExpanded]=useState(false),[limit,setLimit]=useState(batch);
    const first=rows[0],single=rows.length===1;
    const list=useRef<HTMLDivElement>(null);
    const target=useRef<{id:string;index:number}|null>(null);
    const more=useRef<number|null>(null);
    useEffect(()=>{
        if(!expanded){target.current=null;more.current=null;return;}
        let index=more.current;
        if(target.current&&!busy){
            if(!rows.some(row=>identity(row)===target.current!.id))index=target.current.index;
            target.current=null;
        }
        if(index===null)return;
        more.current=null;
        if(!list.current?.closest('dialog')?.matches(':modal'))return;
        const buttons=list.current.querySelectorAll<HTMLButtonElement>('.due-open');
        buttons[Math.min(index,buttons.length-1)]?.focus();
    },[rows,limit,busy,expanded]);
    if(!first)return null;
    const ack=(row:T,index:number)=>{
        if(busy)return;
        if(expanded)target.current={id:identity(row),index};
        acknowledge(row);
    };
    return <aside className="due-notices" aria-label="到点提醒">
        <div className="due-bar">
            <button type="button" className="due-trigger" aria-haspopup="dialog" aria-expanded={expanded}
                onClick={()=>{setLimit(batch);setExpanded(true);}}>
                <span className="due-bell"><Bell/></span>
                <span className="due-preview">
                    <span className="due-when"><b>到点提醒</b><time dateTime={first.due_at}>{headerDate(first.due_at,timezone)}</time></span>
                    <strong>{label(first)}</strong>
                </span>
                <span className="due-count" aria-live="polite" aria-atomic="true">
                    {single?'查看':rows.length+' 条'}<Icon name="arrow" size={15}/>
                </span>
            </button>
            {single&&<button key={identity(first)} className="due-ack" type="button" title="仅关闭本次提醒" disabled={!!busy} onClick={()=>ack(first,0)}>
                {busy===first.id?'核对中':'知道了'}
            </button>}
        </div>
        {expanded&&<Modal title={'到点提醒 · '+rows.length} className="due-inbox" close={()=>setExpanded(false)}>
            <div className="due-list" ref={list}>
                <p className="due-note">「知道了」只关闭本次提醒，原事项仍保留。</p>
                {issue&&<p className="due-issue" role="alert">{issue}</p>}
                {rows.slice(0,limit).map((row,i)=><article className="due-line" key={identity(row)}>
                    <button className="due-open" type="button" onClick={()=>open(row.id)} aria-haspopup="dialog">
                        <span><time dateTime={row.due_at}>{headerDate(row.due_at,timezone)}</time>{row.space_name&&<span>{row.space_name}</span>}</span>
                        <strong>{label(row)}</strong>
                        <span className="due-details">查看提醒<Icon name="arrow" size={13}/></span>
                    </button>
                    <button className="due-ack" type="button" disabled={!!busy} onClick={()=>ack(row,i)}>
                        {busy===row.id?'核对中':'知道了'}
                    </button>
                </article>)}
                {rows.length>limit&&<button className="due-next" type="button" onClick={()=>{
                    more.current=limit;setLimit(n=>n+batch);
                }}>再看 {Math.min(batch,rows.length-limit)} 条 · 还有 {rows.length-limit} 条</button>}
            </div>
        </Modal>}
    </aside>;
}
