import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {startInbox} from './c02-inbox.mjs';
import {startConsole} from './c02/service.mjs';
import {day} from './c02/content.mjs';

test('C03 个人工作台 · 独立 PG17、真实回环 HTTP',async t=>{
  const inbox=await startInbox(true,false,true);
  const dir=fs.mkdtempSync(path.join(inbox.dir,'c03-test-'));
  const owner=randomUUID(),space=randomUUID(),privateProject=randomUUID();
  const now=day(),origin='http://127.0.0.1:44394';
  const source=http.createServer((req,res)=>{
    let v={};
    if(req.url==='/api/v1/health/ready')v={status:'ok'};
    else if(req.url==='/api/v1/me')v={id:req.headers.cookie==='session=self'?owner:randomUUID()};
    else if(req.url==='/api/v1/csrf')v={token:'synthetic-csrf'};
    else if(req.url==='/api/v1/daily-today')v={date:now,today_tasks:[{}],focus_tasks:[{}],overdue_tasks:[],open_commitments:[],tomorrow_items:[],review_counts:{done_last_7:0}};
    else if(req.url==='/api/v1/workspaces')v=[{id:space,type:'STUDY',role:'OWNER'},{id:randomUUID(),type:'WORK'}];
    else if(req.url==='/api/v1/actions?kind=PROJECT&space='+space+'&limit=50')v={items:[{id:privateProject,title:'学习计划',workspace_id:space,record_kind:'PROJECT',created_by:owner,visibility:'OWNER_ONLY'},
      {id:randomUUID(),title:'RESTRICTED',workspace_id:space,record_kind:'PROJECT',created_by:owner,visibility:'WORKSPACE_MEMBERS'}],has_more:false};
    else res.statusCode=404;
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(v));
  });
  let app;
  try{
    await new Promise(r=>source.listen(0,'127.0.0.1',r));
    const cfg={ownerId:owner,origin,authBase:'http://127.0.0.1:'+source.address().port,port:44394,
      stateDir:path.join(dir,'state'),vaultDir:path.join(dir,'vault'),origins:{},policies:{}};
    app=await startConsole(cfg,inbox);
    const auth={cookie:'session=self',origin,'x-csrf-token':'synthetic-csrf','content-type':'application/json'};
    const send=(op,input={},headers=auth)=>fetch(origin+'/api/umi/c03/'+op,{method:'POST',headers,body:typeof input==='string'?input:JSON.stringify(input)});
    const old=(op,input)=>fetch(origin+'/api/umi/'+op,{method:'POST',headers:auth,body:JSON.stringify(input)});
    const health=()=>fetch(origin+'/api/umi/state',{headers:{cookie:auth.cookie}}).then(r=>r.json());
    const ok=async(op,input)=>{const r=await send(op,input),data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
    await t.test('会话、CSRF、额外字段及拒绝项绝不进入个人库',async()=>{
      assert.equal((await send('crm.list',{}, {'content-type':'application/json'})).status,401);
      assert.equal((await send('crm.list',{},{...auth,cookie:'session=other'})).status,403);
      assert.equal((await send('crm.list',{},{...auth,'x-csrf-token':'incorrect'})).status,403);
      assert.equal((await send('crm.list',{},{...auth,origin:'http://untrusted.invalid'})).status,403);
      assert.equal((await send('crm.list','{"id":1,"id":2}')).status,400);
      const row={id:randomUUID(),version:0,alias:'书友-01',background:'今天读书。',promise:'',followUp:now,tags:[]};
      assert.ok((await send('crm.save',{...row,customer:'SYNTHETIC-REJECT'})).status>=400);
      assert.ok((await send('crm.save',{...row,promise:'报价 RMB 123.45'})).status>=400);
      assert.equal((await ok('crm.list')).items.length,0);
      const saved=await ok('crm.save',row);assert.equal(saved.item.version,1);
      assert.equal((await ok('crm.save',row)).item.version,1);
      assert.ok((await send('crm.save',{...row,background:'学习。'})).status>=400);
      const file=await ok('crm.archive',{id:row.id,version:1});
      const body=fs.readFileSync(path.join(cfg.vaultDir,file.path),'utf8');
      assert.ok(body.startsWith('---\n'));assert.ok(!body.includes('SYNTHETIC-REJECT'));
      fs.appendFileSync(path.join(cfg.vaultDir,file.path),'\n手工核对\n');
      assert.equal((await send('crm.archive',{id:row.id,version:1})).status,409);
    });
    await t.test('首页源数、四层分身、真实历史日期与不可绕过的开关',async()=>{
      const s=await health();assert.equal(s.c03.focus,1);assert.equal(s.c03.contacts,1);
      assert.equal(s.c03.layers.length,4);assert.equal(s.c03.trend.length,7);
      assert.ok(s.c03.trend.slice(0,6).every(d=>d.total===null));
      assert.equal(s.c03.trend.at(-1).total,s.tasks.length);
      assert.equal(s.c03.trend.at(-1).due,s.context.due);
      assert.deepEqual(await fetch(origin+'/api/umi/ready').then(r=>r.json()),{status:'ok',release:'C03'});
      assert.ok(s.watches.every(w=>Object.keys(w.metrics).length===9));
      await ok('persona.preferences',{version:0,risk:'平衡投入',minutes:45});
      assert.equal((await health()).c03.preferences.minutes,45);
      assert.equal((await old('decision/archive',{})).status,409);
      await old('settings',{key:'redTeam',value:false});
      assert.equal((await send('practice.ledger')).status,403);
      assert.equal((await send('practice.dialogue.list')).status,200);
      await old('settings',{key:'redTeam',value:true});await old('settings',{key:'personas',value:false});
      assert.equal((await send('practice.dialogue.list')).status,403);
      assert.equal((await send('practice.ledger')).status,200);
      await old('settings',{key:'personas',value:true});
    });
    await t.test('同一上限并发占用、原操作重试以及首页到期提醒',async()=>{
      const draft=()=>({id:randomUUID(),kind:'trial',due:now,finance:{bounded:true,realizedCents:0,committedCents:6_000_000,exitCents:0,recoveryCents:0}});
      const first=draft(),second=draft(),rs=await Promise.all([send('practice.decision.create',first),send('practice.decision.create',second)]);
      assert.deepEqual(rs.map(r=>r.status).sort(),[200,409]);
      await ok('practice.decision.create',rs[0].ok?first:second);
      const s=await health();assert.equal(s.c03.budget.remainingCents,4_000_000);assert.equal(s.c03.due.length,1);
      assert.equal(s.context.reviews,1);
      const current=s.c03.trend.at(-1);
      assert.equal(current.total,s.tasks.length+1);assert.equal(current.due,s.context.due+1);
      assert.equal(current.percent,Math.round(100*(s.context.due+1)/(s.tasks.length+1)));
    });
    await t.test('个人及收件凭据互不通库；个人 RLS 拒绝其它账号',async()=>{
      for(const [url,target] of [[inbox.inboxUrl,'umi_personal'],[inbox.personalUrl,'umi_core']]){
        const u=new URL(url);u.pathname='/'+target;const client=new pg.Client({connectionString:u.href});
        try{await assert.rejects(client.connect(),e=>e.code==='42501');}finally{await client.end().catch(()=>{});}
      }
      const c=new pg.Client({connectionString:inbox.personalUrl});await c.connect();
      try{await c.query('BEGIN');await c.query("SELECT set_config('umi.owner_id',$1,true)",[randomUUID()]);
        assert.equal((await c.query('SELECT id FROM umi_personal.records WHERE owner_id=$1',[owner])).rowCount,0);
        await assert.rejects(c.query("INSERT INTO umi_personal.records(owner_id,kind,id,value,version) VALUES($1,'observation',$2,'{}'::jsonb,1)",[owner,randomUUID()]),e=>e.code==='42501');
        await c.query('ROLLBACK');}finally{await c.end();}
    });
    await app.close();app=await startConsole(cfg,inbox);
    assert.equal((await health()).c03.contacts,1);assert.equal((await health()).c03.budget.remainingCents,4_000_000);
  }finally{await app?.close();await new Promise(r=>source.close(r));inbox.stop();}
});
