import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {webServer} from './d362/static.mjs';

const script='/assets/index-Example.js';
const sheet='/assets/index-Example.css';
const original=Buffer.from('console.info("synthetic A");\n'.repeat(3072));
const style=Buffer.from('.example{padding:10px}\n'.repeat(720));
const browserHeaders={'accept-encoding':'gzip, deflate, br'};
const etagFor=tag=>({'if-none-match':tag});

function localPath(url){
  const key=new URL(url,'http://127.0.0.1').pathname;
  if(key==='/api'||key.startsWith('/api/'))assert.equal(key,'/api/v1/me','unregistered synthetic API');
  return url;
}

async function fixture(t){
  const folder=await fs.mkdtemp(path.join(await fs.realpath(tmpdir()),'workbench-static-'));
  const assets=path.join(folder,'assets');
  const files=new Map([[script,original],[sheet,style],['/index.html','<!doctype html>'],
    ['/sw.js',original],['/manifest.webmanifest','{}'],['/assets/web-Other.js',original]]);
  const upstream=[];
  let server;
  t.after(async()=>{
    if(server?.listening)await new Promise(resolve=>server.close(resolve));
    assert.equal(await fs.realpath(folder),folder);
    for(const name of files.keys())await fs.rm(path.join(folder,name),{force:true});
    await fs.rmdir(assets);
    await fs.rmdir(folder);
  });
  await fs.mkdir(assets);
  for(const [name,data] of files)await fs.writeFile(path.join(folder,name),data,{flag:'wx'});
  server=await webServer(folder,async (method,url,headers)=>{
    upstream.push({method,url,headers});
    return {status:200,headers:{'content-type':'application/json','cache-control':'no-store'},
      body:Buffer.from('{"data":"local fixture"}').toString('base64')};
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const read=(url=script,headers={},method='GET')=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:localPath(url),method,
      agent:false,headers:{host:'127.0.0.1:4349',...headers}},res=>{
      const chunks=[];
      res.on('error',reject).on('data',buf=>chunks.push(buf));
      res.on('end',()=>resolve({code:res.statusCode,h:res.headers,body:Buffer.concat(chunks)}));
    });
    req.on('error',reject).setTimeout(6000,()=>req.destroy(Error('read timeout'))).end();
  });
  return {read,folder,upstream};
}

test('D362 script and CSS validators identify the exact bytes served',async t=>{
  const {read}=await fixture(t);
  for(const [name,source] of [[script,original],[sheet,style]]){
    const url=name+'?v=00000000000000000000';
    const response=await read(url,browserHeaders);
    assert.equal(response.code,200);
    assert.deepEqual(response.body,source);
    assert.equal(response.h['content-encoding'],undefined);
    assert.equal(response.h.etag,'"'+createHash('sha256').update(source).digest('hex')+'"');
    assert.equal(Number(response.h['content-length']),source.length);
    assert.match(response.h['cache-control'],/no-cache/);
    assert.equal(response.h['x-content-type-options'],'nosniff');
    assert.match(response.h['content-security-policy'],/default-src 'self'/);
    assert.equal((await read(url,etagFor(response.h.etag))).code,304);
  }
});

test('HEAD mirrors GET and matching conditions return no bytes, including weak lists',async t=>{
  const {read}=await fixture(t);
  for(const headers of [browserHeaders,{}]){
    const get=await read(script,headers);
    const tag=get.h.etag;
    const head=await read(script,headers,'HEAD');
    assert.equal(head.code,200);
    assert.equal(head.body.length,0);
    for(const key of ['content-length','content-encoding','etag','vary','cache-control','content-type'])
      assert.equal(head.h[key],get.h[key],key);
    for(const method of ['GET','HEAD']){
      for(const candidate of [tag,'*','"other,tag", W/'+tag+', "last"']){
        const match=await read(script,{...headers,...etagFor(candidate)},method);
        assert.equal(match.code,304);
        assert.equal(match.body.length,0);
        assert.equal(match.h.etag,tag);
        assert.equal(match.h['content-length'],undefined);
        assert.equal(match.h['cache-control'],get.h['cache-control']);
      }
      const miss=await read(script,{...headers,...etagFor('"nope"')},method);
      assert.equal(miss.code,200);
    }
  }
});

