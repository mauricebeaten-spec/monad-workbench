import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const types = {'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml',
  '.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.ico':'image/x-icon',
  '.woff':'font/woff','.woff2':'font/woff2','.webp':'image/webp'};
const hop = ['connection','keep-alive','transfer-encoding','te','trailer','upgrade','proxy-connection',
  'proxy-authorization','proxy-authenticate','forwarded','x-mwb-web-proxy'];
function clean(headers) {
  const drop = new Set([...hop,...String(headers.connection || '').toLowerCase().split(',').map(x=>x.trim())]);
  return Object.fromEntries(Object.entries(headers).filter(([k])=>!drop.has(k) && !k.startsWith('x-forwarded-') && !k.startsWith('tailscale-')));
}
function end(res,status) {
  if (res.headersSent) return res.destroy();
  res.writeHead(status,{'cache-control':'no-store'});
  res.end();
}
function forward(req,res,port) {
  const headers = {...clean(req.headers),'x-mwb-web-proxy':'1'};
  const upstream = http.request({hostname:'127.0.0.1',port,method:req.method,path:req.url,headers}, response=>{
    res.writeHead(response.statusCode,{...clean(response.headers),'cache-control':'no-store'});
    response.on('error',()=>res.destroy());
    response.pipe(res);
  });
  upstream.setTimeout(105000,()=>upstream.destroy());
  upstream.on('error',()=>end(res,502));
  req.once('aborted',()=>upstream.destroy());
  req.once('error',()=>upstream.destroy());
  res.once('close',()=>{if(!res.writableEnded) upstream.destroy();});
  req.pipe(upstream);
}
export async function nativeWeb({dist,origin,apiPort,addonPort}) {
  const root = await fs.realpath(dist);
  await fs.access(path.join(root,'index.html'));
  return http.createServer({maxHeaderSize:16384,headersTimeout:15000,requestTimeout:30000}, async(req,res)=>{
    res.setHeader('x-content-type-options','nosniff');
    res.setHeader('referrer-policy','no-referrer');
    res.setHeader('content-security-policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    try {
      if (req.headers.host !== new URL(origin).host || req.headers.origin && req.headers.origin !== origin ||
          ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) return end(res,403);
      const raw = req.url.split('?',1)[0];
      if (!raw.startsWith('/') || raw.includes('//') || /[\\#\x00-\x1f]|%(?:2f|5c|25|2e)|(?:^|\/)\.{1,2}(?:\/|$)/i.test(raw) ||
          req.url.length > 4096) return end(res,400);
      const name = decodeURIComponent(raw);
      if (name === '/api' || name.startsWith('/api/')) {
        if (name !== raw) return end(res,400);
        if (/^\/api\/umi\/(?:enter|ready|desktop)(?:\/|$)/i.test(name)) return end(res,404);
        return forward(req,res,name.startsWith('/api/umi/') ? addonPort : apiPort);
      }
      if (!['GET','HEAD'].includes(req.method)) return end(res,405);
      if (name.split('/').some(part=>part.startsWith('.'))) return end(res,404);
      const spa = name === '/' || !path.extname(name) && String(req.headers.accept || '').includes('text/html');
      const file = path.join(root,spa ? 'index.html' : name);
      if (!types[path.extname(file)] || await fs.realpath(file) !== file || !file.startsWith(root+path.sep)) return end(res,404);
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size > 8*1024*1024) return end(res,404);
      const bytes = req.method === 'HEAD' ? undefined : await fs.readFile(file);
      res.writeHead(200,{'content-type':types[path.extname(file)],'cache-control':'no-cache','content-length':bytes?.length ?? stat.size});
      res.end(bytes);
    } catch (e) { end(res,e instanceof URIError ? 400 : e.code === 'ENOENT' ? 404 : 500); }
  });
}
