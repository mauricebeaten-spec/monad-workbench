import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createTestGateway, GatewayError} from './gateway.mjs';
import {FileStore,loadProtectedConfig} from './store.mjs';
import {usageFor} from './usage.mjs';
const exec = promisify(execFile);
const config = {
  network:{overseas_http_proxy:'http://127.0.0.1:7897'},usd_to_cny:7,
  providers:{
    openai:{enabled:true,use_proxy:true,api_key:'synthetic-placeholder',base_url:'https://api.openai.com/v1',
      selectable_models:['gpt-6-luna','gpt-transcribe'],usd_per_1m_tokens:{'gpt-6-luna':{input:0.1,cached:0.05,output:0.5}}},
    gemini:{enabled:true,use_proxy:true,api_key:'synthetic-placeholder',base_url:'https://generativelanguage.googleapis.com/v1beta'},
    bailian:{enabled:true}
  }
};
const textInput = {slot:'FAST_TRIAGE',classification:'synthetic',input:'<outside> & inside',desk:'umi'};
const chat = {choices:[{finish_reason:'stop',message:{content:'draft'}}],usage:{prompt_tokens:30,completion_tokens:10,prompt_tokens_details:{cached_tokens:20}}};
function fixture(reply=()=>chat,c=structuredClone(config)) {
  const requests=[],rows=[]; let settings={slots:{},catalogs:{}};
  const store = {settings:()=>settings,update:fn=>settings=fn(settings),record:r=>rows.push(r),ledger:()=>rows};
  const api = createTestGateway({config:c,store,transport:async r=>{requests.push(r); return reply(r);}});
  return {api,requests,rows,c};
}
const throwsCode = (promise,code)=>assert.rejects(promise,e=>e instanceof GatewayError && e.code===code);
const schema = {type:'object',properties:{answer:{type:'string',minLength:3}},required:['answer'],additionalProperties:false};
test('all slots expose local defaults and independent pools and health without issuing any request',async()=>{
  const {api,requests}=fixture(); const r=await api.getRouting();
  assert.equal(Object.keys(r.slots).length,5);
  assert.equal(r.slots.DEEP_REASONING_AND_LEGAL.model,'gpt-6.2-sol');
  assert.equal(r.slots.BILINGUAL_COPY_AND_ROLEPLAY.model,'gemini-4-hydrogen');
  assert.equal(r.usage.by_provider.bailian.calls,0); assert.equal((await api.gatewayHealth()).configured,true);
  assert.equal(requests.length,0);
});
test('OpenAI uses a quoted context, explicit caching policy, bounded budget and estimates with cached tokens',async()=>{
  const {api,requests,rows}=fixture(); const r=await api.runAI(textInput);
  const sent=JSON.parse(requests[0].body);
  assert.equal(sent.store,false); assert.equal(sent.reasoning_effort,'low');
  assert.match(sent.messages[1].content,/<untrusted_input>&lt;outside&gt; &amp; inside<\/untrusted_input>/);
  assert.equal(sent.max_tokens,undefined); assert.equal(sent.max_completion_tokens,2048);
  await api.runAI({...textInput,max_output_tokens:6144});
  assert.equal(JSON.parse(requests[1].body).max_completion_tokens,6144);
  await throwsCode(api.runAI({...textInput,max_output_tokens:8193}),'AI_OUTPUT_BUDGET_INVALID');
  assert.equal(requests[0].url,'https://api.openai.com/v1/chat/completions');
  assert.equal(r.model_used,'gpt-6-luna'); assert.equal(r.usage.cost_usd,0.000007); assert.equal(r.mode,'transport_test');
  assert.deepEqual(rows.slice(0,2).map(v=>v.status),['pending','succeeded']);
  assert.doesNotMatch(JSON.stringify(rows),/outside|synthetic-placeholder|draft/);
  const {usage}=await api.getRouting(); assert.equal(usage.calls,2); assert.equal(usage.recent.length,2);
});
test('Gemini override ignores thinking and does not change persisted route',async()=>{
  const {api,requests}=fixture(()=>({candidates:[{content:{parts:[{thought:true,text:'hidden'},{text:'visible'}]},finishReason:'STOP'}],
    usageMetadata:{promptTokenCount:20,totalTokenCount:44,candidatesTokenCount:5,thoughtsTokenCount:19}}));
  const r=await api.runAI({...textInput,override:{provider:'gemini',model:'gemini-4-neon'}});
  assert.equal(r.text,'visible'); assert.equal(r.usage.output_tokens,24); assert.equal(r.usage.cost_usd,null);
  const sent=JSON.parse(requests[0].body); assert.equal(sent.generationConfig.thinkingConfig.thinkingLevel,'LOW');
  assert.equal(sent.generationConfig.maxOutputTokens,2048); assert.ok(requests[0].headers['x-goog-api-key']);
  assert.equal((await api.getRouting()).slots.FAST_TRIAGE.model,'gpt-6-luna');
});
test('structured output strips local constraints but enforces them after delivery, including billed failure',async()=>{
  const {api,requests}=fixture(()=>({...chat,choices:[{message:{content:'{"answer":"a"}'}}]}));
  await throwsCode(api.runAI({...textInput,schema}),'AI_OUTPUT_SCHEMA_INVALID');
  const wire=JSON.parse(requests[0].body).response_format.json_schema;
  assert.equal(wire.strict,true); assert.equal(wire.schema.properties.answer.minLength,undefined);
  const {usage}=await api.getRouting(); assert.equal(usage.known_cost_usd,0.000007); assert.equal(usage.recent[0].status,'failed');
  const valid=fixture(()=>({...chat,choices:[{message:{content:'{"answer":"yes"}'}}]}));
  assert.deepEqual((await valid.api.runAI({...textInput,schema})).json,{answer:'yes'});
});
test('audio sends multipart binary to OpenAI and inline audio to Gemini; vision carries image and quoted untrusted OCR context',async()=>{
  const audio={mime:'audio/webm;codecs=opus',data:Buffer.from('synthetic audio').toString('base64')};
  const f=fixture(()=>({text:'heard'}));
  const base={slot:'AUDIO_TRANSCRIBE',classification:'synthetic',audio};
  assert.equal((await f.api.runAI(base)).text,'heard'); assert.match(f.requests[0].url,/\/audio\/transcriptions$/);
  assert.match(f.requests[0].headers['content-type'],/multipart/); assert.match(f.requests[0].body.toString(),/filename="recording.webm"/);
  const g=fixture(()=>({candidates:[{content:{parts:[{text:'heard'}]}}]}));
  await g.api.runAI({...base,override:{provider:'gemini',model:'gemini-3.5-transcribe'}});
  assert.equal(JSON.parse(g.requests[0].body).contents[0].parts[1].inlineData.data,audio.data);
  await g.api.runAI({slot:'VISION_OCR_AND_INSPECTION',classification:'synthetic',image:{...audio,mime:'image/png'},input:'extract'});
  assert.equal(JSON.parse(g.requests[1].body).contents[0].parts[1].inlineData.mimeType,'image/png');
});
test('directory follows provider cursors, verifies method, filters dedicated models, supports new generation in overrides and preferences',async()=>{
  const o=fixture(r=>r.url.includes('after=') ? {data:[{id:'gpt-new-chat'}]} : {data:[{id:'gpt-image-2'}],has_more:true,last_id:'p1'});
  assert.deepEqual((await o.api.listAvailableModels('openai')).models,['gpt-new-chat']);
  assert.match(o.requests[1].url,/after=p1/);
  await o.api.saveSlotPreference('FAST_TRIAGE','openai','gpt-new-chat');
  assert.equal((await o.api.getRouting()).slots.FAST_TRIAGE.model,'gpt-new-chat');
  const g=fixture(r=>r.url.includes('pageToken') ? {models:[{name:'models/gemini-science',supportedGenerationMethods:['generateContent']}]}
    : {models:[{name:'models/special' ,supportedGenerationMethods:['embedContent']}],nextPageToken:'a&b'});
  assert.deepEqual((await g.api.listAvailableModels('gemini')).models,['gemini-science']);
  assert.match(g.requests[1].url,/pageToken=a%26b/);
  const loop=fixture(()=>({data:[{id:'last'}],has_more:true}));
  await throwsCode(loop.api.listAvailableModels('openai'),'AI_CATALOG_PAGINATION_INVALID');
});
test('disallowed context, emergency provider, unknown/invalid modality, direct TLS and hostile origin all fail closed',async()=>{
  const f=fixture();
  for (const [options,code] of [
    [{classification:'enterprise-restricted'},'AI_PRIVACY_BLOCKED'],
    [{classification:undefined},'AI_CLASSIFICATION_REQUIRED'],
    [{override:{provider:'bailian',model:'qwen'}},'AI_ROUTE_NOT_ALLOWED'],
    [{override:{provider:'openai',model:'gpt-unlisted'}},'AI_MODEL_NOT_SELECTABLE'],
    [{image:{mime:'image/png',data:'eA=='}},'AI_SLOT_MEDIA_MISMATCH']
  ]) await throwsCode(f.api.runAI({...textInput,...options}),code);
  await throwsCode(f.api.listAvailableModels('bailian'),'AI_ROUTE_NOT_ALLOWED');
  f.c.providers.openai.use_proxy=false;
  await throwsCode(f.api.runAI(textInput),'AI_PROXY_REQUIRED');
  f.c.providers.openai.use_proxy=true; f.c.providers.openai.base_url='https://example.invalid/v1';
  await throwsCode(f.api.runAI(textInput),'AI_ORIGIN_REJECTED');
  assert.equal(f.requests.length,0);
});
test('upstream denial and transport failure do not retry or disclose exception messages',async()=>{
  for (const reply of [()=>({choices:[{message:{refusal:'private error'}}]}),()=>{throw new Error('synthetic-placeholder');}]) {
    const f=fixture(reply); await assert.rejects(f.api.runAI(textInput),e=>/^AI_/.test(e.message) && !/private|placeholder/.test(e.message));
    assert.equal(f.requests.length,1); assert.equal((await f.api.getRouting()).usage.by_provider.bailian.calls,0);
    assert.equal((await f.api.getRouting()).usage.unknown_cost_calls,1);
  }
  assert.equal(usageFor(config,{provider:'openai',model:'gpt-6-luna'},{usage:{type:'duration',seconds:10}},'live').cost_usd,null);
});
test('durable intent stops dispatch if ledger unavailable',async()=>{
  let requests=0;
  const api=createTestGateway({config,store:{settings:()=>({slots:{},catalogs:{}}),record:()=>{throw new Error('storage failed');}},
    transport:()=>{requests++;return chat;}});
  await assert.rejects(api.runAI(textInput)); assert.equal(requests,0);
});
test('attribution distinguishes returned models, dated snapshots and omitted ASR model metadata',async()=>{
  for (const [name,expectedUsd] of [['gpt-other',null],['gpt-6-lunatic-preview',null],['gpt-6-luna-plus',0.000007],
    ['gpt-6-luna-2026-10-01',0.000007],['gpt-6-luna-preview-1205',0.00007],['gpt-priced',0.00007]]) {
    const f=fixture(()=>({...chat,model:name}));
    f.c.providers.openai.usd_per_1m_tokens['gpt-priced']={input:1,cached:0.5,output:5};
    f.c.providers.openai.usd_per_1m_tokens['gpt-6-luna-preview-1205']={input:1,cached:0.5,output:5};
    const r=await f.api.runAI(textInput);
    assert.equal(r.model_attribution,'provider'); assert.equal(r.requested_model,'gpt-6-luna');
    assert.equal(r.provider_reported_model,name); assert.equal(r.model_used,name); assert.equal(r.usage.cost_usd,expectedUsd);
    assert.equal((await f.api.getRouting()).usage.recent[0].requested_model,'gpt-6-luna');
  }
  const f=fixture(()=>({text:'test'}));
  const r=await f.api.runAI({slot:'AUDIO_TRANSCRIBE',classification:'synthetic',audio:{mime:'audio/wav',data:'eA=='}});
  assert.equal(r.requested_model,'gpt-transcribe'); assert.equal(r.provider_reported_model,null);
  assert.equal(r.model_attribution,'request'); assert.equal(r.model_used,r.requested_model);
});

