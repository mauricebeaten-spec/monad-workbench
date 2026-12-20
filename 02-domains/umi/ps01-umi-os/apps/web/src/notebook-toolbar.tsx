import {useLayoutEffect,useState,useRef} from 'react';
import {Icon,type Space} from './shared';
import type {LifecycleNote} from './note-list';
import {NotebookReview} from './desk-views';

type Props={
 query:string;sort:string;filter:string;count:number;hasMore:boolean;scope:string;
 busy:boolean;bulk:boolean;selected:Set<string>;actor:string;spaces:Space[];timezone?:string;
 notes:LifecycleNote[];remove:(id:string)=>void;locked:boolean;fault:boolean;
 setQuery:(text:string)=>void;setSort:(s:string)=>void;setFilter:(s:string)=>void;
 composing:(ime:boolean)=>void;toggle:()=>void;move:()=>void;
};
export function NotebookToolbar({query,sort,filter,count,hasMore,scope,busy,bulk,selected,actor,spaces,notes,remove,timezone,
 locked,fault,setQuery,setSort,setFilter,composing,toggle,move}:Props){
 const [review,show]=useState(false);
 const trigger=useRef<HTMLButtonElement>(null);
 const leave=useRef<HTMLButtonElement>(null);
 const ready=bulk&&selected.size>0&&selected.size<=50&&!locked&&!busy&&!fault;
 const items=ready&&review?notes.filter(n=>selected.has(n.id)&&n.created_by===actor&&!n.trashed_at&&
    (!scope||n.workspace_id===scope)&&spaces.some(s=>s.id===n.workspace_id)):[];
 const visible=review&&ready&&items.length===selected.size;
 useLayoutEffect(()=>{
  if(!review)return;
  const close=()=>show(false);
  if(!visible||document.visibilityState!=='visible'){close();return;}
  window.addEventListener('pagehide',close);
  document.addEventListener('visibilitychange',close);
  return()=>{
   window.removeEventListener('pagehide',close);
   document.removeEventListener('visibilitychange',close);
  };
 },[visible,review]);
 function closeReview(){
  show(false);
  requestAnimationFrame(()=>{
   const button=trigger.current;
   if(!button?.isConnected||document.querySelector('dialog[open]'))return;
   if(document.activeElement===document.body||document.activeElement===button||document.activeElement?.matches('.quick-trigger,.page-heading .primary')){
    (button.disabled?leave.current:button)?.focus({preventScroll:true});
   }
  });
 }
 const input=useRef<HTMLInputElement>(null);
 const clear=()=>{composing(false);setQuery('');input.current?.focus();};
 return <>
  <div className="notes-toolbar nb-controls">
   <div className="nb-search"><Icon name="search" size={17}/>
    <input ref={input} aria-label="搜索当前范围" value={query} maxLength={100} placeholder="搜索标题或正文" disabled={locked}
      onCompositionStart={()=>composing(true)}
      onCompositionEnd={e=>{setQuery(e.currentTarget.value);composing(false);}}
      onBlur={()=>composing(false)}
      onChange={e=>setQuery(e.target.value)}
      onKeyDown={e=>{
       if(e.key==='Escape'&&query&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();e.stopPropagation();clear();}
      }}/>
    {query?<button type="button" aria-label="清空搜索" className="icon-button" disabled={locked} onClick={clear}><Icon name="close"/></button>:<kbd aria-hidden="true">/</kbd>}
   </div>
   <select aria-label="笔记排序" title="排序" value={sort} disabled={locked} onChange={e=>setSort(e.target.value)}>
    <option value="updated">最近更新</option><option value="created">创建时间</option><option value="title">按标题</option>
   </select>
   <select aria-label="笔记筛选" title="按作者和可见范围筛选" value={filter} disabled={locked} onChange={e=>setFilter(e.target.value)}>
    <option value="all">{scope?'当前空间':'全部备忘'}</option><option value="mine">我创建的</option><option value="shared">与我共享</option><option value="private">仅自己</option>
   </select>
   <span className="nb-count" role="status" aria-atomic="true">{busy?'读取中':fault?'待核对':<>已显示 <b>{count}</b> 条{hasMore?' · 还有更多':''}</>}</span>
   <button type="button" className="nb-toggle text-button" aria-pressed={bulk} disabled={locked||(!bulk&&(!count||busy))} onClick={toggle}>
    {bulk?'退出批量选择':'批量选择'}
   </button>
  </div>
  {bulk&&<div className="bulk-actions nb-pick">
   <button type="button" className="nb-check" ref={trigger} aria-label="核对已选备忘"
     aria-haspopup="dialog" disabled={!ready} onClick={()=>show(true)}>
    <span>已选 <strong>{selected.size}</strong> / 50</span>
    <span className="nb-check-label">核对</span><Icon name="arrow" size={15}/>
   </button>
   <button type="button" className="nb-end" ref={leave} aria-label="退出选择" disabled={locked} onClick={toggle}>退出</button>
   <button type="button" className="secondary nb-move" disabled={!ready} onClick={move}>
    <span>将所选移至回收站</span>
   </button>
    <span className="nb-count-live" role="status" aria-atomic="true">已选 {selected.size} 条，最多 50 条{selected.size===50?'，已满':''}</span>
  </div>}
  {visible&&<NotebookReview items={items} spaces={spaces} timezone={timezone} remove={remove} close={closeReview}/>}
 </>;
}
