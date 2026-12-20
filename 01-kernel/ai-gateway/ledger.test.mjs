import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {setImmediate} from 'node:timers/promises';
import {FileStore} from './store.mjs';
import {createTestGateway} from './gateway.mjs';
import {summarize} from './usage.mjs';

function fixture(t, mode='transport_test') {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'monad-ledger-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const store = new FileStore(root, mode);
  const file = path.join(store.directory(),'ai-usage-ledger.jsonl');
  const config = {providers:{openai:{enabled:true},gemini:{enabled:true},bailian:{enabled:false}}};
  const gateway = createTestGateway({store, config, transport:async()=>assert.fail('unexpected network')});
  return {root, store, file, gateway};
}

const row = (id, options={})=>({
  request_id:'receipt-'+id,mode:'transport_test',at:new Date(id*1000).toISOString(),desk:'desk-a',
  provider:'openai',requested_provider:'openai',model:'gpt-test',slot:'FAST_TRIAGE',status:'succeeded',
  usage:{input_tokens:7,output_tokens:2,cost_usd:0.001},...options
});
const lines = rows=>rows.map(r=>JSON.stringify(r)+'\n').join('');
const write = (file, data)=>fs.writeFileSync(file, data, {mode:0o600});
const appError = code=>error=>error.code===code && error.message===code;

test('complete last record without newline survives the next append, CRLF or LF', t=>{
  const {store,file} = fixture(t);
  for (const end of ['', '\r\n','\n']) {
    const prefix = JSON.stringify(row(1)) + end;
    write(file,prefix);
    store.record(row(2));
    assert.ok(fs.readFileSync(file,'utf8').startsWith(prefix));
    assert.deepEqual(store.ledger(),[row(1),row(2)]);
  }
});

test('torn final JSON and invalid UTF-8 cannot be overwritten or returned as clean usage', async t=>{
  const {store,file,gateway} = fixture(t);
  for (const tail of [Buffer.from('{"synthetic":"incomplete'),Buffer.from([123,34,88,34,58,34,255,34,125])]) {
    const bytes = Buffer.concat([Buffer.from(lines([row(1)])),tail]);
    write(file,bytes);
    assert.throws(()=>store.record(row(2)),appError('AI_LEDGER_INCOMPLETE'));
    assert.deepEqual(fs.readFileSync(file),bytes);
    assert.throws(()=>store.ledger(),appError('AI_LEDGER_INCOMPLETE'));
    await assert.rejects(gateway.getRouting(),appError('AI_LEDGER_INCOMPLETE'));
    await assert.rejects(gateway.gatewayPrivacyAudit(),appError('AI_LEDGER_INCOMPLETE'));
  }
});

test('corrupt historical line cannot become an empty desk, errors contain no receipt text',async t=>{
  const {store,file,gateway} = fixture(t);
  for (const corrupt of ['', '\r', '{"marker":"must-not-be-in-errors"', 'null', '[]','"marker"', ' ']) {
    write(file,lines([row(1)])+corrupt+'\n'+lines([row(3)]));
    assert.throws(()=>store.ledger(),appError('AI_LEDGER_CORRUPT'));
    await assert.rejects(gateway.getRouting('desk-b'),appError('AI_LEDGER_CORRUPT'));
    await assert.rejects(gateway.gatewayPrivacyAudit(),appError('AI_LEDGER_CORRUPT'));
  }
});

test('malformed receipt and impossible costs cannot turn into zero calls or a trusted total',async t=>{
  const {file,gateway} = fixture(t);
  for (const fields of [{request_id:null},{status:'outdated'},{provider:'unknown'}, {at:1},
    {usage:{cost_usd:-1}}, {usage:{output_tokens:'2'}}, {model:'not a model'}, {desk:{}}]) {
    write(file,lines([row(1,fields)]));
    await assert.rejects(gateway.getRouting(),appError('AI_LEDGER_CORRUPT'));
    await assert.rejects(gateway.gatewayPrivacyAudit(),appError('AI_LEDGER_CORRUPT'));
  }
});

test('overlong record is rejected before writing and cannot block on a giant JSON parse',t=>{
  const {file,store} = fixture(t);
  const large = row(1,{extra:'X'.repeat(65536)});
  assert.throws(()=>store.record(large),appError('AI_LEDGER_ROW_TOO_LARGE'));
  assert.ok(!fs.existsSync(file) || fs.statSync(file).size === 0);
  write(file,lines([large]));
  assert.throws(()=>store.ledger(),appError('AI_LEDGER_ROW_TOO_LARGE'));
  assert.throws(()=>store.record(row(2)),appError('AI_LEDGER_ROW_TOO_LARGE'));
});

