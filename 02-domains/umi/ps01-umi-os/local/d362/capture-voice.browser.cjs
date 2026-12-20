'use strict'
const {harness,receipt,until,sleep,latch}=require('./capture.browser.cjs')
const {start,user,spaces,uid,day}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
// Use a synthetic oscillator wired to a private MediaStream. No device or system output.
function fakeInput(){
 const devices=new EventTarget(),Audio=AudioContext
 window.audioStarted=0
 window.AudioContext=class extends Audio{
  resume(){return window.stall?new Promise(()=>{}):super.resume()}
  createBufferSource(){
    const src=super.createBufferSource(),connect=src.connect.bind(src)
    src.connect=()=>connect(this.createMediaStreamDestination())
    const play=src.start.bind(src)
    src.start=(...args)=>{window.audioStarted++;return play(...args)}
    return src
  }
 }
 window.tracks=[]
 window.micRequests=0
 devices.enumerateDevices=async()=>[]
 devices.getUserMedia=async()=>{
   window.micRequests++
   if(window.missing)throw new DOMException('device','NotFoundError')
   const ac=new Audio()
   const dst=ac.createMediaStreamDestination(),osc=ac.createOscillator()
   osc.connect(dst);osc.start();await ac.resume()
   window.tracks.push(...dst.stream.getTracks())
   if(window.delayMic)await new Promise(r=>window.allowMic=r)
   return dst.stream
 }
 Object.defineProperty(navigator,'mediaDevices',{value:devices})
}
async function main(){
 const app=await start()
 try{
  const {run,results}=harness(app,process.argv[2])
  const setup=async({v,p,load,open,quick,board},global=true)=>{
   await v.context.addInitScript(fakeInput)
   await load();if(global)await open()
   const holder=p.locator(global?'.capture-hub':'.daily-board')
   const field=global?quick:board
   await field.fill('原来的键入内容')
   const mic=holder.locator('.dt-mic'),listening=holder.locator('.dt-mic-level')
   const synthetic=()=>p.evaluate(()=>window.tracks.length)
   const stopped=()=>p.evaluate(()=>window.tracks.length>0&&window.tracks.every(t=>t.readyState==='ended'))
   const heard=async()=>{await listening.waitFor();await sleep(850)}
   const begin=async()=>{await mic.press('Space');await heard()}
   const hold=async()=>{
    await mic.scrollIntoViewIfNeeded()
    const {x,y,height,width}=await mic.boundingBox()
    await p.mouse.move(x+width/2,y+height/2)
    await p.mouse.down()
   }
   return {holder,field,mic,listening,synthetic,stopped,begin,hold,heard}
  }
  for(const w of [1440,390]){
   await run('voice-preview',w,async ctx=>{
    const {p,prompt,accept,button,ops,shot,check,override,review,save}=ctx
    const {field,mic,hold,heard,begin,stopped}=await setup(ctx)
    await hold();await heard();await p.mouse.up();await prompt.waitFor()
    await check('voice prompt',prompt);await shot('clip')
    assert(await stopped());assert.equal(ops.length,0)
    const previous=await field.inputValue()
    assert(await prompt.locator('h2').evaluate(n=>document.activeElement===n))
    await p.keyboard.press('Enter');await p.keyboard.press('Space')
    assert.equal(await p.evaluate(()=>window.audioStarted),0)
    assert.equal(await prompt.count(),1)
    assert.equal(ops.length,0)
    await button('本机试听',prompt).click();await button('停止试听',prompt).waitFor()
    await until(()=>p.evaluate(()=>window.audioStarted===1),'audition began')
    await button('停止试听',prompt).click()
    assert.equal(ops.length,0)
    await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    assert.equal(await field.inputValue(),previous)
    await until(()=>field.evaluate(el=>el===document.activeElement||document.activeElement?.classList.contains('dt-mic')),'focus after cancel')
    await begin();await button('停止录音').click();await prompt.waitFor()
    assert.equal(ops.length,0)
    override(async({req,key,reply})=>{
     if(!key.endsWith('/ai-voice-triage'))return false
     const data=req.postDataJSON();assert.equal(data.consent,true);assert.equal(data.format,'wav')
     assert.equal(Buffer.from(data.audio,'base64').subarray(0,4).toString(),'RIFF')
     assert(!data.text)
     await reply({transcript:'合成转写文字',items:[{title:'合成转写文字',kind:'TASK',workspace_id:spaces[1].id}]})
     return true
    })
    await accept.click();await review.waitFor()
    assert.equal(ops.length,1);assert.equal(await field.inputValue(),previous)
    await save.click();await review.waitFor({state:'detached'})
    assert.equal(ops.length,2);assert.equal(await field.inputValue(),previous);assert(await stopped())
    assert.equal(JSON.parse(ops[1].body).title,'合成转写文字')
    return {tracks:await p.evaluate(()=>window.tracks.length),userConfirmed:1}
   })
   for(const stage of ['live','prompt']){
    await run('voice-revoke-'+stage,w,async ctx=>{
     const {p,v,ops,prompt,hub,board,open,quick}=ctx
     const {begin,mic,stopped}=await setup(ctx)
     await begin()
     if(stage==='prompt'){await mic.press('Space');await prompt.waitFor()}
     v.state.spaces=spaces.map((s,i)=>i?s:{...s,auth_epoch:s.auth_epoch+1})
     await p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
     await hub.waitFor({state:'detached'});await prompt.waitFor({state:'detached'})
     await until(stopped,'audio closed when access rotates')
     await board.waitFor();await open()
     assert.equal(await quick.inputValue(),'')
     assert.equal(await prompt.count(),0);assert.equal(ops.length,0)
     return {revoked:stage,tracks:1}
    })
   }
   await run('voice-short-hold',w,async ctx=>{
    const {p,prompt,ops}=ctx
    const {hold,listening,stopped,field}=await setup(ctx)
    await p.evaluate(()=>{
     window.holdTimes=[]
     for(const name of ['pointerdown','pointerup'])addEventListener(name,e=>window.holdTimes.push(e.timeStamp),{capture:true,once:true})
    })
    await hold();await listening.waitFor()
    await sleep(535);await p.mouse.up()
    const elapsed=await p.evaluate(()=>window.holdTimes[1]-window.holdTimes[0])
    assert(elapsed>=500,'the synthetic clip should have enough samples')
    assert(elapsed<800,'release under 800ms')
    await until(stopped,'short recording released')
    await prompt.waitFor()
    assert.equal(await field.inputValue(),'原来的键入内容')
    assert.equal(ops.length,0)
    await p.keyboard.press('Escape');await prompt.waitFor({state:'detached'})
    return {elapsed,tracks:1}
   })
   await run('voice-cancel',w,async ctx=>{
    const {p,v,ops,prompt,open}=ctx
    const {field,mic,listening,begin,hold,heard,stopped}=await setup(ctx,false)
    const ended=async()=>{await until(stopped,'all tracks released');await listening.waitFor({state:'hidden'})}
    await p.evaluate(()=>window.delayMic=true)
    await hold();await until(()=>p.evaluate(()=>!!window.allowMic),'permission pending');await p.mouse.up()
    await p.evaluate(()=>{window.delayMic=false;window.allowMic()});await ended()
    await hold();await listening.waitFor();await p.mouse.move(1,1);await p.mouse.up();await ended()
    await hold();await listening.waitFor()
    await mic.evaluate(el=>el.dispatchEvent(new PointerEvent('pointercancel',{pointerId:1,bubbles:true,isPrimary:true})))
    await p.mouse.up();await ended()
    await hold();await listening.waitFor()
    await mic.evaluate(el=>el.releasePointerCapture(1));await p.mouse.move(5,20);await p.mouse.up();await ended()
    await begin();await p.keyboard.press('Escape');await ended()
    await begin();await p.evaluate(()=>window.dispatchEvent(new Event('blur')));await ended()
    await begin()
    // A hidden document cannot also report visibilityState=visible: that would
    // start a foreground refresh while testing cancellation. Exercise both transitions.
    const pending=latch()
    let refreshes=0
    ctx.override(async({key})=>{
     if(key==='/api/v1/daily-today'){refreshes++;await pending.wait}
     return false
    })
    const asked=await p.evaluate(()=>window.micRequests)
    try{
     await p.evaluate(()=>{
      Object.defineProperties(document,{
       hidden:{configurable:true,value:true},visibilityState:{configurable:true,value:'hidden'}
      })
      document.dispatchEvent(new Event('visibilitychange'))
     })
     await ended()
     assert.equal(refreshes,0)
     await p.evaluate(()=>{
      delete document.hidden;delete document.visibilityState
      document.dispatchEvent(new Event('visibilitychange'))
     })
     await until(async()=>refreshes>0&&await mic.isDisabled(),'voice blocked during foreground check')
     await mic.press('Space')
     assert.equal(await p.evaluate(()=>window.micRequests),asked)
     assert(await stopped())
     assert.equal(await listening.count(),0)
    }finally{pending.release()}
    await until(()=>mic.isEnabled(),'microphone after foreground check')
    ctx.override(null)
    assert.equal(await p.evaluate(()=>window.micRequests),asked)
    assert.equal(await prompt.count(),0);assert.equal(ops.length,0)
    await begin();await p.evaluate(()=>window.tracks.at(-1).dispatchEvent(new Event('ended')));await ended()
    await begin();await open();await ended()
    assert.equal(await prompt.count(),0);assert.equal(ops.length,0)
    assert.equal(await field.inputValue(),'原来的键入内容')
    return {tracks:await p.evaluate(()=>window.tracks.length)}
   })
  }
  await run('voice-permission',390,async ctx=>{
   const {p,v,prompt,ops}=ctx
   await v.context.addInitScript(()=>{localStorage.setItem('mwb-today-microphone','fixture');window.missing=true})
   const {mic,stopped,field}=await setup(ctx)
   await mic.press('Space');await p.getByText(/已选麦克风不可用/).waitFor()
   assert.equal(await p.evaluate(()=>window.micRequests),1);assert.equal(await p.evaluate(()=>window.tracks.length),0)
   await p.evaluate(()=>{window.missing=false;window.stall=true})
   await mic.press('Space');await until(()=>p.evaluate(()=>window.tracks.length===1),'stalled audio')
   await p.getByText(/录音已中断/).waitFor({timeout:14500})
   assert(await stopped());assert.equal(ops.length,0);assert.equal(await prompt.count(),0)
   assert.equal(await field.inputValue(),'原来的键入内容')
   return {stalled:true,requests:2,tracks:1}
  })
  await run('voice-limit',1440,async ctx=>{
   const {p,ops,prompt,button,shot}=ctx
   const {begin,stopped,field}=await setup(ctx,false)
   await begin()
   await prompt.waitFor({timeout:51000})
   assert(await stopped());assert.equal(ops.length,0);await shot('limit')
   const duration=Number((await prompt.locator('.cap-duration').innerText()).match(/\d+/)[0])
   assert(duration>=40&&duration<=45)
   await button('丢弃录音',prompt).click();assert.equal(await field.inputValue(),'原来的键入内容')
   return {duration,tracks:1}
  })
  console.log(JSON.stringify(results()))
 }finally{await app.stop()}
}
main().catch(e=>{console.error(e.stack.slice(0,890));process.exitCode=1})
