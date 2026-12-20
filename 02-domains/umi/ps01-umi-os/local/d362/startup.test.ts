// No real identity, persistent storage, socket or delivery.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getDeskAccess,readSpaces,includeSpaces} from '../../apps/api/src/daily-access.ts';
import {checkExpectedActor} from '../../apps/api/src/request-principal.ts';
import {unpackIdentity,unpackSpaces,readDeadline,accessProblem} from '../../apps/web/src/session-access.ts';
import {bindAccount,protectRequest,authorizationKey,accountRead,pauseAccount,confirmVisibleAccess} from '../../apps/web/src/tab-account.ts';

const person={id:'test-person',name:'甲',email:'first@example.invalid',timezone:'Asia/Shanghai',row_version:1,timezone_confirmed:true};
const home={type:'NOTES',name:'随手记',id:'00000000-0000-4000-8000-000000000087',role:'OWNER',auth_epoch:1};
const full={profile:person,spaces:[home],access:'profile-spaces-v1'};
test('new projection requires a daily client and does not change local export or default reads',()=>{
  const header={'x-mwb-desk-access':'profile-spaces-v1'};
  assert(includeSpaces(true,header));
  assert(!includeSpaces(false,header));
  for(const other of [{},{...header,'x-mwb-local-archive':'1'},{'x-mwb-desk-access':['profile-spaces-v1']},{'x-mwb-desk-access':'unknown'}])
     assert(!includeSpaces(true,other));
});
test('profile preferences and spaces use one snapshot, stable order, active membership and only session actor',async()=>{
  const calls:string[]=[];
  const client={async query(text:string,params:unknown[]=[]){
    calls.push(text);assert.match(text,/m\.user_id\s*=\s*app\.actor\(\)/i);
    assert.match(text,/m\.status\s*=\s*'ACTIVE'/i);assert.match(text,/ORDER BY.+type/i);
    assert.doesNotMatch(text,/INSERT|DELETE|UPDATE|MERGE|TRUNCATE|\bowner_id\b|test-person/i);
    assert.deepEqual(params,calls.length===1?[true,person.id]:[true]);
    return {rows:[{name:person.name,email:person.email,timezone:person.timezone,timezone_confirmed:true,row_version:1,spaces:[home]}]};
  }};
  const out=await getDeskAccess(client,{id:person.id},'local');
  assert.equal(calls.length,1);
  assert.equal(out.access,full.access);assert.deepEqual(out.spaces,[home]);
  assert.deepEqual(out.profile,{...person,ai_draft_mode:'local'});
  assert(!Object.hasOwn(out.profile,'spaces'));
  assert.match(calls[0],/JOIN authn\."user" u ON u.id=p.user_id/);
  await readSpaces(client,true);
  assert.equal(calls.length,2);assert(calls[0].includes(calls[1]));
});
test('missing profile row cannot be combined with an otherwise valid identity',async()=>{
  await assert.rejects(getDeskAccess({async query(){return {rows:[]};}},{id:person.id},'local'),/SERVICE_UNAVAILABLE/);
});
test('known profile with no active workspaces is distinct from malformed data',()=>{
  assert.deepEqual(unpackIdentity({...full,spaces:[]}).spaces,[]);
  assert.deepEqual(unpackIdentity(full),{user:person,spaces:[home]});
  assert.deepEqual(unpackIdentity(person),{user:person});
  assert.equal(unpackIdentity({...person,ai_draft_mode:'local'}).user.id,person.id);
});
test('partial view, duplicate IDs, ambiguous roles, stale epochs and impossible time zones fail closed',()=>{
  for (const bad of [null,{},[],{...full,access:null},{...person,spaces:[]},{...person,access:'unknown'},
      {...full,profile:null},{...full,spaces:null},{...full,spaces:[home,home]},
      ...[{name:null},{role:'ADMIN'},{auth_epoch:0},{auth_epoch:'1'},{type:'UNKNOWN'},{id:''}].map(x=>({...full,spaces:[{...home,...x}]})),
      ...[{name:12},{id:''},{id:'a\nb'},{id:'a,b'},{email:null},{timezone:'Z/East/No'},{row_version:0},{timezone_confirmed:3}].map(x=>({...full,profile:{...person,...x}}))])
    assert.throws(()=>unpackIdentity(bad),/ACCESS_INVALID/);
});
test('older server must prove that its workspace reply still belongs to this account',()=>{
  assert.deepEqual(unpackSpaces({archive_actor:person.id,value:[home]},person.id),[home]);
  for(const body of [null,[],[home],{}, {archive_actor:'else',value:[home]}, {archive_actor:null,value:[home]},{archive_actor:person.id,value:null}])
    assert.throws(()=>unpackSpaces(body,person.id),/ACCESS_INVALID|ACCESS_CHANGED/);
});
test('request timing is finite and a late result cannot repair a superseded attempt',async()=>{
  let end!:(value:number)=>void;
  const pending=new Promise<number>(resolve=>{end=resolve;});
  const res=readDeadline(pending,15);
  await assert.rejects(res,/ACCESS_TIMEOUT/);end(1);
  assert.equal(await readDeadline(Promise.resolve(2),15),2);
  await assert.rejects(readDeadline(Promise.reject(new Error('source')),15),/source/);
});
test('problem copy comes from a fixed category without interpolating raw errors',()=>{
  assert.equal(accessProblem({status:503}),'service');
  assert.equal(accessProblem({status:429}),'limit');
  assert.equal(accessProblem(new Error('ACCESS_CHANGED')),'changed');
  assert.equal(accessProblem(new Error('ACCESS_TIMEOUT')),'timeout');
  assert.equal(accessProblem(new TypeError('private')),'connection');
  assert.equal(accessProblem(new Error('private')),'service');
});
test('current daily tab pins reads and writes, but must be able to discover sign-in changes',()=>{
  bindAccount(null,'');
  assert.deepEqual(protectRequest('/api/v1/actions','GET').headers,{});
  bindAccount(person.id,'one');
  for (const u of ['/api/v1/actions','/api/v1/notes?q=a','/api/v1/me','/api/auth/sign-out','/api/umi/tasks','/api/umi/watch']){
    const request=protectRequest(u,'POST',{'X-Flag':'1'});
    request.guard();assert.equal(request.headers['X-MWB-Expected-Actor'],person.id);
    assert.equal(request.headers['X-Flag'],'1');
  }
  for(const u of ['/api/v1/me','/api/v1/me?x=1','/api/v1/csrf','/api/auth/sign-out','/home'])
    assert.deepEqual(protectRequest(u,'GET').headers,{});
  assert.throws(()=>protectRequest('/api/v1/notes','POST',{'x-mwb-expected-actor':'other'}));
  const pinned=protectRequest('/api/v1/notes','GET',{'X-Mwb-Expected-Actor':person.id});
  assert.equal(Object.keys(pinned.headers).length,1);
  assert.throws(()=>protectRequest('/api/umi/watch','GET',{'X-Mwb-Expected-Actor':person.id,'x-mwb-expected-actor':person.id}));
  bindAccount(person.id,'one');pinned.guard();
  bindAccount(person.id,'two');assert.throws(pinned.guard);
  const operation=protectRequest('/api/v1/notes','POST');
  bindAccount(null,'');bindAccount(person.id,'two');assert.throws(operation.guard);
  bindAccount(null,'');
});
test('in the daily server every actor-backed v1 route checks a supplied actor, only the actual session grants access',()=>{
 assert.throws(()=>checkExpectedActor('/api/auth/sign-out','second',person.id,false),/FORBIDDEN/);
 checkExpectedActor('/api/auth/sign-out',undefined,person.id,false);
 for(const route of ['/api/auth/sign-out','/api/v1/workspaces','/api/v1/me','/api/v1/actions/:id/handoffs','/api/v1/reminders/rule-page','/api/v1/reminders/:id/ack','/api/v1/daily-today/ai-triage']){
    for(const wrong of ['','second',[person.id],'first,second',null])
      assert.throws(()=>checkExpectedActor(route,wrong,person.id,true),/FORBIDDEN/);
    checkExpectedActor(route,person.id,person.id,true);
    checkExpectedActor(route,undefined,person.id,true);
 }
});
test('space signature ignores order but preserves epoch and role, even for one account',()=>{
 const b={...home,id:home.id.slice(0,-1)+'8'};
 const original=authorizationKey([home,b]);
 assert.equal(original,authorizationKey([b,home]));
 assert.notEqual(original,authorizationKey([home,{...b,role:'MEMBER'}]));
 assert.notEqual(original,authorizationKey([{...home,auth_epoch:2},b]));
 assert.notEqual(original,authorizationKey([b]));
});
test('explicit profile read pins the account and a later switch invalidates its body',async t=>{
 bindAccount(person.id,'first');
 try{
   const calls=t.mock.method(globalThis,'fetch',async (path:string,config:RequestInit)=>{
     assert.equal(path,'/api/v1/me');
     assert.equal(config.method,'GET');
     assert.equal(config.credentials,'same-origin');
     assert.equal(config.mode,'same-origin');
     assert.equal(config.redirect,'error');
     assert.equal(new Headers(config.headers).get('X-MWB-Expected-Actor'),person.id);
     return Response.json(person);
   });
   await assert.rejects(accountRead('https://unrelated.invalid/',{}),/INVALID_LOCAL_READ/);
   const response=await accountRead('/api/v1/me',{});
   assert.equal(calls.mock.callCount(),1);
   response.checkAccount();pauseAccount();
   assert.throws(response.checkAccount);
   await assert.rejects(accountRead('/api/v1/me',{}));
   assert.equal(calls.mock.callCount(),1);
 }finally{bindAccount(null,'');}
});
test('proof covers only reads that finished before dispatch, and never a later switch',async t=>{
 bindAccount(person.id,authorizationKey([home]));
 let send!:()=>void,finish!:()=>void;
 const started=new Promise<void>(r=>{send=r;});
 const wait=new Promise<void>(r=>{finish=r;});
 try{
   let n=0;
   t.mock.method(globalThis,'fetch',async (path:string,config:RequestInit)=>{
     assert.equal(path,'/api/v1/workspaces');assert.equal(config.cache,'no-store');
     assert.equal(new Headers(config.headers).get('X-MWB-Local-Archive'),'1');
     assert.equal(new Headers(config.headers).get('X-MWB-Expected-Actor'),person.id);
     if(++n===1){send();await wait;}
     return Response.json({archive_actor:person.id,value:[home]});
   });
   const first=confirmVisibleAccess();
   assert.equal(first,confirmVisibleAccess());
   await Promise.race([started,first.then(()=>assert.fail('unexpected first proof'))]);
   const second=confirmVisibleAccess();
   assert.notEqual(first,second);await second;assert.equal(n,2);
   bindAccount(person.id,authorizationKey([{...home,auth_epoch:2}]));
   finish();await assert.rejects(first);
   const pending=confirmVisibleAccess();
   pauseAccount();await assert.rejects(pending);await assert.rejects(confirmVisibleAccess());
   assert.equal(n,2);
 }finally{finish();bindAccount(null,'');}
});
