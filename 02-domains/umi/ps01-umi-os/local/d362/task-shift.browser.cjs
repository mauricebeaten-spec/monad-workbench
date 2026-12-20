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
  for(const mode of ['version','different-record','different-space','different-owner','wrong-title','damaged-time','truncated','state-mismatch','read-failed','denied','valid',
       'receipt-space','receipt-record','receipt-version','receipt-schedule','receipt-user','receipt-stale','lost']){
    await run(w,mode,async({p,load,state,configure,ops})=>{
      const snapshot=state.overview(),listed=snapshot.today_tasks[4]
      const rec=todayTask(listed),url=path(listed.id)
      let saw=0
      const response={
        'truncated':{data:{state:'READY'}},'state-mismatch':{data:{...rec.data,state:'WAITING'}},'different-record':{id:uid(1600)},'different-space':{workspace_id:spaces[2].id},
        'different-owner':{created_by:uid(1800)},'wrong-title':{title:'错误的标题'},'damaged-time':{data:{...rec.data,due_kind:'DATE_TIME',due_date:null,due_local:null,due_at:null}},'version':{row_version:2,title:'在另一窗口调过时间'}
      }[mode]
      const calls=[]
      configure(async({key,req,reply,route})=>{
       if(key!==url)return false
       calls.push({actor:req.headers()['x-mwb-expected-actor'],method:req.method()})
       if(req.method()==='GET'){
         if(mode==='read-failed')await reply({error:'synthetic'},503)
         else if(mode==='denied')await reply({error:'FORBIDDEN'},403)
         else await reply({...rec,...response})
         saw++
         return true
       }
       if(mode==='lost'){await route.abort('failed');return true}
       const next={...rec,row_version:2,data:{...rec.data,...req.postDataJSON().data,overdue:false}}
       const forged={'receipt-space':{workspace_id:spaces[2].id},'receipt-record':{id:uid(1765)},'receipt-version':{row_version:1},
         'receipt-user':{created_by:uid(1880)},'receipt-stale':{row_version:3,title:'不能采信回包标题'},
         'receipt-schedule':{data:{...next.data,due_date:day}}}[mode]
       await reply({...next,...forged})
       return true
      })
      await load()
      const box=p.locator('.dt-quick textarea').first()
      await box.fill('保留当前速记')
      const defer=p.locator(taskBtn(listed)).first()
      await defer.click()
      await until(()=>saw,'requested')
      const status=p.locator('.dt-error,.dt-notice,.dt-defer-notice,.daily-board [role="alert"],.daily-board [role="status"]').filter({hasText:/已安排至|待核对|未确认|未能延期|发生变化|访问权限|未提交|已改变|已更新|无法延期|未能确认|临时|先核对|暂时无法核对|尚未提交|重新读取/})
      await until(async()=>await status.count()>0,'result')
      await wait(80)
      if(response||mode==='denied'||mode==='read-failed'){
       assert.equal(ops.length,0,'must not PATCH a record the user did not review')
       assert.equal(await p.getByText(/已安排至/).count(),0)
       if(mode==='denied')assert.equal(await p.locator('.dt-task').count(),0)
      }else{
       assert.equal(ops.length,1)
       assert.equal(ops[0].method,'PATCH')
       const sent=JSON.parse(ops[0].body)
       assert.equal(sent.base_version,1)
       assert.equal(sent.data.due_date,dayOf)
       assert.equal(sent.title,listed.title)
       assert.equal(await p.getByText(/已安排至/).count(),mode==='valid'?1:0,'status must match the receipt')
       assert.equal(await p.getByText(/不能采信回包标题/).count(),0)
       if(mode!=='valid')assert.match(await status.first().innerText(),/未确认|未能确认|待核对/)
      }
      assert.equal(calls.every(x=>x.actor===user.id),true)
      if(mode!=='denied')assert.equal(await box.inputValue(),'保留当前速记')
    })
  }
 }
 for (const w of [1440,390]){
   for(const mode of ['before-midnight','read-then-change','no-double-click','bad-receipt-time','missing-instant','wrong-instant','unexpected-date','moved-deadline','remains-due','waiting-saved','owner-block']){
    await run(w,mode,async({p,load,state,configure,ops})=>{
     const overview=state.overview
     state.overview=()=>{const view=overview();view.overdue_tasks[0].state='WAITING';return view}
     const row=state.overview().overdue_tasks[0]
     const record=todayTask(row)
     record.data={...record.data,state:'WAITING',follow_up_kind:'DATE_TIME',follow_up_local:'2026-12-14T16:15:00',
        follow_up_at:'2026-12-14T16:15:00+08:00',follow_up_timezone:'Asia/Shanghai',due_date:'2027-01-03'}
     const gate=hold()
     let get=0,csrf=0
     configure(async({key,req,reply})=>{
       if(key==='/api/v1/csrf'&&mode==='before-midnight'){
          csrf++;await gate.promise;await reply({token:'synthetic-only'});return true
       }
       if(key!==path(row.id))return false
       if(req.method()==='GET'){
          get++
          if(mode==='no-double-click'){await gate.promise}
          await reply(record)
       }else if(mode==='owner-block')await reply({error:'FORBIDDEN'},403)
       else if(mode==='read-then-change')await reply({error:'VERSION_CONFLICT'},409)
       else {
        const update=req.postDataJSON()
        const data={...record.data,...update.data,overdue:false,follow_up_at:'2026-12-16T16:15:00+08:00'}
        if(mode==='missing-instant')delete data.follow_up_at
        if(mode==='wrong-instant')data.follow_up_at='2026-12-16T08:25:00Z'
        if(mode==='unexpected-date')data.follow_up_date=dayOf
        if(mode==='moved-deadline')data.due_date='2027-01-04'
        if(mode==='remains-due')data.overdue=true
        if(mode==='bad-receipt-time')data.follow_up_local='2026-12-16T16:20:00'
        await reply({...record,row_version:2,data})
       }
       return true
     })
     await load()
     const open=p.locator(taskBtn(row)).first()
     try{
      if(mode==='no-double-click'){
        await open.evaluate(b=>{b.click();b.click()})
        await until(()=>get>0,'read')
        await wait(100)
        assert.equal(get,1);assert.equal(ops.length,0)
      }else await open.click()
      if(mode==='before-midnight'){
        await until(()=>csrf>0,'pending dispatch')
        state.day=dayOf
        await p.clock.setFixedTime(new Date(dayOf+time))
      }
     }finally{gate.release()}
     const valid=['waiting-saved','no-double-click'].includes(mode)
     if(mode==='before-midnight'){
       await until(async()=>await p.locator('.dt-dayline time').getAttribute('datetime')===dayOf,'rollover')
       await wait(120)
       assert.equal(ops.length,0)
     }else{
       await until(async()=>await p.locator('.dt-capture-notice,.dt-error,.daily-board [role=alert]').count()>0,'write result')
       assert.equal(ops.length,1)
       const data=JSON.parse(ops[0].body).data
       assert.ok(Object.keys(data).every(k=>k.startsWith('follow_up_')))
       if(mode==='owner-block')assert.equal(await p.locator('.dt-task').count(),0)
       assert.equal(data.follow_up_local,dayOf+'T16:15:00')
       assert.equal(await p.getByText(/已安排至/).count(),valid?1:0)
     }
    })
   }
 }
 }finally{await app.stop()}
 console.log(JSON.stringify({engine:app.version,passed:metrics.length,metrics,bad}))
 if(bad.length)process.exitCode=1
}
main().catch(e=>{console.error(String(e.stack).slice(0,355));process.exitCode=1})
