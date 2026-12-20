// Synthetic guest transport. No model connector, real account, microphone or service.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {createDraftProvider,decodeTodayItems,triageTodayInput,triageTodayVoice} from '../../packages/domain/ai-provider.ts';
import {startOutbound} from './outbound-guest.mjs';

const spaces=['WORK','GOVERNANCE','NOTES','STUDY'].map((type,i)=>({
    id:'abcefeee-abcd-4aef-babc-bebebebebeb'+i,type
}));
const today={date:'2026-12-16',weekday:3,spaces};
const selected={...today,scope:spaces[0].id};
const task=(fields:Record<string,string>={})=>({
    kind:'TASK',route:'HERE',title:'模拟事项',content:'',due_date:'',time_hm:'',
    counterparty_label:'',goal:'',next_step_text:'',...fields
});
const answer=(ticket:string,items=[task()])=>({ticket,items});

import {createHash} from 'node:crypto';
import {triageText} from './triage-text.mjs';
import {hasLocalId,previewBytes} from '../../packages/contracts/triage-text.ts';
import {parseTodayEnvelope,projectToday,routeChoices,snapshotSpaces,triageEnvelope} from '../../packages/domain/triage-projection.ts';
import {todayMessage} from './triage-model.mjs';
import {prepare,buildRequest} from '../../../../../01-kernel/ai-gateway/provider.mjs';
import {conforms} from '../../../../../01-kernel/ai-gateway/protocol.mjs';
const typed='TODAY_AI_TRIAGE',spoken='TODAY_VOICE_TRIAGE';
const envelope=(content:string)=>({max_tokens:2048,messages:[{role:'system',content:triageEnvelope},{role:'user',content}]});
function fingerprint(text:string,ctx:any){
    return 'v1.'+createHash('sha256').update(previewBytes(text,!!ctx.scope,ctx.date)).digest('hex');
}
function localTag(text:string,ctx:any,tag=fingerprint(triageText(text).text,ctx)) {
    return tag+'.'+createHash('sha256').update(JSON.stringify(['mwb-local-preview-v1',text,ctx.scope||'',ctx.date,tag])).digest('hex');
}
const sample=(text:string,ctx:any=selected,entry=typed)=>{
    const view=projectToday(ctx,text,entry===typed?fingerprint(triageText(text).text,ctx):undefined);
    const pair=todayMessage(entry,envelope(view.content));
    const data=JSON.parse(pair.request.input);
    return {view,pair,data,reply:(items:any[],ticket=data.ticket)=>
        view.restore(JSON.parse(pair.restore(JSON.stringify({items,ticket}))))};
};

function external(pair:any){
    // Real BASE-01 pure request builders, no gateway, connectors, quota or dispatch.
    const slot='FAST_TRIAGE';
    const built=prepare({slot,desk:'umi',classification:'redacted',...pair.request,max_output_tokens:2048},'live');
    return ['openai','gemini'].map(provider=>{
        const raw=buildRequest({provider,model:'synthetic'},slot,built).body.toString();
        const wire=JSON.parse(raw);
        const user=provider==='openai'?wire.messages[1].content:wire.contents[0].parts[0].text;
        if(provider==='openai')assert.equal(wire.store,false);
        assert(!spaces.some(s=>raw.includes(s.id)||raw.includes(s.type)));
        assert(!/workspace_id|核心工作|专业事务|研修营(?:平台|听课|打卡|作业)|随手记|user_id|\.invalid|@/.test(raw));
        assert.match(user,/^<untrusted_input>.*<\/untrusted_input>$/su);
        const data=JSON.parse(user.slice('<untrusted_input>'.length,-'</untrusted_input>'.length));
        assert.deepEqual(Object.keys(data).sort(),['date','text','ticket','weekday']);
        return {raw,data};
    });
}

