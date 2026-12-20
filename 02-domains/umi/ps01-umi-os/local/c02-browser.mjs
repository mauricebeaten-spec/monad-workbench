import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import assert from 'node:assert/strict';
import {chromium,expect} from '@playwright/test';
import {launchFoundation} from './d362/foundation.mjs';
import {localAddon} from './c02-inbox.mjs';
import {day} from './c02/content.mjs';
import {fileURLToPath} from 'node:url';
import {publish} from '../../../../01-kernel/privacy-gate/publish.mjs';
import {registerApprovalBacklinks} from '../../../../01-kernel/privacy-gate/approval-backlinks.mjs';

const origin='http://127.0.0.1:4349',out=fileURLToPath(new URL('../../../../06-runtime/cache/umi-c02-qa',import.meta.url));
fs.mkdirSync(out,{recursive:true});
const sources=[],origins={},tasks=[],localDay=day(),policies=Object.fromEntries(['work','ops','external','radar'].map(k=>[k,{expected:2,max_age_seconds:3600,api_budget:0}]));
let service,browser,addon;
try{
  for(const [source,domain,label] of [['work','work','复核提案'],['ops','work','核验批次'],['external','external','核对预算']]){
    const id='f8ba1239-a4b6-4f38-9489-00000000000'+(sources.length+1),app=Fastify({logger:false});
    const destination='/approval/'+id;
    registerApprovalBacklinks(app,{source,session:req=>req.headers.cookie?.includes('c02_source_fixture=authorized')?'fixture-operator':null,
      findAuthorizedPath:async(user,alias)=>user==='fixture-operator'&&alias===id?destination:null});
    app.get(destination,async req=>({surface:'外部来源审批',source,synthetic:true}));
    await app.listen({port:0,host:'127.0.0.1'});sources.push(app);
    origins[source]='http://127.0.0.1:'+app.server.address().port;
    tasks.push({source,id,task:{source_domain:domain,codename_summary:label,
      due_at:day(source==='ops'?Date.now()+86400000:Date.now())+'T08:00:00Z',deep_link:'/internal/'+domain+'/tasks/'+id}});
  }
  service=await launchFoundation({qa:true,startAddon:async({ownerId})=>(addon=await localAddon(ownerId,{qa:true,ui:true,origins,policies}))});
  // Normalize only this named QA installation. Its PostgreSQL, preferences and
  // vault are separate from the user's 4349 interactive profile.
  browser=await chromium.launch({channel:'msedge',headless:true,args:['--disable-background-networking','--disable-sync','--no-first-run']});
  const results=[];
  for(const [width,height] of [[390,844],[1440,900]]){
    const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1,isMobile:width===390,hasTouch:width===390});
    const errors=[],bad=[],external=[];
    await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.hostname==='127.0.0.1')return route.continue();
      external.push(url.hostname);return route.abort();});
    const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error')bad.push(m.text().replace(/https?:\/\/\S+/g,'[URL]'));});
    await page.goto(service.issue());await page.locator('.daily-board').waitFor();await page.goto(origin+'/umi');const main=page.locator('.umi-os');
    await expect(main.getByRole('navigation',{name:'数字角色分身'})).toBeVisible({timeout:30000});
    const configure=async(key,value)=>page.evaluate(async({key,value})=>{
      const t=await(await fetch('/api/v1/csrf')).json();
      const r=await fetch('/api/umi/settings',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':t.token},body:JSON.stringify({key,value})});
      if(!r.ok)throw Error('QA_SETTING_'+r.status);
    },{key,value});
    for(const k of ['personas','inbox','watchdog','redTeam','brief'])await configure(k,true);
    await configure('low',false);await configure('persona','steward');
    for(const [i,item] of tasks.entries()){
      const send=(kind,raw)=>publish({origin,source:item.source,kind,raw:JSON.stringify(raw),key:addon.keys[item.source]});
      await send('tasks',item.task);
      await send('runs',{observed_at:new Date().toISOString(),expected:2,attempted:2,parsed:2,valid:2,evidenced:2,compared:2,added:i===0?1:0,http406:i===2?1:0,repeat_runs:0,window_runs:1,api_cost:0,opportunities:0,converted:0});
    }
    await page.reload();await expect(main.getByRole('heading',{name:'Umi 总控台'})).toBeVisible();
    await expect(main.locator('.os-brief .os-lead')).not.toContainText('暂未核实');
    const realCounts=await page.evaluate(async()=>{const res=await fetch('/api/v1/daily-today');const d=await res.json();return res.ok&&Array.isArray(d.today_tasks);});
    assert.ok(realCounts);
    await main.locator('.os-watch > summary').click();
    for(const [source,label] of [['业务协同通道','正常运行'],['执行核验通道','真实无变化'],['外部提醒通道','质量下降'],['自动巡检通道','任务失效']]){
      await expect(main.locator('.os-fleet summary').filter({hasText:source})).toContainText(label);
    }
    const blocked=main.locator('.os-fleet details').filter({has:page.locator('summary').filter({hasText:'外部提醒通道'})});
    await blocked.locator('summary').click();await expect(blocked).toContainText('HTTP 406');await expect(blocked.locator('dl>div')).toHaveCount(9);
    await main.locator('.os-watch > summary').click();
    await main.getByRole('button',{name:'晚间',exact:true}).click();
    await main.getByRole('button',{name:'导出简报到 Obsidian'}).click();await expect(main.locator('.os-notice')).toContainText('01-weekly-reviews/');
    await main.getByRole('button',{name:'早间',exact:true}).click();
    const ops=tasks[1],link=main.locator('a[href$="'+ops.id+'"]');
    await expect(link).toBeVisible();
    assert.equal((await context.request.get(origins.ops+ops.task.deep_link)).status(),401);
    await context.addCookies([{name:'c02_source_fixture',value:'authorized',url:origins.ops}]);
    const popupEvent=page.waitForEvent('popup');await link.click();const popup=await popupEvent;
    await popup.waitForURL(origins.ops+'/approval/'+ops.id);await expect(popup.locator('body')).toContainText('外部来源审批');await popup.close();
    await main.getByRole('button',{name:'低精力模式',exact:true}).click();
    await expect(main.getByRole('button',{name:'低精力模式已开'})).toBeVisible();await expect(link).toHaveCount(0);
    await main.getByRole('button',{name:'展开非紧急待办'}).click();await expect(link).toBeVisible();
    await main.getByRole('button',{name:'低精力模式已开'}).click();
    await main.getByRole('button',{name:'跨文化谈判与英语幕僚'}).click();
    await main.getByLabel('沟通目标').selectOption('calendar');
    await expect(main.getByRole('button',{name:'前往今日核对日程'})).toBeDisabled();
    await main.getByLabel('我已核对这份草稿').check();await expect(main.getByRole('button',{name:'前往今日核对日程'})).toBeEnabled();
    await main.getByRole('button',{name:'个人能力与复盘助手'}).click();await expect(main.getByRole('button',{name:'打开学习记录'})).toBeVisible();
    await main.getByRole('button',{name:'商业红队反方',exact:true}).click();
    await main.getByLabel('决策情境').selectOption(width===390?'tool':'budget');await main.getByLabel('时间上限（分钟）').fill(String(width===390?37:43));
    await main.getByRole('button',{name:'预览反方意见'}).click();await expect(main.locator('.os-preview')).toContainText('止损线');
    await page.screenshot({path:path.join(out,'red-'+width+'.png')});
    await main.getByRole('button',{name:'确认归档到 Obsidian'}).click();await expect(main.locator('.os-notice')).toContainText('02-decision-logs/');
    const decision=main.locator('.os-record').filter({hasText:width===390?'专项投入评估':'预算评估'}).first();
    await decision.locator('summary').click();
    if(await decision.getByLabel('实际结果').count()){await decision.getByLabel('实际结果').selectOption('refute');await decision.getByRole('button',{name:'确认并保存复盘'}).click();}
    await expect(decision.locator('summary')).toContainText('实际结果推翻假设');
    await main.getByRole('button',{name:'Umi 私人大管家'}).click();await expect(main.locator('.os-brief')).toBeVisible();
    await page.reload();await expect(main.getByRole('button',{name:'Umi 私人大管家'})).toHaveAttribute('aria-pressed','true');
    await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(350);
    await main.getByRole('heading',{name:'Umi 总控台'}).scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(out,'home-'+width+'.png')});
    const size=await page.evaluate(()=>({viewport:innerWidth,doc:document.documentElement.scrollWidth,bounds:[...document.querySelectorAll('.umi-os button,.umi-os summary,.umi-os a')].filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return [r.left,r.right];})}));
    assert.equal(size.viewport,width);assert.ok(size.doc<=width);assert.ok(size.bounds.every(([x,r])=>x>=-1&&r<=width+1));
    await main.getByRole('button',{name:'打开今天'}).click();await expect(page.locator('.umi-watch-strip')).toContainText('静默监工');await page.locator('.umi-watch-strip').click();
    await expect(main.getByRole('heading',{name:'Umi 总控台'})).toBeVisible();
    const sw=await page.evaluate(async()=>Boolean((await navigator.serviceWorker.ready).active));assert.ok(sw);
    assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(bad,[]);
    results.push({width,height,overflow:size.doc-width,pageErrors:errors.length,consoleErrors:bad.length,externalRequests:external.length,serviceWorker:sw,actualDailyApi:realCounts,archive:'QA vault',sourceApproval:'signed source + authorized fixture',flow:'passed'});
    await context.close();
  }
  fs.writeFileSync(path.join(out,'browser.json'),JSON.stringify({testedAt:new Date().toISOString(),results},null,2));console.log(JSON.stringify(results));
}finally{await browser?.close();await service?.close();for(const app of sources)await app.close();}
