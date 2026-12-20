import {accountRead} from './tab-account';
import {DocumentSearch} from './document-search';
import {DocumentDraft} from './knowledge-document-draft';
import {transferSlot,type Submission} from './document-receipt';
import {checkedDocuments,checkedVersions,checkedDetail,checkedUpload,matchesVersion,type DocumentRow,type Version,type Detail,type DocumentPlace} from './document-edition';
import {display} from './document-reader';
import {focusWithin} from './document-results';
import {EditionReader,EditionTools,useReadingIntent} from './edition-reader';
import {Meetings,usePrivateRead,useViewport,visible} from './meetings';
import {LearningBacklinks} from './learning-links';
import {Learning} from './learning';
import {preferredKnowledgeSpace,query,type Page} from './learning-model';
import React,{useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {api,ApiError,Modal,message,boardSpaceName,spaceTone,sendDocumentBytes,type Space} from './shared';
import {DataDeletionHost,DeleteDataButton,type DeletedData} from './data-management-delete';
import {coreWrites,dailyMode,readOnlyView} from './read-only-view';
import {nativeAndroid} from './native-device';
import {tabFor,type KnowledgeTab,type KnowledgeTarget} from './workbench-search-types';
import './knowledge.css';
export {NoteKnowledgeConversion} from './note-knowledge-conversion';

const pdf='application/pdf',docx='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const errors:Record<string,string>={DOCUMENT_TYPE_MISMATCH:'仅接受与文件类型相符的 PDF 或 DOCX。',DOCUMENT_DIGEST_MISMATCH:'文件校验不符，请重新选择原件。',
    UNSAFE_DOCUMENT:'文件未通过安全检查，未保存为文档版本。',DOCUMENT_PARSER_BUSY:'本地解析正忙，请稍后再试。',DOCUMENT_INVALID:'无法安全读取此文件。',DOCUMENT_LIMIT:'文件超出本地解析限额。',
    SENSITIVITY_DOWNGRADE:'新版本的敏感度不能低于上一版本。',UPLOAD_EXPIRED:'上传授权已过期，请重新选择文件。',PARSER_SANDBOX_UNAVAILABLE:'本地解析隔离环境不可用。'};
function issue(e:unknown){return e instanceof Error && errors[e.message] || message(e);}

export function KnowledgeContext(){
    return <section className="rail-section"><h2>{coreWrites?'知识与学习':'文档与学习 · P05'}</h2>
        <p>{coreWrites?'支持会议纪要提炼行动、课程与实验复盘，以及上传 PDF 或 Word 文档提取正文与检索。':'PDF 按物理页定位原文。DOCX 按段落和分页标记定位。'}</p></section>;
}

