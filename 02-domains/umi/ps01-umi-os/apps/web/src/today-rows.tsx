import {Fragment,useLayoutEffect,useRef,useState,type ReactElement} from 'react';
import {Icon} from './shared';

const step=16;
type Item={id:string;title:string};
export function section<T extends Item>(name:string,items:T[],draw:(item:T,hidden:boolean)=>ReactElement,heading=false){
 return {name,heading,items,draw:(i:number,hidden:boolean)=>draw(items[i],hidden)};
}
type Group=ReturnType<typeof section>;

// Keep the complete domain result and ordering. Mount a small first slice per
// section, then retain visited rows so filtering cannot erase an inline draft.
export function TodayRows({label,groups}:{label:string;groups:Group[]}){
 const [query,setQuery]=useState('');
 const [counts,setCounts]=useState<number[]>([]);
 const seen=useRef(new Set<string>()),mounted=new Set<string>();
 const find=useRef<HTMLInputElement>(null),jump=useRef('');
 const term=query.trim().toLowerCase();
 const total=groups.reduce((sum,g)=>sum+g.items.length,0);
 let hits=0;
 const body=groups.map((group,i)=>{
  const limit=counts[i]??step;
  let matches=0,firstHidden='';
  const content=group.items.map((row,index)=>{
   const match=!term||row.title.toLowerCase().includes(term);
   const show=match&&++matches<=limit;
   if(match&&!show&&!firstHidden)firstHidden=row.id;
   if(!show&&!seen.current.has(row.id))return null;
   mounted.add(row.id);
   return group.draw(index,!show);
  });
  hits+=matches;
  const more=Math.min(step,matches-limit);
  return <Fragment key={group.name}>
   {matches>0&&group.heading&&<li className="dt-schedule-title"><h3>{group.name}</h3></li>}
   {content}
   {more>0&&<li className="dt-list-more"><button type="button" onClick={()=>{
     jump.current=firstHidden;
     setCounts(current=>{const next=current.slice();next[i]=limit+more;return next;});
    }}>再显示 {more} 项{group.name} <span>{limit} / {matches}</span></button></li>}
  </Fragment>;
 });
 useLayoutEffect(()=>{
  seen.current=mounted;
  const id=jump.current;
  if(!id||!find.current)return;
  jump.current='';
  const key=CSS.escape(id);
  const button=find.current.closest('ul')?.querySelector<HTMLButtonElement>(
   '[data-task="'+key+'"] .dt-task-link,[data-project="'+key+'"] .dt-project-link');
  button?.focus({preventScroll:true});button?.scrollIntoView({block:'nearest'});
 });
 const clear=()=>{setQuery('');find.current?.focus();};
 return <>
  {(total>step||query!=='')&&<li className="dt-list-find">
   <label><Icon name="search" size={15}/>
    <input ref={find} type="text" value={query} maxLength={240} autoComplete="off" aria-label={'查找'+label}
     onChange={e=>setQuery(e.target.value)} placeholder={'在 '+total+' 项中查找标题'}
     onKeyDown={e=>{if(e.key==='Escape'&&query&&!e.nativeEvent.isComposing&&e.keyCode!==229){
       e.stopPropagation();e.preventDefault();clear();
     }}}/>
   </label>
   {term&&<span role="status">{hits?'匹配 '+hits+' 项':'没有匹配'}</span>}
   {query!==''&&<button type="button" onClick={clear} aria-label={'清除'+label+'查找'}><Icon name="close" size={15}/></button>}
  </li>}
  {body}
 </>;
}
