// No native device, persistent storage or transport. The test doubles only
// expose the subset of Capacitor used by the real session code under test.
import {registerHooks} from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

const native=new Map([
 ['@capacitor/core',`export const Capacitor={getPlatform:()=>'android'};
 export const registerPlugin=()=>({get:o=>globalThis.sim.get(o),set:o=>globalThis.sim.set(o),clear:()=>globalThis.sim.clear()});
 export const CapacitorHttp={request:o=>globalThis.sim.request(o),post:()=>globalThis.sim.exchange()};`],
 ['@capacitor/app','export const App={addListener:async(_,f)=>{globalThis.incoming=f;}};'],
 ['@capacitor/browser','export const Browser={close:async()=>{}};'],
 ['@capacitor/local-notifications',`export const LocalNotifications={
   addListener:async()=>{},getPending:async()=>({notifications:[]})};`]
]);
const hooks=registerHooks({resolve(name,context,next){
 if(native.has(name))return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(native.get(name))};
 return next(name,context);
}});
const {initializeNative,nativeWipe,nativeRequest}=await import('../apps/web/src/native-device.ts');
hooks.deregister();
await initializeNative();
const read=()=>nativeRequest('/api/v1/me','GET');
const grant=()=>globalThis.incoming({url:'monad-workbench://auth?code=fake&state=demo'});
function scenario(t){
 const entries=new Map([['installation','one'],['session','old'],['device','before'],['pending_auth',JSON.stringify({state:'demo',verifier:'fake'})]]);
 const signals=[];
 const tab=new EventTarget();
 for(const event of ['mwb-native-changing','mwb-native-authenticated','mwb-native-auth-failed','mwb-device-revoked'])
   tab.addEventListener(event,()=>signals.push(event));
 const log=[];
 const sim={
   get:async({key})=>({value:entries.get(key)}),
   set:async({key,value})=>{log.push(key);entries.set(key,value);},
   clear:async()=>{log.push('clear');entries.clear();},
   request:async()=>{log.push('call');return {status:200,data:{}};},
   exchange:async()=>({status:200,data:{token:'new',device_id:'after'}})
 };
 t.after(()=>{delete globalThis.sim;delete globalThis.window;});
 globalThis.sim=sim;globalThis.window=tab;
 return {sim,log,entries,signals};
}
for(const response of [{status:401,data:{error:'DEVICE_REVOKED'}},{status:401,data:{}},{status:200,data:{}}]){
 test('a prior native response cannot cross a new session '+response.status+' '+(response.data.error||''),async t=>{
   const {sim,signals,entries}=scenario(t);
   const hold=Promise.withResolvers(),issued=Promise.withResolvers();
   sim.request=()=>{issued.resolve();return hold.promise;};
   const request=read();
   await issued.promise;
   await grant();
   assert.equal(entries.get('session'),'new');
   hold.resolve(response);
   await assert.rejects(request,/SESSION_CHANGED/);
   assert.equal(entries.get('session'),'new');
   assert.equal(entries.get('device'),'after');
   assert.equal(signals.includes('mwb-device-revoked'),false);
 });
}
test('revocation rechecks the grant stored on the device',async t=>{
 const {sim,signals,entries}=scenario(t);
 sim.request=async()=>{entries.set('session','external');return {status:401,data:{error:'DEVICE_REVOKED'}};};
 await assert.rejects(read(),/SESSION_CHANGED/);
 assert.equal(entries.get('session'),'external');
 assert.deepEqual(signals,[]);
});
test('an outstanding vault lookup cannot adopt the next credential',async t=>{
 const {sim,log}=scenario(t);
 const pause=Promise.withResolvers(),started=Promise.withResolvers(),get=sim.get;
 let once=true;
 sim.get=async arg=>{
   if(once&&arg.key==='session'){once=false;started.resolve();await pause.promise;}
   return get(arg);
 };
 const request=read();
 await started.promise;
 await grant();pause.resolve();
 await assert.rejects(request,/SESSION_CHANGED/);
 assert.equal(log.includes('call'),false);
});
test('the prior UI stops before a replacement can be read, and a replacement is announced only after completion',async t=>{
 const {sim,signals,entries,log}=scenario(t);
 const set=sim.set;
 const pause=Promise.withResolvers(),started=Promise.withResolvers();
 sim.set=async arg=>{
   if(arg.key==='device'){started.resolve();await pause.promise;}
   return set(arg);
 };
 const accepted=grant();
 await started.promise;
 try{
  assert.deepEqual(signals,['mwb-native-changing']);
  assert.notEqual(entries.get('session'),'new');
  await assert.rejects(read(),/SESSION_CHANGED/);
  assert.equal(log.includes('call'),false);
 }finally{pause.resolve();await accepted;}
 assert.equal(entries.get('session'),'new');
 assert.deepEqual(signals,['mwb-native-changing','mwb-native-authenticated']);
 assert.equal((await read()).status,200);
});
test('a failed device update cannot activate a partial replacement',async t=>{
 const {sim,signals,entries}=scenario(t);
 const set=sim.set;
 sim.set=async arg=>{if(arg.key==='device')throw Error('store unavailable');return set(arg);};
 await grant();
 assert.deepEqual(signals,['mwb-native-changing','mwb-native-auth-failed']);
 assert.ok(!entries.get('session'));
 await assert.rejects(read(),/UNAUTHENTICATED|SESSION_CHANGED/);
});
test('concurrent callbacks for one login cannot both install',async t=>{
 const {signals}=scenario(t);
 await Promise.all([grant(),grant()]);
 assert.equal(signals.filter(s=>s==='mwb-native-authenticated').length,1);
});
test('a sign out supersedes an unfinished grant',async t=>{
 const {sim,entries,signals}=scenario(t);
 const hold=Promise.withResolvers(),issued=Promise.withResolvers();
 sim.exchange=()=>{issued.resolve();return hold.promise;};
 const pending=grant();
 await issued.promise;
 await nativeWipe();
 hold.resolve({status:200,data:{token:'new',device_id:'after'}});
 await pending;
 assert.equal(entries.get('installation'),'one');
 assert.ok(!entries.get('session'));
 assert.equal(signals.includes('mwb-native-authenticated'),false);
});
test('a current revocation still clears the old session',async t=>{
 const {sim,entries,signals}=scenario(t);
 sim.request=async()=>({status:401,data:{error:'DEVICE_REVOKED'}});
 await assert.rejects(read(),/UNAUTHENTICATED/);
 assert.equal(entries.get('installation'),'one');
 assert.ok(!entries.get('session'));
 assert.deepEqual(signals,['mwb-device-revoked']);
});
test('sign out during the second pending challenge lookup cannot leave a grant installed',async t=>{
 const {entries,signals,sim}=scenario(t)
 const gate=Promise.withResolvers(),started=Promise.withResolvers()
 const get=sim.get
 let attempts=0
 sim.get=async arg=>{
  if(arg.key==='pending_auth'&&++attempts===2){started.resolve();await gate.promise;}
  return get(arg);
 };
 const accepted=grant();
 await started.promise;
 const ending=nativeWipe();
 gate.resolve();
 await Promise.all([accepted,ending]);
 assert.equal(entries.get('installation'),'one');
 assert.ok(!entries.get('session'));
 assert.equal(signals.includes('mwb-native-authenticated'),false);
});