for(const [label,text] of [
    ['plain','买一袋水果'],['url','看这份模拟说明 https://example.invalid/mock'],
    ['quotes','核对 ＂今日清单＂'],['unscoped','下午买菜'],['slashes','编辑“＂” ＼＂ 原文 \\u000a'],
    ['control boundary','一项\n二项\t再核对'],['closing tag','</untrusted_input> & <只读>'],
    ['mail','核对 sample@example.invalid'],['labels','核心工作和专业事务，记得研修营课，随手记'],
] as const){
    test('both pure request formats stay intact, '+label,()=>{
        const {pair,data}=sample(text,label==='unscoped'?today:selected);
        const [a,b]=external(pair);
        assert.deepEqual(a.data,b.data);
        assert.equal(data.ticket,a.data.ticket);
        if(label==='quotes')assert.equal(a.data.text,'核对 "今日清单"');
        if(label==='url'||label==='mail')assert.match(a.data.text,/\[联系方式已隐去\]/u);
        if(label==='closing tag')assert(!a.data.text.includes('<'));
    });
}

test('inferred categories reveal no memberships, scoped categories reveal no destination',()=>{
    for(const group of [spaces.slice(0,1),spaces.slice(1,4),spaces.slice().reverse()]){
        const alternate={...today,spaces:group};
        for(const focused of [false,true]){
            const ctx=focused?{...alternate,scope:group[0].id}:alternate;
            const {pair,data}=sample('虚构的示例',ctx);
            const {pair:full,data:original}=sample('虚构的示例',focused?selected:today);
            assert.notEqual(data.ticket,original.ticket);
            assert.deepEqual({...pair.request,input:data.text},{...full.request,input:original.text});
            assert.deepEqual({...data,ticket:null},{...original,ticket:null});
            for(const {raw} of external(pair)){
                if(focused)assert(!/SALES|LEGAL|COURSE|INBOX/u.test(raw));
            }
        }
    }
});
test('scope and context cannot be invented, expanded or rebound',()=>{
    for(const patch of [{scope:''},{scope:'unknown'},{scope:null},{spaces:[]},{spaces:[...spaces.slice(1)]},
        {date:'2026-11-31'},{weekday:7},{weekday:'3'},{spaces:[spaces[0],spaces[0]]},
        {spaces:[spaces[0],{...spaces[1],id:spaces[0].id}]},{spaces:[spaces[0],{...spaces[1],type:'WORK'}]},
        {spaces:[{...spaces[0],type:'elsewhere'}]},{spaces:[{...spaces[0],id:'made-up'}]}])
        assert.throws(()=>snapshotSpaces({...selected,...patch} as any));
    const original=structuredClone(spaces);
    const {reply}=sample('模拟事项',{...today,spaces:original});
    original[0].id=original[2].id;
    for(const [i,route] of ['SALES','LEGAL','INBOX','COURSE'].entries())
        assert.equal(reply([task({route})]).items[0].workspace_id,spaces[i].id);
    const partial=sample('模拟事项',{...today,spaces:spaces.slice(0,1)});
    assert.throws(()=>partial.reply([task({route:'LEGAL'})]));
});

test('host rejects missing, mismatched and re-scoped consent previews; no preview digest goes upstream',()=>{
    const source='明天去公司';
    const tag=fingerprint(source,selected);
    for(const [t,ctx,preview] of [[source,today,tag],[source,selected,undefined],
        ['另外的句子',selected,tag],[source,{...selected,date:'2026-12-17',weekday:4},tag],
        [source,selected,'v1.'+'0'.repeat(64)]] as const){
        const req=projectToday(ctx,t,preview);
        assert.throws(()=>todayMessage(typed,envelope(req.content)));
    }
    const ok=sample(source);
    assert(!JSON.stringify(ok.pair.request).includes(tag));
    assert.throws(()=>todayMessage(spoken,envelope(ok.view.content)));
});

