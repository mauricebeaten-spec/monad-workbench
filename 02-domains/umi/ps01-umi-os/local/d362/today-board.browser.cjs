'use strict'
// Run node local/d362/today-board.browser.cjs after a daily web build in an isolated mirror.
// No server, inherited login, external navigation, databases, microphone, SMTP or model requests.
const {chromium}=require('@playwright/test')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
const day='2026-12-15', time='T09:32:00+08:00'
const uid=n=>'00000000-1200-4200-8100-'+String(n).padStart(12,'0')
const user={id:uid(1),name:'林一',email:'synthetic@example.invalid',timezone:'Asia/Shanghai',timezone_confirmed:true,row_version:1}
const spaces=['WORK','GOVERNANCE','NOTES','STUDY'].map((type,i)=>({type,id:uid(10+i),role:'OWNER',auth_epoch:1,name:['核心工作','专业事务','随手记','学习成长'][i]}))
const dates=(d,n)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10)
const task=(i,title,space,at=null,extra={})=>({id:uid(100+i),workspace_id:spaces[space].id,created_by:user.id,title,content_preview:'',row_version:1,today_focus_rank:null,focus_rank:null,device_context:'',state:'READY',task_kind:'TASK',require_feedback:false,feedback_note:'',is_commitment:false,commitment_direction:null,counterparty_label:'',timed_hm:at,time_label:at||'全天',due_label:at||'',...extra})
const projects=['梳理明年春季系列','门店试饮走访','渠道复盘安排','仓库标识调整'].map((title,i)=>({id:uid(200+i),workspace_id:spaces[[0,1,2,0][i]].id,created_by:user.id,title,row_version:2,last_activity_at:dates(day,-i)+time,days_since_activity:i===3?10:i,summary:['校对样品目录和交付节点','整理两家门店的口味反馈','确认复盘时间','核对色卡版本'][i],current_next_step:null,remaining_tasks:i+1,open_task_count:i+1}))
const notes=['拜访时记得带两套样品','本周安排','读书摘记','展厅素材'].map((title,i)=>({id:uid(300+i),workspace_id:spaces[[0,2,3,0][i]].id,title,content:['整理检验记录，带上新版色卡。','周三整理清单，周五复盘会议纪要。','把难做的决定写清楚，再交给明天的自己。','补齐侧面角度。'][i],created_by:user.id,visibility:'OWNER_ONLY',sensitivity:'S2',is_synthetic:true,created_at:dates(day,-i)+time,updated_at:dates(day,-i)+time,row_version:1,record_kind:'NOTE'}))
function overview(d=day,extra={}) {
 const focused=task(1,'确认首批样品的交付计划',0,'10:30',{today_focus_rank:1,focus_rank:1})
 const today=[focused,task(2,'准备下午的选品讨论',0,'13:15'),task(3,'核对周五会议议程',2,'16:40'),task(4,'复核直播口播初稿',1),task(5,'整理上周的访谈笔记',3),task(6,'更新办公物资清单',2)]
 const days=[2,6,2,4,5,1,3].map((n,i)=>({date:dates(d,i-6),label:['周三','周四','周五','周六','周日','周一','周二'][i],scheduled_on_time:n,stage_completed:i%3,delayed:Math.max(0,2-i%5)}))
 return {date:d,timezone:user.timezone,scope:null,metrics:{scheduled_on_time:23,stage_completed:6,delayed:7,completed_total:29,cohort_total:30,on_time_rate:77,delay_rate:23,days},
  project_advancement_rate:75,project_slots:['active','active','active','stagnant'],active_projects:projects.slice(0,3),stagnant_projects:projects.slice(-1),focus_tasks:[focused],focus_used_ranks:[1],overdue_tasks:[task(8,'核对打样清单',0,null,{due_label:'已逾期 1 天'}),task(9,'回复下周会议时间',2,null,{due_label:'已逾期 2 天'})],today_tasks:today,open_commitments:[],review_counts:{done_last_7:29,notes_last_7:4},tomorrow_items:[],
  upcoming_days:Array.from({length:7},(_,i)=>({date:dates(d,i+1),label:['明天','周四','周五','周六','周日','周一','周二'][i],count:i?0:2,items:i?[]:['拜访合作门店','核对车间样品'].map((title,k)=>({id:uid(410+k),title,source_kind:'TASK',workspace_id:spaces[1-k].id,timed_hm:k?'14:00':'09:30',time_label:k?'14:00':'09:30'}))})),...extra}
}
function feed(d=day) {
 return {date:d,enabled:true,low:false,tasks:['核验批次','复核合同','复核跟进事项'].map((codename_summary,i)=>{
  let source_domain=i===1?'external':'work'
  return {source_domain,codename_summary,due_at:dates(d,i-1)+'T15:00:00+08:00',deep_link:'/internal/'+source_domain+'/tasks/'+uid(500+i)}
 })}
}
const watch={enabled:true,watches:['umi','work','ops','external'].map((id,i)=>({id,label:['本机','协同','核验','外部'][i],state:['正常运行','正常运行','有效核查后真实无变化','待核'][i],at:i===3?null:day+time,validForMs:8000,freshness:i===3?'missing':'current',reasons:[],metrics:{},reachability:i===3?'offline':'online'}))}

