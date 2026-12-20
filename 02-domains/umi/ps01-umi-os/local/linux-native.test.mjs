import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {nativeWeb} from './linux-native-web.mjs';

test('Linux 原生同源入口分发 PWA、原 API 和受保护扩展', async t=>{
  const dist = await fs.mkdtemp(path.join(os.tmpdir(),'umi-native-web-'));
  t.after(()=>fs.rm(dist,{recursive:true,force:true}));
  await fs.writeFile(path.join(dist,'index.html'),'synthetic Umi');
  async function listen(server) {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
    return server.address().port;
  }
  const apiPort = await listen(http.createServer((req,res)=>{
    assert.equal(req.headers['x-mwb-web-proxy'],'1');
    assert.equal(req.headers['x-forwarded-for'],undefined);
    assert.equal(req.headers['tailscale-user-login'],undefined);
    res.setHeader('set-cookie',['first=synthetic; HttpOnly','second=synthetic; HttpOnly']);
    res.end('api');
  }));
  const addonPort = await listen(http.createServer((req,res)=>{
    res.writeHead(req.headers.cookie==='fixture=session' ? 200 : 401);
    res.end('addon');
  }));
  const origin = 'https://fixture.synthetic.ts.net';
  const port = await listen(await nativeWeb({dist,origin,apiPort,addonPort}));
  const get=(name,headers={},method='GET')=>new Promise((resolve,reject)=>{
    http.request({hostname:'127.0.0.1',port,path:name,method,headers:{host:'fixture.synthetic.ts.net',...headers}},res=>{
      const chunks=[];
      res.on('data',v=>chunks.push(v));
      res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString(),headers:res.headers}));
    }).on('error',reject).end();
  });
  assert.equal((await get('/umi',{accept:'text/html'})).body,'synthetic Umi');
  const auth=await get('/api/v1/csrf',{'x-forwarded-for':'untrusted','x-mwb-web-proxy':'spoof','tailscale-user-login':'spoof'});
  assert.equal(auth.body,'api');
  assert.equal(auth.headers['set-cookie'].length,2);
  assert.equal((await get('/api/umi/tasks')).status,401);
  assert.equal((await get('/api/umi/tasks',{cookie:'fixture=session'})).status,200);
  for(const header of [{origin:'https://other.invalid'},{host:'other.invalid'},{'sec-fetch-site':'cross-site'}])
    assert.equal((await get('/api/umi/tasks',header)).status,403);
  for(const route of ['/api/umi/enter','/api/umi/ready','/api/umi/desktop/stations/2','/.env'])
    assert.equal((await get(route)).status,404);
  for(const route of ['/%61pi/umi/state','//outside','/x/../index.html','/%2e%2e/file'])
    assert.equal((await get(route)).status,400);
  assert.equal((await get('/umi',{},'POST')).status,405);
});
