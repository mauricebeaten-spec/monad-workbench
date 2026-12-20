import {forwardRef,useEffect,useLayoutEffect,useImperativeHandle,useRef,useState} from 'react';
import {isNote,instant,recordId} from './notebook-pages';
import {api,rawApi,ApiError,Icon,Modal,message,type Note,type Space} from './shared';
import {explicitTitle,saveReceipt} from './notebook-ops';
import {isPinnedNote,noteTitle,withPinnedNote} from '../../../packages/contracts/task-state';
import {NoteKnowledgeConversion} from './on-demand';
import './data-management.css';
import './draft-paragraph.css';
import './meetings.css';
import './learning.css';
import './knowledge.css';
import type {KnowledgeTarget} from './workbench-search-types';
import {coreWrites} from './read-only-view';
import type {ActionRecord,SourceView} from '../../../packages/contracts/p02';

export type Draft={space:string;title:string;content:string;visibility:Note['visibility']};
// Kept only in the current tab with the draft. A retry after a lost receipt
// must keep its operation identity until the user changes the payload.
export type DraftResume={baseline:string;version?:number;operation:{key:string;signature:string}};
export type EditorHandle={leave:(action?:()=>void)=>void;revoke:()=>void};
export const NoteEditor=forwardRef<EditorHandle,{note:(Note&{trashed_at?:string|null})|null;lifecycle:()=>void;purge:()=>void;initial:Draft;base?:Draft;adopt:(n:Note,value:Draft)=>void;denied:()=>void;resume?:DraftResume;spaces:Space[];actor:string;timezone?:string;canRetain:boolean;close:()=>void;keep:(draft:Draft,resume:DraftResume)=>void;saved:(note:Note,created:boolean,mainSubmit:boolean)=>void;sourceOpen?:(id:string)=>void;openKnowledge?:(target:KnowledgeTarget)=>void;scope?:string;userName?:string;draftTaskFromNote?:(note:Note&{waiting?:boolean})=>void}>(function NoteEditor({note:original,initial,base,adopt,denied,resume,spaces,actor,timezone,canRetain,close,keep,saved,lifecycle,purge,sourceOpen,openKnowledge,scope,userName,draftTaskFromNote},ref){
 // Foreign records are read-only. A new read replaces the whole visible
 // snapshot without mutating the author's draft or starting another request.
 const [sharedView,setSharedView]=useState<typeof original>(null);
 const note=sharedView??original;
 const guest=!!original&&coreWrites&&original.created_by!==actor;
 const [draft,setDraft]=useState(initial),[version,setVersion]=useState(resume?.version??note?.row_version),[baseline,setBaseline]=useState(()=>resume?.baseline??JSON.stringify(base??initial));
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[latest,setLatest]=useState<Note|null>(null),[confirm,setConfirm]=useState(false),[success,setSuccess]=useState('');
 const [unavailable,setUnavailable]=useState(false),[preserveDraft,setPreserveDraft]=useState(false),[more,setMore]=useState(false);
 const [narrow,setNarrow]=useState(()=>matchMedia('(max-width:767px)').matches);
 const[source,setSource]=useState<SourceView|null>(null);
 const busyRef=useRef(false),operation=useRef(resume?.operation??{signature:'',key:''}),pending=useRef<()=>void>(()=>close()),previous=useRef(document.activeElement as HTMLElement),panel=useRef<HTMLElement>(null);
 const [checking,setChecking]=useState(!!note&&!!resume||guest);
 const lastShared=useRef(original);
 const revoked=useRef(false),session=useRef(0);
 useLayoutEffect(()=>{
  const stop=()=>{session.current++;};
  window.addEventListener('pagehide',stop);
  return()=>{stop();window.removeEventListener('pagehide',stop);};
 },[]);
 const [checkFailed,setCheckFailed]=useState(false),[attempt,retry]=useState(0);
 const dirty=JSON.stringify(draft)!==baseline,editable=(!note||note.created_by===actor)&&!note?.trashed_at&&!unavailable&&!checking,target=spaces.find(s=>s.id===draft.space);
 const currentDraft=useRef({draft,baseline});currentDraft.current={draft,baseline};
 const invalidate=()=>{
  if(revoked.current)return;
  revoked.current=true;
  if(coreWrites)denied();
  const current=currentDraft.current,retain=!!note&&note.created_by===actor&&JSON.stringify(current.draft)!==current.baseline;
  setUnavailable(true);setPreserveDraft(retain);setLatest(null);setMore(false);setSuccess('');setConfirm(false);
  setError(retain?'笔记已删除或权限已失效。仅保留你尚未保存的本地修改，当前无法保存。':'笔记已删除或权限已失效，已清除缓存内容。');
  if(!retain){const empty:Draft={space:'',title:'',content:'',visibility:'OWNER_ONLY'};setDraft(empty);setBaseline(JSON.stringify(empty));}
 };
 const leave=(action:()=>void=close)=>{if(busyRef.current){setError('正在等待保存结果，请稍候。');return;}if(dirty){pending.current=action;setConfirm(true);}else action();};
 const ready=!!note&&!!target&&!checking&&!unavailable;
 const review=coreWrites&&!!latest;
 const titleChanged=note&&draft.title!==noteTitle(note.title);
 const bodyChanged=note&&draft.content!==note.content;
 const changed=titleChanged||bodyChanged;
 const expands=review&&draft.visibility==='OWNER_ONLY'&&latest.visibility==='WORKSPACE_MEMBERS';
 const tooLong=coreWrites&&editable?(
   draft.title.length>240?'标题最多 240 位。标题已完整保留，请缩短后再保存。':
   draft.content.length>10000?'正文最多 10000 位。内容已完整保留在此窗口，请分段后再保存。':''):'';
 const maySave=!busy&&!review&&!tooLong;
 const leaveRecord=(action:()=>void)=>{
  if(ready&&!revoked.current)leave(()=>{if(!revoked.current)action();});
 };
 useImperativeHandle(ref,()=>({leave,revoke:()=>{if(note)invalidate();}}));
 useEffect(()=>{const media=matchMedia('(max-width:767px)'),changed=()=>setNarrow(media.matches);media.addEventListener('change',changed);return()=>media.removeEventListener('change',changed);},[]);
 useEffect(()=>{if(!note||!narrow)return;const background=[...document.querySelectorAll<HTMLElement>('.p011>.sidebar,.p011>.main-shell,.p011>.context-rail')].map(el=>({el,inert:el.inert}));for(const {el} of background)el.inert=true;if(!panel.current?.contains(document.activeElement)&&!document.querySelector('dialog[open]'))panel.current?.querySelector<HTMLElement>('textarea')?.focus();return()=>{for(const {el,inert} of background)el.inert=inert;};},[note?.id,narrow]);
 useEffect(()=>{if(!note)return;panel.current?.querySelector<HTMLElement>('textarea')?.focus();return()=>{const el=previous.current;queueMicrotask(()=>{if(el?.isConnected)el.focus({preventScroll:true});});};},[]);
 useEffect(()=>{if(!dirty)return;const handler=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',handler);return()=>window.removeEventListener('beforeunload',handler);},[dirty]);
 useEffect(()=>{if(!note)return;const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.isComposing&&e.keyCode!==229&&!document.querySelector('dialog[open]')){e.preventDefault();if(more){setMore(false);panel.current?.querySelector<HTMLElement>('[aria-label="笔记详情更多"]')?.focus();}else leave();}};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key);});
 useEffect(()=>{
  if(!note)return;
  let active=true;
  let read=0;
  const deny=()=>{if(active)invalidate();};
  const check=async()=>{
   if(revoked.current)return;
   const ticket=++read;setSource(null);
   if(guest){setChecking(true);setCheckFailed(false);}

   try{
    const confirmed=await api<Note&{trashed_at?:string|null}>('/api/v1/workspaces/'+note.workspace_id+'/records/'+note.id+
     (note.trashed_at?'?state=trash':''),'GET',undefined,undefined,9000,deny);
    if(!active||revoked.current||ticket!==read)return;
    if(coreWrites&&(!isNote(confirmed)||confirmed.trashed_at!=null&&!instant(confirmed.trashed_at)||
        confirmed.visibility==='OWNER_ONLY'&&confirmed.created_by!==actor)||
       confirmed?.id!==note.id||confirmed.workspace_id!==note.workspace_id||
       confirmed.created_by!==note.created_by||!!confirmed.trashed_at!==!!note.trashed_at){deny();return;}
    if(guest){
      const old=lastShared.current!;
      if(confirmed.row_version<old.row_version||
         confirmed.row_version===old.row_version&&(confirmed.content!==old.content||confirmed.title!==old.title)){deny();return;}
      lastShared.current=confirmed;
      const current={space:confirmed.workspace_id,title:noteTitle(confirmed.title),content:confirmed.content,visibility:confirmed.visibility};
      setSharedView(confirmed);setDraft(current);setBaseline(JSON.stringify(current));
    }
    setCheckFailed(false);setChecking(false);
    // Source visibility is independent of the note's version. Each new check
    // retires the last lookup, including BFCache and an explicit retry.
    if(!guest&&confirmed.row_version!==note.row_version)return;
    void api<ActionRecord>('/api/v1/actions/'+note.id+(note.trashed_at?'?state=trash':''),'GET',undefined,undefined,9000)
     .then(r=>{
      if(!active||revoked.current||ticket!==read)return;
      const origin=r.source;
      if(r.id===confirmed.id&&r.workspace_id===confirmed.workspace_id&&r.created_by===confirmed.created_by&&
         r.visibility===confirmed.visibility&&r.record_kind==='NOTE'&&r.row_version===confirmed.row_version&&
         origin?.kind==='CAPTURE'&&origin.available===true&&recordId(origin.id)&&typeof origin.title==='string'&&
         origin.status!=='DELETED_OR_UNAVAILABLE')setSource(origin);
     }).catch(()=>{});
   }catch(e){
    if(!active||revoked.current||ticket!==read)return;
    if(e instanceof ApiError&&[401,403,404].includes(e.status)||
       e instanceof Error&&['NOT_FOUND','UNAUTHENTICATED','FORBIDDEN','DEVICE_REVOKED'].includes(e.message))deny();
    else if(resume||guest){setChecking(true);setCheckFailed(true);}
   }
  };
  const pause=()=>{read++;setSource(null);if(guest)setChecking(true);};
  const offline=()=>{pause();if(guest)setCheckFailed(true);};
  const resumePage=(e:PageTransitionEvent)=>{if(e.persisted)void check();};
  void check();window.addEventListener('focus',check);
  window.addEventListener('online',check);window.addEventListener('offline',offline);
  window.addEventListener('pageshow',resumePage);window.addEventListener('pagehide',pause);
  return()=>{
   active=false;window.removeEventListener('focus',check);
   window.removeEventListener('online',check);window.removeEventListener('offline',offline);
   window.removeEventListener('pageshow',resumePage);window.removeEventListener('pagehide',pause);
  };
 },[actor,note?.id,note?.workspace_id,note?.trashed_at,attempt,guest?0:note?.row_version]);
 const update=(patch:Partial<Draft>)=>{setDraft(d=>({...d,...patch}));setSuccess('');};
 async function submit(pin?:boolean){
  if(busyRef.current||!editable||revoked.current||!maySave)return;
  const ticket=session.current;
  const here=()=>!revoked.current&&session.current===ticket;
  const guard=()=>{if(!here())throw Error('ACCESS_CHANGED');};
  if(!target){setError(coreWrites?'请选择保存空间。':'请明确选择一个有权保存的空间。');return;}
  if(!draft.title.trim()&&!draft.content.trim()){setError('请先写下正文或标题，空白笔记不会保存。');return;}
  const text=draft.title.trim()||draft.content.split(/\r?\n/).find(line=>line.trim())!.trim();
  let title:string;
  try{
    const marked=pin??isPinnedNote(note?.title||text);
    if(pin!==undefined&&note)title=explicitTitle(note.title,pin);
    else if(draft.title.trim()){
      if(note&&draft.title===noteTitle(note.title))title=note.title;
      else{
        if(note&&isPinnedNote(text))throw Error('标题开头的图钉用于置顶，请改用详情中的置顶按钮。');
        title=explicitTitle(coreWrites?draft.title:text,marked);
      }
    }else title=withPinnedNote(text,marked);
    if(!noteTitle(title).trim())throw Error('请检查标题或正文首行。');
  }catch(e){setError(message(e));setSuccess('');return;}
  const payload={title,content:draft.content,visibility:draft.visibility,...(note?{base_version:version}:{})};
  const signature=JSON.stringify({space:draft.space,id:note?.id,payload});
  if(operation.current.signature!==signature)operation.current={signature,key:crypto.randomUUID()};
  busyRef.current=true;setBusy(true);setError('');setSuccess('');setLatest(null);
  try{
   const endpoint='/api/v1/workspaces/'+draft.space+'/records'+(note?'/'+note.id:'');
   const method=note?'PATCH':'POST';
   const result=coreWrites
    ?await rawApi<Note>(endpoint,method,payload,operation.current.key,{},guard,14000,()=>{if(note&&here())invalidate();})
    :await api<Note>(endpoint,method,payload,operation.current.key);
   if(!here())return;
   if(coreWrites&&!saveReceipt(result,note?{id:note.id,row_version:version!}:undefined,actor,draft.space,title,draft.content,draft.visibility)||
      !result?.id||result.workspace_id!==draft.space||note&&result.id!==note.id||
      result.created_by!==actor||result.content!==payload.content||result.title!==payload.title||
      result.visibility!==payload.visibility)throw Error('未能核对保存回执。请保留当前内容，按原文重试。');
   const next={...draft,title:noteTitle(result.title)};setDraft(next);setBaseline(JSON.stringify(next));setVersion(result.row_version);setLatest(null);operation.current={signature:'',key:''};
   setSuccess(pin!==undefined?(pin?'备忘已置顶':'已取消置顶'):coreWrites?((result as Note&{pending_sync?:boolean}).pending_sync?'已保存在此设备，待联网同步':`已保存到「${target.name}」`):`笔记已保存到「${target.name}」的本机数据库`);saved(result,!note,pin===undefined);
  }catch(e){
   if(!here())return;
   setError(coreWrites&&!(e instanceof ApiError&&e.message==='VERSION_CONFLICT')?
     '暂时无法核对保存结果。当前输入仍在，按原文重试可核对同一次保存。':
     e instanceof TypeError?'网络未完成，文本仍在当前页面。请重试确认保存结果。':message(e));
   if(!note&&(e instanceof ApiError&&[403,404].includes(e.status)||e instanceof Error&&['NOT_FOUND','FORBIDDEN'].includes(e.message))){
    // This is the author's new text. A missing destination cannot turn it into a deleted record.
    setDraft(d=>({...d,space:''}));
    setError('原保存空间已不可用。标题和正文仍在，请重新选择保存空间。');
    return;
   }
   if(note&&(e instanceof ApiError&&[401,403,404].includes(e.status)||e instanceof Error&&['NOT_FOUND','UNAUTHENTICATED','FORBIDDEN'].includes(e.message)))invalidate();
   if(e instanceof Error&&e.message==='VERSION_CONFLICT'&&note){
    try{
     const next=await api<Note&{trashed_at?:string|null}>('/api/v1/workspaces/'+draft.space+'/records/'+note.id,
      'GET',undefined,undefined,9000,()=>{if(here())invalidate();});
     if(!here())return;
     if(next?.id!==note.id||next.workspace_id!==note.workspace_id||
         next.created_by!==actor||next.trashed_at){invalidate();return;}
     if(coreWrites&&(!isNote(next)||next.trashed_at!=null||next.row_version<=(version??0)))
       throw Error('VERSION_INVALID');
     setLatest(next);
    }catch(reason){
     if(!here())return;
     if(reason instanceof ApiError&&[401,403,404].includes(reason.status)){invalidate();return;}
     setLatest(null);setError('未能核对最新版本。当前编辑仍在，请稍后重试。');
    }
   }
  }finally{
    busyRef.current=false;setBusy(false);
    if(!here()&&!revoked.current)setError('页面已离开，未核对保存结果。请先确认再继续。');
   }
 }
 const gate=checking&&!unavailable&&(checkFailed?<div className="error" role="alert">
    {guest?'暂时无法核对共享范围，内容已隐藏。':'暂时无法核对这份备忘，草稿仍在。'}
    <button className="secondary" type="button" onClick={()=>{setCheckFailed(false);retry(v=>v+1);}}>重新核对备忘</button>
   </div>:<p role="status">正在核对备忘权限…</p>);
 const form=guest&&gate?<div className="note-editor-form">{gate}</div>:unavailable&&!preserveDraft?<div className="note-editor-form"><p className="error" role="alert">{error}</p><button type="button" className="secondary" onClick={close}>关闭</button></div>:<form className={'note-editor-form '+(note?'detail-editor-form':'quick-capture-form')} onSubmit={e=>{e.preventDefault();void submit();}} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();void submit();}}}>
  {gate}
  {note&&<><div className="editor-context">
    {coreWrites&&editable?<button type="button" className="text-button note-meta-pin" disabled={!maySave||dirty||version!==note.row_version} aria-pressed={isPinnedNote(note.title)} title={dirty?'请先保存当前修改':undefined}
      onClick={()=>void submit(!isPinnedNote(note.title))}>{isPinnedNote(note.title)?'取消置顶':'置顶'}</button>:isPinnedNote(note.title)&&<small className="note-pin-badge">置顶</small>}
    <span className="editor-updated">更新于 <time dateTime={note.updated_at}>{new Date(note.updated_at).toLocaleString('zh-CN',{timeZone:timezone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time></span>
    {coreWrites&&!note.trashed_at&&<span className={draft.visibility==='WORKSPACE_MEMBERS'?'nb-shared':undefined}>{draft.visibility==='WORKSPACE_MEMBERS'?'空间成员可见':'仅自己可见'}</span>}
    {note.trashed_at&&<span>回收站 · 只读</span>}
  </div><label className="editor-title">标题<input aria-label="标题" name="title" value={draft.title} maxLength={coreWrites?undefined:240} readOnly={!editable||busy} onChange={e=>update({title:e.target.value})}/></label></>}
  <label className="body-label">正文<textarea data-autofocus aria-label="正文" name="content" placeholder="先记下原话，标题可以稍后再想…" value={draft.content} maxLength={coreWrites?undefined:10000} readOnly={!editable||busy} onChange={e=>update({content:e.target.value})}/></label>
  {!note&&<details className="optional-title"><summary>{coreWrites?'标题':'添加标题（可选）'}</summary><label>标题（可选）<input aria-label="标题（可选）" name="title" placeholder="留空时使用正文第一行，可再修改" value={draft.title} maxLength={coreWrites?undefined:240} readOnly={!editable||busy} onChange={e=>update({title:e.target.value})}/></label></details>}
  <div className="save-target">{note?<p>保存到：<strong>{target?.name||'原空间（当前不可访问）'}</strong> · 笔记</p>:<label>保存到<select aria-label="保存到" disabled={busy} value={draft.space} onChange={e=>update({space:e.target.value})}><option value="">请选择保存空间</option>{spaces.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}</div>
  {!coreWrites&&<><label>可见范围<select aria-label="可见范围" value={draft.visibility} disabled={!editable||busy} onChange={e=>update({visibility:e.target.value as Draft['visibility']})}><option value="OWNER_ONLY">仅自己</option><option value="WORKSPACE_MEMBERS">此空间的所有有效成员</option></select></label>
  <p className="sharing-description"><Icon name="lock" size={15}/>{draft.visibility==='OWNER_ONLY'?'仅你可查看此笔记。':`「${target?.name||'原空间'}」当前及以后加入的所有有效成员均可阅读；不是指定成员名单。只有创建者可编辑。`}</p></>}
  {(tooLong||error)&&<p className="error" role="alert">{tooLong||error}</p>}{success&&<p className="save-success" role="status">{success}</p>}
  {latest&&<section className="conflict-box" aria-label="版本冲突">
    <h3>核对两个版本</h3>
    <p>{!coreWrites?'你的编辑仍在上方，未覆盖服务端。':
      changed?'只带入你改过的'+(titleChanged&&bodyChanged?'标题和正文':titleChanged?'标题':'正文')+'。其余内容和置顶状态采用最新版本，仍需手动保存。':
      '原备忘有更新。请先载入最新内容，再决定是否置顶或编辑。'}</p>
    {coreWrites&&<p className={expands?'nb-shared':''}>{expands?'范围已变更。保存后，你的编辑将对该空间的成员可见。':
     latest.visibility==='WORKSPACE_MEMBERS'?'当前空间成员可见。':'最新版本仅自己可见。'}</p>}
    <h4>服务端最新标题</h4><p>{latest.title}</p>
    <h4>服务端最新正文</h4><pre>{latest.content}</pre>
    <button className="secondary" type="button" onClick={()=>{
      if(revoked.current||busyRef.current)return;
      if(coreWrites){
       // A pin or a no-op has no edits. Use the entire current record in that
       // case. Never translate a pin conflict into a full stale PATCH.
       adopt(latest,{space:latest.workspace_id,title:titleChanged?draft.title:noteTitle(latest.title),
        content:bodyChanged?draft.content:latest.content,visibility:latest.visibility});
       return;
      }
      setVersion(latest.row_version);setLatest(null);setError('已采用最新版本号，保留你的编辑。核对后再明确保存。');
      operation.current={signature:'',key:''};
    }}>{coreWrites&&!changed?'载入最新备忘':expands?'我已了解成员可见，采用最新版本号':'使用最新版本号，保留我的编辑'}</button>
  </section>}
  {ready&&source?.kind==='CAPTURE'&&<section className="action-source"><h3>来源</h3>{source.available&&source.id?<button className="text-button" type="button" onClick={()=>leaveRecord(()=>sourceOpen?.(source.id!))}>查看原始记录：{source.title||'收件记录'}</button>:<p>来源已删除或不可访问</p>}</section>}
  {note&&ready&&!note.trashed_at&&(draftTaskFromNote||coreWrites&&editable&&openKnowledge)&&<div className="note-convert-bar" role="group" aria-label="备忘转换">
    {draftTaskFromNote&&<>
      <button type="button" className="secondary" disabled={busy} onClick={()=>leaveRecord(()=>draftTaskFromNote(note))}>转为待办</button>
      <button type="button" className="secondary" disabled={busy} onClick={()=>leaveRecord(()=>draftTaskFromNote({...note,waiting:true}))}>转等待</button>
    </>}
    {coreWrites&&editable&&openKnowledge&&<NoteKnowledgeConversion disabled={dirty||busy} note={note} spaces={spaces} actor={actor} scope={scope} timezone={timezone} userName={userName} onOpen={openKnowledge}/>}
  </div>}
  <footer className="editor-actions"><span>{busy?'保存中…':coreWrites?(editable?'Ctrl+Enter 保存':'只读'):'显式保存 · Ctrl+Enter'}</span>
    <button type="button" className="secondary" onClick={()=>leave()}>关闭</button>
    {editable&&<button type="submit" className="primary" disabled={!maySave}>{busy?'保存中…':'保存笔记'}</button>}
  </footer>
  {(note?dirty:!!(draft.content.trim()||draft.title.trim()))&&<p className="draft-boundary" role="status">草稿尚未保存</p>}
 </form>;
 const confirmation=confirm&&<Modal title="保留未保存的内容" close={()=>setConfirm(false)}><div className="leave-options"><p>{coreWrites?'这条备忘尚未保存。':'这条笔记尚未保存到数据库。'}</p><button className="primary" onClick={()=>setConfirm(false)}>继续编辑</button><button className="secondary" disabled={!canRetain} onClick={()=>{keep(draft,{baseline,version,operation:{...operation.current}});pending.current();}}>保留草稿并离开</button>{!canRetain&&<p>已有另一份未保存草稿。请先保存当前笔记，或明确放弃当前修改；不会覆盖先前的草稿。</p>}<button className="text-button danger" onClick={()=>pending.current()}>放弃修改并离开</button></div></Modal>;
 return <>{note?<section className="detail-panel" ref={panel} role={narrow?'dialog':'region'} aria-modal={narrow?true:undefined} aria-label="笔记详情" onKeyDown={e=>{if(narrow&&e.key==='Tab'){const focusable=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),summary,input:not(:disabled),textarea:not(:disabled),select:not(:disabled)')].filter(el=>el.getClientRects().length);const first=focusable[0],last=focusable.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}}}><header><h2><Icon name="note" size={17}/>笔记详情</h2>{note.created_by===actor&&ready&&<div className="row-more" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMore(false);}}><button className="icon-button" aria-label="笔记详情更多" aria-expanded={more} disabled={busy} onClick={()=>setMore(!more)}>···</button>{more&&<div className="more-menu">{editable&&<button onClick={()=>{setMore(false);panel.current?.querySelector("textarea")?.focus();}}>编辑</button>}<button className={note.trashed_at?'':'danger'} onClick={()=>{setMore(false);leaveRecord(lifecycle);}}>{note.trashed_at?(coreWrites?"恢复":"恢复为仅自己"):"移至回收站"}</button>{note.trashed_at&&!coreWrites&&<button className="danger" onClick={()=>{setMore(false);leaveRecord(purge);}}>彻底删除</button>}</div>}</div>}<button className="icon-button" aria-label="关闭笔记详情" onClick={()=>leave()}><Icon name="close"/></button></header>{form}</section>:<Modal title="快速记录 · 新建笔记" close={()=>leave()}>{form}</Modal>}{confirmation}</>;
});
