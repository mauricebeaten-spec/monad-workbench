'use strict'
// Intercept static code on the synthetic origin. Never contact or launch a real station.
const {start}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const hold=()=>{let release;const promise=new Promise(r=>release=r);return {release,promise}}
async function until(ok,stage='state',ms=6000){
 const end=Date.now()+ms
 while(Date.now()<end){if(await ok())return;await wait(20)}
 throw Error('timed out: '+stage)
}
const action=(p,name)=>p.getByRole('button',{name,exact:true})
const main=async()=>{
 const app=await start(),metrics=[],bad=[]
 async function run(width,label,trial){
  const scene=await app.scene(width,width<600?844:900)
  const {state,page:p,operations}=scene
  const requests=[]
  let intercept
  state.override=async ctx=>{
    const {key,reply,req}=ctx
    requests.push([req.method(),key])
    if(intercept&&await intercept(ctx))return true
    if(key==='/api/v1/me'){await reply({access:'profile-spaces-v1',profile:state.user,spaces:state.spaces});return true}
    if(key==='/api/v1/notes/recent'){await reply({items:[]});return true}
    return false
  }
  try{
   await trial({...scene,p,requests,configure:f=>intercept=f,ops:operations})
   assert.deepEqual([scene.unexpected,scene.external,scene.errors],[[],[],[]])
   metrics.push({label,width,requests:requests.length,writes:operations.length})
  }catch(e){
   bad.push({width,label,ops:operations.length,error:e.message.slice(0,145)})
  }finally{await scene.close()}
 }
 try{
 for(const width of [1440,390]){
  for(const kind of ['cold-retry','close-before-arrival','expire-in-flight','page-hidden']){
   await run(width,'inspector-'+kind,async({p,state,load,requests,ops})=>{
    const gate=hold()
    let count=0
    const urls=[]
    state.watch=structuredClone(state.watch)
    for(const w of state.watch.watches){
      // Only the factory starts offline here. A legacy growth row is tested separately below.
      if(w.id==='commerce')w.growth={domestic:'online',overseas:'online'}
      w.validForMs=kind==='expire-in-flight'?2000:7999
      w.reasons=['合成监工核对']
    }
    const modal=p.locator('dialog.umi-drawer'),strip=p.locator('.umi-watch-strip')
    const open=modal.locator('.umi-watch-open')
    await p.route('**/assets/desk-sections-*.js*',async r=>{
      urls.push(r.request().url().split('#')[0]); count++
      if(count===1){
        if(kind==='cold-retry')return r.abort()
        await gate.promise
      }
      return r.fallback()
    })
    try{
      await load()
      const quick=p.locator('.dt-quick textarea')
      await quick.fill('保留输入')
      assert.equal(count,0)
      await strip.click()
      await until(()=>count>0,'fetch inspector')
      await modal.getByText('合成监工核对',{exact:true}).first().waitFor()
      assert.equal(await open.count(),0)
      const close=action(p,'关闭抽屉')
      if(kind==='cold-retry'){
        const reload=action(p,'重新加载监工详情')
        await reload.waitFor()
        assert.equal(count,1)
        await reload.click()
        await modal.locator('.umi-watch-detail').waitFor()
        assert.equal(count,2)
        assert.equal(new Set(urls).size,1)
        assert.equal(await modal.locator('.umi-fleet-metrics>div').count(),9)
      }else if(kind==='close-before-arrival'){
        await close.click()
        gate.release()
        await until(()=>strip.evaluate(el=>document.activeElement===el),'restore')
        await wait(220)
        assert.equal(await modal.count(),0)
        await strip.click()
        await modal.locator('.umi-watch-detail').waitFor()
        assert.equal(count,1)
      }else if(kind==='expire-in-flight'){
        await until(async()=>!(await modal.innerText()).includes('合成监工核对'),'expired data')
        assert.equal(await open.count(),0)
        gate.release()
        await modal.locator('.umi-watch-detail').waitFor()
        assert.equal((await modal.innerText()).includes('合成监工核对'),false)
        assert.match(await modal.locator('.umi-watch-verdict h3').innerText(),/外部提醒通道/)
        assert.equal(await open.count(),1)
        assert.equal(await open.isEnabled(),false)
      }else{
        await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})))
        await until(async()=>(await modal.innerText()).includes('正在重新核对监工状态'),'suspended view')
        gate.release()
        await wait(280)
        assert.equal((await modal.innerText()).includes('合成监工核对'),false)
        assert.equal(await open.count(),0)
      }
      await close.click()
      assert.equal(await quick.inputValue(),'保留输入')
      assert.ok(!requests.some(r=>/stations|launch|csrf|usage/.test(r[1])))
      assert.equal(ops.length,0)
    }finally{gate.release()}
   })
  }
 }
 const poll=p=>p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
 for(const width of [1440,390]){
  await run(width,'legacy-growth-receipt',async({p,state,load,ops,requests})=>{
   state.watch=structuredClone(state.watch)
   const work=state.watch.watches.find(w=>w.id==='work')
   work.reachability='unverified'
   await load()
   const strip=p.locator('.umi-watch-strip')
   await until(async()=>(await strip.innerText()).includes('服务待核'),'unverified summary')
   await strip.click()
   await p.locator('.umi-watch-detail').waitFor()
   assert.match(await p.locator('.umi-watch-verdict h3').innerText(),/业务协同通道/)
   assert.doesNotMatch(await p.locator('.umi-watch-verdict').innerText(),/正常运行|已就绪/)
   assert.ok(!requests.some(r=>/stations|launch|csrf|usage/.test(r[1])))
   assert.equal(ops.length,0)
  })
  await run(width,'keep-choice',async({p,state,load,ops,requests})=>{
   const all=structuredClone(state.watch.watches)
   const absent=all.filter(w=>w.id!=='ops')
   const tabs=p.locator('.umi-watch-switch button')
   const current=p.locator('.umi-watch-switch button[aria-pressed=true]')
   state.watch={enabled:true,watches:all}
   await load()
   await p.locator('.umi-watch-strip').click()
   await tabs.nth(2).click()
   assert.match(await current.innerText(),/核验/)
   const replace=async rows=>{
    state.watch.watches=rows
    await poll(p)
    await until(async()=>await tabs.count()===rows.length,'watch count')
   }
   await replace(absent)
   assert.equal(await current.count(),0,'unexpected station switch')
   assert.equal(await p.locator('.umi-watch-open').count(),0)
   assert.match(await p.locator('.umi-watch-detail').innerText(),/执行核验通道.*暂缺/)
   await replace(all)
   assert.match(await current.innerText(),/核验/)
   await replace(absent)
   await tabs.nth(1).click()
   await replace(all)
   assert.match(await current.innerText(),/协同/)
   assert.equal(ops.length,0)
   assert.ok(!requests.some(r=>r[1].includes('/stations/')))
  })
  await run(width,'disable-inspector',async({p,state,load,ops,configure,requests})=>{
   const home={focus:0,personalToday:0,preferences:{minutes:15,risk:'low',version:1},layers:[],due:[],budget:null,trend:[],contacts:0,contactDue:0}
   const flags={watchdog:true,inbox:true,brief:true,redTeam:false,personas:false}
   const preview={heading:'演示',lines:['合成'],name:'synthetic.md',body:'合成监工统计'}
   const data={date:state.day,settings:{low:false,flags,persona:'steward'},watches:state.watch.watches,tasks:[],
    personas:{steward:'个人管家'},briefs:{morning:preview,evening:preview},context:{},c03:home}
   configure(async({key,reply})=>{if(key!=='/api/umi/state')return false;await reply(data);return true})
   await load()
   await p.locator('.umi-watch-strip').click()
   await action(p,'打开 Umi 总控台').click()
   const rows=p.locator('.umi-fleet-rows')
   await rows.locator('button').nth(3).click()
   const modal=p.locator('dialog.umi-drawer')
   await modal.locator('.umi-watch-open').waitFor()
   flags.watchdog=false;await poll(p)
   await until(async()=>await rows.count()===0,'disabled flag')
   assert.equal(await modal.count(),0,'old drawer after disabling watchdog')
   flags.watchdog=true;await poll(p)
   await rows.waitFor()
   assert.equal(await modal.count(),0)
   assert.ok(!requests.some(r=>r[1].includes('/stations/')))
   assert.equal(ops.length,0)
  })
 }
 for(const where of ['lookup','csrf']){
  await run(390,'suspend-before-'+where,async({p,load,ops,requests,configure})=>{
   const url='/api/umi/stations/commerce',token='/api/v1/csrf'
   configure(async({key,reply})=>{
    if(key!==url&&!key.includes('/desktop/'))return false
    await reply(key===url?{availability:'online',url:'http://127.0.0.1:3144/growth',key:'2'}:{opened:true})
    return true
   })
   await load()
   await p.evaluate(path=>{
    const json=Response.prototype.json
    Response.prototype.json=async function(){
     const data=await json.call(this)
     if(this.url&&new URL(this.url).pathname===path){
      window.suspended=true
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))
     }
     return data
    }
   },where==='csrf'?token:url)
   await p.locator('.umi-watch-strip').click()
   await p.locator('.umi-watch-switch button').nth(1).click()
   await p.locator('.umi-watch-open').click()
   await until(()=>p.evaluate(()=>window.suspended),'suspension')
   await wait(250)
   assert.equal(ops.length,0,'continued from suspended page')
   if(where==='lookup')assert.ok(!requests.some(r=>r[1]===token))
  })
 }
 const visibility=(p,show)=>p.evaluate(type=>window.dispatchEvent(new PageTransitionEvent(type,{persisted:true})),show?'pageshow':'pagehide')
 for(const width of [1440,390]){
  for(const at of ['before','during','after'])for(const confirmed of [true,false]){
   await run(width,'native-receipt-'+at+'-'+(confirmed?'confirmed':'uncertain'),async({p,load,ops,configure})=>{
    const gate=hold()
    configure(async({key,reply})=>{
     if(key.startsWith('/api/umi/task-source/')){
      await reply({key:'4',availability:'auth',url:'http://127.0.0.1:3214/'})
      return true
     }
     if(key.startsWith('/api/umi/desktop/task-source/')){
      await gate.promise
      await reply({opened:confirmed})
      return true
     }
     return false
    })
    await load()
    await p.getByRole('button',{name:/^跨台 /}).click()
    const row=p.locator('.umi-task').first(),status=p.locator('.umi-task-groups [role=status]')
    const guide=p.locator('.umi-source-guide')
    try{
     await row.click()
     await until(()=>ops.length===1,'sent')
     if(at!=='before'){
      await visibility(p,false)
      await wait(75)
      if(at==='after'){
       await visibility(p,true);await wait(75)
       assert.equal(await row.isDisabled(),true,'must not forget pending source launch')
       assert.match((await status.allInnerTexts()).join(''),/请求已提交/)
       await row.evaluate(e=>e.click())
       assert.equal(ops.length,1)
      }
     }
    }finally{gate.release()}
    await until(async()=>await row.isEnabled(),'settled')
    if(at==='during'){
     assert.equal(await guide.count(),0)
     await visibility(p,true)
    }else{
     if(!confirmed)await guide.filter({hasText:'未确认接收'}).waitFor()
     if(at==='before'){
      await visibility(p,false);await wait(85);await visibility(p,true)
     }
    }
    assert.match((await status.allInnerTexts()).join(''),confirmed?/已接收打开请求/:/未确认接收/)
    assert.equal(ops.length,1)
   })
  }
 }
 }finally{await app.stop()}
 console.log(JSON.stringify({engine:app.version,passed:metrics.length,metrics,bad}))
 if(bad.length)process.exitCode=1
}
main().catch(e=>{console.error(String(e.stack).slice(0,355));process.exitCode=1})
