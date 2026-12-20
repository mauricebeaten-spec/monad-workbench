import {useEffect,useState} from 'react';
import {api,Icon,Modal,message,type Space} from './shared';
import {coreWrites} from './read-only-view';
import type {LifecycleNote} from './note-list';
export function ContextRail({route,selected,scope,spaces,recent,timezone,loading,error,quick,open,members}:{route:string;selected:number;scope:string;spaces:Space[];recent:LifecycleNote[];timezone?:string;loading:boolean;error:string;quick:()=>void;open:(n:LifecycleNote)=>void;members:(s:Space)=>void}){
 const space=spaces.find(s=>s.id===scope);
 if(coreWrites&&route==='/sync')return <>
  <section className="rail-section"><h2>提醒说明</h2><p>当前时区：{timezone||'Asia/Shanghai'}</p>
   <p>工作台打开时，到点提醒会显示在页面上方。点开可逐条查看。</p><p>点「知道了」只会关闭本次提醒，不会完成原事项。</p>
  </section>
  <section className="rail-section"><h2>快捷操作</h2>
   <button type="button" className="rail-new" onClick={quick} disabled={!spaces.length}><Icon name="plus"/>快速记录<kbd>N</kbd></button>
  </section>
 </>;
 if(!coreWrites&&(route==='/progress'||!['/today','/notes','/trash'].includes(route)&&!route.startsWith('/workspaces/')))return <section className="rail-section"><h2>当前阶段</h2><strong>P02 · 行动与时间</strong><p>账户、空间与笔记已验收。行动与时间实施中，后续能力分阶段测试与验收。</p><p>阶段说明不代表开放时间或完成比例。</p></section>;
 if(route==='/trash'&&coreWrites)return <section className="rail-section"><h2>恢复与彻底删除</h2><p>事项可以恢复到原空间，也可以彻底删除。彻底删除后无法从工作台恢复。</p></section>;
 if(route==='/trash')return <><section className="rail-section"><h2>处理范围</h2><strong>{space?.name||'个人总览 · 全部授权空间'}</strong><p>仅显示本人有权管理的已回收事项，包括笔记、任务、日程与项目。</p><p>已选择 {selected} 条</p></section><section className="rail-section"><h2>恢复与彻底删除</h2><p>恢复回原空间，默认仅自己，不恢复已撤销授权。</p><p>彻底删除先核对服务器固定清单，执行后无法从工作台恢复。</p><p>有搜索条件时，仅清空筛选结果。历史备份按保留策略清理。</p></section></>;
 const scopeDescription=space?(coreWrites?'当前空间的备忘':'仅此工作空间的授权笔记'):`${coreWrites?'全部空间':'全部授权空间'} · ${spaces.length} 个`;
 return <><section className="rail-section"><h2>当前范围</h2><div className="rail-scope"><Icon name="folder"/><strong>{space?.name||'个人总览'}</strong></div><p>{scopeDescription}</p>{!coreWrites&&space?.role==='OWNER'&&<button className="rail-link" onClick={()=>members(space)}>空间成员<Icon name="arrow" size={15}/></button>}</section>
 {route==='/today'&&<section className="rail-section"><h2>快速操作</h2><button className="rail-new" onClick={quick} disabled={!spaces.length}><Icon name="plus"/>新建笔记<kbd>N</kbd></button></section>}
 <section className="rail-section recent-open"><h2>最近打开</h2>{loading?<p role="status">正在读取…</p>:error?<p role="alert">{error}</p>:recent.length?<ul>{recent.slice(0,3).map(n=><li key={n.id}><button onClick={()=>open(n)}><span><strong>{n.title}</strong><time dateTime={n.updated_at}>更新于 {new Date(n.updated_at).toLocaleString('zh-CN',{timeZone:timezone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time></span></button></li>)}</ul>:<p className="recent-empty">暂无最近打开</p>}</section></>;
}
type Member={user_id:string;role:string;status:string;display_name:string;email_hint:string};
export function SpaceMembers({space,close}:{space:Space;close:()=>void}){
 const [members,setMembers]=useState<Member[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(true);
 useEffect(()=>{let active=true;api<Member[]>(`/api/v1/workspaces/${space.id}/members`).then(m=>{if(active)setMembers(m);}).catch(e=>{if(active)setError(message(e));}).finally(()=>{if(active)setBusy(false);});return()=>{active=false;};},[space.id]);
 return <Modal title={`${space.name} · 空间成员`} close={close}><div className="settings-content">{busy?<p role="status">正在读取成员…</p>:error?<p role="alert">{error}</p>:<>{members.filter(m=>m.status==='ACTIVE').map(m=><div className="member-row" key={m.user_id}><div><strong>{m.display_name||'未命名成员'}</strong><p>{m.email_hint}</p></div><span>{m.role==='OWNER'?'所有者':'成员'}</span></div>)}<p>成员身份不授予私人笔记访问权限。</p></>}</div></Modal>;
}