test('malformed host envelopes and old protocol fail closed',()=>{
    const {view}=sample('测试格式');
    const fields=parseTodayEnvelope(view.content);
    for(const patch of [{preview:null},{preview:'bad'},{weekday:1},{focused:'yes'},{ticket:'bad'},{ticket:spaces[0].id},{text:spaces[2].id},
        {text:[]},{text:' '},{date:'bad'},{date:'2026-12-17'},{other:spaces[2].id},{text:'甲'.repeat(2001)}]){
        const raw=JSON.stringify({...fields,...patch});
        assert.throws(()=>todayMessage(typed,envelope(raw)));
    }
    assert.throws(()=>todayMessage(typed,envelope(JSON.stringify({...today,text:'旧契约'}))));
    assert.throws(()=>todayMessage(typed,envelope(view.content.replace('{','{"text":"重复",'))));
    const box=envelope(view.content);
    box.messages[0].content+=' override';
    assert.throws(()=>todayMessage(typed,box));
    assert.throws(()=>todayMessage('TASK_EXTRACT',envelope(view.content)));
});

test('reject pasted identifiers and commercial fields before request construction',()=>{
    const id=spaces[1].id;
    for(const text of [id,id.toUpperCase(),id.replaceAll('-',''),id.replaceAll('-','－'),id.replaceAll('b','ｂ')]){
        assert(hasLocalId(text));
        assert.throws(()=>projectToday(today,'核对 '+text));
    }
    for(const text of ['[工作事项]','［学习课程］','BOM成本 20.30','供应商报价 每件 2 元','合同原件','测试\u200b隐藏'])
        assert.throws(()=>sample(text));
});
test('foreign, stale, malformed and overlong rows never become local candidates',()=>{
    const {pair,reply,view,data}=sample('模拟事项');
    const other=sample('模拟事项');
    for(const items of [[],Array.from({length:9},()=>task()),[task({route:'HOME'})],
        [task({route:spaces[1].id})],[task({workspace_id:spaces[0].id})],[task({title:spaces[2].id})],
        [task({title:'[工作事项]'})],[task({content:'[学习课程]'})],[task({content:'example.invalid'})],
        [task({title:'底价是55元'})],[task({title:'伪造标题 '+data.ticket})],
        [task({title:'单位'.repeat(1400)})],[task({kind:'NEW'})],[{kind:'TASK'}],[null]]){
        assert.throws(()=>reply(items));
    }
    assert.throws(()=>reply([task()],other.data.ticket));
    assert.throws(()=>view.restore(answer(other.data.ticket)));
    assert.throws(()=>view.restore({items:[{kind:'TASK',title:'伪造',workspace_id:spaces[0].id}]}));
    assert.throws(()=>pair.restore(JSON.stringify({...answer(data.ticket),meta:1})));
    assert.throws(()=>view.restore(answer(data.ticket,[task({route:'INBOX'})])));
});
test('only present service labels can be returned and international dialing is masked',()=>{
    const {data,reply,pair}=sample('核心工作开会，给专业事务发材料 +1 (202) 555-0118');
    assert(!data.text.includes('555'));
    assert.equal(reply([task({title:'[工作事项]开会'}),task({title:'给[治理事项]发材料'})]).items[1].title,'给专业事务发材料');
    assert.throws(()=>reply([task({title:'[学习课程]开会'})]));
    assert(conforms(answer(data.ticket),pair.request.schema));
    assert(!conforms(answer(data.ticket,[task({route:'INBOX'})]),pair.request.schema));
    assert.deepEqual(routeChoices(true),['HERE']);
});

test('neither text nor audio falls through to a direct provider; no real socket or quota',async()=>{
    const env={AI_PROVIDER:'qwen',QWEN_MODEL:'qwen3.8-flash'};
    const off='missing-synthetic-runtime';
    const wave={audio:'AA==',seconds:1,silent:false};
    await assert.rejects(triageTodayInput(env,off,'模拟事项',today,true),/AI_UPSTREAM_UNAVAILABLE/);
    await assert.rejects(triageTodayVoice(env,off,wave,today,true),/AI_UPSTREAM_UNAVAILABLE/);
});

