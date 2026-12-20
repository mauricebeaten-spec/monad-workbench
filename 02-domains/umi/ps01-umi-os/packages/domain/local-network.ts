import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import {AsyncLocalStorage} from 'node:async_hooks';
let installed=false,proxyEnabled=false;
export const networkStats={blockedHttpAttempts:0,blockedSocketAttempts:0};
const qwenSocket=new AsyncLocalStorage<{host:string;port:number}>();
const wechatSocket=new AsyncLocalStorage<{host:string;port:number}>();
const qwenDefault='https://dashscope.aliyuncs.com/compatible-mode/v1';

export type WechatChannel = 'wecom' | 'pushplus' | 'serverchan';
export type WechatMessage = {title:string;text:string};
export const wechatChannels = ['wecom','pushplus','serverchan'] as const;

// Only accept a secret, or the precise enterprise-WeChat URL displayed by its
// administration screen. Neither the HTTP request nor a persisted value can
// supply the destination host, an arbitrary path, an extra parameter, or a port.
export function wechatSecret(channel:WechatChannel,input:unknown):string {
  if(typeof input !== 'string' || input.length>512)throw Error('WECHAT_INVALID_TARGET');
  const raw=input.trim();
  const key=channel==='wecom'
    ? (/^https:\/\/qyapi\.weixin\.qq\.com(?::443)?\/cgi-bin\/webhook\/send\?key=([A-Za-z0-9_-]+)$/u.exec(raw)?.[1] ?? raw)
    : raw;
  if(!wechatChannels.includes(channel) || !/^[A-Za-z0-9_-]{8,128}$/u.test(key))throw Error('WECHAT_INVALID_TARGET');
  return key;
}

type WechatDelegate=(channel:WechatChannel,secret:string,message:WechatMessage)=>Promise<unknown>;
let wechatDelegate:WechatDelegate|undefined;
export function setWechatDelegate(delegate:WechatDelegate){
  if(wechatDelegate)throw Error('WECHAT_DELEGATE_ALREADY_SET');
  wechatDelegate=delegate;
}
export async function postWechatMessage(channel:WechatChannel,secret:string,message:WechatMessage,testPort?:number):Promise<void>{
  const key=wechatSecret(channel,secret);
  if(wechatDelegate && testPort===undefined){await wechatDelegate(channel,key,message);return;}
  const title=message.title, content=message.text;
  const targets={
    wecom:['qyapi.weixin.qq.com','/cgi-bin/webhook/send?key='+key],
    pushplus:['www.pushplus.plus','/send'],
    serverchan:['sctapi.ftqq.com','/'+key+'.send'],
  };
  let [host,requestPath]=targets[channel];
  let port=443, transport:typeof http|typeof https=https;
  if(testPort!==undefined){
    // Test construction injects the bound loopback port. Production never
    // passes it and shares e2e/app48, so that profile alone cannot enable it.
    if(process.env.MWB_WECHAT_LOOPBACK_FIXTURE!=='synthetic'||process.env.MWB_PROFILE!=='e2e'||process.env.MWB_P04_TEST_APPROVAL!=='app48'||
       process.env.MWB_SERVICE_ID||!Number.isInteger(testPort)||testPort<1024||testPort>65535)throw Error('WECHAT_MOCK_REFUSED');
    host='127.0.0.1';port=testPort;transport=http;
  }
  const body=channel==='wecom'?JSON.stringify({msgtype:'text',text:{content:title+'\n'+content}}):
    channel==='pushplus'?JSON.stringify({token:key,title,content,template:'txt'}):
    new URLSearchParams({title,desp:content}).toString();
  if(Buffer.byteLength(body)>16*1024)throw Error('WECHAT_MESSAGE_LIMIT');
  const contentType=channel==='serverchan'?'application/x-www-form-urlencoded':'application/json';
  return wechatSocket.run({host,port},()=>new Promise<void>((resolve,reject)=>{
    let timer:ReturnType<typeof setTimeout>;
    const fail=(code:string)=>{clearTimeout(timer);reject(Error(code));};
    const req=transport.request({hostname:host,port,path:requestPath,method:'POST',agent:false,maxHeaderSize:16*1024,
      headers:{'content-type':contentType+'; charset=utf-8','content-length':Buffer.byteLength(body)}},res=>{
      if(!res.statusCode || res.statusCode<200 || res.statusCode>=300){
        fail('WECHAT_UPSTREAM_REJECTED');res.destroy();return;
      }
      let size=0;
      const chunks:Buffer[]=[];
      res.on('data',(chunk:Buffer)=>{
        size+=chunk.length;
        if(size>16*1024){fail('WECHAT_RESPONSE_LIMIT');res.destroy();return;}
        chunks.push(chunk);
      });
      res.once('error',()=>fail('WECHAT_UNAVAILABLE'));
      res.once('aborted',()=>fail('WECHAT_UNAVAILABLE'));
      res.once('end',()=>{
        try {
          const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const ok=channel==='wecom'?value.errcode===0:channel==='pushplus'?value.code===200:value.code===0;
          if(!ok)throw Error();
          clearTimeout(timer);resolve();
        } catch {fail('WECHAT_UPSTREAM_REJECTED');}
      });
    });
    timer=setTimeout(()=>{fail('WECHAT_TIMEOUT');req.destroy();},10_000);
    req.once('error',()=>fail('WECHAT_UNAVAILABLE'));
    req.end(body);
  }));
}

