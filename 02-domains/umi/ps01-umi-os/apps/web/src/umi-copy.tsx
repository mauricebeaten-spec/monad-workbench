import {useState} from 'react';

export function CopyText({text,label}:{text:string;label:string}){
  const [status,setStatus]=useState('');
  async function copy(){
    try {await navigator.clipboard.writeText(text); setStatus('已复制');}
    catch {setStatus('剪贴板不可用，可选中正文手动复制。');}
  }
  return <span><button type="button" className="dt-btn" onClick={()=>void copy()}>{label}</button>
    {status && <small role="status"> {status}</small>}</span>;
}
