import {forwardRef,useEffect,useImperativeHandle,useRef,useState} from 'react';
import {DateTime} from 'luxon';
import {noteTitle} from '../../../packages/contracts/task-state';
import {ApiError,boardSpaceName,Modal,message,rawApi} from './shared';
import type {LifecycleNote} from './note-list';
import type {WeeklyReviewProps} from './weekly-review';
import {readReview,requireCurrentDay,ReviewMismatch,verifyReview,weekSummary,type ReviewData} from './weekly-review-data';

type Props={account:WeeklyReviewProps;data:ReviewData|null;range:string;panelBusy:boolean;
    invalidate:(e:unknown)=>void;openNote:(note:LifecycleNote)=>void};
export type ArchiveHandle={leave:(proceed:()=>void)=>void;locked:()=>boolean;focus:()=>void};
type NotePage={items:LifecycleNote[];next_cursor:string|null};
type Draft={text:string;basis:string};
const basis=(note:LifecycleNote|null)=>note?note.id+'/'+note.row_version:'new';
const problem=(e:unknown)=>e instanceof ReviewMismatch?e.message:message(e);
const maximum=10000;

function owned(note:LifecycleNote,space:string,title:string,actor:string){
    return note.workspace_id===space&&note.created_by===actor&&note.record_kind==='NOTE'&&
        !note.trashed_at&&noteTitle(note.title)===title&&typeof note.content==='string'&&
        typeof note.id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(note.id)&&
        Number.isSafeInteger(note.row_version)&&note.row_version>0;
}
async function findWeekNote(space:string,title:string,actor:string,valid:()=>boolean){
    const params=new URLSearchParams({space,q:title,state:'active',filter:'mine',sort:'updated',limit:'50'});
    const seen=new Set<string>();
    let found:LifecycleNote|null=null;
    for(;;){
        if(!valid())throw new ReviewMismatch('保存空间已变化，请重新核对。');
        const page=await rawApi<NotePage>('/api/v1/notes?'+params,'GET',undefined,undefined,{'X-Mwb-Expected-Actor':actor},undefined,12000);
        for(const n of page.items){
            if(noteTitle(n.title)!==title)continue;
            if(!owned(n,space,title,actor))throw new ReviewMismatch('同名备忘的归属无法核对，请先在备忘中查看。');
            if(found&&(found.id!==n.id||found.row_version!==n.row_version||found.visibility!==n.visibility))throw new ReviewMismatch('有多条同名备忘，请先在备忘中核对。');
            found=n;
        }
        const cursor=page.next_cursor;
        if(!cursor)return found;
        if(seen.has(cursor))throw new ReviewMismatch('备忘列表已变化，请重新读取。');
        seen.add(cursor);params.set('cursor',cursor);
    }
}
// The first save from two open tabs must address the same creation operation.
async function weekCreateKey(actor:string,space:string,title:string,attempt:number) {
    const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['week-review',actor,space,title,attempt]))));
    bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
    const hex=Array.from(bytes.slice(0,16),n=>n.toString(16).padStart(2,'0')).join('');
    return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
