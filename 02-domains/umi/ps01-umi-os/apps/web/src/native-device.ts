import {Capacitor,CapacitorHttp,registerPlugin} from '@capacitor/core';
import {Browser} from '@capacitor/browser';import {App} from '@capacitor/app';
import {LocalNotifications} from '@capacitor/local-notifications';
export const nativeAndroid=()=>Capacitor.getPlatform()==='android';

export function deviceRuntimeMetadata(){const ua=navigator.userAgent;return {os_name:nativeAndroid()?'Android':/Windows/.test(ua)?'Windows':'Web',os_version:nativeAndroid()?(ua.match(/Android ([0-9.]+)/)?.[1]??'unknown'):'unknown',browser_or_webview:ua.slice(0,512),app_build:'P04-local'};}

const Vault=registerPlugin<{set(input:{key:string;value:string}):Promise<void>;get(input:{key:string}):Promise<{value:string|null}>;clear():Promise<void>}>('WorkbenchVault');
// Fixed USB reverse endpoint: dedicated closure database only. Never manual 5177.
export const nativeOrigin='http://127.0.0.1:5180';
export async function nativeIdentity(){return {installation_id:(await Vault.get({key:'installation'})).value,device_id:(await Vault.get({key:'device'})).value};}
const b64=(value:Uint8Array)=>btoa(String.fromCharCode(...value)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
let installed=false,epoch=0,changing=false;
let mutations=Promise.resolve();
let retiring:Promise<void>|undefined;
const exchanges=new Set<string>();
function ensureCurrent(stamp:number){
 if(changing||retiring||stamp!==epoch)throw Error('SESSION_CHANGED');
}
// Hold the lock only for local session mutations, never for browser or HTTP I/O.
function serialize<T>(run:()=>Promise<T>){
 const next=mutations.then(run);
 mutations=next.then(()=>{},()=>{});
 return next;
}
async function mutate(run:()=>Promise<void>){
 epoch++;changing=true;
 try{await run();}finally{changing=false;}
}
export async function nativeLogin(){
 if(!nativeAndroid())throw Error('ANDROID_REQUIRED');
 const verifier=b64(crypto.getRandomValues(new Uint8Array(48))),challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)))),state=crypto.randomUUID();
 let installation=(await Vault.get({key:'installation'})).value;if(!installation){installation=crypto.randomUUID();await Vault.set({key:'installation',value:installation});}
 await Vault.set({key:'pending_auth',value:JSON.stringify({verifier,state})});
 await Browser.open({url:nativeOrigin+'/native-authorize?'+new URLSearchParams({challenge,state,installation_id:installation})});
}
export async function initializeNative(){if(!nativeAndroid()||installed)return;installed=true;
 await App.addListener('appUrlOpen',async({url})=>{
  const start=epoch;
  try{
   const u=new URL(url);
   if(retiring||changing||u.protocol!=='monad-workbench:'||u.hostname!=='auth')return;
   const saved=(await Vault.get({key:'pending_auth'})).value;
   if(!saved||changing||start!==epoch)return;
   const pending=JSON.parse(saved);
   if(!pending.state||u.searchParams.get('state')!==pending.state||exchanges.has(pending.state))return;
   exchanges.add(pending.state);
   try{
    const result=await CapacitorHttp.post({url:nativeOrigin+'/api/v1/native-auth/exchange',headers:{'Content-Type':'application/json'},
      data:{code:u.searchParams.get('code'),verifier:pending.verifier}});
    if(result.status!==200||typeof result.data?.token!=='string'||!result.data.token||
       typeof result.data?.device_id!=='string'||!result.data.device_id)throw Error('NATIVE_AUTH_EXCHANGE_FAILED');
    const accepted=await serialize(async()=>{
     if(start!==epoch||retiring)return false;
     const challenge=await Vault.get({key:'pending_auth'});
     if(challenge.value!==saved||start!==epoch)return false;
     await mutate(async()=>{
      window.dispatchEvent(new Event('mwb-native-changing'));
      // The session token is the last step. A failed device update must not
      // expose a new token associated with an old device.
      await Vault.set({key:'session',value:''});
      await Vault.set({key:'device',value:result.data.device_id});
      await Vault.set({key:'pending_auth',value:''});
      await Vault.set({key:'session',value:result.data.token});
     });
     if(start+1!==epoch)return false;
     window.dispatchEvent(new CustomEvent('mwb-native-authenticated',{detail:{replaced:true}}));
     return true;
    });
    if(accepted)await Browser.close().catch(()=>{});
   }finally{exchanges.delete(pending.state);}
  }catch{window.dispatchEvent(new Event('mwb-native-auth-failed'));}
 });
 // Tapping only opens the workbench. It does not ACK, complete, or change care.
 await LocalNotifications.addListener('localNotificationActionPerformed',()=>window.dispatchEvent(new Event('mwb-native-open-reminder')));
}
export async function nativeRequest(url:string,method:string,body?:unknown,key:string=crypto.randomUUID(),extraHeaders:Record<string,string>={},requestTimeoutMs?:number,beforeDispatch?:()=>void){
 const stamp=epoch;ensureCurrent(stamp);
 const token=(await Vault.get({key:'session'})).value;
 ensureCurrent(stamp);
 if(!token)throw Error('UNAUTHENTICATED');
 // The session lookup may outlive the invoking view or its request deadline.
 beforeDispatch?.();
 const result=await CapacitorHttp.request({url:nativeOrigin+url,method,headers:{...extraHeaders,Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':key},...(requestTimeoutMs===undefined?{}:{connectTimeout:requestTimeoutMs,readTimeout:requestTimeoutMs}),...(body===undefined?{}:{data:body})});
 ensureCurrent(stamp);
 if(result.status===401){
  await serialize(async()=>{
   ensureCurrent(stamp);
   if((await Vault.get({key:'session'})).value!==token)throw Error('SESSION_CHANGED');
   ensureCurrent(stamp);
   if(result.data?.error==='DEVICE_REVOKED'){
    try{await mutate(clearNative);}finally{window.dispatchEvent(new Event('mwb-device-revoked'));}
   }else await mutate(()=>Vault.set({key:'session',value:''}));
  });
  throw Error('UNAUTHENTICATED');
 }
 return result;
}
async function clearNative(){
 const installation=(await Vault.get({key:'installation'})).value;const pending=await LocalNotifications.getPending();if(pending.notifications.length)await LocalNotifications.cancel({notifications:pending.notifications.map(n=>({id:n.id}))});if((await LocalNotifications.getPending()).notifications.length)throw Error('NATIVE_CANCEL_NOT_VERIFIED');await Vault.clear();if(installation)await Vault.set({key:'installation',value:installation});
}
export async function nativeWipe(){
 if(!nativeAndroid())return;
 if(retiring)return retiring;
 // Invalidate requests and even a queued exchange before waiting for the
 // current vault operation. A concurrent exit joins the same cleanup.
 epoch++;
 retiring=serialize(()=>mutate(clearNative)).finally(()=>{retiring=undefined;});
 return retiring;
}
export const nativeLocalNotificationAdapter={
 requestPermission:()=>LocalNotifications.requestPermissions(),getPermissionState:()=>LocalNotifications.checkPermissions(),
 schedule:async(id:number,title:string,time:string,important=false)=>{await LocalNotifications.schedule({notifications:[{id,title,body:'打开工作台查看并处理',schedule:{at:new Date(time),allowWhileIdle:true},channelId:important?'workbench-important':'workbench-normal'}]});},
 cancel:async(id:number)=>{await LocalNotifications.cancel({notifications:[{id}]});},listPending:async()=> (await LocalNotifications.getPending()).notifications,
};
export async function reconcileNative(call:(url:string,method?:string,body?:any)=>Promise<any>){
 if(!nativeAndroid())return;const device=(await Vault.get({key:'device'})).value;if(!device)return;
 const adapter=nativeLocalNotificationAdapter,permission=await adapter.getPermissionState();
 await call(`/api/v1/devices/${device}/status`,'POST',{...deviceRuntimeMetadata(),notification_permission:permission.display});
 await LocalNotifications.createChannel({id:'workbench-normal',name:'工作台提醒',importance:3,visibility:0});
 await LocalNotifications.createChannel({id:'workbench-important',name:'用户指定重要提醒',importance:4,visibility:0});
 const plan=await call(`/api/v1/devices/${device}/reminders/reconcile`,'POST',{}),stored=(await Vault.get({key:'reminder_ids'})).value,map:Record<string,{id:number;version:number}>=stored?JSON.parse(stored):{};
 let next=Number((await Vault.get({key:'next_native_id'})).value||'1');
 for(const old of plan.cancel){const id=map[old.occurrence_id]?.id??old.native_id;if(id){await adapter.cancel(id);if((await adapter.listPending()).some(n=>n.id===id))throw Error('NATIVE_CANCEL_NOT_VERIFIED');}
  if(!id&&(await adapter.listPending()).length){await call(`/api/v1/devices/${device}/reminders/receipt`,'POST',{occurrence_id:old.occurrence_id,result:'UNKNOWN'});throw Error('NATIVE_CANCEL_UNKNOWN');}
  await call(`/api/v1/devices/${device}/reminders/receipt`,'POST',{occurrence_id:old.occurrence_id,result:'CANCELLED',cancel_succeeded:true,pending_absent:true});delete map[old.occurrence_id];await Vault.set({key:'reminder_ids',value:JSON.stringify(map)});
 }
 if(permission.display!=='granted')throw Error('通知权限关闭');
 for(const item of plan.desired){let state=map[item.occurrence_id];if(!state){state={id:next++,version:item.schedule_version};if(next>=2147483000)throw Error('NATIVE_ID_EXHAUSTED');map[item.occurrence_id]=state;await Vault.set({key:'reminder_ids',value:JSON.stringify(map)});await Vault.set({key:'next_native_id',value:String(next)});}
  if(!(await adapter.listPending()).some(n=>n.id===state.id)){await adapter.schedule(state.id,item.title,item.due_at,item.importance==='IMPORTANT');}
  const verified=(await adapter.listPending()).some(n=>n.id===state.id);if(!verified)throw Error('NATIVE_INSTALL_NOT_VERIFIED');
  await call(`/api/v1/devices/${device}/reminders/receipt`,'POST',{occurrence_id:item.occurrence_id,result:'INSTALLED',schedule_version:item.schedule_version,native_id:state.id,permission:'granted',schedule_succeeded:true,pending_verified:true,coverage_through:plan.coverage_through??item.due_at});
 }
 if(plan.capacity_exceeded)throw Error('手机提醒窗口超过200项，覆盖尚不完整');
}
