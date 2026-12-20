import {memo,type RefObject,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {isPinnedNote,noteTitle} from '../../../packages/contracts/task-state';
import {coreWrites} from './read-only-view';
import {boardSpaceName,spaceTone,Icon,type Note,type Space} from './shared';
import {literal,shortExcerpt} from './notebook-pages';

export type LifecycleNote=Note&{trashed_at?:string|null};
type ListProps={
 notes:LifecycleNote[];spaces:Space[];scope:string;actor:string;timezone?:string;query:string;trash:boolean;bulk:boolean;
 selected:Set<string>;selectedId?:string;toggle:(id:string)=>void;open:(note:Note)=>void;
 action:(notes:LifecycleNote[])=>void;purge:(note:LifecycleNote)=>void;pin:(note:LifecycleNote)=>void;locked:boolean;
};

function matchText(text:string,pattern:RegExp|null){
 const hit=pattern?.exec(text);
 if(!hit)return text;
 const i=hit.index;
 return <>{text.slice(0,i)}<mark>{hit[0]}</mark>{text.slice(i+hit[0].length)}</>;
}

export function NoteList({notes,spaces,scope,actor,timezone,query,trash,bulk,selected,selectedId,toggle,open,action,purge,pin,locked}:ListProps){
 const[menu,setMenu]=useState('');
 // Event handlers close over the owning notebook's current account, pages
 // and in-flight operations. Only the committed render supplies handlers.
 const actions=useRef({toggle,open,action,purge,pin});
 useLayoutEffect(()=>{actions.current={toggle,open,action,purge,pin};});
 const popup=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(locked||bulk)setMenu('');},[locked,bulk]);
 useLayoutEffect(()=>{
   const el=popup.current,host=el?.parentElement;
   if(!el||!host)return;
   const place=()=>{
     const app=host.closest('.app-shell'),top=app?.querySelector('.topbar')?.getBoundingClientRect();
     const nav=app?.querySelector('.bottom-nav')?.getBoundingClientRect();
     const box=host.getBoundingClientRect();
     const before=box.top-Math.max(0,top?.bottom??0)-8;
     const after=(nav?.width?nav.top:innerHeight)-box.bottom-8;
     const up=after<210&&before>after;
     el.classList.toggle('nb-up',up);el.classList.toggle('nb-down',!up);
     el.style.maxHeight=Math.max(48,Math.floor(up?before:after))+'px';
   };
   place();
   window.addEventListener('resize',place);
   window.addEventListener('scroll',place,{passive:true});
   return()=>{window.removeEventListener('resize',place);window.removeEventListener('scroll',place);};
 },[menu,locked,bulk,notes]);
 const date=useMemo(()=>new Intl.DateTimeFormat('zh-CN',{timeZone:timezone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}),[timezone]);
 const pattern=useMemo(()=>query?literal(query):null,[query]);
 const rows=useMemo(()=>notes.map(n=>{
  const title=noteTitle(n.title);
  return {n,title,excerpt:shortExcerpt(n.content,title,query),stamp:date.format(new Date(n.trashed_at||n.updated_at))};
 }),[notes,query,date]);
 return <div className={'note-list nb-list'+(notes.length>90?' nb-long':'')}>{rows.map(({n,title,excerpt,stamp})=>
  <Row key={n.id} n={n} title={title} excerpt={excerpt} stamp={stamp}
   space={spaces.find(s=>s.id===n.workspace_id)} scope={scope} actor={actor}
   pattern={pattern} trash={trash} bulk={bulk} picked={selected.has(n.id)}
   active={selectedId===n.id} capped={selected.size>=50} locked={locked}
   more={!bulk&&menu===n.id&&!locked} setMenu={setMenu} popup={popup} actions={actions}/>)}</div>;
}

type RowProps={
 n:LifecycleNote; title:string; excerpt:string; stamp:string; space?:Space; scope:string; actor:string;
 pattern:RegExp|null; trash:boolean; bulk:boolean; picked:boolean; active:boolean; capped:boolean;
 locked:boolean; more:boolean; setMenu:(id:string)=>void; popup:RefObject<HTMLDivElement|null>;
 actions:RefObject<Pick<ListProps,'toggle'|'open'|'action'|'purge'|'pin'>>;
};

const Row=memo(function Row({n,title,excerpt,stamp,space,scope,actor,pattern,trash,bulk,picked,active,
 capped,locked,more,setMenu,popup,actions}:RowProps){
  const owner=n.created_by===actor&&!!space,pinned=isPinnedNote(n.title);
  const canPin=coreWrites&&!trash&&!bulk&&owner&&!active;
  return <article className={'note-row r2-row '+spaceTone(space)+(active?' is-active':'')+(picked?' is-selected':'')} data-record-id={n.id}>
   {bulk&&owner&&<label className="selection-target"><input type="checkbox" aria-label={'选择笔记：'+title}
    disabled={locked||!picked&&capped} checked={picked} onChange={()=>actions.current.toggle(n.id)}/></label>}
   <button className="note-open" aria-current={active?true:undefined} onClick={()=>actions.current.open(n)}>
    <span className="note-main">
     <span className="note-copy">
      <span className="nb-subject">{pinned&&<small className="note-pin-badge">置顶</small>}
       <strong className="note-title" title={title}>{matchText(title,pattern)}</strong>
      </span>
      {excerpt&&<span className="note-excerpt">{matchText(excerpt,pattern)}</span>}
     </span>
     <span className="note-meta">
      {!scope&&space&&<span title={space.name} className="workspace-tag dt-space-pill">{boardSpaceName(space)}</span>}
      {n.visibility==='WORKSPACE_MEMBERS'?<span className="nb-group"><Icon name="grid" size={12}/>{owner?'共享':'与我共享'}</span>:!coreWrites&&<span>仅自己</span>}
      <time dateTime={n.trashed_at||n.updated_at}>{trash?'删除于 ':''}{stamp}</time>
     </span>
    </span>
   </button>
   {!bulk&&<div className="row-more" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMenu('');}}
      onKeyDown={e=>{
       if(e.key==='Escape'&&more){e.preventDefault();e.stopPropagation();setMenu('');e.currentTarget.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus();}
      }}>
    {canPin&&<button type="button" className="icon-button note-pin-button" aria-label={(pinned?'取消置顶':'置顶')+'：'+title}
      title={pinned?'取消置顶':'置顶'} aria-pressed={pinned} disabled={locked} onClick={()=>actions.current.pin(n)}><Icon name="pin" size={16}/></button>}
    <button type="button" className="icon-button nb-more" aria-label={'更多：'+title} aria-expanded={more} disabled={locked}
      onClick={()=>setMenu(more?'':n.id)}>···</button>
    {more&&<div className="more-menu" ref={popup}
     onMouseDown={e=>{if(e.button===0)e.preventDefault();}}
     onClickCapture={e=>e.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.nb-more')?.focus({preventScroll:true})}>
     <button onClick={()=>{setMenu('');actions.current.open(n);}}>打开</button>
     {canPin&&<button onClick={()=>{setMenu('');actions.current.pin(n);}}>{pinned?'取消置顶':'置顶'}</button>}
     {!trash&&owner&&<button onClick={()=>{setMenu('');actions.current.open(n);}}>编辑</button>}
     {owner&&<button className={trash?'':'danger'} onClick={()=>{setMenu('');actions.current.action([n]);}}>{trash?(coreWrites?'恢复':'恢复为仅自己'):'移至回收站'}</button>}
     {trash&&owner&&<button className="danger" onClick={()=>{setMenu('');actions.current.purge(n);}}>彻底删除</button>}
    </div>}
   </div>}
  </article>;
});