export const WeekArchive=forwardRef<ArchiveHandle,Props>(function WeekArchive({account,data,range,panelBusy,invalidate,openNote},ref){
    const {user,spaces,scope}=account;
    const [space,setSpace]=useState(scope||spaces.find(s=>s.type==='NOTES')?.id||spaces[0]?.id||'');
    // Keep the existing calendar-week title stable across refreshes and midnight.
    const [start]=useState(()=>DateTime.now().setZone(user.timezone).startOf('week'));
    const title='周复盘 · '+start.toISODate()+' 至 '+start.plus({days:6}).toISODate();
    const [existing,setExisting]=useState<LifecycleNote|null>(null),[draft,setDraft]=useState('');
    const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
    const [preparing,setPreparing]=useState(false);
    const [status,setStatus]=useState(''),[error,setError]=useState(''),[failed,setFailed]=useState(false);
    const [retry,setRetry]=useState(0),[review,setReview]=useState(false);
    const [leaving,setLeaving]=useState<{proceed:()=>void}|null>(null);
    const current=useRef(account);current.current=account;
    // The parent is keyed by actor, authorization epoch and originating scope.
    // This Map only lives inside the open review. No draft goes to device storage.
    const edits=useRef(new Map<string,Draft>());
    const generation=useRef(0),lock=useRef(false),operation=useRef({sig:'',key:''});
    const attempts=useRef(new Map<string,number>());
    const valid=()=>current.current.sameActor()&&current.current.spaces.some(s=>s.id===space);
    const shared=!!existing&&existing.visibility!=='OWNER_ONLY';
    const dirty=edits.current.has(space);
    const isNewWeek=()=>DateTime.now().setZone(user.timezone).startOf('week').toISODate()!==start.toISODate();
    const acrossWeek=isNewWeek();
    const target=boardSpaceName(spaces.find(s=>s.id===space));
    const inputBlocked=loading||busy||preparing;
    const noEdit=shared||failed;
    const noAction=!data||panelBusy||inputBlocked||noEdit;

    function leave(proceed:()=>void){
        if(lock.current||!current.current.sameActor())return;
        if(edits.current.size)setLeaving({proceed});else proceed();
    }
    const field=useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(ref,()=>({leave,locked:()=>lock.current,focus(){
        field.current?.scrollIntoView({block:'center'});
        field.current?.focus({preventScroll:true});
    }}));
    useEffect(()=>{
        const warn=(e:BeforeUnloadEvent)=>{
            if(!edits.current.size)return;
            e.preventDefault();e.returnValue='';
        };
        window.addEventListener('beforeunload',warn);
        return ()=>window.removeEventListener('beforeunload',warn);
    },[]);
    function change(text:string){
        const before=edits.current.get(space);
        if(text===(existing?.content??''))edits.current.delete(space);
        else edits.current.set(space,{text,basis:before?.basis??basis(existing)});
        setDraft(text);setStatus('');setError('');
    }
    function selectSpace(next:string){
        if(lock.current||next===space||!spaces.some(s=>s.id===next))return;
        generation.current++;
        setLoading(true);setDraft('');setExisting(null);setSpace(next);
    }
    useEffect(()=>{
        const visit=++generation.current;
        const currentVisit=()=>generation.current===visit&&valid();
        const pending=edits.current.get(space);
        setExisting(null);setDraft(pending?.text??'');setLoading(true);setStatus('');setError('');
        setFailed(false);setReview(false);operation.current={sig:'',key:''};
        if(!space){setLoading(false);setFailed(true);setError('暂无可保存复盘的空间。');return;}
        void verifyReview(current.current).then(()=>findWeekNote(space,title,user.id,currentVisit)).then(note=>{
            if(!currentVisit())return;
            setExisting(note);setDraft(pending?.text??note?.content??'');
            setReview(!!pending&&pending.basis!==basis(note));
            setLoading(false);
        }).catch(e=>{
            if(!currentVisit())return;
            setError('读取已存复盘失败。'+problem(e));setFailed(true);setLoading(false);invalidate(e);
        });
        return ()=>{generation.current++;};
    },[space,title,retry]);

    async function fill(){
        if(lock.current||!data||noAction||!valid())return;
        const visit=generation.current,actor=account.sameActor;
        const currentVisit=()=>visit===generation.current&&actor()&&valid();
        setStatus('');setError('');lock.current=true;setPreparing(true);
        try{
            requireCurrentDay(data,account.zoneNow());
            if(isNewWeek())throw new ReviewMismatch('已跨周，请先保存原周手记，再重开复盘。');
            // Never project aggregate titles, counts or project summaries into a workspace.
            // A different destination gets its own scoped read, including server metrics.
            let source:ReviewData;
            if(scope===space){await verifyReview(account);source=data;}
            else source=await readReview({...account,scope:space});
            if(!currentVisit())return;
            requireCurrentDay(data,account.zoneNow());requireCurrentDay(source,account.zoneNow());
            if(source.overview.scope!==space)throw new ReviewMismatch('摘要范围与保存空间不一致。请刷新复盘。');
            const summary=weekSummary(source,range);
            if(draft.includes(summary)){setStatus('正文已经包含这份摘要。');return;}
            const next=draft.trim()?draft+'\n\n'+summary:summary+'\n\n下周最重要的三件事\n1. \n2. \n3. ';
            if(next.length>maximum){setError('摘要和正文合计超过一万字。原文已保留，请精简后重试。');return;}
            change(next);
            setStatus(draft.trim()?'已追加到正文末尾。':'初稿已填入，还未保存。');
        }catch(e){
            if(currentVisit()){setError(problem(e));invalidate(e);}
        }finally{lock.current=false;if(visit===generation.current)setPreparing(false);}
    }

    async function save(){
        if(lock.current||!data||noAction||!dirty||!draft.trim()||draft.length>maximum||!valid())return;
        const visit=generation.current,actor=account.sameActor;
        const currentVisit=()=>generation.current===visit&&actor()&&valid();
        const find=()=>findWeekNote(space,title,user.id,currentVisit);
        let creating=false;
        const conflict=(latest:LifecycleNote|null,consumed=false)=>{
            setExisting(latest);setReview(true);
            // A missing manual note or failed PATCH has not consumed a creation
            // key. A second tab with no previous note will still be on attempt 0.
            if(!latest&&consumed)attempts.current.set(space,(attempts.current.get(space)??0)+1);
            operation.current={sig:'',key:''};
        };
        lock.current=true;setBusy(true);setError('');setStatus('');
        try{
            requireCurrentDay(data,account.zoneNow());
            await verifyReview(account);
            const latest=await find();
            if(!currentVisit())return;
            if(basis(existing)!==basis(latest)||latest&&(
                latest.content!==existing?.content||latest.visibility!=='OWNER_ONLY')){
                conflict(latest);return;
            }
            const payload={title:latest?.title??title,content:draft,visibility:'OWNER_ONLY',
                ...(latest?{base_version:latest.row_version}:{})};
            const sig=JSON.stringify([space,latest?.id,payload]);
            if(operation.current.sig!==sig)operation.current={sig,
                key:latest?crypto.randomUUID():await weekCreateKey(user.id,space,title,attempts.current.get(space)??0)};
            if(!currentVisit())return;
            const url='/api/v1/workspaces/'+space+'/records'+(latest?'/'+latest.id:'');
            const saved=await rawApi<LifecycleNote>(url,latest?'PATCH':'POST',payload,operation.current.key,{'X-Mwb-Expected-Actor':user.id},()=>{
                requireCurrentDay(data,account.zoneNow());
                if(!currentVisit())throw new ReviewMismatch('账户或保存空间已变化。');
                creating=!latest;
            },12000);
            creating=false;
            if(!currentVisit())return;
            if(!owned(saved,space,title,user.id)||saved.visibility!=='OWNER_ONLY'||saved.content!==draft||
                latest&&(saved.id!==latest.id||saved.row_version<=latest.row_version))
                throw new ReviewMismatch('保存结果需要核对。已保留草稿，请重读已存备忘。');
            // A replayed receipt can be older than the current note after either POST or PATCH.
            const confirmed=await find();
            if(!currentVisit())return;
            if(confirmed?.id!==saved.id||confirmed.row_version!==saved.row_version||confirmed.content!==draft||
               confirmed.visibility!=='OWNER_ONLY'){conflict(confirmed,!latest);return;}
            edits.current.delete(space);setExisting(confirmed);setReview(false);
            setStatus('已保存本周复盘备忘');account.saved();
        }catch(e){
            if(!currentVisit())return;
            if(e instanceof ApiError&&(
                e.status===409&&['VERSION_CONFLICT','IDEMPOTENCY_CONFLICT'].includes(e.message)||
                e.status===404&&e.message==='NOT_FOUND')){
                try{
                    // A gone note is distinguishable from a lost workspace only after
                    // the account and its active notes have both been rechecked.
                    await verifyReview(account);
                    const updated=await find();
                    if(currentVisit())conflict(updated,creating&&
                        (e.message==='IDEMPOTENCY_CONFLICT'||e.message==='NOT_FOUND'));
                }catch(check){
                    if(currentVisit()){
                        setError('无法核对最新版本。已保留草稿，请重读已存备忘。');setFailed(true);invalidate(check);
                    }
                }
            }else{
                if(e instanceof ReviewMismatch&&data.overview.date===DateTime.now().setZone(user.timezone).toISODate())setFailed(true);
                setError(problem(e));invalidate(e);
            }
        }finally{lock.current=false;if(generation.current===visit)setBusy(false);}
    }
    return <section className="week-archive" aria-label="本周复盘小结与下周重点">
        <header className="archive-heading">
            <div><h3>本周复盘小结与下周重点</h3>
                <p>{start.toFormat('M月d日')} 至 {start.plus({days:6}).toFormat('M月d日')} · {loading?'正在核对':shared?'空间成员可见':failed?'归属待核':'仅本人可见'}</p>
            </div>
            <label>保存空间<select value={space} disabled={busy||preparing} onChange={e=>selectSpace(e.target.value)}>
                {spaces.map(s=><option value={s.id} key={s.id}>{boardSpaceName(s)}{edits.current.has(s.id)?' · 未保存':''}</option>)}
            </select></label>
        </header>
        {shared&&<p role="alert">同名备忘对空间成员可见。为避免公开复盘正文，请打开已存备忘核对。本窗口不会改写它。</p>}
        {acrossWeek&&<p role="status">已跨周，这里仍保存到上方显示的日期。保存后请重新打开复盘。</p>}
        {review&&!loading&&!failed&&!shared&&<div className="archive-changed" role="alert">
            <strong>已存版本发生变化，草稿仍保留。</strong>
            {existing?<details><summary>对照已存正文</summary><p>{existing.content}</p></details>:<p>原备忘已不在这里，确认后会新建。</p>}
        </div>}
        {scope!==space&&!noEdit&&target&&<p className="archive-scope">只填入「{target}」的摘要，其他空间的内容不会带入。</p>}
        <div className="review-actions">
            <button type="button" className="secondary" disabled={noAction||acrossWeek} onClick={()=>void fill()}>
                {preparing?'正在读取摘要…':draft.trim()?'追加复盘摘要':'填入复盘初稿'}</button>
            {failed&&<button type="button" className="secondary" disabled={busy||loading} onClick={()=>setRetry(n=>n+1)}>重读已存备忘</button>}
            {existing&&<button type="button" className="secondary" disabled={inputBlocked||panelBusy} onClick={()=>openNote(existing)}>打开已存备忘</button>}
        </div>
        <textarea ref={field} aria-label="本周复盘正文" value={draft} maxLength={maximum} disabled={inputBlocked}
            readOnly={noEdit} onChange={e=>change(e.target.value)}/>
        <div className="archive-footer">
            <span>{dirty?'本空间未保存':existing?'已载入备忘':'尚未归档'}{edits.current.size>(dirty?1:0)?' · '+edits.current.size+' 个空间有草稿':''}</span>
            <button type="button" className="primary" disabled={noAction||!dirty||!draft.trim()} onClick={()=>void save()}>
                {busy?'正在保存…':review?existing?'确认更新此版':'确认新建备忘':acrossWeek?'保存至原周':'保存为周复盘备忘'}</button>
        </div>
        {status&&<p role="status">{status}</p>}{error&&<p role="alert">{error}</p>}
        {leaving&&<Modal title="复盘还有未保存的修改" close={()=>setLeaving(null)}>
            <div className="settings-content">
                <p>{edits.current.size} 个空间的草稿只保留在这个窗口。离开后，未保存的修改将丢失。</p>
                <div className="leave-options">
                    <button type="button" className="primary" data-autofocus onClick={()=>setLeaving(null)}>继续编辑</button>
                    <button type="button" className="secondary" onClick={()=>{
                        if(lock.current||!current.current.sameActor())return;
                        setLeaving(null);leaving.proceed();
                    }}>放弃修改并离开</button>
                </div>
            </div>
        </Modal>}
    </section>;
});
