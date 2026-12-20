import {useEffect,useId,useRef,useState} from 'react';
import type {TaskState} from '../../../packages/contracts/p02';
import {stateLabels} from '../../../packages/contracts/task-state';
export function TaskStatePicker({value,options,onChange,disabled}:{value:TaskState|'';options:TaskState[];onChange:(value:TaskState)=>void;disabled:boolean}){
 const [open,setOpen]=useState(false),[active,setActive]=useState(0),root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),id=useId();
 useEffect(()=>{if(open)document.getElementById(id+'-'+active)?.scrollIntoView({block:'nearest'});},[open,active,id]);
 useEffect(()=>{if(!open)return;const close=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node))setOpen(false);};document.addEventListener('pointerdown',close);return()=>document.removeEventListener('pointerdown',close);},[open]);
 function choose(index:number){if(!options[index])return;onChange(options[index]);setOpen(false);trigger.current?.focus();}
 return <div className="task-state-picker" ref={root}><span>变更为</span><button ref={trigger} type="button" role="combobox" aria-label="变更任务状态" aria-haspopup="listbox" aria-expanded={open} aria-controls={open?id:undefined} aria-activedescendant={open?id+'-'+active:undefined} disabled={disabled} onClick={()=>{setActive(Math.max(0,options.indexOf(value as TaskState)));setOpen(!open);}} onKeyDown={e=>{
  if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();setOpen(true);setActive(i=>e.key==='Home'?0:e.key==='End'?options.length-1:!open?Math.max(0,options.indexOf(value as TaskState)):(i+(e.key==='ArrowDown'?1:-1)+options.length)%options.length);}
  else if(open&&(e.key==='Enter'||e.key===' ')){e.preventDefault();choose(active);}else if(e.key==='Escape'&&open){e.preventDefault();e.stopPropagation();setOpen(false);}else if(e.key==='Tab')setOpen(false);
 }}>{value?stateLabels[value]:'选择下一状态'}<span aria-hidden="true">⌄</span></button>{open&&<div id={id} role="listbox" aria-label="任务目标状态">{options.map((s,i)=><button type="button" tabIndex={-1} role="option" aria-selected={s===value} id={id+'-'+i} key={s} className={i===active?'is-active':''} onPointerMove={()=>setActive(i)} onClick={()=>choose(i)}>{stateLabels[s]}</button>)}</div>}</div>;
}
