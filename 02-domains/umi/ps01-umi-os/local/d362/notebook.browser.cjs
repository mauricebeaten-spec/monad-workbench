'use strict'
// Ephemeral Edge, synthetic routes. No user database or account.
const {start,user,spaces,uid,day}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const deferred=()=>{let release;const promise=new Promise(r=>release=r);return {release,promise}}
async function until(check,label,ms=3800){
 const end=Date.now()+ms
 while(!await check()){if(Date.now()>end)throw Error('timeout '+label);await wait(28)}
}
const page=(items=[],next_cursor=null)=>({items,next_cursor,has_more:!!next_cursor})
const note=(n,extra={})=>({id:uid(5000+n),workspace_id:spaces[0].id,created_by:user.id,record_kind:'NOTE',
 title:'检查样品尺寸 '+(n+1),content:'新的手记 · 第 '+(n+1)+' 版。',visibility:'OWNER_ONLY',sensitivity:'S1',is_synthetic:true,
 row_version:1,created_at:day+'T07:30:00+08:00',updated_at:day+'T08:00:00+08:00',trashed_at:null,...extra})
const batch=(n=30,offset=0)=>Array.from({length:n},(_,i)=>note(i+offset))
const record=n=>'/api/v1/workspaces/'+n.workspace_id+'/records/'+n.id
const list='/api/v1/notes',me='/api/v1/me'
const routeTo=(p,path)=>p.evaluate(path=>{history.pushState({},'',path);window.dispatchEvent(new PopStateEvent('popstate'))},path)
const refresh=p=>p.evaluate(()=>window.dispatchEvent(new Event('mwb-data-synced')))
const buttons=(p,name)=>p.getByRole('button',{name,exact:true})
const editor=p=>p.locator('textarea[name="content"]')
const input=p=>p.getByRole('textbox',{name:'搜索当前范围'})
const count=(p,n)=>until(async()=>await p.locator('.note-list .note-row').count()===n,'row count '+n)
const large='标'.repeat(235)+'表格😀尾'
const cases=[],bad=[]
async function main(){
 const app=await start()
 async function run(label,width,fn,height=width<600?844:900){
  const view=await app.scene(width,height), {state,page:p,operations:ops}=view
  const calls=[],issues=[],gates=[]
  p.setDefaultTimeout(4000)
  const memo=note(0)
  const data={items:[memo],recent:[]}
  const latch=()=>{const g=deferred();gates.push(g);return g}
  let custom=async()=>false,opened=false
  const configure=fn=>{custom=fn}
  const readCount=()=>calls.filter(k=>k.key===list).length
  const open=async(path='/notes')=>{
    await view.load()
    await p.locator('.daily-board .dt-quick textarea').waitFor()
    await p.locator('.dt-note').first().waitFor()
    opened=true
    await routeTo(p,path)
    await until(()=>readCount()>0,'list read')
  }
  state.override=async x=>{
    const {key,req,url,reply}=x,method=req.method(),h=req.headers()
    if(key===me){await reply({access:'profile-spaces-v1',profile:state.user,spaces:state.spaces});return true}
    if(!opened)return false
    const params=Object.fromEntries(url.searchParams)
    if([list,list+'/recent'].includes(key)||key.includes('/records/')||key.includes('/actions/')){
      if(!h['x-mwb-expected-actor'])issues.push('actor')
    }
    if(method!=='GET'&&(!h['idempotency-key']||h['x-csrf-token']!=='synthetic-only'||!h['x-mwb-expected-actor']))issues.push('write binding')
    calls.push({key,params,method})
    if(readCount()>12&&!data.allowMany){issues.push('loop');await reply({error:'BAD_PAGE'},400);return true}
    if(await custom({...x,method,params}))return true
    if(key===list){await reply(page(data.items));return true}
    if(key===list+'/recent'){await reply({items:data.recent});return true}
    if(key==='/api/umi/commands'){await reply({flags:{personas:false,inbox:false,redTeam:false},tasks:[]});return true}
    if(method==='GET'){
      const n=data.items.find(v=>key===record(v)||key==='/api/v1/actions/'+v.id)
      if(n){await reply(n);return true}
      return false
    }
    issues.push('unpermitted write');await reply({},403);return true
  }
  try{
   const allowed=await fn({p,state,view,data,ops,calls,open,readCount,configure,latch})
   await wait(55)
   assert.deepEqual([view.external,view.errors,view.unexpected,issues],[[],[],[],[]])
   assert.equal(ops.length,allowed||0,'writes')
   assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'page overflow')
   cases.push({label,width,reads:readCount(),writes:ops.length})
  }catch(e){
   bad.push({label,width,reads:readCount(),writes:ops.length,problem:String(e.message).slice(0,134),faults:[view.errors.length,view.unexpected.length,issues.length]})
  }finally{gates.forEach(v=>v.release());await view.close()}
 }
 try{
  for(const width of [1440,390]){
    for(const method of ['list','editor'])await run('pin-loss-'+method,width,async({p,data,open,ops,configure})=>{
      const n=note(0,{title:large})
      assert.equal(n.title.length,240)
      data.items=[n]
      configure(async({key,method,reply})=>{
       if(method==='PATCH'){await reply({error:'SYNTHETIC_WRITE_BLOCKED'},409);return true}
       return false
      })
      await open();await count(p,1)
      if(method==='editor'){
        await p.locator('.note-open').first().click()
        await editor(p).waitFor()
        await p.locator('.note-meta-pin').click()
      }else await p.locator('.note-pin-button').click()
      await wait(210);assert.equal(ops.length,0,'pin must not truncate')
      assert.match(await p.locator('body').innerText(),/标题.{0,40}(缩短|过长|237)/)
      if(method==='editor')assert.equal(await p.locator('input[name=title]').inputValue(),n.title)
      else assert.equal(await p.locator('.note-title').innerText(),n.title)
    })
    await run('no-cycle',width,async({p,open,readCount,configure})=>{
      let refreshNow=false
      configure(async({key,params,reply})=>{
        if(key!==list)return false
        const more=!!params.cursor
        if(readCount()>5)await reply({error:'GUARD'},409)
        else await reply(refreshNow?page(batch(),'a'):more?page(batch(8,30)):page(batch(),'a'))
        return true
      })
      await open();await count(p,30)
      await p.locator('.load-more').click()
      await count(p,38);refreshNow=true
      await refresh(p);await until(()=>readCount()>=4,'refresh')
      await wait(180)
      assert.equal(readCount(),4,'stop at first repeated cursor')
      await p.locator('[role=alert]').first().waitFor()
    })
    await run('other-space',width,async({p,data,open})=>{
      const secret='本页不应出现的模拟内容'
      data.items=[note(0,{title:secret,workspace_id:spaces[1].id})]
      await open('/workspaces/'+spaces[0].id+'/notes')
      await wait(160)
      assert.equal(await p.getByText(secret).count(),0,'out of scope')
      await p.locator('[role=alert]').first().waitFor()
    })
    await run('ime-quiet',width,async({p,open,readCount})=>{
      await open();await count(p,1)
      const el=input(p)
      await el.focus()
      await el.evaluate(e=>e.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})))
      await p.keyboard.insertText('ha')
      await wait(350)
      assert.equal(readCount(),1,'composition must not issue a query')
      await el.fill('样品')
      await el.evaluate(e=>e.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'样品'})))
      await until(()=>readCount()===2,'finished composition')
    })
  }

  for(const width of [1440,390,320]){
    await run('late-match',width,async({p,data,open,readCount})=>{
      data.items=[note(0,{content:'这是一段比较长的文字。'.repeat(600)+'核对样品外箱的数量和颜色。'})]
      await open();await count(p,1)
      await p.keyboard.press('/')
      assert(await input(p).evaluate(el=>el===document.activeElement),'slash focuses')
      await input(p).fill('核对样品')
      await until(()=>readCount()===2,'query')
      const mark=p.locator('.note-excerpt mark')
      await mark.waitFor()
      assert.equal(await mark.textContent(),'核对样品')
      assert((await p.locator('.note-excerpt').innerText()).length<261)
      assert(await mark.evaluate(el=>{
       const p=el.parentElement.getBoundingClientRect(),r=el.getBoundingClientRect()
       return r.left>=p.left-1&&r.left<p.right-1&&r.top<p.bottom
      }),'match is visible')
      await p.keyboard.press('Escape')
      await until(()=>readCount()===3,'reset')
      assert.equal(await input(p).inputValue(),'')
    })
    await run('compact',width,async({p,data,open})=>{
      data.items=batch(20)
      await open();await count(p,20)
      const top=await p.locator('.note-row').first().evaluate(e=>e.getBoundingClientRect().top)
      assert(top<(width===1440?275:320),'first result '+top)
      await buttons(p,'批量选择').click()
      await p.locator('.note-row input[type=checkbox]').last().check()
      const action=buttons(p,'将所选移至回收站')
      assert(await action.evaluate(el=>{
        const r=el.getBoundingClientRect()
        return r.top>=0&&r.bottom<=innerHeight&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
      }),'selection action reachable')
    })
  }

  for(const width of [1440,390]){
   for(const fault of ['bad-receipt','denied','lost','page-hidden','ok'])await run('batch-'+fault,width,async({p,data,configure,open,ops,calls,latch})=>{
     data.items=batch(3)
     const original=data.items.slice()
     const responses=[]
     const stop=latch()
     configure(async({method,key,reply,req,route})=>{
       if(method!=='POST')return false
       const n=original.find(item=>record(item)+'/trash'===key)
       if(!n){await reply({},409);return true}
       const receipt={...n,trashed_at:n.updated_at,row_version:2}
       responses.push(req.headers()['idempotency-key'])
       if(n.id===original[0].id&&fault==='page-hidden')await stop.promise
       if(n.id===original[0].id&&fault==='denied')await reply({error:'FORBIDDEN'},403)
       else if(n.id===original[0].id&&fault==='lost')await route.abort()
       else if(n.id===original[0].id&&fault==='bad-receipt')await reply({...receipt,id:original[1].id})
       else{
        data.items=data.items.filter(r=>r.id!==n.id)
        await reply(receipt)
       }
       return true
     })
     await open();await count(p,3)
     await buttons(p,'批量选择').click()
     await p.locator('.note-row input[type=checkbox]').first().check()
     await p.locator('.note-row input[type=checkbox]').nth(1).check()
     await buttons(p,'将所选移至回收站').click()
     await buttons(p,'确认移至回收站').click()
     await until(()=>responses.length>0,'first')
     if(fault==='page-hidden'){await p.evaluate(()=>dispatchEvent(new Event('pagehide')));stop.release()}
     await wait(330)
     assert.equal(responses.length,fault==='ok'?2:1,'stop remaining')
     assert.equal(new Set(responses).size,responses.length)
     if(fault==='ok'){
       await count(p,1)
       assert.match(await p.locator('body').innerText(),/2 条备忘已移至回收站/)
     }else{
       assert.doesNotMatch(await p.locator('body').innerText(),/2 条备忘已移至回收站/)
       await p.locator('[role=alert]').first().waitFor()
     }
     return responses.length
   })
   await run('pick-saved-version',width,async({p,data,open})=>{
    await open();await count(p,1)
    await buttons(p,'批量选择').click()
    await p.locator('.note-row input[type=checkbox]').check()
    data.items=[note(0,{title:'刚在另一个窗口更新',row_version:2})]
    await refresh(p)
    await p.locator('.note-title',{hasText:data.items[0].title}).waitFor()
    assert.equal(await p.locator('.note-row input[type=checkbox]').isChecked(),false)
    assert(await buttons(p,'将所选移至回收站').isDisabled())
   })
  }

  for(const width of [1440,390]){
   for(const step of ['undo','wrong-id','negative','cancel','retry','fake-restore'])await run('share-'+step,width,async({p,data,configure,open,ops,readCount,latch})=>{
    const n=note(0,{visibility:'WORKSPACE_MEMBERS'})
    data.items=[n]
    const gone={...n,trashed_at:n.updated_at,row_version:2}
    const keys=[],versions=[],paths=[],hold=latch()
    let reads=0
    configure(async({key,method,reply,req,route})=>{
     if(key===record(n)+'/sharing'){
      reads++;if(step==='cancel')await hold.promise
      await reply({id:step==='wrong-id'?uid(5010):n.id,workspace_id:n.workspace_id,shared_member_count:step==='negative'?-1:3})
      return true
     }
     if(method!=='POST')return false
     paths.push(key);keys.push(req.headers()['idempotency-key']);versions.push(req.postDataJSON().base_version)
     if(key===record(n)+'/trash'){
       if(step==='retry'&&keys.length===1){await route.abort();return true}
       data.items=[];await reply(gone)
     }else if(key===record(n)+'/restore'){
       data.items=[{...n,row_version:3,visibility:'OWNER_ONLY'}]
       await reply(step==='fake-restore'?{...n,row_version:3}:data.items[0])
     }else await reply({},405)
     return true
    })
    await open();await count(p,1)
    const ask=async()=>{
     await p.locator('.note-row [aria-expanded]').first().click()
     await buttons(p,'移至回收站').click()
    }
    const confirm=buttons(p,'确认移至回收站')
    await ask()
    await until(()=>reads===1,'members')
    if(step==='cancel'){
     assert(await confirm.isDisabled())
     await buttons(p,'取消').click();hold.release();await wait(120)
     assert.equal(await confirm.count(),0);return
    }
    if(['wrong-id','negative'].includes(step)){
     await p.locator('dialog [role=alert]').waitFor()
     assert(await confirm.isDisabled());return
    }
    await p.locator('dialog').filter({hasText:'目前共享给 3 位成员'}).waitFor()
    assert.match(await p.locator('dialog[open]').innerText(),/仅自己可见/)
    await confirm.click()
    if(step==='retry'){
      await p.locator('[role=alert]').first().waitFor()
      assert.equal(await buttons(p,'撤销').count(),0)
      await count(p,1);await ask();await confirm.click()
      await until(()=>keys.length===2,'retry')
      assert.equal(keys[0],keys[1],'lost receipt requires same operation')
    }
    const undo=buttons(p,'撤销')
    await undo.click()
    await until(()=>paths.includes(record(n)+'/restore'),'restore')
    if(step==='fake-restore'){
     await p.locator('[role=alert]').first().waitFor()
     assert.equal(await p.locator('.save-feedback').count(),0)
    }else await p.locator('.save-feedback').filter({hasText:'已恢复为仅自己可见'}).waitFor()
    await count(p,1)
    assert.equal(new Set(keys).size,2)
    assert.deepEqual(versions,step==='retry'?[1,1,2]:[1,2])
    return keys.length
   })
   await run('partial',width,async({p,data,configure,open,ops,calls})=>{
    data.items=batch(3)
    const targets=data.items.slice(),results=[]
    configure(async({key,method,reply,req})=>{
     if(method!=='POST')return false
     const n=targets[results.length]
     results.push(key)
     if(results.length===1){data.items=data.items.slice(1);await reply({...n,trashed_at:n.updated_at,row_version:2})}
     else await reply({error:'VERSION_CONFLICT'},409)
     return true
    })
    await open();await count(p,3)
    await buttons(p,'批量选择').click()
    for(const box of await p.locator('.note-row [type=checkbox]').all())await box.check()
    await buttons(p,'将所选移至回收站').click()
    await buttons(p,'确认移至回收站').click()
    await p.locator('[role=alert]').filter({hasText:/已确认 1 条.*待核对 1 条.*未执行 1 条/}).waitFor()
    await count(p,2)
    assert.equal(await buttons(p,'撤销').count(),0)
    assert.deepEqual(results,targets.slice(0,2).map(r=>record(r)+'/trash'))
    return 2
   })
  }
  for(const w of [1440,390]){
   for(const [field,size] of [['content',10000],['title',240]])await run('no-cut-'+field,w,async({p,data,open,configure,ops})=>{
    const n=note(0)
    configure(async({method,reply})=>{
     if(method==='PATCH'){await reply({error:'VALIDATION_FAILED'},400);return true}
     return false
    })
    await open();await count(p,1);await p.locator('.note-open').click()
    const input=p.locator('[name="'+field+'"]')
    const full='字'.repeat(size)+'最后一句'
    await input.selectText()
    await p.keyboard.insertText(full)
    assert.equal((await input.inputValue()).length,full.length,'no native clipping')
    assert((await input.inputValue()).endsWith('最后一句'))
    await p.keyboard.press('Control+Enter');await wait(280)
    assert.equal(ops.length,0)
    await p.locator('.note-editor-form [role=alert]').first().waitFor()
    assert((await input.inputValue()).endsWith('最后一句'))
    await buttons(p,'关闭笔记详情').click()
    await buttons(p,'保留草稿并离开').click()
    await buttons(p,'恢复未保存笔记').click()
    assert((await input.inputValue()).endsWith('最后一句'))
   })
  }
  for(const width of [1440,390]){
   for(const fault of ['same-version','another-kind','shared','good'])await run('conflict-'+fault,width,async({p,data,configure,open,ops})=>{
    const n=note(0)
    const draft='保留编辑器里输入的内容'
    const bad='不可信的处理结果'
    const res={...n,row_version:fault==='same-version'?1:2,record_kind:fault==='another-kind'?'TASK':'NOTE',
     visibility:fault==='shared'?'WORKSPACE_MEMBERS':'OWNER_ONLY',
     content:['same-version','another-kind'].includes(fault)?bad:'新版本'}
    const patch=[]
    configure(async({key,method,reply,req})=>{
     if(key!==record(n))return false
     if(method==='GET'&&patch.length){await reply(res);return true}
     if(method!=='PATCH')return false
     patch.push(req.postDataJSON())
     if(patch.length===1)await reply({error:'VERSION_CONFLICT'},409)
     else{data.items=[{...res,content:draft,row_version:3}];await reply(data.items[0])}
     return true
    })
    await open();await count(p,1)
    await p.locator('.note-open').click()
    await editor(p).fill(draft)
    await p.keyboard.press('Control+Enter')
    await until(()=>patch.length===1,'patch')
    const panel=p.locator('.detail-panel')
    await panel.locator('[role=alert]').first().waitFor()
    await wait(150)
    assert.equal(await editor(p).inputValue(),draft)
    assert(!(await panel.innerText()).includes(bad),'must reject stale or wrong-kind comparison')
    assert.equal(patch[0].visibility,'OWNER_ONLY')
    if(fault==='shared'){
      await panel.locator('.conflict-box').waitFor()
      assert.match(await panel.locator('.conflict-box').innerText(),/成员.*可见/)
      assert.equal(await buttons(p,'使用最新版本号，保留我的编辑').count(),0)
      assert(await buttons(p,'保存笔记').isDisabled())
      await editor(p).focus();await p.keyboard.press('Control+Enter');await wait(150)
      assert.equal(ops.length,1,'do not publish silently')
      return 1
    }
    if(fault!=='good'){
     assert.equal(await panel.locator('.conflict-box').count(),0)
     return 1
    }
    await buttons(p,'使用最新版本号，保留我的编辑').click()
    assert.equal(ops.length,1)
    await buttons(p,'保存笔记').click()
    await editor(p).waitFor({state:'detached'})
    assert.equal(patch[1].base_version,2);assert.equal(patch[1].content,draft)
    return 2
   })
   await run('bad-detail',width,async({p,open,data,configure})=>{
    const n=note(0)
    configure(async({method,key,reply})=>{
     if(key!==record(n))return false
     await reply({...n,record_kind:'CAPTURE',content:'正文不应出现'});return true
    })
    await open();await count(p,1)
    await p.locator('.note-open').click()
    await p.locator('[role=alert]').first().waitFor()
    assert.equal(await editor(p).count(),0)
   })
  }
  for(const width of [1440,390]){
   for(const action of ['pin','body','title'])await run('keep-current-'+action,width,async({p,data,configure,open,ops})=>{
    const n=note(0),latest={...n,title:'另一窗口的标题',content:'另一窗口的正文',row_version:2}
    const patch=[]
    configure(async({key,method,reply,req})=>{
     if(key!==record(n)||method!=='PATCH')return false
     patch.push(req.postDataJSON())
     if(patch.length===1){data.items=[latest];await reply({error:'VERSION_CONFLICT'},409)}
     else{data.items=[{...latest,...patch[1],row_version:3}];await reply(data.items[0])}
     return true
    })
    await open();await count(p,1)
    await p.locator('.note-open').click()
    const pin=p.locator('.note-meta-pin')
    const field=p.locator('input[name=title]')
    await pin.waitFor()
    if(action==='pin')await pin.click()
    else{
      await (action==='title'?field:editor(p)).fill('我的修改')
      await buttons(p,'保存笔记').click()
    }
    await p.locator('.conflict-box').waitFor()
    if(action==='pin'){
      assert.equal(await buttons(p,'使用最新版本号，保留我的编辑').count(),0,'avoid stale pin')
      await buttons(p,'载入最新备忘').click()
      assert.equal(await editor(p).inputValue(),latest.content)
      assert.equal(await field.inputValue(),latest.title)
      assert.equal(ops.length,1)
      await pin.click()
    }else{
      await buttons(p,'使用最新版本号，保留我的编辑').click()
      assert.equal(await editor(p).inputValue(),action==='body'?'我的修改':latest.content)
      assert.equal(await field.inputValue(),action==='title'?'我的修改':latest.title)
      assert.equal(ops.length,1)
      await buttons(p,'保存笔记').click()
    }
    await until(()=>patch.length===2,'second manual save')
    assert.equal(patch[1].base_version,2)
    assert.equal(patch[1].title,action==='title'?'我的修改':(action==='pin'?'📌 ':'')+latest.title)
    assert.equal(patch[1].content,action==='body'?'我的修改':latest.content)
    return 2
   })
   for(const code of [404,403])await run('refused-headers-'+code,width,async({p,data,open,calls})=>{
    const n=note(0,{visibility:'WORKSPACE_MEMBERS',created_by:uid(771),title:'已撤回的共享标题',content:'已失效的共享文本'})
    data.items=[n];data.recent=[n]
    await open();await count(p,1)
    await p.locator('.note-open').click()
    await editor(p).waitFor()
    await until(async()=>await p.locator('.context-rail .recent-open li').count()===1,'recent was present')
    await until(()=>calls.filter(r=>r.key===record(n)).length>=2,'editor recheck')
    await p.evaluate(({key,code})=>{
     const original=window.fetch
     window.fetch=(url,params)=>{
       if(String(url)!==key)return original(url,params)
       return Promise.resolve(new Response(new ReadableStream({start(c){c.enqueue(Uint8Array.of(123))}}),{status:code}))
     }
     window.dispatchEvent(new Event('focus'))
    },{key:record(n),code})
    await wait(420)
    assert.equal(await editor(p).count(),0,'must hide editor at response headers')
    assert.equal(await p.locator('.note-row').count(),0,'must clear prior page')
    assert.equal(await p.locator('.context-rail .recent-open li').count(),0)
    assert.doesNotMatch(await p.locator('body').textContent(),/已失效的共享文本|已撤回的共享标题/)
   })
  }
  for(const width of [1440,1024,768,390,320]){
   await run('menu',width,async({p,open,data,ops})=>{
    data.items=batch(18)
    await open();await count(p,18)
    for(const i of [0,8,17]){
     const row=p.locator('.note-row').nth(i)
     const more=row.locator('.nb-more')
     await more.scrollIntoViewIfNeeded()
     await more.click()
     const menu=row.locator('.more-menu')
     await menu.waitFor()
     const v=await menu.evaluate(el=>{
      const rect=el.getBoundingClientRect()
      const bar=document.querySelector('.topbar'),nav=document.querySelector('.bottom-nav')
      return [rect.x,innerWidth-rect.right,rect.y-Math.max(0,bar.getBoundingClientRect().bottom),
       (nav.getBoundingClientRect().width?nav.getBoundingClientRect().top:innerHeight)-rect.bottom]
     })
     assert(v.every(d=>d>=-1),'menu clipped '+i+' '+v.join(','))
     await p.keyboard.press('Tab');await p.keyboard.press('Escape')
     assert(await more.evaluate(e=>e===document.activeElement),'Escape returns to more')
     assert.equal(await menu.count(),0)
    }
   })
  }
  for(const width of [1440,390]){
   await run('pagination-selection',width,async({p,open,data,configure,readCount})=>{
    configure(async({key,params,reply})=>{
     if(key!==list)return false
     await reply(!params.cursor?page(batch(),'XYZ'):page(batch(24,30)))
     return true
    })
    await open();await count(p,30)
    await buttons(p,'批量选择').click()
    const pick=p.locator('.note-row input[type=checkbox]')
    await pick.first().check()
    await p.locator('.load-more').click();await count(p,54)
    await until(()=>p.locator('.note-row .note-open').nth(30).evaluate(el=>el===document.activeElement),'focus first added')
    assert(await pick.first().isChecked(),'first still picked')
    await pick.evaluateAll(els=>{for(const el of els.slice(1,51))el.click()})
    await until(async()=>await p.locator('.selection-target input:checked').count()===50,'at capacity')
    assert(await pick.last().isDisabled())
    await refresh(p);await until(()=>readCount()===4,'two pages refreshed')
    await until(()=>pick.first().isEnabled(),'ready')
    assert.equal(await p.locator('.selection-target input:checked').count(),50)
    await pick.first().uncheck();assert(await pick.last().isEnabled())
    await p.getByLabel('笔记排序').selectOption('title')
    await count(p,30)
    assert.equal(await p.locator('.selection-target input:checked').count(),0)
   })
   await run('literal-bold',width,async({p,data,open,readCount})=>{
    const term='[a]+(1).?'
    data.items=[note(0,{title:'「'+term+'」',content:'<img alt="a"> '+term})]
    await open();await count(p,1);await input(p).fill(term)
    await until(()=>readCount()===2,'literal read')
    await count(p,1)
    const marks=await p.locator('.note-row mark').allTextContents()
    assert.deepEqual(marks,[term,term])
    assert.equal(await p.locator('.note-row img').count(),0)
    await buttons(p,'清空搜索').click()
    assert(await input(p).evaluate(el=>el===document.activeElement))
    await until(()=>readCount()===3,'cleared')
   })
   await run('newer-search',width,async({p,open,readCount,configure,latch})=>{
    const g=latch()
    configure(async({key,reply,params})=>{
     if(key!==list||!params.q)return false
     if(params.q==='旧')await g.promise
     await reply(page([note(2,{title:params.q+'结果'})]))
     return true
    })
    await open();await count(p,1)
    await input(p).fill('旧');await until(()=>readCount()===2,'old')
    await input(p).fill('新');await until(()=>readCount()===3,'updated')
    await count(p,1);g.release();await wait(180)
    assert.equal(await p.locator('.note-title').innerText(),'新结果')
   })
  }
  for(const width of [1440,390]){
   for(const mode of ['visible','offline'])await run('shared-revisit-'+mode,width,async({p,data,configure,latch,open,readCount})=>{
    const dropped=note(7,{title:'仅限访问期的标题',content:'访问期的模拟片段',visibility:'WORKSPACE_MEMBERS',created_by:uid(909)})
    data.items=[dropped,note(4)];data.recent=[dropped]
    await open();await count(p,2)
    await until(async()=>await p.locator('.context-rail .recent-open li').count()===1,'seen')
    const slow=latch()
    configure(async({key,reply,route})=>{
     if(![list,list+'/recent'].includes(key))return false
     await slow.promise
     if(mode==='offline')await route.abort()
     else await reply(key===list?page([note(4)]):{items:[]})
     return true
    })
    await p.evaluate(()=>dispatchEvent(new Event('focus')))
    await wait(150)
    const text=()=>p.locator('body').textContent()
    assert(!/仅限访问期|访问期的模拟片段/.test(await text()),'suppress shared during recheck')
    slow.release();await wait(200)
    assert(!/仅限访问期|访问期的模拟片段/.test(await text()),'stale shared')
    if(mode==='offline')await p.locator('[role=alert]').first().waitFor()
    else await count(p,1)
    assert.equal(readCount(),2)
   })
   for(const action of ['trash','save'])await run('switch-'+action,width,async({p,data,configure,open,ops})=>{
    const n=note(0)
    configure(async({method,req,key,reply})=>{
     if(key===record(n)+'/trash'&&method==='POST'){
       data.items=[];await reply({...n,trashed_at:n.updated_at,row_version:2});return true
     }
     if(key===record(n)&&method==='PATCH'){
       data.items=[{...n,content:req.postDataJSON().content,row_version:2}];await reply(data.items[0]);return true
     }
     return false
    })
    await open();await count(p,1)
    const trigger=buttons(p,action==='save'?'打开笔记':'撤销')
    if(action==='save'){
      await p.locator('.note-open').click();await editor(p).fill('修改了结尾');await buttons(p,'保存笔记').click()
    }else{
      await p.locator('.nb-more').click();await buttons(p,'移至回收站').click()
      await buttons(p,'确认移至回收站').click()
    }
    await trigger.waitFor()
    data.items=[note(9,{workspace_id:spaces[4].id})]
    await routeTo(p,'/workspaces/'+spaces[4].id+'/notes')
    await p.locator('.note-title',{hasText:data.items[0].title}).waitFor()
    assert.equal(await trigger.count(),0,'stale action')
    return 1
   })
  }
  for(const width of [1440,390])await run('restore-during-switch',width,async({p,open,data,configure,latch})=>{
   const n=note(0),other=note(11,{workspace_id:spaces[4].id})
   const hold=latch()
   let started=false
   configure(async({key,method,params,reply})=>{
    if(key===list&&params.space===spaces[4].id){await reply(page([other]));return true}
    if(key===record(n)+'/trash'&&method==='POST'){
     data.items=[];await reply({...n,trashed_at:n.updated_at,row_version:2});return true
    }
    if(key===record(n)+'/restore'&&method==='POST'){
     started=true;await hold.promise;await reply({...n,row_version:3});return true
    }
    return false
   })
   await open();await count(p,1)
   await p.locator('.nb-more').click();await buttons(p,'移至回收站').click()
   await buttons(p,'确认移至回收站').click()
   await buttons(p,'撤销').click()
   await until(()=>started,'restore began')
   await routeTo(p,'/workspaces/'+spaces[4].id+'/notes')
   await wait(220);hold.release();await wait(500)
   assert.equal(await p.locator('.note-title',{hasText:other.title}).count(),1,'stuck')
   assert.equal(await buttons(p,'撤销').count(),0)
   assert.equal(await p.locator('.save-feedback').count(),0)
   return 2
  })
  for(const width of [1440,390]){
   for(const source of ['recent','members','stale','closed'])await run('access-'+source,width,async({p,data,open,latch,configure,readCount})=>{
    const privateTitle='已过期的原记录'
    const n=note(0,{title:privateTitle,visibility:'WORKSPACE_MEMBERS',created_by:source==='members'?user.id:uid(910)})
    data.items=[n];data.recent=[n]
    const hold=latch()
    let seen=0
    configure(async({key,reply,route})=>{
     if(key===list+'/recent'){
      seen++
      if(source==='recent'){await hold.promise;await reply({error:'FORBIDDEN'},403);return true}
     }
     if(source==='members'&&key===record(n)+'/sharing'){
      await reply({error:'FORBIDDEN'},403);return true
     }
     if(source==='stale'&&key===list&&readCount()===2){
      await hold.promise;await reply(page([n]));return true
     }
     return false
    })
    await open();await count(p,1);await until(()=>seen>0,'recent started')
    if(source==='members'){
     await p.locator('.nb-more').click();await buttons(p,'移至回收站').click()
    }else if(source==='recent')hold.release()
    else{
     if(source==='stale'){
      await refresh(p);await until(()=>readCount()===2,'read in flight')
     }
     await p.evaluate(()=>dispatchEvent(new Event('pagehide')));await wait(80)
     data.items=[];data.recent=[];hold.release()
     await wait(150)
     assert(!(await p.locator('body').textContent()).includes(privateTitle),'old page restored')
     await p.evaluate(()=>dispatchEvent(new Event('pageshow')))
     await until(()=>readCount()===(source==='stale'?3:2),'resume')
    }
    await wait(210)
    assert.equal(await p.locator('.note-row,dialog[open],.context-rail .recent-open li').count(),0)
    assert(!(await p.locator('body').textContent()).includes(privateTitle),'old item visible')
   })
  }
  for(const width of [1440,390]){
   await run('ime-save',width,async({p,open,ops})=>{
    await open();await count(p,1)
    await p.locator('.note-open').click()
    await editor(p).fill('仍在选词 / 示例')
    await editor(p).evaluate(el=>{
     for(const key of ['Enter','Escape']){
      el.dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey:true,isComposing:true,bubbles:true}))
      el.dispatchEvent(new KeyboardEvent('keydown',{key,metaKey:true,keyCode:229,bubbles:true}))
     }
    })
    await wait(180)
    assert.equal(ops.length,0)
    assert.equal(await p.locator('dialog[open]').count(),0)
    assert.equal(await editor(p).inputValue(),'仍在选词 / 示例')
   })
   await run('retain-pinned-version',width,async({p,data,configure,open,ops})=>{
    const n=note(0)
    const newest={...n,title:'📌 新题',row_version:7}
    const patch=[]
    configure(async({key,method,req,reply})=>{
     if(key!==record(n)||method!=='PATCH')return false
     patch.push(req.postDataJSON())
     if(patch.length===1){
       data.items=[newest];await reply({error:'VERSION_CONFLICT'},409)
     }else{
       data.items=[{...newest,...patch[1],row_version:8}];await reply(data.items[0])
     }
     return true
    })
    await open();await count(p,1);await p.locator('.note-open').click()
    await editor(p).fill('我写的建议')
    await buttons(p,'保存笔记').click()
    await buttons(p,'使用最新版本号，保留我的编辑').click()
    await buttons(p,'关闭笔记详情').click();await buttons(p,'保留草稿并离开').click()
    await buttons(p,'恢复未保存笔记').click()
    await p.locator('.note-meta-pin').waitFor()
    assert.equal(await p.locator('.note-meta-pin').getAttribute('aria-pressed'),'true')
    assert.equal(await editor(p).inputValue(),'我写的建议')
    await buttons(p,'保存笔记').click();await editor(p).waitFor({state:'detached'})
    assert.equal(patch[1].title,newest.title)
    assert.equal(patch[1].base_version,7)
    assert.equal(patch[1].content,'我写的建议')
    return 2
   })
  }
  for(const width of [1440,390])await run('shared-detail-offline',width,async({p,data,open,latch,configure,calls})=>{
    const n=note(0,{content:'共享访问时看到的摘要',title:'共享的稿件',created_by:uid(2111),visibility:'WORKSPACE_MEMBERS'})
    data.items=[n]
    let pending=false
    const hold=latch()
    configure(async({key,route})=>{
     if(!pending)return false
     if(key===record(n)){await hold.promise;await route.abort();return true}
     if(key===list||key===list+'/recent'){await route.abort();return true}
     return false
    })
    await open();await count(p,1)
    await p.locator('.note-open').click()
    await until(()=>calls.filter(r=>r.key===record(n)).length>=2,'verified')
    await editor(p).waitFor()
    assert.equal(await editor(p).inputValue(),n.content)
    pending=true
    await p.evaluate(()=>dispatchEvent(new Event('focus')))
    await wait(160)
    assert.equal(await editor(p).count(),0,'no authorized text while checking')
    hold.release();await wait(170)
    assert.equal(await p.locator('.note-convert-bar').count(),0)
    assert.equal(await editor(p).count(),0,'no unverified text')
    data.items=[{...n,row_version:2,title:'重新核对后的标题',content:'朋友刚修改的新内容'}]
    pending=false
    await buttons(p,'重新核对备忘').click()
    await editor(p).waitFor()
    assert.equal(await editor(p).inputValue(),data.items[0].content)
    assert(!(await editor(p).isEditable()))
   })
  for(const width of [1440,390]){
   for(const cause of ['retry','online','pageshow'])await run('live-source-'+cause,width,async({p,open,configure,data,ops,readCount,latch})=>{
    const n=note(1,{created_by:uid(788),visibility:'WORKSPACE_MEMBERS'})
    data.items=[n]
    let live=true,ok=true
    const label='仅分享期间可看的关联标题'
    const origin='/api/v1/actions/'+n.id
    configure(async({method,reply,key,route})=>{
     if(key===origin){
      await reply({...n,source:live?{kind:'CAPTURE',id:uid(938),available:true,title:label}:{kind:'CAPTURE',available:false}});return true
     }
     if(key===record(n)&&!ok){await route.abort();return true}
     if(key===record(n)&&cause==='online'&&!live){await reply({error:'NOT_FOUND'},404);return true}
     return false
    })
    await open();await count(p,1);await p.locator('.note-open').click()
    await p.locator('.action-source button').waitFor()
    const act=name=>p.evaluate(name=>dispatchEvent(name==='pageshow'?new PageTransitionEvent('pageshow',{persisted:true}):new Event(name)),name)
    if(cause==='retry'){
     ok=false;await act('focus')
     await buttons(p,'重新核对备忘').waitFor();await wait(120)
     live=false;ok=true
     await buttons(p,'重新核对备忘').click();await editor(p).waitFor()
    }else if(cause==='online'){
      live=false;data.items=[]
      await act('online')
    }else{
      await act('pagehide');await wait(50)
      live=false
      await act('pageshow');await editor(p).waitFor()
    }
    await wait(240)
    if(cause==='online')assert.equal(await editor(p).count(),0,'hide on reconnect')
    else assert.equal(await editor(p).inputValue(),n.content)
    assert(!(await p.locator('body').textContent()).includes(label),'expired source')
   })
  }
  for(const [width,height] of [[1440,900],[1024,768],[768,1024],[390,844],[320,568],[568,320]]){
   await run('menu-hit-'+height,width,async({p,open,data})=>{
    data.items=batch(24)
    await open();await count(p,24)
    const target=p.locator('.note-row .nb-more').nth(9)
    for(const ratio of [.26,.44,.68]){
      await target.evaluate((el,r)=>{scrollBy(0,el.getBoundingClientRect().top-innerHeight*r)},ratio)
      await wait(90)
      await target.click()
      const menu=p.locator('.note-row .more-menu')
      await menu.waitFor()
      const bounds=await menu.evaluate(el=>{
       const box=el.getBoundingClientRect(),header=document.querySelector('.topbar').getBoundingClientRect()
       const nav=document.querySelector('.bottom-nav').getBoundingClientRect()
       return [Math.round(box.top-Math.max(0,header.bottom)),Math.round((nav.width?nav.top:innerHeight)-box.bottom)]
      })
      assert(bounds.every(v=>v>=-1),'covers chrome '+ratio+' '+bounds.join())
      for(const b of await menu.locator('button').all()){
        await p.keyboard.press('Tab')
        assert(await b.evaluate(e=>e===document.activeElement),'tab target')
        await b.evaluate(el=>el.scrollIntoView({block:'nearest'}))
        const hits=await b.evaluate(el=>{
          const r=el.getBoundingClientRect(),fail=[]
          for(const ratio of [.12,.5,.81,.94])for(const line of [.25,.5,.75]){
           const target=document.elementFromPoint(r.left+r.width*ratio,r.top+r.height*line)
           if(!el.contains(target))fail.push(target?.closest('button')?.className||target?.tagName)
          }
          return [...new Set(fail)]
        })
        assert.deepEqual(hits,[],'occluded '+ratio+' '+hits.join(','))
      }
      await p.keyboard.press('Escape')
      assert(await target.evaluate(el=>el===document.activeElement))
    }
   },height)
  } }finally{await app.stop()}
 console.log(JSON.stringify({engine:app.version,passed:cases.length,metrics:cases,bad}))
 if(bad.length)process.exitCode=1
}
main().catch(e=>{console.error(e.stack.slice(0,370));process.exitCode=1})