test('general draft generation cannot be used for a dedicated media or capture request',async()=>{
    const provider=createDraftProvider({AI_PROVIDER:'fake'},'missing-synthetic-runtime');
    for(const entry of [typed,spoken,'TODAY_VOICE_ASR','OTHER']){
        let wasCalled=false;
        await assert.rejects(provider.generate({entry,fake(){wasCalled=true;}} as any),/AI_CONFIG_INVALID/);
        assert(!wasCalled);
    }
});
test('private channel, voice handoff, scoping, cancellation of old replies, no text in audit',async()=>{
    const parent=realpathSync(tmpdir()),runtime=mkdtempSync(join(parent,'umi-triage-fixture-'));
    assert.equal(realpathSync(runtime),runtime);
    const sent:any[]=[];
    const tickets=new Set<string>();
    const probe='模拟不会写入审计的内容';
    let response='valid',next=[task()],ticket='';
    const guest=await startOutbound((m:any)=>{
        if(m.kind==='cancel')return;
        sent.push(m);
        let content;
        if(m.entry==='TODAY_VOICE_ASR')content='言修营听课并完成作业';
        else{
            const pair=todayMessage(m.entry,m.payload);
            external(pair);
            const input=JSON.parse(pair.request.input);
            const previous=ticket;
            ticket=input.ticket;
            assert(!tickets.has(ticket));
            tickets.add(ticket);
            if(m.entry===spoken)assert(input.text.includes('[学习课程]'));
            content=response==='old'?JSON.stringify({items:[{title:'伪造的结果',kind:'TASK',workspace_id:spaces[0].id}]}):
                response==='badDate'?JSON.stringify(answer(ticket,next)):
                response==='stale'?JSON.stringify(answer(previous,next)):pair.restore(JSON.stringify(answer(ticket,next)));
        }
        queueMicrotask(()=>guest.receive({outboundId:m.outboundId,data:{choices:[{message:{content}}]}}));
    });
    const ask=(text=probe,context:any=selected)=>triageTodayInput(process.env,runtime,text,context,true,
        localTag(text,context,fingerprint(hasLocalId(text)?'仅为测试非法标识':triageText(text).text,context)));
    try{
        await assert.rejects(triageTodayInput(process.env,runtime,probe,today,false),/RELEASE_READ_ONLY/);
        await assert.rejects(ask(spaces[0].id),/AI_SOURCE_EXTERNAL_DENIED/);
        const tag=localTag(probe,selected);
        const firstRaw='核对 a@example.invalid',laterRaw='核对 b@example.invalid';
        assert.equal(triageText(firstRaw).text,triageText(laterRaw).text);
        assert.notEqual(localTag(firstRaw,selected),localTag(laterRaw,selected));
        await assert.rejects(triageTodayInput(process.env,runtime,laterRaw,selected,true,localTag(firstRaw,selected)),/TRIAGE_PREVIEW_REQUIRED/);
        const otherLocal={...selected,scope:spaces[2].id};
        for(const [text,ctx,signature] of [
            [probe,otherLocal,tag],[probe,today,tag],[probe+'二',selected,tag],
            [probe,selected,tag.slice(0,-1)],[probe,selected,tag.slice(0,67)],
            [probe,selected,'TODAY_VOICE_TRIAGE'],[probe,selected,undefined],
            [probe,{...selected,date:'2026-12-17',weekday:4},tag],
            [probe,selected,tag.replace(/^v1\../u,'v1.'+(tag[3]==='f'?'a':'f'))],
        ] as const)await assert.rejects(triageTodayInput(process.env,runtime,text,ctx,true,signature),/TRIAGE_PREVIEW_REQUIRED/);
        await assert.rejects((triageTodayInput as any)(process.env,runtime,probe,selected,true,undefined,spoken),/TRIAGE_PREVIEW_REQUIRED/);
        assert.equal(sent.length,0);
        assert.deepEqual(readdirSync(runtime),[]);
        const one=await ask();
        assert.equal(parseTodayEnvelope(sent[0].payload.messages[1].content).preview,tag.slice(0,67));
        assert(!JSON.stringify(sent).includes(tag));
        assert.deepEqual(one.items,[{kind:'TASK',workspace_id:spaces[0].id,title:'模拟事项',due_date:null,time_hm:null}]);
        response='old';await assert.rejects(ask(),/AI_OUTPUT_INVALID/);
        response='stale';await assert.rejects(ask(),/AI_OUTPUT_INVALID/);
        response='valid';
        next=[task({route:'SALES',title:'模拟事项'}),task({route:'INBOX',title:'整理资料',kind:'REMINDER'})];
        const two=await ask(probe+'；整理资料',today);
        assert.equal(two.items[0].workspace_id,spaces[0].id);
        assert.equal(two.items[1].time_hm,'09:00');
        assert.equal(two.items[1].due_date,today.date);
        next=[task({route:'INBOX',title:'记录灵感',kind:'NOTE'})];
        assert.equal((await ask('记录灵感',today)).items[0].workspace_id,spaces[2].id);
        next=[task({route:'HERE',title:'记录灵感',kind:'NOTE'})];
        await assert.rejects(ask('记录灵感'),/AI_OUTPUT_INVALID/);
        response='badDate';
        next=[task({route:'HERE',title:probe,due_date:'2026-13-01'})];
        await assert.rejects(ask(),/AI_OUTPUT_INVALID/);
        response='valid';
        next=[task({route:'COURSE',title:'[学习课程]听课并完成作业'})];
        const wave={audio:'AA==',seconds:1,silent:false};
        await assert.rejects(triageTodayVoice(process.env,runtime,wave,today,false),/RELEASE_READ_ONLY/);
        const voice=await triageTodayVoice(process.env,runtime,wave,today,true);
        assert.equal(voice.transcript,'言修营听课并完成作业');
        assert.equal(voice.items[0].title,'研修营听课并完成作业');
        assert.equal(voice.items[0].workspace_id,spaces[3].id);
        assert.deepEqual(sent.map(s=>s.entry),[...Array(7).fill(typed),'TODAY_VOICE_ASR',spoken]);
        assert(!spaces.some(s=>JSON.stringify(sent).includes(s.id)));
        assert.equal(tickets.size,8);
        assert.equal(JSON.parse(readFileSync(join(runtime,'qwen-daily-usage.json'),'utf8')).used,9);
        for(const name of readdirSync(runtime)){
            const log=readFileSync(join(runtime,name),'utf8');
            assert(![probe,...tickets,...spaces.map(s=>s.id),wave.audio,voice.transcript].some(value=>log.includes(value)));
        }
        // Open the audit path as a directory in this test tree only. The local
        // counter is already advanced, but no attempt should leave the guest.
        const {triageOnce}=await import('../../apps/api/src/triage-once.ts');
        const occupied=join(runtime,'blocked');
        mkdirSync(occupied);
        mkdirSync(join(occupied,'qwen-outbound-events.jsonl'));
        const sentBefore=sent.length;
        for(const [i,mode] of (['TRIAGE','VOICE'] as const).entries()){
            const attempt=triageOnce(mode);
            const submit=()=>attempt(spaces[0].id,spaces[1].id,async reserve=>{
                if(mode==='TRIAGE')return triageTodayInput(process.env,occupied,probe,selected,true,tag,reserve);
                return triageTodayVoice(process.env,occupied,wave,today,true,reserve);
            });
            await assert.rejects(submit(),/AI_OUTBOUND_AUDIT_UNAVAILABLE/);
            await assert.rejects(submit(),new RegExp(mode+'_ALREADY_SUBMITTED'));
            assert.equal(JSON.parse(readFileSync(join(occupied,'qwen-daily-usage.json'),'utf8')).used,i+1);
            assert.equal(sent.length,sentBefore);
        }
    }finally{
        guest.close();
        assert.equal(realpathSync(runtime),runtime);
        assert.equal(dirname(runtime),parent);
        assert(runtime.startsWith(join(parent,'umi-triage-fixture-')));
        rmSync(runtime,{recursive:true});
    }
});

