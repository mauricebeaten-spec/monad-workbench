'use strict'
// Real built assets, synthetic accounts, intercepted requests. Never start daily services.
const assert=require('node:assert/strict')
const {harness,receipt,until}=require('./capture.browser.cjs')
const {start,day,dates,spaces}=require('./today-board.browser.cjs')
const tomorrow=dates(day,1)
const cue='核对日期'
const titles=['明天回电','后天下午三点半拿样件','下周一 09:00 核对排期']
const batch=titles.join('\n')
const option=t=>t.locator('button.cap-dates-open')
const own=(op,kind='DATE_ONLY',index=0,cycle)=>{
 const body=JSON.parse(op.body)
 assert.equal(op.method,'POST')
 assert.match(op.key,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
 assert.equal(op.path,'/api/v1/workspaces/'+spaces[index].id+'/actions')
 assert.equal(body.data.due_kind,kind||undefined)
 assert.equal(body.data.due_timezone,kind?'Asia/Shanghai':undefined)
 assert.equal('due_date' in body.data,kind==='DATE_ONLY')
 assert.equal('due_local' in body.data,kind==='DATE_TIME')
 assert.equal(body.visibility,'OWNER_ONLY')
 assert.equal(body.kind,'TASK')
 assert(!('reminder_local' in body.data))
 if(cycle)assert.equal(body.data.device_context,cycle)
 else assert(!('device_context' in body.data))
 assert.equal(body.content,'')
 return body
}
function answer(override,drop=0){
 let n=0
 override(async({req,key,reply,route})=>{
  if(req.method()!=='POST')return false
  assert(key.endsWith('/actions'))
  if(++n===drop)await route.abort()
  else await reply(receipt(req,key,920+(drop&&n>4?drop:n)))
  return true
 })
}
async function target(control){
 return control.evaluate(el=>{
  const b=el.getBoundingClientRect()
  const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)
  return {clear:hit?.closest('button')===el,full:b.top>=0&&b.bottom<=innerHeight&&b.height>=43.5}
 })
}
async function main(){
 const app=await start()
 try{
  // Keep the account on Beijing time while a narrow device is still on yesterday.
  const {run,results}=harness({...app,scene:(w,h)=>app.scene(w,h,w===320?{zone:'America/Los_Angeles'}:{})},process.argv[2])
  for(const w of [1440,390,320]){
   await run('dates-board',w,async({p,board,load,button,ops,review,rows,save,override,shot,check})=>{
    await load();answer(override)
    if(w===320)assert.equal(await p.evaluate(()=>new Date().getDate()),14)
    const direct=p.locator('.daily-board .dt-add-direct')
    await board.fill(titles[0]);await option(p).waitFor()
    assert.equal(await direct.innerText(),'直加今日')
    assert.match(await p.locator('.cap-local-date').innerText(),/12\/16 周三/)
    await shot('suggestion')
    assert.equal(ops.length,0)
    await board.press('Control+Shift+Enter');await review.waitFor()
    assert.equal(await rows.count(),1)
    assert.equal(await rows.locator('time').getAttribute('datetime'),tomorrow)
    await check('single-day',review);await shot('review')
    assert.equal(ops.length,0)
    await p.keyboard.press('Escape');await review.waitFor({state:'detached'})
    assert.equal(ops.length,0)
    await button('继续核对 1 项').click();await review.waitFor()
    await save.click();await review.waitFor({state:'detached'})
    assert.equal(ops.length,1);assert.equal(own(ops[0]).data.due_date,tomorrow)
    await board.fill('后天下午三点半拿样件')
    await board.press('Alt+Enter')
    await until(()=>ops.length===2&&board.inputValue().then(t=>t===''),'literal today')
    assert.equal(own(ops[1]).data.due_date,day)
    assert.equal(own(ops[1]).title,titles[1])
    return {previewPosts:0,scheduled:tomorrow,literal:day}
   })
   await run('dates-batch',w,async({p,load,open,quick,hub,button,review,rows,save,override,ops,shot,check})=>{
    await load();await open();answer(override)
    await quick.fill(batch);await button(cue,hub).waitFor()
    await shot('choice');await button(cue,hub).click();await review.waitFor()
    await check('dated',review);assert.equal(await rows.count(),3)
    assert.equal(ops.length,0)
    assert.deepEqual(await rows.locator('strong').allTextContents(),titles)
    assert.deepEqual(await rows.locator('time').evaluateAll(els=>els.map(e=>e.dateTime)),[tomorrow,dates(day,2),dates(day,6)])
    assert.match(await rows.nth(1).innerText(),/15:30/)
    assert.match(await rows.nth(2).innerText(),/09:00/)
    await p.mouse.move(4,4);await shot('review')
    await save.click();await hub.waitFor({state:'detached'})
    assert.equal(ops.length,3)
    const records=ops.map((op,i)=>own(op,i===0?'DATE_ONLY':'DATE_TIME'))
    assert.equal(new Set(ops.map(op=>op.key)).size,3)
    assert.deepEqual(records.map(x=>x.title),titles)
    assert.deepEqual(records.map(x=>x.data.due_kind),['DATE_ONLY','DATE_TIME','DATE_TIME'])
    assert.deepEqual(records.map(x=>x.data.due_date||x.data.due_local),[tomorrow,'2026-12-17T15:30:00','2026-12-21T09:00:00'])
    return {written:3,timed:2,reminders:0}
   })
   await run('dates-retry',w,async({p,load,open,quick,hub,button,review,rows,save,override,ops,check,shot})=>{
    await load();await open();answer(override,2)
    const mixed='明天回电\n后天 14:00 交接\n每周一整理\n下周一 09:00 核对排期'
    await quick.fill(mixed);await option(hub).click()
    await review.waitFor()
    assert.equal(await rows.count(),4)
    assert.match(await rows.nth(2).innerText(),/待安排/)
    await rows.first().click()
    const title=review.getByLabel('标题',{exact:true}),date=review.getByLabel('日期',{exact:true})
    await title.fill('手工改为确认回执')
    assert.equal(await date.inputValue(),tomorrow)
    await date.fill('2027-01-02')
    await review.getByLabel('归属空间',{exact:true}).selectOption(spaces[4].id)
    await rows.nth(2).click()
    await button('剔除 每周一整理',review).click()
    await button('撤销上次剔除',review).click()
    await p.keyboard.press('Escape');await review.waitFor({state:'detached'})
    await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
    await open();assert.equal(await quick.inputValue(),mixed)
    await button('继续核对 4 项',hub).click()
    await review.waitFor();await check('returned',review)
    await shot('edit')
    assert.equal(await rows.first().locator('time').getAttribute('datetime'),'2027-01-02')
    assert.equal(ops.length,0)
    await save.click()
    await review.getByText(/结果待核对/).waitFor()
    await button('重试未确认项',review).waitFor()
    assert.equal(ops.length,4);assert.equal(await rows.count(),1)
    await rows.first().click();assert(await date.isDisabled())
    await shot('retry');await save.click();await hub.waitFor({state:'detached'})
    assert.equal(ops.length,5)
    assert.equal(new Set(ops.map(x=>x.key)).size,4)
    assert.equal(ops[1].body,ops[4].body);assert.equal(ops[1].key,ops[4].key)
    assert.equal(ops[1].path,ops[4].path)
    const data=ops.map((op,i)=>own(op,i===0?'DATE_ONLY':i===2?'':'DATE_TIME',i===0?4:0))
    assert.equal(ops[0].path,'/api/v1/workspaces/'+spaces[4].id+'/actions')
    assert.equal(data[0].title,'手工改为确认回执');assert.equal(data[0].data.due_date,'2027-01-02')
    assert.equal(data[1].data.due_local,'2026-12-17T14:00:00')
    assert.deepEqual(data[2].data,{state:'READY'})
    return {unique:4,lost:1,retried:1,undated:1}
   })
   await run('dates-midnight',w,async({p,v,load,open,quick,hub,button,review,rows,save,override,ops,check,shot,prompt,accept})=>{
    await load();await open();answer(override)
    await quick.fill('明天 14:00 走访')
    await option(hub).click();await review.waitFor()
    await p.keyboard.press('Escape');await review.waitFor({state:'detached'})
    await p.keyboard.press('Escape');await hub.waitFor({state:'detached'})
    v.state.day=tomorrow
    await p.clock.setFixedTime(new Date(tomorrow+'T00:00:04+08:00'))
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await open()
    await button('继续核对 1 项',hub).click()
    await review.locator('.cap-date-stale').waitFor()
    await save.click();await prompt.waitFor();await check('rollover',prompt)
    await shot('confirm')
    assert.equal(ops.length,0);await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    assert.equal(await rows.locator('time').getAttribute('datetime'),tomorrow)
    await save.click();await prompt.waitFor()
    assert.equal(ops.length,0);await accept.click()
    await hub.waitFor({state:'detached'})
    assert.equal(ops.length,1)
    assert.equal(own(ops[0],'DATE_TIME').data.due_local,tomorrow+'T14:00:00')
    return {prior:day,newDay:tomorrow,kept:true}
   })
   await run('dates-held',w,async({v,p,load,open,quick,hub,review,save,override,ops,prompt,accept,shot,check})=>{
    await load();await open();answer(override)
    await quick.fill('明天 14:00 回电')
    await quick.press('Control+Shift+Enter');await review.waitFor()
    v.state.day=tomorrow
    await p.clock.setFixedTime(new Date(tomorrow+'T00:01:00+08:00'))
    await save.click()
    await prompt.waitFor()
    assert.equal(ops.length,0);assert.equal(await review.locator('[role=alert]').count(),0)
    await check('kept-open',prompt);await shot('rollover')
    v.state.day=dates(day,2)
    await p.clock.setFixedTime(new Date(v.state.day+'T00:01:00+08:00'))
    await accept.click()
    await prompt.getByText(new RegExp(v.state.day)).waitFor()
    assert.equal(ops.length,0);assert.equal(await review.locator('[role=alert]').count(),0)
    await accept.click()
    await hub.waitFor({state:'detached'})
    assert.equal(ops.length,1)
    assert.equal(own(ops[0],'DATE_TIME').data.due_local,tomorrow+'T14:00:00')
    return {midnights:2,kept:true}
   })
   await run('dates-repeat',w,async({p,load,board,review,rows,save,override,ops,shot,check})=>{
    await load();answer(override)
    await board.fill(titles[0]);await board.press('Control+Shift+Enter')
    await review.waitFor();await rows.first().click()
    const fields=review.locator('.flow-repeat-fields'),choice=review.getByLabel('重复周期',{exact:true})
    const select=label=>fields.getByRole('combobox',{name:label})
    await choice.focus()
    const style=await fields.evaluate(el=>[getComputedStyle(el).display,getComputedStyle(el).flexWrap,el.scrollWidth-el.clientWidth])
    assert.deepEqual(style.slice(0,2),['flex','wrap']);assert(style[2]<=1)
    assert.equal(await choice.inputValue(),'')
    await choice.press('End');await select('每月几号').waitFor()
    assert.equal(await choice.inputValue(),'MONTHLY');assert.equal(await select('每月几号').inputValue(),'16')
    await choice.press('ArrowUp');await select('每周几').waitFor()
    assert.equal(await choice.inputValue(),'WEEKLY');assert.equal(await select('每周几').inputValue(),'3')
    await check('weekly',review);await shot('weekday')
    await select('每周几').selectOption('4')
    await rows.first().click();assert.match(await rows.first().innerText(),/每周四/)
    assert.equal(ops.length,0)
    await save.click();await review.waitFor({state:'detached'})
    assert.equal(ops.length,1)
    const data=own(ops[0],'DATE_ONLY',0,'repeat:WEEKLY:4').data
    assert.equal(data.due_date,tomorrow)
    return {monthly:16,weekly:3,chosen:4,first:data.due_date}
   })
   await run('dates-guard',w,async({p,v,load,board,ops,review})=>{
    await load()
    for(const text of ['没打算排期','明天和周六走访','每周五回顾','明天 09:00 (KST) 开会','明天 09:00 (P S T) 开会','2027-02-30 交接','周五 9:15-10:00 面谈','明天回电\n明天回电']){
     await board.fill(text)
     assert.equal(await option(p).count(),0)
    }
    await board.fill('后天看货')
    await board.evaluate(el=>{
     for(const key of [{isComposing:true},{repeat:true},{keyCode:229}]){
      el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,ctrlKey:true,shiftKey:true,...key}))
     }
    })
    assert.equal(await review.count(),0)
    v.state.day=tomorrow
    await p.clock.setFixedTime(new Date(tomorrow+'T00:01:00+08:00'))
    await option(p).click()
    await p.locator('.daily-board').getByText(/今日安排已变化，请核对日期后重试/).waitFor()
    assert.equal(ops.length,0);assert.equal(await review.count(),0)
    return {blocked:12}
   })
  }
  for(const [w,h]of [[320,240],[320,568],[345,667],[360,740],[375,812],[390,844],[414,896],[430,932],[568,320],[600,420],
    [680,460],[740,360],[768,1024],[820,1180],[920,660],[1024,768],[1152,720],[1199,740],[1200,800],[1280,720],
    [1366,768],[1440,900],[1536,864],[1920,1080]]){
   await run('dates-layout',w,async({p,load,board,open,hub,quick,button,review,rows,ops,shot,check,save})=>{
    await load()
    const mixed=[batch,'本周六 核对计划','2027-01-01 23:59 见面','明天整理'+'文'.repeat(235),'待决定','每周一'].join('\n')
    const one='2027-01-02 09:30 拿样'
    for(const text of [one,mixed]){
     await board.fill(text)
     const key=option(p)
     await key.scrollIntoViewIfNeeded()
     const box=await key.evaluate(el=>{
      const b=el.getBoundingClientRect(),r=el.closest('form')
      const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)
      return {hit:hit?.closest('button')===el,h:b.height,overflow:r.scrollWidth-r.clientWidth}
     })
     assert(box.hit&&box.h>=44&&box.overflow<=1,JSON.stringify(box))
    }
    await board.fill('');await open()
    const modal=p.getByRole('dialog',{name:'快速记录',exact:true})
    await quick.fill(one);await check('scalar',modal)
    await quick.fill(mixed);await check('all',modal)
    await option(hub).click();await review.waitFor()
    assert.equal(await rows.count(),8)
    await check('eight',review)
    assert.deepEqual(await target(save),{clear:true,full:true})
    await rows.nth(4).click()
    await review.getByLabel('日期',{exact:true}).scrollIntoViewIfNeeded()
    await check('manual',review)
    assert.deepEqual(await target(save),{clear:true,full:true})
    if(h>=568)await shot('year')
    await review.getByLabel('事项类型',{exact:true}).selectOption('NOTE')
    assert.equal(await rows.nth(4).locator('time').count(),0)
    await check('changed',review)
    await p.keyboard.press('Escape');await review.waitFor({state:'detached'})
    await button('返回原稿',hub).click();await button('放弃整理').click()
    await quick.waitFor()
    assert.equal(await quick.inputValue(),mixed)
    assert.equal(ops.length,0)
    return {board:2,footer:2}
   },h)
  }
  console.log(JSON.stringify(results()))
 }finally{await app.stop()}
}
main().catch(e=>{console.error(e.stack.slice(0,1040));process.exitCode=1})
