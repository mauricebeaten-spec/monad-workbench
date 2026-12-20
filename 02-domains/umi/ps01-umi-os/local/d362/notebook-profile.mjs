// Run from the controlled local shadow. In-memory build and fixture requests only.
// Do not import the workstation config, initialize native storage or start a server.
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import assert from 'node:assert/strict';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {workbenchPwa} from '../../apps/web/pwa-plugin.ts';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
assert.equal(process.cwd(),root);
const names=['MWB_DAILY_CORE_WRITES','MWB_READ_ONLY_VIEW','MWB_DAILY_MODE'];
const options={write:false,reportCompressedSize:false,sourcemap:false};
const base={root:resolve(root,'apps/web'),configFile:false,envDir:false,envPrefix:'PUBLIC_',logLevel:'silent'};

// Compile the actual guard + dispatch functions with counters in place of the
// storage, sync and native device adapters. All requests end in this VM.
async function exercise(mode,values,define){
 const stubs={
  './offline-runtime':'export const activeSync=null;export function requestSync(){};export async function offlineRequest(){events.push("offline");return {handled:false}}',
  './online-operations':'export async function onlineRecordRequest(){events.push("online");return {handled:false}}',
  './native-device':'export const nativeAndroid=()=>false,nativeLogin=()=>{throw Error()},nativeRequest=()=>{throw Error()}'
 };
 const probe={name:'synthetic-mode',enforce:'pre',
  resolveId(id){if(Object.hasOwn(stubs,id))return '\0'+id},
  load(id){if(id[0]==='\0'&&Object.hasOwn(stubs,id.slice(1)))return stubs[id.slice(1)]}
 };
 const bundle=await build({...base,define,plugins:[probe,react()],build:{...options,
   lib:{entry:resolve(base.root,'src/shared.tsx'),name:'Harness',formats:['iife']}}});
 const js=(Array.isArray(bundle)?bundle:[bundle]).flatMap(o=>o.output).filter(c=>c.type==='chunk');
 assert.equal(js.length,1);
 const events=[];
 const sandbox={events,URL,AbortSignal,TextDecoder,TextEncoder,AbortController,URLSearchParams,Event,
  process:{env:{NODE_ENV:'production'}},crypto:{randomUUID:()=>{throw Error('supply a test operation')}},
  window:{dispatchEvent:()=>true},fetch:async path=>{
   events.push(path);
   return Response.json(path==='/api/v1/csrf'?{token:'fixture'}:{ok:true});
  }};
 runInNewContext(js[0].code,sandbox,{timeout:2000,contextCodeGeneration:{strings:false,wasm:false}});
 const client=sandbox.Harness;
 const adapters=values[1]?[]:['offline','online'];
 const send=(path,method='GET',body)=>client.api(path,method,body,'fixture');
 const count=expected=>assert.deepEqual(events.splice(0),expected,mode+' dispatch');
 await send('/api/v1/notes');
 count([...adapters,'/api/v1/notes']);
 if(mode!=='general'){
  await assert.rejects(send('/api/v1/action-today'),/QUERY_BLOCKED/);
  await assert.rejects(send('/api/v1/not-a-command','POST',{}),/WRITE_BLOCKED|READ_ONLY/);
  await assert.rejects(client.rawApi('/api/v1/not-a-command','POST',{},'fixture'),/WRITE_BLOCKED|READ_ONLY/);
  count([]);
 }
 if(mode==='local'){
  await assert.rejects(send('/api/v1/profile','PATCH',{unknown:true}),/RELEASE_READ_ONLY/);
  count([]);
 }
 if(mode==='daily'){
  await assert.rejects(send('/api/v1/sync/push','POST',{operations:[]}),/SYNC_SCOPE_BLOCKED/);
  count([]);
 }
 await send('/api/auth/sign-out','POST');
 count([...adapters,'/api/v1/csrf','/api/auth/sign-out']);
}
const results=[];
const previous=process.env.MWB_DAILY_CORE_WRITES;
try{
 for(const [mode,values] of [['local',[true,true,false]],['readonly',[false,true,false]],['general',[false,false,false]],['daily',[false,false,true]]]){
  const define=Object.fromEntries(values.map((value,i)=>['import.meta.env.'+names[i],JSON.stringify(value)]));
  if(values[0])process.env.MWB_DAILY_CORE_WRITES='1';
  else delete process.env.MWB_DAILY_CORE_WRITES;
  let applied;
  const capture={name:'record-mode',configResolved(config){
    applied=Object.fromEntries(Object.keys(define).map(k=>[k,String(config.define?.[k])]));
  }};
  const result=await build(mode==='local'
   ?{configFile:resolve(root,'local/d362/vite.config.ts'),configLoader:'native',plugins:[capture],envDir:false,build:options,logLevel:'silent'}
   :{...base,define,plugins:[capture,react(),tailwind(),workbenchPwa()],build:options});
  const chunks=result.output.filter(o=>o.type==='chunk');
  const entry=chunks.find(o=>o.isEntry);
  const has=(c,file)=>c.moduleIds.some(id=>id.replaceAll('\\','/').endsWith('/src/'+file));
  assert.equal(has(entry,'desk-controllers.tsx'),values[0],mode+' controllers');
  assert.equal(has(entry,'action-workbench.tsx'),!values[0],mode+' workbench');
  const bindings=chunks.filter(c=>c.moduleIds.some(id=>id.replaceAll('\\','/').endsWith('/apps/web/production-react.mjs')));
  assert.equal(bindings.length,values[0]?1:0,mode+' binding scope');
  assert.equal(chunks.some(c=>c.code.includes('/api/v1/test-approval/operations')),!values[0],mode+' approval fixture');
  if(mode==='local'){
   assert.equal(bindings[0],entry);
   assert(!entry.code.includes('技术详情 · 路由说明'));
   assert(!has(entry,'data-management-api.ts'));
   assert.deepEqual(chunks.map(c=>c.name).sort(),['desk-actions','desk-sections','desk-writing','device-web','index']);
   assert.deepEqual(entry.imports,[]);
   assert(entry.moduleIds.some(id=>id.replaceAll('\\','/').endsWith('/apps/web/production-jsx.ts')));
   assert(has(entry,'note-list.tsx')&&has(entry,'notebook-toolbar.tsx'));
   assert(!has(entry,'notebook-picks.tsx'));
   assert(has(chunks.find(c=>c.name==='desk-writing'),'notebook-picks.tsx'));
   assert(Buffer.byteLength(entry.code)<595000,'daily startup budget');
  }
  assert.deepEqual(applied,define,mode+' / actual client settings');
  if(values[1]){
   const all=chunks.map(c=>c.code).join('\n');
   assert(!all.includes('ONLINE_OPERATION_NOT_ACKNOWLEDGED'));
   assert(!all.includes('OFFLINE_DEVICE_REGISTRATION_REQUIRED'));
  }
  await exercise(mode,values,applied);
  results.push({mode,entry:Buffer.byteLength(entry.code),chunks:chunks.length});
 }
}finally{
 if(previous===undefined)delete process.env.MWB_DAILY_CORE_WRITES;
 else process.env.MWB_DAILY_CORE_WRITES=previous;
}
console.log(JSON.stringify(results));
