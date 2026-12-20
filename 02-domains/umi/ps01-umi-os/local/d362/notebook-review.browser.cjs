'use strict'
// Synthetic notebook screens. The shared harness rejects non-fixture APIs,
// external requests, downloads and service workers. No data or account on disk.
const assert=require('node:assert/strict')
const {start,user,spaces,uid,day}=require('./today-board.browser.cjs')
const sample=i=>({
 id:uid(8100+i),workspace_id:spaces[i%spaces.length].id,created_by:user.id,
 record_kind:'NOTE',title:['春季打样 · 材料清单','读书摘记 · 关于取舍','周六的出行安排','日常复盘','入园前准备'][i%5],
 content:'第 '+(i+1)+' 份。'+(i%2?'九点去图书馆，记得带上要还的书。':'比较两种表面处理的效果，再和上周的样板放在一起。'),
 visibility:i%7?'OWNER_ONLY':'WORKSPACE_MEMBERS',sensitivity:'S1',is_synthetic:true,
 row_version:1,created_at:day+'T07:30:00+08:00',updated_at:day+'T08:00:00+08:00',trashed_at:null
})
const route=(p,path)=>p.evaluate(to=>{history.pushState({},'',to);dispatchEvent(new PopStateEvent('popstate'))},path)
const visible=async loc=>loc.waitFor({state:'visible'})
const untilCount=(p,n)=>p.waitForFunction(size=>document.querySelectorAll('.note-row').length===size,n)
const checked=p=>p.locator('.selection-target input:checked').count()
const panel='dialog[aria-label="核对已选备忘"][open]'
const reviewIds=d=>d.locator('.nb-review-item .nb-unpick').evaluateAll(els=>els.map(el=>el.dataset.pick))
const button=(within,name)=>within.getByRole('button',{name,exact:true})
async function layout(p,selector){
 const result=await p.locator(selector).evaluate(el=>{
  const box=el.getBoundingClientRect(),w=document.documentElement.clientWidth
  const inside=[...el.querySelectorAll('button:not([disabled])')].every(b=>{
    const r=b.getBoundingClientRect()
    return r.width>=39&&r.height>=39&&r.left>=-1&&r.right<=w+1&&r.bottom<=innerHeight+1&&r.top>=-1&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
  })
  return {fit:box.left>=-1&&box.right<=w+1&&box.top>=-1&&box.bottom<=innerHeight+1&&document.documentElement.scrollWidth<=innerWidth+1,inside}
 })
 assert.deepEqual(result,{fit:true,inside:true},selector)
}