export function qwenEndpoint(base=qwenDefault):URL|undefined{
  let url:URL;
  try{url=new URL(base);}catch{return;}
  const path=url.pathname.replace(/\/$/u,'');
  const test=url.protocol==='http:' && url.hostname==='127.0.0.1' &&
    ['/v1','/compatible-mode/v1'].includes(path);
  const mainland=url.protocol==='https:' && url.hostname==='dashscope.aliyuncs.com' && !url.port &&
    path==='/compatible-mode/v1';
  if(!(test || mainland) || url.username || url.password || url.search || url.hash)return;
  url.pathname=path+'/chat/completions';
  return url;
}
export function withQwenSocket<T>(url:URL,operation:()=>T):T{
  if(process.env.AI_PROVIDER!=='qwen' || qwenEndpoint(process.env.QWEN_BASE_URL)?.href!==url.href)
    throw Error('QWEN_EGRESS_REFUSED');
  const port=Number(url.port || (url.protocol==='http:'?80:443));
  return qwenSocket.run({host:url.hostname,port},operation);
}
export function installLocalNetworkBoundary(testOnlyProxy?:{attempt:string;port:number}){
  // The combined TEST_ONLY API/Vite host needs precisely its fixed loopback
  // proxy endpoint. Other callers keep the original database/IPC-only policy.
  if(testOnlyProxy&&(testOnlyProxy.port!==4348||!process.connected||process.env.MWB_PROFILE!=='e2e'||process.env.MWB_P04_TEST_APPROVAL!=='app48'||testOnlyProxy.attempt!==process.env.MWB_TEST_ATTEMPT_ID||!(/^[a-f0-9]{32}$/).test(testOnlyProxy.attempt)||!(/^[a-f0-9]{32}$/).test(process.env.MWB_TEST_RESOURCE_FENCE||'')))throw Error('TEST_ONLY_PROXY_ADMISSION_REQUIRED');
  if(installed){if(Boolean(testOnlyProxy)!==proxyEnabled)throw Error('NETWORK_POLICY_ALREADY_INSTALLED');return;}
  installed=true;proxyEnabled=Boolean(testOnlyProxy);
 // General HTTP stays closed. Only these adapters bind their exact destination.
 globalThis.fetch=async()=>{networkStats.blockedHttpAttempts++;throw new Error('P01_HTTP_EGRESS_DISABLED');};
 const original=net.Socket.prototype.connect;
 net.Socket.prototype.connect=function(this:net.Socket,...args:any[]):net.Socket{
  const input=Array.isArray(args[0])?args[0][0]:args[0];
  const options=typeof input==='object'?input:{port:input,host:args[1]};
  const localPipe=typeof options?.path==='string'&&options.path.startsWith('\\\\.\\pipe\\');
  const localDatabase=Number(options?.port)===55455&&['127.0.0.1','localhost','::1'].includes(String(options?.host));
  const localApiProxy=proxyEnabled&&!options?.path&&Number(options?.port)===4348&&options?.host==='127.0.0.1';
  const approved=qwenSocket.getStore();
  const qwen=approved&&!options?.path&&options?.host===approved.host&&Number(options?.port)===approved.port;
  const selected=wechatSocket.getStore();
  const wechat=selected&&!options?.path&&options?.host===selected.host&&Number(options?.port)===selected.port;
  if(!localPipe&&!localDatabase&&!localApiProxy&&!qwen&&!wechat){networkStats.blockedSocketAttempts++;throw new Error('P01_SOCKET_EGRESS_DISABLED');}
  return original.apply(this,args as any);
 } as typeof net.Socket.prototype.connect;
}
