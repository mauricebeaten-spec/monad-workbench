import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {createTestGateway} from './gateway.mjs';
import {privateHost,relayPath,createRelayClient,sign,seal,unseal,relayKey,validSignature} from './relay.mjs';
import {startRelay} from './relay-server.mjs';
import {connection,httpsTransport} from './transport.mjs';
import {prepare} from './provider.mjs';

const sample={slot:'FAST_TRIAGE',classification:'synthetic',input:'Synthetic sample',desk:'kernel'};
function hostFixture() {
  const config={network:{overseas_http_proxy:'http://127.0.0.1:3128'},
    providers:{openai:{enabled:true,api_key:'synthetic',use_proxy:true,base_url:'https://api.openai.com/v1',
      usd_per_1m_tokens:{'gpt-6-luna':{input:0.1,output:0.5}}}}};
  const rows=[],sent=[]; let prefs={slots:{},catalogs:{}};
  const store={settings:()=>prefs,update:fn=>prefs=fn(prefs),record:r=>rows.push(r),ledger:()=>rows};
  const api=createTestGateway({config,store,transport:async q=>{
    sent.push(q); return {choices:[{message:{content:'OK'}}],usage:{prompt_tokens:14,completion_tokens:2}};
  }});
  return {config,api,rows,sent};
}
function clientConfig(server,secret) {
  return {schema:'monad.ai_connectors.v3',network:{mode:'tailscale_relay',
    relay_url:'http://127.0.0.1:'+server.address().port,relay_secret:secret}};
}
function post(url,raw,headers) {
  return new Promise((resolve,reject)=>{
    const request=http.request(new URL(relayPath,url),{method:'POST',agent:false,
      headers:{'content-length':raw.length,'content-type':'application/json',...headers}},async res=>{
      const chunks=[]; for await (const chunk of res) chunks.push(chunk);
      resolve({code:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)});
    });
    request.on('error',reject); request.end(raw);
  });
}
const close=server=>new Promise(resolve=>server.close(resolve));
test('signed zero-key client uses exactly one relay-host ledger and never dispatches locally, including after disconnect',async()=>{
  const f=hostFixture(),secret=randomBytes(32).toString('hex'),server=await startRelay({api:f.api,secret,port:0});
  const config=clientConfig(server,secret);
  let localDispatch=0,localLedger=0;
  const client=createTestGateway({config,store:{record:()=>localLedger++},transport:()=>localDispatch++});
  try {
    const r=await client.runAI({...sample,allow_emergency_fallback:true});
    assert.equal(r.text,'OK'); assert.equal(r.usage.cost_usd,(14*0.1+2*0.5)/1e6);
    assert.equal(f.sent.length,1); assert.deepEqual(f.rows.map(x=>x.status),['pending','succeeded']);
    assert.equal(f.rows[0].request_id,f.rows[1].request_id);
    const routing=await client.getRouting('kernel');
    assert.equal(routing.usage.calls,1); assert.equal(routing.usage.by_provider.bailian.calls,0);
    assert.equal((await client.gatewayPrivacyAudit()).checks.length,5);
    for(const [change,code] of [[{input:'身份证号：11010519491231002X'},'AI_PRIVACY_BLOCKED'],
      [{input:'4111 1111 1111 1111'},'AI_PRIVACY_BLOCKED'],[{local_only:true},'AI_LOCAL_ONLY'],
      [{content_kind:'cad'},'AI_LOCAL_ONLY']])
      await assert.rejects(client.runAI({...sample,...change}),{code});
    assert.equal(f.sent.length,1);
  } finally { await close(server); }
  await assert.rejects(client.runAI({...sample,allow_emergency_fallback:true}),{code:'AI_RELAY_UNAVAILABLE'});
  assert.equal(localDispatch,0); assert.equal(localLedger,0); assert.equal(f.sent.length,1);
});
test('signature, timestamp and one-time nonce are checked before any provider dispatch',async()=>{
  const f=hostFixture(),secret=randomBytes(32).toString('hex'),server=await startRelay({api:f.api,secret,port:0});
  const url=clientConfig(server,secret).network.relay_url,key=relayKey(secret);
  const ts=String(Date.now()),nonce=randomBytes(16).toString('hex');
  const raw=seal(key,ts,nonce,'request',{action:'runAI',request:sample});
  assert.ok(!raw.includes('Synthetic sample'));
  const makeHeaders=(ts,nonce)=>({'x-monad-timestamp':ts,'x-monad-nonce':nonce,'x-monad-signature':sign(key,ts,nonce,raw)});
  try {
    for(const ts of [Date.now()-65_000,Date.now()+65_000]) {
      const r=await post(url,raw,makeHeaders(String(ts),randomBytes(16).toString('hex')));
      assert.equal(r.code,403);
    }
    const headers=makeHeaders(ts,nonce);
    assert.equal((await post(url,Buffer.concat([raw,Buffer.from(' ')]),headers)).code,403);
    assert.equal(f.sent.length,0);
    const replies=await Promise.all([post(url,raw,headers),post(url,raw,headers)]);
    assert.deepEqual(replies.map(r=>r.code).sort(),[200,400]);
    for (const r of replies) assert.ok(validSignature(r.headers['x-monad-signature'],sign(key,ts,nonce,r.body,'reply.')));
    assert.equal(unseal(key,ts,nonce,'response',replies.find(r=>r.code===400).body).error,'AI_RELAY_REPLAY');
    const other=randomBytes(16).toString('hex');
    const extra=seal(key,ts,other,'request',{action:'gatewayHealth',extra:true});
    assert.equal((await post(url,extra,{'x-monad-nonce':other,'x-monad-timestamp':ts,'x-monad-signature':sign(key,ts,other,extra)})).code,422);
    assert.equal(f.sent.length,1); assert.equal(f.rows.length,2);
  } finally { await close(server); }
});
test('client accepts only normalized private numeric endpoints and no provider credentials anywhere in config',async()=>{
  const secret=randomBytes(32).toString('hex');
  const network={mode:'tailscale_relay',relay_secret:secret,relay_url:'http://127.0.0.1:8000'};
  for (const config of [
    {network,providers:{openai:{api_key:'synthetic'}}},{network,OPENAI_API_KEY:'synthetic'},
    {network:{...network,extra:{GEMINI_API_KEY:'synthetic'}}},{network:{...network,relay_secret:'short'}},
    ...['http://example.invalid:8000','http://127.1:8000','http://127.0.0.1:8000/path','http://100.128.0.1:8000',
      'http://user@127.0.0.1:8000','http://0.0.0.0:8000'].map(relay_url=>({network:{...network,relay_url}}))
  ]) assert.throws(()=>createRelayClient(config));
  assert.equal(privateHost('100.64.0.1'),'100.64.0.1'); assert.equal(privateHost('100.127.255.254'),'100.127.255.254');
  await assert.rejects(startRelay({host:'0.0.0.0',port:0,secret,api:{}}),{code:'AI_RELAY_PRIVATE_IP_REQUIRED'});
});
test('direct TLS requires two explicit switches and an official endpoint; final transport rejects opt-in headers and stored prompts before I/O',async()=>{
  const {config}=hostFixture(),p=config.providers.openai;
  p.use_proxy=false;
  for (const [direct_tls,allow] of [[false,true],[true,false]]) {
    p.direct_tls=direct_tls; config.network.allow_direct_overseas_tls=allow;
    assert.throws(()=>connection(config,'openai'),{code:'AI_PROXY_REQUIRED'});
  }
  p.direct_tls=true; config.network.allow_direct_overseas_tls=true;
  assert.equal(connection(config,'openai').directTLS,true);
  const template={url:p.base_url+'/chat/completions',method:'POST',headers:{authorization:'Bearer synthetic'},
    directTLS:true,body:Buffer.from('{"store":false}')};
  for (const [change,code] of [[{body:Buffer.from('{}')},'AI_PRIVACY_BLOCKED'],
    [{headers:{'x-evaluation-sharing':'true'}},'AI_HEADERS_REJECTED'],[{url:'https://example.invalid/v1'},'AI_ORIGIN_REJECTED'],
    [{directTLS:false},'AI_PROXY_REQUIRED']])
    await assert.rejects(httpsTransport({...template,...change}),{code});
  config.network.mode='tailscale_relay';
  assert.throws(()=>connection(config,'openai'),{code:'AI_RELAY_ONLY'});
});
test('text/system/schema screening and human media review occur before provider or relay network I/O',()=>{
  for(const req of [{...sample,input:'４１１１－１１１１－１１１１－１１１１'},
    {...sample,system:'Bearer synthetic-example-value'},
    {...sample,schema:{type:'object',properties:{x:{type:'string',description:'api_key=fixture-value'}},required:['x']}}])
    assert.throws(()=>prepare(req,'live'),{code:'AI_PRIVACY_BLOCKED'});
  for(const [slot,field,mime] of [['AUDIO_TRANSCRIBE','audio','audio/wav'],['VISION_OCR_AND_INSPECTION','image','image/png']]) {
    const req={...sample,classification:'redacted',slot,[field]:{mime,data:'eA=='}};
    assert.throws(()=>prepare(req,'live'),{code:'AI_MEDIA_REVIEW_REQUIRED'});
    assert.equal(prepare({...req,media_privacy:'reviewed_for_cloud'},'live').media.mime,mime);
    assert.throws(()=>prepare({...req,media_privacy:'reviewed_for_cloud',content_kind:'adult_concept'},'live'),{code:'AI_LOCAL_ONLY'});
  }
});