async function main(){
 const app=await start()
 const log=[]
 async function run(name,w,h,test){
  const v=await app.scene(w,h)
  const {page:p,state}=v
  const data=Array.from({length:63},(_,i)=>sample(i))
  data[2].title='长标题'.repeat(75)
  data[6]={...data[6],created_by:uid(442),visibility:'WORKSPACE_MEMBERS'}
  const writes=[],scripts=[],requests=[],holds=[]
  let opened=false,fail=false
  p.on('response',r=>{if(r.request().resourceType()==='script')scripts.push(r.body().then(b=>b.length,()=>0))})
  state.override=async({key,req,url,reply})=>{
   if(req.method()!=='GET'){writes.push(key);await reply({},405);return true}
   if(key==='/api/v1/me'){await reply({access:'profile-spaces-v1',profile:state.user,spaces:state.spaces});return true}
   if(key==='/api/umi/commands'){await reply({flags:{personas:false,inbox:false,redTeam:false},tasks:[]});return true}
   if(key==='/api/v1/notes/recent'){await reply({items:[]});return true}
   if(!opened)return false
   const first=data[0]
   if(key==='/api/v1/workspaces/'+first.workspace_id+'/records/'+first.id+'/sharing'){
    await reply({id:first.id,workspace_id:first.workspace_id,shared_member_count:2});return true
   }
   if(key==='/api/v1/notes'){
    const start=Number(url.searchParams.get('cursor')||0)
    const items=data.slice(start,start+30)
    const next=start+30<data.length?String(start+30):null
    requests.push(start)
    if(fail){fail=false;await reply({error:'FIXTURE_UNAVAILABLE'},503);return true}
    await reply({items,next_cursor:next,has_more:!!next})
    return true
   }
   return false
  }
  const notes=()=>{opened=true;return route(p,'/notes')}
  const hold=()=>{
    let release
    const wait=new Promise(resolve=>{release=resolve})
    holds.push(release)
    return {wait,release}
  }
  try{
   await v.load()
   const initial=await Promise.all(scripts)
   assert.equal(initial.length,1)
   assert.ok(initial[0]>240000&&initial[0]<595000)
   await test({p,notes,w,h,data,hold,requests,initial,fault:()=>{fail=true}})
   assert.deepEqual([writes,v.errors,v.external,v.unexpected,v.operations],[[],[],[],[],[]])
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
   log.push({name,w,h,reads:requests.length,scripts:await Promise.all(scripts)})
  }catch(e){
   console.error('Failed',name,w,h)
   throw e
  }finally{
   holds.forEach(f=>f())
   await v.close()
  }
 }
 try{
  for(const width of [1440,390]){
   await run('refresh-before-next',width,844,async({p,notes,requests,data,fault})=>{
    data[6]=sample(6)
    await notes();await untilCount(p,30)
    await button(p,'批量选择').click()
    await p.locator('.selection-target input').nth(1).check()
    data[1]={...data[1],title:'另一端更正了标题',row_version:2}
    fault()
    await p.evaluate(()=>dispatchEvent(new Event('mwb-data-synced')))
    await visible(p.locator('.book-issue'))
    const next=p.locator('button.load-more')
    await visible(next)
    assert(await next.isDisabled(),'a failed first page must not be cleared by loading the next one')
    await next.evaluate(el=>el.click())
    assert.deepEqual(requests,[0,0])
    assert(await button(p,'核对已选备忘').isDisabled())
    await button(p,'重新读取').click()
    await visible(p.locator('.note-title',{hasText:data[1].title}))
    assert.equal(await checked(p),0)
    assert(await next.isEnabled())
    await next.click();await untilCount(p,60)
    assert.deepEqual(requests,[0,0,0,30])
    assert(await button(p,'将所选移至回收站').isDisabled())
   })
   await run('list-failure-before-confirm',width,844,async({p,notes,requests,fault})=>{
    await notes();await untilCount(p,30)
    await button(p,'批量选择').click()
    await p.locator('.selection-target input').nth(1).check()
    await button(p,'将所选移至回收站').click()
    const confirm=button(p,'确认移至回收站')
    await visible(confirm)
    fault()
    await p.evaluate(()=>dispatchEvent(new Event('mwb-data-synced')))
    await visible(p.locator('.book-issue').filter({hasText:'暂时无法读取备忘'}))
    assert.equal(requests.length,2)
    assert.equal(await confirm.isVisible(),false,'Read failure must revoke the old confirmation')
    assert.equal(await p.locator('dialog[open]').count(),0)
    assert(await button(p,'将所选移至回收站').isDisabled())
    await button(p,'重新读取').click()
    await p.locator('.book-issue').first().waitFor({state:'hidden'})
    assert.equal(await p.locator('dialog[open]').count(),0)
    assert.equal(await checked(p),1)
    await button(p,'将所选移至回收站').click()
    await visible(confirm)
    await button(p,'取消').click()
    assert.equal(requests.length,3)
   })
  }
  for(const width of [1440,390]){
   for(const event of ['abort','escape','leave']){
    await run('late-review-'+event,width,844,async({p,notes,requests,hold})=>{
     const gate=hold()
     let hits=0
     await p.route('**/assets/desk-sections-*.js*',async r=>{
      if(++hits===1){
       if(event==='abort'){await r.abort('failed');return}
       await gate.wait
      }
      await r.fallback()
     })
     await notes();await untilCount(p,30)
     await p.keyboard.press('/')
     const search=p.getByRole('textbox',{name:'搜索当前范围'})
     assert(await search.evaluate(el=>document.activeElement===el))
     assert.equal(hits,0,'reading notes must not require the extra module')
     await button(p,'批量选择').click()
     await p.locator('.selection-target input').nth(1).check()
     await button(p,'核对已选备忘').click()
     await visible(p.locator('dialog.mwb-desk-dialog[open]'))
     await p.keyboard.press('Control+k')
     assert.equal(await p.locator('.mwb-cmdk').count(),0)
     assert.equal(await checked(p),1)
     if(event==='abort'){
      const retry=button(p,'重新加载核对已选备忘')
      await visible(retry)
      await retry.click()
      await visible(p.locator(panel))
      assert.equal(hits,2)
      await button(p,'完成核对').click()
     }else{
      if(event==='escape')await p.keyboard.press('Escape')
      else await route(p,'/today')
      await p.locator('dialog[open]').waitFor({state:'hidden'})
      const origin=new URL(p.url()).origin
      const loaded=p.waitForResponse(r=>{
       const url=new URL(r.url())
       return url.origin===origin&&/^\/assets\/desk-sections-[a-z0-9_-]+\.js$/i.test(url.pathname)
      })
      gate.release()
      const asset=await loaded
      assert.equal(asset.status(),200)
      await asset.finished()
      await p.evaluate(async url=>{
       const asset=new URL(url)
       if(asset.origin!==location.origin||!/^\/assets\/desk-sections-[a-z0-9_-]+\.js$/i.test(asset.pathname))throw Error('Unexpected local module')
       await import(asset.href)
       await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))
      },asset.url())
      assert.equal(hits,1,'completed the existing local module')
      assert.equal(await p.locator('dialog[open]').count(),0)
      if(event==='leave'){
       await visible(p.locator('.dt-tasks'))
       await visible(p.locator('.umi-watch-strip'))
       assert.equal(await p.locator('dialog[open]').count(),0)
       await notes();await untilCount(p,30)
       await button(p,'批量选择').click()
       await visible(p.locator('.nb-pick'))
       assert.equal(await checked(p),0)
       assert.equal(await p.locator('dialog[open]').count(),0)
       await p.locator('.selection-target input').nth(2).check()
       await button(p,'核对已选备忘').click()
       await visible(p.locator(panel))
       assert.deepEqual(await reviewIds(p.locator(panel)),[sample(2).id])
       await button(p,'完成核对').click()
       assert.equal(hits,1)
       return
      }
     }
     assert.equal(await checked(p),1)
     assert.deepEqual(requests,[0])
     await button(p,'核对已选备忘').click()
     const d=p.locator(panel)
     await visible(d)
     await d.locator('.nb-unpick').click()
     await d.waitFor({state:'hidden'})
     assert.equal(await checked(p),0)
     assert(await button(p,'将所选移至回收站').isDisabled())
     await p.waitForFunction(()=>document.activeElement?.matches('.nb-end'))
    })
   }
   await run('same-route',width,844,async({p,notes})=>{
    await notes();await untilCount(p,30)
    await button(p,'批量选择').click()
    await p.locator('.selection-target input').first().check()
    await route(p,'/notes')
    await p.locator('.nb-pick').waitFor({state:'hidden'})
    await untilCount(p,30)
    assert.equal(await p.locator('.note-row.is-selected').count(),0)
    await button(p,'批量选择').click()
    await visible(p.locator('.nb-pick'))
    assert.equal(await checked(p),0)
    assert(await button(p,'核对已选备忘').isDisabled())
    await p.locator('.selection-target input').first().check()
    await button(p,'将所选移至回收站').click()
    await visible(p.locator('dialog[open]'))
    await route(p,'/notes')
    await p.locator('dialog[open]').waitFor({state:'hidden'})
    await untilCount(p,30)
    await button(p,'批量选择').click()
    assert.equal(await checked(p),0)
   })
  }
  for(const [w,h] of [[1440,900],[1060,782],[768,1024],[390,844],[360,740],[320,720],[844,390],[667,320]]){
   await run('review',w,h,async({p,notes,requests})=>{
    await notes();await untilCount(p,30)
    await button(p,'批量选择').click()
    const pick=p.locator('.selection-target input')
    assert.equal(await pick.count(),29)
    assert.equal(await p.locator('.note-row').nth(6).locator('input').count(),0)
    await pick.first().check()
    await pick.nth(2).check()
    await p.locator('.load-more').click()
    await untilCount(p,60)
    await pick.last().check()
    assert.equal(await checked(p),3)
    const bar=p.locator('.nb-pick')
    await layout(p,'.nb-pick')
    const open=button(bar,'核对已选备忘')
    assert(await open.isVisible(),'Review picks from the sticky bar')
    assert(await button(bar,'退出选择').isVisible())
    const at=await p.evaluate(()=>window.scrollY)
    await open.click()
    const d=p.locator(panel)
    await visible(d)
    const rows=d.locator('.nb-review-item')
    assert.equal(await rows.count(),3)
    assert.match(await rows.first().innerText(),/共享/)
    assert.match(await rows.last().innerText(),/第 60 份/)
    assert.equal(await d.getByText('将所选移至回收站').count(),0)
    assert.equal(await d.evaluate(n=>n.scrollWidth<=n.clientWidth+1),true)
    const unpick=d.locator('.nb-unpick')
    await unpick.nth(1).click()
    assert.equal(await rows.count(),2)
    assert.equal(await checked(p),2)
    assert.match(await rows.last().innerText(),/第 60 份/)
    await p.keyboard.press('Escape')
    await d.waitFor({state:'hidden'})
    await p.waitForFunction(()=>document.activeElement?.matches('.nb-pick .nb-check'))
    assert(Math.abs(await p.evaluate(()=>window.scrollY)-at)<4,'no scroll reset')
    assert.deepEqual(requests,[0,30])
    await button(bar,'退出选择').click()
    await bar.waitFor({state:'hidden'})
    assert.equal(await checked(p),0)
    assert.equal(await p.locator('.note-row').count(),60)
    await button(p,'批量选择').click()
    assert.equal(await checked(p),0)
   })
  }
  for (const width of [1440,390,320,667]){
   await run('refresh',width,844,async({p,notes,data})=>{
    await notes();await untilCount(p,30)
    await button(p,'批量选择').click()
    await p.locator('.selection-target input').first().check()
    await button(p,'核对已选备忘').click()
    const d=p.locator(panel)
    await visible(d)
    data[0]={...data[0],title:'另一窗口已更新',row_version:2}
    await p.evaluate(()=>dispatchEvent(new Event('mwb-data-synced')))
    await d.waitFor({state:'hidden'})
    await visible(p.locator('.note-title',{hasText:data[0].title}))
    assert.equal(await checked(p),0)
    assert(await button(p,'将所选移至回收站').isDisabled())
   })
   await run('long-list',width,844,async({p,notes,data,requests})=>{
    for(let i=data.length;i<180;i++)data.push(i%8===0?{...sample(i),content:''}:sample(i))
    await notes();await untilCount(p,30)
    for(let count=60;count<=180;count+=30){
     await p.locator('button.load-more').click()
     await untilCount(p,count)
    }
    const all=p.locator('.note-row')
    const target=all.nth(93)
    const more=target.locator('.nb-more')
    await more.evaluate(b=>b.scrollIntoView({block:'center',behavior:'instant'}))
    await more.focus()
    await p.keyboard.press('Enter')
    const menu=target.locator('.more-menu')
    await visible(menu)
    assert(await menu.locator('button').first().evaluate(b=>{
     const r=b.getBoundingClientRect()
     return r.width>0&&b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
    }),'unclipped actions')
    await p.keyboard.press('Escape')
    await menu.waitFor({state:'hidden'})
    assert(await more.evaluate(b=>b===document.activeElement))
    await button(p,'批量选择').click()
    for(const i of [179,80,93,1]){
     const row=all.nth(i)
     await row.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
     await row.locator('input').focus()
     await p.keyboard.press('Space')
     assert(await row.locator('input').isChecked())
     const active=await row.evaluate(async el=>{
      await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)))
      const b=el.querySelector('input'),r=b.getBoundingClientRect()
      return el.dataset.recordId&&document.activeElement===b&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b
     })
     assert.equal(active,true,'focused input remains reachable')
     await layout(p,'.nb-pick')
    }
    await button(p,'核对已选备忘').click()
    const d=p.locator(panel)
    await visible(d)
    assert.deepEqual(await reviewIds(d),[1,80,93,179].map(i=>sample(i).id))
    await button(d,'完成核对').click()
    assert.deepEqual(requests,[0,30,60,90,120,150])
   })
   await run('same-title',width,844,async({p,notes,data})=>{
    const prefix='看起来完全相同的备忘。'.repeat(60)
    for(const i of [0,1])data[i]={...data[0],id:sample(i).id,content:prefix+'\n'+(i?'远足':'写生')}
    await notes();await untilCount(p,30)
    await button(p,'批量选择').click()
    const checks=p.locator('.selection-target input')
    await checks.first().check()
    await checks.nth(1).check()
    await button(p,'核对已选备忘').click()
    const d=p.locator(panel)
    await visible(d)
    assert.equal(await d.locator('.nb-original').count(),0)
    const first=d.locator('summary').first()
    await first.click()
    await visible(d.locator('.nb-original'))
    assert.equal(await d.locator('.nb-original').innerText(),data[0].content)
    await first.click()
    await d.locator('.nb-original').waitFor({state:'detached'})
    await d.locator('summary').last().click()
    await visible(d.locator('.nb-original'))
    assert.equal(await d.locator('.nb-original').innerText(),data[1].content)
    assert(await d.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
    await d.locator('.nb-unpick').last().click()
    assert.deepEqual(await reviewIds(d),[sample(0).id])
    await button(d,'完成核对').click()
   })
   await run('menu-return',width,844,async({p,notes})=>{
    await notes();await untilCount(p,30)
    const first=p.locator('.nb-more').first()
    await first.click()
    await button(p.locator('.more-menu'),'移至回收站').click()
    await visible(p.locator('dialog[open]'))
    await button(p,'取消').click()
    await p.waitForFunction(()=>document.activeElement===document.querySelector('.nb-more'))
   })
   await run('full',width,width===667?320:844,async({p,notes,requests})=>{
    await notes();await untilCount(p,30)
    await button(p,'批量选择').click()
    await p.locator('.load-more').click();await untilCount(p,60)
    const pick=p.locator('.selection-target input')
    await pick.evaluateAll(els=>{for(const b of els.slice(0,51))b.click()})
    assert.equal(await checked(p),50)
    assert(await pick.last().isDisabled())
    const pickedIds=()=>p.locator('.note-row.is-selected').evaluateAll(els=>els.map(el=>el.dataset.recordId))
    const first50=Array.from({length:51},(_,i)=>sample(i).id).filter((_,i)=>i!==6)
    assert.deepEqual(await pickedIds(),first50)
    await layout(p,'.nb-pick')
    await button(p,'核对已选备忘').click()
    const d=p.locator(panel)
    await visible(d)
    const rows=d.locator('.nb-review-item')
    assert.equal(await rows.count(),50)
    assert.deepEqual(await reviewIds(d),first50)
    await d.locator('.nb-unpick').last().scrollIntoViewIfNeeded()
    assert(await d.evaluate(n=>{
     const r=n.getBoundingClientRect()
     return r.x>=0&&r.right<=innerWidth+1&&r.y>=0&&r.bottom<=innerHeight+1&&n.scrollWidth<=n.clientWidth+1
    }))
    await layout(p,panel+' footer')
    await layout(p,panel+' .nb-review-item:last-child')
    await d.locator('.nb-unpick').last().click()
    assert.equal(await rows.count(),49)
    assert.deepEqual(await pickedIds(),first50.slice(0,49))
    assert.deepEqual(await reviewIds(d),first50.slice(0,49))
    await button(d,'完成核对').click()
    assert(await pick.last().isEnabled())
    await pick.last().check()
    assert.equal(await checked(p),50)
    await button(p,'核对已选备忘').click()
    assert.equal(await rows.count(),50)
    assert.match(await rows.last().innerText(),/第 60 份/)
    const expected=[...first50.slice(0,49),sample(59).id]
    assert.deepEqual(await pickedIds(),expected)
    assert.deepEqual(await reviewIds(d),expected)
    await p.evaluate(()=>dispatchEvent(new Event('pagehide')))
    await d.waitFor({state:'hidden'})
    assert.equal(await p.locator('dialog.nb-review').count(),0)
    assert.deepEqual(requests,[0,30])
    const second=p.waitForResponse(r=>{
     const url=new URL(r.url())
     return url.pathname==='/api/v1/notes'&&url.searchParams.get('cursor')==='30'
    })
    await p.evaluate(()=>dispatchEvent(new Event('pageshow')))
    assert.equal((await second).status(),200)
    await untilCount(p,60)
    await visible(p.locator('button.nb-check:enabled'))
    assert.deepEqual(requests,[0,30,0,30])
    assert.deepEqual(await pickedIds(),expected)
    assert.equal(await p.locator('dialog.nb-review').count(),0)
    await button(p,'核对已选备忘').click()
    await visible(d)
    assert.deepEqual(await reviewIds(d),expected)
    await button(d,'完成核对').click()
    assert.deepEqual(requests,[0,30,0,30])
   })
  }
 }finally{await app.stop()}
 console.log(JSON.stringify({engine:app.version,passed:log.length,log}))
}
main().catch(e=>{console.error(e);process.exitCode=1})
