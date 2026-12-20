'use strict'
const {start,day,time,dates,user,spaces,uid}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const hold=()=>{let release;const promise=new Promise(r=>release=r);return {release,promise}}
async function until(ok,stage='state',ms=6000){
 const end=Date.now()+ms
 while(Date.now()<end){if(await ok())return;await wait(20)}
 throw Error('timed out: '+stage)
}
const fields={device_context:'',due_kind:null,due_date:null,due_at:null,follow_up_kind:null,follow_up_date:null,follow_up_at:null,planned_start_at:null,reminder_at:null,report_back_at:null,task_kind:'STANDARD',overdue:false}
const todayTask=(t,extra={})=>({id:t.id,title:t.title,workspace_id:t.workspace_id,created_by:t.created_by,row_version:t.row_version,
  content:'仅限合成验收',visibility:'OWNER_ONLY',record_kind:'TASK',data:{...fields,state:'READY',task_kind:'STANDARD',is_commitment:false,
  due_kind:'DATE_ONLY',due_timezone:'Asia/Shanghai',due_date:day},...extra})
const path=id=>'/api/v1/actions/'+id
const taskBtn=t=>'li[data-task="'+t.id+'"] .dt-task-defer button'
const action=(p,name)=>p.getByRole('button',{name,exact:true})
const dayOf=dates(day,1)
const ready=(p)=>p.locator('.dt-tasks .dt-task-defer button').first().isEnabled()
const unscheduled=(i,props={})=>({...todayTask({id:uid(2000+i),title:['复核排期','整理样本照片','完善会议纪要','安排下周采购','重看设计反馈'][i%5]+' · '+String(i).padStart(2,'0'),
 workspace_id:spaces[i%5].id,created_by:user.id,row_version:1}),
 data:{...fields,state:'READY',is_commitment:false,device_context:'',today_focus_date:null,today_focus_rank:null,focus_rank:null},...props})
const longList=Array.from({length:57},(_,i)=>unscheduled(i+1))
const pickPage=(rows=longList,offset=0)=>({items:rows.slice(offset,offset+50),total:rows.length,
  has_more:offset+50<rows.length,next_cursor:offset+50<rows.length?'next-'+(offset+50):null})