test('a validator for another asset never substitutes content or matches a substring',async t=>{
  const {read}=await fixture(t);
  const old=(await read(sheet)).h.etag;
  const js=(await read(script)).h.etag;
  for(const value of [old,'"prefix-'+js.slice(1),'W/'+old+', "other,tag"']){
    const answer=await read(script,etagFor(value));
    assert.equal(answer.code,200);
    assert.deepEqual(answer.body,original);
  }
});

test('same size and mtime replacement cannot serve stale JS and parallel tabs agree',async t=>{
  const {read,folder}=await fixture(t);
  const f=path.join(folder,script);
  const at=new Date('2026-01-02T12:00:00.000Z');
  await fs.utimes(f,at,at);
  const initial=await read(script,browserHeaders);
  const other=Buffer.from(original.toString().replaceAll('synthetic A','synthetic B'));
  assert.equal(other.length,original.length);
  await fs.writeFile(f,other);
  await fs.utimes(f,at,at);
  const requests=Array.from({length:16},(_,n)=>read(script+'?v='+String(n).padStart(20,'0'),
    {...browserHeaders,...etagFor(initial.h.etag)}));
  const responses=await Promise.all(requests);
  assert.equal(new Set(responses.map(r=>r.h.etag)).size,1);
  for(const item of responses){
    assert.equal(item.code,200);
    assert.notEqual(item.h.etag,initial.h.etag);
    assert.deepEqual(item.body,other);
  }
  await fs.writeFile(f,original);
  const rollback=await read(script,{...browserHeaders,...etagFor(responses[0].h.etag)});
  assert.equal(rollback.h.etag,initial.h.etag);
  assert.deepEqual(rollback.body,original);
  await fs.unlink(f);
  assert.equal((await read(script,{...browserHeaders,...etagFor(initial.h.etag)})).code,404);
});

test('no response cache across roots, API, worker, navigation or unsupported paths',async t=>{
  const first=await fixture(t);
  const second=await fixture(t);
  const prime=await first.read(script,browserHeaders);
  await fs.writeFile(path.join(second.folder,script),style);
  const other=await second.read(script,browserHeaders);
  assert.notEqual(prime.h.etag,other.h.etag);
  const headers={...browserHeaders,...etagFor('*'),accept:'text/html'};
  for(const url of ['/','/today','/index.html','/sw.js','/manifest.webmanifest','/assets/web-Other.js']){
    const x=await first.read(url,headers);
    assert.equal(x.code,200);
    assert.equal(x.h['cache-control'],'no-cache');
    assert.equal(x.h.etag,undefined);
    assert.equal(x.h['content-encoding'],undefined);
  }
  assert.equal(first.upstream.length,0);
  const api=await first.read('/api/v1/me',headers);
  assert.equal(api.code,200);
  assert.equal(api.h['cache-control'],'no-store');
  assert.equal(api.h.etag,undefined);
  assert.equal(api.h['content-encoding'],undefined);
  assert.equal(first.upstream.length,1);
  assert.equal(first.upstream[0].headers['if-none-match'],'*');
  assert.equal(first.upstream[0].headers['accept-encoding'],browserHeaders['accept-encoding']);
  assert.equal(first.upstream[0].headers['x-mwb-web-proxy'],'1');
});

test('static validation remains after the original host, fetch-site, method and path checks',async t=>{
  const {read,upstream}=await fixture(t);
  const h={...browserHeaders,...etagFor('*')};
  for(const headers of [{host:'invalid.example'},{origin:'https://different.invalid'},
      {'sec-fetch-site':'cross-site'},{'sec-fetch-site':'same-site'}]){
    const answer=await read(script,{...h,...headers});
    assert.equal(answer.code,403);
    assert.equal(answer.h.etag,undefined);
    assert.equal(answer.h['cache-control'],'no-store');
  }
  for(const url of ['/api','/assets/../api/umi/watch','/assets/%2e%2e/api/umi/watch'])
    assert.throws(()=>localPath(url),/unregistered synthetic API/);
  assert.equal((await read(script,h,'POST')).code,405);
  assert.equal((await read('/assets/index-absent.js',h)).code,404);
  assert.equal((await read('/assets/index-%00.js',h)).code,400);
  assert.equal(upstream.length,0);
});