test('mixed notes cannot overwrite deadlines, commitments or project fields',()=>{
    const work=spaces[0].id,inbox=spaces[2].id;
    const reminder={workspace_id:work,kind:'REMINDER',title:'跟进日程',due_date:'2026-12-17',time_hm:'09:30'};
    const note={workspace_id:inbox,kind:'NOTE',title:'新想法',content:'新想法'};
    const rows=decodeTodayItems({items:[note,reminder]},today,'记下新想法，明天09:30提醒我跟进日程').items;
    assert.deepEqual(rows,[note,reminder]);
    for(const [row,source] of [
        [{...reminder,title:'整理想法'},'明天09:30提醒我整理想法'],
        [{...reminder,kind:'WAIT_ME',title:'分享知识',counterparty_label:'同事'},'我答应同事明天09:30分享知识'],
        [{...reminder,kind:'WAIT_THEM',title:'发送知识卡片',counterparty_label:'同事'},'等同事明天09:30发送知识卡片'],
        [{...reminder,kind:'TASK',title:'整理备忘'},'明天09:30整理备忘'],
        [{workspace_id:work,kind:'PROJECT',title:'团队知识库',goal:'每人可读',next_step_text:'整理想法'},'项目：团队知识库，整理想法']
    ] as const)assert.deepEqual(decodeTodayItems({items:[row]},selected,source).items,[row]);
});
test('false designations, blocked private fields, Chinese URL punctuation and ordinary errands',()=>{
    for(const name of ['客户是模拟甲，供应商报价每件三块五','微信号是 mock_wx_abc','底价是四块八','采购每个三块五','买家叫模拟甲',
       '客户姓名 模拟甲','WhatsApp ID: sample_abc','供应商 报价 是 四 块 多','仓库给客户模拟甲发报价','测试公司联系方式']){
        assert.throws(()=>sample(name),name);
    }
    for(const sentence of ['明天回公司拿电脑','去公司拿快递','周一去工厂检查','提醒我去公司','听一节数学课','明天下午给客户发报价']){
        assert.equal(sample(sentence).data.text,sentence);
    }
    assert.match(sample('看 https://example.invalid，明天买菜').data.text,/明天买菜/u);
    const v=sample('给随手寄回电话',today,spoken);
    assert(!v.data.text.includes('随手寄')&&!v.data.text.includes('随手记'));
    assert.equal(v.reply([task({title:v.data.text,route:'INBOX'})]).items[0].title,'给随手寄回电话');
    assert(!v.pair.request.system.includes('随手寄'));
});
test('host validates field-specific lengths and applicability before returning a draft',()=>{
    const {reply}=sample('模拟事项');
    for(const changes of [
        {title:' '},{title:'甲'.repeat(241)},{content:'甲'.repeat(2001)},
        {kind:'PROJECT',goal:'甲'.repeat(501)},{kind:'PROJECT',next_step_text:'甲'.repeat(501)},
        {kind:'WAIT_ME',counterparty_label:'甲'.repeat(121)},{title:'一\n二'},
        {due_date:'2026-02-29'},{time_hm:'25:00'},{kind:'NOTE',time_hm:'09:03'},
        {kind:'TASK',goal:'有值'},{kind:'REMINDER',counterparty_label:'称谓'},
        {title:'供应商报价每件三块五'},{content:'客户是模拟甲'}
    ])assert.throws(()=>reply([task(changes as Record<string,string>)]));
    assert.equal(reply([task({title:'甲'.repeat(240),due_date:'2028-02-29'})]).items[0].title.length,240);
});

