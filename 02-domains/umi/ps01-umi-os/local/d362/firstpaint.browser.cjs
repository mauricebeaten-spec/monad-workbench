'use strict'
// Real compiled client, no network or live profile. The today harness supplies
// a private browser context per case and refuses every unrecognised request.
const {start,user,spaces,uid}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const path=require('node:path'),fs=require('node:fs')
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function latch(){let release;const ready=new Promise(resolve=>{release=resolve});return {ready,release}}
async function main(){
 const app=await start()
 const seen=[],layouts=[]
 let shots
 const run=async (name,width,fn,height=width<600?844:900)=>{
   const view=await app.scene(width,height)
   const {page:p,load,state}=view
   const button=name=>p.getByRole('button',{name,exact:true})
   const entry=p.locator('.capture-hub textarea').first()
   const note=p.locator('textarea[name=content]')
   const board=p.locator('.daily-board .dt-quick textarea')
   const quick=button('快速记录'),write=p.locator('.dt-notes').getByText('+ 新建',{exact:true})
   const scripts=[],bodies=[]
   p.on('response',r=>{if(r.request().resourceType()==='script')bodies.push(r.body().then(b=>b.length,()=>0))})
   state.override=async({key,reply})=>{
     if(key==='/api/umi/commands'){await reply({flags:{personas:false,redTeam:false,inbox:false},tasks:[]});return true}
     if(key==='/api/v1/notes/recent'){await reply({items:[]});return true}
     if(key==='/api/v1/me'){await reply({access:'profile-spaces-v1',profile:state.user,spaces:state.spaces});return true}
     return false
   }
   p.on('request',r=>{
     if(r.resourceType()==='script')scripts.push(r.url())
   })
   const ready=async()=>{
     await load()
     assert.equal(scripts.length,1)
     assert.match(scripts[0],/^https:\/\/today\.invalid\/assets\/index-[\w-]+\.js\?v=[0-9a-f]{20}$/)
     assert.equal(bodies.length,1)
     const bytes=await bodies[0]
     assert.ok(bytes>240000&&bytes<595000,'daily first view must stay below 595000 bytes, actual '+bytes)
     await board.fill('合成页内草稿')
   }
   const check=async tag=>{
     await p.evaluate(()=>document.fonts.ready)
     const box=await p.locator('dialog[open]').last().evaluate(d=>{
       const r=d.getBoundingClientRect(),b=d.querySelector('button[aria-label="关闭"]')?.getBoundingClientRect()
       const retry=d.querySelector('button[aria-label^="重新加载"]')?.getBoundingClientRect()
       const inside=a=>a&&a.x>=-1&&a.right<=innerWidth+1&&a.top>=-1&&a.bottom<=innerHeight+1
       return {fits:inside(r)&&r.height<=Math.min(innerHeight,360),x:d.scrollWidth-d.clientWidth,close:inside(b),retry:retry?inside(retry)&&retry.height>=44:null}
     })
     layouts.push({width,height,tag,...box})
     assert.ok(box.fits&&box.x<=1&&box.close&&box.retry!==false,JSON.stringify(box))
     if(process.env.MWB_SHELL_SHOTS!=='1'||![320,390,1440].includes(width))return
     const here=path.resolve(__dirname,'../..'),root=path.resolve(here,'../../..')
     assert.equal(here,path.join(root,'02-domains','umi','ps01-umi-os'))
     const base=/^squad6-umi-shell-1216$/.test(path.basename(root))?path.resolve(root,'../../..'):root
     const cache=path.join(base,'06-runtime','cache','m16-firstpaint')
     assert.equal(process.env.U_BK,cache)
     assert.equal(fs.realpathSync.native(cache),cache)
     if(!shots)shots=fs.mkdtempSync(path.join(cache,'edge-'))
     const data=await p.screenshot()
     assert.match(tag,/^[a-z-]+$/)
     assert.equal(fs.realpathSync.native(shots),shots)
     fs.writeFileSync(path.join(shots,tag+'-'+width+'-'+height+'.png'),data,{flag:'wx'})
   }
   try{
    await fn({p,view,ready,state,scripts,button,quick,write,entry,note,board,check})
    assert.deepEqual(view.external,[]);assert.deepEqual(view.errors,[])
    assert.deepEqual(view.unexpected,[]);assert.equal(view.operations.length,0)
    for(const url of scripts.slice(1)){
      const u=new URL(url)
      assert.equal(u.origin,'https://today.invalid')
      assert.match(u.search,/^\?v=[a-f0-9]{20}$/)
      assert.equal(u.pathname,'/assets/desk-sections-'+u.search.slice(3)+'.js')
    }
    seen.push({name,width,height,scripts:scripts.length})
   }catch(e){throw Error(name+' '+width+' '+e.message.slice(0,360),{cause:e})}
   finally{await view.close()}
 }
 const file='**/assets/desk-sections-*.js*'
 try{
   for(const w of [1440,390]){
    await run('cold-existing-note',w,async({p,ready,view,state,note,board,scripts})=>{
     const base=state.override
     const n={...state.notes[0],created_by:user.id,visibility:'OWNER_ONLY'}
     state.override=async call=>{
       const {key,reply}=call
       if(key==='/api/v1/workspaces/'+n.workspace_id+'/records/'+n.id||key==='/api/v1/actions/'+n.id){
         await reply(n);return true
       }
       return base(call)
     }
     await ready()
     await p.locator('.dt-note-head button').first().click()
     await note.waitFor()
     await wait(120)
     assert.equal(await note.inputValue(),n.content)
     assert.equal(await note.evaluate(node=>node===document.activeElement),true,'focus should move to the existing note')
     assert.equal(view.requests.filter(k=>k.endsWith('/records/'+n.id)).length,2) // open, then editor access check
     await p.keyboard.press('Escape')
     await note.waitFor({state:'hidden'})
     assert.equal(await board.inputValue(),'合成页内草稿')
     assert.equal(new Set(scripts).size,3)
    })
    await run('separate-and-retry',w,async({p,ready,button,quick,write,entry,note,board,scripts,check})=>{
     let calls=0
     await p.route(file,r=>++calls===1?r.abort('failed'):r.fallback())
     await ready()
     await quick.click()
     const retry=button('重新加载快速记录')
     await retry.waitFor()
     await check('action-unavailable')
     await p.keyboard.press('Escape')
     await write.click()
     await note.waitFor()
     await note.fill('保留我')
     await p.keyboard.press('Escape')
     await button('继续编辑').click()
     assert.equal(await note.inputValue(),'保留我')
     await note.fill('')
     await p.keyboard.press('Escape')
     await note.waitFor({state:'hidden'})
     await quick.click()
     await retry.click()
     await entry.waitFor()
     assert.equal(await entry.evaluate(n=>document.activeElement===n),true)
     await p.keyboard.press('Escape')
     assert.equal(await board.inputValue(),'合成页内草稿')
     assert.equal(calls,3)
     assert.equal(scripts[1],scripts[3])
     assert.notEqual(scripts[1],scripts[2])
    })
    for(const group of ['note','action']){
     for(const reason of ['cancel','account','scope','history']){
      await run(group+'-late-'+reason,w,async({p,ready,state,quick,write,entry,note,board,scripts})=>{
       const hold=latch(),arrived=latch(),held=[]
       await p.route(file,async r=>{
         held.push(r.request());arrived.release()
         await hold.ready;await r.fallback()
       })
       try{
        await ready()
        await (group==='action'?quick:write).click()
        await p.getByText(/正在打开/).first().waitFor()
        assert(await Promise.race([arrived.ready.then(()=>true),wait(3200).then(()=>false)]),'script should already be in flight')
        assert.equal(held.length,1)
        if(reason==='cancel')await p.keyboard.press('Escape')
        else if(reason==='history'){
         await p.evaluate(()=>{history.pushState({},'','/notes');window.dispatchEvent(new PopStateEvent('popstate'))})
        }else{
         if(reason==='account')state.user={...user,id:uid(909),name:'合成乙'}
         else state.spaces=spaces.map((s,i)=>i?s:{...s,auth_epoch:s.auth_epoch+1})
         await p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
        }
        await p.locator('dialog[open]').waitFor({state:'hidden'})
        if(reason==='account')await p.locator('.profile strong',{hasText:'合成乙'}).waitFor({state:'attached'})
        const [completed]=await Promise.all([
          p.waitForResponse(res=>res.request()===held[0]),
          Promise.resolve().then(()=>hold.release()),
        ])
        assert.equal(completed.status(),200)
        assert.equal(await completed.finished(),null)
        assert((await completed.body()).length>10000)
       }finally{hold.release()}
       await p.waitForLoadState('networkidle')
       assert.equal(held.length,1);assert.equal(scripts.length,2)
       assert.equal(await p.locator('dialog[open],.detail-panel').count(),0)
       if(reason!=='history')assert.equal(await board.inputValue(),reason==='cancel'?'合成页内草稿':'')
       if(reason==='cancel'){
         await (group==='action'?quick:write).click()
         await (group==='action'?entry:note).waitFor()
         assert.equal(scripts.length,2)
       }
      })
     }
    }
    await run('failed-panels-independent',w,async({p,ready,quick,write,entry,button,board,scripts})=>{
      await p.route(file,r=>r.abort())
      await ready()
      for(const [trigger,label] of [[quick,'快速记录'],[write,'备忘'],[button('本周复盘'),'本周复盘']]){
        await trigger.click()
        await button('重新加载'+label).waitFor()
        await p.keyboard.press('Escape')
      }
      await p.keyboard.press('Control+k')
      await p.locator('.mwb-cmdk [role=combobox]').waitFor()
      await p.keyboard.press('Escape')
      if(w===390)await button('切换导航').click()
      await p.locator('.profile').click()
      await button('退出登录').waitFor()
      assert.equal(await board.inputValue(),'合成页内草稿')
      assert.equal(new Set(scripts).size,4)
    })
   }
   for(const [w,h] of [[320,568],[360,740],[375,667],[390,844],[412,915],[568,320],[667,375],[768,1024],[820,1180],[990,780],[1024,768],[1280,720],[1440,900],[1920,1080]]){
    await run('failed-writing-retry',w,async({p,ready,write,note,board,button,check,scripts})=>{
     let hits=0
     await p.route(file,r=>++hits<=2?r.abort():r.fallback())
     await ready()
     await write.click()
     const again=button('重新加载备忘')
     await again.waitFor()
     await check('note-unavailable')
     await again.click()
     await again.click()
     await note.waitFor()
     assert.equal(await note.evaluate(n=>document.activeElement===n),true)
     assert.equal(await board.inputValue(),'合成页内草稿')
     assert.equal(new Set(scripts.slice(1)).size,1)
     assert.equal(hits,3)
    },h)
   }
 }finally{await app.stop()}
 console.log(JSON.stringify({version:app.version,cases:seen,layouts,shots:shots&&path.basename(shots)}))
}
main().catch(e=>{console.error(e.stack.slice(0,680));process.exitCode=1})
