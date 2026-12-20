import {useEffect,useRef,useState} from 'react';
import {api,Modal,message,type Space} from './shared';
import {kindLabels} from './action-common';
import {coreWrites} from './read-only-view';
import type {ActionKind} from '../../../packages/contracts/p02';
import {type P03Kind} from '../../../packages/contracts/p03';
export type PurgeScope={mode:'single'|'selected'|'scope';space?:string;q?:string;ids?:string[]};
type Preview={preview_id:string;candidate_count:number;expires_at:string;items:{id:string;workspace_id:string;title:string;visibility:string;record_kind?:ActionKind|P03Kind|'DOCUMENT';dependency_of?:string|null;risk?:string}[]};
const riskLabel:Record<string,string>={HIGH_SIGNED_CONTRACT:'已签署版本，须额外确认',HIGH_CONFIRMED_OBLIGATION:'已确认法律期限，须额外确认',HIGH_PAID_FINANCE:'已记录支付或对方确认，须额外确认',BLOCKED_CONFIRMED_OBLIGATION:'存在已确认法律义务，不能直接删除来源版本',BLOCKED_PROJECT_DEPENDENCIES:'仍有专业子记录，请先处理关联；不会级联删除'};
function dailyPurgeError(error:unknown,fallback:string){
 const detail=message(error);
 if(!(error instanceof Error))return fallback;
 if(error.message==='PURGE_EMPTY')return '当前范围没有可彻底删除的事项。';
 if(error.message==='PURGE_HIGH_RISK_CONFIRMATION_REQUIRED')return '请输入“高风险删除”完成额外确认。';
 if(error.message==='NOT_FOUND'||error.message==='FORBIDDEN')return '当前清单已不可用，请返回回收站重新查看。';
 return error instanceof TypeError||error.message==='INTERNAL_ERROR'||detail===error.message?fallback:detail;
}
export type PurgeResult={operation_id:string;total:number;deleted:number;skipped:number;failed:number;pending:number;journal_limit?:boolean;items:{id:string;status:string}[]};
export function PurgeDialog({scope,spaces,close,done}:{scope:PurgeScope;spaces:Space[];close:()=>void;done:(r:PurgeResult)=>void}){
 const[preview,setPreview]=useState<Preview|null>(null),[error,setError]=useState(''),[typed,setTyped]=useState(''),[riskTyped,setRiskTyped]=useState(''),[busy,setBusy]=useState(false),[expired,setExpired]=useState(false),[result,setResult]=useState<PurgeResult|null>(null);
 const highRisk=!!preview?.items.some(i=>i.risk?.startsWith('HIGH_'));
 const key=useRef(crypto.randomUUID()),lock=useRef(false),live=useRef(true),previewRef=useRef<Preview|null>(null);
 useEffect(()=>{live.current=true;let active=true;void api<Preview>('/api/v1/trash/purge/preview','POST',scope).then(p=>{if(active){previewRef.current=p;setPreview(p);}else void api(`/api/v1/trash/purge/preview/${p.preview_id}/cancel`,'POST').catch(()=>{});}).catch(e=>{if(active)setError(coreWrites?dailyPurgeError(e,'暂时无法读取删除清单，请稍后重试。'):message(e));});return()=>{active=false;live.current=false;const p=previewRef.current;if(p&&!lock.current)void api(`/api/v1/trash/purge/preview/${p.preview_id}/cancel`,'POST').catch(()=>{});};},[]);
 useEffect(()=>{if(!preview)return;const t=setTimeout(()=>setExpired(true),Math.max(0,new Date(preview.expires_at).getTime()-Date.now()));return()=>clearTimeout(t);},[preview]);
 async function execute(){if(!preview||lock.current||expired||(scope.mode!=='single'&&typed!=='删除')||(highRisk&&riskTyped!=='高风险删除'))return;lock.current=true;setBusy(true);setError('');
  try{const r=await api<PurgeResult>('/api/v1/trash/purge/execute','POST',{preview_id:preview.preview_id,scope,confirmation:scope.mode==='single'?'CONFIRM':typed,...(highRisk?{risk_confirmation:riskTyped}:{})},key.current);if(!live.current)return;setResult(r);setPreview(null);previewRef.current=null;done(r);if(r.deleted===r.total&&r.failed+r.skipped+r.pending===0)close();}
  catch(e){if(live.current)setError(coreWrites?dailyPurgeError(e,'暂时无法确认删除结果，可以重试本次删除。'):message(e)+'。可安全重试本次固定清单；若日志门禁拒绝，请按运行手册核对。');}
  finally{lock.current=false;if(live.current)setBusy(false);}
 }
 const noun=preview?.items.length&&preview.items.every(i=>i.record_kind==='DOCUMENT')?'知识文档':
    preview?.items.some(i=>i.record_kind&&i.record_kind!=='NOTE')?'事项':'笔记';
 const scopeName=spaces.find(s=>s.id===scope.space)?.name||(coreWrites?'个人总览 · 全部空间':'个人总览 · 全部授权空间');
 const label=scope.mode==='scope'?(scope.q?'清空筛选结果':'清空当前范围回收站'):scope.mode==='single'?`彻底删除这条${noun}？`:`彻底删除所选${noun}？`;
 return <Modal title={result?'永久删除结果':label} close={()=>{if(!busy)close();}}><div className="purge-dialog" onKeyDown={e=>{if(e.key==='Enter'&&!(e.target as HTMLElement).closest('[data-cancel]')){e.preventDefault();e.stopPropagation();}}}>
 {result?<><p role="status">已彻底删除 {result.deleted} 条事项，无法从工作台恢复。</p>
  {(result.skipped+result.failed+result.pending)>0&&<p className="error" role="alert">{coreWrites?`本次未全部完成。跳过 ${result.skipped} 条，失败 ${result.failed} 条，待处理 ${result.pending} 条。`:`${result.skipped} 条因状态或权限变化跳过；${result.failed} 条失败；${result.pending} 条尚未处理。本次未全部完成。`}</p>}
  <p>处理范围：{scope.q?`筛选结果「${scope.q}」`:scopeName}。{!coreWrites&&'未纳入确认清单的新记录保持不变。'}</p>
  {result.journal_limit&&<p role="alert">{coreWrites?'已达到删除记录的保存上限，剩余事项仍在回收站。':'删除日志已达上限。待处理的记录仍在回收站。'}</p>}
  {coreWrites?!result.journal_limit&&(result.failed>0||result.pending>0)&&<p>请返回回收站查看剩余事项。</p>:result.failed>0&&<p>未处理记录仍留在回收站。修复问题后可以重新核对预览。</p>}
  <details className="backup-detail"><summary>{coreWrites?'逐项结果':'逐项结果 · 当前仍有权核对的对象'}</summary>
   <ul className="purge-preview">{(result.items??[]).map((item,index)=><li key={item.id}>{coreWrites?'事项':'对象'} {index+1} · {{DELETED:'已彻底删除',SKIPPED:coreWrites?'已跳过':'状态或权限变化，已跳过',FAILED:'失败，未删除'}[item.status]}<br/><code>{item.id}</code></li>)}</ul>
   {coreWrites?(!result.items?.length&&<p>暂无可显示的逐项结果。</p>):<p>{result.items?'仅显示当前仍有空间权限的对象编号。已撤权的对象只计入汇总，不回显标题或空间。':'当前服务版本只提供汇总；重启本机服务后可查看逐项结果。'}</p>}
  </details>
  <button className="secondary" data-autofocus onClick={close}>返回回收站</button></>:<>
 <p className="purge-warning">彻底删除后不可恢复。{coreWrites?'正文与历史版本将一并清除。':'将清理正文、在线历史版本及本系统维护的相关副本。'}</p>
 <p>范围：<strong>{scopeName}</strong>{scope.q&&<> · 筛选「{scope.q}」</>}</p>
 {!preview&&!error&&<p role="status">{coreWrites?'正在读取删除清单…':'正在由服务器核对全部合资格记录…'}</p>}
 {preview&&<><p><strong>确认清单：{preview.candidate_count} 条</strong> · 不包含预览后新增的记录</p><div className="purge-preview">{spaces.map(s=>{const items=preview.items.filter(i=>i.workspace_id===s.id);return items.length?<section key={s.id}><h3>{s.name} · {items.length} 条</h3><ul>{items.map(i=><li key={i.id}>{i.record_kind&&<small>{i.record_kind==='EVENT_SERIES'?'日程系列':i.record_kind==='EVENT_OCCURRENCE'?'日程实例':kindLabels[i.record_kind]} · </small>}{i.title}{i.dependency_of&&<small> · 随所选系列一并删除的实例</small>}{!coreWrites&&i.visibility==='WORKSPACE_MEMBERS'&&<small> · 原共享访问不再存在</small>}{i.risk&&<p className="error">{riskLabel[i.risk]||(coreWrites?'请先核对关联事项':'需要重新核对关联与授权')}{i.risk.startsWith('BLOCKED_')?'；本次将跳过此项。':''}</p>}</li>)}</ul></section>:null;})}</div></>}
 {preview?.items.some(i=>i.record_kind==='PROJECT')&&<p>项目永久删除将保留关联任务并取消项目关联，不删除独立任务。</p>}{preview?.items.some(i=>i.record_kind==='EVENT_SERIES')&&<p>本次确认清单包括日程系列与所属实例，以上条数包含实例；独立任务和项目保留。</p>}{!coreWrites&&<><p className="purge-policy">历史备份副本按备份保留策略处理。不承诺所有磁盘、历史备份或外部导出即时擦除；不会删除仍被其他对象使用的独立资料。</p>
 <details className="backup-detail"><summary>备份处理范围</summary><p>本机现有备份的实际保留策略尚未核验，未启用自动到期清理。本操作不删除您另行导出的副本。恢复旧备份前须核对最新删除日志。</p></details></>}
 {scope.mode!=='single'&&<label className="purge-typed">输入“删除”以解锁确认<input aria-label="输入删除以确认" autoComplete="off" value={typed} onChange={e=>setTyped(e.target.value)} disabled={busy}/></label>}
 {highRisk&&<label className="purge-typed">本清单含已确认的专业事实。输入“高风险删除”进行额外确认<input aria-label="高风险删除确认" autoComplete="off" value={riskTyped} onChange={e=>setRiskTyped(e.target.value)} disabled={busy}/></label>}
 {expired&&<p role="alert">预览已过期，请取消后重新核对。</p>}{error&&<p role="alert" className="error">{error}</p>}
 <div className="purge-actions"><button className="secondary" data-autofocus data-cancel disabled={busy} onClick={close}>取消</button><button className="danger-button" disabled={!preview||busy||expired||(scope.mode!=='single'&&typed!=='删除')||(highRisk&&riskTyped!=='高风险删除')} onClick={()=>void execute()}>{busy?'正在核对并删除…':'确认彻底删除'}</button></div>
 </>}
 </div></Modal>;
}
