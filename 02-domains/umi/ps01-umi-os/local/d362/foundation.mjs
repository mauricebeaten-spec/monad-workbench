import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes,timingSafeEqual,createHash} from 'node:crypto';
import {createInterface} from 'node:readline';
import fs from 'node:fs/promises';
import path from 'node:path';
import {once} from 'node:events';
import {canonical,wechatConfigDigest} from './legacy-contract.mjs';
import {dispatchOutbound} from './outbound-host.mjs';
import {createOutboundRouter} from './outbound-router.mjs';
import {webServer} from './static.mjs';

const app=path.resolve(import.meta.dirname,'../..');
const repoRoot=path.resolve(app,'../../..');
const cache=path.join(repoRoot,'06-runtime/cache/umi-foundation');
const origin='http://127.0.0.1:4349';
const privateDir=path.join(app,'.local-c02-workbench','legacy-snapshots');
const readMarker=async name=>JSON.parse(await fs.readFile(path.join(privateDir,name),'utf8'));
async function localSender(owner){
  try{const marker=await readMarker('wechat-local-sender.json');return marker.localOwner===owner&&!process.argv.includes('--wechat-standby');}
  catch{return false;}
}
const wsl=file=>'/mnt/'+file[0].toLowerCase()+file.slice(2).replaceAll('\\','/');

async function guest(qa,onUnexpectedExit){
  const pins=JSON.parse(await fs.readFile(new URL('./tools.json',import.meta.url),'utf8'));
  for(const [name,expected] of Object.entries(pins)){
    const source=await fs.readFile(path.join(cache,'tools',name));
    if(createHash('sha256').update(source).digest('hex')!==expected)throw Error('C02_OFFLINE_TOOL_CHANGED');
  }
  const child=spawn('wsl.exe',['--system','--user','root','--exec','/usr/bin/unshare','--mount','--net','--ipc','--pid','--fork',
    '/bin/sh',wsl(path.join(app,'local/d362/guest.sh')),wsl(app),wsl(cache),qa?'qa':'desktop'],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  const pending=new Map();let readyOwner,sequence=0,exited=false,intentionalStop=false,diagnostic='C02_GUEST_EXIT',readySettled=false;
  child.stdin.on('error',()=>{});
  child.stderr.on('data',chunk=>{
    const match=chunk.toString().match(/(?:C02_START |RuntimeError: |^)(C02_[A-Z0-9_]+|[A-Z0-9_]{3,70})(?=\s|$)/m);
    if(match)diagnostic=match[1];
  });
  const lineReader=createInterface({input:child.stdout,crlfDelay:Infinity});
  const {promise:ready,resolve:reportReady,reject:rejectReady}=Promise.withResolvers();
  const pipeOpen=()=>!exited&&!intentionalStop&&child.stdin.writable&&child.stdout.readable&&
    child.exitCode===null&&child.signalCode===null;
  const outbound=createOutboundRouter({
    enabled:kind=>!qa&&readySettled&&pipeOpen()&&(kind!=='wechat'||!process.argv.includes('--wechat-standby')),
    allowSender:()=>localSender(readyOwner),
    dispatch:dispatchOutbound,
    answer:message=>{if(pipeOpen())child.stdin.write(JSON.stringify(message)+'\n');}
  });
  child.once('exit',outbound.close);
  const done=once(child,'close').then(()=>{},()=>{}).finally(()=>{
    outbound.close();
    exited=true;rejectReady(Error(diagnostic));for(const item of pending.values())item.reject(Error(diagnostic));pending.clear();
    if(!intentionalStop&&readySettled)setImmediate(()=>onUnexpectedExit?.());
  });
  lineReader.on('line',line=>{
    if(!line.startsWith('{'))return;
    // Keep wide source numbers exact for the owner's read-only detail response.
    let m;try{m=JSON.parse(line,(_k,v,ctx)=>typeof v==='number'&&
      (!Number.isFinite(v)||Number.isInteger(v)&&!Number.isSafeInteger(v)||JSON.stringify(v)!==ctx.source)?ctx.source:v);}catch{return;}
    if(typeof m.outboundId==='string' && /^[0-9a-f-]{36}$/.test(m.outboundId)){
      void outbound.accept(m);
      return;
    }
    if(!readySettled&&m.ready&&m.migrations===52&&m.postgres===17&&/^[0-9a-f-]{36}$/.test(m.ownerId)){readyOwner=m.ownerId;readySettled=true;reportReady(m);return;}
    const req=pending.get(m.id);if(!req)return;pending.delete(m.id);
    if(m.error)req.reject(Error(m.error));else req.resolve(m.data);
  });
  const startTimer=setTimeout(()=>rejectReady(Error('C02_GUEST_START_TIMEOUT')),120000);
  async function exitedWithin(ms){
    let timer;
    try {return await Promise.race([done.then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),ms);})]);}
    finally{clearTimeout(timer);}
  }
  async function close(){
    outbound.close();
    intentionalStop=true;
    if(!exited&&!child.stdin.destroyed)child.stdin.end(JSON.stringify({stop:true})+'\n');
    if(!await exitedWithin(20000)){
      child.kill();
      if(!await exitedWithin(3000))throw Error('C02_WSL_EXIT_TIMEOUT');
    }
  }
  let info;
  try{info=await ready;}catch(error){await close();throw error;}finally{clearTimeout(startTimer);}
  function rpc(message){
    if(exited||child.stdin.destroyed||pending.size>=96)return Promise.reject(Error('C02_GUEST_BUSY_OR_OFFLINE'));
    const id=++sequence,request=Promise.withResolvers();pending.set(id,request);
    // A committed merge must report its final receipt even on large inputs.
    // Guest close rejects pending requests; snapshot and lock waits are bounded inside it.
    const timeout=message.legacyMerge?undefined:setTimeout(()=>{pending.delete(id);request.reject(Error('C02_UPSTREAM_TIMEOUT'));},45000);
    child.stdin.write(JSON.stringify({...message,id})+'\n',err=>{if(err){pending.delete(id);request.reject(Error('C02_GUEST_CLOSED'));}});
    return request.promise.finally(()=>clearTimeout(timeout));
  }
  const healthy=()=>!exited&&!child.stdin.destroyed;
  return {ownerId:info.ownerId,rpc,healthy,close,stopOutbound:outbound.close};
}

