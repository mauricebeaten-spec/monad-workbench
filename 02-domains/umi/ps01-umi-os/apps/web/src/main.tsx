import './test-approval.css';
import {FollowReview,ActionWorkbench,ActionRail,P03Workbench,P03Search,P03Rail,NoteEditor,SyncView,PurgeDialog,TestApproval} from './desk-views';
import {CaptureWindow} from './capture-session';
import React,{useSyncExternalStore,useEffect,useRef,useState} from 'react';
import {DesktopReminders,dismissAccountReminders,watchAccountEnd} from './desktop-reminders';
import {RuntimeStatus} from './runtime-status';
import {BackupStatus} from './backup-status';
import {createRoot} from 'react-dom/client';
import {api,Icon,Login,Modal,message,ApiError,type Space,type Note,type User} from './shared';
import {authorizationKey,bindAccount,pauseAccount} from './tab-account';
import {unpackIdentity,unpackSpaces,accessProblem,readDeadline,type AccessProblem} from './session-access';
import {SessionStart} from './session-start';
import type {Draft,DraftResume,EditorHandle} from './note-editor';
import './data-management.css';
import './draft-paragraph.css';
import './meetings.css';
import './learning.css';
import './knowledge.css';
import {explicitTitle,lifeReceipt,saveReceipt} from './notebook-ops';
import {isNote,instant,NoteProblem,collectPages,checkedNotes,type BookPage} from './notebook-pages';
import {isPinnedNote,noteTitle} from '../../../packages/contracts/task-state';
import {NoteList,type LifecycleNote} from './note-list';
import {Settings} from './settings';
import {ContextRail,SpaceMembers} from './context-rail';
import type {PurgeScope} from './purge-dialog';
import type {ActionWorkbenchHandle,ActionContext,NoteTaskSource} from './action-workbench';
import './task-workflows.css';
import './capture-hub.css';
import './p03.css';
import './waiting-desk.css';
import type {P03WorkbenchHandle} from './p03';
import type {TodayData} from '../../../packages/contracts/p02';
import './style.css';import './readability.css';import './workbench.css';import './r3.css';import './r4.css';import './r41.css';
import './p02.css';
import './p04.css';
import {SyncStatus} from './sync-status';
import './wechat-push-card.css';
import {activeSync,requestSync,prepareSync,startSync,stopSync,clearSync,rememberIdentity,offlineIdentity,rememberedActor,revokeLocalDevice} from './offline-runtime';
import {rawApi} from './shared';
import {DailyTodayBoard} from './daily-today';
import {FollowEditor} from './task-workflows';
import {WeeklyReview} from './on-demand';
import './weekly-review.css';
import {initializeNative,nativeAndroid,nativeWipe} from './native-device';
import {NativeAuthorize} from './native-authorize';
import {readOnlyView,dailyMode,coreWrites} from './read-only-view';
import {Knowledge,KnowledgeContext,Finder} from './on-demand';
import type {WorkbenchSearchTarget} from './workbench-search-types';
import {UmiPanel,UmiWatchStrip} from './umi';
import {WorkbenchSearch} from './workbench-search';
import {dailyNavigation,type PaletteCommand,type UmiCommand} from './umi-command-types';
import {useSourceLaunch} from './umi-fleet-views';
import './editorial-workbench.css';
import './editorial-modules.css';
import './umi.css';
import './umi-commands.css';
import {NotebookToolbar} from './notebook-toolbar';
import './notebook.css';
const order=['WORK','GOVERNANCE','NOTES','STUDY'];
const todayStatus='工作台正在试用。手机锁屏提醒暂未启用。';
// Only the older clients expose the rollout catalogue. Daily routes use
// the same labels as their navigation, except for the full reminders title.
const planned=coreWrites?[]:[
 {path:'/inbox',name:'收件箱',icon:'inbox',phase:'P02',description:'接住原始记录，再整理成任务、日程或资料。'},
 {path:'/tasks',name:'任务',icon:'check',phase:'P02',description:'追踪行动、状态与责任，区分计划和承诺。'},
 {path:'/calendar',name:'日历',icon:'calendar',phase:'P02',description:'统一查看日程约定，区分计划和硬截止。'},
 {path:'/waiting',name:'等待',icon:'clock',phase:'P02',description:'追踪我在等谁、谁在等我，以及下次跟进。'},
 {path:'/projects',name:'项目',icon:'folder',phase:'P02',description:'留下目标、进展、阻塞和下一步。'},
 {path:'/professional',name:'专业事项模板',icon:'folder',phase:'P03',description:'法务合同、法律义务、财务核验与资本事项模板。'},
 {path:'/sync',name:'同步与提醒',icon:'clock',phase:'P04',description:'离线同步、冲突处理与提醒；手机可靠性须通过实机门禁。'},
 {path:'/acceptance',name:'安全、试用与交接',icon:'check',phase:'P07',description:'权限、恢复、实机与实际试用验收；生产另行批准。'},
 {path:'/information',name:'信息',icon:'note',phase:'P06',description:'围绕当前问题查看获准来源与变化，再转成行动。'},
 {path:'/knowledge',name:'知识与学习',icon:'book',phase:'P05',description:'查找文档、关联课程与实践，保留来源。'},
 {path:'/ai',name:'AI 辅助',icon:'note',phase:'P06',description:'提出有依据的候选，由你确认。'},
 {path:'/search',name:'信息搜索',icon:'search',phase:'P06',description:'在获准的外部来源中发现信息。'}
];
type Page={items:LifecycleNote[];has_more:boolean;next_cursor:string|null};
type NoteSession={note:LifecycleNote|null;draft:Draft;base?:Draft;resume?:DraftResume;session?:number};
const draftOf=(n:Note):Draft=>({space:n.workspace_id,title:noteTitle(n.title),content:n.content,visibility:n.visibility});
const homeRoute=()=>coreWrites?'/today':readOnlyView||dailyMode?'/tasks':'/today';
const initialRoute=()=>location.pathname==='/'?homeRoute():location.pathname;
function App(){
 const noteKeys=useRef(new Map<string,string>());
 const[testApprovalEnabled,setTestApprovalEnabled]=useState(false);
 const[sessionNotice,setSessionNotice]=useState('');
 const [openingIssue,setOpeningIssue]=useState<AccessProblem>();
 const sessionCleanup=useRef<Promise<void>|null>(null);
 const frozen=useRef(false);
 const[user,setUser]=useState<User|null>(null),[loading,setLoading]=useState(true),[spaces,setSpaces]=useState<Space[]>([]),[route,setRoute]=useState(initialRoute),[scope,setScope]=useState(''),[lastSpace,setLastSpace]=useState('');
 const [,invalidateCaptures]=useState(0);
 const notebook=useRef<CaptureWindow>(null);
 if(!notebook.current)notebook.current=new CaptureWindow();
 const captureBook=notebook.current;
 const pendingCapture=useSyncExternalStore(captureBook.listen,captureBook.dirty);
 const continueQuick=useSyncExternalStore(captureBook.listen,()=>captureBook.resume(scope));
 function clearCaptures(){notebook.current?.retire();notebook.current=new CaptureWindow();}
 const[notes,setNotes]=useState<LifecycleNote[]>([]),[cursor,setCursor]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[query,setQuery]=useState(''),[sort,setSort]=useState('updated'),[filter,setFilter]=useState('all'),[revision,setRevision]=useState(0);
 const[editing,setEditing]=useState<NoteSession|null>(null),[retained,setRetained]=useState<NoteSession|null>(null),[search,setSearch]=useState(false),[settings,setSettings]=useState(false),[sidebar,setSidebar]=useState(false),[narrow,setNarrow]=useState(()=>matchMedia('(max-width:1199px)').matches),[feedback,setFeedback]=useState(''),[undo,setUndo]=useState<LifecycleNote|null>(null),[bulk,setBulk]=useState(false),[selected,setSelected]=useState(new Set<string>()),[confirmation,setConfirmation]=useState<LifecycleNote[]|null>(null),[actionBusy,setActionBusy]=useState(false);
 const[railOpen,setRailOpen]=useState(false),[memberSpace,setMemberSpace]=useState<Space|null>(null),[recent,setRecent]=useState<LifecycleNote[]>([]),[recentBusy,setRecentBusy]=useState(false),[recentError,setRecentError]=useState(''),[recentRevision,setRecentRevision]=useState(0),[savedNote,setSavedNote]=useState<LifecycleNote|null>(null),[sharingCounts,setSharingCounts]=useState<Record<string,number>>({}),[sharingBusy,setSharingBusy]=useState(false);
 const[weeklyReview,setWeeklyReview]=useState(false);
 const reviewLeave=useRef<((action:()=>void)=>void)|null>(null);
 const businessZone=useRef('');
 const[searchTarget,setSearchTarget]=useState<WorkbenchSearchTarget|null>(null);
 const[umiCommand,setUmiCommand]=useState<UmiCommand>();
 const sourceLaunch=useSourceLaunch();
 const[p03Detail,setP03Detail]=useState(false),[p03Target,setP03Target]=useState('');
 const p03Workbench=useRef<P03WorkbenchHandle>(null);
 const[purgeScope,setPurgeScope]=useState<PurgeScope|null>(null);
 const[actionContext,setActionContext]=useState<ActionContext|null>(null);
 const[actionDetail,setActionDetail]=useState(false),[actionToday,setActionToday]=useState<TodayData|null>(null),[authorizationEpoch,setAuthorizationEpoch]=useState(0);
 const[purgeToast,setPurgeToast]=useState<{text:string}|null>(null),[purgeIssue,setPurgeIssue]=useState('');
 useEffect(()=>{if(!purgeToast)return;const timer=setTimeout(()=>setPurgeToast(null),7000);return()=>clearTimeout(timer);},[purgeToast]);
 useEffect(()=>{setPurgeToast(null);},[route,scope]);
 const editor=useRef<EditorHandle>(null),request=useRef(0),opening=useRef(0),listPosition=useRef(0),actionLock=useRef(false),operation=useRef({signature:'',key:''});
 const actionWorkbench=useRef<ActionWorkbenchHandle>(null),authorization=useRef('');
 const identity=useRef<{actor:string|null;epoch:number;refresh:number}>({actor:null,epoch:0,refresh:0}),sharingRequest=useRef(0);
 const renderEpoch=identity.current.epoch,renderAuthorization=authorization.current;
 const sameActor=()=>identity.current.actor===user?.id&&identity.current.epoch===renderEpoch&&authorization.current===renderAuthorization;
 const linkedSpace=route.match(/^\/workspaces\/([^/]+)\/notes$/)?.[1],ownsSpace=spaces.some(s=>s.role==='OWNER');
 const deniedRoute=Boolean(linkedSpace&&!spaces.some(s=>s.id===linkedSpace))||route==='/professional'&&!spaces.some(s=>s.type==='GOVERNANCE')||route==='/test-only-approval'&&!ownsSpace;
 const board=coreWrites&&route==='/today',today=route==='/today'&&!coreWrites,trash=route==='/trash',notesPage=route==='/notes'||Boolean(linkedSpace&&!deniedRoute),future=coreWrites?undefined:planned.find(p=>p.path===route),scopeLabel=spaces.find(s=>s.id===scope)?.name||'个人总览';
 const todayAccess=useRef<{pending?:Promise<boolean>;failed:boolean}>({failed:false});
 function applyIdentity(next:User|null,authorized:Space[]){
  businessZone.current=next?.timezone??'';
  if(coreWrites)authorized=authorized.map(s=>s.type==='NOTES'?{...s,name:'随手记'}:s).sort((a,b)=>order.indexOf(a.type)-order.indexOf(b.type));
  const actor=next?.id??null;
  const authorizationSignature=authorizationKey(authorized);
  if(coreWrites){
    const changed=!!actor&&actor===identity.current.actor&&!!authorization.current&&authorization.current!==authorizationSignature;
    if(changed)void dismissAccountReminders(actor).catch(()=>setSessionNotice('请核对先前空间的桌面通知。'));
    
    bindAccount(actor,authorizationSignature);
    frozen.current=false;
  }
  if(authorization.current!==authorizationSignature||identity.current.actor!==actor){resetNotebook();clearCaptures();setUmiCommand(undefined);}
  if(authorization.current!==authorizationSignature){authorization.current=authorizationSignature;setSearchTarget(null);setWeeklyReview(false);setAuthorizationEpoch(v=>v+1);setActionDetail(false);setActionToday(null);setSearch(false);setNotes([]);setRecent([]);setMemberSpace(null);setActionContext(null);setP03Detail(false);setEditing(null);setRetained(null);setSavedNote(null);setUndo(null);setConfirmation(null);setPurgeScope(null);setSharingCounts({});setFeedback('');setLastSpace(id=>authorized.some(s=>s.id===id)?id:'');request.current++;opening.current++;sharingRequest.current++;}
  if(identity.current.actor!==actor){
   todayAccess.current={failed:false};
   if(identity.current.actor!==null||(actor&&coreWrites&&location.pathname==='/')){const next=homeRoute();setRoute(next);history.replaceState({},'',next);}
   identity.current={actor,epoch:identity.current.epoch+1,refresh:identity.current.refresh+1};
   request.current++;opening.current++;sharingRequest.current++;listPosition.current=0;actionLock.current=false;operation.current={signature:'',key:''};
   setPurgeScope(null);setPurgeToast(null);setPurgeIssue('');setEditing(null);setRetained(null);setSavedNote(null);setUndo(null);setNotes([]);setRecent([]);setCursor(null);setSelected(new Set());setConfirmation(null);setSharingCounts({});setMemberSpace(null);
   setSearch(false);setSettings(false);setRailOpen(false);setSidebar(false);setScope('');setLastSpace('');setQuery('');setSort('updated');setFilter('all');setBulk(false);
   setFeedback('');setError('');setRecentError('');setBusy(false);setRecentBusy(false);setActionBusy(false);setSharingBusy(false);setRevision(0);setRecentRevision(0);
   setActionDetail(false);setActionToday(null);setAuthorizationEpoch(v=>v+1);
  }
  setUser(next);setSpaces(authorized);setScope(old=>old&&!authorized.some(s=>s.id===old)?'':old);
 }
 function endRevokedSession(notice:string,storedActor?:string){
  if(sessionCleanup.current)return sessionCleanup.current;
  const previous=identity.current.actor??storedActor;
  const cleanup=(async()=>{
    const actor=previous??(coreWrites?await readDeadline(rememberedActor(),5000).catch(()=>undefined):undefined);
    const results=await Promise.allSettled([revokeLocalDevice(actor),dismissAccountReminders(actor)]);
    if(results.some(r=>r.status==='rejected'))throw Error('ACCESS_STORAGE');
  })();
  applyIdentity(null,[]);setOpeningIssue(undefined);setSessionNotice(notice);setLoading(false);
  sessionCleanup.current=cleanup.catch(()=>setSessionNotice('原会话已结束。本机缓存或桌面通知清理未能完成，请重新联网核验。')).finally(()=>{sessionCleanup.current=null;});
  return sessionCleanup.current;
 }
 function suspendSession(problem:AccessProblem,announce=true){
   const account=identity.current;
   if(!coreWrites||!account.actor||frozen.current)return;
   // Invalidate callbacks before unmounting, including deferred write flushes.
   identity.current={actor:account.actor,epoch:account.epoch+1,refresh:account.refresh+1};
   authorization.current='';
   todayAccess.current={failed:true};
   frozen.current=true;resetNotebook();clearCaptures();pauseAccount();
   request.current++;opening.current++;sharingRequest.current++;
   void dismissAccountReminders(account.actor,announce).catch(()=>setSessionNotice('请核对先前账户的桌面通知。'));
   setOpeningIssue(problem);setLoading(false);
 }
 useEffect(()=>{
   if(!coreWrites||!user)return;
   const actor=user.id;
   const rejected=()=>{if(identity.current.actor===actor)suspendSession('access');};
   const stop=watchAccountEnd(actor,()=>{if(identity.current.actor===actor)suspendSession('changed',false);});
   window.addEventListener('mwb-account-rejected',rejected);
   return ()=>{stop();window.removeEventListener('mwb-account-rejected',rejected);};
 },[user?.id]);
 // Keep the account check across scope changes. A sync notification cannot clear a failed check.
 function verifyToday(force:boolean){
   const gate=todayAccess.current;
   if(gate.pending)return gate.pending;
   if(!force&&!gate.failed)return null;
   gate.failed=true;
   let granted=false;
   gate.pending=refresh(()=>{granted=true;}).then(()=>granted,()=>false).then(ok=>{
     gate.failed=!ok;delete gate.pending;return ok;
   });
   return gate.pending;
 }
 async function refresh(verified?:()=>void,afterSwitch=false):Promise<void>{
  if(sessionCleanup.current){
    try{await readDeadline(sessionCleanup.current,8000);}
    catch{
      if(coreWrites)setOpeningIssue('storage');
      setLoading(false);return;
    }
  }
  const generation=++identity.current.refresh,epoch=identity.current.epoch;
  const current=()=>generation===identity.current.refresh&&epoch===identity.current.epoch;
  try{
   const timeout=verified||coreWrites?12000:undefined;
   const data=await rawApi<unknown>('/api/v1/me','GET',undefined,undefined,
     coreWrites?{'X-MWB-Desk-Access':'profile-spaces-v1'}:{},undefined,timeout);
   const access=coreWrites?unpackIdentity(data):{user:data as User,spaces:undefined};
   const u=access.user;
   if(!current())return;
   const previous=identity.current.actor??await (coreWrites
     ?readDeadline(rememberedActor(),5000).catch(()=>{throw Error('ACCESS_STORAGE');})
     :rememberedActor());
   if(!current())return;
   if(previous&&previous!==u.id){
     if(afterSwitch)throw Error('ACCESS_STORAGE');
     await endRevokedSession('账户已切换，正在读取新账户的授权。',previous);
     if(identity.current.actor!==null)return;
     setLoading(true);
     return refresh(undefined,true);
   }
   if(!readOnlyView&&(identity.current.actor!==u.id||activeSync?.transportUnavailable||activeSync?.revoked)){
    const existing=activeSync;
    const device=await prepareSync(u.id,rawApi);
    if(!current())return;
    if(device&&device===existing&&!device.online&&!device.revoked)await device.connect();
    if(!current())return;
    if(device?.revoked){await endRevokedSession('此设备的授权已撤销，请使用已授权的设备。',u.id);return;}
    if(!device?.online){setSessionNotice('暂时无法核验此设备，请检查连接后重新登录。');setLoading(false);return;}
   }
   const s=access.spaces??(coreWrites?
     unpackSpaces(await rawApi<unknown>('/api/v1/workspaces','GET',undefined,undefined,
        {'X-MWB-Local-Archive':'1','X-MWB-Expected-Actor':u.id},undefined,timeout),u.id):
     await rawApi<Space[]>('/api/v1/workspaces','GET',undefined,undefined,{},undefined,timeout));
   if(!current())return;
   if(frozen.current&&!todayAccess.current.pending)todayAccess.current.failed=false;
   s.sort((a,b)=>order.indexOf(a.type)-order.indexOf(b.type));applyIdentity(u,s);setSessionNotice('');
   setOpeningIssue(undefined);
   const applied=identity.current,appliedRefresh=applied.refresh;
   const active=()=>applied===identity.current&&applied.actor===u.id&&applied.refresh===appliedRefresh;
   let writable=true;
   try{
     if(coreWrites)await readDeadline(rememberIdentity(u,s,()=>writable&&active()),5000);
     else await rememberIdentity(u,s);
   }
   catch{
      if(!active())return;
      setError('已核对本机账户，未能更新离线缓存。请检查浏览器的站点存储权限。');
   }finally{writable=false;}
   if(!active())return;
   setLoading(false);
   if(current())verified?.();
  }catch(e){
   if(!current())return;
   // A local service can reject a session even when Windows reports no internet.
   // An explicit denial must take precedence over any cached identity.
   if(e instanceof Error&&['UNAUTHENTICATED','DEVICE_REVOKED'].includes(e.message)
      &&(!(e instanceof ApiError)||e.status===401)){
    await endRevokedSession(identity.current.actor?'原会话或设备授权已失效，请重新登录。':'');
   }else{
    const refused=e instanceof ApiError&&(e.status===401||e.status===403)||
      e instanceof Error&&['ACCESS_CHANGED','ACCESS_INVALID'].includes(e.message);
    if(coreWrites&&identity.current.actor&&refused&&!frozen.current){
       suspendSession(e instanceof Error&&e.message==='ACCESS_CHANGED'?'changed':'access');return;
    }
    if(coreWrites&&refused&&!identity.current.actor){
      // An unrecognized denial must not wipe local data or resurrect an
      // offline identity. Withdraw old notifications without signing in.
      const old=await readDeadline(rememberedActor(),5000).catch(()=>undefined);
      if(!current())return;
      void dismissAccountReminders(old).catch(()=>setSessionNotice('请核对先前账户的桌面通知。'));
    }
    const offline=!navigator.onLine&&(!coreWrites||e instanceof TypeError);
    // The local daily bundle has no device sync store. Cached display names
    // are not an offline grant, even after reopening a previously denied tab.
    // Keep the actual offline client available in device-sync builds.
    if(offline&&!coreWrites){
      const cached=await readDeadline(offlineIdentity(),5000).catch(()=>null);
      if(!current())return;
      if(cached){
        try{
          if(identity.current.actor&&identity.current.actor!==cached.user.id)throw Error('ACCESS_CHANGED');
          applyIdentity(cached.user,cached.spaces);setOpeningIssue(undefined);setLoading(false);return;
        }catch{/* An incomplete cache cannot establish a workspace. */}
      }
    }
    if(coreWrites&&(!identity.current.actor||frozen.current))setOpeningIssue(offline?'offline':accessProblem(e));
    else if(!coreWrites)setError(message(e));
    else if(!verified)setError(offline?'本机连接已中断，现有输入仍保留。':'暂时无法核验账户，请检查本机服务。');
   }
   setLoading(false);
  }
 }
 useEffect(()=>{void initializeNative();void refresh();const login=(event:Event)=>{
    // A token exchange starts a new session even for the same account. An
    // ordinary identity refresh, in contrast, must keep unsaved input.
    if(event instanceof CustomEvent&&event.detail?.replaced===true)suspendSession('changed',false);
    void refresh();
  };
  const changing=()=>suspendSession('changed',false);
  window.addEventListener('mwb-native-changing',changing);
  window.addEventListener('mwb-native-authenticated',login);
  return ()=>{
    window.removeEventListener('mwb-native-changing',changing);
    window.removeEventListener('mwb-native-authenticated',login);
  };
 },[]);
 useEffect(()=>{if(route==='/tasks'||today)requestSync();},[route,today]);
 useEffect(()=>{if(!user){stopSync();return;}void startSync(user.id,spaces.map(s=>s.id),rawApi,readOnlyView).catch(e=>setError(message(e)));},[user?.id,authorizationEpoch]);
 useEffect(()=>{const updated=()=>setRevision(v=>v+1);const opened=()=>navigate('/sync');window.addEventListener('mwb-data-synced',updated);window.addEventListener('mwb-native-open-reminder',opened);return()=>{window.removeEventListener('mwb-data-synced',updated);window.removeEventListener('mwb-native-open-reminder',opened);};});
 useEffect(()=>{const revoked=()=>{void endRevokedSession('原会话或设备授权已失效，请重新登录。');};window.addEventListener('mwb-device-revoked',revoked);return()=>window.removeEventListener('mwb-device-revoked',revoked);},[]);
 useEffect(()=>{const media=matchMedia(board?'(max-width:1023px)':'(max-width:1199px)'),changed=()=>{setNarrow(media.matches);setSidebar(false);};changed();media.addEventListener('change',changed);return()=>media.removeEventListener('change',changed);},[board]);
 const sidebarOpener=useRef<HTMLButtonElement|null>(null);
 function openSidebar(button:HTMLButtonElement){
    sidebarOpener.current=button;setSidebar(true);
 }
 React.useLayoutEffect(()=>{
    if(narrow&&sidebar){document.querySelector<HTMLElement>('.mobile-close')?.focus();return;}
    const opener=sidebarOpener.current;
    sidebarOpener.current=null;
    if(narrow&&opener?.isConnected&&!document.querySelector('dialog[open]'))opener.focus({preventScroll:true});
 },[narrow,sidebar]);
 useEffect(()=>{
  // The daily board joins the identity check and its reads in one ordered operation.
  if(board&&user)return;
  const focus=()=>{void refresh();if(!coreWrites)setRevision(v=>v+1);};
  const online=()=>{void refresh();if(!coreWrites||!notesPage)setRevision(v=>v+1);};
  window.addEventListener('focus',focus);window.addEventListener('online',online);
  return()=>{window.removeEventListener('focus',focus);window.removeEventListener('online',online);};
 },[board,user?.id,notesPage]);
 function url(next?:string){const params=new URLSearchParams({q:today?'':query,sort:today?'updated':sort,filter:today?'all':filter,state:trash?'trash':'active',limit:today?'6':'30'});if(scope)params.set('space',scope);if(next)params.set('cursor',next);return '/api/v1/notes?'+params;}
 const noteScopeReady=!linkedSpace||!deniedRoute&&scope===linkedSpace;
 const pageState=useRef<BookPage|null>(null);
 const [listIssue,listError]=useState('');
 const [visibleKey,showPage]=useState('');
 const bookKey=JSON.stringify([user?.id,authorizationEpoch,route,scope,query,sort,filter]);
 const bookReady=(today||notesPage)&&noteScopeReady;
 const shown=bookReady&&visibleKey===bookKey;
 const bookRun=useRef(0),recentRun=useRef(0);
 const offscreen=useRef(false);
 React.useLayoutEffect(()=>{
   // A shared item can disappear without a role or account change. Discard
   // in-flight reads before the next check, keeping the expected page depth.
   const pause=()=>{
    request.current++;recentRun.current++;opening.current++;setRecent([]);setRecentBusy(false);
    if(pageState.current?.items.some(n=>n.created_by!==user?.id))showPage('');
    setBusy(false);
   };
   const stop=()=>{
    offscreen.current=true;bookRun.current++;pause();cancelConfirmation();
   };
   const revisit=()=>{
    if(!coreWrites||!bookReady||!sameActor()||offscreen.current||actionLock.current)return;
    pause();setRevision(v=>v+1);
   };
   const resume=()=>{
    if(!offscreen.current)return;
    offscreen.current=false;revisit();
   };
   window.addEventListener('pagehide',stop);window.addEventListener('pageshow',resume);
   window.addEventListener('online',revisit);window.addEventListener('focus',revisit);
   return()=>{
    window.removeEventListener('pagehide',stop);window.removeEventListener('pageshow',resume);
    window.removeEventListener('online',revisit);window.removeEventListener('focus',revisit);
   };
 },[bookReady,user?.id,authorizationEpoch]);
 React.useLayoutEffect(()=>{
    cancelConfirmation();setSearching(false);setBulk(false);
    setUndo(null);setSavedNote(null);setFeedback('');
 },[route,scope]);
 const [writingMessage,writeNotice]=useState('');
 const [searching,setSearching]=useState(false);
 const sameChoice=(n:LifecycleNote,x:LifecycleNote)=>x.id===n.id&&x.workspace_id===n.workspace_id&&
    x.row_version===n.row_version&&x.created_by===user?.id&&x.visibility===n.visibility&&x.title===n.title&&x.content===n.content;
 const bookScope={owner:user?.id??'',space:scope,spaces,filter:today?'all':filter};
 const emptySelection=()=>setSelected(new Set());
 function resetList(){
    pageState.current=null;setNotes([]);setCursor(null);emptySelection();
 }
 function hideNotebook(){
   if(!sameActor())return;
   request.current++;bookRun.current++;opening.current++;recentRun.current++;
   resetList();showPage('');setRecent([]);setRecentBusy(false);cancelConfirmation();
   setSavedNote(null);setUndo(null);setFeedback('');setBusy(false);
   listError('备忘访问权限有变化，请重新核对。');
 }
 async function load(next?:string,retain=false){
   if(!bookReady||!user||searching||!sameActor())return;
   // A continuation cannot validate earlier pages after a failed refresh.
   if(next&&(busy||listIssue||actionBusy||pinning))return;
   if(coreWrites&&(actionLock.current||offscreen.current)){setBusy(false);return;}
   const id=++request.current;
   const current=()=>id===request.current&&sameActor();
   const trigger=next?followPage.current:null;
   const prior=next?pageState.current:undefined;
   const active=coreWrites&&notesPage;
   let denied=false;
   const clear=()=>{
     if(!current())return;
     denied=true;hideNotebook();editor.current?.revoke();
   };
   setBusy(true);
   try{
     if(next&&(!shown||next!==cursor||prior?.next_cursor!==next))throw new NoteProblem();
     const fetchPage=(token?:string)=>api<Page>(url(token),'GET',undefined,undefined,12000,active?clear:undefined);
     const target=retain?pageState.current?.items.length??0:0;
     let page:BookPage|null;
     if(active)page=await collectPages(fetchPage,bookScope,()=>current()&&!denied,prior??undefined,target);
     else{
       // Other clients can have a single local offline page with a different shape.
       const result=await fetchPage(next);
       const rows=prior?.items.slice()??[],ids=new Set(rows.map(r=>r.id)),seen=new Set(prior?.seen);
       let part=result;
       while(current()){
         const size=rows.length;
         for(const n of part.items)if(!ids.has(n.id)){ids.add(n.id);rows.push(n);}
         if(!part.next_cursor)break;
         if(seen.has(part.next_cursor)||size===rows.length)throw new NoteProblem();
         seen.add(part.next_cursor);
         if(rows.length>=target)break;
         part=await fetchPage(part.next_cursor);
       }
       page={items:rows,next_cursor:part.next_cursor,seen};
     }
     if(!page||!current()||denied)return;
     const rows=page.items;
     if(!trash&&confirmation&&confirmation.some(n=>!rows.some(x=>sameChoice(n,x)))){
       cancelConfirmation();writeNotice('待操作的备忘有变化，请重新核对。');
     }
     if(!next&&selected.size){
       const chosen=notes.filter(n=>selected.has(n.id));
       if(chosen.length!==selected.size||chosen.some(n=>!rows.some(x=>sameChoice(n,x)))){
         emptySelection();writeNotice('勾选的备忘有变化，请重新选择。');
       }
     }
     listError('');pageState.current=page;showPage(bookKey);setNotes(rows);setCursor(page.next_cursor);
     if(next){
       const added=rows[prior?.items.length??0];
       if(added)requestAnimationFrame(()=>{
         if(!current()||!trigger)return;
         const button=document.querySelector<HTMLButtonElement>('.notes-section [data-record-id="'+CSS.escape(added.id)+'"] .note-open');
         if(button&&(document.activeElement===document.body||document.activeElement===trigger)){
           button.focus({preventScroll:true});button.scrollIntoView({block:'nearest'});
         }
       });
     }
   }catch(cause){
     if(!current()||denied)return;
     if(cause instanceof ApiError&&[401,403].includes(cause.status))clear();
     else{
       // A transient failed refresh invalidates an open confirmation too.
       // Reuse the page depth on retry and check every selection again.
       if(!trash||cause instanceof NoteProblem)cancelConfirmation();
       if(cause instanceof NoteProblem)resetList();
       listError(cause instanceof NoteProblem?cause.message:'暂时无法读取备忘，请稍后重试。');
     }
   }finally{if(current())setBusy(false);}
 }
 const followPage=useRef<HTMLButtonElement|null>(null);
 const appliedRevision=useRef(0);
 React.useLayoutEffect(()=>{
    bookRun.current++;
    if(!user||!bookReady){setBusy(false);return;}
    resetList();showPage('');listError('');writeNotice('');setBusy(!searching);
    appliedRevision.current=revision;
    const planned=request.current;
    const timer=searching?undefined:setTimeout(()=>{if(planned===request.current)void load();},query?180:0);
    return()=>{clearTimeout(timer);request.current++;bookRun.current++;};
 },[bookKey,bookReady,searching]);
 useEffect(()=>{
   if(user&&revision!==appliedRevision.current&&bookReady&&!busy&&!searching&&!actionBusy){
    appliedRevision.current=revision;void load(undefined,true);
   }
 },[revision,busy,searching,bookReady,actionBusy]);
 // In daily mode only the notes rail displays recent visits. Its GET is
 // deliberately read-only, so opening a note does not change this list.
 const showRecent=noteScopeReady&&(coreWrites?notesPage:!board);
 useEffect(()=>{
  setRecent([]);setRecentError('');
  if(!user||!showRecent||coreWrites&&(offscreen.current||actionLock.current)){setRecentBusy(false);return;}
  let active=true;
  const ticket=++recentRun.current;
  const here=()=>active&&sameActor()&&ticket===recentRun.current;
  const authorized=new Set(spaces.map(s=>s.id));
  setRecentBusy(true);
  void api<{items:LifecycleNote[]}>('/api/v1/notes/recent?limit=3'+(scope?'&space='+scope:''),'GET',undefined,undefined,10000,
    coreWrites?()=>{if(here()){hideNotebook();editor.current?.revoke();}}:undefined)
    .then(r=>{
     if(!here())return;
     if(!Array.isArray(r?.items))throw Error('暂时无法核对最近打开的备忘。');
     setRecent(coreWrites?checkedNotes(r.items,{...bookScope,filter:'all'},3):r.items.filter(n=>n&&authorized.has(n.workspace_id)&&(!scope||n.workspace_id===scope)));
    })
    .catch(()=>{if(here())setRecentError('暂时无法核对最近打开的备忘。');})
    .finally(()=>{if(here())setRecentBusy(false);});
  return()=>{active=false;};
 },[showRecent,scope,user?.id,authorizationEpoch,recentRevision,revision]);
 const leave=(action:()=>void)=>{
   const p03Next=()=>p03Workbench.current?p03Workbench.current.leave(action):action();
   const next=()=>actionWorkbench.current?actionWorkbench.current.leave(p03Next):p03Next();
   const exit=()=>editing&&editor.current?editor.current.leave(next):next();
   if(reviewLeave.current)reviewLeave.current(exit);else exit();
 };
 const navigate=(to:string,push=true,target:WorkbenchSearchTarget|null=null,command?:UmiCommand)=>leave(()=>{
  if(target&&(!sameActor()||!spaces.some(space=>space.id===target.workspace_id)))return;
  setEditing(null);setRoute(to);setWeeklyReview(false);setSearchTarget(target);setUmiCommand(command);setSearch(false);
  if(target)setScope(target.workspace_id);
  else if(to==='/professional'){const gov=spaces.find(s=>s.type==='GOVERNANCE');if(gov)setScope(gov.id);}
  if(to==='/professional')setP03Target(target?.surface==='specialty'?target.kind:'');
  setSidebar(false);setQuery('');setFilter('all');cancelConfirmation();setBulk(false);emptySelection();setRailOpen(false);
  if(push)history.pushState({},'',to);scrollTo(0,0);
 });
 function runCommand(command:PaletteCommand){
  if(!sameActor())return;
  if(command.kind==='station'){
   setSearch(false);
   sourceLaunch.launch('/api/umi/stations/'+command.id,command.label);
  }else if(command.kind==='page'){
   navigate(command.path);
  }
  else navigate('/umi',true,null,{...command});
 }
 function openSearchResult(target:WorkbenchSearchTarget){
  const to=target.surface==='knowledge'?'/knowledge':target.surface==='note'?'/notes':
    target.surface==='specialty'?'/professional':target.kind==='PROJECT'?'/projects':target.kind==='WAITING'?'/waiting':'/tasks';
  navigate(to,true,target);
 }
 function changeScope(space:string){setSearchTarget(null);setScope(space);}
 useEffect(()=>{const pop=()=>{const target=initialRoute();history.replaceState({},'',route);leave(()=>{setEditing(null);setRoute(target);setSearchTarget(null);setUmiCommand(undefined);setWeeklyReview(false);setQuery('');cancelConfirmation();setBulk(false);emptySelection();history.replaceState({},'',target);});};window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);});
 useEffect(()=>{const id=route==='/professional'?spaces.find(s=>s.type==='GOVERNANCE')?.id:route.match(/^\/workspaces\/([^/]+)\/notes$/)?.[1];if(id&&spaces.some(s=>s.id===id))setScope(id);},[route,spaces]);
 useEffect(()=>{if(!retained&&!pendingCapture)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[retained,pendingCapture]);
 useEffect(()=>{if(!undo)return;const timer=setTimeout(()=>setUndo(null),8000);return()=>clearTimeout(timer);},[undo]);
 function startNote(resumeDraft:boolean){
  leave(()=>{
   opening.current++;listPosition.current=scrollY;setRailOpen(false);
   const fresh:Draft={space:scope||lastSpace||(board?spaces[0]?.id:'')||'',title:'',content:'',visibility:'OWNER_ONLY'};
   // A leave dialog may have just retained a different note. Only consume
   // the exact draft the user asked to resume, and remount even on the same ID.
   if(resumeDraft&&retained){
    setEditing({...retained,session:opening.current});
    setRetained(null);
   }else setEditing({note:null,draft:fresh,session:opening.current});
  });
 }
 const newNote=()=>startNote(true);
 const quick=()=>leave(()=>{opening.current++;setRailOpen(false);setEditing(null);if(coreWrites)actionWorkbench.current?.globalQuick();else actionWorkbench.current?.quick();});
 const savedFromWorkbench=(space?:string)=>{
  if(!sameActor())return;
  if(space)setLastSpace(space);
  setActionToday(null);setRevision(v=>v+1);setRecentRevision(v=>v+1);
 };
 const pinOperation=useRef({signature:'',key:'',busy:false});
 const [pinning,setPinning]=useState(false);
 async function toggleNotePin(note:LifecycleNote){
   if(!coreWrites||pinOperation.current.busy||actionLock.current||!user||!sameActor()||!shown||busy||
     note.created_by!==user.id||editing?.note?.id===note.id||note.trashed_at||!notes.includes(note))return;
   const pinned=!isPinnedNote(note.title);
   let title:string;
   try{title=explicitTitle(note.title,pinned);}
   catch(e){writeNotice(message(e));return;}
   const signature=JSON.stringify([user.id,note.workspace_id,note.id,note.row_version,pinned]);
   if(pinOperation.current.signature!==signature)pinOperation.current={signature,key:crypto.randomUUID(),busy:false};
   const run=pinOperation.current,generation=bookRun.current;
   const current=()=>pinOperation.current===run&&sameActor()&&generation===bookRun.current;
   const guard=()=>{if(!current())throw Error('ACCESS_CHANGED');};
   run.busy=true;setPinning(true);setFeedback('');writeNotice('');setUndo(null);setSavedNote(null);
   try{
     const result=await rawApi<Note>('/api/v1/workspaces/'+note.workspace_id+'/records/'+note.id,'PATCH',
       {title,content:note.content,visibility:note.visibility,base_version:note.row_version},run.key,{},guard,14000,
       ()=>{if(current())hideNotebook();});
     if(!current())return;
     if(!saveReceipt(result,note,user.id,note.workspace_id,title,note.content,note.visibility))throw Error('RECEIPT');
     setLastSpace(note.workspace_id);setFeedback(pinned?'备忘已置顶':'已取消置顶');
   }catch(e){
     if(current())writeNotice(e instanceof ApiError&&e.status===409?'备忘已更新，请核对内容后再置顶。':'置顶结果待核对，请刷新后确认。');
   }finally{
     if(pinOperation.current===run){run.busy=false;setPinning(false);}
     if(current())setRevision(v=>v+1);
   }
 }
 const openTask=(id:string,finishSeries=false)=>leave(()=>{opening.current++;setEditing(null);setRailOpen(false);actionWorkbench.current?.open(id,finishSeries);});
 const draftTaskFromNote=(note:NoteTaskSource)=>{
  if(!sameActor()||!spaces.some(s=>s.id===note.workspace_id))return;
  opening.current++;setEditing(null);setRailOpen(false);actionWorkbench.current?.draftTaskFromNote({...note,title:noteTitle(note.title)});
 };
 const open=(note:LifecycleNote)=>{
  if(coreWrites&&(actionLock.current||pinOperation.current.busy))return;
  if(editing?.note?.id===note.id){opening.current++;return;}
  leave(()=>{
   if(!sameActor()||!spaces.some(s=>s.id===note.workspace_id)||notesPage&&scope&&scope!==note.workspace_id)return;
   // Leave has settled. Do not leave an editable A under a pending read of B.
   setEditing(null);
   const sequence=++opening.current;
   const generation=bookRun.current;
   const pending=()=>sequence===opening.current&&sameActor()&&generation===bookRun.current;
   listPosition.current=scrollY;setRailOpen(false);
   void (async()=>{
    try{
     const url='/api/v1/workspaces/'+note.workspace_id+'/records/'+note.id;
     const fresh=await api<LifecycleNote>(url+(note.trashed_at?'?state=trash':''),'GET',undefined,undefined,9000,coreWrites?()=>{
       if(pending()){hideNotebook();setError('该备忘已不可用。');}
     }:undefined);
     if(!pending())return;
     if(coreWrites&&(!isNote(fresh)||(fresh.visibility==='OWNER_ONLY'||!!fresh.trashed_at)&&fresh.created_by!==user?.id||
            fresh.trashed_at!=null&&!instant(fresh.trashed_at)||fresh.row_version<note.row_version)||
         fresh?.id!==note.id||fresh.workspace_id!==note.workspace_id||
         !!fresh.trashed_at!==!!note.trashed_at)throw Error('NOT_FOUND');
     setEditing({note:fresh,draft:draftOf(fresh)});
     if(!coreWrites&&!fresh.trashed_at){
      await api(url+'/open','POST');
      if(pending())setRecentRevision(v=>v+1);
     }
    }catch(e){
     if(!pending())return;
     setError(coreWrites?'未能打开备忘，请核对访问权限后重试。':message(e));setRecent(old=>old.filter(n=>n.id!==note.id));
     if(e instanceof Error&&['NOT_FOUND','UNAUTHENTICATED','FORBIDDEN'].includes(e.message)||e instanceof ApiError&&[401,403,404].includes(e.status)){
      hideNotebook();
     }
    }
   })();
  });
 };
 useEffect(()=>{opening.current++;},[scope,route,user?.id]);
 useEffect(()=>{
  if(!user||!searchTarget||searchTarget.workspace_id!==scope||!sameActor())return;
  if(searchTarget.surface==='note'&&notesPage){setSearchTarget(null);open(searchTarget.note);}
  else if(searchTarget.surface==='action'&&['/tasks','/projects','/waiting'].includes(route)){
   setSearchTarget(null);actionWorkbench.current?.open(searchTarget.id);
  }else if(searchTarget.surface==='specialty'&&route==='/professional'){
   setSearchTarget(null);p03Workbench.current?.open(searchTarget.id);
  }
 },[searchTarget,scope,route,user?.id,authorizationEpoch]);
 const closeEditor=()=>{opening.current++;setEditing(null);requestAnimationFrame(()=>scrollTo(0,listPosition.current));};
 const openSearch=()=>leave(()=>{opening.current++;setEditing(null);setSidebar(false);setSearch(true);});
 const openSettings=()=>leave(()=>{opening.current++;setEditing(null);setSettings(true);setSidebar(false);});
 useEffect(()=>{
  const key=(event:KeyboardEvent)=>{
   if(!user||event.isComposing||event.keyCode===229)return;
   const dialog=(event.target instanceof Element?event.target.closest('dialog[open]'):null)??document.querySelector('dialog[open]');
   if((event.ctrlKey||event.metaKey)&&!event.altKey&&event.key.toLowerCase()==='k'){
    if(dialog&&!dialog.matches('.mwb-cmdk,.umi-drawer'))return;
    event.preventDefault();
    if(search){document.querySelector<HTMLElement>('.mwb-cmdk [role="combobox"]')?.focus();return;}
    openSearch();
    return;
   }
   const target=event.target;
   if(!(target instanceof Element))return;
   if(notesPage&&!dialog&&!editing&&!sidebar&&!railOpen&&!actionDetail&&!p03Detail&&event.key==='/'&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&
    !target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="dialog"],.row-more')){
     const input=document.querySelector<HTMLInputElement>('.nb-search input:not(:disabled)');
     if(input){event.preventDefault();input.focus();input.select();}
     return;
   }
   if(!dialog&&!editing&&!actionDetail&&!p03Detail&&event.key.toLowerCase()==='n'&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&!target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')){
    event.preventDefault();quick();
   }
  };
  window.addEventListener('keydown',key);
  return()=>window.removeEventListener('keydown',key);
 });
 function cancelConfirmation(){
  sharingRequest.current++;setConfirmation(null);setSharingBusy(false);setSharingCounts({});
 }
 function resetNotebook(){
  bookRun.current++;recentRun.current++;
  noteKeys.current=new Map();pinOperation.current={signature:'',key:'',busy:false};
  actionLock.current=false;setActionBusy(false);setPinning(false);setSearching(false);
  cancelConfirmation();setBulk(false);resetList();setError('');setQuery('');setCursor(null);setRecent([]);setRecentBusy(false);
 }
 function acceptTargets(items:LifecycleNote[],restore:boolean){
  return sameActor()&&items.length>0&&items.length<=50&&new Set(items.map(n=>n.id.toLowerCase())).size===items.length&&
   items.every(n=>isNote(n)&&n.created_by===user?.id&&spaces.some(s=>s.id===n.workspace_id)&&
    (!notesPage||!scope||scope===n.workspace_id)&&
    (restore?instant(n.trashed_at):n.trashed_at==null));
 }
 function staleList(restore:boolean){
  return (notesPage||today)&&!restore&&(!shown||busy||searching||!!listIssue||offscreen.current);
 }
 async function moveNotes(items:LifecycleNote[],restore:boolean){
  if(actionLock.current||pinOperation.current.busy||!sameActor())return;
  if(staleList(restore)){cancelConfirmation();return;}
  if(!acceptTargets(items,restore)||!restore&&items.some(n=>n.visibility==='WORKSPACE_MEMBERS'&&sharingCounts[n.id]===undefined)){
   cancelConfirmation();setError('选择的备忘暂时无法核对，请重试。');return;
  }
  const keys=noteKeys.current,generation=bookRun.current;
  const same=()=>sameActor()&&keys===noteKeys.current;
  const current=()=>same()&&generation===bookRun.current;
  const guard=()=>{if(!current())throw Error('ACCESS_CHANGED');};
  let done=0,sent=0,last:LifecycleNote|null=null;
  actionLock.current=true;setActionBusy(true);setError('');setFeedback('');setSavedNote(null);setUndo(null);
  opening.current++;request.current++;recentRun.current++;setBusy(false);setRecentBusy(false);
  try{
   for(const n of items){
    guard();
    const signature=[restore,n.workspace_id,n.id,n.row_version].join('/');
    const key=keys.get(signature)??crypto.randomUUID();
    keys.set(signature,key);
    const result=await rawApi<LifecycleNote>('/api/v1/workspaces/'+n.workspace_id+'/records/'+n.id+(restore?'/restore':'/trash'),
     'POST',{base_version:n.row_version},key,{},()=>{guard();sent=done+1;},14000,()=>{});
    guard();
    if(!lifeReceipt(result,n,restore))throw Error('RECEIPT');
    keys.delete(signature);done++;last=result;
   }
   if(!current())return;
   setFeedback(done+' 条备忘'+(restore?'已恢复为仅自己可见':'已移至回收站'));
   if(items.length===1&&!restore)setUndo(last);
  }catch(e){
   if(!same())return;
   const issue=e instanceof ApiError&&e.status===409?'备忘版本有变化':e instanceof ApiError&&[403,404].includes(e.status)?'请核对访问权限':'结果待核对';
   setError('操作已停止。已确认 '+done+' 条，待核对 '+(sent-done)+' 条，未执行 '+(items.length-sent)+' 条。'+issue+'。');
  }finally{
   if(same()){
    actionLock.current=false;setBusy(false);setActionBusy(false);cancelConfirmation();
    setBulk(false);resetList();setRecent([]);setRevision(v=>v+1);setRecentRevision(v=>v+1);
    if(current()&&editing?.note&&items.some(n=>n.id===editing.note?.id))setEditing(old=>old===editing?null:old);
   }
  }
 }
 async function lifecycle(items:LifecycleNote[],restore=trash){
  if(coreWrites)return moveNotes(items,restore);
  if(actionLock.current||!sameActor())return;
  if(staleList(restore)){cancelConfirmation();return;}
  const viewGeneration=request.current,keys=noteKeys.current;
  const current=()=>sameActor()&&keys===noteKeys.current;
  actionLock.current=true;setActionBusy(true);setError('');
  const input={action:restore?'restore':'trash',items:items.map(n=>({id:n.id,workspace_id:n.workspace_id,base_version:n.row_version}))},signature=JSON.stringify(input);
  if(operation.current.signature!==signature)operation.current={signature,key:crypto.randomUUID()};
  try{
   const result=await api<{results:{id:string;status:string;record?:LifecycleNote;error?:string}[]}>('/api/v1/notes/batch','POST',input,operation.current.key);if(!current())return;const ok=result.results.filter(r=>r.status==='SUCCESS'),failed=result.results.filter(r=>r.status!=='SUCCESS');
   setSavedNote(null);setFeedback(ok.length?`${ok.length} 条${coreWrites?'备忘':'笔记'}${restore?(coreWrites?'已恢复':'已恢复为仅自己'):'已移至回收站'}`:'');setRecentRevision(v=>v+1);setRevision(v=>v+1);if(failed.length)setError(failed.map(r=>`${items.find(n=>n.id===r.id)?.title}：${message(new Error(r.error))}`).join('；'));
   setNotes(old=>old.filter(n=>!ok.some(r=>r.id===n.id)));setSelected(new Set(failed.map(r=>r.id)));setConfirmation(null);if(editing?.note&&ok.some(r=>r.id===editing.note?.id))setEditing(null);
   setUndo(!restore&&items.length===1&&ok[0]?.record?ok[0].record:null);operation.current={signature:'',key:''};if(!board&&!failed.length&&viewGeneration===request.current){const fresh=await api<Page>(url());if(viewGeneration===request.current&&current()){setNotes(fresh.items);setCursor(fresh.next_cursor);}}
  }catch(e){if(current())setError(message(e));}finally{if(current()){actionLock.current=false;setActionBusy(false);}}
 }
 const requestAction=(items:LifecycleNote[])=>{
  if(!sameActor()||actionLock.current||pinOperation.current.busy)return;
  setError('');cancelConfirmation();
  if(staleList(trash)||coreWrites&&!acceptTargets(items,trash)){setError('无法核对备忘，请重新打开。');return;}
  const shared=trash?[]:items.filter(n=>n.visibility==='WORKSPACE_MEMBERS');
  if(!coreWrites&&items.length===1&&!shared.length&&!trash){void lifecycle(items);return;}
  setConfirmation(items);
  if(!shared.length)return;
  const sequence=sharingRequest.current;
  const current=()=>sameActor()&&sequence===sharingRequest.current;
  setSharingBusy(true);
  void Promise.all(shared.map(async n=>{
   const r=await api<{id:string;workspace_id:string;shared_member_count:number}>(
     '/api/v1/workspaces/'+n.workspace_id+'/records/'+n.id+'/sharing','GET',undefined,undefined,9000,
     coreWrites?()=>{if(current()){hideNotebook();editor.current?.revoke();}}:undefined);
   if(coreWrites&&(r?.id!==n.id||r.workspace_id!==n.workspace_id||!Number.isSafeInteger(r.shared_member_count)||r.shared_member_count<0))
     throw Error('SHARING');
   return [n.id,r.shared_member_count] as const;
  })).then(values=>{if(current())setSharingCounts(Object.fromEntries(values));})
   .catch(e=>{
    if(!current())return;
    if(coreWrites&&e instanceof ApiError&&[401,403,404].includes(e.status)){hideNotebook();editor.current?.revoke();return;}
    setError('无法核对共享人数，请取消后重试。');
   })
   .finally(()=>{if(current())setSharingBusy(false);});
 };
 const requestPurge=(items?:LifecycleNote[])=>leave(()=>{setPurgeScope({mode:items?(items.length===1?'single':'selected'):'scope',...(scope?{space:scope}:{}),...(query?{q:query}:{}),...(items?{ids:items.map(n=>n.id)}:{})});});
 useEffect(()=>{setPurgeScope(null);},[scope,query,route]);
 const action=(items:LifecycleNote[])=>leave(()=>requestAction(items));
 useEffect(()=>{let active=true;setTestApprovalEnabled(false);if(!readOnlyView&&user&&ownsSpace)void rawApi<{enabled:boolean}>('/api/v1/test-approval/capability').then(r=>{if(active)setTestApprovalEnabled(r.enabled);}).catch(()=>{});return()=>{active=false;};},[user?.id,ownsSpace]);
 if(!coreWrites&&user&&route==='/native-authorize')return <NativeAuthorize/>;
 if(loading)return coreWrites?<SessionStart/>:<main className="loading" role="status">正在打开你的工作台…</main>;
 if(coreWrites&&(openingIssue||frozen.current))return <SessionStart key="problem" problem={openingIssue??'access'}
   retry={()=>{setLoading(true);void refresh();}}/>;
 if(!user)return <>{sessionNotice&&<p className="session-notice" role="alert">{sessionNotice}</p>}<Login onLogin={()=>void refresh()}/></>;
 const dailyPage=coreWrites?dailyNavigation.find(([path])=>path===route):undefined;
 if(coreWrites&&!notesPage&&!trash&&route!=='/professional'&&!dailyPage){
  const title=route==='/today'?'今天暂未开放':route==='/calendar'?'日历暂未开放':'此页面只读';
  return <main className="loading"><h1>{title}</h1>{route==='/today'&&<p>{todayStatus}</p>}<button className="secondary" onClick={()=>navigate('/tasks')}>返回任务</button></main>;
 }
 if(deniedRoute)return <main className="loading"><h1>无权访问此页面</h1><p>只能打开当前账户已获授权的空间与功能。</p><button className="secondary" onClick={()=>navigate('/today')}>返回今天</button></main>;
 const specialtySpace=spaces.find(s=>s.id===scope),specialtyPage=route==='/professional';
 const title=route==='/umi'?'Umi 总控台':board?'今日':!coreWrites&&route==='/test-only-approval'?'TEST_ONLY 审批执行':specialtyPage?(specialtySpace?.type==='GOVERNANCE'?'专业工作':'选择可访问的空间'):today?'今天':trash?'回收站':notesPage?(coreWrites?'备忘':'笔记'):coreWrites?(route==='/sync'?'同步与提醒':dailyPage?.[1]||'工作台'):future?.name||'功能进度';
 const hour=Number(new Intl.DateTimeFormat('en-GB',{hour:'2-digit',hourCycle:'h23',timeZone:user.timezone}).format(new Date()));
 const greeting=hour<12?'早上好':hour<18?'下午好':'晚上好';
 const notesRail=route==='/knowledge'?<KnowledgeContext/>:<ContextRail route={route} selected={selected.size} scope={scope} spaces={spaces} recent={recent} timezone={user.timezone} loading={recentBusy} error={recentError} quick={quick} open={open} members={s=>{setRailOpen(false);setMemberSpace(s);}}/>;
 const rail=specialtyPage&&specialtySpace?.type==='GOVERNANCE'?<P03Rail space={specialtySpace} user={user} openAction={()=>navigate('/tasks')}/>:['/today','/inbox','/tasks','/calendar','/waiting','/projects'].includes(route)?<ActionRail tasks={bucket=>actionWorkbench.current?.tasks(bucket)} conflict={(date,id)=>actionWorkbench.current?.conflict(date,id)} focusConflicts={()=>actionWorkbench.current?.focusConflicts()} key={user.id+':'+authorizationEpoch} route={route} scope={scope} spaces={spaces} user={user} revision={revision} today={actionToday} context={actionContext} recent={recent} openNote={open} open={id=>actionWorkbench.current?.open(id)} quick={quick} members={s=>{setRailOpen(false);setMemberSpace(s);}}/>:notesRail;
 return <div data-page={route} className={'app-shell p011 r3 r4 r41 p02 '+(notesPage?'nb-page ':'')+(board||route==='/umi'?'today-shell ':'')+(editing?.note||actionDetail||p03Detail?'with-detail':'')}>
 <aside className={'sidebar '+(sidebar?'open':'')} aria-label="工作台导航" inert={narrow&&!sidebar} onKeyDown={e=>{if(!narrow||!sidebar)return;if(e.key==='Escape'){e.preventDefault();setSidebar(false);}if(e.key==='Tab'){const items=[...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),select')].filter(x=>x.getClientRects().length),first=items[0],last=items.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}}}>
 <div className="sidebar-fixed"><div className="sidebar-brand"><div className="brand-mark">m.</div><strong>Monad Workbench</strong><button className="mobile-close icon-button" aria-label="关闭导航" onClick={()=>setSidebar(false)}><Icon name="close"/></button></div>
 <label className="scope-switch">工作空间<select aria-label="空间范围" value={scope} onChange={e=>{const target=e.target.value;leave(()=>{changeScope(target);setEditing(null);setActionToday(null);setQuery('');setSelected(new Set());if(specialtyPage){const nextSpace=spaces.find(s=>s.id===target),nextRoute=coreWrites?'/tasks':nextSpace?.type==='GOVERNANCE'?'/professional':'/today';setRoute(nextRoute);history.pushState({},'',nextRoute);}if(route.startsWith('/workspaces/')){setRoute('/notes');history.replaceState({},'','/notes');}});}}><option value="">{coreWrites?'个人总览 · 全部空间':'个人总览 · 全部授权空间'}</option>{spaces.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label>
 <button className="search-trigger mwb-search-trigger" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" onClick={openSearch}><Icon name="search"/><span>搜索工作台</span><kbd>{/Mac|iPhone|iPad/.test(navigator.platform)?'⌘K':'Ctrl+K'}</kbd></button></div>
 <div className="sidebar-scroll"><nav aria-label="主要功能">{(coreWrites?dailyNavigation:[['/today','今天','sun'],['/inbox','收件箱','inbox'],['/tasks','任务','check'],['/calendar','日历','calendar'],['/waiting','等待','clock'],['/projects','项目','folder'],['/notes','笔记','note'],...(!dailyMode&&!readOnlyView?[['/knowledge','知识与学习','book']]:[])]).map(([path,label,icon])=><button key={path} aria-current={route===path?'page':undefined} className={route===path?'active':''} onClick={()=>navigate(path)}><Icon name={icon}/>{label}</button>)}{!coreWrites&&specialtySpace?.type==='GOVERNANCE'&&<button aria-current={route==='/professional'?'page':undefined} className={route==='/professional'?'active':''} onClick={()=>navigate('/professional')}><Icon name="folder"/>专业工作</button>}</nav></div>
 <div className="sidebar-bottom">{!coreWrites&&testApprovalEnabled&&<button onClick={()=>navigate('/test-only-approval')} className={route==='/test-only-approval'?'active':''}>TEST_ONLY 审批执行</button>}<button onClick={()=>navigate('/trash')} className={trash?'active':''}><Icon name="folder"/>回收站</button><button className="profile" onClick={openSettings}><span className="avatar">{user.name.slice(0,1)}</span><span><strong>{user.name}</strong><small>账户与设置</small></span><Icon name="settings"/></button></div></aside>
 {sidebar&&<button tabIndex={-1} className="scrim" aria-label="关闭导航遮罩" onClick={()=>setSidebar(false)}/>}
 <div className="main-shell" inert={narrow&&sidebar}><header className="topbar">
  <div className="breadcrumb" aria-label="当前位置"><button className="icon-button nav-toggle" aria-label="切换导航" aria-expanded={sidebar} onClick={e=>openSidebar(e.currentTarget)}><Icon name="menu"/></button><span className="location-scope">{scopeLabel}</span><span className="location-divider" aria-hidden="true">/</span><span className="location-page">{title}</span></div>
  <div className="top-actions">{coreWrites&&<button type="button" className="icon-button top-search" aria-label="搜索工作台" onClick={openSearch}><Icon name="search" size={19}/></button>}<SyncStatus open={()=>navigate('/sync')}/>{!board&&route!=='/umi'&&<button className={'rail-toggle secondary'+(coreWrites&&(route==='/sync'||route==='/knowledge')?' daily-rail-toggle':'')} aria-label="工作区侧栏" aria-haspopup="dialog" aria-expanded={railOpen} onClick={()=>setRailOpen(true)}><span><span className="toolbar-wide">工作区</span>侧栏</span></button>}
   <button className="primary quick-trigger" aria-label="快速记录" title={continueQuick?'继续本窗口的速记':'快速记录'} onClick={quick} disabled={!spaces.length}><Icon name="plus" size={17}/><span>{continueQuick?<><span className="toolbar-wide">继续</span>速记</>:<><span className="toolbar-wide">快速</span>记录</>}</span></button></div></header>
 <div className="workspace-layout"><main className="workspace-main">{!board&&route!=='/umi'&&<div className="page-heading"><div><h1>{today?`${greeting}，${user.name}`:title}</h1><p className="page-subtitle">{today&&<time>{new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',weekday:'long',timeZone:user.timezone}).format(new Date())}</time>}<span>{scopeLabel}</span></p>{trash&&<p className="trash-hint">{coreWrites?'误删的备忘、任务、日程、项目和文档可以恢复到原空间，也可以彻底删除。':'恢复回原空间，默认仅自己可见。'}</p>}</div>{notesPage&&<button className="primary" onClick={newNote}><Icon name="plus" size={17}/>{retained?'恢复未保存笔记':'新建笔记'}</button>}</div>}
 {feedback&&<div className="save-feedback" data-note-undo={undo?true:undefined} role="status"><Icon name="check"/><span>{feedback}</span>{savedNote&&(!scope||scope===savedNote.workspace_id)&&<button className="text-button" onClick={()=>open(savedNote)}>打开笔记</button>}{undo&&<button disabled={actionBusy||pinning} className="text-button" onClick={()=>void lifecycle([undo],true)}>撤销</button>}<button className="icon-button" aria-label="关闭提示" onClick={()=>setFeedback('')}><Icon name="close"/></button></div>}
 <RuntimeStatus/>
 {coreWrites&&!nativeAndroid()&&<DesktopReminders key={user.id+':reminders:'+authorizationEpoch} actor={user.id} timezone={user.timezone||'Asia/Shanghai'} showPermissionPrompt={route==='/sync'}
   systemNotifications={!/Android|iPad|iPhone|Mobile/i.test(navigator.userAgent)&&!(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)}/>}
 {error&&!confirmation&&<div className="error-banner" role="alert">{error}<button onClick={()=>{setError('');requestSync();if(bookReady)void load();}}>{bookReady?'重试列表':'关闭提示'}</button></div>}
 {purgeIssue&&<div className="purge-incomplete" role="alert"><span>{purgeIssue}</span><button className="icon-button" aria-label="关闭未完成提示" onClick={()=>setPurgeIssue('')}><Icon name="close"/></button></div>}
 <ActionWorkbench captureBook={captureBook} key={user.id+':'+authorizationEpoch} ref={actionWorkbench} sameActor={sameActor} navigate={navigate} route={board?'/daily-today':route} scope={scope} spaces={spaces} user={user} revision={revision} lastSpace={lastSpace} openNote={open} openSpecialty={id=>p03Workbench.current?.open(id)} openSpecialtyList={(kind,space)=>leave(()=>{setScope(space);setP03Target(kind);setRoute('/professional');history.pushState({},'','/professional');scrollTo(0,0);})} changed={savedFromWorkbench} editingChanged={setActionDetail} countsChanged={setActionToday} purgeIncomplete={setPurgeIssue} contextChanged={setActionContext}/>
 <P03Workbench key={user.id+':p03:'+authorizationEpoch} ref={p03Workbench} sameActor={sameActor} route={route} scope={scope} requestedKind={p03Target} spaces={spaces} user={user} revision={revision} editingChanged={setP03Detail} changed={()=>{setRevision(v=>v+1);setRecentRevision(v=>v+1);}} openAction={id=>actionWorkbench.current?.open(id)}/>
 {route==='/umi'&&<UmiPanel searching={search} key={user.id} navigate={navigate} command={umiCommand}
   onCommandHandled={done=>setUmiCommand(pending=>pending===done?undefined:pending)} userName={user.name} greeting={greeting}/>}
 {board&&<UmiWatchStrip navigate={navigate}/>}
 {board&&<DailyTodayBoard captureBook={captureBook} rejectCaptures={()=>{
     if(sameActor()&&notebook.current===captureBook){
      // A profile request issued before this refusal cannot restore access.
      identity.current.refresh++;
      todayAccess.current={failed:true};
      clearCaptures();
      invalidateCaptures(v=>v+1);
     }
    }} key={user.id+':'+authorizationEpoch+':'+scope} user={user} spaces={spaces} scope={scope} space={scope||lastSpace||spaces[0]?.id||''} revision={revision} noteRevision={recentRevision} greeting={greeting}
   openNote={open} newNote={()=>startNote(false)} allNotes={()=>navigate('/notes')}
   allProjects={()=>navigate('/projects')} openProject={id=>actionWorkbench.current?.open(id)}
   openTask={openTask} openWeeklyReview={()=>leave(()=>{setEditing(null);setRailOpen(false);setWeeklyReview(true);})}
   verify={verifyToday} sameActor={sameActor} saved={savedFromWorkbench} reportError={setError}/>}
 {board&&weeklyReview&&<WeeklyReview key={user.id+':review:'+authorizationEpoch+':'+scope} user={user} spaces={spaces} scope={scope} leaveRef={reviewLeave} zoneNow={()=>businessZone.current} verify={verifyToday} revision={revision} sameActor={sameActor} close={()=>setWeeklyReview(false)} openTask={openTask} openNote={open} draftTaskFromNote={draftTaskFromNote} saved={savedFromWorkbench}/>}
 {(today||notesPage)?<section className="notes-section">
 {today?<div className="today-toolbar"><div className="list-heading">
 <h2>最近笔记</h2><button className="text-button note-create" onClick={newNote}>{retained?'恢复未保存笔记':'新建笔记'}</button>
 <span className="count today-count">{busy?'读取中':'已显示 '+notes.length+' 条'}</span>
 <button className="text-button" onClick={()=>navigate('/notes')}>查看全部笔记</button>
 </div></div>:<NotebookToolbar query={query} sort={sort} filter={filter} count={shown?notes.length:0} hasMore={shown&&!!cursor} scope={scope}
    busy={busy||searching} bulk={bulk} selected={selected} fault={!!listIssue}
    actor={user.id} spaces={spaces} timezone={user.timezone} notes={shown?notes:[]}
    remove={id=>setSelected(old=>{if(!old.has(id))return old;const next=new Set(old);next.delete(id);return next;})}
    locked={actionBusy||pinning} setQuery={setQuery} setSort={setSort} setFilter={setFilter} composing={setSearching}
    toggle={()=>{setBulk(!bulk);emptySelection();}}
    move={()=>{if(!shown||!selected.size||busy||actionBusy||pinning||listIssue)return;
     const targets=notes.filter(n=>selected.has(n.id));
     if(targets.length===selected.size)action(targets);
    }}/>}
 {listIssue&&<div className="book-issue" role="alert">{listIssue}<button type="button" disabled={busy} onClick={()=>void load(undefined,true)}>重新读取</button></div>}
 {writingMessage&&<div className="book-issue" role="alert">{writingMessage}<button type="button" onClick={()=>writeNotice('')}>知道了</button></div>}
 {shown&&notes.length?<NoteList pin={toggleNotePin} query={today?"":query} locked={busy||pinning||actionBusy||!!listIssue} notes={notes} spaces={spaces} scope={scope} actor={user.id} selectedId={editing?.note?.id} timezone={user.timezone} trash={trash} bulk={bulk} selected={selected} toggle={id=>setSelected(old=>{const next=new Set(old);if(next.has(id))next.delete(id);else if(next.size<50)next.add(id);return next;})} open={open} action={action} purge={n=>requestPurge([n])}/>:busy?<p className="notes-loading" role="status">{coreWrites?'正在读取备忘…':'正在读取有权查看的笔记…'}</p>:!error&&!listIssue&&!searching&&shown&&<div className="empty-notes"><Icon name="note" size={32}/><h3>{query||filter!=='all'?'没有匹配的笔记':trash?'回收站是空的':'从一条小笔记开始'}</h3><p>{query||filter!=='all'?(coreWrites?'已搜索当前范围。':'已搜索当前授权范围的完整记录。'):trash?'移入回收站的笔记可以在这里恢复。':'写下一行，稍后再整理。'}</p>{!trash&&!query&&filter==='all'&&<button className="secondary" onClick={newNote} disabled={!spaces.length}>记录第一条笔记</button>}</div>}
 {!today&&shown&&cursor&&<button ref={followPage} className="secondary load-more" disabled={busy||actionBusy||pinning||!!listIssue} onClick={()=>void load(cursor)}>{busy?'读取中…':'加载更多笔记'}</button>}</section>:route==='/knowledge'?<Knowledge onOpen={openSearchResult} onScopeChange={changeScope} target={searchTarget?.surface==='knowledge'&&searchTarget.workspace_id===scope?searchTarget:null} key={user.id+':knowledge:'+authorizationEpoch} revision={revision} spaces={spaces} scope={scope} actor={user.id}/>:!coreWrites&&route==='/test-only-approval'?<TestApproval key={user.id} actor={user.id}/>:route==='/sync'?<SyncView key={user.id+':sync:'+authorizationEpoch} spaces={spaces} timezone={user.timezone}/>:(!coreWrites&&!['/umi','/today','/inbox','/tasks','/calendar','/waiting','/projects','/trash','/professional'].includes(route))?<section className="feature-progress"><p>P01–P03 已完成阶段验收。P04 同步与提醒正在工程验收，Android 实机尚待验证。</p>{[['P02','行动与时间','收件、任务、等待、日历、期限与项目续接。'],['P03','专业事项','法务合同、法律义务、财务核验与资本事项模板。'],['P04','同步与提醒','离线、双端状态、提醒调度与设备验收。'],['P05','文档与学习','会议、文档版本、课程、检索与实验复盘。'],['P06','多模态 AI 与信息','模型路由、语音、证据问答、信息采集与用量成本。'],['P07','安全、试用与部署','恢复演练、实机、正式试用与单独生产批准。']].filter(([phase])=>!future||future.phase===phase).map(([phase,name,description])=><section className="phase-group" key={phase}><article className="progress-row"><Icon name="folder"/><div><h2>{name} · {phase}</h2><p>{description}</p>{future&&<p>{future.name}：{future.description}</p>}</div><span>{['P02','P03'].includes(phase)?'已完成阶段验收':phase==='P04'?'工程实施 / 实机待验证':phase==='P05'&&!dailyMode&&!readOnlyView?'文档第一刀 · 离线候选':'尚未开放'}</span></article></section>)}<details className="technical-route"><summary>技术详情 · 路由说明</summary>{planned.map(p=><p key={p.path}>{p.name} · <code>{p.path}</code></p>)}</details></section>:null}
 {today&&<div className="roadmap-strip"><span>{todayStatus}</span></div>}
 </main>{!board&&route!=='/umi'&&<aside className="context-rail" aria-label="工作区上下文">{rail}</aside>}</div><nav className="bottom-nav mwb-bottom-nav" aria-label="移动导航">{coreWrites&&<button aria-current={route==='/umi'?'page':undefined} className={route==='/umi'?'selected':''} onClick={()=>navigate('/umi')}><Icon name="grid"/>Umi</button>}<button aria-current={route==='/today'?'page':undefined} className={route==='/today'?'selected':''} onClick={()=>navigate('/today')}><Icon name="sun"/>{coreWrites?'今日':'今天'}</button>{coreWrites&&<button aria-current={route==='/tasks'?'page':undefined} className={route==='/tasks'?'selected':''} onClick={()=>navigate('/tasks')}><Icon name="check"/>任务</button>}<button aria-current={route==='/notes'?'page':undefined} className={route==='/notes'?'selected':''} onClick={()=>navigate('/notes')}><Icon name="note"/>{coreWrites?'备忘':'笔记'}</button><button onClick={quick}><Icon name="plus"/>记录</button><button aria-expanded={sidebar} onClick={e=>openSidebar(e.currentTarget)}><Icon name="grid"/>范围</button>{!coreWrites&&<button onClick={openSettings}><Icon name="settings"/>设置</button>}</nav></div>
  {editing&&<NoteEditor scope={scope} base={editing.base} denied={hideNotebook}
    adopt={(next,merged)=>{
      if(!sameActor()||!editing.note||editing.note.id!==next.id||editing.note.workspace_id!==next.workspace_id||
        next.created_by!==user.id||!isNote(next)||next.trashed_at!=null||next.row_version<=editing.note.row_version)return;
      const step=++opening.current;
      setEditing(old=>old===editing?{note:next,base:draftOf(next),draft:merged,session:step}:old);
      emptySelection();setRevision(v=>v+1);setRecentRevision(v=>v+1);
    }} userName={user.name} openKnowledge={openSearchResult} draftTaskFromNote={coreWrites||!dailyMode&&!readOnlyView?draftTaskFromNote:undefined} key={user.id+':'+(editing.note?.id||'new')+':'+(editing.session??0)} resume={editing.resume} ref={editor} sourceOpen={id=>{setEditing(null);actionWorkbench.current?.open(id);}} note={editing.note} initial={editing.draft} spaces={spaces} actor={user.id} timezone={user.timezone} canRetain={!retained} close={closeEditor} keep={(draft,resume)=>{if(sameActor())setRetained({note:editing.note,draft,resume});}} purge={()=>{if(renderEpoch===identity.current.epoch&&editing.note)requestPurge([editing.note]);}} lifecycle={()=>{if(renderEpoch===identity.current.epoch)requestAction([editing.note!]);}} saved={(n,created,mainSubmit)=>{if(!sameActor())return;savedFromWorkbench(n.workspace_id);setFeedback((n as any).pending_sync?'已保存在此设备，待联网同步':`已保存到「${spaces.find(s=>s.id===n.workspace_id)?.name}」`);setUndo(null);setSavedNote(n);if(!created){emptySelection();setNotes(old=>old.map(item=>item.id===n.id?n:item));}if(created||(coreWrites&&mainSubmit))setEditing(null);else setEditing({note:n,draft:draftOf(n),session:editing.session});}}/>}
 {purgeScope&&<PurgeDialog key={user.id+JSON.stringify(purgeScope)} scope={purgeScope} spaces={spaces} close={()=>setPurgeScope(null)} done={r=>{if(renderEpoch!==identity.current.epoch)return;setUndo(null);setSavedNote(null);setEditing(null);setSelected(new Set());setRecent([]);setRecentRevision(v=>v+1);setRevision(v=>v+1);setFeedback('');if(r.failed+r.skipped+r.pending){setPurgeToast(null);setPurgeIssue(coreWrites?`已彻底删除 ${r.deleted} 条，跳过 ${r.skipped} 条，失败 ${r.failed} 条，待处理 ${r.pending} 条。`:`本次未全部完成：已彻底删除 ${r.deleted} 条；${r.skipped} 条状态或权限变化，${r.failed} 条失败，${r.pending} 条尚待处理。`);}else setPurgeToast({text:`已彻底删除 ${r.deleted} 条笔记，无法从工作台恢复。`});}}/>}
 {purgeToast&&<div className="purge-toast" role="status" aria-live="polite"><Icon name="check"/><span>{purgeToast.text}</span><button className="icon-button" aria-label="关闭删除成功提示" onClick={()=>setPurgeToast(null)}><Icon name="close"/></button></div>}
 {memberSpace&&<SpaceMembers space={memberSpace} close={()=>setMemberSpace(null)}/>}
 {railOpen&&!board&&<Modal title="工作区侧栏" close={()=>setRailOpen(false)}><div className="rail-modal">{rail}</div></Modal>}
 {search&&(coreWrites?<WorkbenchSearch Finder={Finder} key={user.id+':'+authorizationEpoch+':'+scope} scope="" scopeLabel="全部授权空间" spaces={spaces} onOpenResult={openSearchResult}
   onCommand={runCommand} close={()=>setSearch(false)}/>:<P03Search onOpenResult={openSearchResult} key={user.id+':'+authorizationEpoch+':'+scope} scope={scope} scopeLabel={scopeLabel} spaces={spaces} timezone={user.timezone} close={()=>setSearch(false)} openAction={id=>{setSearch(false);actionWorkbench.current?.open(id);}} openSpecialty={id=>{setSearch(false);p03Workbench.current?.open(id);}}/>)}
 {sourceLaunch.guide}
 {settings&&<Settings pendingCapture={pendingCapture} key={user.id+':settings:'+authorizationEpoch} user={user} spaces={spaces} close={()=>setSettings(false)} saved={next=>{if(renderEpoch===identity.current.epoch&&next.id===identity.current.actor)setUser(next);}} permissionsChanged={async action=>{if(renderEpoch!==identity.current.epoch)return;if(action==='left')await endRevokedSession('你已退出该协作空间。请重新登录以查看现有授权。');else await refresh();}} logout={async()=>{
  const epoch=identity.current.epoch;
  if(activeSync?.store&&(await activeSync.store.all('outbox_operations')).length)throw Error('PENDING_OPERATIONS_REQUIRE_DECISION');
  if(!sameActor())return;
  try{
    const receipt=await api<{success?:boolean}>('/api/auth/sign-out','POST',{},undefined,16000);
    if(coreWrites&&receipt?.success!==true)throw Error('退出结果尚未确认。');
  }catch(e){
    if(coreWrites&&sameActor())suspendSession('access');
    throw e;
  }
  if(epoch!==identity.current.epoch)return;
  // Do not leave the authenticated UI visible if browser cleanup stalls.
  const cleanup=Promise.allSettled([dismissAccountReminders(user.id),nativeWipe(),clearSync()]);
  applyIdentity(null,[]);setOpeningIssue(undefined);
  const completed=cleanup.then(results=>{
    if(results.some(r=>r.status==='rejected'))setSessionNotice('已退出登录。本机缓存或系统通知可能仍需清理。');
  });
  sessionCleanup.current=completed.finally(()=>{sessionCleanup.current=null;});
  await sessionCleanup.current;
 }}/> }
 {confirmation&&<Modal title={trash?'恢复笔记':'移至回收站'} close={()=>{if(!actionBusy)cancelConfirmation();}}><div className="settings-content">{error&&<p role="alert" className="error">{error}</p>}<p>已明确选择 {confirmation.length} 条笔记：</p><ul>{confirmation.map(n=><li key={n.id}>{n.title} · {spaces.find(s=>s.id===n.workspace_id)?.name}{!trash&&n.visibility==='WORKSPACE_MEMBERS'&&<span> · {sharingBusy?'正在核对共享人数…':sharingCounts[n.id]===undefined?'无法核对共享人数':`目前共享给 ${sharingCounts[n.id]} 位成员`}</span>}</li>)}</ul><p>{coreWrites?(trash?'将恢复到原空间，仅自己可见。':'移入后其他成员不能再查看。恢复时仅自己可见。'):trash?'恢复到原空间，默认仅自己可见，不恢复任何已撤销授权。':'共享笔记移入后，其他成员将无法继续访问。可以稍后在回收站恢复。'}</p><button className="primary" disabled={actionBusy||pinning||busy||sharingBusy||staleList(trash)||(!trash&&confirmation.some(n=>n.visibility==='WORKSPACE_MEMBERS'&&sharingCounts[n.id]===undefined))} onClick={()=>void lifecycle(confirmation)}>{actionBusy?'处理中…':trash?(coreWrites?'确认恢复':'确认恢复为仅自己'):'确认移至回收站'}</button><button type="button" className="text-button" disabled={actionBusy} onClick={cancelConfirmation}>取消</button></div></Modal>}
 </div>;
}
const maintenanceView=location.pathname==='/maintenance/backup';
// Even without an active worker, an old HTML response must not boot a
// different application or redeem a desktop ticket with mismatched code.
const wrongShell=import.meta.env.PROD&&coreWrites&&new URL(import.meta.url).search!=='?v=__MWB_INSTALLED_VERSION__';
async function boot() {
 const root=document.getElementById('root')!;
 const desktopEntry=['http://localhost:4349','http://127.0.0.1:4349'].includes(location.origin);
 const ticket=desktopEntry&&['/today','/umi'].includes(location.pathname)&&/^#[a-f0-9]{64}$/.test(location.hash)?location.hash.slice(1):'';
 if(ticket){
  history.replaceState({},'',location.pathname);
  const pending=root.querySelector('#mwb-opening');
  if(pending){
    const note=pending.querySelector('p');
    if(note)note.textContent='正在核对本机入口，请稍候。';
  }
  try{
   const signal=AbortSignal.timeout(12000);
   const csrf=await fetch('/api/v1/csrf',{credentials:'same-origin',cache:'no-store',redirect:'error',signal});
   if(!csrf.ok)throw Error('LOGIN_FAILED');
   const {token}=await csrf.json();
   if(typeof token!=='string'||!token)throw Error('LOGIN_FAILED');
   const response=await fetch('/api/umi/enter',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'content-type':'application/json','x-csrf-token':token},body:JSON.stringify({ticket})});
   if(!response.ok) throw Error('LOGIN_FAILED');
   const entry=await response.json();
   if(entry?.ok!==true||entry.desktop!==undefined&&typeof entry.desktop!=='boolean')throw Error('LOGIN_FAILED');
   if(entry.desktop===true) sessionStorage.setItem('umi-native','1');
   else sessionStorage.removeItem('umi-native');
  }catch{createRoot(root).render(<SessionStart problem="ticket"/>);return;}
 }
 createRoot(root).render(<React.StrictMode>{maintenanceView?<BackupStatus/>:<FollowEditor.Provider value={FollowReview}><App/></FollowEditor.Provider>}</React.StrictMode>);
}
if(wrongShell){
  const root=document.getElementById('root');
  if(root&&(!root.hasChildNodes()||root.querySelector('#mwb-opening'))){
    if(/^#[a-f0-9]{64}$/.test(location.hash))history.replaceState({},'',location.pathname);
    root.textContent='工作台刚刚切换了版本，请重新打开。';
  }
}else{
  if(!maintenanceView&&import.meta.env.PROD&&'serviceWorker' in navigator&&isSecureContext)
    void navigator.serviceWorker.register('/sw.js').catch(()=>{/* Online startup can proceed without the offline shell. */});
  void boot();
}