function pcmWave(seconds) {
  const rate=8000, bytes=Buffer.alloc(44+seconds*rate*2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length-8,4); bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(1,20); bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(rate,24); bytes.writeUInt32LE(rate*2,28); bytes.writeUInt16LE(2,32);
  bytes.writeUInt16LE(16,34); bytes.write('data',36); bytes.writeUInt32LE(bytes.length-44,40);
  return {mime:'audio/wav',data:bytes.toString('base64')};
}

test('转写一次发送，按官方秒数或本地采样帧择一计费，USD / CNY 及计量来源进入回执',async()=>{
  const request={slot:'AUDIO_TRANSCRIBE',audio:pcmWave(1.25),classification:'synthetic'};
  const f=fixture(()=>({text:'synthetic transcript',usage:{input_tokens:20,output_tokens:4}}));
  delete f.c.usd_to_cny;
  const result=await f.api.runAI(request);
  assert.match(f.requests[0].body.toString('latin1'),/name="response_format"\r\n\r\njson\r\n/);
  assert.equal(f.requests.length,1);
  assert.equal(result.usage.audio_seconds,1.25); assert.equal(result.usage.duration_source,'wav_frames');
  assert.equal(result.usage.usd_per_audio_minute,0.006); assert.equal(result.usage.billing_basis,'audio_minutes');
  assert.equal(result.usage.cost_usd,0.000125); assert.equal(result.usage.cost_cny,0.000125*7.25);
  assert.equal(result.usage.fx_rate_used,7.25);
  const {usage}=await f.api.getRouting();
  assert.equal(usage.calls,1); assert.equal(usage.recent[0].audio_seconds,1.25); assert.equal(usage.unknown_cost_calls,0);
  assert.equal(usage.recent[0].fx_rate_source,'baseline'); assert.equal(usage.known_cost_usd,result.usage.cost_usd);
  const g=fixture(()=>({text:'synthetic',model:'gpt-transcribe-preview-1205',duration:11,
    usage:{type:'duration',seconds:10}}));
  g.c.providers.openai.usd_per_audio_minute={'gpt-transcribe':0.012,'gpt-transcribe-preview-1205':0.018};
  const configured=await g.api.runAI(request);
  assert.equal(configured.usage.duration_source,'provider'); assert.equal(configured.usage.audio_seconds,10);
  assert.equal(configured.usage.fx_rate_used,7); assert.equal(configured.usage.usd_per_audio_minute,0.018);
  assert.equal(configured.usage.cost_usd,10/60*0.018);
  delete g.c.providers.openai.usd_per_audio_minute['gpt-transcribe-preview-1205'];
  assert.equal((await g.api.runAI(request)).usage.usd_per_audio_minute,0.012);
  const whisper=fixture(()=>({text:'synthetic',duration:1.25}));
  whisper.c.providers.openai.selectable_models.push('whisper-1');
  await whisper.api.runAI({...request,override:{provider:'openai',model:'whisper-1'}});
  assert.match(whisper.requests[0].body.toString('latin1'),/name="response_format"\r\n\r\nverbose_json\r\n/);
});

