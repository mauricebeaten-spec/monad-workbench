import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {boardSpaceName,Icon,Modal,spaceTone,type Space} from './shared';
import {noteTitle} from '../../../packages/contracts/task-state';
import type {LifecycleNote} from './note-list';
import {shortExcerpt} from './notebook-pages';

type Props={
 items:LifecycleNote[];
 spaces:Space[];timezone?:string;
 remove:(id:string)=>void;
 close:()=>void;
};

function NoteCopy({children,content}:{children:ReactNode;content:string}){
 const [open,expanded]=useState(false);
 return <details className="nb-review-copy" onToggle={e=>expanded(e.currentTarget.open)}>
  {children}
  {open&&content&&<div className="nb-original" dir="auto">{content}</div>}
 </details>;
}

// Display the verified selection owned by the open notebook. This view
// has no API calls, copies of the selection or destructive commands.
export function NotebookReview({items,spaces,timezone,remove,close}:Props){
 const date=new Intl.DateTimeFormat('zh-CN',{timeZone:timezone,year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
 const shared=items.filter(n=>n.visibility==='WORKSPACE_MEMBERS').length;
 const list=useRef<HTMLOListElement>(null);
 const next=useRef<string>('');
 useLayoutEffect(()=>{
  if(!next.current)return;
  const buttons=list.current?.querySelectorAll<HTMLButtonElement>('.nb-unpick');
  const target=buttons&&Array.from(buttons).find(b=>b.dataset.pick===next.current);
  next.current='';
  target?.focus({preventScroll:true});
  target?.scrollIntoView({block:'nearest'});
 },[items]);
 const takeOut=(i:number)=>{
  next.current=(items[i+1]??items[i-1])?.id??'';
  if(items.length===1)close();
  remove(items[i].id);
 };
 return <Modal className="nb-review" title="核对已选备忘" close={close}>
   <div className="nb-review-summary" tabIndex={-1} data-autofocus role="status" aria-atomic="true">
    <span>已选 <strong>{items.length}</strong> 条{shared>0&&<> · 其中 {shared} 条共享</>}</span>
    <span>取消勾选会保留原笔记</span>
   </div>
   <ol className="nb-review-list" aria-label="已选备忘" ref={list}>
    {items.map((n,i)=>{
     const title=noteTitle(n.title),space=spaces.find(s=>s.id===n.workspace_id)!;
     const excerpt=shortExcerpt(n.content,title,'');
     return <li className={'nb-review-item '+spaceTone(space)} key={n.id}>
      <NoteCopy content={n.content}>
       <summary>
        <span className="nb-review-context">
         <span className="workspace-tag dt-space-pill" title={space.name}>{boardSpaceName(space)}</span>
         <span>{n.visibility==='WORKSPACE_MEMBERS'?'共享':'仅自己'}</span>
         <Icon name="arrow" size={14}/>
        </span>
        <strong>{title}</strong>
        {excerpt&&<span className="nb-sample">{excerpt}</span>}
       </summary>
       <p>更新于 {date.format(new Date(n.updated_at))} · {space.name}</p>
      </NoteCopy>
      <button type="button" className="nb-unpick" data-pick={n.id} aria-label={'取消勾选第 '+(i+1)+' 条，'+title}
       onClick={()=>takeOut(i)}>取消勾选</button>
     </li>;
    })}
   </ol>
   <footer><button type="button" className="primary" onClick={close}>完成核对</button></footer>
  </Modal>;
}