const knowledgeTabs:Record<KnowledgeTab,string>={learning:'课程与学习笔记',experiments:'AI 实践与实验',documents:'文档库与检索',meetings:'会议纪要'};
const shortTabs:Record<KnowledgeTab,string>={learning:'课程',experiments:'实验',documents:'文档',meetings:'会议'};
const newLabels:Record<KnowledgeTab,string>={learning:'新建学习条目',experiments:'新建实验',documents:'上传文档',meetings:'新建会议纪要'};
const listKinds={learning:'LEARNING',experiments:'EXPERIMENT',meetings:'MEETING',documents:'DOCUMENT'} as const;
const listPaths={learning:'learning-items',experiments:'experiments',meetings:'meetings'} as const;
type OverviewProps={space:Space;tab:KnowledgeTab;viewport:ReturnType<typeof useViewport>;revision:number;open:(target:KnowledgeTarget)=>void};
function OverviewRows({space,tab,viewport,revision,open}:OverviewProps){
    const [cursor,setCursor]=useState(''),[blocked,setBlocked]=useState(false),[retry,setRetry]=useState(0);
    const deny=useCallback(()=>setBlocked(true),[]);
    const url=tab==='documents'?'/api/v1/workspaces/'+space.id+'/documents':'/api/v1/'+listPaths[tab]+query(space.id,cursor?{cursor}:{});
    const list=usePrivateRead<Page<{title:string}>|{documents:DocumentRow[]}>(blocked?null:url,viewport,revision+retry,deny,'bounded');
    const badge=<span className={'dt-space-pill '+spaceTone(space)}>{boardSpaceName(space)}</span>;
    let rows:{title:string;target:KnowledgeTarget}[]|undefined, next:string|null=null;
    const data=list.value&&typeof list.value==='object'?list.value:null;
    if(data && tab==='documents' && 'documents' in data && checkedDocuments(space.id,data.documents)){
        rows=data.documents.map(row=>({title:display(row.filename),target:{surface:'knowledge',workspace_id:space.id,kind:'DOCUMENT',id:row.document_id,version_id:row.id}}));
    }else if(data && tab!=='documents' && 'items' in data && Array.isArray(data.items) &&
        data.items.every(row=>row?.workspace_id===space.id&&typeof row.id==='string'&&typeof row.data?.title==='string') &&
        (data.next_cursor==null||typeof data.next_cursor==='string')){
        rows=data.items.map(row=>({title:row.data.title,target:{surface:'knowledge',workspace_id:space.id,kind:listKinds[tab],id:row.id}}));
        next=data.next_cursor;
    }
    if(!rows){
        if(!viewport.view.front||!viewport.view.online) return null;
        const error=blocked?'这个空间的资料已收起。':list.failure||(list.value!==undefined?'资料与当前空间不符或内容不完整。':'');
        return <li className="knowledge-space-status">{badge} <span role="status">{error||'读取中…'}</span>
            {error&&<button type="button" onClick={()=>{setBlocked(false);setRetry(r=>r+1);}}>重新读取</button>}</li>;
    }
    return <>{rows.map(({title,target})=><li className="knowledge-overview-row" key={target.id} data-workspace={space.id}>
        <button type="button" onClick={()=>{if(list.live())open(target);}}>{title}</button>{badge}</li>)}
        {(next||cursor)&&<li className="knowledge-space-status">{badge}
            {cursor&&<button type="button" onClick={()=>setCursor('')}>返回首页</button>}
            {next&&<button type="button" onClick={()=>setCursor(next!)}>下一页</button>}</li>}</>;
}
function KnowledgeOverview({spaces,tab,revision,open,create,onDenied}:{spaces:Space[];tab:KnowledgeTab;revision:number;
    open:(target:KnowledgeTarget)=>void;create:()=>void;onDenied:()=>void}){
    const viewport=useViewport(onDenied);
    if(!viewport.view.front||!viewport.view.online)return <p role="status">联网并回到当前页面后可查看资料。</p>;
    return <div className="knowledge-overview">
        <button type="button" className="primary" disabled={!spaces.length} onClick={create}>{newLabels[tab]}</button>
        <ul className="knowledge-overview-list" aria-label={'全部空间 · '+knowledgeTabs[tab]}>
            {spaces.map(space=><OverviewRows key={space.id} space={space} tab={tab} viewport={viewport} revision={revision} open={open}/>)}
            <li className="knowledge-empty">{spaces.length?'各空间暂无可见条目。':'当前没有可访问的空间。'}</li>
        </ul></div>;
}
type KnowledgeProps={spaces:Space[];scope:string;actor:string;revision?:number;target?:KnowledgeTarget|null;
    onOpen?:(target:KnowledgeTarget)=>void;onScopeChange?:(space:string)=>void};
