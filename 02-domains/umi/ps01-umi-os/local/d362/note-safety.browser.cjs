'use strict'
// Isolated Edge only. Every request is intercepted; no persistent profile or account.
const {start,user,spaces,uid,day}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const gate=()=>{let release;const ready=new Promise(r=>{release=r});return {ready,release}}
async function until(probe,message){
 const end=Date.now()+5000
 while(Date.now()<end){if(await probe())return;await wait(25)}
 throw Error(message)
}
const make=(i,title,content)=>({id:uid(i),workspace_id:spaces[0].id,record_kind:'NOTE',title,content,created_by:user.id,
  visibility:'OWNER_ONLY',sensitivity:'S2',is_synthetic:true,row_version:1,created_at:day+'T07:50:00+08:00',updated_at:day+'T08:00:00+08:00'})
const a=make(710,'验收第一份','原来的第一行'),b=make(711,'查看第二份','原来的第二行')
const record=n=>'/api/v1/workspaces/'+n.workspace_id+'/records/'+n.id
const change='保留这一行，不要替换。'
const combo=p=>p.getByRole('combobox',{name:'搜索工作台'})
const button=(p,name)=>p.getByRole('button',{name,exact:true})
const prompt=p=>p.locator('dialog[open][aria-label="保留未保存的内容"]')
const editor=p=>p.locator('textarea[name=content]')
const openNote=(p,n)=>p.locator('.note-open').filter({hasText:n.title}).click()
const begin=async p=>{
 await openNote(p,a)
 await editor(p).waitFor()
 assert.equal(await editor(p).inputValue(),a.content)
}
const leave=async(p,label)=>{
 await button(p,label).click()
 await prompt(p).waitFor({state:'detached'})
}
const results=[]
async function main(){
 const app=await start()
 const run=async(name,width,scenario)=>{
   const s=await app.scene(width,width===390?844:900)
   const {page:p,context}=s
   const gates=[],reads=[],faults=[],writes=[]
   const block=()=>{const g=gate();gates.push(g);return g}
   let override=async()=>false
   const configure=fn=>{override=fn}
   p.on('dialog',()=>faults.push('dialog'))
   p.on('popup',()=>faults.push('popup'))
   await context.addInitScript(()=>{
     window.copyAttempts=0
     Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{window.copyAttempts++;throw Error()}}})
     Object.defineProperty(document,'execCommand',{value:()=>{window.copyAttempts++;return false}})
   })
   s.state.notes=[a,b]
   s.state.override=async args=>{
     const {url,key,req,reply}=args
     if(name==='choose-again'&&req.method()==='POST'&&key==='/api/v1/workspaces/'+(writes.length?spaces[4].id:a.workspace_id)+'/records'){
       const headers=req.headers(),body=req.postDataJSON(),operation=headers['idempotency-key']
       if(!operation||headers['x-csrf-token']!=='synthetic-only'||headers['x-mwb-expected-actor']!==user.id)faults.push('request binding')
       if(body.content!==change||body.title!=='标题保留'||body.visibility!=='OWNER_ONLY')faults.push('wrong content')
       writes.push({key,operation,body})
       if(writes.length===1)await reply({error:'NOT_FOUND'},404)
       else await reply({...make(713,body.title,body.content),workspace_id:spaces[4].id},201)
       return true
     }
     if(name==='new-retry'&&req.method()==='POST'&&key==='/api/v1/workspaces/'+a.workspace_id+'/records'){
       const headers=req.headers(),body=req.postDataJSON(),operation=headers['idempotency-key']
       if(!operation||headers['x-csrf-token']!=='synthetic-only'||headers['x-mwb-expected-actor']!==user.id)faults.push('request binding')
       const expected=writes.length<2?change:change+'调整'
       if(body.content!==expected||body.title!==expected||body.visibility!=='OWNER_ONLY')faults.push('payload')
       writes.push({key,operation,body})
       if(writes.length<=2)await reply({error:'SERVICE_UNAVAILABLE'},503)
       else await reply({...make(712,expected,expected)},201)
       return true
     }
     if(['late-save','late-conflict','foreign-conflict','foreign-save'].includes(name)&&req.method()==='PATCH'&&key===record(a)){
       const headers=req.headers(),body=req.postDataJSON()
       if(!headers['idempotency-key']||headers['x-csrf-token']!=='synthetic-only'||headers['x-mwb-expected-actor']!==user.id)faults.push('patch binding')
       if(body.base_version!==1||body.content!==change||body.title!==a.title||body.visibility!=='OWNER_ONLY')faults.push('patch payload')
       writes.push({key})
       if(await override(args))return true
     }
     if(req.method()!=='GET'){faults.push('unexpected write');await reply({},403);return true}
     if([record(a),record(b),'/api/v1/notes','/api/v1/notes/recent','/api/umi/commands'].includes(key)){
       if(req.headers()['x-mwb-expected-actor']!==user.id)faults.push('missing account')
       reads.push({key,space:url.searchParams.get('space')})
     }
     if(await override(args))return true
     if(key==='/api/umi/commands'){await reply({flags:{personas:false,redTeam:false,inbox:false},tasks:[]});return true}
     if(key==='/api/v1/notes/recent'){await reply({items:[]});return true}
     for(const item of [a,b]){
       if(key===record(item)||key==='/api/v1/actions/'+item.id){await reply(item);return true}
     }
     return false
   }
   try{
     await s.load()
     reads.length=0
     if(name==='scoped'){
       await p.evaluate(path=>{history.pushState({},'',path);window.dispatchEvent(new PopStateEvent('popstate'))},'/workspaces/'+a.workspace_id+'/notes')
     }else{
       await p.keyboard.press('Control+k')
       await combo(p).waitFor()
       await p.locator('.mwb-cmdk button[aria-label="命令"]').click()
       await combo(p).fill('备忘')
       await p.getByRole('option',{name:/备忘/}).first().click()
     }
     await p.locator('.note-open').filter({hasText:a.title}).waitFor()
     await scenario({p,configure,block,reads,writes})
     await wait(80)
     assert.equal(s.operations.length,name==='choose-again'?2:name==='new-retry'?3:/^(late|foreign)-/.test(name)?1:0)
     assert.equal(s.operations.length,writes.length)
     assert.deepEqual([...s.errors,...s.external,...s.unexpected,...faults],[])
     assert.equal(await p.evaluate(()=>window.copyAttempts),0)
     results.push({name,width})
   }catch(error){console.error(name,width,s.errors.length,s.unexpected.length,faults.length);throw error}
   finally{
     gates.forEach(g=>g.release())
     await s.close()
   }
 }
 try{
  for(const width of [1440,390]){
    await run('scoped',width,async({p,reads})=>{
      assert.equal(new URL(p.url()).pathname,'/workspaces/'+a.workspace_id+'/notes')
      const notes=reads.filter(x=>x.key.startsWith('/api/v1/notes'))
      assert.equal(notes.length,2)
      assert(notes.every(x=>x.space===a.workspace_id))
    })
    for(const kind of ['keep','drop']){
      await run(kind,width,async({p})=>{
        await begin(p)
        await editor(p).fill(change)
        await p.keyboard.press('Control+k')
        await prompt(p).waitFor()
        await leave(p,'继续编辑')
        assert.equal(await combo(p).count(),0)
        assert.equal(await editor(p).inputValue(),change)
        await p.keyboard.press('Control+k')
        await prompt(p).waitFor()
        await button(p,kind==='keep'?'保留草稿并离开':'放弃修改并离开').click()
        await combo(p).waitFor()
        assert.equal(await p.locator('dialog[open]').count(),1)
        assert.equal(await editor(p).count(),0)
        assert(await combo(p).evaluate(el=>el===document.activeElement))
        await p.keyboard.press('Escape')
        await combo(p).waitFor({state:'detached'})
        assert.equal(await prompt(p).count(),0)
        if(kind==='keep'){
          await button(p,'恢复未保存笔记').click()
          await editor(p).waitFor()
          assert.equal(await editor(p).inputValue(),change)
          await button(p,'关闭笔记详情').click()
          await prompt(p).waitFor()
          await leave(p,'继续编辑')
          assert.equal(await editor(p).inputValue(),change)
        }else{
          assert.equal(await button(p,'恢复未保存笔记').count(),0)
          await begin(p)
        }
      })
    }
    await run('resume',width,async({p})=>{
      await begin(p)
      await editor(p).fill(change)
      await button(p,'关闭笔记详情').click()
      await leave(p,'保留草稿并离开')
      await button(p,'恢复未保存笔记').click()
      await editor(p).waitFor()
      assert.equal(await editor(p).inputValue(),change)
      assert.equal(await p.locator('.draft-boundary').count(),1)
      await button(p,'关闭笔记详情').click()
      await prompt(p).waitFor();await leave(p,'继续编辑')
      assert.equal(await editor(p).inputValue(),change)
    })
    await run('recover-new',width,async({p})=>{
      await button(p,'新建笔记').click()
      await editor(p).fill(change)
      await p.locator('.editor-actions button').filter({hasText:'关闭'}).click()
      await leave(p,'保留草稿并离开')
      await button(p,'恢复未保存笔记').click()
      assert.equal(await editor(p).inputValue(),change)
      await p.locator('.editor-actions button').filter({hasText:'关闭'}).click()
      await until(async()=>!!await prompt(p).count()||!await editor(p).count(),'finish close')
      assert.equal(await prompt(p).count(),1)
      await leave(p,'继续编辑')
      assert.equal(await editor(p).inputValue(),change)
    })
    for(const mode of ['denied','mismatch']){
      await run(mode,width,async({p,configure,block})=>{
        const held=block()
        let checks=0
        configure(async({key,reply})=>{
          if(key!==record(a)||++checks===1)return false
          await held.ready
          if(mode==='denied')await reply({error:'FORBIDDEN'},403)
          else await reply(b)
          return true
        })
        await begin(p)
        await until(()=>checks===2,'access check')
        held.release()
        await wait(270)
        assert.equal(await editor(p).count(),0)
        assert.equal(await p.locator('.detail-panel [role=alert]').count(),1)
      })
    }
  }
  await run('loading-switch',1440,async({p,configure,block})=>{
    const held=block()
    let opened=false
    configure(async({key})=>{
      if(key===record(b)){opened=true;await held.ready}
      return false
    })
    await begin(p);await openNote(p,b)
    await until(()=>opened,'second request')
    const canEdit=await editor(p).count()&&await editor(p).isEditable()
    if(canEdit)await editor(p).fill(change)
    held.release();await wait(240)
    if(canEdit){
      assert.equal(await editor(p).inputValue(),change)
      assert.equal(await prompt(p).count(),1)
    }else{
      await editor(p).waitFor()
      assert.equal(await editor(p).inputValue(),b.content)
    }
  })
  await run('resume-same-note',1440,async({p})=>{
    await begin(p)
    await editor(p).fill(change)
    await button(p,'关闭笔记详情').click()
    await leave(p,'保留草稿并离开')
    await begin(p)
    await button(p,'恢复未保存笔记').click()
    await wait(140)
    assert.equal(await editor(p).inputValue(),change)
  })
  await run('keep-while-creating',1440,async({p})=>{
    await begin(p)
    await editor(p).fill(change)
    await button(p,'新建笔记').click()
    await leave(p,'保留草稿并离开')
    await p.locator('.quick-capture-form').waitFor()
    await p.locator('.editor-actions button').filter({hasText:'关闭'}).click()
    await wait(120)
    assert.equal(await button(p,'恢复未保存笔记').count(),1)
    await button(p,'恢复未保存笔记').click()
    assert.equal(await editor(p).inputValue(),change)
  })
  for(const width of [1440,390]){
    await run('new-retry',width,async({p,writes})=>{
      await button(p,'新建笔记').click()
      await editor(p).fill(change)
      await p.getByLabel('保存到',{exact:true}).selectOption(a.workspace_id)
      const save=button(p,'保存笔记')
      await save.click()
      await until(()=>writes.length===1,'first save')
      await until(()=>save.isEnabled(),'failed request released')
      await p.locator('.editor-actions button').filter({hasText:'关闭'}).click()
      await leave(p,'保留草稿并离开')
      await button(p,'恢复未保存笔记').click()
      assert.equal(await editor(p).inputValue(),change)
      await save.click()
      await until(()=>writes.length===2,'same request')
      await until(()=>save.isEnabled(),'failed retry released')
      assert.deepEqual(writes[0],writes[1])
      await editor(p).fill(change+'调整')
      await save.click()
      await until(()=>writes.length===3,'changed request')
      assert.notEqual(writes[1].operation,writes[2].operation)
      await editor(p).waitFor({state:'detached'})
      assert.equal(await button(p,'恢复未保存笔记').count(),0)
    })
  }
  for(const width of [1440,390]){
    await run('restore-offline',width,async({p,configure})=>{
      let unavailable=false,attempts=0
      configure(async({key,reply})=>{
        if(key!==record(a)||!unavailable)return false
        attempts++
        await reply({error:'SERVICE_UNAVAILABLE'},503)
        return true
      })
      await begin(p)
      await editor(p).fill(change)
      await button(p,'关闭笔记详情').click()
      await leave(p,'保留草稿并离开')
      unavailable=true
      await button(p,'恢复未保存笔记').click()
      const again=button(p,'重新核对备忘')
      await again.waitFor()
      assert.equal(attempts,1)
      assert.equal(await p.locator('.detail-panel .note-convert-bar,.detail-panel .row-more,.detail-panel .action-source,.detail-panel .note-meta-pin').count(),0)
      assert.equal(await editor(p).inputValue(),change)
      assert.equal(await editor(p).isEditable(),false)
      assert.equal(await button(p,'保存笔记').count(),0)
      unavailable=false
      await again.click()
      await until(()=>editor(p).isEditable(),'confirm permission')
      assert.equal(await editor(p).inputValue(),change)
      assert.equal(await p.locator('.detail-panel [role=alert]').count(),0)
      await button(p,'关闭笔记详情').click();await prompt(p).waitFor()
    })
    await run('revoked-while-dirty',width,async({p,configure,block})=>{
      const gate=block()
      let checks=0
      configure(async({key,reply})=>{
        if(key!==record(a)||++checks<2)return false
        await gate.ready
        await reply({error:'FORBIDDEN'},403)
        return true
      })
      await begin(p)
      await editor(p).fill(change)
      await until(()=>checks>=2,'access reread')
      gate.release()
      await p.locator('.detail-panel [role=alert]').first().waitFor()
      assert.equal(await editor(p).inputValue(),change)
      assert.equal(await editor(p).isEditable(),false)
      assert.equal(await button(p,'保存笔记').count(),0)
    })
  }
  for(const width of [1440,390]){
    for(const kind of ['late-save','late-conflict','foreign-conflict','foreign-save']){
      await run(kind,width,async({p,configure,block,writes})=>{
        const holdRead=block(),holdWrite=block()
        let reads=0,delivered=0
        const conflict=kind.endsWith('conflict')
        const late=kind.startsWith('late-')
        configure(async({key,req,reply})=>{
          if(key!==record(a))return false
          if(req.method()==='PATCH'){
            if(conflict)await reply({error:'VERSION_CONFLICT'},409)
            else{
              await holdWrite.ready
              await reply(late?{...a,row_version:2,content:change}:b)
              ++delivered
            }
            return true
          }
          if(++reads===1)return false
          if(reads===2){
            await holdRead.ready
            if(late)await reply({error:'FORBIDDEN'},403)
            else await reply(a)
            return true
          }
          if(reads===3&&conflict){
            await holdWrite.ready
            await reply(late?{...a,content:'失效的内容',row_version:2}:b)
            ++delivered
            return true
          }
          return false
        })
        await begin(p)
        await until(()=>reads===2,'second check')
        await editor(p).fill(change)
        await button(p,'保存笔记').click()
        await until(()=>writes.length===1&&(!conflict||reads>=3),'patch dispatched')
        holdRead.release()
        if(late)await p.locator('.detail-panel [role=alert]').filter({hasText:/权限已失效/}).waitFor()
        holdWrite.release()
        await until(()=>delivered===1,'save response')
        await wait(240)
        assert.equal(await editor(p).count(),1)
        assert.equal(await editor(p).inputValue(),change)
        assert.equal(await p.locator('.conflict-box,.save-success').count(),0)
        assert.doesNotMatch(await p.locator('.detail-panel').innerText(),/失效的内容|原来的第二行/)
        if(late){
          assert.equal(await editor(p).isEditable(),false)
          assert.equal(await button(p,'保存笔记').count(),0)
        }
        assert.equal(await p.locator('.detail-panel [role=alert]').count(),1)
      })
    }
  }
  for(const width of [1440,390]){
    await run('choose-again',width,async({p,writes})=>{
      await button(p,'新建笔记').click()
      await editor(p).fill(change)
      await p.locator('.optional-title summary').click()
      await p.locator('input[name=title]').fill('标题保留')
      const destination=p.getByLabel('保存到',{exact:true})
      await destination.selectOption(a.workspace_id)
      await button(p,'保存笔记').click()
      await until(()=>writes.length===1,'new note refusal')
      await p.locator('.note-editor-form [role=alert]').waitFor()
      assert.equal(await editor(p).count(),1)
      assert.equal(await editor(p).inputValue(),change)
      assert.equal(await p.locator('input[name=title]').inputValue(),'标题保留')
      assert.equal(await destination.inputValue(),'')
      await button(p,'保存笔记').click()
      await wait(120);assert.equal(writes.length,1)
      await p.locator('.editor-actions button').filter({hasText:'关闭'}).click()
      await leave(p,'保留草稿并离开')
      await button(p,'恢复未保存笔记').click()
      assert.equal(await editor(p).inputValue(),change)
      assert.equal(await p.locator('input[name=title]').inputValue(),'标题保留')
      assert.equal(await destination.inputValue(),'')
      await destination.selectOption(spaces[4].id)
      await button(p,'保存笔记').click()
      await until(()=>writes.length===2,'user chose a different destination')
      await editor(p).waitFor({state:'detached'})
      assert.notEqual(writes[0].operation,writes[1].operation)
    })
  }
  assert.equal(results.length,33)
  console.log(JSON.stringify({engine:app.version,passes:results.length,results}))
 }finally{await app.stop()}
}
main().catch(error=>{console.error(error);process.exitCode=1})
