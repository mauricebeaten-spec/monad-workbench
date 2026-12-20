// Run node --import tsx --test local/native-dispatch.test.mjs.
// Exercise the real rawApi -> nativeRequest path with no device, storage or network.
import {registerHooks} from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

const stubs=new Map([
    ['@capacitor/core',[
        'export const Capacitor={getPlatform:()=>"android"};',
        'export const registerPlugin=()=>({get:async()=>{await globalThis.bridge.wait;return {value:"synthetic"}}});',
        'export const CapacitorHttp={request:async args=>globalThis.bridge.dispatch(args)};'
    ].join('\n')],
    ['@capacitor/browser','export const Browser={}'],
    ['@capacitor/app','export const App={}'],
    ['@capacitor/local-notifications','export const LocalNotifications={}'],
    ['./read-only-view','export const readOnlyView=false,dailyMode=true,coreWrites=true,assertReadOnlyViewRequest=()=>{},assertDailyModeRequest=()=>{};'],
    ['./online-operations','export const onlineRecordRequest=()=>{};'],
    ['./offline-runtime','export const offlineRequest=()=>{},activeSync=null,requestSync=()=>{};'],
]);
const mocks=registerHooks({resolve(name,context,next){
    if(stubs.has(name))return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(stubs.get(name))};
    return next(name,context);
}});
const {rawApi}=await import('../apps/web/src/shared.tsx');
mocks.deregister();

function start(t,timeout,guard){
    const pending=Promise.withResolvers();
    const calls=[];
    globalThis.bridge={wait:pending.promise,dispatch({method,headers}){
        calls.push([method,headers['X-Mwb-Expected-Actor']]);
        return {status:200,data:{ok:true}};
    }};
    t.after(()=>{pending.resolve();delete globalThis.bridge});
    const request=rawApi('/api/v1/workspaces/one/records','POST',{title:'sample'},'one',{'X-Mwb-Expected-Actor':'person-a'},guard,timeout);
    return {calls,request,release:pending.resolve};
}
test('a timed-out identity lookup cannot start a late native write',async t=>{
    const {calls,request,release}=start(t,20,()=>{});
    const deadline=wait(55);
    await assert.rejects(request,{name:'TimeoutError'});
    await deadline;release();await wait(20);
    assert.deepEqual(calls,[]);
});
test('account is checked after the asynchronous vault lookup',async t=>{
    let current=true;
    const {calls,request,release}=start(t,500,()=>{if(!current)throw new Error('account changed')});
    current=false;release();
    await assert.rejects(request,/account changed/);
    assert.deepEqual(calls,[]);
});
test('one unchanged request reaches the intended account',async t=>{
    let checks=0;
    const {calls,request,release}=start(t,500,()=>checks++);
    release();
    assert.deepEqual(await request,{ok:true});
    assert.equal(checks,1);
    assert.deepEqual(calls,[['POST','person-a']]);
});