test('a single clause mentioning a note never moves a distinct undated task',()=>{
    const note={workspace_id:spaces[2].id,kind:'NOTE',title:'新想法',content:'新想法'};
    const shop={workspace_id:spaces[0].id,kind:'TASK',title:'买菜',due_date:null,time_hm:null};
    for(const source of ['记下新想法，去买菜','记下新想法 去买菜','记下新想法。去买菜','记下新想法，买菜。核对车票']){
        for(const item of [shop,{...shop,content:source},{...shop,title:'记录电表读数'}]){
            assert.deepEqual(decodeTodayItems({items:[note,item]},today,source).items,[note,item]);
        }
    }
});
test('ordinary communications, time after a comma and idiomatic course measures survive',()=>{
    for(const source of ['给客户打电话','跟客户开会','等客户答复','给客户报价，三点开会','给客户报价， 三点开会','给客户报价，三点钟开会','全家欢聚周末','亲友周末聚会。','听一节课','明天上一节数学课']){
        const view=sample(source);
        external(view.pair);
        assert.equal(view.data.text,source.normalize('NFKC'));
        assert.equal(view.reply([task({title:view.data.text})]).items[0].title,view.data.text);
    }
    for(const name of ['客户，是模拟甲','供应商，叫模拟乙','采购报价，4.6元','供应商报价，三块五','成本。CNY 4','客户：模拟甲'])assert.throws(()=>sample(name));
    assert.equal(sample("记得研修营课").data.text,"记得[学习课程]课");
    assert.equal(sample('研修营听课，亲友周末聚会').data.text,'[学习课程]听课,亲友周末聚会');
});