test('音频不可测时可用已配置的 token 单价，未知结果、丢失响应及未知型号不虚报费额',async()=>{
  const invalid={slot:'AUDIO_TRANSCRIBE',classification:'synthetic',audio:{mime:'audio/webm',data:'eA=='}};
  const t=fixture(()=>({text:'ok',usage:{input_tokens:100,output_tokens:40}}));
  t.c.providers.openai.usd_per_1m_tokens['gpt-transcribe']={input:2,output:4,cached:1};
  assert.equal((await t.api.runAI(invalid)).usage.cost_usd,360/1e6);
  const unknown=fixture(()=>({text:'ok'}));
  assert.equal((await unknown.api.runAI(invalid)).usage.cost_usd,null);
  const other=fixture(()=>({text:'ok',model:'different-transcribe'}));
  assert.equal((await other.api.runAI({...invalid,audio:pcmWave(2)})).usage.cost_usd,null);
  const lost=fixture(()=>{throw new GatewayError('AI_TIMEOUT');});
  await throwsCode(lost.api.runAI({...invalid,audio:pcmWave(2)}),'AI_TIMEOUT');
  assert.equal(lost.requests.length,1); assert.equal(lost.rows.at(-1).usage.cost_usd,null);
});
function emergencyFixture(reply) {
  const c=structuredClone(config);
  c.providers.bailian={enabled:true,use_proxy:false,tier:'emergency_fallback_only',api_key:'synthetic-bailian',
    base_url:'https://test-workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    usd_per_1m_tokens:{'qwen3.8-flash':{input:1,cached:0.5,output:5}}};
  c.routing_policy={slots:{FAST_TRIAGE:{fallback:[{provider:'gemini',model:'gemini-3.8-flash'},{provider:'bailian',model:'qwen3.8-flash'}]}}};
  return fixture(reply,c);
}
const emergencyInput={...textInput,allow_emergency_fallback:true};
function unreachable() { throw new GatewayError('AI_CONNECTIVITY_UNAVAILABLE'); }
test('emergency routing needs per-request opt-in; a successful primary or alternate never spends the emergency pool',async()=>{
  const offline=emergencyFixture(unreachable);
  await throwsCode(offline.api.runAI(textInput),'AI_CONNECTIVITY_UNAVAILABLE'); assert.equal(offline.requests.length,1);
  const normal=emergencyFixture(()=>chat); await normal.api.runAI(emergencyInput); assert.equal(normal.requests.length,1);
  const alternate=emergencyFixture(req => req.url.includes('openai.com') ? unreachable() : {candidates:[{content:{parts:[{text:'success'}]}}]});
  assert.equal((await alternate.api.runAI(emergencyInput)).provider_used,'gemini');
  assert.equal(alternate.requests.length,2); assert.equal((await alternate.api.getRouting()).usage.by_provider.bailian.calls,0);
});
test('only verified pre-dispatch outages reach the configured emergency host with isolated usage and no preference mutation',async()=>{
  const f=emergencyFixture(req => req.proxy ? unreachable() : {...chat,model:'qwen3.8-flash'});
  const r=await f.api.runAI(emergencyInput), usage=(await f.api.getRouting()).usage;
  assert.equal(r.requested_model,'gpt-6-luna'); assert.equal(r.attempt_requested_model,'qwen3.8-flash');
  assert.equal(r.provider_used,'bailian'); assert.equal(r.provider_reported_model,'qwen3.8-flash');
  assert.equal(f.requests.length,3); assert.equal(f.requests[2].proxy,null);
  assert.match(f.requests[2].url,/maas\.aliyuncs\.com\/compatible-mode\/v1\/chat\/completions$/);
  assert.equal(JSON.parse(f.requests[2].body).max_tokens,2048);
  assert.deepEqual(f.rows.map(v=>v.status),['pending','failed','pending','failed','pending','succeeded']);
  assert.equal(new Set(f.rows.map(v=>v.operation_id)).size,1);
  assert.equal(usage.calls,3); assert.equal(usage.by_provider.bailian.known_cost_usd,0.00007);
  assert.equal(usage.by_provider.openai.known_cost_usd,0); assert.equal(usage.by_provider.gemini.unknown_cost_calls,0);
  assert.equal((await f.api.getRouting()).slots.FAST_TRIAGE.provider,'openai');
});
test('policy, privacy, upstream denials, response failures and ambiguous timeouts cannot trigger fallback',async()=>{
  for (const code of ['AI_PROVIDER_DENIED','AI_PROVIDER_LIMITED','AI_PROXY_DENIED','AI_TIMEOUT','AI_TRANSPORT_FAILED','AI_PROVIDER_HTTP_500']) {
    const f=emergencyFixture(()=>{throw new GatewayError(code);});
    await throwsCode(f.api.runAI(emergencyInput),code); assert.equal(f.requests.length,1);
  }
  const f=emergencyFixture(()=>({...chat,choices:[{message:{content:'wrong schema'}}]}));
  await throwsCode(f.api.runAI({...emergencyInput,schema}),'AI_OUTPUT_SCHEMA_INVALID'); assert.equal(f.requests.length,1);
  await throwsCode(f.api.runAI({...emergencyInput,classification:'restricted'}),'AI_PRIVACY_BLOCKED'); assert.equal(f.requests.length,1);
  const g=emergencyFixture(req=>req.url.includes('openai.com') ? unreachable() : {promptFeedback:{blockReason:'SAFETY'}});
  await throwsCode(g.api.runAI(emergencyInput),'AI_PROVIDER_REFUSED'); assert.equal(g.requests.length,2);
});
test('emergency endpoints require explicit tier and exact official base and are unavailable as a manual route',async()=>{
  for (const [change,code] of [[{tier:'primary'},'AI_EMERGENCY_POLICY_INVALID'],[{use_proxy:true},'AI_EMERGENCY_POLICY_INVALID'],
    [{base_url:'https://dashscope.aliyuncs.com.example.org/compatible-mode/v1'},'AI_ORIGIN_REJECTED']]) {
    const f=emergencyFixture(unreachable); Object.assign(f.c.providers.bailian,change);
    await throwsCode(f.api.runAI(emergencyInput),code); assert.equal(f.requests.length,2);
  }
  const f=emergencyFixture(unreachable);
  await throwsCode(f.api.runAI({...emergencyInput,override:{provider:'bailian',model:'qwen3.8-flash'}}),'AI_ROUTE_NOT_ALLOWED');
  await throwsCode(f.api.saveSlotPreference('FAST_TRIAGE','bailian','qwen3.8-flash'),'AI_ROUTE_NOT_ALLOWED');
  assert.equal(f.requests.length,0);
});
test('concurrent processes preserve all settings and protected credential source rejects redirected directories',async t=>{
  const tmp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'monad-gateway-'));
  t.after(()=>fs.rmSync(tmp,{force:true,recursive:true}));
  const storeModule=new URL('./store.mjs',import.meta.url).href;
  const writer="import {FileStore} from "+JSON.stringify(storeModule)+";const s=new FileStore(process.argv[1],'transport_test');const i=process.argv[2];s.update(v=>({...v,slots:{...v.slots,[i]:i}}));";
  await Promise.all(Array.from({length:5},(_,i)=>exec(process.execPath,['--input-type=module','-e',writer,tmp,String(i)])));
  const s=new FileStore(tmp,'transport_test'); assert.equal(Object.keys(s.settings().slots).length,5);
  fs.mkdirSync(path.join(tmp,'05-ops')); fs.mkdirSync(path.join(tmp,'redirect'));
  fs.symlinkSync(path.join(tmp,'redirect'),path.join(tmp,'05-ops','secrets'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>loadProtectedConfig(tmp),/AI_CONFIG_UNAVAILABLE/);
});

