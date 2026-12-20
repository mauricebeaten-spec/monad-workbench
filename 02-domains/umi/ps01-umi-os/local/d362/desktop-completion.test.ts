// Run in a fresh, isolated Node process. Stub host only. No sockets, production runtime or connectors.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createCompletionChannel} from './outbound-listener.mjs';
import {startOutbound} from './outbound-guest.mjs';
import {createDraftProvider,triageTodayInput,triageTodayVoice} from '../../packages/domain/ai-provider';
import {desktopReady,requestDesktop} from '../../packages/domain/desktop-completion';

test('bounded channel settles exactly once, aborts pending waits, releases slots and rejects after close',async()=>{
    const sent:any[]=[];
    const board=createCompletionChannel((m:unknown)=>sent.push(m));
    const call=(signal?:AbortSignal)=>board.call('completion','TASK_EXTRACT',{},signal);
    const stop=new AbortController();
    stop.abort();
    await assert.rejects(async()=>call(stop.signal));
    assert.equal(sent.length,0);
    const cancel=new AbortController();
    const wait=call(cancel.signal);
    cancel.abort();
    await assert.rejects(wait);
    const a=Array.from({length:8},()=>call());
    await assert.rejects(async()=>call(),/BRIDGE_BUSY/);
    board.receive({outboundId:sent[0].outboundId,data:'late'});
    assert.deepEqual(sent[1],{outboundId:sent[0].outboundId,kind:'cancel'});
    board.receive({outboundId:sent[2].outboundId,data:{choices:['one']}});
    board.receive({outboundId:sent[2].outboundId,data:'duplicate'});
    assert.deepEqual(await a[0],{choices:['one']});
    const extra=call();
    const expect=[...a.slice(1),extra].map(p=>assert.rejects(p,/BRIDGE_CLOSED/));
    board.close();
    await Promise.all(expect);
    await assert.rejects(async()=>call(),/BRIDGE_CLOSED/);
    assert.equal(sent.filter(m=>m.kind==='cancel').length,9);
    assert.equal(sent.length,19);
});
test('host delivery errors and malformed responses never turn into a success',async()=>{
    const fail=createCompletionChannel(()=>{throw Error('host failure');});
    for(let i=0;i<10;i++)await assert.rejects(async()=>fail.call('completion','TASK_EXTRACT',{}),/BRIDGE_UNAVAILABLE/);
    fail.close();
    const q:any[]=[];
    const bad=createCompletionChannel((m:unknown)=>q.push(m));
    const p=bad.call('completion','TASK_EXTRACT',{});
    bad.receive({outboundId:q[0].outboundId,error:true,data:'value'});
    await assert.rejects(p,/BRIDGE_UNAVAILABLE/);
    for(const message of [{error:false,data:{sent:true}},{data:undefined},{data:{}},{data:{sent:'true'}},{data:{sent:false}}]){
        const w=bad.call('wechat',null,{});
        bad.receive({outboundId:q.at(-1).outboundId,...message});
        await assert.rejects(w,/BRIDGE_UNAVAILABLE/);
    }
    const ack=bad.call('wechat',null,{});
    bad.receive({outboundId:q.at(-1).outboundId,data:{sent:true}});
    assert.deepEqual(await ack,{sent:true});
    bad.close();
});
test('one private channel for all daily entries, no real upstream or fallback',async()=>{
    const parent=realpathSync(tmpdir());
    const runtime=mkdtempSync(join(parent,'monad-channel-unit-'));
    assert.equal(dirname(realpathSync(runtime)),parent);
    const seen:string[]=[];
    const probe='合成单元夹具不应写入审计';
    const sent:unknown[]=[];
    assert.equal(desktopReady(),false);
    const preexisting=createDraftProvider({AI_PROVIDER:'fake'},runtime);
    const outbound=await startOutbound((m:any)=>{
        if(m.kind==='cancel')return;
        if(m.payload.stop)throw Error('host unavailable');
        seen.push(m.entry);
        assert.equal(m.kind,'completion');
        assert.deepEqual(Object.keys(m).sort(),['entry','kind','outboundId','payload']);
        if(m.payload.wait===true)return;
        const content=JSON.stringify({title:'示例',body:'合成回复',days:[]});
        const data={choices:[{message:{content}}]};
        queueMicrotask(()=>outbound.receive({outboundId:m.outboundId,data}));
    });
    try{
        assert.equal(desktopReady(),true);
        assert.equal(process.env.QWEN_BASE_URL,undefined);
        assert.equal(process.env.QWEN_API_KEY,undefined);
        await assert.rejects(requestDesktop('TASK_EXTRACT','{"stop":true}',new AbortController().signal,()=>sent.push('unexpected')));
        assert.equal(sent.length,0);
        for(const env of [{},{AI_PROVIDER:'fake'},{AI_PROVIDER:'other'}]){
            assert.throws(()=>createDraftProvider(env,runtime));
            await assert.rejects(triageTodayInput(env,runtime,'测试',{} as any,true),/AI_UPSTREAM_UNAVAILABLE/);
            await assert.rejects(triageTodayVoice(env,runtime,{silent:false} as any,{} as any,true),/AI_UPSTREAM_UNAVAILABLE/);
        }
        const all=['TASK_EXTRACT','TODAY_AI_TRIAGE','TODAY_VOICE_TRIAGE','KNOWLEDGE_QA',
            'MEETING_SUMMARY','TODAY_VOICE_ASR'] as const;
        for(const entry of all){
            const response=await requestDesktop(entry,'{}',new AbortController().signal,()=>sent.push(entry));
            assert.equal(JSON.parse(response).choices.length,1);
        }
        assert.deepEqual(seen,all);
        assert.deepEqual(sent,all);
        const provider=createDraftProvider(process.env,runtime);
        const ask=(approve:boolean)=>provider.generate({source:probe,instruction:'合成',shape:'示例',
            sensitivity:'S2',entry:'TASK_EXTRACT',outboundApproved:approve,fake:()=>{throw Error('unexpected')},
            decode:(v:any)=>v.title});
        await assert.rejects(preexisting.generate({fake:()=>true} as any),/AI_UPSTREAM_UNAVAILABLE/);
        try{
            process.env.AI_PROVIDER='fake';
            await assert.rejects(ask(true),/AI_UPSTREAM_UNAVAILABLE/);
            delete process.env.AI_PROVIDER;
            await assert.rejects(ask(true),/AI_UPSTREAM_UNAVAILABLE/);
        }finally{process.env.AI_PROVIDER='qwen';}
        await assert.rejects(ask(false));
        assert.equal(await ask(true),'示例');
        const attempts=JSON.parse(readFileSync(join(runtime,'qwen-daily-usage.json'),'utf8'));
        assert.equal(attempts.used,1);
        for(const name of readdirSync(runtime))assert.ok(!readFileSync(join(runtime,name),'utf8').includes(probe));
        const abort=new AbortController();
        const stalled=requestDesktop('TASK_EXTRACT','{"wait":true}',abort.signal,()=>{});
        abort.abort();
        await assert.rejects(stalled);
        outbound.close();
        assert.equal(desktopReady(),false);
        const n=seen.length;
        await assert.rejects(ask(true));
        await assert.rejects(async()=>requestDesktop('TASK_EXTRACT','{}',new AbortController().signal,()=>{}));
        assert.equal(seen.length,n);
        assert.deepEqual(JSON.parse(readFileSync(join(runtime,'qwen-daily-usage.json'),'utf8')),attempts);
    }finally{
        outbound.close();
        const exact=realpathSync(runtime);
        assert.equal(dirname(exact),parent);
        assert.equal(exact,runtime);
        assert.ok(exact.startsWith(join(parent,'monad-channel-unit-')));
        rmSync(exact,{recursive:true});
    }
});
