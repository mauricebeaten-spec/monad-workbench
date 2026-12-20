import {useLayoutEffect,useRef,useState,useSyncExternalStore,type ReactNode} from 'react';
import {businessDate} from './action-common';
import {Modal,boardSpaceName,type Space,type User} from './shared';
import {CapturePreview} from './on-demand';
import {CaptureReview} from './capture-review';
import {TodayTriage,stopOtherCaptureVoice} from './today-triage';
import type {CapturePage} from './capture-session';
import {CaptureConfirm} from './capture-confirm';
import './capture-hub.css';

export type GlobalCaptureProps={scope:string;slot:CapturePage;sameActor:()=>boolean;changed:(space?:string)=>void};
type Props=GlobalCaptureProps & {
 space:string;spaces:Space[];user:User;manual:ReactNode;manualBusy:boolean;
 close:()=>void;done:()=>void;enterManual:(text:string,space:string)=>void;leaveManual:(next:()=>void)=>void;
 working:(busy:boolean)=>void;
};
export function CaptureHub(props:Props){
 const {slot,scope,space,user,spaces}=props;
 const {text,place,manual,review,direct}=useSyncExternalStore(slot.listen,slot.get);
 const [detail,setDetail]=useState(!!manual),[busy,setBusy]=useState(false),[checked,setChecked]=useState('');
 const root=useRef<HTMLDivElement>(null);
 const target=scope||place||space;
 useLayoutEffect(()=>{stopOtherCaptureVoice();},[]);
 useLayoutEffect(()=>{
  const entry=root.current?.querySelector<HTMLTextAreaElement>('textarea');
  entry?.focus({preventScroll:true});
  if(!detail&&entry)entry.setSelectionRange(entry.value.length,entry.value.length);
 },[detail]);
 const date=businessDate(user.timezone);
 function choose(next:boolean){
  if(detail===next||busy||manual||direct||review||props.manualBusy)return;
  if(detail)props.leaveManual(()=>setDetail(false));
  else{
    stopOtherCaptureVoice();
    props.enterManual(text,target);
    setDetail(true);
  }
 }
 return <Modal title="快速记录" close={props.close}>
  <div className="capture-hub" ref={root}>
   <div className="capture-modes" role="group" aria-label="记录方式">
    <button type="button" aria-pressed={!detail} disabled={busy||!!manual||props.manualBusy}
      onClick={()=>choose(false)}>速记</button>
    <button type="button" aria-pressed={detail} disabled={busy||!!review||!!direct||props.manualBusy}
      onClick={()=>choose(true)}>手工详细表单</button>
   </div>
   {!detail?<section data-panel="triage" className="capture-input" aria-label="速记分拣">
    <TodayTriage Preview={CapturePreview} ReviewEditor={CaptureReview} globalCapture user={user} space={space} spaces={spaces} scope={scope} slot={slot}
      date={date} busy={false} sameActor={props.sameActor} workingChanged={value=>{setBusy(value);props.working(value);}}
      directDone={(at,clear,active)=>{
        props.changed(active?at:undefined);
        if(active&&clear)props.done();
      }}
      completed={async clear=>{
        props.changed();if(clear)props.done();
      }}/>
    <p className="capture-target">{target&&!direct&&<span>直加至{boardSpaceName(spaces.find(s=>s.id===target))} · 今日</span>}
      <span>{text||review||direct?'关闭可续写，仅限本窗口':'Alt + Enter 直加待办'}</span></p>
   </section>:<div data-panel="manual">
    {manual&&!props.manualBusy&&<div className="cap-warning">
     <p role="alert">保存结果待核对。请先查看原处，按原内容重试将沿用上一次编号。</p>
     <button type="button" onClick={()=>setChecked(manual.key)}>我已核对</button>
    </div>}
    {props.manual}
   </div>}
  </div>
  {checked&&manual&&manual.key===checked&&<CaptureConfirm title="结束这笔核对？" submit="清除此笔" close={()=>setChecked('')}
    confirm={()=>{if(slot.get().manual?.key===checked){slot.finishManual(checked);props.done();}}}>
    这会清除本窗口里的原稿和重试编号，已提交的请求不会撤销。
  </CaptureConfirm>}
 </Modal>;
}