async function start(){
 const dist=path.resolve(__dirname,'../../apps/web/dist')
 const whitelist=['index.html','favicon.svg','manifest.webmanifest']
 const assets=fs.readdirSync(path.join(dist,'assets')).filter(file=>/^[\w-]+\.(?:js|css)$/.test(file))
 const bundle=new Map()
 for(const name of [...whitelist,...assets.map(file=>'assets/'+file)]){
   const file=path.join(dist,name)
   assert.equal(fs.realpathSync.native(file),file)
   const stats=fs.statSync(file)
   assert(stats.isFile()&&stats.size<=4*1024*1024,'file must fit the desktop static handler')
   bundle.set('/'+name,fs.readFileSync(file))
 }
 const origin='https://today.invalid'
 const browser=await chromium.launch({channel:'msedge',headless:true,args:[
    '--disable-background-networking','--disable-sync','--disable-quic','--proxy-server=http://127.0.0.1:0'
 ]})
 async function scene(width=1440,height=900,options={}){
  const context=await browser.newContext({viewport:{width,height},isMobile:width<600,hasTouch:width<600,locale:'zh-CN',timezoneId:options.zone||'Asia/Shanghai',serviceWorkers:'block',acceptDownloads:false,reducedMotion:options.motion||'reduce'})
  const page=await context.newPage(),unexpected=[],external=[],errors=[],operations=[],requests=[]
  const state={day,user,spaces,notes,overview:()=>overview(state.day,options.overview||{}),feed:()=>feed(state.day),watch,override:null}
  page.setDefaultTimeout(5500)
  page.on('pageerror',e=>errors.push(e.message.slice(0,175)))
  page.on('dialog',d=>d.dismiss())
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),key=url.pathname
    if(url.origin!==origin){external.push(url.protocol);return route.abort()}
    if(!key.startsWith('/api/')){
      const name=['/today','/knowledge','/professional','/waiting'].includes(key)?'/index.html':key
      if(!bundle.has(name)||req.method()!=='GET'){unexpected.push('non-fixture request');return route.abort()}
      const type={'.html':'text/html; charset=UTF-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'}[path.extname(name)]
      const data=bundle.get(name)
      const body=state.wrongVersion&&name==='/index.html'?data.toString().replace(/\.js\?v=[a-f0-9]{20}/,'.js?v=00000000000000000000'):data
      return route.fulfill({body,contentType:type,headers:{'cache-control':'no-store','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"}})
    }
    requests.push(key)
    if(req.method()!=='GET')operations.push({path:key,method:req.method(),body:req.postData(),key:req.headers()['idempotency-key']})
    const reply=(json,status=200)=>{
      // Mirror the opt-in v1 wire format. Fault cases can bypass this via route.fulfill.
      const h=req.headers()
      if(h['x-mwb-capture']&&req.method()==='POST'&&status>=200&&status<300){
        const raw=['mwb-capture-v1',state.user.id,key,h['idempotency-key'],h['x-mwb-capture'],json]
        const capture=require('node:crypto').createHash('sha256').update(JSON.stringify(raw)).digest('hex')
        json={capture,value:json}
      }
      return route.fulfill({json,status,headers:{'cache-control':'no-store','x-mwb-release-access':'daily-core'}})
    }
    if(state.override && await state.override({key,req,url,reply,route}))return
    if(key==='/api/runtime-status')return reply({state:'FULLY_READY'})
    if(key==='/api/v1/me')return reply(state.user)
    if(key==='/api/v1/workspaces')return reply(req.headers()['x-mwb-local-archive']==='1'
      ?{archive_actor:state.user.id,value:state.spaces}:state.spaces)
    const scope=url.searchParams.get('space')
    const inside=row=>!scope||row.workspace_id===scope
    if(key==='/api/v1/notes')return reply({items:state.notes.filter(inside),next_cursor:null,has_more:false})
    if(key==='/api/v1/daily-today'){
      const result={...state.overview(),scope}
      for(const name of ['focus_tasks','today_tasks','overdue_tasks','active_projects','stagnant_projects','open_commitments'])result[name]=result[name].filter(inside)
      result.upcoming_days=result.upcoming_days.map(day=>{
        const items=day.items.filter(inside)
        return {...day,count:items.length,items}
      })
      return reply(result)
    }
    if(key==='/api/umi/tasks')return reply(state.feed())
    if(key==='/api/umi/watch')return reply(state.watch)
    if(key==='/api/v1/reminders/rule-page')return reply({items:[],view:'desktop',next_cursor:null})
    if(key==='/api/v1/csrf')return reply({token:'synthetic-only'})
    if(key.endsWith('/actions')&&req.method()==='POST'){
      const {kind,title,content,visibility,data}=req.postDataJSON()
      return reply({id:uid(609),workspace_id:key.split('/')[4],created_by:state.user.id,record_kind:kind,row_version:1,title,content,visibility,data})
    }
    unexpected.push(key);return reply({error:'REJECTED'},404)
  })
  if(options.clock)await page.clock.install({time:new Date(options.clock)})
  else await page.clock.setFixedTime(new Date(options.now||day+time))
  if(options.native!==false)await context.addInitScript(()=>sessionStorage.setItem('umi-native','1'))
  async function load(){
    await page.goto(origin+'/today',{waitUntil:'load'})
    await page.locator('.dt-tasks').waitFor({state:'visible'})
    await page.locator('.umi-watch-strip').waitFor({state:'visible'})
    await page.waitForTimeout(320)
  }
  return {page,context,state,unexpected,requests,operations,external,errors,load,close:()=>context.close()}
 }
 return {scene,stop:()=>browser.close(),version:browser.version()}
}
const later=dates(day,1),evenLater=dates(day,2),wait=ms=>new Promise(r=>setTimeout(r,ms))
const today='/api/v1/daily-today',source='/api/umi/task-source/',handoff='/api/umi/desktop/task-source/'
async function until(ok,reason='condition',limit=4300){
  const end=Date.now()+limit
  while(!await ok()){if(Date.now()>end)throw Error('timeout '+reason);await wait(30)}
}
const latch=()=>{let release;const pending=new Promise(r=>release=r);return {release,pending}}
const main=async()=>{
  const app=await start(),log=[],bad=[]

  async function run(name,width,fn,options={}){
    const v=await app.scene(width,width<500?844:900,options)
    const {page:p,operations:ops,state,requests}=v
    const el=s=>p.locator(s),button=label=>p.getByRole('button',{name:label})
    const field=el('.dt-quick textarea'),direct=el('.dt-add-direct'),target=el('.dt-direct-target')
    const stamp=el('.dt-dayline time'),checkDate=d=>until(async()=>await stamp.getAttribute('datetime')===d,'day '+d)
    const focus=()=>p.evaluate(()=>window.dispatchEvent(new Event('focus')))
    const next=async(d=later)=>{state.day=d;await p.clock.setFixedTime(new Date(d+'T00:01:00+08:00'))}
    const cnt=key=>requests.filter(k=>k===key).length
    const quickBody=i=>JSON.parse(ops[i].body)
    const settled=()=>until(async()=>!await el('.dt-freshness').isDisabled(),'ready')
    const ui={...v,p,ops,el,button,field,direct,target,stamp,checkDate,focus,next,cnt,quickBody,settled}
    try{
      await fn(ui)
      assert.deepEqual(v.unexpected,[])
      assert.deepEqual(v.external,[])
      assert.deepEqual(v.errors,[])
      assert.equal(requests.some(k=>k.includes('ai-')||k.includes('/c03/')),false)
      log.push([name,'pass',ops.length]);console.log('ok',name)
    }catch(e){console.error('FAIL',name,e.message.slice(0,290),e.stack.split('\n').find(s=>s.includes('today-board.browser.cjs'))?.trim());bad.push(name)}
    finally{await v.close()}
  }
  try{
    await run('day-focus-zone',1440,async({load,p,el,field,direct,ops,cnt,checkDate,focus,next,quickBody,settled})=>{
      await load()
      await field.fill('跨日留下的草稿')
      await next()
      await focus();await checkDate(later);await settled()
      assert.equal(cnt(today),2)
      assert.equal(await field.inputValue(),'跨日留下的草稿')
      await direct.click();await until(()=>ops.length===1)
      assert.equal(quickBody(0).data.due_date,later)
      assert.equal(quickBody(0).data.due_timezone,user.timezone)
      assert.equal(quickBody(0).visibility,'OWNER_ONLY')
      await until(async()=>await field.inputValue()==='')
      assert.equal(await p.title(),'今日 · Monad workbench')
    },{zone:'America/Los_Angeles'})
    await run('day-midnight-timer',390,async({load,p,checkDate,state,cnt,ops})=>{
      await load()
      state.day=later
      await p.clock.fastForward(10000)
      await checkDate(later)
      assert.equal(cnt(today),2)
      assert.equal(ops.length,0)
    },{clock:day+'T23:59:52+08:00'})
    await run('day-click-before-focus',390,async({load,field,direct,next,ops,checkDate})=>{
      await load();await field.fill('不要写进昨天')
      await next()
      await direct.click()
      await checkDate(later)
      assert.equal(ops.length,0)
      assert.equal(await field.inputValue(),'不要写进昨天')
    })
    await run('day-csrf-lag',1440,async({load,field,direct,state,next,cnt,ops,checkDate,el,quickBody,settled})=>{
      const gate=latch()
      await load()
      state.override=async({key})=>{if(key==='/api/v1/csrf')await gate.pending;return false}
      try{
        await field.fill('旧日期不能提交');await direct.click()
        await until(()=>cnt('/api/v1/csrf')===1)
        await next()
      }finally{gate.release()}
      await checkDate(later)
      await el('.dt-error').first().waitFor()
      assert.equal(ops.length,0)
      assert.equal(await field.inputValue(),'旧日期不能提交')
      await settled()
      await direct.click();await until(()=>ops.length===1)
      assert.equal(quickBody(0).data.due_date,later)
      await until(async()=>await field.inputValue()==='')
    })
    await run('day-previous-receipt',390,async({load,field,direct,state,next,focus,ops,checkDate,el,quickBody,settled})=>{
      await load()
      state.override=async({key,req,route})=>{
        if(!key.endsWith('/actions')||req.method()!=='POST')return false
        await route.abort();return true
      }
      await field.fill('昨天已发送但缺少回执');await direct.click()
      await el('.cap-warning strong').waitFor()
      assert.equal(ops.length,1);assert.equal(quickBody(0).data.due_date,day)
      state.override=null
      await next();await focus();await checkDate(later);await settled()
      assert(await direct.isDisabled())
      await el('.cap-warning').getByRole('button',{name:'按原内容重试'}).click()
      await until(()=>ops.length===2)
      assert.equal(quickBody(1).data.due_date,day)
      assert.equal(ops[0].key,ops[1].key)
      await el('.dt-capture-notice').filter({hasText:'已加入 '+day}).waitFor()
      assert.equal(await field.inputValue(),'')
    })
    await run('day-stale-service',390,async({p,load,field,direct,state,next,focus,ops,checkDate,el,settled,quickBody})=>{
      await load();await field.fill('等服务器恢复');state.overview=()=>overview(day)
      await next();await focus()
      await el('.dt-error').first().waitFor()
      assert(await direct.isDisabled())
      assert(await el('.dt-task-defer button').first().isDisabled())
      assert.equal(await p.title(),'Monad workbench')
      state.overview=()=>overview(later)
      await el('.dt-error button').first().click()
      await checkDate(later);await settled()
      assert.equal(await field.inputValue(),'等服务器恢复')
      await direct.click();await until(()=>ops.length===1)
      assert.equal(quickBody(0).data.due_date,later)
    })
    await run('day-preview',1440,async({load,el,button,next,focus,checkDate,ops,quickBody,settled})=>{
      await load()
      await el('.dt-next-day .dt-preview-add').click()
      await el('.dt-preview-title input').fill('计划外出')
      await next();await focus();await checkDate(later);await settled()
      assert((await el('.dt-shifted').innerText()).includes('计划外出'))
      assert.equal(ops.length,0)
      await button('改到明日').click()
      assert.equal(await el('.dt-preview-title input').inputValue(),'计划外出')
      assert.equal(await el('.dt-preview-form time').getAttribute('datetime'),evenLater)
      await el('.dt-preview-form button[type=submit]').click()
      await until(()=>ops.length===1);assert.equal(quickBody(0).data.due_date,evenLater)
    })
    await run('save-rapid-draft',390,async({load,field,direct,target,state,ops,el,quickBody})=>{
      const gate=latch()
      await load()
      state.override=async({key})=>{if(key.endsWith('/actions'))await gate.pending;return false}
      const dst=spaces[1].id
      await target.selectOption(dst)
      await field.fill('第一份')
      try{
        await direct.click()
        await until(()=>ops.length===1)
        assert.equal(ops[0].path,'/api/v1/workspaces/'+dst+'/actions')
        assert.equal(quickBody(0).title,'第一份')
        await target.selectOption(spaces[4].id)
        await field.fill('下一份')
        await field.press('Alt+Enter')
        assert.equal(ops.length,1)
      }finally{gate.release()}
      await until(async()=>!await direct.isDisabled(),'saved first')
      assert.equal(await field.inputValue(),'下一份')
      assert.equal(await target.inputValue(),spaces[4].id)
      await field.press('Alt+Enter');await until(()=>ops.length===2)
      assert.equal(ops[1].path,'/api/v1/workspaces/'+spaces[4].id+'/actions')
      assert.equal(quickBody(1).title,'下一份')
      assert.notEqual(ops[0].key,ops[1].key)
    })
    await run('save-retype',1440,async({load,field,direct,target,ops})=>{
      await load()
      await target.selectOption(spaces[1].id)
      await field.fill('全选再输入')
      await field.press('Control+a');await field.press('Backspace')
      assert.equal(await field.inputValue(),'')
      assert.equal(await target.inputValue(),spaces[1].id)
      await field.fill('实际想录入的内容')
      for(const input of [{isComposing:true},{keyCode:229},{repeat:true}])await field.dispatchEvent('keydown',{key:'Enter',altKey:true,...input})
      await wait(160)
      assert.equal(ops.length,0)
      await field.press('Alt+Enter');await until(()=>ops.length===1)
      assert.equal(ops[0].path,'/api/v1/workspaces/'+spaces[1].id+'/actions')
      await until(async()=>await field.inputValue()==='')
      await field.fill('超长'.repeat(128));await direct.click()
      await wait(120);assert.equal(ops.length,1)
    })
    await run('save-retry',390,async({load,state,field,direct,ops,el})=>{
      await load()
      state.override=async({key,reply})=>{if(key.endsWith('/actions')){await reply({error:'SERVICE_UNAVAILABLE'},503);return true}}
      await field.fill('超时重试');await direct.click()
      await el('.dt-error').first().waitFor()
      assert.equal(await field.inputValue(),'超时重试')
      state.override=null
      await direct.click();await until(()=>ops.length===2)
      assert(ops[0].key)
      assert.equal(ops[0].key,ops[1].key)
      assert.equal(ops[0].body,ops[1].body)
      await until(async()=>await field.inputValue()==='')
    })
    await run('save-project-in-flight',1440,async({load,el,state,ops})=>{
      await load()
      const gate=latch()
      const start=el('.dt-projects .dt-add-handoff')
      state.override=async({key,reply})=>{
        if(!key.endsWith('/handoffs'))return false
        await gate.pending
        const project=projects.find(p=>p.id===key.split('/')[4])
        assert(project)
        await reply({...project,record_kind:'PROJECT',row_version:project.row_version+1,
          handoffs:[{project_id:project.id,next_step_text:'新的节点'}]});return true
      }
      await start.first().click()
      await el('.dt-inline input:not([type])').fill('新的节点')
      try{
        await el('.dt-inline button').first().click()
        await until(()=>ops.length===1)
        assert(await start.first().isDisabled())
        assert(await el('.dt-inline input:not([type])').isDisabled())
      }finally{gate.release()}
      await until(async()=>await el('.dt-inline').count()===0)
      assert.equal(await start.first().isDisabled(),false)
    })
    await run('save-scope',1440,async({load,el,state,field,direct,target,ops,settled})=>{
      await load()
      const initial=await target.inputValue()
      const gate=latch()
      state.override=async({key})=>{if(key.endsWith('/actions'))await gate.pending;return false}
      const selector=el('.scope-switch select')
      await target.selectOption(spaces[1].id)
      await field.fill('只在明确选择的空间提交')
      await direct.click()
      try{
        await until(()=>ops.length===1)
        await selector.selectOption(spaces[2].id)
        await until(async()=>await target.inputValue()===spaces[2].id)
        assert(await target.isDisabled())
        assert.equal(await el('.dt-queue-nav button').count(),1)
        await el('.dt-note').first().waitFor()
        const view=await el('.daily-board').innerText()
        assert(!view.includes('复核直播口播初稿')&&!view.includes(notes[0].title)&&!view.includes(projects[0].title))
        assert(view.includes('核对周五会议议程')&&view.includes(notes[1].title)&&view.includes(projects[2].title))
        await field.fill('另一个空间写一半')
      }finally{gate.release()}
      await wait(300)
      assert.equal(await field.inputValue(),'另一个空间写一半')
      await selector.selectOption('')
      await until(async()=>await target.inputValue()===initial)
      assert.equal(ops.length,1)
    })
    await run('gate-same-day-scope',1440,async({load,state,focus,cnt,el,ops,target})=>{
      await load()
      const gate=latch()
      const before=cnt(today),noteReads=cnt('/api/v1/notes')
      let hits=0
      state.override=async({key})=>{
        if(key==='/api/v1/me'){++hits;await gate.pending}
        return false
      }
      try{
        await focus();await until(()=>hits===1)
        await el('.scope-switch select').selectOption(spaces[4].id)
        await wait(200)
        assert.equal(cnt(today),before)
        assert.equal(cnt('/api/v1/notes'),noteReads)
        assert.equal(hits,1)
        assert.equal(await el('.dt-tasks').count(),0)
      }finally{gate.release()}
      await until(async()=>await target.inputValue()===spaces[4].id)
      assert.equal(await el('.dt-tasks .dt-task').count(),2)
      assert.equal(ops.length,0)
    })
    await run('gate-sync-after-failed-check',1440,async({load,state,el,field,direct,p,focus,cnt,ops})=>{
      await load()
      const before=cnt(today)
      let hits=0
      await field.fill('草稿在同一权限内保留')
      state.override=async({key,reply})=>{
        if(key!=='/api/v1/me')return false
        ++hits;await reply({error:'SERVICE_UNAVAILABLE'},503);return true
      }
      await focus()
      await el('.daily-board [role=alert]').first().waitFor()
      assert.equal(hits,1);assert(await direct.isDisabled())
      await p.evaluate(()=>window.dispatchEvent(new Event('mwb-data-synced')))
      await until(()=>hits===2)
      await wait(180)
      assert.equal(cnt(today),before)
      assert(await direct.isDisabled())
      state.override=null
      await el('.dt-freshness').click()
      await until(async()=>!await direct.isDisabled())
      assert.equal(await field.inputValue(),'草稿在同一权限内保留')
      assert.equal(ops.length,0)
    })
    await run('gate-actor-slow-me',1440,async({load,state,next,cnt,ops,field,el,focus,direct})=>{
      await load()
      await field.fill('只属于原会话的内容')
      const gate=latch()
      const initial=cnt(today),noteReads=cnt('/api/v1/notes')
      let hits=0
      state.user={...user,id:uid(910),name:'模拟切换'}
      state.overview=()=>overview(later,{today_tasks:[task(111,'已切换账户的新任务',1)]})
      state.override=async({key})=>{
        if(key==='/api/v1/me'){hits++;await gate.pending}
        return false
      }
      try{
        await next();await focus()
        await until(()=>hits===1)
        await wait(200)
        assert.equal(cnt(today),initial)
        assert.equal(cnt('/api/v1/notes'),noteReads)
        assert(await direct.isDisabled())
        assert(!(await el('body').innerText()).includes('已切换账户的新任务'))
      }finally{gate.release()}
      await until(async()=>await el('body').innerText().then(t=>t.includes('模拟切换')&&t.includes('已切换账户的新任务')))
      assert.equal(await field.inputValue(),'')
      assert.equal(ops.length,0)
    })
    for(const kind of ['task','note','future'])for(const valid of [true,false]){
      await run((valid?'same-space-item-':'gate-wrong-item-')+kind,1440,async({load,state,el,button,ops,settled})=>{
        await load()
        const scope=spaces[4].id,workspace_id=valid?scope:spaces[0].id
        let returned=0
        state.override=async({key,url,reply})=>{
          if(url.searchParams.get('space')!==scope)return false
          if(kind==='note'&&key==='/api/v1/notes'){
            returned++;await reply({items:[{...notes[0],workspace_id,title:'模拟空间受限条目'}],next_cursor:null});return true
          }
          if(kind!=='note'&&key===today){
            const view=overview(day,{scope,today_tasks:[],focus_tasks:[],active_projects:[],stagnant_projects:[],overdue_tasks:[]})
            for(const d of view.upcoming_days){d.items=[];d.count=0}
            const title='模拟空间受限条目'
            if(kind==='task')view.today_tasks.push({...task(38,title,4),workspace_id})
            else{
              view.upcoming_days[0].items.push({...overview().upcoming_days[0].items[0],workspace_id,title})
              view.upcoming_days[0].count=1
            }
            returned++;await reply(view);return true
          }
          return false
        }
        await el('.scope-switch select').selectOption(scope)
        if(valid){
          await el('body').getByText('模拟空间受限条目',{exact:true}).first().waitFor()
          await settled()
          assert.equal(await button('重新核验').count(),0)
        }else{
          await button('重新核验').waitFor()
          assert(!(await el('body').innerText()).includes('模拟空间受限条目'))
        }
        assert(returned>0)
        assert.equal(ops.length,0)
      })
    }
    await run('gate-watch-queue-403',1440,async({load,p,field,cnt,state,el,button,ops})=>{
      await load();await field.fill('敏感草稿不能跨授权重现')
      const fresh=el('.dt-freshness')
      await el('.dt-tasks .dt-check').first().click()
      await el('.dt-toasts').waitFor()
      state.override=async({key,reply})=>{
        if(key===today){await reply({error:'FORBIDDEN'},403);return true}
      }
      await fresh.click()
      await button('重新核验').waitFor()
      await p.clock.fastForward(3500)
      assert.equal(await field.count(),0)
      assert.equal(await el('.dt-note').count(),0)
      assert.equal(await p.title(),'Monad workbench')
      assert.equal(ops.length,0)
      const checks=cnt('/api/v1/me')
      state.override=null
      await button('重新核验').click()
      await fresh.waitFor()
      assert(cnt('/api/v1/me')>checks)
      assert.equal(await field.inputValue(),'')
      assert.equal(await el('.dt-toasts').count(),0)
      assert.equal(ops.length,0)
    },{clock:day+time})
    await run('gate-stale-notes-401',390,async({load,el,p,state,field,direct,ops})=>{
      await load()
      const gate=latch();let tokenHits=0
      await field.fill('会话已失效')
      state.override=async({key,reply})=>{
        if(key==='/api/v1/csrf'){tokenHits++;await gate.pending}
        if(key==='/api/v1/notes'){await reply({error:'UNAUTHENTICATED'},401);return true}
      }
      try{
        await direct.click();await until(()=>tokenHits===1)
        await el('.dt-freshness').click()
        // An expired session must now cover the entire workbench, including
        // the side rail. A visible alert in the daily board alone is insufficient.
        await el('.mwb-entry [role=alert]').waitFor()
        assert.equal(await el('.app-shell').count(),0)
      }finally{gate.release()}
      await wait(280)
      assert.equal(await field.count(),0)
      assert.equal(ops.length,0)
    })
    await run('gate-mismatched-scope',1440,async({load,el,p,state,field,ops})=>{
      await load()
      state.override=async({key,reply})=>{if(key===today){await reply(overview(day,{scope:spaces[3].id}));return true}}
      await el('.dt-freshness').click()
      await el('.daily-board [role=alert]').waitFor()
      assert.equal(await field.count(),0)
      assert.equal(ops.length,0)
      assert.equal(await p.title(),'Monad workbench')
    })
    await run('gate-overlap-older-view',1440,async({load,p,field,el,state,cnt,ops,settled})=>{
      const gate=latch()
      await load()
      let index=0
      state.override=async({key,reply})=>{
        if(key===today){
          if(++index===1){await gate.pending;await reply(overview(day,{today_tasks:[],focus_tasks:[]}));return true}
          return false
        }
      }
      try{
        await el('.dt-freshness').click()
        await until(()=>index===1)
        await p.evaluate(()=>window.dispatchEvent(new Event('online')))
        await until(()=>index===2)
        await settled()
      }finally{gate.release()}
      await wait(200)
      assert.equal(await el('.dt-tasks .dt-task').count(),6)
      assert.equal(ops.length,0)
    })
    await run('gate-retry-network',390,async({load,field,direct,el,p,state,ops,settled})=>{
      await load();await field.fill('网络恢复前的想法')
      state.override=async({key,route})=>{if(key===today){await route.abort('connectionfailed');return true}}
      await el('.dt-freshness').click()
      await el('.daily-board [role=alert]').first().waitFor()
      assert.equal(await field.inputValue(),'网络恢复前的想法')
      assert(await direct.isDisabled())
      state.override=null
      await p.evaluate(()=>window.dispatchEvent(new Event('online')))
      await until(async()=>await direct.isEnabled())
      await settled()
      assert.equal(await field.inputValue(),'网络恢复前的想法')
      assert.equal(ops.length,0)
    })
    await run('guard-queued-after-identity-lost',1440,async({load,el,ops,p,state,focus})=>{
      await load()
      await el('.dt-tasks .dt-check').first().click()
      await el('.dt-toasts').waitFor()
      state.override=async({key,reply})=>{
        if(key==='/api/v1/me'){await reply({error:'SERVICE_UNAVAILABLE'},503);return true}
        if(key.endsWith('/transition')){await reply({id:uid(100)});return true}
      }
      await focus()
      await el('.daily-board [role=alert]').first().waitFor()
      await p.clock.fastForward(3500)
      await wait(160)
      assert.equal(ops.length,0)
      assert.equal(await el('.dt-toasts').count(),0)
    },{clock:day+time})
    await run('guard-complete-valid',1440,async({load,el,ops,p,state,quickBody})=>{
      await load()
      state.override=async({key,reply})=>{
        if(key.endsWith('/transition')){await reply({id:uid(101)});return true}
      }
      await el('.dt-tasks .dt-check').first().click()
      await el('.dt-toasts').waitFor()
      await p.clock.fastForward(2800)
      await until(()=>ops.length===1)
      assert.equal(ops[0].path,'/api/v1/actions/'+uid(101)+'/transition')
      assert.deepEqual(quickBody(0),{base_version:1,state:'DONE'})
      await p.clock.fastForward(3100)
      assert.equal(ops.length,1)
    },{clock:day+time})
    await run('gate-undo',390,async({load,el,button,p,ops})=>{
      await load()
      await el('.dt-tasks .dt-check').first().click()
      await button('撤销').click()
      await p.clock.fastForward(3200)
      assert.equal(ops.length,0)
      assert.equal(await el('.dt-toasts').count(),0)
    },{clock:day+time})
    await run('gate-bad-day-action',1440,async({load,el,p,ops,state,checkDate,next,cnt})=>{
      await load()
      const gate=latch()
      const id=uid(101)
      const url='/api/v1/actions/'+id
      state.override=async({key,reply})=>{
        if(key===url){
          await gate.pending
          await reply({id,workspace_id:spaces[0].id,row_version:1,title:'跨日延期',content:'',visibility:'OWNER_ONLY',record_kind:'TASK',data:{state:'READY',due_kind:'DATE_ONLY',due_date:day,due_timezone:user.timezone}})
          return true
        }
      }
      try{
        await el('.dt-tasks .dt-task-defer button').first().click()
        await until(()=>cnt(url)===1);await next()
      }finally{gate.release()}
      await checkDate(later);assert.equal(ops.length,0)
    })
    await run('link-native',390,async({load,el,button,ops,state,quickBody})=>{
      await load()
      await button(/^跨台 /).click()
      const link=el('.umi-task').first(),gate=latch()
      let confirmed=true
      state.override=async({key,reply})=>{
        if(key.startsWith(source)){await reply({key:'4',url:'http://127.0.0.1:1/test',availability:'auth'});return true}
        if(key.startsWith(handoff)){await gate.pending;await reply({opened:confirmed});return true}
      }
      try{
        await link.evaluate(node=>{node.click();node.click()})
        await until(()=>ops.length===1)
        assert(await link.isDisabled());assert(ops[0].path.startsWith(handoff))
        assert.deepEqual(quickBody(0),{})
      }finally{gate.release()}
      await el('.umi-task-groups [role=status]').filter({hasText:'已接收打开请求'}).waitFor()
      assert.equal(ops.length,1)
      confirmed=false
      await link.click()
      await el('dialog.umi-source-guide').waitFor()
      assert.equal(ops.length,2)
      await button('关闭入口引导').click()
    })
    for(const scenario of ['slow-get','slow-token','browser']){
      await run('link-cancel-'+scenario,1440,async({load,p,el,button,ops,state,cnt,context})=>{
        await load();await button(/^跨台 /).click()
        const gate=latch()
        let hits=0,tokenHits=0
        state.override=async({key,reply})=>{
          if(key.startsWith(source)){
            hits++
            if(scenario!=='slow-token')await gate.pending
            await reply({key:'4',url:'http://127.0.0.1:1/test',availability:'online'});return true
          }
          if(key==='/api/v1/csrf'){tokenHits++;await gate.pending}
          return false
        }
        try{
          await el('.umi-task').first().click()
          await until(()=>scenario==='slow-token'?tokenHits===1:hits===1)
          await el('.dt-queue-nav button').first().click()
        }finally{gate.release()}
        await wait(420)
        assert.equal(ops.length,0)
        assert.equal(context.pages().length,1)
        assert.equal(await el('dialog[open]').count(),0)
        assert.equal(await el('.umi-task-groups').count(),0)
      },{native:scenario!=='browser'})
    }
    await run('link-offline-invalid',390,async({load,p,button,state,el,ops})=>{
      await load()
      let availability='offline'
      state.override=async({key,reply})=>{
        if(key.startsWith(source)){await reply({key:'4',url:'http://127.0.0.1:1/test',availability});return true}
        return false
      }
      await button(/^跨台 /).click()
      await el('.umi-task').first().click()
      const dialog=el('dialog.umi-source-guide')
      await dialog.waitFor()
      assert((await dialog.innerText()).includes('[4]'))
      assert.equal(await dialog.locator('a').count(),0)
      availability='unverified'
      await button('重新检查').click()
      await until(async()=>await dialog.isVisible()&&(await dialog.innerText()).includes('身份待核'))
      assert.equal(ops.length,0)
      await p.keyboard.press('Escape')
      await until(async()=>await dialog.count()===0)
    })
    await run('link-slow-monitor',390,async({load,p,button,state,el,cnt,ops})=>{
      const gate=latch(),watch='/api/umi/watch',inbox='/api/umi/tasks'
      state.override=async({key})=>{if(key===watch||key===inbox)await gate.pending;return false}
      try{
        await load()
        await until(()=>cnt(watch)>0&&cnt(inbox)>0)
        await p.clock.fastForward(7200)
        await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
        await wait(180)
        assert.equal(cnt(watch),1);assert.equal(cnt(inbox),1)
      }finally{gate.release()}
      await until(async()=>await el('.umi-states').count()===1)
      await until(async()=>!!(await el('.dt-queue-nav').innerText()).match(/跨台\s*3/))
      await p.clock.fastForward(5700)
      await until(()=>cnt(watch)===2&&cnt(inbox)===2)
      assert.equal(ops.length,0)
    },{clock:day+time})
    await run('link-no-enterprise',390,async({load,cnt,el,state,ops})=>{
      state.feed=()=>({enabled:false,low:false,date:day,tasks:[]})
      await load()
      assert.equal(await el('.dt-queue-nav button').count(),1)
      assert.equal(await el('.umi-today-inbox').count(),0)
      assert.equal(ops.length,0)
    })
    for(const width of [320,390,768,1024,1440]){
      await run('layout-'+width,width,async({load,p,el,button,ops})=>{
        await load()
        const mobile=width<1024
        const view=await p.evaluate(()=>{
          const box=q=>document.querySelector(q).getBoundingClientRect()
          const first=box('.dt-tasks .dt-task'),editor=box('.dt-quick')
          return {overflow:document.documentElement.scrollWidth>innerWidth,
           bottom:document.querySelector('.bottom-nav')?.getBoundingClientRect().top||innerHeight,
           first:first.top,editor:editor.bottom,cols:box('.dt-tasks').left>box('.dt-alerts').left,
           split:box('.dt-week').right<=box('.dt-advance').left}
        })
        assert(!view.overflow)
        assert(view.first<view.bottom&&view.editor<view.bottom)
        if(mobile){
          await button('趋势').click();await el('.dt-week').waitFor()
          await button('趋势').click()
          assert.equal(await el('.dt-week').isVisible(),false)
          for(const [link,area] of [['待处理','.dt-alerts'],['备忘','.dt-notes'],['项目','.dt-projects']]){
            await el('.dt-summary button').filter({hasText:link}).first().click()
            const place=await el(area).evaluate(node=>({top:Math.round(node.getBoundingClientRect().top),focused:node===document.activeElement}))
            assert(place.focused&&place.top>=54&&place.top<view.bottom-46,'not reached '+link+' at '+place.top)
          }
        }else assert(view.cols&&view.split)
        assert.equal(ops.length,0)
      })
    }
    await run('layout-long-and-empty',390,async({load,p,el,button,state,ops})=>{
      const veryLong='计划'.repeat(110)
      state.overview=()=>overview(day,{focus_tasks:[task(500,'独立重点',1)],today_tasks:[task(511,veryLong,0)],overdue_tasks:[],stagnant_projects:[]})
      await load()
      assert.equal(await el('.dt-tasks .dt-task').count(),2)
      assert((await el('.dt-queue-nav button').first().innerText()).includes('2'))
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),390)
      state.overview=()=>overview(day,{focus_tasks:[],today_tasks:[],overdue_tasks:[],active_projects:[],stagnant_projects:[]})
      await el('.dt-freshness').click()
      await el('.dt-tasks .dt-empty').waitFor()
      assert.equal(await el('.dt-tasks .dt-task').count(),0)
      assert.equal(ops.length,0)
    })
    const sections='**/assets/desk-sections-*.js*'
    function allowPanelReads(state){
      state.spaces=spaces
      state.override=async({key,req,reply})=>{
        if(req.method()!=='GET')return false
        if(['/api/v1/actions','/api/v1/learning-items','/api/v1/specialties','/api/v1/notes/recent'].includes(key)){
          await reply({items:[],total:0,next_cursor:null})
        }else return false
        return true
      }
    }
    for(const width of [1440,390]){
      await run('section-unavailable-settings-stay-'+width,width,async({load,p,button,el,ops})=>{
        await p.route(sections,route=>route.abort())
        await load()
        await button('本周复盘').click()
        await button('重新加载本周复盘').waitFor()
        await p.keyboard.press('Escape')
        if(width===390)await button('切换导航').click()
        await el('button.profile').click()
        await button('退出登录').waitFor()
        assert.equal(ops.length,0)
      })

      await run('html-refuses-legacy-entry-'+width,width,async({p,el,requests,ops})=>{
        let served=0
        await p.route('**/assets/index-*.js*',route=>{
          if(served)return route.fallback()
          served++
          return route.fulfill({contentType:'text/javascript',body:'document.body.dataset.invalidEntry="executed"'})
        })
        await p.goto('https://today.invalid/today')
        const help=el('#mwb-opening [role=status]')
        await help.waitFor({state:'visible'})
        assert.match(await help.textContent(),/总控坞/)
        assert.equal(await el('#mwb-opening a,#mwb-opening button').count(),0)
        assert.equal(await el('body').getAttribute('data-invalid-entry'),null)
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width)
        assert.equal(served,1)
        assert.deepEqual(requests,[])
        assert.equal(ops.length,0)
        await p.reload()
        await el('.dt-tasks .dt-task').first().waitFor()
        assert.equal(await el('#mwb-opening').count(),0)
        assert.equal(ops.length,0)
      })

      await run('section-retry-and-draft-'+width,width,async({load,p,el,button,field,ops,state})=>{
        allowPanelReads(state)
        const seen=[]
        await p.route(sections,route=>{
          const url=new URL(route.request().url())
          assert.equal(url.origin,'https://today.invalid')
          assert.equal(url.pathname,'/assets/desk-sections-'+url.searchParams.get('v')+'.js')
          seen.push(url.search)
          return seen.length===1?route.abort('failed'):route.fallback()
        })
        await load()
        assert.equal(seen.length,0)
        await field.fill('保留尚未提交的合成输入')
        await button('本周复盘').click()
        await button('重新加载本周复盘').waitFor()
        assert.equal(await field.inputValue(),'保留尚未提交的合成输入')
        await button('重新加载本周复盘').click()
        await el('.review-metrics').waitFor()
        assert.equal(seen.length,2)
        assert.equal(seen[0],seen[1])
        await el('dialog[open] [aria-label="关闭"]').click()
        assert.equal(await field.inputValue(),'保留尚未提交的合成输入')
        assert.equal(ops.length,0)
      })

      await run('section-close-during-download-'+width,width,async({load,p,el,button,ops,state})=>{
        allowPanelReads(state)
        const hold=latch(),start=latch()
        await p.route(sections,async route=>{
          start.release();await hold.pending;await route.fallback()
        })
        await load()
        try{
          await button('本周复盘').click()
          await button('关闭').first().waitFor()
          await Promise.race([start.pending,wait(1500).then(()=>{throw Error('download did not start')})])
          await p.keyboard.press('Escape')
          await el('dialog[open]').waitFor({state:'hidden'})
        }finally{hold.release()}
        await p.waitForTimeout(250)
        assert.equal(await el('.weekly-review').count(),0)
        if(width===390)await button('切换导航').click()
        await el('button.profile').click()
        await button('退出登录').waitFor()
        assert.equal(ops.length,0)
      })

      await run('knowledge-single-retry-'+width,width,async({load,p,el,ops,state})=>{
        allowPanelReads(state)
        let count=0
        await p.route(sections,route=>++count===1?route.abort():route.fallback())
        await p.goto('https://today.invalid/knowledge')
        await p.getByRole('button',{name:'重新加载知识与学习',exact:true}).click()
        await el('main .knowledge-tabs').waitFor()
        await el('.context-rail .rail-section').waitFor({state:'attached'})
        assert.equal(await el('[role="alert"]').count(),0)
        assert.equal(count,2)
        assert.equal(ops.length,0)
      })
    }
    await run('version-mismatch-prevents-boot',1440,async({p,el,ops,state,requests})=>{
      state.wrongVersion=true
      await p.goto('https://today.invalid/today')
      await p.getByText('工作台刚刚切换了版本，请重新打开。',{exact:true}).waitFor()
      assert.deepEqual(requests,[])
      assert.equal(ops.length,0)
      assert.equal(await el('.daily-board').count(),0)
    })
    await require('./watch-status.browser.cjs')({run,until,day,time,latch,wait})
    await require('./weekly-review.browser.cjs')({run,until,dates,user,uid,spaces,day,time,latch,wait,notes})
  }finally{await app.stop()}
  console.log(JSON.stringify({browser:app.version,passed:log.length,bad}))
  if(bad.length)process.exitCode=1
}
module.exports={start,day,time,dates,user,spaces,uid}
if(require.main===module)main().catch(e=>{console.error(e.stack.slice(0,800));process.exitCode=1})
