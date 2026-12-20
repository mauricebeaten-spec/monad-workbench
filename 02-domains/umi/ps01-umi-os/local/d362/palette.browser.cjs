'use strict'
// Use a compiled local mirror. All URLs are intercepted under today.invalid.
// Only explicit persona changes may post to the simulated service (a success and a refusal).
const {start,user,spaces,uid,day}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const hold=()=>{let release;const ready=new Promise(r=>{release=r});return {ready,release}}
async function until(ok,why,ms=5100){
 const end=Date.now()+ms
 while(Date.now()<end){if(await ok())return;await wait(25)}
 throw Error(why)
}
const entry='/api/umi/commands',home='/api/umi/state',prefs='/api/umi/settings',csrf='/api/v1/csrf'
const sources=['actions','notes','specialties','search'],route=f=>'/api/v1/'+f
const flags={personas:true,inbox:true,redTeam:true}
function item(i=1,namespace='work'){
 return {source_domain:namespace,codename_summary:namespace==='work'?'核验批次':'复核合同',due_at:'2026-12-17T08:15:00Z',
   deep_link:'/internal/'+namespace+'/tasks/'+uid(500+i)}
}
const catalog={flags,tasks:[item(0),item(1,'external')]}
function dashboard(persona='steward'){
 const c03={focus:0,personalToday:0,preferences:{minutes:15,risk:'low',version:1},layers:[],due:[],budget:null,trend:[],contacts:0,contactDue:0}
 return {date:day,settings:{low:false,flags:{...flags,watchdog:false,brief:false},persona},watches:[],
   tasks:catalog.tasks,personas:{steward:'私人大管家',coach:'复盘助手',red:'商业红队',negotiator:'谈判幕僚'},briefs:{},context:{},c03}
}
const combo=p=>p.getByRole('combobox',{name:'搜索工作台'})
const button=(p,name)=>p.locator('.mwb-cmdk').getByRole('button',{name,exact:true})
const option=(p,name)=>p.getByRole('option',{name})
const list=p=>p.locator('.mwb-cmdk [role=option]')
const open=async p=>{await p.keyboard.press('Control+k');await combo(p).waitFor();await until(()=>combo(p).evaluate(e=>e===document.activeElement),'focus')}
const escape=async p=>{await p.keyboard.press('Escape');await combo(p).waitFor({state:'detached'})}
const poke=(p,q)=>combo(p).fill(q)
function memo(i=300,title='制造 · 已核对的备忘'){
 return {id:uid(i),workspace_id:spaces[0].id,created_by:user.id,record_kind:'NOTE',title,content:'核对另一端的尺寸记录。',
   row_version:1,visibility:'OWNER_ONLY',sensitivity:'S2',is_synthetic:true,created_at:day+'T07:30:00+08:00',updated_at:day+'T08:00:00+08:00'}
}
const action=(id=301,title='制造 · 样件')=>({...memo(id,title),record_kind:'TASK',data:{state:'READY'},content:'按新版图纸核对。'})
function study(){
 const workspace_id=spaces[3].id
 return {workspace_id,kind:'DOCUMENT',excerpt:'检具验收要点和装配公差。',data:{title:'制造 · 检测记录'},
   navigation:{id:uid(804),version_id:uid(5102),workspace_id,kind:'DOCUMENT'}}
}
function group(feed){
 if(feed==='actions')return [action(),{...action(319,'制造 · 等待回件'),data:{state:'WAITING'}}]
 if(feed==='notes')return [memo(302,'📌 制造 · 工艺记录')]
 if(feed==='specialties')return [{...action(303,'制造 · 合同版本'),workspace_id:spaces[1].id,record_kind:'CONTRACT_VERSION'}]
 return [study()]
}
const batch=(items,next_cursor=null)=>({items,next_cursor})
const fieldStatus=p=>p.locator('.mwb-cmdk .cmd-info')
const feedsSeen=(trace,q)=>trace.filter(t=>t.feed&&t.q===q).map(t=>t.feed).sort()
const optionText=p=>list(p).allTextContents()
const bound=async(p,part)=>{
 const j=await p.evaluate(()=>{
  const focused=document.activeElement,active=focused?.getAttribute('aria-activedescendant')
  const el=active&&document.getElementById(active)
  return {combo:focused?.getAttribute('role'),ok:el?.getAttribute('aria-selected')==='true',text:el?.querySelector('strong')?.innerText}
 })
 assert.equal(j.combo,'combobox');assert(j.ok);assert.match(j.text,part)
}
async function frame(p,name,w,h){
 const data=await p.locator('.mwb-cmdk').evaluate(root=>{
  const area=root.getBoundingClientRect()
  const list=root.querySelector('[role=listbox]')
  const box=list.getBoundingClientRect()
  const visible=el=>!!el&&el.getClientRects().length
  const boxes=[...root.querySelectorAll('button, input')].filter(visible).map(el=>el.getBoundingClientRect())
  const outside=boxes.some(b=>b.x<-.6||b.right>innerWidth+.6)
  const wrong=boxes.filter(b=>b.height<43.6||b.width<43.6).length
  const field=root.querySelector('[role=combobox]').getBoundingClientRect()
  const raw=/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}|合成越界|not-allowed/i.test(root.innerText)
  const filters=root.querySelector('.cmd-filters')
  const selected=list.querySelectorAll('[aria-selected=true]').length,count=list.querySelectorAll('button').length
  return {name:'',width:innerWidth,height:innerHeight,raw,outside,wrong,fieldVisible:field.top>=-0.5&&field.bottom<=innerHeight+.5,
    spill:Math.max(0,root.scrollWidth-root.clientWidth,list.scrollWidth-list.clientWidth,filters?filters.scrollWidth-filters.clientWidth:0),
    visible:Math.round(Math.min(box.bottom,innerHeight)-Math.max(0,box.top)),count,selected,
    gap:Math.round(area.bottom-root.lastElementChild.getBoundingClientRect().bottom),
    off:area.left<-.6||area.right>innerWidth+.6||area.top<-.6||area.bottom>innerHeight+.6}
 })
 data.name=name;layouts.push(data)
 assert.equal(data.width,w);assert.equal(data.height,h)
 assert(!data.raw&&!data.outside&&!data.off&&!data.wrong&&data.spill<2,JSON.stringify(data))
 assert.equal(data.selected,Number(data.count>0),JSON.stringify(data))
 if(h>=350||name==='match'||name==='opened')assert(data.fieldVisible,JSON.stringify(data))
 if(data.count&&h>=240)assert(data.visible>=44,JSON.stringify(data))
 if(w>640&&h>=530)assert(data.gap<=4,JSON.stringify(data))
}
async function compose(p){
 await combo(p).evaluate(async input=>{
  input.focus()
  const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set
  input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
  for (const value of ['zhizao','制造']) {
   set.call(input,value)
   input.dispatchEvent(new InputEvent('input',{bubbles:true,data:value,isComposing:true}))
   await new Promise(r=>setTimeout(r,310))
   const event=new KeyboardEvent('keydown',{key:'Enter',keyCode:229,isComposing:true,bubbles:true,cancelable:true})
   if(!input.dispatchEvent(event))throw Error('premature action')
  }
  input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'制造'}))
 })
}
const allCases=[],layouts=[],shots=[]
async function main(){
 const out=process.argv[2]
 if(out){
   const base=path.resolve(__dirname,'../../../../..')
   const root=path.basename(path.dirname(base))==='worktrees'?path.resolve(base,'../../..'):base
   const target=path.resolve(out)
   assert.equal(path.dirname(path.dirname(target)),path.join(root,'06-runtime','cache'))
   assert.match(path.basename(path.dirname(target)),/^[a-z][a-z0-9-]+$/i)
   assert.match(path.basename(target),/^[a-z][a-z0-9-]+$/i)
   assert.equal(fs.realpathSync.native(target),target)
   assert.equal(fs.readdirSync(target).length,0)
 }
 const app=await start()
 let access=0,mutations=0
 async function run(name,w,fn,h=w<600?844:900){
  const opensNote=['open-note','supersede-note','mismatch-note'].includes(name)
  const scene=await app.scene(w,h)
  const {state,page:p,context}=scene
  const trace=[],writes=[],violations=[],unblock=[]
  let loaded=false,persona='steward',returnedToToday=false
  const recent=[],noteLists=[]
  const load=async()=>{
    await scene.load()
    assert(await p.evaluate(()=>navigator.clipboard===window.fakeClipboard&&document.execCommand===window.fakeExec&&!!window.fakeExec))
    loaded=true
  }
  p.on('dialog',()=>violations.push('dialog'))
  p.on('popup',()=>violations.push('popup'))
  const block=()=>{const x=hold();unblock.push(x.release);return x}
  const shot=async label=>{
   if(!out)return
   const file=label+'-'+w+'x'+h+'.png'
   assert(!shots.includes(file))
   const dest=path.join(out,file)
   assert(!fs.existsSync(dest))
   await p.screenshot({path:dest,animations:'disabled'})
   shots.push(file)
  }
  let response=async()=>false
  await context.addInitScript(()=>{
   window.paletteWrites=[]
   Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async v=>{
    window.paletteWrites.push(v)
    if(!window.paletteCopy)throw Error('synthetic refusal')
   }}})
   window.fakeClipboard=navigator.clipboard
   window.fallbackCalls=0
   window.fakeExec=()=>{window.fallbackCalls++;return false}
   Object.defineProperty(document,'execCommand',{configurable:true,value:window.fakeExec})
  })
  state.override=async args=>{
    const {key,url,reply,req}=args,feed=sources.find(f=>key===route(f))
    const q=url.searchParams.get('q'),after=url.searchParams.get('cursor')
    // Two cancellation tests deliberately mount Today again, including its normal 12-note strip.
    if(loaded&&feed&&!q?.trim()){
      const view=new URL(p.url()).pathname
      if(name.endsWith('-left')&&view==='/today'&&!returnedToToday&&feed==='notes'&&
          url.search==='?sort=updated&filter=all&state=active&limit=12')returnedToToday=true
      else if(opensNote&&view==='/notes'&&feed==='notes')noteLists.push(url.search)
      else violations.push('empty query')
    }
    if(loaded&&key==='/api/v1/notes/recent')recent.push(url.search)
    const isRelated=key===entry||key===home||key===prefs||key.startsWith('/api/umi/stations/')||!!feed&&!!q
    if(isRelated){
      const expected=req.headers()['x-mwb-expected-actor']
      if(expected!==user.id)violations.push('account binding')
      access++
      trace.push({key,q,after,feed})
    }
    if(req.method()!=='GET'){
      if(key!==prefs||req.method()!=='POST'){violations.push('write');await reply({},403);return true}
      if(req.headers()['x-csrf-token']!=='synthetic-only')violations.push('missing csrf')
      writes.push(req.postDataJSON())
    }
    if(await response({...args,q,after,feed}))return true
    if(key===entry){await reply(catalog);return true}
    if(key===home){await reply(dashboard(persona));return true}
    if(key===prefs){
      if(name!=='persona-direct'){await reply({error:'UNKNOWN'},503);return true}
      persona=writes.at(-1).value
      await reply(dashboard(persona).settings)
      return true
    }
    if(key==='/api/v1/notes/recent'||feed&&q){await reply({items:[],next_cursor:null});return true}
    return false
  }
  try{
   await fn({p,state,load,context,scene,trace,writes,block,shot,w,h,
      configure:handler=>{response=handler}})
   await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
   const copied=name==='manual-copy'?1:name==='copy-slow'?2:0
   assert.deepEqual(await p.evaluate(()=>[window.paletteWrites.length,window.fallbackCalls,window.lateFallback||0]),[copied,0,0])
   assert.equal(persona,name==='persona-direct'?'coach':'steward')
   assert.deepEqual(scene.unexpected,[]);assert.deepEqual(scene.external,[])
   assert.deepEqual(scene.errors,[]);assert.deepEqual(violations,[])
   assert.equal(scene.operations.length,writes.length)
   assert.equal(returnedToToday,name.endsWith('-left'))
   const scope='&space='+spaces[0].id
   assert.deepEqual(recent,opensNote?['?limit=3'+scope]:[],'recent panel requests')
   assert.deepEqual(noteLists,opensNote?['?q=&sort=updated&filter=all&state=active&limit=30'+scope]:[],'notes list requests')
   if(name==='persona-direct'||name==='persona-refused')assert.deepEqual(writes,[{key:'persona',value:'coach'}])
   else assert.equal(writes.length,0,name+' unexpectedly dispatched a persona change')
   mutations+=writes.length
   allCases.push({name,w,h})
  }catch(e){console.error('CASE',name,w,h,'unexpected',scene.unexpected.length,'errors',scene.errors.length,'writes',writes.length);throw e}
  finally{
   for(const done of unblock)done()
   await scene.close()
  }
 }
 try{
  const dimensions=[[1440,900],[390,844],[320,568],[320,240],[320,300],[390,301],[844,240],[340,620],[360,800],[375,812],[414,896],[430,884],
    [540,720],[568,320],[640,500],[641,500],[768,1024],[844,390],[960,660],[1024,680],[1280,720],[1366,768],[1920,1080]]
  for(const [w,h] of dimensions){
    await run('layout',w,async({p,load,trace,configure,shot})=>{
      const capture=[[320,240],[320,568],[390,844],[844,390],[1440,900]].some(([a,b])=>a===w&&b===h)
      configure(async({q,feed,reply})=>{
        if(!q||!feed)return false
        if(q==='超长'){
          const long='超长标题-'+uid(123)+'非常长的文字'.repeat(15)+'Z'.repeat(100)
          const note={...memo(503,long),content:uid(341)+'A'.repeat(430)}
          await reply(batch(feed==='notes'?[note]:[]))
        }else if(q==='失败')await reply({error:'not-allowed'},503)
        else if(q==='制造')await reply(batch(group(feed),'more'))
        else await reply(batch([]))
        return true
      })
      await p.mouse.move(1,1)
      await load();await open(p)
      await option(p,/复盘助手/).waitFor()
      assert.equal(trace.filter(r=>r.key===entry).length,1)
      assert(!trace.some(r=>r.key===home||r.feed))
      await bound(p,/今日/)
      await frame(p,'opened',w,h);if(capture)await shot('opened')
      const choices=p.locator('.mwb-cmdk button[role=option]')
      assert.equal(await choices.evaluateAll(xs=>xs.some(x=>x.tabIndex!==-1)),false)
      await combo(p).press('ArrowUp')
      await bound(p,/复盘助手/)
      await combo(p).press('ArrowDown')
      await bound(p,/今日/)
      await poke(p,'制造')
      await option(p,/检测记录/).waitFor()
      await until(()=>button(p,'更多知识结果').isVisible(),'paging')
      assert.deepEqual(feedsSeen(trace,'制造'),sources.slice().sort())
      const names=(await optionText(p)).join('|')
      assert.match(names,/等待/);assert.match(names,/采购清单/);assert.match(names,/文档/)
      assert.equal(await list(p).count(),5)
      const pager=p.locator('.mwb-cmdk .cmd-pager')
      const pagerBox=await pager.boundingBox()
      assert(pagerBox.height<50,'four page controls should fit in a single row')
      assert(pagerBox.y+pagerBox.height<=h+.6,'pagination must stay in the viewport')
      await frame(p,'match',w,h);if(capture)await shot('match')
      await button(p,'笔记').click();await option(p,/工艺记录/).waitFor()
      await bound(p,/工艺记录/);await frame(p,'notes',w,h);if(capture)await shot('notes')
      await button(p,'命令').click()
      await poke(p,'＃０５００')
      await option(p,/核验批次/).waitFor()
      await bound(p,/核验批次/)
      await frame(p,'code',w,h);if(capture)await shot('code')
      assert.deepEqual(feedsSeen(trace,'＃０５００'),[])
      await button(p,'全部').click()
      await poke(p,'超长')
      await option(p,/超长标题/).waitFor()
      await frame(p,'long',w,h);if(capture)await shot('long')
      await poke(p,'失败')
      await button(p,'重试').waitFor()
      await frame(p,'error',w,h);if(capture)await shot('error')
      await button(p,'清空搜索').click();await bound(p,/今日/)
      await escape(p)
    },h)
  }
  for(const width of [1440,390]){
    await run('launcher-focus',width,async({p,load,trace})=>{
      await load()
      const target=p.locator(width===390?'.top-actions .top-search':'.mwb-search-trigger')
      await target.waitFor()
      const bounds=await target.boundingBox()
      assert(bounds.width>=44&&bounds.height>=44,JSON.stringify(bounds))
      const activate=el=>width===390?el.tap():el.click()
      await activate(target)
      await combo(p).waitFor()
      await option(p,/复盘助手/).waitFor()
      await bound(p,/今日/)
      await activate(button(p,'命令'))
      await poke(p,'制造')
      await activate(button(p,'清空搜索'))
      assert.equal(await combo(p).inputValue(),'')
      await bound(p,/今日/)
      await activate(button(p,'关闭'))
      await combo(p).waitFor({state:'detached'})
      if(width===1440)await until(()=>target.evaluate(el=>document.activeElement===el),'keyboard return')
      assert(!trace.some(x=>x.feed||x.key===home))
    })
  }
  for(const width of [1440,390]){
    await run('open-note',width,async({p,trace,load,block,configure,shot})=>{
      const gate=block(),note=memo(),fresh={...note,content:'这一版刚刚复核过。',row_version:2}
      let reads=0
      configure(async({key,feed,q,after,reply})=>{
        if(key===entry){await gate.ready;return false}
        if(key==='/api/v1/workspaces/'+note.workspace_id+'/records/'+note.id){reads++;await reply(fresh);return true}
        if(key==='/api/v1/actions/'+note.id){await reply(fresh);return true}
        if(!feed||!q)return false
        await reply(feed==='notes'?batch([note]):feed==='actions'?
          after?batch([action(),action(303,'制造 · 第二页')]):batch([action()],'continue'):batch([]))
        return true
      })
      await load();await open(p);await poke(p,'制造')
      await option(p,/已核对/).waitFor()
      await combo(p).press('ArrowDown')
      await bound(p,/已核对/)
      gate.release()
      await bound(p,/已核对/)
      await button(p,'更多行动结果').click()
      await option(p,/第二页/).waitFor()
      await bound(p,/已核对/)
      assert.equal(await list(p).count(),3)
      await shot('pinned')
      await combo(p).press('Enter')
      await p.waitForURL('**/notes')
      const body=p.locator('textarea[name=content]')
      await body.waitFor()
      await until(()=>reads>=2,'editor access recheck')
      assert.equal(await body.inputValue(),fresh.content)
      assert(reads>0);assert(!trace.some(x=>x.key===home||x.key.includes('/stations/')))
      assert.deepEqual(await p.evaluate(()=>window.paletteWrites),[])
    })
    await run('composition',width,async({p,load,trace,configure})=>{
      configure(async({feed,q,reply})=>{
        if(feed!=='notes'||!q)return false
        await reply(batch([memo()]))
        return true
      })
      await load();await open(p);await button(p,'笔记').click()
      await compose(p)
      await option(p,/已核对/).waitFor()
      assert.deepEqual(trace.filter(x=>x.feed).map(x=>[x.feed,x.q]),[['notes','制造']])
      await bound(p,/已核对/)
      await escape(p)
    })
    await run('command-target',width,async({p,load,configure,trace,shot})=>{
      await load();await open(p);await button(p,'命令').click()
      await poke(p,'#05')
      await option(p,/核验批次/).waitFor({state:'detached'})
      await until(()=>trace.some(t=>t.key===entry),'commands')
      await until(async()=>/没有匹配/.test(await fieldStatus(p).innerText()),'invalid prefix')
      assert.equal(await list(p).count(),0)
      await poke(p,'WK #0500')
      await bound(p,/核验批次/)
      await combo(p).press('Enter')
      await p.waitForURL('**/umi')
      const detail=p.locator('dialog[open]')
      await detail.locator('.mwb-row-copy strong').filter({hasText:'核验批次'}).waitFor()
      assert.match(await detail.innerText(),/WK · #0500/)
      assert.doesNotMatch(await detail.innerText(),/复核合同|internal\/|[a-f\d]{8}-[a-f\d]{4}-/i)
      assert(!trace.some(t=>t.feed))
      await shot('detail')
    })
  }
  for(const width of [1440,390]){
    await run('filtered-page',width,async({p,load,configure,shot})=>{
      configure(async({feed,q,after,reply})=>{
        if(feed!=='actions'||!q)return false
        const hidden={...action(404,'合成越界'),workspace_id:uid(8090)}
        await reply(after?batch([action()]):batch([hidden,memo()],'next'))
        return true
      })
      await load();await open(p);await button(p,'行动').click()
      await poke(p,'工差')
      await button(p,'更多行动结果').waitFor()
      assert.equal(await list(p).count(),0)
      assert.match(await fieldStatus(p).innerText(),/本页暂无匹配，可继续加载/)
      await button(p,'更多行动结果').click()
      await option(p,/制造 · 样件/).waitFor();await bound(p,/样件/)
    })
  }
  for(const width of [1440,390]){
    await run('context',width,async({p,load,configure,shot})=>{
      const query='尺寸[2].A+', text='先核对说明。'.repeat(82)+'𠮷'+query.toLowerCase()+' 重新复测。'
      configure(async({feed,q,reply})=>{
        if(feed!=='notes'||!q)return false
        if(q==='…'){
          await reply(batch([{...memo(921,'型号…复验'),content:'正文很长。'.repeat(65)}]))
          return true
        }
        await reply(batch([{...memo(910,'样品确认单'),content:text},
          {...memo(911,'校核记录 '+query),content:'请保留公差标识。'}]))
        return true
      })
      await load();await open(p);await button(p,'笔记').click()
      await poke(p,query);await option(p,/样品确认单/).waitFor()
      const marked=list(p).locator('mark')
      assert.deepEqual(await marked.allInnerTexts(),[query.toLowerCase(),query])
      assert.doesNotMatch((await optionText(p)).join(' '),/[�]|核对说明。先核对说明。先核对说明。/)
      assert(await marked.first().evaluate(mark=>mark.getBoundingClientRect().bottom<=mark.parentElement.getBoundingClientRect().bottom+1))
      await shot('context')
      await poke(p,'…')
      await option(p,/复验/).waitFor()
      assert.equal(await list(p).locator('strong mark').count(),1)
      assert.equal(await list(p).locator('small mark').count(),0)
    })
  }
  for(const width of [1440,390]){
    await run('cursor-reset',width,async({p,load,configure,trace})=>{
      let next=0
      configure(async({feed,q,after,reply})=>{
        if(!q||feed!=='notes')return false
        if(after){++next;await reply({error:next===1?'INVALID_CURSOR':'CONFLICT'},next===1?400:409)}
        else await reply(batch([memo()],'page2'))
        return true
      })
      await load();await open(p);await button(p,'笔记').click()
      await poke(p,'查工单')
      for(let i=0;i<2;i++){
        await option(p,/已核对/).waitFor()
        await button(p,'更多笔记结果').click()
        await p.getByText(/列表有变化/).waitFor()
        assert.equal(await list(p).count(),0)
        await button(p,'重试').click()
      }
      await option(p,/已核对/).waitFor()
      assert.deepEqual(trace.filter(r=>r.feed).map(r=>r.after),[null,'page2',null,'page2',null])
    })
    await run('partial',width,async({p,load,configure,shot})=>{
      let first=true
      configure(async({feed,q,key,reply})=>{
        if(key===entry&&first){await reply({...catalog,unverified:'not-allowed'});return true}
        if(!q||!feed)return false
        if(first&&feed==='actions')await reply({error:'not-allowed'},503)
        else if(first&&feed==='search'){
          const h=study()
          await reply(batch([{...h,data:{title:'合成越界'},navigation:{...h.navigation,version_id:'invalid'}}]))
        }else await reply(batch(group(feed)))
        return true
      })
      await load();await open(p);await poke(p,'制造')
      await option(p,/工艺记录/).waitFor()
      const warning=p.locator('.cmd-warning')
      for(const name of ['行动','知识','分身'])assert((await warning.innerText()).includes(name))
      assert.equal(await list(p).count(),2)
      assert.doesNotMatch(await p.locator('.mwb-cmdk').innerText(),/合成越界|not-allowed/)
      await shot('partial')
      first=false
      await button(p,'重试').click()
      await option(p,/检测记录/).waitFor()
      assert.equal(await list(p).count(),5)
      assert.equal(await warning.count(),0)
    })
    await run('offline-many',width,async({p,load,configure})=>{
      configure(async({feed,q,reply})=>{
        if(!q||feed!=='notes')return false
        const items=Array.from({length:96},(_,i)=>memo(1000+i,'离线备忘 '+i))
        await reply({...batch(items),offline_cache_only:true})
        return true
      })
      await load();await open(p);await button(p,'笔记').click()
      await poke(p,'离线')
      await button(p,'显示更多').waitFor()
      assert.equal(await list(p).count(),40)
      assert.match(await fieldStatus(p).innerText(),/离线缓存/)
      await combo(p).press('ArrowUp');await bound(p,/离线备忘 39/)
      await button(p,'显示更多').click()
      await option(p,/离线备忘 95/).waitFor()
      assert.equal(await list(p).count(),96)
      await bound(p,/离线备忘 39/)
    })
    await run('catalog-denied',width,async({p,load,block,configure})=>{
      const gate=block()
      configure(async({key,feed,q,reply})=>{
        if(key===entry){await gate.ready;await reply({},403);return true}
        if(feed==='notes'&&q){await reply(batch([memo()]));return true}
        return false
      })
      await load();await open(p);await poke(p,'校核')
      await option(p,/已核对/).waitFor()
      gate.release()
      await p.locator('.cmd-info [role=alert]').waitFor()
      assert.equal(await list(p).count(),0)
      assert.equal(await combo(p).inputValue(),'')
    })
    await run('rejected-more',width,async({p,load,configure})=>{
      configure(async({feed,q,after,reply})=>{
        if(feed!=='notes'||!q)return false
        if(after)await reply({error:'UNAUTHENTICATED'},401)
        else await reply(batch([memo()],'page2'))
        return true
      })
      await load();await open(p);await button(p,'笔记').click()
      await poke(p,'校核')
      await option(p,/已核对/).waitFor()
      await button(p,'更多笔记结果').click()
      await combo(p).waitFor({state:'detached'})
      assert.equal(await list(p).count(),0)
      assert.doesNotMatch(await p.locator('body').innerText(),/已核对的备忘/)
    })
  }
  await run('slow-source',390,async({p,load,block,configure,trace})=>{
    const gate=block()
    let delayed=true
    configure(async({feed,q,reply})=>{
      if(!feed||!q)return false
      if(delayed&&feed==='actions')await gate.ready
      await reply(batch(group(feed)))
      return true
    })
    await load();await open(p)
    await poke(p,'检具耗时')
    await until(()=>trace.filter(x=>x.feed).length===4,'pending search')
    await wait(150)
    assert.equal(await list(p).count(),0)
    await button(p,'重试').waitFor({timeout:14000})
    assert.equal(await list(p).count(),0)
    assert.match(await p.locator('.cmd-warning').innerText(),/未能核对全部响应/)
    delayed=false;gate.release();await button(p,'重试').click()
    await option(p,/工艺记录/).waitFor()
    assert.equal(await list(p).count(),5)
  })
  for(const width of [1440,390]){
    await run('cursor-cycle',width,async({p,load,configure,trace})=>{
      configure(async({feed,q,after,reply})=>{
        if(!q||feed!=='notes')return false
        const i=!after?0:after==='a'?1:2
        await reply(batch([memo(410+i,'分页记录 '+i)],i===1?'b':'a'))
        return true
      })
      await load();await open(p);await button(p,'笔记').click()
      await poke(p,'分页')
      await button(p,'更多笔记结果').click()
      await option(p,/分页记录 1/).waitFor()
      await button(p,'更多笔记结果').click()
      await until(()=>trace.filter(x=>x.q==='分页').length===3,'third page')
      await until(async()=>!((await fieldStatus(p).innerText()).includes('加载更多')),'pager settles')
      assert.equal(await button(p,'更多笔记结果').count(),0)
      assert.equal(await list(p).count(),0)
      assert.equal(await button(p,'重试').count(),1)
    })
    await run('invalid-batch',width,async({p,load,configure,trace})=>{
      configure(async({feed,q,reply})=>{
        if(!q||feed!=='notes')return false
        const items=Array.from({length:24},(_,i)=>memo(2100+i,'合成越界'))
        await reply(q==='错标'?{...batch(items),offline_cache_only:'true'}:
          {...batch(items,'page2'),offline_cache_only:true})
        return true
      })
      await load();await open(p);await button(p,'笔记').click()
      for(const q of ['错标','多页缓存']){
        await poke(p,q)
        await until(()=>trace.some(x=>x.q===q),'batch received')
        await until(async()=>!(await fieldStatus(p).innerText()).includes('正在'),'end')
        assert.equal(await list(p).count(),0)
        assert.equal(await button(p,'重试').count(),1)
        assert.equal(await button(p,'清空搜索').innerText(),'清空')
      }
    })
  }
  for(const width of [1440,390]){
    await run('switch-query',width,async({p,load,configure,shot})=>{
      configure(async({feed,q,reply})=>{
        if(feed!=='notes'||!q)return false
        const a=memo(501,'第一张备忘'),b=memo(502,'第二张备忘')
        await reply(batch(q==='先看'?[a]:q==='同一词'?[b,a]:[b]))
        return true
      })
      await load();await open(p);await button(p,'笔记').click()
      await poke(p,'先看');await option(p,/第一张/).waitFor()
      await bound(p,/第一张/)
      await poke(p,'同一词');await option(p,/第二张/).waitFor()
      await bound(p,/第二张/)
      await combo(p).press('ArrowDown');await bound(p,/第一张/)
      await poke(p,'再找');await option(p,/第一张/).waitFor({state:'detached'})
      await option(p,/第二张/).waitFor()
      await bound(p,/第二张/)
      await combo(p).press('Shift+Enter')
      assert(await combo(p).isVisible())
    })
    await run('permission-header',width,async({p,load,configure,trace,block})=>{
      const gate=block()
      configure(async({feed,q,reply})=>{
        if(feed!=='notes'||!q)return false
        if(q==='旧'){
          await gate.ready
          await reply({},403)
        }else await reply(batch([memo(501,'当前已显示备忘')]))
        return true
      })
      await load()
      await p.evaluate(()=>{
        const get=window.fetch
        window.fetch=async(...args)=>{
          const res=await get(...args)
          if(res.status===403&&res.url.includes('/api/v1/notes?')){
            window.headerObserved=true
            Object.defineProperty(res,'json',{value:()=>new Promise(()=>{})})
          }
          return res
        }
      })
      await open(p);await button(p,'笔记').click()
      await poke(p,'旧')
      await until(()=>trace.some(t=>t.q==='旧'),'old request')
      await poke(p,'新')
      await option(p,/当前已显示/).waitFor()
      gate.release()
      await until(()=>p.evaluate(()=>window.headerObserved),'403 headers')
      await wait(160)
      assert.equal(await list(p).count(),0)
      assert.equal(await combo(p).inputValue(),'')
      assert.match(await fieldStatus(p).innerText(),/权限/)
    })
    await run('pages-stable',width,async({p,load,configure,trace})=>{
      configure(async({feed,q,after,reply})=>{
        if(!feed||!q)return false
        const items=Array.from({length:20},(_,n)=>{
          const i=n+(after?20:0),id=uid(5000+i)
          if(feed==='search'){
            const r=study()
            return {...r,navigation:{...r.navigation,id,version_id:uid(8000+i)},data:{title:'资料位 '+i}}
          }
          if(feed==='notes')return memo(6000+i,'便签 '+i)
          if(feed==='specialties')return {...group(feed)[0],id:uid(7000+i),title:'事务 '+i}
          return action(1000+i,'任务 '+i)
        })
        await reply(batch(items,after?null:'more'))
        return true
      })
      await load();await open(p);await poke(p,'各类满页')
      await until(async()=>await list(p).count()===80,'eighty')
      await combo(p).press('ArrowUp')
      await bound(p,/资料位 19/)
      await button(p,'更多行动结果').click()
      await until(()=>trace.some(x=>x.after),'next page')
      await p.getByText('任务 39',{exact:true}).waitFor()
      assert.equal(await list(p).count(),100)
      await bound(p,/资料位 19/)
      await button(p,'更多知识结果').click()
      await p.getByText('资料位 39',{exact:true}).waitFor()
      await bound(p,/资料位 19/)
      assert.equal(await list(p).count(),120)
    })
  }
  for(const width of [1440,390]){
    for(const name of ['mismatch-note','supersede-note']){
      await run(name,width,async({p,load,block,configure})=>{
        const gate=block(),note=memo()
        let reads=0,ready=false
        const replyPath='/api/v1/workspaces/'+note.workspace_id+'/records/'+note.id
        const wrong={...memo(301,'合成越界'),workspace_id:spaces[1].id,content:'合成越界'}
        configure(async({key,feed,q,reply})=>{
          if(key===replyPath){
            ++reads
            await gate.ready
            await reply(name==='mismatch-note'?wrong:note)
            ready=true
            return true
          }
          if(feed==='notes'&&q){await reply(batch([note]));return true}
          if(key==='/api/v1/notes/recent'){await reply({items:[wrong]});return true}
          if(key.endsWith('/'+wrong.id)||key==='/api/v1/actions/'+note.id){await reply(wrong);return true}
          return false
        })
        await load();await open(p)
        await button(p,'笔记').click()
        await poke(p,'工艺单')
        await option(p,/已核对/).waitFor()
        await combo(p).press('Enter');await p.waitForURL('**/notes')
        await until(()=>reads>0,'start reading note')
        if(name==='supersede-note'){
          await open(p)
          await button(p,'命令').click()
          await poke(p,'项目');await bound(p,/项目/)
        }
        gate.release()
        await until(()=>ready,'note returned')
        await wait(180)
        assert.equal(await p.locator('textarea[name=content]').count(),0)
        assert.equal(reads,1)
        assert.doesNotMatch(await p.locator('body').textContent(),/合成越界/)
        if(name==='mismatch-note')await p.locator('.workspace-main .error-banner[role=alert]').first().waitFor()
        else {await bound(p,/项目/);await escape(p)}
      })
    }
  }
  const parts='**/assets/desk-sections-*.js*'
  for(const name of ['persona-direct','persona-refused','state-empty','state-refused','board-hidden','board-failed','board-left','csrf-hidden','board-new-search','csrf-new-search','csrf-left']){
    await run(name,390,async({p,load,configure,block,trace,writes})=>{
      const gate=block(),seen=block()
      let slow=0,calls=0
      if(name.startsWith('board-'))await p.route(parts,async r=>{
        ++slow
        if(slow===1){
          if(name==='board-failed')return r.abort()
          seen.release()
          await gate.ready
        }
        await r.fallback()
      })
      configure(async({key,reply,route:request})=>{
        if(key===home&&++calls===1){
          if(name==='state-empty'){await request.fulfill({status:200,body:'null',contentType:'application/json'});return true}
          if(name==='state-refused'){await reply({error:'UNKNOWN'},503);return true}
        }
        if(key===csrf&&name.startsWith('csrf-')){seen.release();await gate.ready}
        return false
      })
      await load()
      await open(p)
      await button(p,'命令').click()
      await poke(p,'复盘助手')
      await option(p,/复盘助手/).waitFor()
      await combo(p).press('Enter')
      await p.waitForURL('**/umi')
      await until(()=>calls>0,'board state')
      if(name==='persona-direct'||name==='persona-refused'){
        await until(()=>writes.length>0,'persona')
        if(name==='persona-direct')await until(()=>{
          const saved=trace.findIndex(r=>r.key===prefs)
          return saved>=0&&trace.slice(saved+1).some(r=>r.key===home)
        },'read back after submitting the persona')
        else await p.getByText(/请求未完成，请核对输入/).waitFor()
      }else if(name==='state-empty'||name==='state-refused'){
        const retry=p.getByRole('button',{name:'重新核对',exact:true})
        await retry.waitFor()
        await wait(160)
        await retry.click()
      }else if(name==='board-failed'){
        const retry=p.getByRole('button',{name:'重新加载总控台'})
        await retry.waitFor()
        await retry.click()
      }else {
        await until(()=>slow>0||name.startsWith('csrf-')&&p.url().endsWith('/umi'),'dispatch')
        await Promise.race([seen.ready,wait(3800).then(()=>{throw Error('pending read')})])
        await wait(180)
        if(name.endsWith('-new-search')){await open(p);await wait(160);await escape(p)}
        else if(name.endsWith('-left')){
          await open(p)
          await poke(p,'今日')
          await option(p,/今日/).first().click()
          await p.waitForURL('**/today')
        }else await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})))
        gate.release()
        await wait(180)
        if(!name.endsWith('-left'))await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
      }
      if(!name.endsWith('-left')){
        await p.locator('.umi-beam').waitFor()
        const role=name==='persona-direct'?'复盘助手':'私人大管家'
        const chosen=p.locator('.umi-rolebar nav button[aria-pressed=true]')
        await until(async()=>await chosen.count()===1&&await chosen.innerText()===role,'read back on screen')
        assert((await p.locator('.umi-role-card').innerText()).includes(role))
      }else assert.equal(await p.locator('.umi-rolebar').count(),0)
      await wait(270)
      assert.equal(trace.filter(x=>x.feed).length,0)
    })
  }
  assert.equal(mutations,2)
  assert.equal(layouts.length,dimensions.length*6)
  console.log(JSON.stringify({engine:app.version,passes:allCases.length,allCases,access,mutations,layouts,shots}))
 }finally{await app.stop()}
}
main().catch(error=>{console.error(error);process.exitCode=1})
