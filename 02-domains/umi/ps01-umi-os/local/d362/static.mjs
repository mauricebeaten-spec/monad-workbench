// Static delivery of the existing built UI; authentication and all writes stay in the original API.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.ico':'image/x-icon'};
const hop=new Set(['connection','keep-alive','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','upgrade','forwarded','x-forwarded-host','x-forwarded-proto','x-forwarded-for','x-mwb-web-proxy']);
function headers(input){const extra=new Set(String(input.connection||'').toLowerCase().split(',').map(v=>v.trim()));return Object.fromEntries(Object.entries(input).filter(([key])=>!hop.has(key.toLowerCase())&&!extra.has(key.toLowerCase())));}
export function webUpstreamHeaders(input){return {...headers(input), 'x-mwb-web-proxy':'1'};}

// The daily build reuses the same filenames across versions. Validate the
// actual bytes, even after a rollback that preserved file size and mtime.
const validator=body=>'"'+createHash('sha256').update(body).digest('hex')+'"';
function ifNoneMatches(value='',tag){
 return value==='*'||value.split(',').some(item=>item.trim().replace(/^W\//,'')===tag);
}

// The desktop launcher issues one-use tickets on 127.0.0.1. The browser redeems
// them on localhost so its host-only Umi session cannot be sent to a source desk.
let localBridge=false;
export function useLocalBridgeHost(enabled){localBridge=enabled===true;}
const internalHost='127.0.0.1:4349',browserHost='localhost:4349';
const umiCookies=['mwb_e2e.session_token','mwb_e2e.session_data','mwb_e2e.dont_remember','mwb_e2e.csrf'];
export async function webServer(root,workbench){
 root=await fs.realpath(root);
 const server=http.createServer({maxHeaderSize:16384,requestTimeout:30000,headersTimeout:15000},async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  const reject=(code)=>{if(!res.headersSent)res.writeHead(code,{'Content-Type':'text/plain','Cache-Control':'no-store'});res.end(String(code));};
  try{
   const host=req.headers.host;
   if(host!==internalHost&&!(localBridge&&host===browserHost)||req.headers.origin&&req.headers.origin!=='http://'+host||['cross-site','same-site'].includes(String(req.headers['sec-fetch-site'])))return reject(403);
   if(!req.url?.startsWith('/')||req.url.startsWith('//')||req.url.includes('\\')||req.url.length>4096)return reject(400);
   const url=new URL(req.url,'http://127.0.0.1');
   const api=url.pathname==='/api'||url.pathname.startsWith('/api/');
   if(localBridge&&host===internalHost&&!api&&['GET','HEAD'].includes(req.method)&&
     (['/','/today','/umi'].includes(url.pathname)||String(req.headers.accept??'').includes('text/html'))){
     res.writeHead(307,{Location:'http://'+browserHost+url.pathname+url.search,'Cache-Control':'no-store',
       'Set-Cookie':umiCookies.map(name=>name+'=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0')});res.end();return;
   }
   if(localBridge&&host===internalHost&&api&&!['GET','HEAD'].includes(req.method))return reject(403);
   const forward=webUpstreamHeaders(req.headers);
   if(localBridge&&host===browserHost){forward.host=internalHost;if(forward.origin)forward.origin='http://'+internalHost;}
   if(url.pathname==='/api'||url.pathname.startsWith('/api/')){
    if(!url.pathname.startsWith('/api/umi/')||url.pathname==='/api/umi/enter'){
      let size=0;const chunks=[];
      for await(const chunk of req){size+=chunk.length;if(size>24*1024*1024)return reject(413);chunks.push(chunk);}
      const response=await workbench(req.method,req.url,forward,Buffer.concat(chunks));
      const outgoing=headers(response.headers);
      if(localBridge&&host===internalHost)delete outgoing['set-cookie'];
      res.writeHead(response.status,outgoing);res.end(Buffer.from(response.body||'','base64'));return;
    }
    const upstream=http.request({hostname:'127.0.0.1',port:4351,path:req.url,method:req.method,headers:forward},response=>{
     res.writeHead(response.statusCode||502,headers(response.headers));response.on('error',()=>res.destroy());response.pipe(res);
    });
    upstream.setTimeout(url.pathname.startsWith('/api/umi/desktop/')?190000:url.pathname.startsWith('/api/umi/ai/')?100000:30000,()=>upstream.destroy());
    upstream.on('error',()=>reject(502));req.on('aborted',()=>upstream.destroy());res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});
    req.on('error',()=>upstream.destroy());req.pipe(upstream);return;
   }
   if(!['GET','HEAD'].includes(req.method))return reject(405);
   const name=decodeURIComponent(url.pathname);if(name.includes('\0')||name.includes('\\'))return reject(400);
   let file=name==='/' ? path.join(root,'index.html') : path.resolve(root,'.'+name);
   if(file!==root&&!file.startsWith(root+path.sep))return reject(403);
   try{if(!(await fs.stat(file)).isFile())throw Error('NOT_FILE');}
   catch(error){if(path.extname(name)||!String(req.headers.accept||'').includes('text/html'))return reject(404);file=path.join(root,'index.html');}
   const real=await fs.realpath(file);if(!real.startsWith(root+path.sep)||real!==file)return reject(403);
   const stat=await fs.stat(real);if(!stat.isFile()||stat.size>4*1024*1024)return reject(403);
   const body=await fs.readFile(real);
   if(/^\/assets\/index-[\w-]{1,64}\.(js|css)$/.test(name)){
    const tag=validator(body);
    res.setHeader('ETag',tag);
    if(ifNoneMatches(req.headers['if-none-match'],tag)){
     res.writeHead(304,{'Cache-Control':'no-cache'});res.end();return;
    }
   }
   res.writeHead(200,{'Content-Type':types[path.extname(real)]||'application/octet-stream','Content-Length':body.length,'Cache-Control':'no-cache'});res.end(req.method==='HEAD'?undefined:body);
  }catch{reject(502);}
 });
 return server;
}

