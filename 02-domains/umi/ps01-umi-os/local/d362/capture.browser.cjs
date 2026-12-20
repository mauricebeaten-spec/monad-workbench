'use strict'
// Daily build under test with synthetic accounts. No network, real microphone, models or persistent business data.
const assert=require('node:assert/strict')
const path=require('node:path'),fs=require('node:fs')
const {start,user,spaces,uid,day}=require('./today-board.browser.cjs')
const sleep=ms=>new Promise(ok=>setTimeout(ok,ms))
async function until(fn,why){
 const end=Date.now()+6300
 do{if(await fn())return;await sleep(28)}while(Date.now()<end)
 throw Error('timed out: '+why)
}
const latch=()=>{let release;return {wait:new Promise(fn=>{release=fn}),release}}
const unloaded=p=>p.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))
function receipt(req,key,id=711){
 const {kind='NOTE',...body}=req.postDataJSON()
 if(body.data?.reminder_local)body.data.reminder_at=new Date(body.data.reminder_local+'+08:00').toISOString()
 if(body.data?.due_local)body.data.due_at=new Date(body.data.due_local+'+08:00').toISOString()
 return {id:uid(id),workspace_id:key.split('/')[4],created_by:user.id,record_kind:kind,row_version:1,...body}
}
function rule(req,taskKey){
 const body=req.postDataJSON()
 return {...body,id:uid(707),row_version:1,user_id:user.id,timezone:user.timezone,task_key:taskKey,operation_key:req.headers()['idempotency-key']}
}
async function watchCapture(p){
 await p.evaluate(()=>{
  window.latePanels=[]
  const observer=new MutationObserver(rows=>{
   for(const row of rows)for(const added of row.addedNodes){
    const selector='.cap-review,.capture-hub'
    if(added.matches?.(selector)||added.querySelector?.(selector))window.latePanels.push('unexpected')
   }
  })
  observer.observe(document.body,{childList:true,subtree:true})
  window.endWatch=()=>{observer.disconnect();return window.latePanels}
 })
}
async function settlePanel(p,url){
 assert.match(url,/^https:\/\/today\.invalid\/assets\/desk-sections-[a-f0-9]{20}\.js\?v=[a-f0-9]{20}$/)
 await p.evaluate(async asset=>{
  await import(asset)
  for(let i=0;i<3;i++)await new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0)))
 },url)
 assert.deepEqual(await p.evaluate(()=>window.endWatch()),[])
}
function harness(app,root){
 const reports=[],shots=[],layouts=[]
 if(root){
  const real=fs.realpathSync.native(root)
  assert.equal(real,path.resolve(root))
  assert(real.startsWith(path.resolve(process.cwd(),'../../../06-runtime/cache')+path.sep)||
    real.startsWith(path.resolve(process.cwd(),'../../../../../../06-runtime/cache')+path.sep))
  root=real
 }
 const run=async(name,w,fn,h=w<600?844:900)=>{
  const v=await app.scene(w,h),{page:p,state,operations:ops,load}=v
  const action=p.locator('.quick-trigger'),hub=p.locator('.capture-hub'),quick=hub.locator('.dt-capture-source textarea')
  const board=p.locator('.daily-board .dt-capture-source textarea'),review=p.locator('.cap-review'),prompt=p.locator('.cap-confirm')
  const rows=review.locator('.cap-row'),save=review.locator('footer .dt-primary'),accept=prompt.locator('footer .primary')
  const button=(name,where=p)=>where.getByRole('button',{name,exact:true})
  const audits=[]
  const shot=async tag=>{
   if(!root||![1440,390,320].includes(w))return
   const file=[name,w,h,tag].join('-')+'.png'
   assert(/^[a-z0-9-]+\.png$/.test(file))
   const dest=path.join(root,file)
   assert(!fs.existsSync(dest))
   await p.screenshot({path:dest});shots.push(file)
  }
  const open=async()=>{await action.click();await quick.waitFor();await until(()=>quick.evaluate(el=>el===document.activeElement),'quick focus')}
  const check=async(at,sel)=>{
   const info=await sel.evaluate(el=>{
    const box=el.getBoundingClientRect()
    const controls=[...el.querySelectorAll('button,select,input:not([type=checkbox])')].filter(k=>k.getClientRects().length&&k.closest('dialog')===el)
    return {height:Math.round(box.height),width:Math.round(box.width),overflow:el.scrollWidth-el.clientWidth,
     available:box.left>=-1&&box.top>=-1&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,
     narrow:controls.filter(k=>k.getBoundingClientRect().height<43.5).map(k=>k.className),
     clipped:controls.filter(k=>k.getBoundingClientRect().right>box.right+1||k.getBoundingClientRect().left<box.left-1).length,
     textareas:el.querySelectorAll('textarea').length}
   })
   layouts.push({w,h,at,...info})
   assert(info.available&&info.overflow<2&&!info.clipped&&info.textareas<=2,JSON.stringify({at,w,h,info}))
   assert.deepEqual(info.narrow,[],at+' target height '+w+' '+info.narrow.join(','))
  }
  let handler
  const override=fn=>{handler=fn}
  const faults=[]
  state.override=async ctx=>{
   const {key,reply,req}=ctx
   if(req.method()==='POST')audits.push({actor:req.headers()['x-mwb-expected-actor'],nonce:req.headers()['x-mwb-capture']})
   try{
    if(handler&&await handler(ctx))return true
    if(key==='/api/v1/me'){await reply({access:'profile-spaces-v1',profile:state.user,spaces:state.spaces});return true}
    if(key==='/api/v1/actions'||key==='/api/v1/notes/recent'){await reply({items:[],next_cursor:null});return true}
    if(key==='/api/umi/state'){await reply({settings:{flags:{}},tasks:[]});return true}
    return false
   }catch(error){faults.push(error.message.slice(0,145));await ctx.route.abort().catch(()=>{});return true}
  }
  try{
   const facts=await fn({p,v,board,open,hub,quick,review,rows,save,prompt,accept,button,load,ops,override,shot,check,audits})
   assert.deepEqual(faults,[]);assert.deepEqual(v.external,[]);assert.deepEqual(v.errors,[]);assert.deepEqual(v.unexpected,[])
   for(const audit of audits){assert.equal(audit.actor,user.id);assert.match(audit.nonce,/^[a-f0-9-]{36}$/)}
   assert.equal(new Set(audits.map(r=>r.nonce)).size,audits.length)
   reports.push({name,w,h,posts:ops.length,...facts})
  }catch(e){throw Error(name+' / '+w+' / '+h+' '+faults.join(',')+' '+e.stack.slice(0,650))}
  finally{await v.close()}
 }
 return {run,results:()=>({engine:app.version,passes:reports.length,reports,layouts,shots})}
}
module.exports={harness,receipt,rule,unloaded,until,sleep,latch}
async function main(){
 const app=await start()
 try{
  const {run,results}=harness(app,process.argv[2])
  for(const w of [1440,390,320]){
   await run('private-midnight',w,async({v,p,load,board,prompt,accept,ops})=>{
    await load()
    const text='明天回电'
    await board.fill(text);await board.press('Control+Enter');await accept.waitFor()
    v.state.day='2026-12-16'
    await p.clock.setFixedTime(new Date(v.state.day+'T00:00:01+08:00'))
    await accept.click()
    await prompt.waitFor({state:'detached'})
    await p.locator('.daily-board').getByText(/日期已变化.*重新预览/).waitFor()
    assert.equal(await board.inputValue(),text)
    assert.equal(ops.length,0)
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await until(()=>p.locator('.daily-board .cap-ai').isEnabled(),'new day loaded')
    await board.press('Control+Enter')
    await accept.waitFor();assert(await accept.isEnabled())
    assert((await prompt.innerText()).includes('12/16'))
    v.state.day='2026-12-17'
    await p.clock.setFixedTime(new Date(v.state.day+'T00:00:01+08:00'))
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await prompt.waitFor({state:'detached'})
    await p.locator('.daily-board').getByText(/日期已变化.*重新预览/).waitFor()
    assert.equal(await board.inputValue(),text)
    assert.equal(ops.length,0)
    return {days:3}
   })
   await run('private-two-spaces',w,async({p,load,board,prompt,review,accept,ops,override})=>{
    await load()
    const field=p.locator('.scope-switch select')
    const bind=[],text='明天回电'
    const hash=material=>require('node:crypto').createHash('sha256').update(JSON.stringify(material)).digest('hex')
    const preview='v1.'+hash(['mwb-triage-preview-v1',text,true,day])
    for(const s of [spaces[0],spaces[4]]){
     if(w<1024)await p.locator('.nav-toggle').click()
     await field.selectOption(s.id)
     if(w<1024&&await p.locator('.sidebar.open').count())await p.locator('.mobile-close').click()
     await until(async()=>await field.inputValue()===s.id&&await board.isVisible()&&await p.locator('.daily-board .cap-ai').isEnabled()===false&&await p.locator('.dt-freshness').isEnabled(),'scope loaded')
     await board.fill(text)
     await until(()=>p.locator('.daily-board .cap-ai').isEnabled(),'scope ready')
     override(async({key,req,reply})=>{
      if(!key.endsWith('/ai-triage'))return false
      const tag=req.headers()['x-mwb-draft-preview']
      assert.deepEqual(req.postDataJSON(),{consent:true,scope:s.id,text})
      assert.equal(tag,preview+'.'+hash(['mwb-local-preview-v1',text,s.id,day,preview]))
      bind.push(tag)
      await reply({items:[{title:text,workspace_id:s.id,kind:'TASK'}]})
      return true
     })
     await board.press('Control+Enter');await accept.waitFor()
     assert.equal(await prompt.locator('.cap-sample').textContent(),text)
     await accept.click()
     await review.waitFor()
     await p.keyboard.press('Escape');await review.waitFor({state:'detached'})
    }
    assert.equal(new Set(bind).size,2);assert.equal(ops.length,2)
    return {scopes:bind.length}
   })
   await run('private-long',w,async({p,load,board,prompt,accept,check,shot,ops})=>{
    await load()
    const source='甲'.repeat(1996)+'核对结尾'
    await board.fill(source);await board.press('Control+Enter');await accept.waitFor()
    const sample=prompt.locator('.cap-sample')
    const destination=prompt.getByRole('heading',{name:'发给 OpenAI 或 Gemini？'})
    assert.equal(await sample.textContent(),source)
    await check('long preview',prompt)
    const size=await sample.evaluate(el=>({width:el.scrollWidth-el.clientWidth,lines:el.scrollHeight-el.clientHeight}))
    assert(size.width<=1&&size.lines>50)
    await sample.focus();await sample.press('End')
    await until(()=>sample.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop<2),'last character in preview')
    assert(await accept.evaluate(el=>el.getBoundingClientRect().bottom<innerHeight+1))
    assert(await destination.evaluate(el=>el.getBoundingClientRect().top>=0&&el.getBoundingClientRect().bottom<innerHeight))
    await shot('end')
    await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    await until(()=>board.evaluate(el=>el===document.activeElement),'return after long preview')
    assert.equal(await board.inputValue(),source)
    assert.equal(ops.length,0)
   },w===320?240:w===390?365:900)
   await run('private-busy',w,async({p,load,board,button,ops,prompt,accept,override,shot,check} )=>{
    await load()
    const text='明天买菜'
    await board.fill(text);await board.press('Control+Enter')
    await accept.waitFor();assert(await accept.isEnabled())
    const gate=latch()
    let hits=0
    override(async({key,reply})=>{
     if(key!=='/api/v1/me')return false
     hits++
     await gate.wait
     await reply({error:'SERVICE_UNAVAILABLE'},503);return true
    })
    try{
     await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
     await until(()=>hits===1,'gate started')
     await until(()=>accept.isDisabled(),'paused sends')
     assert.match(await prompt.innerText(),/暂时无法发送/)
     await check('gated preview',prompt)
    }finally{gate.release()}
    await p.locator('.daily-board').getByText(/暂时无法核验账户/).first().waitFor()
    assert(await accept.isDisabled());assert.equal(ops.length,0)
    await shot('paused')
    await button('返回修改',prompt).click();await prompt.waitFor({state:'detached'})
    await until(()=>board.evaluate(el=>el===document.activeElement),'return from paused preview')
    assert.equal(await board.inputValue(),text)
    override()
    await p.locator('.dt-freshness').click()
    await until(()=>p.locator('.daily-board .cap-ai').isEnabled(),'resume preview')
    await board.press('Control+Enter')
    await accept.waitFor();assert(await accept.isEnabled())
    await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    assert.equal(ops.length,0)
    return {hits,confirmed:0}
   })
   await run('private-preview',w,async({p,load,board,button,ops,prompt,review,accept,override,shot,check})=>{
    await load()
    const inputs=['供应商报价每件三块五','客户是模拟甲','微信号是 mock_wx_abc','核对 '+spaces[0].id]
    for(const text of inputs){
     await board.fill(text);await board.press('Control+Enter')
     await prompt.getByText('请先修改这段文字').waitFor()
     assert.equal(await accept.count(),0)
     assert(!(await prompt.innerText()).includes(text))
     assert.equal(await prompt.locator('button').count(),1)
     await check('local only',prompt)
     if(text===inputs[0])await shot('blocked')
     await button('返回修改',prompt).click()
     await prompt.waitFor({state:'detached'})
     assert.equal(await board.inputValue(),text)
     assert.equal(ops.length,0)
    }
    const text='核心工作的资料在 https://example.invalid/plan，明天提醒我联系 mock@example.invalid'
    await board.fill(text);await board.press('Control+Enter');await prompt.waitFor()
    const sample=prompt.locator('.cap-sample'),visible=await sample.textContent()
    assert.match(visible,/\[工作事项\]/)
    assert.match(visible,/明天提醒我联系/)
    assert(!/\.invalid|核心工作/.test(visible))
    assert.equal(await sample.locator('mark').count(),3)
    assert.equal(await board.evaluate(el=>getComputedStyle(el).visibility),'hidden')
    assert.equal(await prompt.evaluate(el=>document.getElementById(el.getAttribute('aria-describedby')).textContent.includes('BASE-01')),true)
    assert.equal(await prompt.evaluate(el=>document.getElementById(el.getAttribute('aria-describedby')).contains(el.querySelector('.cap-sample'))),false)
    await accept.focus()
    await accept.press('Alt+Enter')
    assert.equal(await prompt.count(),1);assert.equal(ops.length,0)
    for(const mod of [{keyCode:229},{isComposing:true},{repeat:true},{metaKey:true},{shiftKey:true},{ctrlKey:true},{altKey:true}]){
     assert.equal(await accept.evaluate((el,flags)=>el.dispatchEvent(new KeyboardEvent('keydown',
       {key:'Enter',code:'Enter',bubbles:true,cancelable:true,...flags})),mod),false)
    }
    await check('text with substitutions',prompt);await shot('changes')
    await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    assert.equal(await board.inputValue(),text)
    assert.equal(ops.length,0)
    const checksum='v1.'+require('node:crypto').createHash('sha256').update(JSON.stringify(['mwb-triage-preview-v1',visible,false,day])).digest('hex')
    override(async({key,req,reply})=>{
     if(!key.endsWith('/ai-triage'))return false
     const local=require('node:crypto').createHash('sha256').update(JSON.stringify(['mwb-local-preview-v1',text,'',day,checksum])).digest('hex')
     assert.equal(req.headers()['x-mwb-draft-preview'],checksum+'.'+local)
     assert.deepEqual(req.postDataJSON(),{consent:true,text})
     await reply({items:[{title:'核对材料',kind:'TASK',workspace_id:spaces[0].id}]})
     return true
    })
    await board.press('Control+Enter');await accept.click()
    await review.waitFor()
    assert.equal(ops.length,1)
    return {rejected:inputs.length,confirm:1,substitutions:3}
   })
   await run('private-retry',w,async({p,load,open,quick,hub,button,ops,prompt,accept,check})=>{
    await load();await open()
    const text='明天回公司拿电脑'
    await quick.fill(text)
    let blocks=0
    const first=async route=>{blocks++;await route.abort()}
    const scripts='**/assets/desk-sections-*.js*'
    await p.route(scripts,first)
    await quick.press('Control+Enter')
    const retry=button('重新加载发送前核对')
    await retry.waitFor();assert.equal(blocks,1)
    assert.equal(await quick.evaluate(el=>getComputedStyle(el).visibility),'hidden')
    await p.keyboard.press('Escape')
    await retry.waitFor({state:'detached'})
    assert.equal(await quick.inputValue(),text);assert.equal(ops.length,0)
    await until(()=>quick.evaluate(el=>el===document.activeElement&&getComputedStyle(el).visibility==='visible'),'return from failed preview')
    await p.unroute(scripts,first)
    await quick.press('Control+Enter');await retry.click()
    await prompt.waitFor();assert.equal(await prompt.locator('.cap-sample').textContent(),text)
    await check('retry preview',prompt)
    await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    assert.equal(await quick.inputValue(),text)
    assert.equal(await hub.count(),1)
    assert.equal(ops.length,0)
    return {blocks}
   })
  }
  for(const w of [1440,390]){
   await run('retained',w,async({p,load,open,board,quick,ops,hub,button,shot,accept,prompt})=>{
    await load();assert.equal(await unloaded(p),false)
    await board.fill('合成甲');await open();await quick.fill('合成乙 012')
    assert.equal(await unloaded(p),true)
    await shot('first')
    await p.keyboard.press('Escape');await hub.waitFor({state:'detached'});await open()
    assert.equal(await quick.inputValue(),'合成乙 012')
    assert.equal(await quick.evaluate(el=>el.selectionStart),'合成乙 012'.length)
    assert.equal(await board.inputValue(),'合成甲')
    const target=hub.locator('.dt-direct-target')
    await target.selectOption(spaces[4].id)
    await button('手工详细表单',hub).click()
    const manual=hub.getByLabel('正文',{exact:true})
    assert.equal(await manual.inputValue(),'合成乙 012')
    assert.equal(await hub.getByLabel('保存到',{exact:true}).inputValue(),spaces[4].id)
    await manual.fill('只在手工表单增加')
    await button('速记',hub).click();await button('继续编辑').click()
    assert.equal(await manual.inputValue(),'只在手工表单增加')
    await button('速记',hub).click();await button('放弃修改并离开').click()
    assert.equal(await quick.inputValue(),'合成乙 012');assert.equal(await target.inputValue(),spaces[4].id)
    await button('清空速记',hub).click();await prompt.waitFor()
    await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    assert.equal(await quick.inputValue(),'合成乙 012')
    const stored=await p.evaluate(()=>[JSON.stringify(localStorage),JSON.stringify(sessionStorage),document.cookie,location.href].join(' '))
    for(const phrase of ['合成甲','合成乙','只在手工表单增加'])assert(!stored.includes(phrase))
    await button('清空速记',hub).click();await accept.click()
    assert.equal(await quick.inputValue(),'');await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
    await board.fill('');assert.equal(await unloaded(p),false);assert.equal(ops.length,0)
   })
   await run('late-write',w,async({p,load,open,quick,hub,ops,override,shot})=>{
    await load();await open()
    const gate=latch()
    override(async({req,key,reply})=>{
     if(req.method()!=='POST')return false
     await gate.wait;await reply(receipt(req,key));return true
    })
    const btn=hub.locator('.dt-add-direct'),target=hub.locator('.dt-direct-target')
    try{
     await quick.fill('第一件')
     for(const init of [{isComposing:true},{keyCode:229},{repeat:true}]){
      for(const key of ['ctrlKey','altKey'])await quick.dispatchEvent('keydown',{key:'Enter',[key]:true,...init})
     }
     await sleep(90);assert.equal(ops.length,0);assert.equal(await p.locator('.cap-confirm').count(),0)
     await quick.press('Alt+Enter');await until(()=>ops.length===1,'first started')
     assert(await btn.isDisabled())
     await target.selectOption(spaces[4].id);await quick.fill('等回执时的第二件')
     await quick.press('Alt+Enter');assert.equal(ops.length,1)
     await p.keyboard.press('Escape');assert.equal(await hub.count(),1)
    }finally{gate.release()}
    await until(async()=>!await btn.isDisabled(),'save completed');await shot('second')
    assert.equal(await quick.inputValue(),'等回执时的第二件')
    await btn.click();await hub.waitFor({state:'detached'})
    assert.equal(ops.length,2);assert.notEqual(ops[0].key,ops[1].key)
    assert.equal(ops[1].path,'/api/v1/workspaces/'+spaces[4].id+'/actions')
    await open();assert.equal(await quick.inputValue(),'')
   })
   await run('lost-write',w,async({p,load,open,quick,hub,ops,override,shot,button})=>{
    await load();await open()
    let attempt=0,seen
    const gate=latch()
    override(async({req,key,reply,route})=>{
     if(req.method()!=='POST')return false
     const good=receipt(req,key)
     switch(++attempt){
      case 1:await gate.wait;await route.abort();break
      case 2:await reply({});break
      case 3:await reply({...good,created_by:uid(950)});break
      case 4:await reply({...good,title:'不是同一份'});break
      case 5:await reply({...good,data:{...good.data,due_date:'2027-05-01'}});break
      case 6:await route.fulfill({json:good});break
      case 7:seen=await reply({...good,workspace_id:uid(500)});break
      default:await reply(good)
     }
     return true
    })
    const warn=hub.locator('.cap-warning'),send=hub.locator('.dt-add-direct')
    await quick.fill('第一笔回执')
    try{
     await send.click();await until(()=>attempt===1,'lost ack');await quick.fill('第二笔原稿')
    }finally{gate.release()}
    await warn.waitFor();await shot('verify')
    await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
    await open();assert.equal(await quick.inputValue(),'第二笔原稿')
    assert(await send.isDisabled());await quick.press('Alt+Enter');assert.equal(ops.length,1)
    for(let n=2;n<=8;n++){
     await button('按原内容重试',warn).click();await until(()=>attempt===n,'request '+n)
     if(n<8)await warn.waitFor()
    }
    await warn.waitFor({state:'detached'});assert.equal(await quick.inputValue(),'第二笔原稿')
    assert.equal(new Set(ops.map(o=>o.key)).size,1);assert.equal(new Set(ops.map(o=>o.body)).size,1)
    assert.equal(ops.length,8)
   })
   await run('quick-denied-while-loading',w,async({load,p,board,button,ops,override,hub})=>{
    const part='**/assets/desk-sections-*.js*',gate=latch(),calls=[]
    await p.route(part,async r=>{calls.push(r.request().url());await gate.wait;return r.fallback()})
    try{
     await load()
     await board.fill('过期前的原文')
     await p.locator('.quick-trigger').click()
     await until(()=>calls.length===1,'loading quick')
     override(async({key,reply})=>{
      if(key!=='/api/v1/daily-today')return false
      await reply({error:'FORBIDDEN'},403);return true
     })
     await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
     await p.locator('.daily-board').getByText('重新核验',{exact:true}).waitFor()
     await watchCapture(p)
     const response=p.waitForResponse(r=>r.url()===calls[0])
     gate.release()
     const r=await response;assert.equal(r.status(),200);await r.finished()
     await settlePanel(p,calls[0])
     assert.equal(await hub.count(),0);assert.equal(calls.length,1)
     assert.equal(ops.length,0)
     override();await button('重新核验').click();await board.waitFor()
     assert.equal(await board.inputValue(),'')
    }finally{gate.release()}
   })
   await run('review-unavailable',w,async({load,p,board,button,ops,review,prompt,accept,check})=>{
    const original='到货核对\n准备包装'
    const denied=[]
    await p.route('**/assets/desk-sections-*.js*',r=>{denied.push(r.request().url());return r.abort()})
    await load();await board.fill(original);await button('按行拆分').click()
    const again=button('重新加载逐项核对')
    await again.waitFor();assert.equal(denied.length,1)
    await again.click();await until(()=>denied.length>=2,'second attempt blocked')
    await again.waitFor();assert.deepEqual(denied,[denied[0],denied[0]])
    await p.keyboard.press('Escape')
    await button('返回原稿').click();await prompt.waitFor()
    await check('return text',prompt)
    await p.keyboard.press('Escape')
    assert.equal(await board.inputValue(),original)
    assert.equal(await board.getAttribute('readonly'),'')
    await button('返回原稿').click();await accept.click();await prompt.waitFor({state:'detached'})
    assert.equal(await board.inputValue(),original)
    assert(await board.isEditable());assert.equal(await review.count(),0)
    assert.equal(denied.length,2)
    await board.fill('仅需保留这一件')
    assert.equal(ops.length,0);await board.press('Alt+Enter')
    await until(async()=>await board.inputValue()==='','direct remains available')
    assert.equal(ops.length,1);assert.equal(JSON.parse(ops[0].body).title,'仅需保留这一件')
   })
   for(const reason of ['retry','cancel','access']){
    await run('review-chunk-'+reason,w,async({p,v,load,board,button,review,rows,ops})=>{
     const part='**/assets/desk-sections-*.js*',gate=latch(),first='第一行\n第二行'
     const calls=[]
     await p.route(part,async r=>{
      calls.push(r.request().url())
      if(calls.length===1){
       if(reason==='retry')return r.abort()
       await gate.wait
      }
      return r.fallback()
     })
     try{
      await load()
      assert.equal(calls.length,0)
      await board.fill(first);await button('按行拆分').click()
      if(reason==='retry'){
       const again=button('重新加载逐项核对')
       await again.waitFor()
       await p.keyboard.press('Escape')
       await button('继续核对 2 项').click()
       await again.click();await review.waitFor()
       assert.equal(calls.length,2)
       assert.equal(calls[0],calls[1])
      }else{
       await p.getByText('正在打开逐项核对…').waitFor()
       await until(()=>calls.length===1,'held action chunk')
       await watchCapture(p)
       const reads=()=>v.requests.filter(k=>k==='/api/v1/me').length
       const prior=reads()
       if(reason==='cancel')await p.keyboard.press('Escape')
       else{
        v.state.spaces=spaces.map((s,i)=>i?s:{...s,auth_epoch:s.auth_epoch+1})
        await p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
       }
       await p.locator('dialog[open]').waitFor({state:'hidden'})
       const response=p.waitForResponse(r=>r.url()===calls[0])
       gate.release()
       const r=await response;assert.equal(r.status(),200);await r.finished()
       if(reason==='access')await until(async()=>reads()>prior&&await board.isVisible()&&await board.inputValue()==='','access refresh')
       await settlePanel(p,calls[0])
       assert.equal(calls.length,1);await board.waitFor()
       assert.equal(await review.count(),0);assert.equal(ops.length,0)
       if(reason==='access'){
        assert.equal(await board.inputValue(),'');assert.equal(await button('继续核对 2 项').count(),0)
        return
       }
       await button('继续核对 2 项').click();await review.waitFor()
       assert.equal(calls.length,1)
      }
      assert.equal(await board.inputValue(),first)
      assert.equal(await rows.count(),2);assert.equal(ops.length,0)
      assert.deepEqual(await review.locator('.cap-copy strong').allTextContents(),['第一行','第二行'])
     }finally{gate.release()}
    })
   }
   for(const stage of ['csrf','submit']){
    await run('headers-refused-'+stage,w,async({p,load,open,quick,ops,v,hub})=>{
     await v.context.addInitScript(stage=>{
      const original=window.fetch
      window.fetch=(url,init={})=>{
       const target=stage==='csrf'?url==='/api/v1/csrf':init.method==='POST'&&String(url).endsWith('/actions')
       if(target){
        window.headerRejections=(window.headerRejections||0)+1
        return Promise.resolve(new Response(new ReadableStream({cancel(){window.refusalClosed=true}}),{status:403}))
       }
       return original(url,init)
      }
     },stage)
     await load();await open()
     await quick.fill('响应体停滞');await quick.press('Alt+Enter')
     await p.locator('.mwb-entry [role=alert]').waitFor({timeout:3200})
     assert.equal(await hub.count(),0)
     assert.equal(await p.evaluate(()=>window.headerRejections),1)
     assert.equal(await p.evaluate(()=>window.refusalClosed),true)
     assert.equal(ops.length,0)
    })
   }
   for(const surface of ['manual','split']){
    await run('zero-post-'+surface,w,async({load,open,quick,ops,hub,review,save,rows,button,accept,override})=>{
     const text='保留两行\n只在本机修改'
     await load();await open();await quick.fill(text)
     override(async({key,route})=>{
      if(key!=='/api/v1/csrf')return false
      await route.abort();return true
     })
     if(surface==='manual'){
      await button('手工详细表单',hub).click()
      const manual=hub.getByLabel('正文',{exact:true})
      await manual.fill(text+'和补充')
      await hub.locator('.editor-actions button[type=submit]').click()
      await hub.getByText(/请求未发出/).waitFor()
      assert.equal(await manual.inputValue(),text+'和补充')
      assert(!await manual.isDisabled())
      assert.equal(await button('我已核对',hub).count(),0)
     }else{
      await button('按行拆分',hub).click();await review.waitFor()
      await save.click()
      await review.getByText(/请求未发出/).waitFor()
      await rows.first().click()
      assert(!await review.getByLabel('标题',{exact:true}).isDisabled())
      await button('放弃本次整理',review).click();await accept.click()
      await review.waitFor({state:'detached'})
      assert.equal(await quick.inputValue(),text)
     }
     assert.equal(ops.length,0)
    })
   }
   await run('prior-success',w,async({load,open,quick,ops,hub,review,save,rows,button,override})=>{
    await load();await open();await quick.fill('第一项\n第二项')
    await button('按行拆分',hub).click()
    let writes=0
    override(async({req,key,reply})=>{
     if(req.method()!=='POST')return false
     if(++writes===2)await reply({error:'INVALID_REQUEST'},400)
     else await reply(receipt(req,key,751+writes))
     return true
    })
    await save.click();await review.getByText(/未能保存/).waitFor()
    assert.equal(ops.length,2);assert.equal(await rows.count(),1)
    await rows.first().click()
    const title=review.getByLabel('标题',{exact:true})
    await title.fill('第一项');await save.click()
    await review.getByText(/完全相同的事项/).waitFor()
    assert.equal(ops.length,2)
    await title.fill('第二项修改后');await save.click();await hub.waitFor({state:'detached'})
    assert.equal(ops.length,3)
    assert.notEqual(ops[1].key,ops[2].key)
    assert.equal(JSON.parse(ops[2].body).title,'第二项修改后')
   })
   await run('manual-refused',w,async({p,load,open,quick,hub,ops,override,button})=>{
    await load();await open();await quick.fill('碰到授权失效')
    await button('手工详细表单',hub).click()
    override(async({req,reply})=>{
     if(req.method()!=='POST')return false
     await reply({error:'FORBIDDEN'},403);return true
    })
    await hub.locator('.editor-actions button[type=submit]').click()
    await p.locator('.mwb-entry [role=alert]').waitFor()
    assert.equal(await hub.count(),0);assert.equal(ops.length,1)
    assert(!(await p.locator('body').innerText()).includes('碰到授权失效'))
   })
   await run('manual-conflict',w,async({p,load,open,quick,board,hub,ops,override,button})=>{
    await load()
    override(async({req,route})=>{
     if(req.method()!=='POST')return false
     await route.abort();return true
    })
    const wanted=spaces[4].id,text='核对未决事项'
    await open();await quick.fill(text)
    await hub.locator('.dt-direct-target').selectOption(wanted)
    await button('手工详细表单',hub).click()
    const destination=hub.getByLabel('保存到',{exact:true})
    assert.equal(await destination.inputValue(),wanted)
    await hub.locator('.editor-actions button[type=submit]').click()
    await button('我已核对',hub).waitFor()
    assert.equal(ops.length,1)
    await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
    const scope=p.locator('.scope-switch select')
    if(w<1024)await p.locator('.nav-toggle').click()
    await scope.selectOption(wanted)
    if(w<1024&&await p.locator('.sidebar.open').count())await p.locator('.mobile-close').click()
    await until(async()=>await scope.inputValue()===wanted&&!await p.locator('.dt-freshness').isDisabled()&&await board.isVisible(),'scope loaded')
    await open();await quick.fill(text)
    await button('手工详细表单',hub).click()
    assert(await destination.isDisabled());assert.equal(await destination.inputValue(),wanted)
    assert.equal(await destination.locator('option').count(),1)
    await hub.locator('.editor-actions button[type=submit]').click()
    await hub.getByText(/尚未确认的同名事项/).waitFor()
    assert.equal(ops.length,1)
   })
   await run('manual-unknown',w,async({p,load,open,quick,hub,ops,override,shot,button})=>{
    let n=0
    override(async({req,key,route,reply})=>{
     if(req.method()!=='POST')return false
     if(!n++)await route.abort()
     else await reply(receipt(req,key))
     return true
    })
    await load();await open()
    await quick.fill('写入详细记录');await button('手工详细表单',hub).click()
    const text=hub.getByLabel('正文',{exact:true})
    await text.fill('补充后的原文');await hub.locator('.editor-actions button[type=submit]').click()
    await hub.locator('.cap-warning').waitFor();assert(await text.isDisabled());await shot('verify')
    await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
    await p.locator('.quick-trigger').click()
    await button('按原内容重试',hub).waitFor()
    assert.equal(await text.inputValue(),'补充后的原文')
    await button('按原内容重试',hub).click();await hub.waitFor({state:'detached'})
    assert.equal(ops.length,2);assert.equal(ops[0].key,ops[1].key);assert.equal(ops[0].body,ops[1].body)
    await open();assert.equal(await quick.inputValue(),'')
   })
   await run('split',w,async({p,load,open,quick,hub,ops,override,shot,button,review,rows,save})=>{
    await load();await open();const first='每周一梳理',second='买一袋水果',third='明天回电'
    const raw=[first,second,third].join('\n')
    await quick.fill(raw)
    await button('按行拆分',hub).click();await review.waitFor()
    assert.equal(ops.length,0);assert.equal(await rows.count(),3);await shot('all')
    await rows.nth(1).click()
    await review.getByLabel('归属空间',{exact:true}).selectOption(spaces[2].id)
    await review.getByLabel('标题',{exact:true}).fill('办公采购')
    await shot('edit')
    await rows.first().click();assert.equal(await review.getByLabel('重复周期',{exact:true}).inputValue(),'')
    await rows.last().click();await button('剔除 '+third,review).click()
    assert.equal(await rows.count(),2);assert(await rows.last().evaluate(n=>n===document.activeElement))
    await button('撤销上次剔除',review).click();assert.equal(await rows.count(),3)
    assert(await rows.last().evaluate(n=>n===document.activeElement))
    await p.keyboard.press('Escape');await review.waitFor({state:'detached'})
    await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
    await open();assert.equal(await quick.inputValue(),raw)
    await button('继续核对 3 项',hub).click();await review.waitFor()
    assert((await rows.nth(1).innerText()).includes('办公采购'))
    let count=0
    override(async({req,key,route,reply})=>{
     if(req.method()!=='POST')return false
     const good=receipt(req,key,720+count)
     if(++count===2)await route.abort();else await reply(good)
     return true
    })
    await save.click()
    await review.getByText(/已保存 2 项/).waitFor()
    await review.getByText(/结果待核对/).waitFor()
    assert.equal(await rows.count(),1);await shot('retry')
    await rows.first().click();assert(await review.getByLabel('标题',{exact:true}).isDisabled())
    assert(await button('剔除 办公采购',review).isDisabled())
    await save.click();await hub.waitFor({state:'detached'})
    assert.equal(ops.length,4);assert.equal(new Set(ops.map(o=>o.key)).size,3)
    assert.equal(ops[1].key,ops[3].key);assert.equal(ops[1].body,ops[3].body)
    assert.equal(ops[1].path,'/api/v1/workspaces/'+spaces[2].id+'/actions')
    for(const op of ops){
     const body=JSON.parse(op.body)
     assert.equal(body.data.device_context,undefined);assert.equal(body.data.due_date,day)
     assert.equal(body.visibility,'OWNER_ONLY')
    }
   })
   await run('reminder',w,async({p,v,load,open,quick,hub,ops,override,shot,button,review,rows,save,prompt,accept,check})=>{
    let attempts=0,taskKey
    override(async({req,key,route,reply})=>{
     if(req.method()!=='POST')return false
     if(key.endsWith('/ai-triage'))await reply({items:[{title:'预约提醒',kind:'REMINDER',workspace_id:spaces[0].id,due_date:day,time_hm:'18:00'}]})
     else if(key.endsWith('/actions')){taskKey=req.headers()['idempotency-key'];await reply(receipt(req,key))}
     else if(key==='/api/v1/reminders'){
      assert.equal(req.headers()['x-mwb-source-task-key'],taskKey)
      assert.equal(req.postDataJSON().source_id,uid(711))
      const result=rule(req,taskKey)
      if(++attempts===1)await route.abort()
      else if(attempts===2)await reply({...result,source_id:uid(942)})
      else await reply(result)
     }else return false
     return true
    })
    await load();await open()
    await quick.fill('今天提醒我\n预约')
    await quick.press('Control+Enter');await prompt.waitFor()
    assert.equal(ops.length,0);await check('text prompt',prompt);await shot('prompt')
    await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    assert.equal(await quick.inputValue(),'今天提醒我\n预约')
    await button('AI 分拣',hub).click();await accept.click();await review.waitFor()
    assert.equal(ops.length,1);assert.deepEqual(JSON.parse(ops[0].body),{consent:true,text:'今天提醒我 预约'})
    const queries=()=>v.requests.filter(k=>k==='/api/v1/daily-today').length
    const before=queries()
    await save.click();await review.getByText(/待办已保存，提醒状态待核对/).waitFor()
    await until(()=>queries()>before,'refresh after the reminder task was saved')
    await shot('uncertain')
    await button('稍后继续',review).click();await review.waitFor({state:'detached'})
    await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
    await open();assert.equal(await button('返回原稿',hub).count(),0);await button('继续核对 1 项',hub).click()
    await save.click();await until(()=>attempts===2,'mismatched rule')
    await review.getByText(/待办已保存，提醒状态待核对/).waitFor()
    await save.click();await hub.waitFor({state:'detached'})
    assert.equal(ops.filter(o=>o.path.endsWith('/actions')).length,1)
    const rules=ops.filter(o=>o.path==='/api/v1/reminders')
    assert.equal(rules.length,3);assert.equal(new Set(rules.map(o=>o.key)).size,1)
    assert.equal(new Set(rules.map(o=>o.body)).size,1)
   })
   await run('scope',w,async({p,load,open,board,quick,ops,button,hub})=>{
    await load()
    const scope=p.locator('.scope-switch select')
    async function switchTo(value){
     if(w<1024)await p.locator('.nav-toggle').click()
     await scope.selectOption(value)
     if(w<1024&&await p.locator('.sidebar.open').count())await p.locator('.mobile-close').click()
     await until(async()=>await scope.inputValue()===value&&!await p.locator('.dt-freshness').isDisabled()&&await board.isVisible(),'scope loaded')
    }
    await board.fill('全部空间今日');await open();await quick.fill('全部空间速记');await p.keyboard.press('Escape')
    await hub.waitFor({state:'detached'})
    await switchTo(spaces[2].id)
    assert.equal(await board.inputValue(),'')
    await board.fill('合成空间今日')
    await open();assert.equal(await quick.inputValue(),'')
    assert(await hub.locator('.dt-direct-target').isDisabled());await quick.fill('合成空间速记')
    await p.keyboard.press('Escape');await switchTo('')
    assert.equal(await board.inputValue(),'全部空间今日')
    await open();assert.equal(await quick.inputValue(),'全部空间速记')
    await p.keyboard.press('Escape');await switchTo(spaces[2].id)
    assert.equal(await board.inputValue(),'合成空间今日');await open()
    assert.equal(await quick.inputValue(),'合成空间速记');assert.equal(ops.length,0)
   })
   for(const reason of ['account','access','expiry','rejected-scope']){
    await run('refuse-'+reason,w,async({p,v,load,board,quick,open,button,hub,review,accept,prompt,ops,override})=>{
     await load();await board.fill('合成页内稿')
     if(reason==='rejected-scope'){
      await open();await quick.fill('速记核对');await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
      override(async({key,reply})=>{if(key==='/api/v1/daily-today'){await reply({error:'FORBIDDEN'},403);return true}return false})
      await p.locator('.dt-freshness').click();await button('重新核验').waitFor()
      override();await button('重新核验').click();await board.waitFor()
     }else{
      await open();await quick.fill('不允许跨身份发送')
      await quick.press('Control+Enter');await prompt.waitFor()
      if(reason==='expiry'){
       await p.evaluate(()=>window.dispatchEvent(new Event('mwb-account-rejected')))
       await p.locator('.mwb-entry [role=alert]').waitFor()
       assert.equal(await p.locator('.app-shell').count(),0);assert.equal(ops.length,0)
       return
      }
      if(reason==='account')v.state.user={...user,id:uid(904),name:'合成乙'}
      else v.state.spaces=spaces.map((s,i)=>i?s:{...s,auth_epoch:s.auth_epoch+1})
      await p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
      await prompt.waitFor({state:'detached'});await hub.waitFor({state:'detached'})
      await board.waitFor()
     }
     assert.equal(await board.inputValue(),'')
     await open();assert.equal(await quick.inputValue(),'');assert.equal(ops.length,0)
    })
   }
   await run('csrf-delay',w,async({p,v,load,open,quick,hub,prompt,accept,ops,override})=>{
    await load();await open()
    let waiting=0
    const gate=latch()
    override(async({key,reply})=>{
      if(key!=='/api/v1/csrf')return false
      waiting++;await gate.wait;await reply({token:'synthetic-only'});return true
    })
    try{
     await quick.fill('授权要在提交前再检查');await quick.press('Control+Enter')
     await accept.click();await until(()=>waiting===1,'paused before post')
     v.state.spaces=spaces.map((s,i)=>i?s:{...s,auth_epoch:s.auth_epoch+1})
     await p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
     await hub.waitFor({state:'detached'})
    }finally{gate.release()}
    await sleep(300);assert.equal(ops.length,0)
   })
   await run('revoke-while-reviewing',w,async({p,v,load,open,quick,hub,ops,prompt,override,accept,review})=>{
    await load();await open()
    override(async({key,reply})=>{
     if(!key.endsWith('/ai-triage'))return false
     v.state.spaces=spaces.slice(1)
     await reply({items:[{title:'合成失效项',workspace_id:spaces[0].id,kind:'TASK'}]})
     return true
    })
    await quick.fill('旧空间');await quick.press('Control+Enter');await accept.click()
    await p.locator('.mwb-entry [role=alert]').waitFor()
    assert.equal(await hub.count(),0);assert.equal(await review.count(),0)
    assert.equal(ops.length,1)
   })
   await run('unknown-while-away',w,async({p,load,open,board,hub,ops,button,review,save,override})=>{
    await load()
    const hold=latch()
    let calls=0
    override(async({key,req,reply})=>{
     if(req.method()!=='POST')return false
     if(!calls++)await hold.wait
     await reply(receipt(req,key,742+calls));return true
    })
    await board.fill('一号合成任务\n二号合成任务')
    await button('按行拆分').click();await review.waitFor()
    try{
     await save.click();await until(()=>ops.length===1,'saving over navigation')
     await p.evaluate(()=>{
      history.pushState({},'','/waiting');window.dispatchEvent(new PopStateEvent('popstate'))
     })
     await board.waitFor({state:'detached'})
     await p.evaluate(()=>history.back());await board.waitFor()
     const back=button('继续核对 2 项')
     await back.waitFor()
     assert(await back.isDisabled())
    }finally{hold.release()}
    const left=button('继续核对 1 项')
    await left.waitFor();await left.click()
    assert.equal(await review.locator('.cap-row').count(),1)
    assert((await review.innerText()).includes('二号合成任务'))
    await save.click();await review.waitFor({state:'detached'})
    assert.equal(ops.length,2);assert.equal(await board.inputValue(),'')
   })
   await run('decline-invalid',w,async({p,load,open,quick,hub,ops,prompt,review,override,accept,button})=>{
    await load();await open()
    const text='合成事项；保留原文'
    let i=0
    override(async({key,req,reply})=>{
     if(req.method()!=='POST')return false
     const simple={kind:'TASK',title:'合成事项',workspace_id:spaces[0].id}
     const choices=[[],[{...simple,attempted:true}],[{...simple,workspace_id:uid(808)}],Array(9).fill(simple)]
     await reply({items:choices[i++]});return true
    })
    await quick.fill(text)
    for(const n of [1,2,3,4]){
     await quick.press('Control+Enter');await prompt.waitFor()
     assert.equal(ops.length,n-1)
     await accept.click();await hub.getByText(/结果未通过核对/).waitFor()
     assert.equal(await quick.inputValue(),text);assert.equal(await review.count(),0)
     assert.equal(ops.length,n)
    }
    for(const invalid of ['测试甲\n测试甲',Array.from({length:9},(_,i)=>'测试'+i).join('\n'),'测试\n'+'字'.repeat(241)]){
     await quick.fill(invalid);await button('按行拆分',hub).click()
     await hub.locator('.cap-warning').waitFor()
     assert.equal(await quick.inputValue(),invalid);assert.equal(await review.count(),0)
    }
    assert.equal(ops.length,4)
   })
   await run('settings-cancel',w,async({p,load,open,quick,hub,ops,button})=>{
    await load();await open();await quick.fill('本窗口 未保存');await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
    if(w<1024)await p.locator('.nav-toggle').click()
    await p.locator('.profile').click()
    await button('退出登录').click()
    await button('留在当前账户').waitFor();await button('留在当前账户').click()
    await p.keyboard.press('Escape')
    if(w<1024&&await p.locator('.sidebar.open').count())await p.locator('.mobile-close').click()
    await open()
    assert.equal(await quick.inputValue(),'本窗口 未保存');assert.equal(ops.length,0)
   })
  }
  for(const [w,h] of [[320,568],[360,740],[375,812],[390,844],[414,896],[430,932],[568,320],[600,420],[680,460],[740,360],[768,1024],[820,1180],[920,660],[1024,768],[1152,720],[1199,740],[1200,800],[1280,720],[1366,768],[1440,900],[1536,864],[1920,1080]]){
   await run('layout',w,async({p,load,open,hub,quick,check,button,review,rows,prompt,ops,shot,accept})=>{
    await load();await open()
    const modal=p.getByRole('dialog',{name:'快速记录',exact:true})
    await quick.fill('核对本周时间安排')
    await check('single',modal)
    if(h>=550){
     const locator=hub.locator('.dt-add-direct')
     assert(await locator.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===el}))
    }
    await quick.fill('合成事项 '+('a'.repeat(219))+'\n整理时间表\n核对物料\n下班前收尾\n购买水果\n准备明早的会议\n接孩子\n整合意见')
    await check('many',modal)
    await button('按行拆分',hub).click();await review.waitFor();assert.equal(await rows.count(),8)
    await check('review',review)
    await rows.last().click()
    await check('detail',review)
    const select=review.getByLabel('重复周期',{exact:true})
    await select.selectOption('WEEKLY');await check('weekly',review)
    await review.getByLabel('事项类型',{exact:true}).selectOption('WAIT_THEM')
    await review.getByLabel('对方称呼',{exact:true}).fill('合成对方')
    await check('waiting',review)
    await button('放弃本次整理',review).click();await check('discard',prompt)
    await accept.click();await review.waitFor({state:'detached'})
    await quick.fill('甲'.repeat(2000));await quick.press('Control+Enter')
    await prompt.waitFor();await check('consent',prompt)
    if(h>480)await shot('consent')
    await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    assert.equal((await quick.inputValue()).length,2000)
    await button('手工详细表单',hub).click()
    await check('manual',modal)
    assert.equal(ops.length,0)
   },h)
  }
  console.log(JSON.stringify(results()))
 }finally{await app.stop()}
}
if(require.main===module)main().catch(e=>{console.error(e.stack.slice(0,890));process.exitCode=1})
