'use strict'
// Invoked with the isolated browser fixture. Every record and write is synthetic.
const assert=require('node:assert/strict')
const title='周复盘 · 2026-12-14 至 2026-12-20'

module.exports=async function weeklyCases({run,until,dates,user,uid,spaces,day,time,latch,wait,notes}){
  const self=spaces[2].id,header='x-mwb-expected-actor'
  const record=(content,extra={})=>({id:uid(730),workspace_id:self,created_by:user.id,record_kind:'NOTE',row_version:1,
    visibility:'OWNER_ONLY',title,content,created_at:day+time,updated_at:day+time,...extra})
  const task=(i,state='DONE',extra={})=>({...record(''),id:uid(1200+i),title:'事项 '+i,record_kind:'TASK',data:{state,...extra}})
  const projection={device_context:'',due_kind:null,due_date:null,due_at:null,follow_up_kind:null,follow_up_date:null,follow_up_at:null,planned_start_at:null,reminder_at:null,report_back_at:null,task_kind:'STANDARD',overdue:false}
  const page=(items=[],total=items.length,next_cursor=null)=>({items,total,next_cursor,has_more:!!next_cursor})
  function fixture({el,p,load,button,state},options={}){
    const wrap=el('.weekly-review'),box=wrap.locator('.week-archive'),body=box.locator('textarea'),space=box.locator('select')
    const save=box.locator('.archive-footer button'),fill=box.locator('.review-actions button').first()
    const seen=[],vault=new Map()
    const orig=state.overview
    state.overview=()=>({...orig(),review_counts:{notes_last_7:4,done_last_7:0},...options.overview})
    state.override=async ctx=>{
      const {key,url,req,reply}=ctx
      const q=url.searchParams,scope=q.get('space'),cursor=q.get('cursor'),isLookup=key==='/api/v1/notes'&&q.has('q')
      const pinned=req.headers()[header]
      if(pinned||isLookup||key==='/api/v1/actions'||req.method()!=='GET')seen.push({key,scope,pinned,method:req.method()})
      if(options.intercept&&await options.intercept({...ctx,scope,cursor,isLookup,vault,q}))return true
      if(isLookup)await reply(page(vault.has(scope)?[vault.get(scope)]:[]))
      else if(key==='/api/v1/actions')await reply(page())
      else return false
      return true
    }
    const ready=async()=>until(async()=>await body.isVisible()&&!await body.isDisabled(),'editable archive')
    const open=async()=>{
      await load()
      await button('本周复盘').click()
      await wrap.locator('.review-metrics').waitFor()
      await ready()
    }
    const switchTo=async id=>{await space.selectOption(id);await ready()}
    const text=async phrase=>box.getByText(phrase,{exact:false}).first().waitFor()
    const proof=()=>{
      assert.ok(seen.length>0)
      assert.equal(seen.every(row=>row.pinned===user.id),true,'review requests bound to original actor')
    }
    return {open,ready,wrap,box,body,space,save,fill,seen,vault,switchTo,text,proof}
  }
  for(const width of [1440,390]){
    await run('week-scoped-summary-and-drafts-'+width,width,async ui=>{
      const {open,body,fill,switchTo,seen,box,proof}=fixture(ui)
      const {button,p,ops}=ui
      await open()
      for(const [name,target] of [['等待与承诺','waiting'],['更新备忘','notes'],['完成任务','done']]){
        const jump=button('定位到'+name)
        await jump.click()
        assert.ok(await p.locator('[data-target="'+target+'"]').evaluate(n=>{
          const top=n.getBoundingClientRect().top
          return n===document.activeElement&&top>=n.closest('dialog').getBoundingClientRect().top+52&&top<innerHeight
        }))
      }
      await button('写小结').click()
      assert.equal(await body.evaluate(node=>node===document.activeElement&&node.getBoundingClientRect().top<innerHeight),true)
      await body.fill('想留下的手写部分')
      await fill.click()
      await until(async()=>(await body.inputValue()).includes('近七日复盘'),'append')
      const first=await body.inputValue()
      assert.ok(first.startsWith('想留下的手写部分'))
      assert.ok(!first.includes(notes[0].title)&&!first.includes(notes[1].title))
      assert.ok(seen.some(r=>r.scope===self&&r.key==='/api/v1/actions'))
      await fill.click();await until(async()=>!await fill.isDisabled())
      assert.equal(await body.inputValue(),first)
      await switchTo(spaces[0].id);assert.equal(await body.inputValue(),'')
      await fill.click();await until(async()=>(await body.inputValue()).includes(notes[0].title))
      assert.ok(!(await body.inputValue()).includes(notes[1].title))
      await switchTo(self);assert.equal(await body.inputValue(),first)
      await p.keyboard.press('Escape')
      await button('继续编辑').click();assert.equal(await body.inputValue(),first)
      const noOverflow=await box.evaluate(node=>node.scrollWidth<=node.clientWidth+1&&node.closest('dialog').scrollWidth<=node.closest('dialog').clientWidth+1)
      assert.equal(noOverflow,true)
      await p.keyboard.press('Escape');await button('放弃修改并离开').click()
      await box.waitFor({state:'detached'});assert.equal(ops.length,0);proof()
    })
  }
  await run('week-popstate-reminder-guard',390,async ui=>{
    const {open,body}=fixture(ui)
    const {p,button,ops}=ui
    await open();await body.fill('切换前先确认')
    await p.evaluate(()=>{history.replaceState({},'','/knowledge');history.pushState({},'','/today');history.back()})
    await button('继续编辑').click()
    assert.equal(new URL(p.url()).pathname,'/today');assert.equal(await body.inputValue(),'切换前先确认')
    await p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-open-reminder')))
    await button('继续编辑').click()
    assert.equal(new URL(p.url()).pathname,'/today');assert.equal(await body.inputValue(),'切换前先确认')
    assert.equal(ops.length,0)
  })
  await run('week-pins-done-and-waiting-pages',390,async ui=>{
    const pinned=Array.from({length:20},(_,i)=>({...record(''),title:'旧置顶 '+i,id:uid(4100+i),updated_at:dates(day,-15)+time,pinned:true}))
    const {open,wrap,proof}=fixture(ui,{overview:{review_counts:{done_last_7:31,notes_last_7:1}},intercept:async({key,q,cursor,reply,isLookup})=>{
      if(key==='/api/v1/notes'&&!isLookup&&q.get('limit')==='20'){
        await reply(cursor?page([{...record(''),title:'藏在第二页'}]):page(pinned,21,'pins'));return true
      }
      if(key!=='/api/v1/actions')return false
      const done=q.get('status')==='DONE',row=i=>done?task(i):task(100+i,'WAITING')
      await reply(cursor?page([row(31)],31):page(Array.from({length:30},(_,i)=>row(i+1)),31,done?'done':'waiting'))
      return true
    }})
    await open()
    assert.equal(await wrap.getByText('近七日没有更新的备忘。').count(),0)
    for(const name of ['备忘','等待任务','已完成任务']){
      const control=ui.button('继续读取'+name);await control.click();await control.waitFor({state:'detached'})
    }
    for(const text of ['事项 31','事项 131','藏在第二页'])await wrap.getByText(text,{exact:true}).waitFor()
    assert.equal(await wrap.getByText(/旧置顶/).count(),0);assert.equal(ui.ops.length,0);proof()
  })
  for(const mode of ['reused-cursor','loss-404','different-space','changed-total']){
    await run('week-page-'+mode,1440,async ui=>{
      const {open,wrap,body,save}=fixture(ui,{intercept:async({key,q,cursor,reply})=>{
        if(key!=='/api/v1/actions'||!q.has('task_bucket'))return false
        if(!cursor)await reply(page([task(1,'WAITING')],2,'more'))
        else if(mode==='loss-404')await reply({error:'NOT_FOUND'},404)
        else if(mode==='different-space')await reply(page([{...task(2,'WAITING'),workspace_id:uid(6201)}],2))
        else if(mode==='reused-cursor')await reply(page([task(2,'WAITING')],2,'more'))
        else await reply(page([],1))
        return true
      }})
      await open();await body.fill('续页失败保留正文')
      await ui.button('继续读取等待任务').click()
      await wrap.locator('.review-metrics').waitFor({state:'detached'})
      assert.equal(await body.inputValue(),'续页失败保留正文');assert.ok(await save.isDisabled())
      await ui.button('刷新复盘').click();await wrap.locator('.review-metrics').waitFor()
      assert.equal(await body.inputValue(),'续页失败保留正文');assert.equal(ui.ops.length,0)
    })
  }
  await run('week-commitment-coverage',1440,async ui=>{
    const rows=Array.from({length:31},(_,i)=>task(501+i,'READY',{is_commitment:true,commitment_direction:'I_PROMISED'}))
    const {open,wrap}=fixture(ui,{overview:{open_commitments:rows.map(t=>({...t,...t.data}))},intercept:async({key,q,reply})=>{
      if(key!=='/api/v1/actions'||!q.has('task_bucket'))return false
      await reply(page(rows.slice(0,30),31,'last'));return true
    }})
    await open()
    assert.equal(await ui.button('继续读取等待任务').count(),0)
    assert.equal(await wrap.getByText(/^事项 /).count(),31)
  })
  await run('week-shared-note-frozen',390,async ui=>{
    const {open,body,vault,fill,save,text}=fixture(ui)
    vault.set(self,record('原稿',{visibility:'WORKSPACE_MEMBERS'}))
    await open();await text('同名备忘对空间成员可见')
    assert.equal(await body.inputValue(),'原稿');assert.ok(await body.evaluate(el=>el.readOnly))
    assert.ok(await fill.isDisabled()&&await save.isDisabled());assert.equal(ui.ops.length,0)
  })
  await run('week-read-failure-retry',1440,async ui=>{
    let fail=true
    const {open,body,save,ready,text}=fixture(ui,{intercept:async({isLookup,reply})=>{
      if(isLookup&&fail){fail=false;await reply({error:'INTERNAL_ERROR'},500);return true}
      return false
    }})
    await open();await text('读取已存复盘失败')
    assert.ok(await save.isDisabled());await ui.button('重读已存备忘').click()
    await ready();await body.fill('回到正文');assert.ok(!await save.isDisabled());assert.equal(ui.ops.length,0)
  })
  await run('week-first-create-and-update',390,async ui=>{
    const {open,body,save,text,proof}=fixture(ui,{intercept:async({key,req,vault,reply})=>{
      if(req.method()==='GET')return false
      const payload=req.postDataJSON()
      assert.equal(key,'/api/v1/workspaces/'+self+'/records'+(vault.has(self)?'/'+uid(730):''))
      const n=record(payload.content,{row_version:vault.has(self)?2:1})
      vault.set(self,n);await reply(n);return true
    }})
    await open()
    for(const s of ['第一版','第二版']){
      await body.fill(s);await save.click();await text('已保存本周复盘备忘')
      await until(async()=>!await body.isDisabled()&&await save.isDisabled())
    }
    assert.deepEqual(ui.ops.map(op=>op.method),['POST','PATCH'])
    assert.equal(ui.quickBody(0).title,title);assert.equal(ui.quickBody(1).base_version,1)
    assert.equal(ui.quickBody(1).visibility,'OWNER_ONLY');assert.notEqual(ui.ops[0].key,ui.ops[1].key);proof()
  })
  await run('week-stale-receipt',1440,async ui=>{
    const {open,body,save,vault,box,proof}=fixture(ui,{intercept:async({req,vault,reply})=>{
      if(req.method()!=='PATCH')return false
      vault.set(self,record('另一窗口第三版',{row_version:3}))
      await reply(record('第二版',{row_version:2}));return true
    }})
    vault.set(self,record('初稿'))
    await open();await body.fill('第二版');await save.click()
    await ui.button('确认更新此版').waitFor()
    await box.locator('summary').click()
    await box.getByText('另一窗口第三版').waitFor()
    assert.equal(await body.inputValue(),'第二版');assert.equal(ui.ops.length,1);proof()
  })
  await run('week-deleted-at-save-explicit-recreate',390,async ui=>{
    const {open,body,save,vault,text,proof}=fixture(ui,{intercept:async({req,vault,reply})=>{
      if(req.method()==='GET')return false
      if(req.method()==='PATCH'){vault.delete(self);await reply({error:'NOT_FOUND'},404)}
      else{const fresh=record('保留我的改动',{id:uid(735)});vault.set(self,fresh);await reply(fresh)}
      return true
    }})
    vault.set(self,record('原版'));await open();await body.fill('保留我的改动');await save.click()
    await ui.button('确认新建备忘').waitFor();assert.equal(ui.ops.length,1);assert.equal(await body.inputValue(),'保留我的改动')
    await ui.button('确认新建备忘').click();await text('已保存本周复盘备忘')
    assert.deepEqual(ui.ops.map(op=>op.method),['PATCH','POST']);proof()
  })
  await run('week-renamed-old-create-receipt',390,async ui=>{
    const {open,body,save,text,proof}=fixture(ui,{intercept:async({req,vault,reply})=>{
      if(req.method()!=='POST')return false
      // The historical successful note was renamed. A lookup by title is empty.
      if(ui.ops.length===1)await reply(record('同名同文'))
      else{
        const fresh=record('同名同文',{id:uid(799)})
        vault.set(self,fresh);await reply(fresh)
      }
      return true
    }})
    await open();await body.fill('同名同文');await save.click()
    await ui.button('确认新建备忘').waitFor()
    assert.equal(await body.inputValue(),'同名同文');assert.equal(ui.ops.length,1)
    await save.click();await text('已保存本周复盘备忘')
    assert.equal(ui.ops.length,2);assert.notEqual(ui.ops[0].key,ui.ops[1].key);proof()
  })
  await run('week-first-writer-in-other-tab',1440,async ui=>{
    const {open,body,save,vault,text,proof}=fixture(ui)
    await open();await body.fill('我的版本');vault.set(self,record('有人先保存'))
    await save.click();await text('已存版本发生变化')
    assert.equal(await body.inputValue(),'我的版本');assert.equal(ui.ops.length,0);proof()
  })
  await run('week-midnight-requires-refresh',390,async ui=>{
    const {open,body,save,fill,box}=fixture(ui)
    await open();await body.fill('旧周的手记');await ui.next(dates(day,6));await save.click()
    await box.getByText(/日期已变化|已跨周/).first().waitFor()
    assert.equal(await body.inputValue(),'旧周的手记');assert.equal(ui.ops.length,0)
    await ui.button('刷新复盘').click()
    await box.getByText(/已跨周/).first().waitFor()
    assert.ok(await fill.isDisabled());assert.equal(await body.inputValue(),'旧周的手记')
  })
  const attempts=[];let stored,readyTabs=0
  await Promise.all(['original-tab','new-tab'].map((kind,i)=>run('week-simultaneous-create-'+kind,i?390:1440,async ui=>{
    const {open,body,save,vault,text,proof}=fixture(ui,{intercept:async({req,key,reply,scope,isLookup})=>{
      if(req.method()==='POST'){
        attempts.push(req.headers()['idempotency-key'])
        await until(()=>attempts.length===2,'both tabs wrote')
        if(!stored)stored=record('共同手记')
        await reply(stored);return true
      }
      if(isLookup&&stored){await reply(page([stored]));return true}
      return false
    }})
    if(!i)vault.set(self,record('手工创建的旧周记'))
    await open();await body.fill('共同手记')
    if(!i){
      vault.delete(self)
      await save.click()
      await ui.button('确认新建备忘').waitFor()
    }
    readyTabs++;await until(()=>readyTabs===2,'two drafts')
    await save.click();await text('已保存本周复盘备忘');proof()
    assert.equal(attempts.length,2);assert.ok(attempts[0]);assert.equal(attempts[0],attempts[1])
  })))
  for(const change of ['clock','timezone']){
    await run('week-midflight-'+change,390,async ui=>{
      const gate=latch();let requested=false
      const {open,body,save}=fixture(ui,{intercept:async({key,reply})=>{
        if(key!=='/api/v1/csrf')return false
        requested=true;await gate.pending;await reply({token:'synthetic-only'});return true
      }})
      try{
        await open();await body.fill('同步返回前业务日变化');await save.click()
        await until(()=>requested)
        if(change==='clock')await ui.next(dates(day,6))
        else{
          ui.state.user={...user,timezone:'America/Los_Angeles'}
          const before=ui.cnt('/api/v1/workspaces')
          await ui.p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
          await until(()=>ui.cnt('/api/v1/workspaces')>before)
          await wait(120)
        }
      }finally{gate.release()}
      await until(async()=>!await body.isDisabled())
      assert.equal(await body.inputValue(),'同步返回前业务日变化');assert.equal(ui.ops.length,0)
    })
  }
  await run('today-future-focus-no-false-defer',1440,async ui=>{
    const original=task(21,'READY',{...projection,due_kind:'DATE_ONLY',due_date:'2027-02-01',due_timezone:user.timezone})
    const focused={...original,...original.data,today_focus_rank:1,focus_rank:1,device_context:''}
    fixture(ui,{overview:{focus_tasks:[focused],today_tasks:[focused]},intercept:async({key,req,reply})=>{
      if(req.method()==='GET'&&key==='/api/v1/actions/'+original.id){await reply(original);return true}
      return false
    }})
    await ui.load();await ui.el('[data-task="'+focused.id+'"] .dt-task-defer button').first().click()
    await ui.p.getByText(/更晚|未改动/).first().waitFor()
    assert.equal(ui.ops.length,0);assert.equal(await ui.p.getByText(/已安排至 2026-12-16/).count(),0)
  })
  await run('week-reopen-owner',390,async ui=>{
    const original=task(11)
    const {open,proof}=fixture(ui,{overview:{review_counts:{done_last_7:1,notes_last_7:4}},intercept:async({key,q,req,reply})=>{
      if(key==='/api/v1/actions'&&q.has('status'))await reply(page([original]))
      else if(key==='/api/v1/actions/'+original.id+'/transition')await reply({...original,row_version:2,data:{state:'READY'}})
      else return false
      return true
    }})
    await open();await ui.button('重新打开').click()
    await until(()=>ui.ops.length===1)
    assert.equal(ui.quickBody(0).base_version,1);assert.equal(ui.quickBody(0).state,'READY');proof()
  })
  for(const mode of ['weekly-dates','weekly-times','weekly-stale','weekly-unknown','weekly-rejected','today-bulk','today-single']){
    await run('defer-protect-deadline-'+mode,mode.includes('times')?390:1440,async ui=>{
      const timed=mode.includes('times')
      const waiting=task(17,'WAITING',{...projection,overdue:true,is_commitment:false,
        due_kind:timed?'DATE_TIME':'DATE_ONLY',due_timezone:'Asia/Shanghai',
        due_date:timed?null:'2027-01-19',due_local:timed?'2027-01-19T18:15:00':null,due_at:timed?'2027-01-19T18:15:00+08:00':null,
        follow_up_kind:timed?'DATE_TIME':'DATE_ONLY',follow_up_timezone:'Asia/Shanghai',
        follow_up_date:timed?null:dates(day,-1),follow_up_local:timed?'2026-12-14T16:15:00':null,follow_up_at:timed?'2026-12-14T16:15:00+08:00':null})
      const future=task(18,'WAITING',{due_kind:'DATE_ONLY',due_date:'2027-01-20'})
      const overdue={...waiting,...waiting.data,due_label:'已逾期 1 天',device_context:''}
      const originalPath='/api/v1/actions/'+waiting.id
      const {open,wrap,proof}=fixture(ui,{overview:{overdue_tasks:[overdue]},intercept:async({key,q,req,reply})=>{
        if(key==='/api/v1/actions'&&q.has('task_bucket'))await reply(page([waiting,future]))
        else if(key===originalPath&&req.method()==='GET')await reply(mode==='weekly-stale'?{...waiting,row_version:2}:waiting)
        else if(key===originalPath&&req.method()==='PATCH'){
          if(mode==='weekly-unknown')await reply({error:'UNAVAILABLE'},503)
          else if(mode==='weekly-rejected')await reply({error:'VERSION_CONFLICT'},409)
          else await reply({...waiting,row_version:2,data:{...waiting.data,...req.postDataJSON().data,
            follow_up_at:timed?'2026-12-16T16:15:00+08:00':null,overdue:false}})
        }
        else return false
        return true
      }})
      if(mode.startsWith('weekly')){
        await open()
        await wrap.getByRole('button',{name:/顺延明天|跟进改到明天/}).first().click()
        if(mode==='weekly-stale'){
          await until(()=>ui.cnt(originalPath)===1)
          await wrap.getByRole('alert').filter({hasText:/已有更新/}).waitFor()
          await wait(200);assert.equal(ui.ops.length,0)
          assert.match(await wrap.getByRole('alert').first().innerText(),/已有更新/)
          return
        }
      }else{
        await ui.load()
        if(mode==='today-bulk')await ui.button('全部顺延明天').click()
        else await ui.el('[data-task="'+waiting.id+'"] .dt-task-defer button').first().click()
      }
      await until(()=>ui.ops.length>0);assert.equal(ui.ops.length,1)
      const patch=ui.quickBody(0).data
      assert.ok(Object.keys(patch).every(k=>k.startsWith('follow_up_')))
      const data={...waiting.data,...patch}
      assert.equal(data.due_at,waiting.data.due_at)
      assert.equal(data.due_kind,waiting.data.due_kind)
      assert.equal(data.due_date,waiting.data.due_date)
      assert.equal(data.due_local,waiting.data.due_local)
      if(timed)assert.equal(data.follow_up_local,'2026-12-16T16:15:00')
      else assert.equal(data.follow_up_date,'2026-12-16')
      if(mode==='weekly-unknown'||mode==='weekly-rejected'){
        const warning=wrap.getByRole('alert').filter({hasText:mode==='weekly-unknown'?/未确认/:/已有更新/})
        await warning.waitFor();await wait(200)
        assert.doesNotMatch(await warning.innerText(),/顺延失败|已顺延|VERSION_CONFLICT|UNAVAILABLE/)
        assert.equal(await wrap.getByText('已顺延到明天').count(),0)
      }else if(mode.startsWith('weekly')){
        await wrap.getByText('已顺延到明天').waitFor()
        proof()
        assert.equal(await wrap.locator('.review-row').filter({hasText:future.title}).getByRole('button',{name:/顺延/}).count(),0)
      }
    })
  }
  await run('week-session-change-during-csrf',1440,async ui=>{
    const gate=latch();let waiting=false
    const {open,body,save,wrap}=fixture(ui,{intercept:async({key,reply})=>{
      if(key!=='/api/v1/csrf')return false
      waiting=true;await gate.pending;await reply({token:'synthetic-only'});return true
    }})
    try{
      await open();await body.fill('不应越过账户边界');await save.click();await until(()=>waiting)
      await ui.p.keyboard.press('Escape');assert.ok(await wrap.isVisible())
      ui.state.user={...user,id:uid(2)}
      await ui.p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
      await wrap.waitFor({state:'detached'})
    }finally{gate.release()}
    await wait(120);assert.equal(ui.ops.length,0)
  })
}
