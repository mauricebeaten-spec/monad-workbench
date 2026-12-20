import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {openWorkbench} from './browser.mjs';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {launchFoundation} from './d362/foundation.mjs';
import {localAddon} from './c02-inbox.mjs';
import {execFile,execFileSync} from 'node:child_process';

const appRoot=path.resolve(import.meta.dirname,'..'),root=path.resolve(appRoot,'../../..');
const pipeTag=createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0,12);
const pipe='\\\\.\\pipe\\monad-workbench-4349-'+pipeTag;
const origin='http://127.0.0.1:4349',secret=path.join(root,'05-ops/secrets/umi-c02-shadow.env');
function ensureSecret(){
  if(!fs.existsSync(secret)){
    execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-File',path.join(appRoot,'local/init-secret.ps1'),'-Name','umi-c02-shadow'],{windowsHide:true,stdio:'ignore'});
  }
}
function proof(action,nonce){return createHmac('sha256',fs.readFileSync(secret)).update('Monad desktop '+action+' '+nonce).digest('hex');}
function lines(socket,read){
  let buf='';socket.setTimeout(4000,()=>socket.destroy());
  socket.on('data',chunk=>{buf+=chunk;if(buf.length>256){socket.destroy();return;}
    if(buf.endsWith('\n')){const s=buf.trimEnd();buf='';read(s);}
  });socket.on('error',()=>{});
}
function open(url,isolated=false){
  openWorkbench(url,{isolated,profile:path.join(root,'06-runtime/cache/umi/desktop-edge')});
}
async function existing(action){
  return new Promise((resolve,reject)=>{
    let connected=false;
    const s=net.createConnection(pipe);
    s.on('connect',()=>{connected=true;});
    s.on('error',e=>{if(!connected&&['ENOENT','ECONNREFUSED'].includes(e.code))resolve(false);else reject(Error('C02_CONTROL'));});
    lines(s,line=>{
      if(/^[a-f0-9]{64}$/.test(line)){try{s.write(action+' '+proof(action,line)+'\n');}catch{reject(Error('C02_CONTROL_KEY'));s.destroy();}}
      else if(line==='OK'){resolve(true);s.end();}else if(line==='DEAD'){resolve('DEAD');s.end();}else{s.destroy();reject(Error('C02_CONTROL'));}});
    s.on('close',()=>{if(connected)reject(Error('C02_CONTROL_CLOSED'));});
  });
}
export async function launchC02(options={}){
  const service=await launchFoundation({qa:options.qa===true,onUnexpectedExit:options.onUnexpectedExit,
    startAddon:({ownerId})=>localAddon(ownerId,options)});
  if(!options.qa && process.platform==='win32'){
    const worker=execFile(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-File',path.join(import.meta.dirname,'c063/vault-snapshot.ps1')],{windowsHide:true,
        env:{...process.env,PSModulePath:path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/Modules')}},
      error=>{if(error)console.error('UMI_OBSIDIAN_SNAPSHOT_INCOMPLETE');});
    worker.unref();
  }
  return service;
}
async function main(){
  ensureSecret();
  const args=process.argv.slice(2),action=args.includes('--stop')?'stop':args.includes('--isolated-browser')?'open-isolated':args.includes('--open')?'open':'status';
  const state=await existing(action);
  if(state===true){console.log(action==='stop'?'已请求关闭 Monad Workbench。':'Monad Workbench 已运行，已为你打开工作台。');return;}
  if(state==='DEAD'){
    if(action==='stop'){console.log('已清理失效的 Monad Workbench 进程。');return;}
    console.log('检测到上次残留的失效入口，正在自动重启 Monad Workbench…');
    await new Promise(r=>setTimeout(r,2500));
  }
  if(action==='stop'){console.log('Monad Workbench 尚未启动。');return;}
  console.log('正在启动 Monad Workbench (首次初始化约需 10-15 秒，请稍候)…');
  let done,cli;
  const server=net.createServer(socket=>{
    const nonce=randomBytes(32).toString('hex');socket.write(nonce+'\n');
    let used=false;
    lines(socket,async line=>{
      const match=/^(open|open-isolated|stop|status|ticket) ([a-f0-9]{64})$/.exec(line);
      if(used||!match){socket.destroy();return;}used=true;
      if(!timingSafeEqual(Buffer.from(match[2]),Buffer.from(proof(match[1],nonce)))){socket.destroy();return;}
      if(match[1]==='stop'){socket.end('OK\n');setImmediate(()=>void close());return;}
      const ok=await svc.checkHealth();
      if(!ok){socket.end('DEAD\n');setImmediate(()=>void close());return;}
      if(match[1]==='ticket'){socket.end('URL '+svc.issue(true)+'\n');return;}
      if(match[1].startsWith('open'))open(svc.issue(),match[1]==='open-isolated');
      socket.end('OK\n');
    });
  });
  const svc=await launchC02({onUnexpectedExit:()=>void close()});
  function close(){
    return done??=(async()=>{
      cli?.close();process.stdin.pause();
      await new Promise(resolve=>server.close(resolve));await svc.close();console.log('Monad Workbench 已关闭。');
    })();
  }
  try{
    const listening=once(server,'listening');server.listen(pipe);await listening;
    console.log('Monad Workbench 已启动　'+origin+'/today');
    if(action.startsWith('open'))open(svc.issue(),action==='open-isolated');
    if(!args.includes('--serve')){
      cli=createInterface({input:process.stdin,terminal:false});
      cli.on('line',s=>{if(!s.trim())open(svc.issue(),action==='open-isolated');else if(s.trim()==='q')void close();});
      cli.once('close',()=>{setImmediate(()=>void close());});
      console.log('回车打开工作台，输入 q 回车关闭。');
    }
    for(const sig of ['SIGINT','SIGTERM','SIGBREAK'])process.once(sig,()=>void close());
  }catch(e){await svc.close();throw e;}
}
if(import.meta.main)main().catch(e=>{console.error('Monad Workbench 启动未完成 · '+(/^[A-Z0-9_]+$/.test(e.message)?e.message:'C02_START_FAILED'));process.exitCode=1;});
