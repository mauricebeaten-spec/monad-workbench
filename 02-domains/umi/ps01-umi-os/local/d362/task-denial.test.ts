// In-memory HTTP and sync identity only. No browser storage or network.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {bindAccount} from '../../apps/web/src/tab-account';
import {SyncClient} from '../../apps/web/src/sync-client';
import {prepareSync,stopSync} from '../../apps/web/src/offline-runtime';
import {rawApi,ApiError} from '../../apps/web/src/shared';

const url='/api/v1/actions/00000000-0000-4000-8000-000000000009';
const forbidden=(e:unknown)=>e instanceof ApiError&&e.status===403;
for(const mode of ['same','different-tab','new-client','no-sync','not-revoked','csrf-rejected','stalled','oversize','invalid','chunked']){
 test('guarded 403 '+mode,async t=>{
  t.mock.method(SyncClient.prototype,'initialize',async()=>{});
  const tab=new EventTarget();
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{value:tab,configurable:true});
  t.after(()=>{
   bindAccount(null,'');stopSync();
   if(descriptor)Object.defineProperty(globalThis,'window',descriptor);
   else Reflect.deleteProperty(globalThis,'window');
  });
  const offline=async()=>{throw Error('offline only');};
  if(mode!=='no-sync')await prepareSync('one',offline);
  bindAccount('one','scope1');
  let revocations=0,writes=0,refusals=0,cancelled=false,dispatched=0;
  tab.addEventListener('mwb-device-revoked',()=>{revocations++;});
  let controller!:ReadableStreamDefaultController<Uint8Array>;
  const stream=new ReadableStream<Uint8Array>({start(c){controller=c;},cancel(){cancelled=true;}});
  t.mock.method(globalThis,'fetch',async(path:string,init:RequestInit)=>{
   if(path==='/api/v1/csrf')return Response.json({token:'synthetic-only'});
   assert.equal(path,url);assert.equal(init.method,'PATCH');
   assert.equal(new Headers(init.headers).get('x-mwb-expected-actor'),'one');
   writes++;return new Response(stream,{status:403});
  });
  const reply=rawApi(url,'PATCH',{},'synthetic-key',{},()=>{dispatched++;},1800,()=>{refusals++;});
  await Promise.race([assert.rejects(reply,forbidden),delay(350,'late',{ref:false}).then(()=>assert.fail('denial body delayed the response'))]);
  assert.equal(refusals,1);assert.equal(dispatched,1);assert.equal(writes,1);assert.equal(revocations,0);
  if(mode==='different-tab')bindAccount('two','scope2');
  if(mode==='new-client'){stopSync();await prepareSync('one',offline);}
  if(mode==='no-sync'){assert.equal(cancelled,true);return;}
  if(mode==='stalled'){await delay(1250);assert.equal(revocations,0);assert.equal(cancelled,true);return;}
  if(mode==='oversize'){
   controller.enqueue(new Uint8Array(8193));await delay(50);
   assert.equal(cancelled,true);assert.equal(revocations,0);return;
  }
  if(!cancelled){
   const error=mode==='not-revoked'?'FORBIDDEN':mode==='csrf-rejected'?'CSRF_REJECTED':'DEVICE_REVOKED';
   const bytes=new TextEncoder().encode(mode==='invalid'?'{':JSON.stringify({error}));
   if(mode==='chunked'){controller.enqueue(bytes.slice(0,13));controller.enqueue(bytes.slice(13));}
   else controller.enqueue(bytes);
   controller.close();
  }
  await delay(25);
  assert.equal(revocations,mode==='same'||mode==='chunked'?1:0);
  assert.equal(writes,1);
 });
}
test('unguarded CSRF rejection still retries once with the same operation ID',async t=>{
 const keys:string[]=[];
 t.mock.method(globalThis,'fetch',async(path:string,init:RequestInit)=>{
  if(path==='/api/v1/csrf')return Response.json({token:'synthetic-only'});
  keys.push(new Headers(init.headers).get('idempotency-key')!);
  return keys.length===1?Response.json({error:'CSRF_REJECTED'},{status:403}):Response.json({ok:true});
 });
 assert.deepEqual(await rawApi(url,'PATCH',{},'same-operation'),{ok:true});
 assert.deepEqual(keys,['same-operation','same-operation']);
});
