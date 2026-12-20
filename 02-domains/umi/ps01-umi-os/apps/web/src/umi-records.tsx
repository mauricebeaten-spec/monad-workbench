import type {ReactNode} from 'react';
import './umi-records.css';

type Facts=[string,ReactNode][];

export function RecordFacts({items}:{items:Facts}){
  return <dl className="mwb-kv-grid umi-record-facts">{items.map(([label,value])=>
    <div className="mwb-kv-item" key={label}><dt className="mwb-kv-label">{label}</dt><dd className="mwb-kv-value">{value||'未填写'}</dd></div>)}</dl>;
}

export function RecordCard({label,items,onOpen,disabled=false}:{label:string;items:Facts;onOpen:()=>void;disabled?:boolean}){
  return <article className="mwb-brief-card umi-saved-record">
    <h4><button type="button" onClick={onOpen} disabled={disabled}>{label}<span aria-hidden="true"> ›</span></button></h4>
    <RecordFacts items={items}/>
  </article>;
}

export function displayReference(value:string){
  return value.replace(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/ig,id=>'#'+id.slice(-4).toUpperCase());
}