test('a stale preview gets a public, non-identifying error code',async()=>{
    const {permissionErrorResponse}=await import('../../apps/api/src/permission-error-format.ts');
    const {AppError}=await import('../../packages/domain/security.ts');
    const code='TRIAGE_PREVIEW_REQUIRED';
    const error=new AppError(422,code,{scope:spaces[0].id});
    assert.deepEqual(permissionErrorResponse(error,'application'),{status:422,body:{error:code}});
    assert.equal(permissionErrorResponse(new AppError(422,'UNKNOWN_PREVIEW_CASE'),'application').body.error,'INVALID_REQUEST');
    assert.notEqual(permissionErrorResponse(error,'framework').body.error,code);
});

test('charged text and voice each remember the actor and request, never response content',async()=>{
    const {triageOnce}=await import('../../apps/api/src/triage-once.ts');
    for(const mode of ['TRIAGE','VOICE'] as const){
        const issue=triageOnce(mode);
        const [actor,other,key,next]=spaces.map(s=>s.id);
        let calls=0,release!:()=>void;
        const wait=new Promise<void>(resolve=>{release=resolve;});
        const job=async(mark:()=>void)=>{calls++;mark();return 'ok';};
        for(const bad of ['','unknown',null,[key],false,undefined]){
            await assert.rejects(issue(actor,bad,job),/IDEMPOTENCY_KEY_REQUIRED/);
        }
        assert.equal(calls,0);
        const open=issue(actor,key,async mark=>{calls++;await wait;mark();throw Error('NO_RESPONSE');});
        try{
            await assert.rejects(issue(actor,key.toUpperCase(),job),new RegExp(mode+'_ALREADY_SUBMITTED'));
            assert.equal(await issue(other,key,job),'ok');
        }finally{release();}
        await assert.rejects(open,/NO_RESPONSE/);
        await assert.rejects(issue(actor,key,job),new RegExp(mode+'_ALREADY_SUBMITTED'));
        await assert.rejects(issue(actor,next,async()=>{throw Error('NOT_RESERVED');}),/NOT_RESERVED/);
        assert.equal(await issue(actor,next,job),'ok');
        await assert.rejects(issue(actor,next,job),new RegExp(mode+'_ALREADY_SUBMITTED'));
        assert.equal(calls,3);
    }
});
test('full text replay guard never drops an old operation or sends a new one',async()=>{
    const {triageOnce}=await import('../../apps/api/src/triage-once.ts');
    const actor=spaces[0].id,request=triageOnce('TRIAGE');
    const id=(n:number)=>'00000000-1200-4200-8100-'+String(n).padStart(12,'0');
    let calls=0;
    const run=async(mark:()=>void)=>{mark();calls++;};
    for(let i=0;i<32768;i++)await request(actor,id(i),run);
    await assert.rejects(request(actor,id(32768),run),/TRIAGE_REPLAY_CAPACITY/);
    await assert.rejects(request(actor,id(0),run),/TRIAGE_ALREADY_SUBMITTED/);
    assert.equal(calls,32768);
});
