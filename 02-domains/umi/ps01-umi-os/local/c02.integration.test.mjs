import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {startInbox} from './c02-inbox.mjs';
import {startConsole} from './c02/service.mjs';
import {day} from './c02/content.mjs';
import {signature} from '../../../../01-kernel/privacy-gate/delivery.mjs';
import {publish} from '../../../../01-kernel/privacy-gate/publish.mjs';

test('C02 PostgreSQL 17、来源 HTTP 和归档集成',async t=>{
  const inbox=await startInbox(true);
  t.after(()=>inbox.stop());
  const dir=fs.mkdtempSync(path.join(inbox.dir,'integration-')),ownerId=randomUUID();
  const mock=http.createServer((req,res)=>{
    const owner=req.headers.cookie==='session=owner';
    let value;
    if(req.url==='/api/v1/health/ready') value={status:'ok'};
    else if(req.url==='/api/v1/me' && req.headers.cookie) value={id:owner?ownerId:'another'};
    else if(req.url==='/api/v1/csrf'&&owner)value={token:'test-only-token'};
    else if(req.url==='/api/v1/daily-today'&&owner)value={date:day(),today_tasks:[{}],focus_tasks:[],overdue_tasks:[],open_commitments:[],tomorrow_items:[],review_counts:{done_last_7:2}};
    else if(req.url.startsWith('/internal/')) value={page:'source-approval',link:req.url};
    else {res.statusCode=401;value={error:'AUTH'};}
    res.setHeader('content-type','application/json');res.end(JSON.stringify(value));
  });
  await new Promise(r=>mock.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>mock.close(r)));
  const base='http://127.0.0.1:'+mock.address().port,origin='http://127.0.0.1:44391';
  const cfg={origin,authBase:base,ownerId,port:44391,stateDir:path.join(dir,'state'),vaultDir:path.join(dir,'vault'),
    origins:{work:base,ops:base,external:base},policies:Object.fromEntries(['work','ops','external','radar'].map(k=>[k,{expected:2,max_age_seconds:60,api_budget:0}]))};
  let app=await startConsole(cfg,inbox);
  t.after(()=>app.close());
  const client=new pg.Client({connectionString:inbox.inboxUrl});await client.connect();t.after(()=>client.end());
  const headers={host:new URL(origin).host,cookie:'session=owner',origin,'x-csrf-token':'test-only-token'};
  const get=(path,h=headers)=>app.inject({url:'/api/umi/'+path,headers:h});
  const post=(route,payload,h=headers)=>app.inject({method:'POST',url:'/api/umi/'+route,headers:{...h,'content-type':'application/json'},payload:JSON.stringify(payload)});
  let clock=Date.now()-2000;
  const signed=(source,kind,raw,stamp=String(++clock))=>{
    const bytes=Buffer.from(raw);
    return app.inject({method:'POST',url:'/api/umi/incoming/'+source+'/'+kind,headers:{'content-type':'application/json','x-umi-at':stamp,
      'x-umi-signature':signature(inbox.keys[source],source,kind,stamp,bytes)},payload:bytes});
  };
  const task=(domain,label)=>({source_domain:domain,codename_summary:label,due_at:day()+'T09:00:00Z',deep_link:'/internal/'+domain+'/tasks/'+randomUUID()});
  await t.test('个人操作逐次核对 owner、来源站点和 CSRF',async()=>{
    assert.equal((await get('state',{host:new URL(origin).host})).statusCode,401);
    assert.equal((await get('state',{...headers,cookie:'session=other'})).statusCode,403);
    assert.equal((await post('settings',{key:'low',value:true},{...headers,origin:'https://untrusted.invalid'})).statusCode,403);
    assert.equal((await post('settings',{key:'low',value:true},{...headers,'x-csrf-token':'invalid'})).statusCode,403);
    assert.equal((await get('state')).json().briefs.morning.lines[0],'今天有 1 件任务，其中重点 0 件。');
  });
  await t.test('三个发件方、四字段 SQL 和审批回链，拒绝多字段、来源串用、旧重放',async()=>{
    await post('settings',{key:'inbox',value:true});
    for(const [src,domain,label] of [['work','work','复核提案'],['ops','work','核验批次'],['external','external','核对预算']]){
      const data=task(domain,label),raw=JSON.stringify(data),ts=String(++clock);
      assert.equal((await signed(src,'tasks',raw,ts)).statusCode,200);
      assert.equal((await signed(src,'tasks',raw,ts)).statusCode,200);
      assert.deepEqual((await client.query('SELECT * FROM umi_core.umi_task WHERE deep_link=$1',[data.deep_link])).rows,[data]);
      const r=await get('open/'+domain+'/'+data.deep_link.split('/').at(-1));assert.equal(r.statusCode,303);
      assert.equal((await(await fetch(r.headers.location)).json()).link,data.deep_link);
      assert.equal((await signed(src,'tasks',JSON.stringify({...data,attachment:'never-retain'}))).statusCode,400);
      assert.equal((await signed(src,'tasks',raw.replace('{','{"source_domain":"bogus",'))).statusCode,400);
      assert.equal((await signed(src==='ops'?'work':'ops','tasks',raw)).statusCode,400);
      assert.equal((await signed(src,'tasks',raw,String(Number(ts)-1))).statusCode,409);
      assert.equal((await post('incoming/'+src+'/tasks',data)).statusCode,401);
    }
    const now=task('work','核验批次');
    await publish({origin,source:'ops',kind:'tasks',raw:JSON.stringify(now),key:inbox.keys.ops});
    await assert.rejects(publish({origin,source:'ops',kind:'tasks',raw:JSON.stringify({...now,customer:'never-retain'}),key:inbox.keys.ops}));
    assert.equal((await client.query('SELECT count(*) n FROM umi_core.umi_task WHERE deep_link=$1',[now.deep_link])).rows[0].n,'1');
  });
  await t.test('监工未接入、变化、无变化、部分 406、空跑与陈旧凭据',async()=>{
    let time=Date.now()-2000;
    const whole={observed_at:new Date(time).toISOString(),expected:2,attempted:2,parsed:2,valid:2,evidenced:2,compared:2,added:1,http406:0,repeat_runs:0,window_runs:1,api_cost:0,opportunities:0,converted:0};
    const status=async id=>(await get('watch')).json().watches.find(w=>w.id===id);
    assert.equal((await status('radar')).state,'任务失效');
    for(const [change,result] of [[{},'正常运行'],[{added:0},'有效核查后真实无变化'],[{http406:1},'质量下降'],[{attempted:0,parsed:0,valid:0,compared:0,added:0,evidenced:0},'任务失效']]){
      whole.observed_at=new Date(++time).toISOString();
      assert.equal((await signed('work','runs',JSON.stringify({...whole,...change}))).statusCode,200);
      assert.equal((await status('work')).state,result);
    }
    assert.equal((await signed('work','runs',JSON.stringify(whole))).statusCode,409);
    assert.equal((await signed('ops','runs',JSON.stringify({...whole,observed_at:new Date(Date.now()-300000).toISOString()}))).statusCode,200);
    assert.equal((await status('ops')).state,'任务失效');
    assert.equal((await signed('ops','runs',JSON.stringify({...whole,note:'never-retain'}))).statusCode,400);
  });
  await t.test('四个角色切换、独立开关、低精力和重启保留',async()=>{
    for(const role of ['steward','negotiator','coach','red'])assert.equal((await post('settings',{key:'persona',value:role})).json().persona,role);
    assert.equal((await post('settings',{key:'low',value:true})).json().low,true);
    await post('settings',{key:'inbox',value:false});assert.deepEqual((await get('state')).json().tasks,[]);
    assert.equal((await signed('ops','tasks',JSON.stringify(task('work','核验批次')))).statusCode,403);
    await post('settings',{key:'watchdog',value:false});assert.deepEqual((await get('watch')).json(),{enabled:false,watches:[]});
    await app.close();app=await startConsole(cfg,inbox);
    const state=(await get('state')).json();assert.equal(state.settings.persona,'red');assert.equal(state.settings.low,true);assert.equal(state.settings.flags.inbox,false);
    await post('settings',{key:'inbox',value:true});
  });
  await t.test('红队预览、明确归档、兑现复盘、早晚简报导出与手工编辑保护',async()=>{
    const data={kind:'budget',minutes:30,review_day:day(),cash_cents:100,exit_cents:20,recovery_cents:10,bounded:true};
    const d=(await post('decision/preview',data)).json();
    for(const term of ['红队反例','1.10 元','止损线',day()])assert.ok(d.body.includes(term));
    assert.equal(fs.existsSync(path.join(cfg.vaultDir,'Umi-归档')),false);
    assert.equal((await post('decision/archive',{...data,minutes:32,preview:d.id})).statusCode,409);
    const r=await post('decision/archive',{...data,preview:d.id});
    assert.equal(r.statusCode,200,r.body);
    assert.equal(fs.readFileSync(path.join(cfg.vaultDir,r.json().path),'utf8'),d.body);
    assert.equal((await post('decision/archive',{...data,preview:d.id})).statusCode,200);
    assert.equal((await get('state')).json().context.reviews,1);
    const review=await post('decision/review',{id:d.id,result:'refute'});
    assert.ok(fs.readFileSync(path.join(cfg.vaultDir,review.json().path),'utf8').includes('[['+d.name.slice(0,-3)+']]'));
    assert.equal((await get('state')).json().context.reviews,0);
    assert.equal((await post('decision/review',{id:d.id,result:'support'})).statusCode,409);
    for(const period of ['morning','evening']){
      const b=(await get('state')).json().briefs[period],answer=await post('brief/export',{period,preview:b.name});
      const file=path.join(cfg.vaultDir,answer.json().path);
      assert.ok(fs.readFileSync(file,'utf8').includes(b.heading));fs.appendFileSync(file,'手工补记');
      assert.equal((await post('brief/export',{period,preview:b.name})).statusCode,409);
      assert.ok(fs.readFileSync(file,'utf8').endsWith('手工补记'));
    }
  });
});
