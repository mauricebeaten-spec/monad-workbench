'use strict'
// Synthetic projections exercise both list scale and in-session draft ownership.
const {start,day,dates,spaces,uid}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function until(ok,stage='state',ms=6000){
 const end=Date.now()+ms
 while(Date.now()<end){if(await ok())return;await wait(20)}
 throw Error('timed out: '+stage)
}
const action=(p,name)=>p.getByRole('button',{name,exact:true})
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
 for(const w of [1440,390]){
  await run(w,'cold-long',async({p,load,state,ops})=>{
   high(state)
   await load()
   const n=await p.evaluate(()=>document.getElementsByTagName('*').length)
   assert.ok(n<2400&&n>100,'too many elements mounting before the first input')
   assert.ok(await p.locator('.dt-tasks .dt-task').count()<=41)
   assert.equal(await p.locator('.dt-task[data-task="'+uid(101)+'"]').count(),1)
   assert.equal(ops.length,0)
  })
 }
 const lookup=(p,label)=>p.getByLabel('查找'+label,{exact:true})
 const on=t=>t.evaluate(el=>el===document.activeElement)
 const shown=el=>el.evaluate(e=>{
   const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2
   return !!(r.width&&r.height&&y>0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y)))
 })
 const today='定时和全天待办',late='逾期和停滞',project='活跃项目'
 const reset=(p,name)=>p.getByRole('button',{name:'清除'+name+'查找',exact:true})
 const row=(p,n)=>p.locator('[data-project="'+uid(9500+n)+'"]')
 const task=(p,n)=>p.locator('[data-task="'+uid(n)+'"]')
 const writeTitle=(p,n)=>row(p,n).locator('.flow-split input')
 const writeStep=(p,n)=>row(p,n).locator('.dt-inline input:not([type="checkbox"])')
 const toggle=(p,n)=>row(p,n).locator('.dt-inline input[type="checkbox"]')
 const reads=r=>r.filter(a=>a[1]==='/api/v1/daily-today').length
 const fresh=async(p,r)=>{
    const before=reads(r)
    await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await until(async()=>reads(r)>before&&await ready(p),'fresh')
 }
 for(const width of [1440,390,320]){
  await run(width,'find-offscreen',async({p,load,state,ops,requests})=>{
    high(state);await load()
    const before=reads(requests)
    const input=lookup(p,today)
    const focus=task(p,101)
    assert.equal(await task(p,5499).count(),0)
    await input.fill('第 500 批')
    assert.equal(await task(p,5499).isVisible(),true)
    assert.equal(await focus.isVisible(),true)
    assert.equal(await p.locator('.dt-tasks li.dt-task:visible').count(),2)
    assert.equal(await task(p,5001).isVisible(),false)
    assert.equal(await on(input),true)
    await input.press('Escape')
    assert.equal(await input.inputValue(),'')
    assert.equal(await on(input),true)
    assert.equal(await task(p,5001).isVisible(),true)
    await input.fill('无匹配'.repeat(100))
    assert.equal(await input.inputValue().then(x=>x.length),240)
    assert.equal(await p.locator('.dt-tasks .dt-list-find [role=status]').innerText(),'没有匹配')
    assert.equal(await focus.isVisible(),true)
    await reset(p,today).click()
    assert.equal(await on(input),true)
    await lookup(p,late).fill('第 200 张')
    assert.equal(await task(p,9199).isVisible(),true)
    assert.equal(await p.locator('.dt-alerts li.dt-task:visible').count(),1)
    await lookup(p,late).fill('仓库标识')
    assert.equal(await p.locator('.dt-alerts li.dt-project:visible').count(),1)
    assert.equal(await task(p,9199).isVisible(),false)
    await lookup(p,project).fill('第 70 组资料')
    assert.equal(await row(p,69).isVisible(),true)
    assert.equal(await p.locator('.dt-projects li.dt-project:visible').count(),1)
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0)
    assert.equal(reads(requests),before)
    assert.equal(ops.length,0)
  })
 }
 for(const width of [1440,390]){
  await run(width,'keyboard-first-added-row',async({p,load,state,ops})=>{
   high(state);await load()
   for(const [group,id] of [['定时安排',5017],['全天待办',5078],['逾期任务',9016],['活跃项目',9516]]){
    const more=p.getByRole('button',{name:new RegExp('再显示 16 项'+group)})
    await more.focus()
    await more.press('Enter')
    const first=id<9500?task(p,id).locator('.dt-task-link'):row(p,id-9500).locator('.dt-project-link')
    await until(()=>on(first),'keyboard '+group)
    await until(()=>shown(first),'covered '+group,1200)
   }
   assert.equal(ops.length,0)
  })
 }
 for(const width of [1440,390]){
  await run(width,'inline-drafts-filter-refresh',async({p,load,state,requests,ops})=>{
   const rotate=high(state);await load()
   const input=lookup(p,project)
   await row(p,0).locator('.flow-split button').first().click()
   await writeTitle(p,0).fill('拆分草稿 1')
   await row(p,0).locator('.dt-add-handoff').click()
   await writeStep(p,0).fill('续接草稿 1')
   await toggle(p,0).check()
   await input.fill('第 70 组')
   assert.equal(await row(p,0).isVisible(),false)
   assert.equal(await row(p,69).isVisible(),true)
   await row(p,69).locator('.flow-split button').first().click()
   await writeTitle(p,69).fill('拆分草稿 70')
   rotate();await fresh(p,requests)
   assert.equal(await writeTitle(p,69).inputValue(),'拆分草稿 70')
   await reset(p,project).click()
   assert.equal(await row(p,0).isVisible(),false)
   await input.fill('第 1 组')
   assert.equal(await writeTitle(p,0).inputValue(),'拆分草稿 1')
   assert.equal(await writeStep(p,0).inputValue(),'续接草稿 1')
   assert.equal(await toggle(p,0).isChecked(),true)
   assert.equal(ops.length,0)
  })
 }
 for(const width of [1440,390]){
  await run(width,'independent-project-drafts',async({p,load,state,ops})=>{
   high(state);await load()
   const input=lookup(p,project)
   await row(p,0).locator('.dt-add-handoff').click()
   await writeStep(p,0).fill('项目 1')
   await toggle(p,0).check()
   await input.fill('第 70 组')
   await row(p,69).locator('.dt-add-handoff').click()
   await writeStep(p,69).fill('项目 70')
   assert.equal(await toggle(p,69).isChecked(),false)
   await reset(p,project).click()
   assert.equal(await writeStep(p,0).count(),1,'lost project draft')
   assert.equal(await writeStep(p,0).inputValue(),'项目 1')
   assert.equal(await toggle(p,0).isChecked(),true)
   await input.fill('第 70 组')
   assert.equal(await writeStep(p,69).inputValue(),'项目 70')
   await row(p,69).getByRole('button',{name:'取消',exact:true}).click()
   assert.equal(await writeStep(p,69).count(),0)
   await reset(p,project).click()
   assert.equal(await writeStep(p,0).inputValue(),'项目 1')
   assert.equal(ops.length,0)
  })
 }
 for(const width of [1440,390]){
   await run(width,'every-row-exact-order',async({p,load,state,ops,requests})=>{
    high(state);await load()
    const before=reads(requests)
    const all=await p.evaluate(async()=>{
     const arr=(scope,kind)=>[...document.querySelectorAll(scope+' [data-'+kind+']:not([hidden])')].map(n=>n.dataset[kind])
     const next=()=>new Promise(r=>requestAnimationFrame(r))
     // Activate all independent lists within one frame to expose stale count updates.
     let steps=0
     for(let n=0;n<60;n++){
      const buttons=[...document.querySelectorAll('.dt-list-more button')]
      if(!buttons.length)break
      steps+=buttons.length
      buttons.forEach(b=>b.click());await next()
     }
     return {steps,visible:document.documentElement.scrollWidth<=innerWidth,
      today:arr('.dt-tasks','task'),late:arr('.dt-alerts','task'),active:arr('.dt-projects','project'),
      stalled:arr('.dt-alerts','project')}
    })
    assert.equal(all.visible,true)
    // More pages after the initial slice of 16: 61 timed + 438 day + 200 late + 70 projects.
    assert.equal(all.steps,3+27+12+4)
    assert.deepEqual(all.today,[uid(101),...Array.from({length:499},(_,i)=>uid(5001+i))])
    assert.deepEqual(all.late,Array.from({length:200},(_,i)=>uid(9000+i)))
    assert.deepEqual(all.active,Array.from({length:70},(_,i)=>uid(9500+i)))
    assert.deepEqual(all.stalled,[uid(203)])
    assert.equal(await p.locator('.dt-list-more').count(),0)
    assert.equal(reads(requests),before)
    assert.equal(ops.length,0)
   })
 }
 for(const w of [1440,390]){
  await run(w,'handoff-new-base',async({p,load,ops,state,requests,configure})=>{
   high(state);await load()
   const original=state.overview
   await row(p,0).locator('.dt-add-handoff').click()
   await writeStep(p,0).fill('检查版本')
   const save=row(p,0).getByRole('button',{name:'保存',exact:true})
   assert.equal(await save.isEnabled(),true)
   state.overview=()=>{const v=original();v.active_projects[0].row_version++;return v}
   await fresh(p,requests)
   assert.equal(await save.isEnabled(),false,'new base silently accepted')
   assert.equal(await writeStep(p,0).inputValue(),'检查版本')
   assert.equal(ops.length,0)
   await writeStep(p,0).press('Enter')
   await wait(75)
   assert.equal(ops.length,0)
   await row(p,0).getByRole('button',{name:'已核对，继续'}).click()
   assert.equal(await save.isEnabled(),true)
   configure(async({key,reply})=>{
    const result=state.overview().active_projects[0]
    if(key!=='/api/v1/actions/'+result.id+'/handoffs')return false
    await reply({...result,record_kind:'PROJECT',handoffs:[{project_id:result.id,next_step_text:'检查版本'}],row_version:ops.length===1?result.row_version:result.row_version+1})
    return true
   })
   await save.click()
   await p.locator('.dt-error').first().waitFor()
   assert.equal(await writeStep(p,0).inputValue(),'检查版本')
   assert.equal(JSON.parse(ops[0].body).base_version,3)
   await save.click()
   await until(async()=>await writeStep(p,0).count()===0,'project receipt')
   assert.equal(ops.length,2)
   assert.ok(ops[0].key)
   assert.equal(ops[0].key,ops[1].key)
   assert.equal(ops[0].body,ops[1].body)
  })
 }
 for(const w of [1440,390]){
   await run(w,'week-tomorrow-blur',async({p,load,ops,state,configure})=>{
     await load()
     const tomorrow=action(p,'明日'),week=action(p,'未来 7 日')
     const title=p.locator('.dt-preview-title input'),time=p.locator('.dt-preview-form input[type=time]')
     await p.locator('.dt-next-day .dt-preview-add').click()
     await title.fill('明天进展');await time.fill('17:50')
     await p.locator('.dt-preview-form select').selectOption(spaces[1].id)
     await week.click()
     assert.equal(await title.count(),1,'lost switching view')
     assert.equal(await title.inputValue(),'明天进展')
     const addDate=dates(day,6)
     await action(p,'将草稿改到 '+addDate).click()
     assert.equal(await title.count(),1)
     assert.equal(await title.inputValue(),'明天进展')
     assert.equal(await time.inputValue(),'17:50')
     assert.equal(await p.locator('.dt-preview-form time').getAttribute('dateTime'),addDate)
     const collapse=p.locator('.dt-disclosure')
     await collapse.click()
     assert.equal(await title.count(),0)
     await tomorrow.click()
     assert.equal(await title.count(),0)
     await action(p,'继续编辑').click()
     assert.equal(await title.inputValue(),'明天进展')
     assert.equal(await p.locator('.dt-preview-form select').inputValue(),spaces[1].id)
     assert.equal(ops.length,0)
     configure(async({key,req,reply})=>{
       if(!key.endsWith('/actions')||req.method()!=='POST')return false
       const {title,visibility,data,content}=req.postDataJSON()
       await reply({id:uid(620),record_kind:'TASK',workspace_id:spaces[1].id,created_by:state.user.id,row_version:1,
         title,content,visibility,data:{...data,due_at:new Date(data.due_local+'+08:00').toISOString()}})
       return true
     })
     await p.locator('.dt-preview-form button[type=submit]').click()
     await until(()=>ops.length===1,'one create')
     assert.equal(ops[0].path,'/api/v1/workspaces/'+spaces[1].id+'/actions')
     const body=JSON.parse(ops[0].body)
     assert.equal(body.title,'明天进展')
     assert.equal(body.data.due_kind,'DATE_TIME')
     assert.equal(body.data.due_local,addDate+'T17:50:00')
     assert.equal(body.data.due_timezone,'Asia/Shanghai')
     await until(async()=>await title.count()===0,'preview receipt')
   })
 }
 for(const width of [1440,390]){
  await run(width,'workspace-and-group-move',async({p,state,ops,requests,load})=>{
   high(state);await load()
   const orig=state.overview
   await row(p,0).locator('.dt-add-handoff').click()
   await until(()=>on(writeStep(p,0)),'initial handoff focus')
   await writeStep(p,0).fill('项目进展')
   await toggle(p,0).check()
   state.overview=()=>{
    const v=orig()
    v.stagnant_projects.unshift(v.active_projects.shift())
    return v
   }
   await fresh(p,requests)
   assert.equal(await p.locator('.dt-alerts .dt-inline input:not([type])').inputValue(),'项目进展')
   assert.equal(await toggle(p,0).isChecked(),true)
   state.overview=()=>{
    const v=orig()
    v.active_projects[0].workspace_id=spaces[1].id
    return v
   }
   await fresh(p,requests)
   assert.equal(await writeStep(p,0).count(),0,'draft must not follow an id across spaces')
   assert.equal(ops.length,0)
  })
 }
 for(const width of [320,390,1024,1440]){
  await run(width,'long-text',async({p,state,load,ops})=>{
   high(state)
   const orig=state.overview
   state.overview=()=>{
    const v=orig()
    for(const a of [v.today_tasks[1],v.active_projects[0],v.overdue_tasks[0]])a.title='滚动核对'+'Batch'.repeat(45)
    return v
   }
   await load()
   await lookup(p,today).fill('滚动核对')
   await lookup(p,late).fill('滚动核对')
   await lookup(p,project).fill('滚动核对')
   await row(p,0).locator('.dt-add-handoff').click()
   await writeStep(p,0).fill('新节点'.repeat(70))
   const layout=await p.evaluate(()=>{
      const wider=[...document.querySelectorAll('.dt-scroll,.dt-project,.dt-task,.dt-inline,.dt-list-find')].filter(el=>el.scrollWidth>el.clientWidth+2)
      const check=document.querySelector('.dt-projects .dt-inline input[type=checkbox]')
      const r=check.getBoundingClientRect()
      return [document.documentElement.scrollWidth-innerWidth,wider.map(n=>n.className),r.width===16&&r.height===16]
   })
   assert.deepEqual(layout,[0,[],true])
   assert.equal(ops.length,0)
  })
 }
 }finally{await app.stop()}
 console.log(JSON.stringify({engine:app.version,passed:metrics.length,metrics,bad}))
 if(bad.length)process.exitCode=1
}
main().catch(e=>{console.error(String(e.stack).slice(0,355));process.exitCode=1})
