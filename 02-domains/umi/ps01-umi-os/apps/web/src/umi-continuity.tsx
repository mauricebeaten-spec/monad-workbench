import {accountRead} from './tab-account';
import {useEffect,useRef,useState} from 'react';

export function ContinuityPanel(){
  const [problem,setProblem]=useState(''),[busy,setBusy]=useState(false);
  const downloading=useRef<AbortController|null>(null);
  useEffect(()=>()=>downloading.current?.abort(),[]);
  async function download(){
    if(downloading.current)return;
    const handle=new AbortController();
    downloading.current=handle;setBusy(true);setProblem('');
    try{const r=await accountRead('/api/umi/emergency-ledger.csv',{signal:AbortSignal.any([handle.signal,AbortSignal.timeout(60000)]),credentials:'same-origin',cache:'no-store',redirect:'error'});
      if(r.status!==200||r.headers.has('content-range')||!/^text\/csv(?:;|$)/i.test(r.headers.get('content-type')||''))throw Error('账本未能完整读取，请重新核对。');
      const content=await r.blob();
      r.checkAccount();
      if(handle.signal.aborted)return;
      if(!content.size||(!r.headers.get('content-encoding')&&r.headers.has('content-length')&&
          Number(r.headers.get('content-length'))!==content.size))throw Error('INCOMPLETE_DOWNLOAD');
      const url=URL.createObjectURL(content),a=document.createElement('a');
      a.href=url;a.download=r.headers.get('content-disposition')?.match(/filename="([\w.-]+)"/)?.[1]??'Umi-ledger.csv';
      document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch{if(!handle.signal.aborted)setProblem('未能获取完整账本，请检查连接与访问权限。');}
    finally{downloading.current=null;setBusy(false);}
  }
  return <div className="umi-panel-form">
    <section className="mwb-brief-card"><h3>离线应急账本</h3><p>导出外部同步待办、个人待办、决策日志和试错额度快照，可直接用 Excel 或任意表格工具打开。</p>
    <button type="button" className="mwb-btn-secondary" disabled={busy} onClick={()=>void download()}>导出离线应急账本（CSV）</button></section>
    {problem&&<p role="alert">{problem}</p>}
  </div>;
}
