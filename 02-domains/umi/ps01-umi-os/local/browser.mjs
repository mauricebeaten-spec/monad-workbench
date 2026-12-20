import path from 'node:path';
import {spawn} from 'node:child_process';

export function browserCommand(url,{isolated=false,profile,platform=process.platform}={}){
  const target=new URL(url);
  if(target.origin!=='http://127.0.0.1:4349'||!['/today','/umi'].includes(target.pathname)||target.search||!/^#[a-f0-9]{64}$/.test(target.hash))
    throw Error('INVALID_LOCAL_ENTRY');
  if(isolated)return [platform==='win32'?path.join(process.env['ProgramFiles(x86)']||'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe'):'microsoft-edge',
    ['--user-data-dir='+profile,'--no-first-run','--disable-sync','--disable-extensions','--app='+url]];
  if(platform==='win32')return [path.join(process.env.SystemRoot||'C:/Windows','System32/rundll32.exe'),['url.dll,FileProtocolHandler',url]];
  return [platform==='darwin'?'open':'xdg-open',[url]];
}
export function openWorkbench(url,options){
  const [command,args]=browserCommand(url,options);
  const child=spawn(command,args,{stdio:'ignore',windowsHide:true,detached:true});
  child.on('error',()=>console.error('浏览器打开失败，请从本机桌面入口重试。'));
  child.unref();
}