export function Knowledge({spaces,scope,actor,revision=0,target=null,onOpen,onScopeChange}:KnowledgeProps){
    const localQueue=useMemo(()=>new Map<string,Submission>(),[actor]);
    const defaultSpace=coreWrites?scope:preferredKnowledgeSpace(spaces,'learning',scope);
    const [picked,setPicked]=useState<string|null>(null),[notice,setNotice]=useState('');
    const [tab,setTab]=useState<KnowledgeTab>('learning'),[record,setRecord]=useState<KnowledgeTarget|null>(null);
    const [destination,setDestination]=useState<string|null>(null),[creating,setCreating]=useState<{space:string;tab:KnowledgeTab}|null>(null);
    const choose=(next:KnowledgeTarget)=>{setPicked(next.workspace_id);setTab(tabFor(next.kind));setRecord(next);setCreating(null);setDestination(null);setNotice('');};
    const open=(next:KnowledgeTarget)=>{choose(next);if(onOpen)onOpen(next);else if(onScopeChange)onScopeChange(next.workspace_id);};
    const known=spaces.some(s=>s.id===target?.workspace_id);
    useLayoutEffect(()=>{if(target&&known)choose(target);},[target,known]);
    useEffect(()=>{
        const open=(e:Event)=>{const d=(e as CustomEvent).detail;
            if(d&&spaces.some(s=>s.id===d.space)&&['LEARNING','EXPERIMENT','REVIEW'].includes(d.kind))
                openRecord({surface:'knowledge',workspace_id:d.space,id:d.id,kind:d.kind});};
        const openRecord=(next:KnowledgeTarget)=>{choose(next);if(next.workspace_id!==scope)onOpen?.(next);};
        window.addEventListener('mwb-open-learning',open);
        return()=>window.removeEventListener('mwb-open-learning',open);
    },[spaces,scope,onOpen]);
    useLayoutEffect(()=>{
        setNotice('');setDestination(null);
        setRecord(old=>old?.workspace_id===scope?old:null);
        setCreating(old=>old?.space===scope?old:null);
    },[scope]);
    const denied=useCallback(()=>{setRecord(null);setCreating(null);setDestination(null);setNotice('资料权限已变化，已收起此空间的内容。');},[]);
    const requested=coreWrites&&onScopeChange?scope:picked??defaultSpace;
    const selected=spaces.some(s=>s.id===requested)?requested:'';
    function changeScope(space:string){
        setPicked(space);setNotice('');setRecord(null);setCreating(null);setDestination(null);
        if(coreWrites)onScopeChange?.(space);
    }
    function start(){
        if(!destination||!spaces.some(s=>s.id===destination))return;
        const space=destination;changeScope(space);setCreating({space,tab});
    }
    const startNew=creating?.space===selected&&creating.tab===tab;
    const current=record?.workspace_id===selected?record:null;
    if(((dailyMode||readOnlyView)&&!coreWrites)||nativeAndroid())return <section><p>文档上传与本地提取仅在离线开发版开放。</p></section>;
    return <section className="knowledge"><label>资料空间 <select aria-label="资料空间" value={selected} onChange={e=>changeScope(e.target.value)}>
        <option value="">{coreWrites?'个人总览 · 全部空间':'选择一个空间'}</option>{spaces.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        {notice&&<p role="status">{notice}</p>}
        {coreWrites&&!notice&&<><div className="knowledge-tabs" role="tablist" aria-label="知识分类">{Object.entries(knowledgeTabs).map(([id,label])=>
            <button type="button" role="tab" id={'knowledge-tab-'+id} aria-controls="knowledge-tab-panel" aria-selected={id===tab} key={id} aria-label={label} className="knowledge-tab"
                onClick={()=>{if(id!==tab){setRecord(null);setCreating(null);setTab(id as KnowledgeTab);}}}>
                <span>{label}</span><span className="knowledge-short">{shortTabs[id as KnowledgeTab]}</span>
            </button>)}</div>
            <section key={selected+tab} id="knowledge-tab-panel" role="tabpanel" aria-labelledby={'knowledge-tab-'+tab}>
                {!selected?<KnowledgeOverview spaces={spaces} tab={tab} revision={revision} open={open} onDenied={denied}
                    create={()=>setDestination(preferredKnowledgeSpace(spaces,tab))}/>:
                    tab==='documents'?<SpaceDocuments space={selected} actor={actor} fallback={localQueue} onDenied={denied} incoming={current?.kind==='DOCUMENT'?current:null} parentRevision={revision}/>:
                    tab==='meetings'?<Meetings space={selected} onDenied={denied} flat incomingId={current?.kind==='MEETING'?current.id:undefined} startNew={startNew}/>:
                    <Learning space={selected} onDenied={denied} fixedTab={tab==='learning'?'LEARNING':'EXPERIMENT'} startNew={startNew}
                        initial={current&&['LEARNING','EXPERIMENT','REVIEW'].includes(current.kind)?current:null} navigate={open}/>}
            </section></>}
        {destination!==null && <Modal title={newLabels[tab]} close={()=>setDestination(null)}>
            <div className="knowledge-destination"><label>目标空间<select aria-label="目标空间" value={destination} onChange={e=>setDestination(e.target.value)}>
                {spaces.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
                <button type="button" className="primary" disabled={!destination} onClick={start}>继续</button></div></Modal>}
        {selected&&!notice&&!coreWrites&&<DataDeletionHost key={selected} space={selected} actor={actor}><SpaceDocuments space={selected} actor={actor} fallback={localQueue} onDenied={denied}/></DataDeletionHost>}</section>;
}

function SpaceDocuments({space,actor,fallback,onDenied,incoming,parentRevision=0}:{space:string,actor:string,fallback:Map<string,Submission>,onDenied:()=>void,incoming?:KnowledgeTarget|null,parentRevision?:number}){
    const root='/api/v1/workspaces/'+space+'/documents';
    const [docId,selectDocument]=useState(''),[versionId,selectVersion]=useState('');
    const [revision,refresh]=useState(0),[working,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('');
    const [source,setSource]=useState(''),[sensitivity,setSensitivity]=useState('S2');
    const [file,setFile]=useState<File|null>(null),[mode,setMode]=useState<'new'|'version'>('new');
    const [trash,setTrash]=useState<{document:DocumentRow;key:string}|null>(null);
    const savingTrash=useRef(false);
    const [uploadBase,pinUpload]=useState<number|null>(null);
    const input=useRef<HTMLInputElement>(null),operation=useRef(0);
    const uploading=useRef(false);
    const [pending,hold]=useState<Submission|null>(null);
    const [check,setCheck]=useState<{pending:Submission;confirmed:boolean;readAfter:number}|null>(null);
    const busy=working||!!pending;
    const hasDraft=!!(file||source.trim());
    const picker=useRef<'idle'|'open'|'discard'>('idle');
    const [formReady,setFormReady]=useState(false);
    const viewport=useViewport(onDenied);
    const currentUser=usePrivateRead<{id:string;ai_draft_mode?:'qwen'|'local'}>(coreWrites?'/api/v1/me':null,viewport,parentRevision,onDenied);
    const documents=usePrivateRead<{documents:DocumentRow[]}>(root,viewport,revision+parentRevision,onDenied,'bounded');
    const [place,bookmark]=useState<DocumentPlace>(),[opening,reopen]=useState(0);
    const {claim,start,cancel}=useReadingIntent();
    const list=useRef<HTMLElement>(null),resume=useRef<(()=>boolean)|null>(null);
    const lastEntry=useRef(incoming);
    useLayoutEffect(()=>{
        const changed=lastEntry.current!==incoming;
        lastEntry.current=incoming;
        if(incoming?.workspace_id!==space)return;
        if(busy||trash||mode==='version'&&docId!==incoming.id){
            setError('请先完成当前文档的操作，再从检索结果打开。');return;
        }
        const id=incoming.version_id??'';
        selectDocument(incoming.id);selectVersion(id);bookmark(incoming.place);start(id);
        setStatus('');setError('');
        // Refresh stale lists on a new selection. For the same live version
        // EditionReader checks the index again and preserves the existing form.
        const same=incoming.place&&selected&&detail&&detail.id===id&&matchesVersion(incoming.place,selected)&&
            incoming.id===selected.document_id&&original.live()&&versionList.live()&&documents.live();
        if(changed&&!same)refresh(n=>n+1);
    },[incoming,space,start]);
    const docs=useMemo(()=>documents.value!==undefined?checkedDocuments(space,documents.value?.documents):undefined,[documents.value,space]);
    const selected=docs?.find(v=>v.document_id===docId);
    const clearReading=useCallback(()=>{
        bookmark(undefined);cancel();setTrash(null);selectDocument('');selectVersion('');
    },[cancel]);
    const clearFile=useCallback(()=>{
        if(picker.current==='open')picker.current='discard';
        setMode('new');pinUpload(null);setSource('');setFile(null);setSensitivity('S2');
        if(input.current)input.current.value='';
    },[]);
    const clearDocument=useCallback(()=>{
        operation.current++;uploading.current=false;hold(null);setCheck(null);setBusy(false);
        clearReading();clearFile();
    },[clearFile,clearReading]);
    const stale=useCallback(()=>{
        clearReading();refresh(n=>n+1);setStatus('文档已变化、删除或不可访问，请重新查找。');
    },[clearReading]);
    const missing=useCallback((cause?:unknown)=>{
        if(cause instanceof ApiError&&(cause.status===404||cause.status===410))stale();
        else onDenied();
    },[stale,onDenied]);
    // A tab or space change unmounts this component. Reattach only to a
    // completion already dispatched under this exact account grant.
    const transfer=useCallback(()=>transferSlot(root,actor,fallback),[root,actor,fallback]);
    const {front,online,accessEpoch}=viewport.view;
    useLayoutEffect(()=>{
        if(!front||!online)return;
        try{
            const previous=transfer().get();
            if(previous)hold(previous);
        }catch{onDenied();}
    },[transfer,front,online,accessEpoch,onDenied]);
    useLayoutEffect(()=>{
        if(!pending||!front||!online)return;
        let active=true;
        void pending.result.then(result=>{
            const now=viewport.current.current;
            if(!active||now.accessEpoch!==accessEpoch||!visible(viewport,now.epoch))return;
            try{
                const slot=transfer();
                if(slot.get()!==pending){onDenied();return;}
                if(result.status==='declined'){
                    slot.drop(pending);hold(null);setCheck(null);
                    setError(errors[result.reason]||'未能保存这份文档，请核对文件与当前版本。');
                    return;
                }
                setCheck({pending,confirmed:result.status==='confirmed',readAfter:revision});
                refresh(n=>n+1);
            }catch{onDenied();}
        });
        return ()=>{active=false;};
    },[pending,front,online,accessEpoch,transfer,onDenied]);
    const latest=check&&revision>check.readAfter?docs?.find(d=>d.document_id===check.pending.documentId):undefined;
    const newer=!!(latest&&check&&latest.version_no>check.pending.number);
    const [missingAt,miss]=useState(-1);
    const confirmDenied=useCallback((cause?:unknown)=>{
        if(cause instanceof ApiError&&cause.status===404)miss(revision);
        else onDenied();
    },[onDenied,revision]);
    const past=usePrivateRead<{versions:Version[]}>(newer&&latest?root+'/'+latest.document_id+'/versions':null,
        viewport,revision+parentRevision,confirmDenied,'bounded');
    const entries=useMemo(()=>newer&&latest&&past.value!==undefined?checkedVersions(space,latest,past.value?.versions):undefined,
        [space,latest,past.value,newer]);
    const matched=!!(check&&latest&&(newer?entries??[]:[latest]).some(d=>
        d.id===check.pending.versionId&&d.version_no===check.pending.number&&d.document_id===check.pending.documentId));
    const versionList=usePrivateRead<{versions:Version[]}>(selected&&!check?root+'/'+selected.document_id+'/versions':null,viewport,revision+parentRevision,missing,'compare',stale);
    const versions=useMemo(()=>selected&&versionList.value!==undefined?checkedVersions(space,selected,versionList.value?.versions):undefined,
        [selected,space,versionList.value]);
    const chosen=versions?.find(v=>v.id===versionId);
    const outdated=!!(place&&selected&&(!matchesVersion(place,selected)||versionId!==selected.id));
    const wanted=outdated?undefined:chosen;
    const path=wanted?root+'/'+wanted.document_id+'/versions/'+wanted.id+(wanted.id===selected?.id?'?current_only=true':''):null;
    const original=usePrivateRead<Detail>(path,viewport,revision+parentRevision+opening,missing,'bounded');
    const detail=useMemo(()=>wanted&&original.value!==undefined?checkedDetail(space,wanted,original.value):undefined,
        [wanted,space,original.value]);
    function openVersion(v:Version){
        if(busy||!versionList.live())return;
        setStatus('');setError('');
        if(v.id===versionId&&detail&&resume.current?.())return;
        bookmark(undefined);selectVersion(v.id);start(v.id);
        if(v.id===versionId)reopen(n=>n+1);
    }
    function backToVersions(){
        focusWithin(list.current?.querySelector<HTMLElement>('[aria-current]')??list.current,'center');
    }
    const problem=docs===null?'文档列表与当前空间不一致。':versions===null?'版本列表与当前文档不一致。':
        outdated?'文档已有变化，请重新打开当前版。':versions&&versionId&&!wanted?'此版本已不在可见列表中。':
        detail===null?'原文与文档版本不一致，已收起。':original.failure||versionList.failure||documents.failure;
    const warning=useRef<HTMLDivElement>(null);
    useLayoutEffect(()=>{
        if(problem&&claim(versionId))focusWithin(warning.current,'center');
    },[problem,versionId,claim]);
    useLayoutEffect(()=>{
        if(viewport.view.front&&viewport.view.online)return;
        if(picker.current==='open'&&viewport.view.online&&document.visibilityState==='visible'){
            // The native chooser owns focus. Its eventual change still targets this input.
            operation.current++;setBusy(false);
        }else clearDocument();
        setStatus('');setError('');
    },[viewport.view,clearDocument]);
    useLayoutEffect(()=>{
        const el=input.current;
        const cancel=()=>{picker.current='idle';};
        el?.addEventListener('cancel',cancel);
        window.addEventListener('pagehide',clearDocument);
        return()=>{el?.removeEventListener('cancel',cancel);window.removeEventListener('pagehide',clearDocument);};
    },[formReady,clearDocument]);
    useLayoutEffect(()=>{
        if(!docs){setTrash(null);return;}
        setFormReady(true);
        if(pending){
            if(!matched||check?.pending!==pending)return;
            try{
                const slot=transfer();
                if(slot.get()!==pending){onDenied();return;}
                slot.drop(pending);
            }catch{onDenied();return;}
            clearDocument();setError('');
            setStatus(check.confirmed?(newer?'版本已保存，文档另有较新版。':'版本已保存。'):
                '回执未确认，列表已核对到本次版本。请勿重复上传。'+(newer?'文档另有较新版。':''));
            return;
        }
        if(docId&&!selected){
            clearReading();setError('');setStatus('该文档已删除或不可访问。');
        }else if(selected&&mode==='version'&&uploadBase!==selected.version_no){
            setStatus('');setError('文档版本已变化，请核对当前版本后重新选择“添加新版本”。');
        }
    },[docs,docId,selected,mode,uploadBase,clearDocument,check,clearReading,pending,matched,newer,transfer,onDenied]);
    useEffect(()=>{
        const deleted=(e:Event)=>{const item=(e as CustomEvent<DeletedData>).detail;
            if(item?.space===space&&item.kind==='DOCUMENT'&&item.id===docId){clearReading();refresh(n=>n+1);}};
        window.addEventListener('mwb-data-deleted',deleted);
        return()=>window.removeEventListener('mwb-data-deleted',deleted);
    },[space,docId,clearReading]);
    function select(v:Version){
        if(busy||!documents.live())return;
        if(mode==='version'&&hasDraft){
            setError('请先完成上传或清空选择，再切换文档。');return;
        }
        if(mode==='version')clearFile();
        operation.current++;bookmark(undefined);cancel();
        selectDocument(v.document_id);selectVersion('');setError('');setStatus('');
    }
    function uploadTarget(v?:Version){
        if(busy||!documents.live())return;
        if(hasDraft){
            setError('请先完成上传或清空选择，再更换上传目标。');return;
        }
        setMode(v?'version':'new');pinUpload(v?.version_no??null);setError('');setStatus('');
        setSensitivity(v?.sensitivity??'S2');input.current?.focus();
    }
    async function moveToTrash(){
        if(!trash||savingTrash.current||!documents.live())return;
        const ticket=++operation.current,epoch=viewport.current.current.epoch;
        const live=()=>ticket===operation.current&&visible(viewport,epoch)&&documents.live();
        const document=trash.document;
        savingTrash.current=true;setBusy(true);setError('');setStatus('');
        try{
            await api(root+'/'+document.document_id+'/trash','POST',
                {base_version:document.version_no,lifecycle_version:document.lifecycle_version},trash.key);
            if(!live())return;
            clearReading();refresh(value=>value+1);setStatus('文档已移至回收站，可以恢复。');
        }catch(e){
            if(live()){
                setError(issue(e));
                if(e instanceof ApiError&&[404,409].includes(e.status)){setTrash(null);refresh(value=>value+1);}
            }
        }finally{
            savingTrash.current=false;
            if(ticket===operation.current&&viewport.current.current.mounted)setBusy(false);
        }
    }
    async function upload(e:React.FormEvent){
        e.preventDefault();
        if(!file||busy||uploading.current||!docs||!documents.live())return;
        if(mode==='version'&&(!selected||uploadBase===null||selected.version_no!==uploadBase)){
            setError('文档版本已变化，请核对当前版本后重新选择“添加新版本”。');return;
        }
        const ticket=++operation.current,{epoch,accessEpoch}=viewport.current.current;
        const live=()=>ticket===operation.current&&visible(viewport,epoch)&&documents.live();
        const sameAccess=()=>{
            const now=viewport.current.current;
            return ticket===operation.current&&now.accessEpoch===accessEpoch&&visible(viewport,now.epoch);
        };
        let submitted=false;
        uploading.current=true;setError('');setStatus('');setBusy(true);
        try{
            const slot=transfer();
            if(slot.get())throw Error('请先核对上一份文档。');
            if(file.size<1||file.size>52428800)throw Error('文件必须介于 1 字节和 50 MiB 之间。');
            const mime=file.name.toLowerCase().endsWith('.pdf')?pdf:file.name.toLowerCase().endsWith('.docx')?docx:'';
            if(!mime)throw Error('DOCUMENT_TYPE_MISMATCH');
            const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
            if(!live()||slot.get())return;
            const uploadSensitivity=coreWrites?(mode==='version'?selected?.sensitivity||'S2':'S2'):sensitivity;
            const r=await api('/api/v1/attachments/init','POST',{workspace_id:space,filename:file.name,mime,size_bytes:file.size,sha256,sensitivity:uploadSensitivity,
                ...(source.trim()?{source_label:source.trim()}:{}),...(mode==='version'?{document_id:docId,base_version:uploadBase}:{})},crypto.randomUUID(),30000);
            if(!live()||slot.get())return;
            const target=checkedUpload(space,mode==='version'?docId:undefined,docs,r);
            if(!target)throw Error('上传目标与当前文档不一致。');
            await sendDocumentBytes(target.url,file);
            if(!live())return;
            const number=mode==='version'&&uploadBase!==null?uploadBase+1:1;
            const sent=slot.send(target.documentId,target.versionId,number,sha256,file.size);
            submitted=true;hold(sent);
        }catch(e){
            if(sameAccess())setError(issue(e));
        }finally{
            if(ticket===operation.current&&viewport.current.current.mounted){
                if(!submitted&&!live()&&sameAccess())setStatus('资料正在刷新，尚未提交保存。请核对后再操作。');
                uploading.current=false;setBusy(false);
            }
        }
    }
    const learningKey=useRef<{version:string;key:string}|null>(null);
    async function saveLearning(item:Detail){
        if(busy||!original.live())return;
        const first=item.extracted.fragments.find(fragment=>fragment.text.trim());
        if(!first)return;
        const ticket=++operation.current,epoch=viewport.current.current.epoch;
        const live=()=>ticket===operation.current&&visible(viewport,epoch)&&original.live();
        const locator=item.extracted.page_basis==='PDF_PHYSICAL'?'pdf/page/'+first.page+'/item/'+first.location.item:
            'word/document.xml/paragraph/'+first.location.paragraph+'/break-group/'+first.page;
        if(learningKey.current?.version!==item.id)learningKey.current={version:item.id,key:crypto.randomUUID()};
        setBusy(true);setError('');setStatus('');
        try{
            const excerpt=Array.from(first.text).slice(0,800);
            const text=excerpt.join('');
            const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
            const excerpt_hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
            if(!live())return;
            const saved=await api('/api/v1/learning-items','POST',{workspace_id:space,title:item.filename.slice(0,180),
                learning_type:'COURSE',ability_state:'SEEN',content_origin:'COURSE_SOURCE',text,
                source_refs:[{source_id:item.document_id,source_version:String(item.version_no),locator:locator+'/chars/0-'+excerpt.length,excerpt_hash}]},learningKey.current.key);
            if(!live())return;
            if(saved.workspace_id!==space||saved.data?.kind!=='LEARNING')throw Error('学习条目读回不一致');
            setStatus('已保存学习条目，可在“查看学习引用”中读回。');
        }catch(e){if(live())setError(issue(e));}finally{if(ticket===operation.current&&viewport.current.current.mounted)setBusy(false);}
    }
    async function download(v:Version){
        if(!versionList.live())return;
        const ticket=operation.current,epoch=viewport.current.current.epoch;
        const live=()=>ticket===operation.current&&visible(viewport,epoch)&&versionList.live();
        try { const r=await api('/api/v1/attachments/'+v.id+'/download');
            if(!live())return;
            const url=new URL(r.data.url,location.origin);
            if(url.origin!==location.origin||url.pathname!=='/api/v1/attachments/'+v.id+'/content')throw Error('INVALID_DOWNLOAD_LOCATION');
            const response=await accountRead(url.pathname+url.search,{mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'});
            if(!response.ok)throw new ApiError(response.status,{error:'下载授权已失效。'});
            const bytes=await response.blob();response.checkAccount();
            if(response.status!==200||response.headers.has('content-range')||!bytes.size)
                throw Error('文档未完整下载。');
            if(!live())return;
            const objectUrl=URL.createObjectURL(bytes),a=document.createElement('a');a.href=objectUrl;a.download=v.filename;a.click();
            window.setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
        }catch(e){if(live())setError(issue(e));}
    }
    const readingHistory=newer&&entries===undefined&&!past.failure&&missingAt!==revision;
    const mismatch=check&&docs&&revision>check.readAfter&&!matched&&!readingHistory;
    const issueText=check?(mismatch||documents.failure||docs===null?
        (check.confirmed?'已收到保存回执，':'未收到有效回执，')+'暂未在列表核实本次版本。请勿重复上传。':''):pending?'':problem;
    const staleBase=mode==='version'&&(!selected||selected.version_no!==uploadBase);
    function finishCheck(){
        if(!check||pending!==check.pending)return;
        try{transfer().drop(pending);}catch{onDenied();return;}
        clearDocument();setError('');
        setStatus('已结束核对。此操作不会撤销已上传的版本，请先检查文档列表。');
    }
    return <>{!coreWrites&&<><Meetings space={space} onDenied={onDenied}/><Learning space={space} onDenied={onDenied}/></>}<DocumentSearch space={space} revision={revision+parentRevision} onDenied={onDenied}/>
        {pending&&docs&&!issueText&&<p role="status">{!check?'上一份文档正在等待保存回执，请勿重复上传。':
            readingHistory?'正在核对历史版本…':'正在核对本次版本…'}</p>}
        {!docs&&!issueText&&<p role="status">{check?'正在核对本次版本…':coreWrites?'正在读取文档…':'正在核验文档访问权限…'}</p>}
        {issueText&&<div className="ed-problem" ref={warning} role="alert" tabIndex={-1}>{issueText}
            <button type="button" disabled={busy&&!check} onClick={()=>{if(!check)start(versionId);refresh(n=>n+1);}}>重读列表</button>
            {check&&<button type="button" onClick={finishCheck}>结束核对并清空选择</button>}</div>}
        {formReady&&<div hidden={!docs}><form onSubmit={upload}>
        <h2>{mode==='version'?'上传新版本':'上传文档'}</h2>
        {mode==='version'&&<p>{selected?display(selected.filename)+' · 基于 v'+uploadBase:'原文档已不可选'}
            {staleBase&&'，请清空选择后重新核对目标。'}
            <button type="button" disabled={busy} onClick={()=>uploadTarget()}>改为新文档</button></p>}
        <label>文件 <input ref={input} disabled={busy} type="file" accept=".pdf,.docx" aria-required="true"
            onClick={e=>{if(busy||!documents.live()){e.preventDefault();return;}picker.current='open';}}
            onChange={e=>{
                const el=e.currentTarget;
                if(picker.current==='discard'||document.visibilityState!=='visible'||!navigator.onLine)el.value='';
                picker.current='idle';setStatus('');setError('');setFile(el.files?.[0]??null);
            }}/></label>
        {file&&<small>待上传文件 · {display(file.name)} · {file.size} 字节</small>}
        <small>{coreWrites?'支持 PDF 或 DOCX，单个文件最大 50 MiB。':'PDF 或 DOCX，最大 50 MiB，仅本人在此空间可见。'}</small>
        <label>来源 <input disabled={busy} maxLength={240} value={source} placeholder="默认使用文件名" onChange={e=>{setStatus('');setError('');setSource(e.target.value);}}/></label>
        {!coreWrites&&<label>敏感度 <select disabled={busy} value={sensitivity} onChange={e=>{setStatus('');setError('');setSensitivity(e.target.value);}}>{['S0','S1','S2'].map(s=><option key={s}>{s}</option>)}</select></label>}
        <div className="ed-file-actions">
            <button className="primary" disabled={busy||!file||!documents.live()||staleBase}>{check?'正在核对版本…':busy?'处理中…':'上传并提取'}</button>
            {hasDraft&&<button type="button" disabled={busy} onClick={()=>{clearFile();setError('');setStatus('');}}>清空选择</button>}
        </div>
        </form></div>}
        {docs&&<>{error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
        <h2>空间文档</h2>{!docs.length&&<p>{coreWrites?'暂无文档。':'此空间暂无可见文档。'}</p>}
        <ul className="ed-files">{docs.map(v=><li key={v.document_id}>
            <button type="button" aria-current={selected===v?'true':undefined} disabled={busy} onClick={()=>select(v)}>{display(v.filename)}</button>
            <span>v{v.version_no}</span>
            {coreWrites&&<button type="button" className="text-button danger" disabled={busy}
                aria-label={'移至回收站：'+display(v.filename)}
                onClick={()=>{setError('');setTrash({document:v,key:crypto.randomUUID()});}}>移至回收站</button>}
        </li>)}</ul>
        {selected&&<section className="ed-versions" ref={list} tabIndex={-1}>
            <h3>{display(selected.filename)} · 版本</h3>
            <button type="button" disabled={busy} onClick={()=>uploadTarget(selected)}>添加新版本</button>
            {!coreWrites&&<DeleteDataButton kind="DOCUMENT" id={selected.document_id} version={selected.version_no} title={selected.filename} disabled={busy}/>}
            {!versions&&!problem&&!check&&<p role="status">正在读取版本…</p>}
            {versions&&<ul>{versions.map(v=><li key={v.id}>
                <button type="button" aria-current={v===wanted?'true':undefined} disabled={busy} onClick={()=>openVersion(v)}>查看 v{v.version_no}</button>
                <div>{v.id===selected.id&&<span>当前版</span>}{display(v.source_label)}</div>
                <button type="button" onClick={()=>void download(v)}>下载此版原文</button>
            </li>)}</ul>}
        </section>}
        {wanted&&!detail&&!problem&&<p role="status">正在读取 v{wanted.version_no}…</p>}
        {detail&&<EditionReader key={detail.id} detail={detail} current={detail.id===selected?.id} place={place}
            start={start} versions={versions!} stale={stale}
            claim={claim} live={()=>original.live()&&versionList.live()&&documents.live()} denied={onDenied} back={backToVersions} resumeRef={resume}>
            <LearningBacklinks space={space} source={detail.document_id} version={detail.version_no}/>
            {coreWrites&&detail.extracted.fragments.some(f=>f.text.trim())&&
                <button disabled={busy} onClick={()=>void saveLearning(detail)}>从此版首段保存学习条目</button>}
            {coreWrites&&detail.id===selected?.id&&detail.extracted.status==='TEXT'&&detail.sensitivity!=='S3'&&currentUser.value?.id===actor&&
                <EditionTools long={detail.extracted.fragments.length>40}>
                <DocumentDraft key={detail.id} id={detail.document_id} version={detail.id} fragments={detail.extracted.fragments}
                    mode={currentUser.value.ai_draft_mode??'local'} space={space} actor={actor} live={()=>!busy&&original.live()&&currentUser.live()}
                    denied={onDenied} saved={(kind,id)=>{if(kind==='TASK')window.dispatchEvent(new Event('mwb-reminders-changed'));}}/>
                </EditionTools>}
        </EditionReader>}
        </>}
        {docs&&trash&&<Modal title="文档移至回收站" close={()=>{if(!savingTrash.current)setTrash(null);}}>
            <div className="settings-content"><p>{display(trash.document.filename)}</p><p>文档及全部版本可从回收站恢复。</p>
                {error&&<p role="alert">{error}</p>}
                <button type="button" className="primary" disabled={busy} onClick={()=>void moveToTrash()}>{busy?'处理中…':'确认移至回收站'}</button>
                <button type="button" className="secondary" disabled={busy} onClick={()=>setTrash(null)}>取消</button>
            </div>
        </Modal>}
    </>;
}
