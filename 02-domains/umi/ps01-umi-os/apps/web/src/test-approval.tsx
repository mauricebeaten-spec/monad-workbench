import React,{useEffect,useState} from 'react';
import {rawApi,message} from './shared';
import './test-approval.css';

type Receipt={id:string;operation_id:string;scenario:string;state:string;reason?:string;created?:string;preparation?:string;index_integrity?:string;archive_state?:string;effect_present?:boolean|null;evidence_total?:number;evidence_truncated?:boolean;evidence?:{name:string;sha256:string;result:string;reason:string}[]};
type ReceiptPage={items:Receipt[];next_cursor:string|null;has_more:boolean;page_size:number};
type Submission={submission_result:string;reason:string;audit_persisted:boolean;receipt:Receipt};
const labels:Record<string,string>={NOT_REGISTERED:'待提交',SUCCEEDED_CONSUMED:'执行完成',REJECTED:'拒绝执行',INDETERMINATE:'结果不确定（INDETERMINATE）'};
const names:Record<string,string>={valid:'正常合成授权','bad-signature':'错误签名拒绝','wrong-identity':'错误操作身份拒绝',indeterminate:'结果不确定保护'};
export function TestApproval({actor}:{actor:string}){
 const[items,setItems]=useState<Receipt[]>([]),[selected,setSelected]=useState<Receipt|null>(null),[scenario,setScenario]=useState('valid'),[busy,setBusy]=useState(true),[error,setError]=useState(''),[submission,setSubmission]=useState<Submission|null>(null);
 const[nextCursor,setNextCursor]=useState<string|null>(null),[page,setPage]=useState(1);
 async function load(cursor?:string){const r=await rawApi<ReceiptPage>('/api/v1/test-approval/operations'+(cursor?'?cursor='+encodeURIComponent(cursor):''));setItems(r.items);setNextCursor(r.next_cursor);setPage(n=>cursor?n+1:1);}
 useEffect(()=>{let active=true;setBusy(true);void rawApi<ReceiptPage>('/api/v1/test-approval/operations').then(r=>{if(active){setItems(r.items);setNextCursor(r.next_cursor);setPage(1);}}).catch(e=>{if(active)setError(message(e));}).finally(()=>{if(active)setBusy(false);});return()=>{active=false;};},[actor]);
 async function perform(fn:()=>Promise<void>){if(busy)return;setBusy(true);setError('');try{await fn();}catch(e){setError(message(e)+'。未自动重试；请只查询已有收据。');}finally{setBusy(false);}}
 async function query(id:string){await perform(async()=>{setSelected(await rawApi<Receipt>('/api/v1/test-approval/operations/'+id));setSubmission(null);});}
 return <section className="test-approval" aria-label="TEST_ONLY 审批执行">
  <p className="test-approval-notice">仅合成测试 · 在隔离目录写入一次固定标记。正式 Card A/B 执行关闭。</p>
  <div className="test-approval-controls"><label>模拟场景<select aria-label="模拟场景" value={scenario} disabled={busy} onChange={e=>setScenario(e.target.value)}>{Object.entries(names).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></label>
   <button className="secondary" disabled={busy} onClick={()=>void perform(async()=>{const r=await rawApi<Receipt>('/api/v1/test-approval/operations','POST',{scenario});setSelected(r);setSubmission(null);await load();})}>准备合成审批</button>
   <button className="text-button" disabled={busy} onClick={()=>void perform(()=>load())}>刷新收据列表</button></div>
  {error&&<p role="alert" className="error-banner">{error}</p>}
  {busy&&<p role="status">处理中，尚不能判定执行成功…</p>}
  {selected&&<article className="test-approval-detail" aria-label="当前操作收据">
   <h2>写入一次合成标记</h2><p>内容：TEST_ONLY 固定文本及本次唯一授权关联。不修改业务资料。</p>
   <dl><dt>操作 ID</dt><dd data-testid="operation-id">{selected.operation_id}</dd><dt>授权状态</dt><dd data-testid="receipt-state">{labels[selected.state]||selected.state}</dd><dt>模拟场景</dt><dd>{names[selected.scenario]}</dd>
    {selected.reason&&<><dt>拒绝或停止原因</dt><dd data-testid="receipt-reason">{selected.reason}</dd></>}
    <dt>执行效果</dt><dd>{selected.state==='SUCCEEDED_CONSUMED'?'后端已校验固定标记及持久账本一致':selected.effect_present?'观察到执行标记；最终结果须保持不确定':selected.effect_present===null?'无法核验，不能认定未执行':'尚无已验证成功结果'}</dd>
    <dt>准备状态</dt><dd data-testid="preparation-state">{selected.preparation}</dd><dt>索引完整性</dt><dd data-testid="index-integrity">{selected.index_integrity}</dd><dt>归档状态</dt><dd>{selected.archive_state}</dd></dl>
   {selected.state==='INDETERMINATE'&&<p className="test-approval-warning">结果不确定，禁止自动重试，也不会因为重新查询而执行。</p>}
   <div className="test-approval-controls"><button className="primary" disabled={busy||selected.state==='INDETERMINATE'||selected.preparation!=='READY'} onClick={()=>void perform(async()=>{const r=await rawApi<Submission>('/api/v1/test-approval/operations/'+selected.id+'/submit','POST',{});setSubmission(r);setSelected(r.receipt);await load();})}>{selected.state==='SUCCEEDED_CONSUMED'?'再次提交同一授权（应拒绝）':'提交模拟审批'}</button>
    <button className="secondary" disabled={busy} onClick={()=>void query(selected.id)}>查询持久化收据</button></div>
   {submission&&<p role="status" data-testid="submission-result">本次提交：{labels[submission.submission_result]||submission.submission_result} · {submission.reason} · {submission.audit_persisted?'收据已落盘':'证据未确认，停止操作'}</p>}
   <h3>持久化证据关联</h3>{!selected.evidence?.length?<p>尚无执行收据。</p>:<ul className="test-approval-evidence">{selected.evidence.map(e=><li key={e.name}>{e.result} · {e.reason}<details><summary>证据标识</summary><code>{e.name}</code><br/><code>SHA256 {e.sha256}</code></details></li>)}</ul>}
  </article>}
  <h2>我的测试操作</h2><p>列表和收据查询均为只读；服务重启后仍可查询。每页最多 20 条；翻页期间新增的操作在刷新后显示。</p><p data-testid="receipt-page">第 {page} 页 · {items.length} 条</p><ul className="test-approval-list">{items.map(r=><li key={r.id} data-reference={r.id}><button className="text-button" aria-label={'查看操作 '+r.operation_id} onClick={()=>void query(r.id)} disabled={busy}>{r.operation_id}</button><span>{labels[r.state]||r.state}{r.preparation!=='READY'?' · 准备未完成':''}</span></li>)}</ul>
  <button className="secondary" disabled={busy||!nextCursor} onClick={()=>void perform(()=>load(nextCursor!))}>下一页收据</button>
 </section>;
}
