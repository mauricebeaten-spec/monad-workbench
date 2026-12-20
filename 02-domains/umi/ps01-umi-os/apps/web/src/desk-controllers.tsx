import {forwardRef,useEffect,useImperativeHandle,useRef,useState,type ComponentPropsWithoutRef,type ForwardedRef} from 'react';
import type {ActionWorkbenchHandle} from './action-workbench';
import type {P03WorkbenchHandle} from './p03';
import {deskLoader} from './desk-loader';
import {retainSections} from './on-demand';

type Actions=typeof import('./desk-actions');
type ActionProps=ComponentPropsWithoutRef<Actions['ActionWorkbench']>;
type ProfessionalProps=ComponentPropsWithoutRef<Actions['P03Workbench']>;
type Context={scope:string;route:string;sameActor:()=>boolean};
type Intent<H>=Context&{label:string;open:(handle:H)=>void};
type Port={leave:(next:()=>void)=>void};

const actions=deskLoader(()=>import('./desk-actions'),'__MWB_ACTIONS_VERSION__');
const writing=deskLoader(()=>import('./desk-writing'),'__MWB_WRITING_VERSION__');

// Opening an editor from Today may precede the code. Retain only the last
// navigation intent in this mounted account, never a write or a deferred leave.
// The two controllers still own their original drafts and confirmation flows.
function useController<H extends Port>(context:Context,ref:ForwardedRef<H>,active:boolean,label:string,
  commands:(start:(label:string,open:(handle:H)=>void,permitted?:()=>boolean)=>void)=>Omit<H,'leave'>){
  const inner=useRef<H|null>(null),pending=useRef<Intent<H>|null>(null);
  const [intent,setIntent]=useState<Intent<H>|null>(null);
  const code=actions.useCode(active||!!intent);
  function cancel(){
    pending.current=null;
    setIntent(null);
  }
  function start(name:string,open:(handle:H)=>void,permitted?:()=>boolean){
    const sameActor=()=>context.sameActor()&&(!permitted||permitted());
    if(!sameActor())return;
    if(inner.current){
      cancel();
      open(inner.current);
      return;
    }
    const next={scope:context.scope,route:context.route,sameActor,label:name,open};
    pending.current=next;
    setIntent(next);
  }
  useImperativeHandle(ref,()=>({
    ...commands(start),
    leave(next:()=>void){
      cancel();
      if(inner.current)inner.current.leave(next);else next();
    },
  } as H));
  // Wait for the child's own route effects and imperative ref. Receiving
  // the module alone is not permission to replay an earlier request.
  useEffect(()=>{
    if(!intent||pending.current!==intent)return;
    if(intent.route!==context.route||intent.scope!==context.scope||!intent.sameActor()||!context.sameActor()){
      cancel();return;
    }
    if(inner.current&&typeof code==='object'){
      let active=true;
      queueMicrotask(()=>{
        if(!active||pending.current!==intent||!inner.current)return;
        cancel();
        if(intent.sameActor()&&context.sameActor())intent.open(inner.current);
      });
      return ()=>{active=false;};
    }
  },[code,intent,context.scope,context.route,context.sameActor]);
  if(typeof code==='object')return {code,inner,progress:null};
  const progress=intent?<actions.Progress label={intent.label} phase={code} close={cancel}/>:
    active?<actions.Progress label={label} phase={code}/>:null;
  return {code:null,inner,progress};
}

const actionPages=new Set(['/inbox','/tasks','/waiting','/projects','/calendar','/trash','/today']);
export const ActionWorkbench=forwardRef<ActionWorkbenchHandle,ActionProps>(function ActionWorkbench(props,ref){
  const {code,inner,progress}=useController<ActionWorkbenchHandle>(props,ref,actionPages.has(props.route),'事项列表',start=>({
    globalQuick:()=>start('快速记录',h=>h.globalQuick(),props.captureBook.active),
    quick:kind=>start('快速记录',h=>h.quick(kind)),
    open:(...args)=>start('事项详情',h=>h.open(...args)),
    draftTaskFromNote:note=>start('备忘转任务',h=>h.draftTaskFromNote(note)),
    tasks:bucket=>start('任务',h=>h.tasks(bucket)),
    conflict:(date,id)=>start('日程冲突',h=>h.conflict(date,id)),
    focusConflicts:()=>start('日程冲突',h=>h.focusConflicts()),
  }));
  return code?<code.ActionWorkbench {...props} ref={inner}/>:progress;
});

export const P03Workbench=forwardRef<P03WorkbenchHandle,ProfessionalProps>(function P03Workbench(props,ref){
  const active=props.route==='/professional';
  const {code,inner,progress}=useController<P03WorkbenchHandle>(props,ref,active,'工作记录',start=>({
    open:id=>start('记录详情',h=>h.open(id)),
  }));
  return code?<code.P03Workbench {...props} ref={inner}/>:progress;
});

// Only the explicit review uses this editor. Direct adds and private previews
// stay in the initial bundle. Dismissing a failed or pending load keeps the batch.
export const UnscheduledPicker=actions.deferred('从待安排挑选',m=>m.UnscheduledPicker);
export const OverduePicker=actions.deferred('核对逾期任务',m=>m.OverduePicker);
export const FollowReview=actions.deferred('核对跟进',m=>m.FollowReview);
export const CaptureReview=actions.deferred('逐项核对',m=>m.CaptureReview);
export const ActionRail=actions.deferred('事项导航',m=>m.ActionRail);
export const P03Rail=actions.deferred('记录导航',m=>m.P03Rail);
export const P03Search=actions.deferred('查找记录',m=>m.P03Search);
export const SyncView=actions.deferred('同步与提醒',m=>m.SyncView);
export const PurgeDialog=actions.deferred('删除前核对',m=>m.PurgeDialog);
export const NotebookReview=writing.deferred('核对已选备忘',m=>m.NotebookReview);
export const NoteEditor=writing.deferred('备忘',m=>m.NoteEditor);
// The installed shell never renders the test-only route. Keep its static
// binding removable without putting the approval fixture into the note editor.
export {TestApproval} from './test-approval';

// A retired tab can outlive two releases. Its worker retains its assets for
// one transition only. While those bytes are still available, resolve the
// tab's own view definitions without ever mounting them or reading user data.
// The normal first install still has an index and never takes this path.
if(import.meta.env.PROD&&'serviceWorker' in navigator&&isSecureContext){
  const service=navigator.serviceWorker;
  const key=new URL(import.meta.url).searchParams.get('v');
  if(key&&/^[0-9a-f]{20}$/.test(key)){
    const retain=async()=>{
      const options={cacheName:'mwb-shell-'+key.slice(0,16),ignoreVary:true};
      if(await caches.match('/index.html',options))return;
      if(!await caches.match(import.meta.url,options))return;
      await Promise.allSettled([actions.retain(),writing.retain(),retainSections()]);
    };
    const check=()=>{
      const worker=service.controller;
      if(!worker)return;
      const settled=()=>{
        if(worker.state!=='activated'&&worker.state!=='redundant')return;
        worker.removeEventListener('statechange',settled);
        if(worker.state==='activated'&&service.controller===worker)void retain().catch(()=>{});
      };
      worker.addEventListener('statechange',settled);
      settled();
    };
    service.addEventListener('controllerchange',check);
    // An update can finish between document navigation and entry execution.
    check();
  }
}
