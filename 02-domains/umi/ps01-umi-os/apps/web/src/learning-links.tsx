import React,{useCallback,useState} from 'react';
import {usePrivateRead,useViewport} from './meetings';

type Kind='LEARNING'|'EXPERIMENT'|'REVIEW';
type Citation={source_id:string;source_version:string;locator:string};
type Row={id:string;workspace_id:string;row_version:number;data:{title:string;kind:Kind;reference:Citation}};
type Page={items:Row[];next_cursor:string|null};
const names:Record<Kind,string>={LEARNING:'学习条目',EXPERIMENT:'实验',REVIEW:'复盘'};
const routes:Record<Kind,string>={LEARNING:'learning-items',EXPERIMENT:'experiments',REVIEW:'reviews'};

export function LearningBacklinks({space,source,version}:{space:string;source:string;version?:number}){
    const [open,setOpen]=useState(false),[cursor,setCursor]=useState(''),[selected,select]=useState<Row|null>(null);
    const close=useCallback(()=>{setOpen(false);select(null);setCursor('');},[]);
    const vp=useViewport(close);
    const params=new URLSearchParams({workspace_id:space,source_id:source});
    if(version)params.set('version',String(version));
    if(cursor)params.set('cursor',cursor);
    const links=usePrivateRead<Page>(open?'/api/v1/learning-links?'+params:null,vp,0,close);
    const item=links.value?.items.find(row=>row.id===selected?.id && row.workspace_id===space);
    const record=usePrivateRead<{workspace_id:string;row_version:number;data:{title:string;paragraphs:{ordinal:number;text:string}[]}}>(
        item?'/api/v1/'+routes[item.data.kind]+'/'+item.id+'?'+new URLSearchParams({workspace_id:space,version:String(item.row_version),current_only:'true'}):null,vp,0,close);
    return <section aria-label="反向学习引用">
        <button type="button" className="text-button" aria-expanded={open} onClick={()=>open?close():setOpen(true)}>{open?'收起学习引用':'查看学习引用'}</button>
        {open && (!links.value?<p role="status">{links.failure || '正在核验引用…'}</p>:!links.value.items.length?<p>本页没有可见的学习引用。</p>:
            <ul>{links.value.items.filter(x=>x.workspace_id===space).map(row=><li key={row.id}>
                <button type="button" onClick={()=>{select(row);window.dispatchEvent(new CustomEvent('mwb-open-learning',{detail:{space,id:row.id,kind:row.data.kind,version:row.row_version}}));}}>
                    {names[row.data.kind]} · {row.data.title}</button></li>)}</ul>)}
        {open && links.value?.next_cursor && <button type="button" onClick={()=>{select(null);setCursor(links.value!.next_cursor!);}}>下一页引用</button>}
        {open && cursor && <button type="button" onClick={()=>{select(null);setCursor('');}}>返回引用首页</button>}
        {item && record.value?.workspace_id===space && record.value.row_version===item.row_version && <article aria-label="关联学习原文">
            <h4>{record.value.data.title} · v{item.row_version}</h4>{record.value.data.paragraphs.filter(p=>p.ordinal>0).map(p=><p key={p.ordinal}>{p.text}</p>)}
        </article>}
    </section>;
}
