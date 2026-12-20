import {useId,useLayoutEffect,useRef,useState,type ReactNode} from 'react';

export function CaptureConfirm({title,children,submit,close,confirm,secondary='取消',privacy=false,description,paused=false}:{
 title:string;children:ReactNode;close:()=>void;secondary?:string;privacy?:boolean;description?:string;paused?:boolean;
}&({submit:string;confirm:()=>void}|{submit?:never;confirm?:never
})){
 const id=useId(),box=useRef<HTMLDialogElement>(null);
 useLayoutEffect(()=>{
  const dialog=box.current!,previous=document.activeElement;
  dialog.showModal();
  dialog.querySelector<HTMLHeadingElement>('h2')?.focus({preventScroll:true});
  return ()=>{
   dialog.close();
   if(previous instanceof HTMLElement&&previous.isConnected&&document.activeElement===document.body)previous.focus({preventScroll:true});
  };
 },[]);
 return <dialog className={privacy?'cap-confirm cap-send':'cap-confirm'} ref={box} aria-labelledby={id} aria-describedby={id+(description?'summary':'body')}
  onCancel={e=>{e.stopPropagation();e.preventDefault();close();}}
  onKeyDown={e=>{e.stopPropagation();if(e.nativeEvent.keyCode===229||e.key==='Enter'&&(e.repeat||e.nativeEvent.isComposing||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey))e.preventDefault();}}>
  <h2 id={id} tabIndex={-1}>{title}</h2>
  <div className="cap-prompt" id={id+'body'}>
   {children}
   {description&&<p id={id+'summary'}>{description}</p>}
  </div>
  {paused&&<p role="status" className="cap-paused">暂时无法发送。请等待工作台完成核验，或返回后检查连接。</p>}
  <footer><button type="button" onClick={close}>{secondary}</button>
   {confirm&&<button className="primary" type="button" disabled={paused} onClick={confirm}>{submit}</button>}</footer>
 </dialog>;
}

export function ListenBack({clip}:{clip:string}){
 const live=useRef<AudioContext|null>(null);
 const [playing,setPlaying]=useState(false),[failed,setFailed]=useState(false);
 function stop(){
  const ac=live.current;
  live.current=null;
  if(ac)void ac.close().catch(()=>{});
 }
 useLayoutEffect(()=>stop,[]);
 async function toggle(){
  if(live.current){stop();setPlaying(false);return;}
  let ac:AudioContext|undefined;
  try{
   ac=new AudioContext();live.current=ac;setPlaying(true);setFailed(false);
   const raw=Uint8Array.from(atob(clip),v=>v.charCodeAt(0));
   const [,audio]=await Promise.all([ac.resume(),ac.decodeAudioData(raw.buffer)]);
   if(ac!==live.current)return;
   const src=ac.createBufferSource();
   src.buffer=audio;src.connect(ac.destination);
   src.onended=()=>{if(live.current===ac){stop();setPlaying(false);}};
   src.start();
  }catch{
   if(ac&&live.current!==ac)return;
   stop();setPlaying(false);setFailed(true);
  }
 }
 return <div className="cap-listen">
  <button type="button" onClick={()=>void toggle()}>{playing?'停止试听':'本机试听'}</button>
  {failed&&<span role="alert">暂时无法试听，请重新录音。</span>}
 </div>;
}

