import {createHash} from 'node:crypto';import type {Plugin} from 'vite';
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {basename,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
type DailyAsset={type:string;fileName:string;isEntry?:boolean;isDynamicEntry?:boolean;facadeModuleId?:string|null;moduleIds?:readonly string[];imports?:readonly string[];dynamicImports?:readonly string[]};

// Physical URLs are part of the signed installation set. Version the requests as
// well as the cache so an older controlling worker can safely serve its open tabs.
function versionDailyShell(folder:string,bundle:Record<string,DailyAsset>){
 const slots={
   entry:'assets/index-BlMPO5iX.js',style:'assets/index-CygcWbgY.css',
   sections:'desk-sections',actions:'desk-actions',writing:'desk-writing',device:'device-web',
 };
 type Role=keyof typeof slots;
 const roles=new Map<Role,string>();
 const panes=['sections','actions','writing'] as const;
 for(const asset of Object.values(bundle)){
   if(asset.type==='asset'&&asset.fileName==='sw.js')continue;
   if(!/\.(?:css|js)$/.test(asset.fileName))continue;
   if(!/^assets\/[\w-]+\.(css|js)$/.test(asset.fileName))throw Error('DAILY_SHELL_ASSET_PATH');
   let role:Role|undefined;
   if(asset.type==='asset'&&asset.fileName.endsWith('.css'))role='style';
   if(asset.type==='chunk'){
     const ids=(asset.moduleIds??[]).map(id=>id.replaceAll('\\','/'));
     const facade=asset.facadeModuleId?.replaceAll('\\','/');
     if(asset.isEntry)role='entry';
     else if(asset.isDynamicEntry&&facade&&ids.includes(facade)){
       role=panes.find(key=>facade.endsWith('/apps/web/src/'+slots[key]+'.ts'));
     }else if(ids.length===3&&['app','browser','local-notifications'].every(name=>
       ids.some(id=>id.endsWith('/@capacitor/'+name+'/dist/esm/web.js'))))role='device';
   }
   if(!role||roles.has(role))throw Error('DAILY_SHELL_ASSET_SET_CHANGED');
   roles.set(role,asset.fileName);
 }
 if(roles.size!==Object.keys(slots).length)throw Error('DAILY_SHELL_ASSET_MISSING');
 const entry=roles.get('entry')!,aux=[...panes,'device' as const].map(role=>roles.get(role)!);
 // Keep every pane independently retriable. A failed transitive import
 // would stay rejected under the original URL after a fragment-only retry.
 const deferred=bundle[entry].dynamicImports??[];
 if(bundle[entry].imports?.length||deferred.length!==aux.length||aux.some(name=>
   !deferred.includes(name)||bundle[name].dynamicImports?.length||bundle[name].imports?.some(p=>p!==entry)))
   throw Error('DAILY_SHELL_UNEXPECTED_DEPENDENCY');
 const renamed=new Map<string,string>([[entry,slots.entry],[roles.get('style')!,slots.style]]);
 const contents=new Map([...roles.values(),'index.html','sw.js'].map(name=>[name,readFileSync(resolve(folder,name),'utf8')]));
 const hash=createHash('sha256');
 for(const [name,body] of [...contents].sort(([a],[b])=>a.localeCompare(b)))hash.update(name).update('\0').update(body);
 for(const file of ['favicon.svg','manifest.webmanifest'])hash.update(file).update('\0').update(readFileSync(resolve(folder,file)));
 // The previous worker recognises exactly six versioned files, including
 // /assets/desk-sections-<v>.js?v=<v>. Give every optional entry its own
 // release-bound identity in that namespace, even across an offline rollback.
 const digest=hash.digest('hex'),base=digest.slice(0,20),version='?v='+base;
 const revision=(role:string)=>createHash('sha256').update(digest+':'+role).digest('hex').slice(0,20);
 const keys={sections:base,actions:revision('actions'),writing:revision('writing'),device:revision('device')};
 if(new Set(Object.values(keys)).size!==4)throw Error('DAILY_SHELL_ASSET_COLLISION');
 const aliases=new Map([...renamed].map(([name,slot])=>[basename(name),basename(slot)+version]));
 for(const role of [...panes,'device' as const]){
   const id=keys[role],file=roles.get(role)!,target='assets/desk-sections-'+id+'.js';
   renamed.set(file,target);
   aliases.set(basename(file),basename(target)+'?v='+id);
 }
 const references=new RegExp([...aliases.keys()].map(name=>name.replaceAll('.','\\.')).join('|'),'g');
 const finalized=new Map<string,string>();
 for(const [name,body] of contents){
   let text=body.replace(references,match=>aliases.get(match)!);
   const destination=renamed.get(name)??name;
   if(destination===slots.entry){
     for(const [mark,id] of Object.entries({__MWB_INSTALLED_VERSION__:base,__MWB_ACTIONS_VERSION__:keys.actions,__MWB_WRITING_VERSION__:keys.writing})){
       if(text.split(mark).length!==2)throw Error('DAILY_SHELL_VERSION_GUARD');
       text=text.replace(mark,id);
     }
     for(const id of Object.values(keys))if(!text.includes('desk-sections-'+id+'.js?v='+id))throw Error('DAILY_SHELL_ENTRY_MISMATCH');
   }
   finalized.set(destination,text);
 }
 // addAll is atomic. A rollback can serve a previous document with 200 OK
 // even while the current JS is still available. Pin each representation.
 const sri=(body:string|Buffer)=>'sha256-'+createHash('sha256').update(body).digest('base64');
 // A document can arrive just before a local rollback to a legacy script
 // that has no version guard. Let the browser reject that script directly.
 let document=finalized.get('index.html')!;
 for(const [attr,file] of [['src',slots.entry],['href',slots.style]]){
   const ref=attr+'="/'+file+version+'"';
   if(document.split(ref).length!==2)throw Error('DAILY_SHELL_REFERENCE_MISMATCH');
   document=document.replace(ref,ref+' integrity="'+sri(finalized.get(file)!)+'"');
 }
 finalized.set('index.html',document);
 const checks:Record<string,string>={};
 for(const [file,body] of finalized)if(file!=='sw.js')
   checks['/'+file]=sri(body);
 for(const file of ['favicon.svg','manifest.webmanifest'])
   checks['/'+file]=sri(readFileSync(resolve(folder,file)));
 checks['/']=checks['/index.html'];
 const worker=finalized.get('sw.js')!;
 if(!worker.includes('const INTEGRITY=null;'))throw Error('DAILY_SHELL_INTEGRITY_GUARD');
 finalized.set('sw.js',worker
   .replace(/^const NAME='mwb-shell-[a-f0-9]{16}'/,"const NAME='mwb-shell-"+version.slice(3,19)+"'")
   .replace('const INTEGRITY=null;','const INTEGRITY='+JSON.stringify(checks)+';'));
 for(const [file,text] of finalized)writeFileSync(resolve(folder,file),text);
 const targets=new Set(renamed.values());
 for(const name of renamed.keys())if(!targets.has(name))unlinkSync(resolve(folder,name));
}
export function workbenchPwa():Plugin{return {name:'workbench-offline-shell',apply:'build',
 config(){
   if(process.env.MWB_DAILY_CORE_WRITES!=='1')return;
   // One lazy file for the three web adapters, leaving the native core and
   // Capacitor's own plugin dispatch untouched.
   return {
     resolve:{alias:[{find:/^\.\/desk-views$/,replacement:fileURLToPath(new URL('./src/desk-controllers.tsx',import.meta.url))}]},
     build:{rolldownOptions:{output:{codeSplitting:{groups:[{
     name:'device-web',includeDependenciesRecursively:false,
     test:/@capacitor[\\/](?:app|browser|local-notifications)[\\/]dist[\\/]esm[\\/]web\.js$/,
   }]}}}}};
 },
 generateBundle(_options,bundle){
 const assets=Object.keys(bundle).filter(file=>/\.(?:js|css|html|svg|woff2)$/.test(file)).map(file=>'/'+file);
 const hash=createHash('sha256').update(JSON.stringify(assets)).update('d362').digest('hex').slice(0,16),files=['/','/index.html','/favicon.svg','/manifest.webmanifest',...assets];
 this.emitFile({type:'asset',fileName:'sw.js',source:String.raw`const NAME='mwb-shell-${hash}',FILES=${JSON.stringify([...new Set(files)])};
const INTEGRITY=null;
async function install(){
 const existed=await caches.has(NAME);
 try{
  const cache=await caches.open(NAME);
  const requests=INTEGRITY?FILES.map(key=>{
   const url=new URL(key,self.location.origin);
   const integrity=INTEGRITY[url.pathname];
   if(url.origin!==self.location.origin||!integrity)throw Error('DAILY_RESOURCE_UNKNOWN');
   return new Request(url,{integrity});
  }):FILES;
  await cache.addAll(requests);
  await self.skipWaiting();
 }catch(error){
  if(!existed)await caches.delete(NAME);
  throw error;
 }
}
self.addEventListener('install',event=>event.waitUntil(install()));
const daily=FILES.some(key=>/^\/assets\/index-[\w-]+\.js\?v=[0-9a-f]{20}$/.test(key));
const slots=new Set(FILES.filter(key=>key.startsWith('/assets/')).map(key=>key.split('?')[0]));
const legacyWeb=new Set(['/assets/web-DJJ4LcFW.js','/assets/web-Voyw-VO0.js','/assets/web-DRvOF2ZS.js']);
const isShell=name=>/^mwb-shell-[0-9a-f]{16}$/.test(name)&&name!==NAME;
function versioned(url){
 if(!daily||url.origin!==self.location.origin||!/^\?v=[0-9a-f]{20}$/.test(url.search))return false;
 return slots.has(url.pathname)||legacyWeb.has(url.pathname)||url.pathname==='/assets/desk-sections-'+url.search.slice(3)+'.js';
}
// An open document may still need its own code after clients.claim(). Only
// the immediately preceding shell keeps its versioned code. A retained shell
// has no index, so a rollback can promote it without relying on creation order.
async function retire(){
 let kept=false;
 for(const name of (await caches.keys()).filter(isShell).reverse()){
  if(daily&&!kept){
   const cache=await caches.open(name),requests=await cache.keys();
   if(requests.some(r=>r.url===self.location.origin+'/index.html')){
    const keep=requests.filter(r=>r.method==='GET'&&versioned(new URL(r.url)));
    if(keep.length&&keep.length<=slots.size){
      for(const r of requests)if(!keep.includes(r))await cache.delete(r,{ignoreVary:true});
      kept=true;
      continue;
    }
   }
  }
  await caches.delete(name);
 }
 await self.clients.claim();
}
async function earlier(request){
 for(const name of (await caches.keys()).filter(isShell)){
  const hit=await caches.match(request,{cacheName:name,ignoreVary:true});
  if(hit)return hit;
 }
 return fetch(request);
}
self.addEventListener('activate',event=>event.waitUntil(retire()));
self.addEventListener('notificationclick',event=>{
 const data=event.notification.data;
 if(data?.kind!=='workbench-reminder'||typeof data.actor!=='string'||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(data.rule))return;
 event.notification.close();
 event.waitUntil((async()=>{
   const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
   const app=windows.find(w=>{const u=new URL(w.url);return u.origin===self.location.origin&&['/','/index.html','/today','/tasks','/notes','/sync'].includes(u.pathname);});
   if(app){await app.focus();app.postMessage({kind:data.kind,actor:data.actor,rule:data.rule});}
   else await self.clients.openWindow('/sync#reminder='+encodeURIComponent(data.rule));
 })());
});
// A network navigation can return the document of a failed update. Respect
// server refusals and host redirects, then serve only the active installation
// for known, query-free screens. A successful update owns the next navigation.
const screens=new Set(['/','/index.html','/today','/tasks','/projects','/waiting','/notes','/sync','/knowledge','/umi','/inbox','/calendar','/professional','/trash']);
async function installedScreen(request){
 const installed=caches.match('/index.html',{cacheName:NAME,ignoreVary:true}).catch(()=>undefined);
 const response=await fetch(request).catch(()=>null);
 if(response&&(response.status!==200||response.redirected||response.type==='opaqueredirect'||
    !/^text\/html(?:;|$)/i.test(response.headers.get('content-type')||'')))return response;
 const page=await installed;
 if(page)return page;
 if(response){
   const bytes=await response.clone().arrayBuffer();
   const proof=await crypto.subtle.digest('SHA-256',bytes);
   if('sha256-'+btoa(String.fromCharCode(...new Uint8Array(proof)))===INTEGRITY['/index.html'])return response;
 }
 return new Response('工作台版本未就绪，请从桌面启动器重新打开。',{status:503,headers:{'content-type':'text/plain;charset=utf-8','cache-control':'no-store'}});
}
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url),key=url.pathname+url.search;
 if(request.method!=='GET'||url.origin!==self.location.origin||url.pathname==='/api'||url.pathname.startsWith('/api/')||url.pathname==='/native-authorize')return;
 if(url.search&&!FILES.includes(key)){
  if(request.mode!=='navigate'&&versioned(url))event.respondWith(earlier(request));
  return;
 }
 if(request.mode==='navigate'){
  if(!daily)event.respondWith(fetch(request).catch(()=>caches.open(NAME).then(cache=>cache.match('/index.html',{ignoreVary:true}))));
  else if(!url.search&&(screens.has(url.pathname)||/^\/workspaces\/[0-9a-f-]{36}\/notes$/i.test(url.pathname)))
    event.respondWith(installedScreen(request));
  return;
 }
 if(FILES.includes(key))event.respondWith(caches.open(NAME).then(cache=>cache.match(key,{ignoreVary:true}).then(hit=>hit||fetch(request))));
});`});
 },writeBundle(options,bundle){if(process.env.MWB_DAILY_CORE_WRITES==='1'&&options.dir)versionDailyShell(options.dir,bundle);}};}
