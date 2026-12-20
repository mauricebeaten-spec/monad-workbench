import {useEffect,useLayoutEffect,useRef,useState,type PointerEvent} from 'react';
import {recordVoice,microphones,voiceMessage,type VoiceClip} from './today-voice';

const captureVoiceEvent='mwb-capture-voice-owner';
export function stopOtherCaptureVoice(owner?:string){
 window.dispatchEvent(new CustomEvent(captureVoiceEvent,{detail:owner}));
}

export function useCaptureVoice(id:string,enabled:boolean,sameActor:()=>boolean,preview:(clip:VoiceClip)=>void,notice:(text:string)=>void){
 const latest=useRef({sameActor,preview,notice,enabled});latest.current={sameActor,preview,notice,enabled};
 const recorder=useRef<ReturnType<typeof recordVoice>|null>(null);
 const held=useRef<{id:number;box:DOMRect}|null>(null);
 const mounted=useRef(false),startedAt=useRef(0);
 const [voice,setVoice]=useState<'idle'|'opening'|'recording'|'finishing'>('idle'),[seconds,setSeconds]=useState(0);
 const [devices,setDevices]=useState<MediaDeviceInfo[]>([]),[level,setLevel]=useState(0),[quiet,setQuiet]=useState(false);
 const [deviceId,setDeviceId]=useState(()=>{try{return localStorage.getItem('mwb-today-microphone')||'';}catch{return '';}});
 function remember(id:string){
  setDeviceId(id);
  try{if(id)localStorage.setItem('mwb-today-microphone',id);else localStorage.removeItem('mwb-today-microphone');}catch{}
 }
 async function refresh(){
  try{const inputs=await microphones();if(mounted.current)setDevices(inputs);}catch{/* Names may be unavailable. */}
 }
 const current=()=>mounted.current&&latest.current.sameActor();
 function cancel(){
  const was=recorder.current;
  recorder.current=null;held.current=null;startedAt.current=0;
  was?.dispose();
  if(mounted.current){setVoice('idle');setSeconds(0);}
 }
 useLayoutEffect(()=>{
  mounted.current=true;
  const end=()=>{if(recorder.current)cancel();};
  const lost=()=>{if(document.hidden)end();};
  const other=(event:Event)=>{if((event as CustomEvent).detail!==id)end();};
  const escape=(e:KeyboardEvent)=>{
   if(recorder.current&&e.key==='Escape'&&!e.isComposing){e.preventDefault();e.stopPropagation();cancel();}
  };
  document.addEventListener('visibilitychange',lost);
  window.addEventListener('blur',end);
  window.addEventListener('pagehide',end);
  window.addEventListener(captureVoiceEvent,other);
  window.addEventListener('keydown',escape,true);
  return ()=>{
   mounted.current=false;
   window.removeEventListener('keydown',escape,true);
   window.removeEventListener(captureVoiceEvent,other);
   window.removeEventListener('pagehide',end);
   window.removeEventListener('blur',end);
   document.removeEventListener('visibilitychange',lost);
   cancel();
  };
 },[id]);
 useEffect(()=>{
  const media=navigator.mediaDevices;
  const known=()=>{void navigator.permissions?.query({name:'microphone' as PermissionName})
    .then(p=>{if(p.state==='granted'&&mounted.current)void refresh();}).catch(()=>{});};
  known();media?.addEventListener?.('devicechange',known);
  return ()=>media?.removeEventListener?.('devicechange',known);
 },[]);
 useEffect(()=>{
  if(voice!=='recording')return;
  const timer=setInterval(()=>setSeconds(Math.min(45,Math.floor((performance.now()-startedAt.current)/1000))),200);
  return ()=>clearInterval(timer);
 },[voice]);
 async function finish(){
  const active=recorder.current;if(!active||!startedAt.current)return;
  startedAt.current=0;held.current=null;setVoice('finishing');
  try{
   const take=await active.finish();
   if(recorder.current!==active)return;
   cancel();
   if(current()&&!document.hidden)latest.current.preview(take);
  }catch(e){
   if(recorder.current!==active)return;
   cancel();if(current())latest.current.notice(voiceMessage(e));
  }
 }
 function begin(){
  if(!current()||!latest.current.enabled||recorder.current||document.hidden)return;
  stopOtherCaptureVoice(id);notice('');setVoice('opening');setSeconds(0);setLevel(0);setQuiet(false);
  try{
   const active=recordVoice({deviceId,
    onLimit:()=>{if(recorder.current===active)void finish();},
    onDefault:()=>{if(recorder.current===active)remember('');},
    onLevel:(peak,silent)=>{
     if(recorder.current!==active)return;
     setLevel(Math.min(100,Math.round(Math.sqrt(peak)*100)));setQuiet(silent);
    },
    onInterrupted:()=>{
     if(recorder.current!==active)return;
     cancel();if(current())latest.current.notice('录音已中断，请重新录音或输入文字。');
    }});
   recorder.current=active;
   void active.ready.then(()=>{
    if(recorder.current!==active)return;
    if(!current()||document.hidden){cancel();return;}
    startedAt.current=performance.now();setVoice('recording');void refresh();
   }).catch(e=>{
    if(recorder.current!==active)return;
    cancel();if(current())latest.current.notice(voiceMessage(e));
   });
  }catch(e){cancel();if(current())notice(voiceMessage(e));}
 }
 function press(e:PointerEvent<HTMLButtonElement>){
  if(!e.isPrimary||e.button!==0||held.current||voice==='finishing')return;
  try{e.currentTarget.setPointerCapture(e.pointerId);}catch{return;}
  held.current={id:e.pointerId,box:e.currentTarget.getBoundingClientRect()};
  if(!recorder.current)begin();
 }
 function release(e:PointerEvent<HTMLButtonElement>){
  const hold=held.current;
  if(hold?.id!==e.pointerId)return;
  held.current=null;
  const box=hold.box;
  if(e.clientX<box.left||e.clientY<box.top||e.clientX>box.right||e.clientY>box.bottom){cancel();return;}
  if(startedAt.current)void finish();else cancel();
 }
 const lost=(e:PointerEvent<HTMLButtonElement>)=>{if(held.current?.id===e.pointerId)cancel();};
 const toggle=()=>{if(!recorder.current)begin();else if(startedAt.current)void finish();else cancel();};
 return {voice,seconds,devices,deviceId,level,quiet,remember,press,release,lost,toggle,finish,cancel};
}