const picker=p=>p.locator('dialog.dt-plan[open]')
const rowsOf=p=>picker(p).locator('li[data-pick-task]')
const rowButton=p=>rowsOf(p).first().getByRole('button',{name:'排入今日',exact:true})
const readMore=p=>picker(p).getByRole('button',{name:/继续读取/})
const primary=p=>picker(p).locator('footer .dt-primary')
const find=p=>picker(p).getByRole('textbox',{name:'搜索待安排任务'})
const openList=async p=>{
 await action(p,'从待安排挑选').click()
 await rowsOf(p).first().waitFor()
}
const checkRow=(p,i=0)=>rowsOf(p).nth(i).getByRole('checkbox').check()
const qPath=({key,url})=>key==='/api/v1/actions'&&url.searchParams.get('task_bucket')==='unscheduled'
const answer=(row,request,change={})=>({...row,row_version:row.row_version+1,data:{...row.data,...request.postDataJSON().data,overdue:false},...change})
const screen=p=>p.locator('.daily-board')
const decisionAlert=p=>screen(p).locator('[role=alert]').first()
const notice=p=>screen(p).locator('.dt-capture-notice')
const tinyDelay=()=>wait(160)
const main=async()=>{
 const app=await start(),metrics=[],bad=[]
 async function run(width,label,trial){
  const scene=await app.scene(width,width<600?844:900)
  const {state,page:p,operations}=scene
  const requests=[],events=[]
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
   await trial({...scene,p,requests,events,configure:f=>intercept=f,ops:operations})
   assert.deepEqual([scene.unexpected,scene.external,scene.errors],[[],[],[]])
   metrics.push({label,width,requests:requests.length,writes:operations.length})
  }catch(e){
   bad.push({width,label,ops:operations.length,error:e.message.slice(0,145)})
  }finally{await scene.close()}
 }
 try{
 for(const w of [1440,390]){
  for(const mode of ['denial-headers','late-after-date','hold-enter','double-review']){
   await run(w,mode,async({p,load,state,configure,ops})=>{
    const gate=hold()
    const rows=longList.slice(0,3)
    let start=0
    configure(async ctx=>{
      const {req,url,reply}=ctx
      if(qPath(ctx)){
        await reply(pickPage(url.searchParams.has('q')?[rows[1]]:rows));return true
      }
      if(req.method()==='PATCH'){
       start++
       if(mode==='late-after-date')await gate.promise
       await reply(answer(rows[0],req));return true
      }
      return false
    })
    await load();await openList(p)
    try{
     if(mode==='denial-headers'){
      await p.evaluate(()=>{
       const real=window.fetch
       window.syntheticDenials=0
       window.fetch=(url,opt)=>{
        if(String(url).startsWith('/api/v1/actions/')&&opt?.method==='PATCH'){
          window.syntheticDenials++
          return Promise.resolve(new Response(new ReadableStream({cancel(){window.closedRefusal=true}}),{status:403}))
        }
        return real(url,opt)
       }
      })
      await rowButton(p).click()
      await until(()=>p.evaluate(()=>window.syntheticDenials===1),'request')
      await wait(300)
      assert.equal(await p.locator('.dt-tasks').count(),0,'known refusal must hide board without waiting for diagnostic')
      assert.equal(await picker(p).count(),0)
      assert.ok(await p.evaluate(()=>window.closedRefusal))
      assert.equal(ops.length,0);return
     }
     if(mode==='late-after-date'){
      await rowButton(p).click()
      await until(()=>start===1,'dispatched')
      state.day=dayOf
      await p.clock.setFixedTime(new Date(dayOf+time))
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
      await until(async()=>await p.locator('.dt-dayline time').getAttribute('datetime')===dayOf,'next day')
      await openList(p);await checkRow(p,1)
      gate.release();await wait(450)
      assert.equal(await picker(p).count(),1,'an old batch should not close the new pane')
      assert.equal(await picker(p).locator('input[type=checkbox]:checked').count(),1)
      assert.equal(ops.length,1);return
     }
     await checkRow(p,0)
     await find(p).fill('匹配第二项')
     await find(p).press('Enter')
     await until(async()=>await rowsOf(p).count()===1,'query')
     const review=picker(p).getByRole('button',{name:/核对已选/})
     await review.waitFor()
     if(mode==='hold-enter'){
      await review.focus()
      try{await p.keyboard.down('Enter');await p.keyboard.down('Enter')}finally{await p.keyboard.up('Enter')}
     }else{
       await review.dblclick({delay:40})
     }
     await wait(480)
     assert.equal(ops.length,0,'review is not consent to write')
     await picker(p).getByRole('list',{name:'已选任务'}).waitFor()
     await primary(p).click()
     await notice(p).waitFor()
     assert.equal(ops.length,1)
     assert.equal(ops[0].path,path(rows[0].id))
    }finally{gate.release()}
   })
  }
 }
 for(const w of [1440,390]){
  for(const mode of ['page','lost-page','drift','collision','switch','server-read','private','protected','page-hidden']){
   await run(w,'list-'+mode,async({p,load,state,configure,ops})=>{
    let reads=0,patches=0
    const gate=hold(),rows=longList.slice()
    if(mode==='private')rows[2]={...rows[2],created_by:uid(22),title:'不应出现在页面'}
    if(mode==='protected')rows[2]={...rows[2],created_by:uid(22),visibility:'WORKSPACE_MEMBERS',title:'共享任务只读'}
    const delayed=mode==='switch'||mode==='page-hidden'
    const queries=[],actors=[]
    configure(async ctx=>{
     const {req,url,reply,key,route}=ctx
     if(qPath(ctx)){
       const cursor=url.searchParams.get('cursor')
       actors.push(req.headers()['x-mwb-expected-actor'])
       queries.push(url.search)
       reads++
       if(mode==='server-read'&&reads===1){await route.abort('failed');return true}
       if(cursor){
         if(delayed)await gate.promise
         if(mode==='lost-page'&&reads===2){await reply({error:'interrupted'},503);return true}
         if(mode==='drift'&&reads===2){await reply({error:'INVALID_CURSOR'},400);return true}
         if(mode==='collision'&&reads===2){
          const result=pickPage(rows,50)
          result.items[0]=rows[0];await reply(result);return true
         }
       }
       await reply(pickPage(rows,cursor?50:0));return true
     }
     if(req.method()==='PATCH'){
       const row=rows.find(row=>path(row.id)===key)
       actors.push(req.headers()['x-mwb-expected-actor']);patches++
       if(row)await reply(answer(row,req));else await reply({error:'UNEXPECTED'},404)
       return true
     }
     return false
    })
    try{
      await load()
      const draft=p.locator('.dt-quick textarea').first()
      await draft.fill('保留输入')
      await action(p,'从待安排挑选').click()
      if(mode==='private'){
       await picker(p).getByRole('alert').waitFor()
       assert.equal(await p.getByText('不应出现在页面').count(),0)
       assert.equal(await rowsOf(p).count(),0)
       assert.equal(ops.length,0);return
      }
      if(mode==='server-read'){
       await action(p,'重新读取').click()
       await rowsOf(p).first().waitFor()
       assert.equal(reads,2);assert.equal(queries[0],queries[1]);return
      }
      await rowsOf(p).first().waitFor()
      if(mode==='protected'){
        assert.ok(await rowsOf(p).nth(2).getByRole('checkbox').isDisabled())
        assert.equal(await rowsOf(p).nth(2).getByRole('button').count(),0)
        await p.keyboard.press('Escape');await tinyDelay()
        assert.equal(await action(p,'从待安排挑选').evaluate(b=>document.activeElement===b),true)
        assert.equal(ops.length,0);return
      }
      assert.equal(await rowsOf(p).count(),50)
      await checkRow(p)
      await readMore(p).click()
      await until(()=>reads===2,'read more')
      if(delayed){
       if(mode==='switch'){
         state.user={...user,id:uid(102)}
         await p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
       }else await p.keyboard.press('Escape')
       await tinyDelay();gate.release();await wait(340)
       assert.equal(await picker(p).count(),0)
       assert.equal(ops.length,0)
       return
      }
      if(['drift','collision'].includes(mode)){
       await picker(p).getByRole('alert').waitFor()
       assert.equal(await rowsOf(p).count(),0)
       assert.equal(await primary(p).isDisabled(),true)
       await action(p,'重新读取').click()
       await rowsOf(p).first().waitFor()
       assert.equal(queries[0],queries[2])
       assert.equal(await picker(p).locator(':checked').count(),0)
       assert.equal(ops.length,0)
       return
      }
      if(mode==='lost-page'){
        await picker(p).getByRole('alert').waitFor()
        assert.equal(await rowsOf(p).count(),50)
        assert.equal(await picker(p).locator(':checked').count(),1)
        await action(p,'重新读取').click()
      }
      await until(async()=>await rowsOf(p).count()===57,'all 57')
      if(mode==='lost-page')assert.equal(queries[1],queries[2])
      assert.match(queries[1],/cursor=next-50/)
      assert.equal(await picker(p).locator(':checked').count(),1)
      await until(async()=>await rowsOf(p).nth(50).evaluate(e=>document.activeElement===e),'read more focus')
      assert.equal(await readMore(p).count(),0)
      await checkRow(p,56)
      await primary(p).evaluate(b=>{b.click();b.click()})
      await notice(p).waitFor()
      assert.match(await notice(p).innerText(),/已安排 2 项/)
      assert.equal(patches,2);assert.equal(ops.length,2)
      assert.deepEqual(ops.map(o=>o.path),[path(rows[0].id),path(rows[56].id)])
      assert.ok(actors.every(a=>a===user.id))
      assert.ok(ops[0].key&&ops[1].key&&ops[0].key!==ops[1].key)
      for(const op of ops){
       assert.equal(op.method,'PATCH')
       const input=JSON.parse(op.body)
       assert.equal(input.base_version,1)
       assert.deepEqual(input.data,{due_kind:'DATE_ONLY',due_date:day,due_timezone:user.timezone})
      }
      assert.equal(await draft.inputValue(),'保留输入')
    }finally{gate.release()}
   })
  }
 }
 for(const w of [1440,390]){
  for(const mode of ['code-retry','slow-code','search','selected-revision','initial-empty']){
    await run(w,mode,async({p,load,configure,ops})=>{
      let scripts=0,gets=0
      const gate=hold(),terms=[]
      if(mode==='code-retry'||mode==='slow-code'){
       await p.route('**/assets/desk-sections-*.js*',async route=>{
        scripts++
        if(mode==='code-retry'&&scripts===1)return route.abort('failed')
        if(mode==='slow-code')await gate.promise
        await route.fallback()
       })
      }
      configure(async ctx=>{
       const {url,reply}=ctx
       if(!qPath(ctx))return false
       gets++
       const q=url.searchParams.get('q')
       terms.push(q)
       const found=mode==='initial-empty'?[]:q&&mode==='selected-revision'?[{...longList[0],row_version:2}]:
         q?[longList[56]]:longList
       await reply(pickPage(found));return true
      })
      try{
       await load()
       await action(p,'从待安排挑选').click()
       if(mode==='slow-code'){
        await p.getByText(/正在打开从待安排挑选/).waitFor()
        await until(()=>scripts===1)
        await p.keyboard.press('Escape')
        gate.release();await wait(500)
        assert.equal(await picker(p).count(),0)
        assert.equal(gets,0);assert.equal(ops.length,0)
        return
       }
       if(mode==='code-retry'){
        const button=action(p,'重新加载从待安排挑选')
        await button.waitFor()
        assert.equal(gets,0)
        await button.click()
       }
       if(mode==='initial-empty'){
        await picker(p).getByText(/当前范围没有待安排任务/).waitFor()
        assert.equal(await primary(p).isDisabled(),true)
        assert.equal(await rowsOf(p).count(),0)
        assert.equal(ops.length,0);return
       }
       await rowsOf(p).first().waitFor()
       if(mode==='code-retry'){assert.equal(gets,1);assert.equal(scripts,2);return}
       await checkRow(p)
       const input=find(p)
       await input.fill('  记录 57 + %  ')
       assert.equal(await primary(p).isDisabled(),true)
       await input.dispatchEvent('compositionstart')
       await input.press('Enter')
       await tinyDelay();assert.equal(gets,1)
       await input.dispatchEvent('compositionend')
       await input.press('Enter')
       await until(()=>gets===2)
       assert.equal(terms[1],'记录 57 + %')
       if(mode==='selected-revision'){
        await picker(p).getByRole('alert').waitFor()
        assert.equal(await rowsOf(p).count(),0)
       }else{
        await until(async()=>await rowsOf(p).count()===1)
        assert.equal(await rowsOf(p).first().getAttribute('data-pick-task'),longList[56].id)
        await action(p,'清除搜索').click()
        await until(async()=>await rowsOf(p).count()===50)
        assert.equal(await picker(p).locator(':checked').count(),1)
        assert.deepEqual(terms,[null,'记录 57 + %',null])
       }
       assert.equal(ops.length,0)
      }finally{gate.release()}
    })
  }
 }
 for(const w of [1440,390]){
  for(const mode of ['batch','exclude','stale','changed-owner','unknown','forbidden','stop','pagehide','csrf-late','recheck','no-auto']){
   await run(w,'settle-'+mode,async({p,load,state,configure,ops})=>{
     const orig=state.overview
     const gate=hold()
     const base=orig().overdue_tasks[0]
     const rows=Array.from({length:4},(_,i)=>({...base,id:uid(1650+i),title:'逾期项目 '+(i+1),
          created_by:i===3?uid(77):user.id,state:i===1?'WAITING':'READY'}))
     const versions=rows.map(row=>{
        const record=todayTask(row)
        record.data={...record.data,overdue:true,state:row.state,due_date:dates(day,-1)}
        if(row.state==='WAITING')Object.assign(record.data,{due_date:'2027-01-20',follow_up_kind:'DATE_ONLY',
         follow_up_date:dates(day,-1),follow_up_timezone:user.timezone})
        return record
     })
     let reads=0,csrf=0
     const identities=[]
     state.overview=()=>({...orig(),overdue_tasks:rows})
     configure(async ctx=>{
      const {key,req,reply,route}=ctx
      if(mode==='csrf-late'&&key==='/api/v1/csrf'){
        csrf++;await gate.promise;await reply({token:'synthetic-only'});return true
      }
      const index=rows.findIndex(r=>key===path(r.id))
      if(index<0)return false
      const record=versions[index]
      identities.push(req.headers()['x-mwb-expected-actor'])
      if(req.method()==='GET'){
       reads++
       if(index===1&&mode==='stale')await reply({...record,row_version:2})
       else if(index===1&&mode==='changed-owner')await reply({...record,created_by:uid(45)})
       else await reply(record)
      }else if(mode==='unknown'&&index===1)await route.abort()
      else if(mode==='forbidden'&&index===1)await reply({error:'FORBIDDEN'},403)
      else{
       if(['stop','pagehide'].includes(mode)&&index===0)await gate.promise
       await reply(answer(record,req))
      }
      return true
     })
     await load()
     const button=action(p,'挑选顺延明天')
     await button.click()
     const dlg=picker(p)
     try{
      await rowsOf(p).first().waitFor()
      assert.equal(await rowsOf(p).count(),3)
      assert.equal(await dlg.locator('input:checked').count(),3)
      assert.equal(ops.length,0)
      assert.ok(!await dlg.getByText('逾期项目 4').count())
      if(mode==='no-auto'){
        await action(p,'清空选择').click()
        assert.ok(await primary(p).isDisabled())
        await action(p,'全部选择').click()
        await p.keyboard.press('Escape')
        await tinyDelay()
        assert.ok(await button.evaluate(b=>b===document.activeElement))
        assert.equal(ops.length,0);assert.equal(reads,0);return
      }
      if(mode==='recheck'){
        rows[0].row_version++
        await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await dlg.getByRole('alert').filter({hasText:/清单有变化/}).waitFor()
        assert.ok(await primary(p).isDisabled());assert.equal(ops.length,0);return
      }
      if(mode==='exclude')await dlg.getByRole('checkbox').nth(1).uncheck()
      await primary(p).evaluate(b=>{b.click();b.click()})
      if(mode==='csrf-late'){
        await until(()=>csrf>0,'pending csrf')
        state.day=dayOf;await p.clock.setFixedTime(new Date(dayOf+time));gate.release()
        await until(async()=>await p.locator('.dt-dayline time').getAttribute('datetime')===dayOf,'midnight')
        assert.equal(ops.length,0);return
      }
      if(mode==='pagehide'||mode==='stop'){
        await until(()=>ops.length===1,'active')
        await p.keyboard.press('Escape')
        assert.equal(await dlg.count(),1)
        if(mode==='stop')await action(p,'停止后续').click()
        else await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
        gate.release()
      }
      if(['batch','exclude'].includes(mode)){
        await notice(p).waitFor()
        const expected=mode==='exclude'?[0,2]:[0,1,2]
        assert.deepEqual(ops.map(o=>o.path),expected.map(i=>path(rows[i].id)))
        assert.equal(new Set(ops.map(op=>op.key)).size,expected.length)
        for(const i of expected){
         const item=ops.find(o=>o.path===path(rows[i].id))
         const body=JSON.parse(item.body)
         assert.equal(body.base_version,1)
         if(i===1){
          assert.equal(body.data.follow_up_date,dayOf)
          assert.ok(Object.keys(body.data).every(k=>k.startsWith('follow_up_')))
         }else assert.equal(body.data.due_date,dayOf)
        }
        assert.equal(reads,expected.length)
        assert.equal(identities.every(x=>x===user.id),true)
        return
      }
      await decisionAlert(p).waitFor()
      const info=await decisionAlert(p).innerText()
      if(mode==='forbidden'){
        assert.match(info,/访问权限/)
        assert.equal(await p.locator('.dt-tasks').count(),0)
      }else{
        assert.match(info,/已安排 1 \/ 3 项/)
        assert.match(info,/未提交/)
        if(mode==='unknown')assert.match(info,/未确认/)
        if(['changed-owner','stale'].includes(mode))assert.match(info,/已有更新/)
      }
      assert.equal(ops.length,['unknown','forbidden'].includes(mode)?2:1)
      assert.equal(reads,['stop','pagehide'].includes(mode)?1:2)
      assert.ok(!ops.some(o=>o.path===path(rows[2].id)))
      assert.equal(await picker(p).count(),0)
     }finally{gate.release()}
   })
  }
 }
 for(const w of [1440,390]){
  for(const mode of ['rejected','receipt','lost','page-hide','stop','late-csrf','switched','no-write']){
   await run(w,'pick-'+mode,async({p,load,state,configure,ops})=>{
    const gate=hold()
    const rows=longList.slice(0,4)
    let csrf=0
    configure(async ctx=>{
      const {req,key,reply,route}=ctx
      if(qPath(ctx)){await reply(pickPage(rows));return true}
      if(key==='/api/v1/csrf'&&(mode==='late-csrf'||mode==='switched')){
        csrf++;await gate.promise;await reply({token:'synthetic-only'});return true
      }
      if(req.method()!=='PATCH')return false
      const i=rows.findIndex(r=>path(r.id)===key)
      if(i===-1)return false
      if(i===0&&['page-hide','stop'].includes(mode))await gate.promise
      if(i===1&&mode==='rejected')await reply({error:'VERSION_CONFLICT'},409)
      else if(i===1&&mode==='lost')await route.abort('failed')
      else if(i===1&&mode==='receipt')await reply(answer(rows[2],req))
      else await reply(answer(rows[i],req))
      return true
    })
    await load();await openList(p)
    try{
     for(let i=0;i<3;i++)await checkRow(p,i)
     if(mode==='no-write'){
      await p.keyboard.press('Escape');await tinyDelay()
      assert.equal(ops.length,0);return
     }
     await primary(p).evaluate(b=>{b.click();b.click()})
     if(mode==='late-csrf'||mode==='switched'){
       await until(()=>csrf>0,'pending csrf')
       if(mode==='late-csrf'){
        state.day=dayOf;await p.clock.setFixedTime(new Date(dayOf+time))
       }else{
        state.user={...user,id:uid(102)}
        await p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
        await until(async()=>await picker(p).count()===0,'revoked')
       }
       gate.release();await wait(440)
       assert.equal(ops.length,0);return
     }
     const stopped=['page-hide','stop'].includes(mode)
     if(stopped){
      await until(()=>ops.length===1)
      if(mode==='stop')await action(p,'停止后续').click()
      else await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
      gate.release()
     }
     await decisionAlert(p).waitFor()
     const info=await decisionAlert(p).innerText()
     assert.match(info,/已安排 1 \/ 3 项/)
     assert.match(info,/未提交/)
     if(!stopped)assert.match(info,mode==='rejected'?/已有更新/:/未确认/)
     assert.equal(ops.length,stopped?1:2)
     assert.equal(ops.filter(o=>o.path===path(rows[2].id)).length,0)
     assert.equal(await notice(p).count(),0)
     assert.equal(await picker(p).count(),0)
    }finally{gate.release()}
   })
  }
 }
 for(const [w,h] of [[320,240],[320,568],[390,430],[390,844],[768,1024],[1280,720],[1440,900]]){
  await run(w,'layout-'+h,async({p,load,state,configure,ops})=>{
   await p.setViewportSize({width:w,height:h})
   const orig=state.overview
   state.overview=()=>({...orig(),overdue_tasks:Array.from({length:12},(_,i)=>({...orig().overdue_tasks[0],id:uid(4100+i),
      title:i===1?'需要多行排版的合成任务'.repeat(15):'事项 '+(i+1)}))})
   configure(async ctx=>{
    if(!qPath(ctx))return false
    const large=longList.map((row,i)=>i===1?{...row,title:'VeryLongUnbrokenTask'.repeat(10)}:row)
    await ctx.reply(pickPage(large));return true
   })
   await load()
   for(const trigger of ['从待安排挑选','挑选归入今日']){
    await action(p,trigger).click()
    const dlg=picker(p)
    await rowsOf(p).first().waitFor()
    await tinyDelay()
    if(trigger==='从待安排挑选')await checkRow(p,0)
    const sample=await dlg.evaluate(el=>{
      const list=el.querySelector('ul')
      const inside=entry=>{
       const r=entry.getBoundingClientRect()
       return r.top>=0&&r.left>=0&&r.bottom<=innerHeight+.25&&r.right<=innerWidth+.25
      }
      const confirm=el.querySelector('footer .dt-primary')
      return [inside(el),inside(el.querySelector('header button')),inside(confirm),list.clientHeight>=48,
       el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight,list.scrollWidth<=list.clientWidth,
       innerWidth>=1024||confirm.getBoundingClientRect().height>=44]
    })
    assert.ok(sample.every(Boolean),JSON.stringify([trigger,w,h,sample]))
    await p.keyboard.press('Escape')
    await until(async()=>await action(p,trigger).evaluate(el=>el===document.activeElement),'escape focus')
   }
   assert.equal(ops.length,0)
  })
 }
 }finally{await app.stop()}
 console.log(JSON.stringify({engine:app.version,passed:metrics.length,metrics,bad}))
 if(bad.length)process.exitCode=1
}
main().catch(e=>{console.error(String(e.stack).slice(0,355));process.exitCode=1})