test('reader yields to other work and consistently excludes appends after opening',async t=>{
  const {file,store,gateway} = fixture(t);
  const rows = Array.from({length:4500},(_,i)=>row(i,{note:'无外发 🫧 '.repeat(17)}));
  write(file,lines(rows));
  let active = true;
  const snapshot = gateway.getRouting().finally(()=>{active=false;});
  await setImmediate();
  assert.ok(active,'large scans should yield at least twice');
  new FileStore(store.root,store.mode).record(row(4500));
  const first = await snapshot;
  assert.equal(first.usage.calls,4500);
  assert.equal((await gateway.getRouting()).usage.calls,4501);
  assert.deepEqual(store.ledger().slice(-2),[rows.at(-1),row(4500)]);
});

test('the interprocess write lock is released before parsing the captured prefix',t=>{
  const {store,file} = fixture(t);
  write(file,lines([row(1),row(2)]));
  const parse=JSON.parse;
  let parsed=false,locked=false;
  const transact=store.transact.bind(store);
  store.transact = fn=>transact(directory=>{
    locked=true;
    try{return fn(directory);}finally{locked=false;}
  });
  t.mock.method(JSON,'parse',(...args)=>{
    if(String(args[0]).includes('receipt-')) {
      parsed=true;
      assert.equal(locked,false);
    }
    return parse(...args);
  });
  assert.deepEqual(store.ledger(),[row(1),row(2)]);
  assert.equal(parsed,true);
});

test('a short read or replacement during a scan fails and closes the snapshot', async t=>{
  const {store,file,gateway} = fixture(t);
  write(file,lines(Array.from({length:5000},(_,i)=>row(i))));
  const scan=gateway.getRouting();
  fs.truncateSync(file,0);
  await assert.rejects(scan,appError('AI_LEDGER_CHANGED'));
  store.record(row(10));
  assert.deepEqual(store.ledger(),[row(10)]);
});

test('scoped usage and global emergency audit remain separate after deduplication',async t=>{
  const {file,gateway}=fixture(t);
  const rows=[row(0,{status:'pending',usage:null}),row(0),row(0,{status:'pending',usage:null}),
    row(1,{desk:'desk-b',provider:'bailian',requested_provider:'gemini',usage:null}),
    ...Array.from({length:130},(_,i)=>row(i+2,{desk:'desk-b'}))];
  write(file,lines(rows));
  const scoped = await gateway.getRouting('desk-a');
  assert.deepEqual(scoped.usage,summarize(rows,'transport_test','desk-a'));
  assert.equal(scoped.usage.calls,1);
  assert.match(scoped.privacy_audit.checks.find(c=>c.id==='bailian_primary').detail,/总计 1 次/);
  const all = (await gateway.getRouting()).usage;
  assert.equal(all.calls,132);
  assert.equal(all.unknown_cost_calls,1);
  assert.deepEqual(all.recent.map(r=>r.at),rows.slice(-30).map(r=>r.at).reverse());
});

test('broken tail blocks dispatch before the transport or emergency pool',async t=>{
  const {file,store}=fixture(t);
  let sends=0;
  const gateway=createTestGateway({store,config:{
    network:{overseas_http_proxy:'http://127.0.0.1:3128'},
    providers:{openai:{enabled:true,use_proxy:true,api_key:'test-only',base_url:'https://api.openai.com/v1'}}
  },transport:async()=>{sends++; throw Error('unexpected');}});
  for(const [tail,code] of [['\n','AI_LEDGER_CORRUPT'],['\r\n','AI_LEDGER_CORRUPT'],['{"torn":','AI_LEDGER_INCOMPLETE'],['{}\n','AI_LEDGER_CORRUPT']]) {
    const before=lines([row(1)])+tail;
    write(file,before);
    await assert.rejects(gateway.runAI({slot:'FAST_TRIAGE',input:'offline',classification:'synthetic',
      allow_emergency_fallback:true}),appError(code));
    assert.equal(sends,0);
    assert.equal(fs.readFileSync(file,'utf8'),before);
  }
});

test('pending amounts, overflow and mixed-desk reused request ids never produce a trusted total',async t=>{
  const {file,gateway}=fixture(t);
  for (const rows of [
    [row(1,{status:'pending'})],
    [row(1,{usage:{cost_usd:1e308}})],
    [row(1),row(1,{desk:'another'})],
    [row(1,{usage:{output_tokens:Number.MAX_SAFE_INTEGER}}),row(2)]
  ]) {
    write(file,lines(rows));
    await assert.rejects(gateway.getRouting(),appError('AI_LEDGER_CORRUPT'));
  }
});

