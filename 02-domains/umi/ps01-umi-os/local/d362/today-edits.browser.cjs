'use strict'
// Synthetic navigation, draft retention, receipt validation and late denials.
const {start,day,dates,user,spaces,uid}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const hold=()=>{let release;const promise=new Promise(r=>release=r);return {release,promise}}
async function until(ok,stage='state',ms=6000){
 const end=Date.now()+ms
 while(Date.now()<end){if(await ok())return;await wait(20)}
 throw Error('timed out: '+stage)
}
const ready=(p)=>p.locator('.dt-tasks .dt-task-defer button').first().isEnabled()
const high=state=>{
 const original=state.overview
 let rotate=false
 function data(){
   const view=original(),rows=view.today_tasks,early=view.overdue_tasks
   const today=Array.from({length:500},(_,i)=>i===0?rows[0]:({...rows[i%5+1],id:uid(5000+i),timed_hm:i<62?'14:30':null,
       title:'核对第 '+(i+1)+' 批样品'}))
   const overdue=Array.from({length:200},(_,i)=>({...early[i%2],id:uid(9000+i),title:'检查第 '+(i+1)+' 张交接单'}))
   const projects=Array.from({length:70},(_,i)=>({...view.active_projects[i%3],id:uid(9500+i),title:'第 '+(i+1)+' 组资料'}))
   if(rotate)projects.push(projects.shift())
   return {...view,today_tasks:today,overdue_tasks:overdue,active_projects:projects}
 }
 state.overview=data
 return ()=>{rotate=true}
}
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
 const row=(p,n)=>p.locator('[data-project="'+uid(9500+n)+'"]')
 const writeTitle=(p,n)=>row(p,n).locator('.flow-split input')
 const writeStep=(p,n)=>row(p,n).locator('.dt-inline input:not([type="checkbox"])')
 const toggle=(p,n)=>row(p,n).locator('.dt-inline input[type="checkbox"]')
 const reads=r=>r.filter(a=>a[1]==='/api/v1/daily-today').length
 const fresh=async(p,r)=>{
    const before=reads(r)
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await until(async()=>reads(r)>before&&await ready(p),'fresh')
 }
 const openSplit=(p,n)=>row(p,n).getByRole('button',{name:/拆待办/})
 const createSplit=(p,n)=>row(p,n).getByRole('button',{name:'创建待办'})
 const opened=(p,n)=>row(p,n).locator('.dt-add-handoff')
 const issue=p=>p.locator('.daily-board .dt-error').first()
 const change=async(p,space)=>{
  await p.locator('.scope-switch select').selectOption(space)
  await until(async()=>await p.locator('.dt-tasks').count()&&await ready(p),'scope')
 }
 const wrongTask=async({key,req,reply,route},alter)=>{
   if(!key.endsWith('/actions')||req.method()!=='POST')return false
   const {title,content,visibility,data}=req.postDataJSON()
   const task={id:uid(610),workspace_id:key.split('/')[4],created_by:user.id,record_kind:'TASK',row_version:1,title,content,visibility,data}
   if(alter(task)===false)await route.fulfill({json:task})
   else await reply(task)
   return true
 }
 for(const w of [1440,390]){
  await run(w,'split-after-move',async({p,load,state,ops,requests})=>{
   high(state);await load()
   const orig=state.overview
   await openSplit(p,0).click()
   await writeTitle(p,0).fill('拆分进展')
   state.overview=()=>{
    const v=orig()
    v.stagnant_projects.unshift(v.active_projects.shift())
    return v
   }
   await fresh(p,requests)
   assert.equal(await writeTitle(p,0).count(),1,'lost task draft after project move')
   assert.equal(await writeTitle(p,0).inputValue(),'拆分进展')
   assert.equal(ops.length,0)
  })
  await run(w,'split-wait-for-refresh',async({p,load,state,requests,ops,configure})=>{
   high(state);await load()
   const orig=state.overview,delay=hold()
   let count=0
   await openSplit(p,0).click()
   await writeTitle(p,0).fill('保留在原空间')
   state.overview=()=>{const v=orig();v.active_projects[0].workspace_id=spaces[1].id;return v}
   configure(async({key,reply})=>{
    if(key!=='/api/v1/daily-today')return false
    count++
    await delay.promise
    await reply(state.overview())
    return true
   })
   try{
    await p.evaluate(()=>dispatchEvent(new Event('focus')))
    await until(()=>count>0,'gate')
    await wait(150)
    const before=await createSplit(p,0).isDisabled()
    const original=await row(p,0).innerText()
    await createSplit(p,0).evaluate(el=>el.click())
    await wait(170)
    const pending=ops.length
    delay.release()
    await until(async()=>await row(p,0).count()&&(await row(p,0).innerText()).includes('专业事务'),'updated space')
    assert.equal(await writeTitle(p,0).count(),0,'new scope')
    assert(original.includes('核心工作'),'old project only')
    assert.equal(pending,0,'write before confirmed refresh')
    assert(before,'enabled during refresh')
    assert.equal(ops.length,0)
   }finally{delay.release()}
  })
  await run(w,'split-same-id-other-space',async({p,load,state,requests,ops})=>{
   high(state);await load()
   const orig=state.overview
   await openSplit(p,0).click()
   await writeTitle(p,0).fill('不得带入新空间')
   state.overview=()=>{const v=orig();v.active_projects[0].workspace_id=spaces[1].id;return v}
   await fresh(p,requests)
   assert((await row(p,0).innerText()).includes('专业事务'),'different space rendered')
   assert.equal(await writeTitle(p,0).count(),0,'draft in another space')
   assert.equal(ops.length,0)
  })
  await run(w,'split-mixed-receipts',async({p,load,state,configure,ops,requests})=>{
   high(state);await load()
   await openSplit(p,0).click()
   await writeTitle(p,0).fill('核对打样清单')
   const orig=state.overview
   configure(ctx=>wrongTask(ctx,t=>{
    if(ops.length===1)t.workspace_id=spaces[1].id
    if(ops.length===2)t.data.project_id=uid(9501)
    if(ops.length===3)return false
    if(ops.length===4)t.data.due_date=dates(day,1)
   }))
   for(let i=1;i<=4;i++){
    await createSplit(p,0).click()
    await until(async()=>ops.length===i&&(!await writeTitle(p,0).count()||await createSplit(p,0).isEnabled()),'reply '+i)
    assert.equal(await writeTitle(p,0).count(),1,'lost draft on mixed result '+i)
    assert.equal(await writeTitle(p,0).inputValue(),'核对打样清单')
    if(i===1){
     state.overview=()=>{const v=orig();v.stagnant_projects.unshift(v.active_projects.shift());return v}
     await fresh(p,requests)
    }
   }
   await createSplit(p,0).click()
   await until(async()=>await writeTitle(p,0).count()===0,'final receipt')
   assert.equal(ops.length,5)
   assert.ok(ops[0].key)
   assert.equal(new Set(ops.map(r=>r.key)).size,1)
   assert.equal(new Set(ops.map(r=>r.body)).size,1)
   assert.equal(JSON.parse(ops[0].body).data.project_id,uid(9500))
  })
  await run(w,'same-actor-return',async({p,load,state,ops})=>{
   high(state);await load()
   await openSplit(p,0).click()
   await writeTitle(p,0).fill('仅限当前查看范围')
   await opened(p,0).click()
   await writeStep(p,0).fill('原项目进展')
   await toggle(p,0).check()
   await p.locator('.dt-next-day .dt-preview-add').click()
   const title=p.locator('.dt-preview-title input')
   await title.fill('待汇报')
   await change(p,spaces[0].id)
   assert.equal(await writeTitle(p,0).count(),0)
   assert.equal(await writeStep(p,0).count(),0)
   assert.equal(await title.count(),0)
   await change(p,'')
   assert.equal(await writeTitle(p,0).count(),1,'draft on return to same scope')
   assert.equal(await writeTitle(p,0).inputValue(),'仅限当前查看范围')
   assert.equal(await writeStep(p,0).inputValue(),'原项目进展')
   assert.equal(await toggle(p,0).isChecked(),true)
   assert.equal(await title.inputValue(),'待汇报')
   assert.equal(ops.length,0)
  })
  await run(w,'late-current-record',async({p,load,state,ops,configure})=>{
   await load()
   const t=p.locator('.dt-preview-title input')
   await p.locator('.dt-next-day .dt-preview-add').click()
   await t.fill('重试前时间已变化')
   configure(async ctx=>{
    if(ctx.key.endsWith('/actions')&&ops.length===1){await ctx.route.abort('failed');return true}
    return wrongTask(ctx,task=>{task.row_version=2;task.data.due_date=dates(day,2)})
   })
   const save=p.locator('.dt-preview-form button[type=submit]')
   await save.click()
   await issue(p).waitFor()
   await save.click()
   await until(async()=>ops.length===2&&(!await t.count()||await save.isEnabled()),'second reply')
   assert.equal(await t.count(),1,'false confirmation of outdated date')
   assert.equal(await t.inputValue(),'重试前时间已变化')
   assert.ok(ops[0].key)
   assert.equal(ops[0].key,ops[1].key)
   assert.equal(await p.getByText(/已将「重试前时间已变化」安排/).count(),0)
  })
 }
 for(const width of [1440,390]){
  for(const result of ['saved','failed','denied','renewed']){
   await run(width,'save-scope-'+result,async({p,state,ops,load,configure,requests})=>{
    high(state);await load()
    const pending=hold()
    let answered=false
    await openSplit(p,0).click()
    await writeTitle(p,0).fill('切换空间前拆分')
    configure(async ctx=>{
      if(ctx.key.endsWith('/transition')){await ctx.reply({id:uid(101)});return true}
      if(ctx.req.method()!=='POST'||!ctx.key.endsWith('/actions'))return false
      await pending.promise
      if(result==='failed')await ctx.route.abort('failed')
      else if(result==='saved')await wrongTask(ctx,()=>{})
      else await ctx.reply({error:'FORBIDDEN'},403)
      answered=true
      return true
    })
    try{
     await createSplit(p,0).click()
     await until(()=>ops.length===1,'dispatched')
     await change(p,spaces[0].id)
     assert.equal(await writeTitle(p,0).count(),0,'draft appeared in different scope')
     if(result==='renewed'){
      state.spaces=state.spaces.map(s=>({...s,auth_epoch:s.auth_epoch+1}))
      await fresh(p,requests)
     }
     await change(p,'')
     if(result==='renewed'){
      assert.equal(await writeTitle(p,0).count(),0,'old epoch draft')
      await openSplit(p,0).click()
      await writeTitle(p,0).fill('新授权下的草稿')
     }else{
      assert.equal(await writeTitle(p,0).inputValue(),'切换空间前拆分')
      assert.equal(await createSplit(p,0).isDisabled(),true,'duplicate in flight')
     }
     if(result==='denied')await p.locator('.dt-tasks .dt-check').first().click()
     pending.release()
     await until(()=>answered,'late reply')
     await wait(280)
     if(result==='denied'){
       const denied=await p.getByText(/未能核实访问权限/).isVisible()
       await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
       await wait(200)
       assert.equal(ops.length,1,'denial after navigation did not stop queued operation')
       assert.ok(denied,'denial after navigation was silent')
     }
     if(result==='saved')assert.equal(await writeTitle(p,0).count(),0)
     if(result==='failed'){
       assert.equal(await writeTitle(p,0).inputValue(),'切换空间前拆分')
       assert.equal(await createSplit(p,0).isEnabled(),true)
       assert.ok(await p.getByText(/先前空间的保存结果未确认/).isVisible())
     }
     if(result==='renewed'){
       assert.equal(await writeTitle(p,0).inputValue(),'新授权下的草稿')
       assert.ok(await ready(p))
     }
     assert.equal(ops.length,1)
    }finally{pending.release()}
   })
  }
 }
 for(const width of [1440,390])for(const path of ['/api/v1/daily-today','/api/v1/notes','/transition','/handoffs','/actions']){
  await run(width,'403-without-body-'+path,async({p,ops,load,configure})=>{
   await load()
   await p.evaluate(end=>{
    const real=window.fetch
    window.fetch=async function(input,options){
     const req=new Request(input,options),url=new URL(req.url).pathname
     if((end==='/actions'?req.method==='POST':true)&&url.endsWith(end)){
      window.refusals=(window.refusals||0)+1
      return new Response(new ReadableStream({}),{status:403,headers:{'content-type':'application/json','x-mwb-release-access':'daily-core'}})
     }
     return real(input,options)
    }
   },path)
   configure(async({key,reply})=>{
    if(!key.endsWith('/transition'))return false
    await reply({id:uid(101)})
    return true
   })
   const click=p.locator('.dt-tasks .dt-check').first()
   if(path==='/handoffs'){
    await p.locator('.dt-projects .dt-add-handoff').first().click()
    await p.locator('.dt-inline>input').fill('权限拒绝')
   }
   if(path==='/actions'){
    await p.locator('.dt-next-day .dt-preview-add').click()
    await p.locator('.dt-preview-title input').fill('权限拒绝')
   }
   await click.click()
   if(path==='/handoffs')await p.locator('.dt-inline button[type=submit]').click()
   if(path==='/actions')await p.locator('.dt-preview-form button[type=submit]').click()
   if(path.startsWith('/api/'))await p.locator('.dt-freshness').click()
   await until(()=>p.evaluate(()=>!!window.refusals),'denied')
   const blocked=p.getByText(/未能核实访问权限/)
   await wait(380)
   const stopped=await blocked.isVisible()
   assert.equal(await p.evaluate(()=>window.refusals),1)
   if(path==='/api/v1/notes'||path==='/handoffs')await wait(2500)
   assert.equal(ops.length,0,'queued check reached network')
   assert.ok(stopped,'still interactable after refusing headers')
   assert.equal(await p.locator('.dt-tasks').count(),0)
  })
 }
 for(const width of [1440,390]){
  for(const kind of ['split','preview','overnight']){
   await run(width,'repeat-'+kind,async({p,ops,state,load,configure,requests})=>{
    high(state);await load()
    const title=kind==='preview'?p.locator('.dt-preview-title input'):writeTitle(p,0)
    const save=kind==='preview'?p.locator('.dt-preview-form button[type=submit]'):createSplit(p,0)
    const enter=async()=>{
     if(kind==='preview'){
      await p.locator('.dt-next-day .dt-preview-add').click()
      if(await p.locator('.dt-preview-form select').count())await p.locator('.dt-preview-form select').selectOption(spaces[0].id)
     }else await openSplit(p,0).click()
     await title.fill('核对打样清单')
    }
    configure(async ctx=>{
     if(ctx.key.endsWith('/actions')&&ops.length===1){await ctx.route.abort('failed');return true}
     return wrongTask(ctx,()=>{})
    })
    await enter()
    await save.click()
    await issue(p).waitFor()
    assert.equal(ops.length,1)
    if(kind==='overnight'){
      state.day=dates(day,1)
      await p.clock.setFixedTime(new Date(state.day+'T07:00:00+08:00'))
      await fresh(p,requests)
      assert.equal(await title.inputValue(),'核对打样清单')
      await save.click()
      await until(async()=>ops.length>1||await row(p,0).getByText(/上次提交日期/).isVisible(),'response')
      assert.equal(ops.length,1,'automatic retry shifted calendar day')
      assert.equal(await title.inputValue(),'核对打样清单')
      await row(p,0).getByRole('button',{name:'按 '+day+' 重试'}).click()
      await until(async()=>await title.count()===0,'original day confirmation')
      assert.equal(ops.length,2)
      assert.equal(ops[0].body,ops[1].body)
      assert.equal(ops[0].key,ops[1].key)
      assert.equal(JSON.parse(ops[1].body).data.due_date,day)
      return
    }
    await change(p,spaces[0].id)
    await enter()
    await save.click()
    await until(async()=>await title.count()===0,'new view confirmation')
    assert.equal(ops.length,2)
    assert.equal(ops[0].body,ops[1].body)
    assert.equal(ops[0].key,ops[1].key)
    await change(p,'')
    if(await title.count()){
     await title.fill('  核对打样清单  ')
     await save.click()
     await until(async()=>await title.count()===0,'original view confirmation')
    }
    assert.ok(ops[0].key)
    assert.equal(new Set(ops.map(m=>m.key)).size,1,'second key after acknowledgement elsewhere')
    assert.equal(new Set(ops.map(m=>m.body)).size,1)
   })
  }
 }
 for(const width of [1440,390])for(const action of ['focus-read','focus-post','wait-read','wait-patch','follow-read']){
  await run(width,'tool-denied-'+action,async({p,state,ops,load,configure})=>{
   const view=state.overview
   if(action==='follow-read')state.overview=()=>{
     const data=view()
     data.today_tasks[1]={...data.today_tasks[1],state:'WAITING'}
     return data
   }
   await load()
   const t=state.overview().today_tasks[1],path='/api/v1/actions/'+t.id
   configure(async({key,reply,req})=>{
    if(key===path&&req.method()==='GET'){
     await reply({id:t.id,workspace_id:t.workspace_id,title:t.title,content:'',visibility:'OWNER_ONLY',record_kind:'TASK',
       row_version:t.row_version,created_by:user.id,data:{state:t.state}})
     return true
    }
    if(key.endsWith('/transition')){await reply({id:uid(101)});return true}
    return false
   })
   await p.evaluate(({action,path})=>{
    const real=window.fetch
    window.fetch=async function(input,options){
     const r=new Request(input,options),url=new URL(r.url).pathname
     const deny=action==='focus-read'?url==='/api/v1/daily-today':action==='focus-post'?url===path+'/focus':
       url===path&&r.method===(action==='wait-patch'?'PATCH':'GET')
     if(deny){
      window.refusals=(window.refusals||0)+1
      return new Response(new ReadableStream({}),{status:403,headers:{'content-type':'application/json','x-mwb-release-access':'daily-core'}})
     }
     return real(input,options)
    }
   },{action,path})
   const tools=p.locator('[data-task-tools="'+t.id+'"]').first()
   await p.locator('.dt-tasks .dt-check').last().click()
   if(action.startsWith('focus'))await tools.locator('.focus-star').click()
   else if(action==='follow-read')await tools.getByRole('button',{name:'跟进',exact:true}).click()
   else {
    await tools.getByRole('button',{name:'转等待',exact:true}).click()
    await p.getByLabel('等待对象').fill('合成联系人')
    await p.getByRole('button',{name:'确认转等待'}).click()
   }
   await until(()=>p.evaluate(()=>!!window.refusals),'refused')
   await wait(350)
   await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
   await wait(200)
   assert.equal(ops.length,0,'queued check bypassed tool denial')
   assert.equal(await p.evaluate(()=>window.refusals),1)
   assert.ok(await p.getByText(/未能核实访问权限/).isVisible())
  })
 }
 for(const width of [1440,390]){
  for(const reason of ['csrf','stale-wait','offline','busy']){
   await run(width,'task-safe-'+reason,async({p,load,state,ops,configure,requests})=>{
    const view=state.overview
    const target=state.overview().today_tasks[1]
    if(reason==='offline')state.overview=()=>{
      const rows=view();rows.today_tasks[1]={...rows.today_tasks[1],state:'WAITING'}
      return rows
    }
    const path='/api/v1/actions/'+target.id
    const gate=hold()
    let readsBefore=0
    configure(async({key,req,reply})=>{
      if(key===path&&req.method()==='GET'){
        const t=state.overview().today_tasks[1]
        await reply({id:t.id,title:t.title,workspace_id:t.workspace_id,row_version:t.row_version,
        created_by:t.created_by,visibility:'OWNER_ONLY',record_kind:'TASK',content:'',data:{state:t.state,follow_up_date:day}})
        return true
      }
      if(key.endsWith('/transition')||key.endsWith('/focus')||key===path){await reply({id:target.id,data:{state:'READY'}});return true}
      if(reason==='csrf'&&key==='/api/v1/csrf'){await reply({},403);return true}
      if(readsBefore&&key==='/api/v1/daily-today'){
        if(reason==='offline'){await reply({},503);return true}
        if(reason==='busy'){await gate.promise}
      }
      return false
    })
    await load()
    const li=p.locator('li[data-task="'+target.id+'"]').first()
    const tools=li.locator('[data-task-tools]')
    if(reason==='csrf'){
      await tools.locator('.focus-star').click()
      await until(()=>requests.some(a=>a[1]==='/api/v1/csrf'),'csrf')
      await wait(280)
      assert.equal(ops.length,0)
      assert.ok(await p.getByText(/未能核实访问权限/).isVisible())
    }
    if(reason==='stale-wait'){
      await tools.getByRole('button',{name:'转等待',exact:true}).click()
      const who=p.getByLabel('等待对象')
      await who.fill('保留第一版输入')
      state.overview=()=>{const rows=view();rows.today_tasks[1].row_version++;return rows}
      await fresh(p,requests)
      assert.equal(await who.inputValue(),'保留第一版输入')
      const submit=p.getByRole('button',{name:'确认转等待'})
      assert.ok(await submit.isDisabled(),'stale wait still submittable')
      await who.press('Enter')
      await wait(150)
      assert.equal(ops.length,0)
      await p.keyboard.press('Escape')
      await who.waitFor({state:'hidden'})
    }
    if(reason==='offline'){
      await tools.getByRole('button',{name:'跟进',exact:true}).click()
      const field=p.getByLabel('下次跟进日期')
      await field.waitFor()
      readsBefore=reads(requests)
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
      await until(async()=>reads(requests)>readsBefore&&await field.isDisabled(),'offline')
      await p.keyboard.press('Escape')
      await wait(150)
      assert.equal(await p.locator('dialog[open]').count(),0,'offline modal trapped')
      assert.equal(ops.length,0)
    }
    if(reason==='busy'){
      readsBefore=reads(requests)
      try{
        await tools.locator('.focus-star').click()
        await until(()=>reads(requests)>readsBefore,'star dispatch')
        assert.equal(await li.locator('.dt-check').isDisabled(),true,'check while star pending')
        assert.equal(await li.locator('.dt-task-defer button').first().isDisabled(),true,'postpone while star pending')
      }finally{gate.release()}
      await until(()=>ops.length===1,'star completion')
    }
   })
  }
 }
 for(const width of [1440,390]){
  await run(width,'form-ime',async({p,ops,load,state})=>{
   high(state);await load()
   const protect=async (el,nativeForm=true)=>{
    await el.fill('拼音输入中')
    const locked=await el.evaluate(input=>{
     const key=init=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true,...init}))
     return [key({isComposing:true}),key({keyCode:229})]
    })
    if(nativeForm)assert.deepEqual(locked,[false,false])
   }
   await openSplit(p,0).click()
   await protect(writeTitle(p,0),false)
   await opened(p,0).click()
   await protect(writeStep(p,0))
   await p.locator('.dt-next-day .dt-preview-add').click()
   await protect(p.locator('.dt-preview-title input'))
   await p.locator('.dt-tasks').getByRole('button',{name:'转等待',exact:true}).first().click()
   await protect(p.getByLabel('等待对象'))
   await p.keyboard.press('Escape')
   assert.equal(ops.length,0)
  })
 }
 for(const width of [1440,390,320])for(const reason of ['dismiss','failed']){
   await run(width,'follow-'+reason,async({p,load,state,ops,configure})=>{
    const original=state.overview
    state.overview=()=>{
     const view=original()
     view.today_tasks[1]={...view.today_tasks[1],state:'WAITING'}
     return view
    }
    const pending=hold(),scripts=[],heads=[]
    let attempts=0
    await p.route('**/assets/desk-sections-*.js*',async route=>{
     const url=new URL(route.request().url())
     scripts.push(url.pathname+url.search)
     if(scripts.length===1){
       if(reason==='failed')return route.abort('failed')
       await pending.promise
     }
     return route.fallback()
    })
    const t=state.overview().today_tasks[1]
    configure(async({key,req,reply})=>{
     if(key!=='/api/v1/actions/'+t.id||req.method()!=='GET')return false
     attempts++
     heads.push(req.headers()['x-mwb-expected-actor'])
     await reply({id:t.id,title:t.title,workspace_id:t.workspace_id,row_version:t.row_version,record_kind:'TASK',
       created_by:user.id,content:'',visibility:'OWNER_ONLY',data:{state:'WAITING',follow_up_kind:'DATE_ONLY',follow_up_date:day}})
     return true
    })
    try{
     await load()
     const button=p.locator('[data-task-tools="'+t.id+'"]').first().getByRole('button',{name:'跟进',exact:true})
     await button.click()
     const modal=p.locator('dialog.mwb-desk-dialog[open]')
     await modal.waitFor()
     if(reason==='dismiss'){
      await until(()=>scripts.length===1,'waiting')
      await p.keyboard.press('Escape')
      await modal.waitFor({state:'hidden'})
      pending.release()
      await wait(260)
      assert.equal(attempts,0)
      assert.equal(await p.locator('dialog[open]').count(),0)
      assert.ok(await button.evaluate(b=>b===document.activeElement),'dismiss returns focus')
      await button.click()
     }else{
      const retry=modal.getByRole('button',{name:'重新加载核对跟进'})
      await retry.waitFor()
      assert.equal(attempts,0)
      await retry.click()
     }
     const field=p.getByLabel('下次跟进日期')
     await field.waitFor()
     assert.equal(await p.locator('dialog[open]').count(),1)
     assert.equal(await field.inputValue(),dates(day,3))
     assert.deepEqual(heads,[user.id])
     assert.equal(attempts,1)
     assert.equal(scripts.length,reason==='failed'?2:1)
     assert.equal(new Set(scripts).size,1)
     assert.equal(await p.locator('.wait-review[open]').evaluate(d=>d.scrollWidth<=d.clientWidth+1),true)
     await p.keyboard.press('Escape')
     await field.waitFor({state:'hidden'})
     await until(()=>button.evaluate(b=>b===document.activeElement),'focus after handoff')
     assert.equal(ops.length,0)
    }finally{pending.release()}
   })
 }
 for(const width of [1440,390])for(const kind of ['change-day','receipts','new-session']){
   await run(width,'handoff-'+kind,async({p,load,state,ops,configure,requests})=>{
    high(state);await load()
    const row0=row(p,0)
    await opened(p,0).click()
    await writeStep(p,0).fill('现场核对')
    await toggle(p,0).check()
    const save=row0.locator('.dt-inline button[type=submit]')
    const orig=state.overview().active_projects[0]
    const handoff={id:uid(224),project_id:orig.id,next_step_text:'现场核对'}
    configure(async({key,reply,route})=>{
      if(!key.endsWith('/handoffs'))return false
      if(kind==='change-day'&&ops.length===1){await route.abort('failed');return true}
      const project={...orig,record_kind:'PROJECT',row_version:orig.row_version+1,handoffs:[handoff]}
      const task={id:uid(806),title:handoff.next_step_text,record_kind:'TASK',workspace_id:orig.workspace_id,
        created_by:user.id,visibility:'OWNER_ONLY',row_version:1,content:handoff.next_step_text,
        data:{project_id:orig.id,state:'READY',due_date:state.day,due_kind:'DATE_ONLY',due_timezone:'Asia/Shanghai'}}
      project.tasks=[task];project.handoff_task_id=task.id
      if(kind==='receipts'){
        if(ops.length===1)project.handoffs=[{...handoff,next_step_text:'另一项'},handoff]
        if(ops.length===2)project.row_version++
        if(ops.length===3)delete project.handoff_task_id
        if(ops.length===4)project.handoff_task_id=uid(809)
        if(ops.length===5)task.data.due_date=dates(day,1)
        if(ops.length===6)task.created_by=uid(809)
        if(ops.length===7)task.data.project_id=uid(809)
      }
      await reply(project)
      return true
    })
    if(kind==='change-day'){
      await save.click()
      await issue(p).waitFor()
      state.day=dates(day,1)
      await p.clock.setFixedTime(new Date(state.day+'T08:00:00+08:00'))
      await fresh(p,requests)
      assert.equal(await toggle(p,0).isChecked(),true)
      assert.equal(await save.isDisabled(),true,'midnight handoff still submittable')
      await writeStep(p,0).press('Enter')
      assert.equal(ops.length,1)
      await row0.getByRole('button',{name:'已核对，继续'}).click()
      await save.click()
      await until(async()=>await save.count()===0,'new day explicit confirmation')
      assert.equal(ops.length,2)
      assert.equal(JSON.parse(ops[0].body).task_date,day)
      assert.equal(JSON.parse(ops[1].body).task_date,state.day)
      assert.equal(JSON.parse(ops[1].body).task_timezone,'Asia/Shanghai')
      assert.notEqual(ops[0].key,ops[1].key)
    }
    if(kind==='receipts'){
      for(let i=1;i<=7;i++){
        await save.click()
        await until(async()=>ops.length===i&&(!await save.count()||await save.isEnabled()),'partial receipt '+i)
        assert.equal(await writeStep(p,0).count(),1,'incorrect handoff accepted '+i)
        assert.equal(await writeStep(p,0).inputValue(),'现场核对')
      }
      await save.click()
      await until(async()=>await save.count()===0,'verified handoff')
      assert.equal(ops.length,8)
      assert.equal(new Set(ops.map(m=>m.key)).size,1)
      assert.equal(new Set(ops.map(m=>m.body)).size,1)
    }
    if(kind==='new-session'){
      const before=requests.length
      await p.evaluate(()=>window.dispatchEvent(new CustomEvent('mwb-native-authenticated',{detail:{replaced:true}})))
      await until(()=>requests.slice(before).some(a=>a[1]==='/api/v1/me'),'login')
      await wait(420)
      assert.equal(await writeStep(p,0).count(),0,'draft crossed login boundary')
      assert.ok(await ready(p))
      assert.equal(ops.length,0)
    }
   })
 }
 for(const width of [1440,390])for(const scenario of ['gate','version']){
  await run(width,'deny-or-stale-'+scenario,async({p,load,state,configure,ops})=>{
   const before=hold(),block=hold()
   let gate=0,post=0,refreshes=0
   const original=state.overview,t=original().today_tasks[1]
   const row=p.locator('[data-task="'+t.id+'"]').first(),tool=row.locator('.focus-star')
   await load()
   configure(async({key,reply})=>{
     if(key==='/api/v1/me'&&scenario==='gate'){
       gate++
       if(gate===1)await before.promise
       else if(gate===2)await block.promise
       await reply({access:'profile-spaces-v1',profile:state.user,spaces:state.spaces})
       return true
     }
     if(key.endsWith('/focus')){
       post++
       if(scenario==='gate'){await block.promise;await reply({},403);return true}
       await reply({...t,record_kind:'TASK',row_version:2,data:{state:'READY',today_focus_rank:2}})
       return true
     }
     if(scenario==='version'&&key==='/api/v1/daily-today'&&post>0){
       refreshes++
       await before.promise
       const next=original()
       next.today_tasks[1].row_version=2
       await reply(next)
       return true
     }
     return false
   })
   try{
    await tool.click()
    await until(()=>post===1,'focus operation')
    if(scenario==='gate'){
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
      await until(()=>gate===1,'profile before denial')
      block.release()
      await p.getByRole('button',{name:'重新核验',exact:true}).click()
      await wait(180)
      assert.ok(gate>=2,'reused pre-denial profile')
      before.release()
      await until(()=>ready(p),'verified again')
    }else{
      await until(()=>refreshes===1,'new version')
      await wait(180)
      assert.ok(await row.locator('.dt-check').isDisabled(),'old task version accepted')
      assert.ok(await row.locator('.dt-task-defer button').first().isDisabled())
      before.release()
      await until(()=>row.locator('.dt-check').isEnabled(),'fresh row')
    }
    assert.equal(ops.length,1)
   }finally{before.release();block.release()}
  })
 }
 }finally{await app.stop()}
 console.log(JSON.stringify({engine:app.version,passed:metrics.length,metrics,bad}))
 if(bad.length)process.exitCode=1
}
main().catch(e=>{console.error(String(e.stack).slice(0,355));process.exitCode=1})