export async function launchFoundation({startAddon,qa=false,onUnexpectedExit}={}){
  let front,addon,closing;
  const linux=await guest(qa,()=>void close().finally(()=>onUnexpectedExit?.()));
  let ticket,until=0,nativeEntry=false;
  const json=(status,payload)=>({status,headers:{'content-type':'application/json','cache-control':'no-store'},body:Buffer.from(JSON.stringify(payload)).toString('base64')});
  const send=(method,path,headers,body)=>linux.rpc({method,path,headers,body:body.toString('base64')});
  async function serve(method,raw,headers,body){
    const pathname=new URL(raw,origin).pathname;
    if(pathname!=='/api/umi/enter')return send(method,raw,headers,body);
    let supplied;
    try{supplied=JSON.parse(body).ticket;}catch{}
    if(method!=='POST'||headers.origin!==origin||!ticket||Date.now()>=until||typeof supplied!=='string'||!/^[a-f0-9]{64}$/.test(supplied)||!timingSafeEqual(Buffer.from(ticket),Buffer.from(supplied)))return json(403,{error:'TICKET_REJECTED'});
    ticket=undefined;
    const desktop=nativeEntry;nativeEntry=false;
    const login=await linux.rpc({login:true});
    const signIn=await send('POST','/api/auth/sign-in/email',{...headers,'content-type':'application/json'},Buffer.from(JSON.stringify(login)));
    if(signIn.status!==200||!signIn.headers['set-cookie'])return json(signIn.status===200?403:signIn.status,{error:'LOGIN_FAILED'});
    const result=json(200,{ok:true,desktop});result.headers['set-cookie']=signIn.headers['set-cookie'];return result;
  }
  async function close(){
    linux.stopOutbound();
    return closing??=(async()=>{
      try{
        if(front?.listening)await new Promise((resolve,reject)=>front.close(err=>err?reject(err):resolve()));
        if(typeof addon==='function')await addon();else await addon?.close();
      }finally{await linux.close();}
    })();
  }
  try{
    front=await webServer(path.join(app,'apps/web/dist'),serve);
    const listening=once(front,'listening');front.listen(4349,'127.0.0.1');await listening;
    if(startAddon)addon=await startAddon({ownerId:linux.ownerId,origin,authBase:origin,
      async mergeLegacy(bundle){
        try{
          const shell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
          await promisify(execFile)(shell,['-NoProfile','-NonInteractive','-File',
            path.join(app,'local/d362/private-snapshots.ps1'),'-Mode',qa?'qa':'desktop'],{windowsHide:true});
        }catch{throw Error('C063_SNAPSHOT_DACL');}
        const localSender=await fs.readFile(path.join(privateDir,'wechat-local-sender.json'),'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
        const result=await linux.rpc({legacyMerge:bundle,localOwnsWechat:localSender?.owner===bundle.ownerId});
        if(!qa&&process.argv.includes('--wechat-standby')&&result.wechat?.configured&&result.wechat.enabled&&bundle.wechat?.[bundle.ownerId]?.enabled){
          const digest=createHash('sha256').update(canonical(bundle.wechat[bundle.ownerId])).digest('hex');
          const tmp=path.join(privateDir,'wechat-staged-'+randomBytes(12).toString('hex')+'.tmp');
          await fs.writeFile(tmp,JSON.stringify({digest,config:wechatConfigDigest(bundle.wechat[bundle.ownerId]),owner:bundle.ownerId,localOwner:linux.ownerId}),{flag:'wx',flush:true});
          await fs.rename(tmp,path.join(privateDir,'wechat-handover-staged.json'));
        }
        return result;
      },
      lookupLegacy:query=>linux.rpc({legacyLookup:query}),
    });
    async function checkHealth(){
      if(!linux.healthy())return false;
      const r=await send('GET','/api/v1/csrf',{host:'127.0.0.1:4349'},Buffer.alloc(0)).catch(()=>null);
      return Boolean(r&&r.status===200);
    }
    async function verifyWechat(active){
      try{
        const staged=await readMarker('wechat-handover-staged.json');
        if(staged.localOwner!==linux.ownerId||active!==await localSender(linux.ownerId))return false;
        return await linux.rpc({checkWechat:staged.config});
      }catch{return false;}
    }
    return {ownerId:linux.ownerId,healthy:linux.healthy,checkHealth,verifyWechat,issue(native=false){ticket=randomBytes(32).toString('hex');nativeEntry=native===true;until=Date.now()+60000;return origin+'/today#'+ticket;},close};
  }catch(error){await close();throw error;}
}