test('request ownership is global even for scoped reports and the emergency-only audit',async t=>{
  const {file,gateway}=fixture(t);
  const first = row(1,{provider:'bailian',requested_provider:'bailian'});
  for(const fields of [{desk:'desk-b'},{provider:'openai'},{requested_provider:'gemini'},
                       {requested_provider:'other'},{requested_provider:{}},{provider_used:'openai'}]) {
    write(file,lines([first,{...first,...fields}]));
    for (const desk of ['desk-a','desk-b','desk-c',undefined])
      await assert.rejects(gateway.getRouting(desk),appError('AI_LEDGER_CORRUPT'));
    await assert.rejects(gateway.gatewayPrivacyAudit(),appError('AI_LEDGER_CORRUPT'));
  }
  for (const requested_provider of ['unexpected',false,{}]) {
    write(file,lines([{...first,requested_provider}]));
    await assert.rejects(gateway.gatewayPrivacyAudit(),appError('AI_LEDGER_CORRUPT'));
  }
  write(file,lines([{...first,requested_provider:undefined}]));
  const audit=await gateway.gatewayPrivacyAudit();
  assert.equal(audit.checks.find(c=>c.id==='bailian_primary').status,'warning');
});

test('the latest thirty keep stable ties even for mixed completion order',async t=>{
  const {file,gateway}=fixture(t);
  const rows=Array.from({length:330},(_,i)=>row(i,{at:new Date((i*3%11)*1000).toISOString(),latency_ms:i}));
  write(file,lines(rows));
  const result=await gateway.getRouting();
  const expected=rows.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,30);
  assert.deepEqual(result.usage.recent.map(r=>r.latency_ms),expected.map(r=>r.latency_ms));
});

test('complete short reads are retried, forced EOF refuses to return a partial page',t=>{
  const {store,file}=fixture(t);
  const rows=[row(1),row(2)];
  write(file,lines(rows));
  const read=fs.readSync;
  let eof=false;
  t.mock.method(fs,'readSync',(fd,bytes,offset,length,pos)=>eof ? 0 : read(fd,bytes,offset,Math.min(length,7),pos));
  assert.deepEqual(store.ledger(),rows);
  store.record(row(3));
  assert.deepEqual(store.ledger(),[...rows,row(3)]);
  eof=true;
  assert.throws(()=>store.ledger(),appError('AI_LEDGER_CHANGED'));
  assert.throws(()=>store.record(row(4)),appError('AI_LEDGER_CHANGED'));
});

test('bounded JSONL parser handles a split UTF-8 character and a maximum-length tail',t=>{
  const {store,file}=fixture(t);
  const wide = {k:'a'.repeat(65528)};
  const split = {k:''};
  assert.equal(Buffer.byteLength(JSON.stringify(wide)),65536);
  const prefix=lines([row(0),wide]);
  const padLength=131071-Buffer.byteLength(prefix)-Buffer.byteLength('{"k":"');
  split.k = 'b'.repeat(padLength)+'雪';
  write(file,prefix+lines([split])+JSON.stringify(wide)+'\r\n');
  store.record(row(3));
  assert.deepEqual(store.ledger(),[row(0),wide,split,wide,row(3)]);
});

test('the offline CLI applies an explicit desk and rejects an invalid scope without returning other desks',t=>{
  const {root,file}=fixture(t,'deterministic_stub');
  const files = ['gateway.mjs','store.mjs','protocol.mjs','usage.mjs','privacy-audit.mjs','transport.mjs',
    'audio-duration.mjs','provider.mjs','relay.mjs','../privacy-gate/cloud-input.mjs','../privacy-gate/gate.mjs',
    '../ssot-schemas/shared/contracts.ts','../ssot-schemas/shared/contracts.json'];
  const here = path.join(root,'01-kernel','ai-gateway');
  for(const name of files) {
    const copy = path.join(here,name);
    fs.mkdirSync(path.dirname(copy),{recursive:true});
    fs.copyFileSync(fileURLToPath(new URL(name,import.meta.url)),copy);
  }
  write(file,lines(['desk-a','desk-b'].map((desk,i)=>row(i,{mode:'deterministic_stub',desk}))));
  function cli(args){
    const child=spawnSync(process.execPath,[path.join(here,'gateway.mjs')],{
      env:{...process.env,MONAD_AI_MODE:'deterministic_stub'},cwd:root,windowsHide:true,
      input:JSON.stringify({action:'getRouting',...args}),encoding:'utf8',timeout:10000
    });
    return JSON.parse(child.stdout);
  }
  const scoped = cli({desk:'desk-a'});
  assert.equal(scoped.result.usage.calls,1);
  assert.ok(!JSON.stringify(scoped).includes('desk-b'));
  assert.equal(cli({}).result.usage.calls,2);
  for (const desk of [null,'',false,{},'desk/a']) {
    assert.deepEqual(cli({desk}),{ok:false,error:'AI_DESK_INVALID'});
  }
});
