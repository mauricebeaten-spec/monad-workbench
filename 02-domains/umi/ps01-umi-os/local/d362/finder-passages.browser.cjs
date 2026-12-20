'use strict'
// Synthetic fixtures only. Run after building the isolated daily shell.
const {start,user,spaces,uid,day}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const space=spaces[3].id
const root='/api/v1/workspaces/'+space+'/documents'
const delay=n=>new Promise(resolve=>setTimeout(resolve,n))
const target=uid(5000), version_id=uid(6000), title='光线与材质 · 工作室观察手记.pdf'
const theme='反光'
const copied=['把样片转动一周，记录表面发生变化的角度。','用同一组灰卡校正相机，再比较白墙和黑布的效果。','光落在弧线上时，先看边界有没有断开。','灯位升高十厘米，观察杯沿的倒影是否消失。']
const primary='柔光板移到斜后方，让反光沿着器物的轮廓展开。记录光源位置和观察角度，下一次才能复现。'
function fixture(){
 const fragments=Array.from({length:5000},(_,i)=>({
  page:Math.floor(i/50)+1,location:{item:i%50+1},text:copied[i%4]
 }))
 const record={id:version_id,document_id:target,workspace_id:space,version_no:3,filename:title,source_label:'周末工坊',lifecycle_version:3,sensitivity:'S2'}
 const doc={...record,extracted:{status:'TEXT',page_basis:'PDF_PHYSICAL',fragments}}
 const hits=Array.from({length:20},(_,i)=>{
   const ordinal=1176+i*32
   const row=fragments[ordinal-1]
   row.text=i===0?primary:i===1?'仔细检查第二处反光的方向，避免色卡在桌面留下倒影。':['逆光时看反光最亮的位置，适当缩小光源面积。','浅色背景会产生二次反光，调低侧灯之后再看阴影。','控制镜面反光的范围，让纹理在不同角度都能看清。'][i%3]
   return envelope({source_id:target,version:3,version_id,title,source_label:doc.source_label,field:'BODY',
       match:'EXACT',ordinal,excerpt:row.text,location:{fragment:ordinal,page_basis:'PDF_PHYSICAL',
         page:row.page,position:row.location,start_char:0,end_char:[...row.text].length}})
 })
 return {doc,record,hits}
}
function envelope(hit){
 const kind=hit.source_kind||'DOCUMENT'
 const tab=kind==='DOCUMENT'?'documents':kind==='MEETING'?'meetings':kind==='EXPERIMENT'?'experiments':'learning'
 return {id:hit.version_id,workspace_id:space,row_version:hit.version,kind,data:hit,excerpt:hit.excerpt??hit.title,
   navigation:{workspace_id:space,route:'/knowledge',tab,id:hit.source_id,kind,version_id:hit.version_id}}
}
const flags={personas:true,inbox:true,redTeam:true}
const catalog={flags,tasks:[]}
function dashboard(persona='steward'){
 const c03={focus:0,personalToday:0,preferences:{minutes:15,risk:'low',version:1},layers:[],due:[],budget:null,trend:[],contacts:0,contactDue:0}
 return {date:day,settings:{low:false,flags:{...flags,watchdog:false,brief:false},persona},watches:[],
   tasks:catalog.tasks,personas:{steward:'私人大管家',coach:'复盘助手',red:'商业红队',negotiator:'谈判幕僚'},briefs:{},context:{},c03}
}
const combo=p=>p.getByRole('combobox',{name:'搜索工作台'})
const button=(p,name)=>p.locator('.mwb-cmdk').getByRole('button',{name,exact:true})

const hash=s=>require('node:crypto').createHash('sha256').update(s).digest('hex')
const path='/api/v1/workspaces/'+space+'/documents/'+target+'/versions'
const versionPath=path+'/'+version_id
function stamp(row){
 const h=row.data,at=h.location
 const locator=at?((at.page_basis==='PDF_PHYSICAL'?'pdf/page/'+at.page+'/item/'+at.position.item:
  'word/document.xml/paragraph/'+at.position.paragraph+'/break-group/'+at.page)+'/chars/'+at.start_char+'-'+at.end_char):h.field==='TITLE'?'filename':'source_label'
 h.reference={source_id:h.source_id,source_version:String(h.version),locator,...(at?{excerpt_hash:hash(h.excerpt)}:{})}
 row.projection_schema='document-search.v1'
 return row
}
async function setup(app,w,h,options={}){
 const v=await app.scene(w,h,options),p=v.page,table=fixture(),requests=[]
 const test={list:{items:table.hits.map(stamp),next_cursor:null},doc:table.doc,record:table.record}
 const failures=[]
 p.on('popup',()=>failures.push('popup'))
 p.on('dialog',()=>failures.push('dialog'))
 v.state.override=async packet=>{
   const {key,url,req,reply,route}=packet
   if(req.method()!=='GET')return false
   const q=url.searchParams.has('q')
   if(key.includes('/versions/')||key.startsWith(root)||q){
     if(req.headers()['x-mwb-expected-actor']!==user.id)failures.push('expected actor')
     requests.push({key,q,cursor:url.searchParams.get('cursor'),only:url.searchParams.get('current_only'),
      conditional:!!req.headers()['if-none-match']})
   }
   if(test.hook&&await test.hook(packet))return true
   if(key==='/api/umi/commands'){await reply(catalog);return true}
   if(key==='/api/umi/state'){await reply(dashboard());return true}
   if(q&&key==='/api/v1/search'){
      const headers={'cache-control':'no-store',etag:'"scan1"','x-mwb-release-access':'daily-core'}
      await route.fulfill(req.headers()['if-none-match']===headers.etag?{status:304,headers}:{status:200,json:test.list,headers});return true
   }
   if(key==='/api/v1/learning-items'||key==='/api/v1/learning-links'||key==='/api/v1/experiments'||key==='/api/v1/meetings'||
     q&&['/api/v1/notes','/api/v1/actions','/api/v1/specialties'].includes(key)){
     await reply({items:[],next_cursor:null});return true
   }
   if(key.endsWith('/documents')){await reply({documents:key===root?[test.record]:[]});return true}
   if(key===path){await reply({versions:[test.record]});return true}
   if(key===versionPath){await reply(test.doc);return true}
   return false
 }
 const dialog=p.locator('dialog.mwb-cmdk'),input=combo(p),rows=dialog.locator('[role=option]')
 async function search(term=theme){
   await p.keyboard.press('Control+k')
   await input.waitFor()
   await button(p,'知识').click()
   await input.fill(term)
   await rows.first().waitFor()
 }
 function clean(){
   assert.deepEqual({errors:v.errors,unexpected:v.unexpected,operations:v.operations.length,external:v.external,failures},
    {errors:[],unexpected:[],operations:0,external:[],failures:[]})
 }
 return {...v,p,w,h,table,test,requests,dialog,input,rows,search,clean}
}

const shown=l=>l.waitFor({state:'visible'}),gone=l=>l.waitFor({state:'hidden'})
const reader=v=>v.dialog.locator('.dr-reading')
const shownHit=v=>reader(v).locator('.dr-passage')
const trouble=v=>v.dialog.locator('.cmd-warning')
const enter=async v=>{await v.input.press('Enter');await shown(reader(v))}
const raw=v=>v.requests.filter(x=>x.key.includes('/versions/'))
const matching=v=>v.requests.filter(x=>x.key==='/api/v1/search')
const current=(p,name)=>p.getByRole('button',{name,exact:true})
async function restored(v,i){
 await shown(v.input)
 const data=await v.input.evaluate(el=>{
   const row=document.getElementById(el.getAttribute('aria-activedescendant'))
   const box=row?.getBoundingClientRect(),parent=row?.parentNode?.getBoundingClientRect()
   return {active:document.activeElement===el,key:row?.id,pressed:row?.getAttribute('aria-selected'),
    visible:box&&parent?box.top<parent.bottom&&box.bottom>parent.top:false}
 })
 assert.deepEqual(data,{active:true,key:'workbench-search-'+i,pressed:'true',visible:true})
 assert.equal(await reader(v).count(),0)
}
async function blocked(v){
 await shown(trouble(v))
 assert.equal(await v.rows.count(),0)
 assert.equal(await reader(v).count(),0)
 assert(!(await v.dialog.innerText()).includes(primary))
}
async function retry(v){
 await button(v.p,'重试').click()
 await shown(v.rows.first())
}
async function footprint(v){
 const result=await reader(v).evaluate(el=>{
  const r=x=>x.getBoundingClientRect(),pane=el.closest('.cmd-page'),tray=r(pane)
  const hi=r(el.querySelector('.dr-range mark'))
  const buttons=[...pane.querySelectorAll('button')].map(r).filter(e=>e.height>0&&e.width>0)
  return {focused:document.activeElement===el,position:Math.round(hi.top),
    visible:hi.top>=tray.top-1&&hi.bottom<=tray.bottom+1&&hi.left>=-.5&&hi.right<=innerWidth+.5,
    overflow:Math.max(0,pane.scrollWidth-pane.clientWidth,el.scrollWidth-el.clientWidth),
    small:buttons.filter(b=>b.width<43.5||b.height<43.5).length,
    paragraphs:el.querySelectorAll('p').length,nodes:el.querySelectorAll('*').length}
 })
 assert(result.focused&&result.visible&&result.overflow<2&&!result.small&&result.nodes<60&&result.paragraphs<=3,JSON.stringify(result))
 return result
}
async function layout(v){
 const {p,w,rows,input,dialog}=v
 const before=await p.evaluate(()=>[location.href,JSON.stringify(history.state),history.length,scrollY])
 await v.search()
 assert.equal(await rows.count(),20)
 assert.match(await rows.first().innerText(),/24 页.+26/)
 const spill=await dialog.evaluate(d=>Math.max(0,d.scrollWidth-d.clientWidth,...[...d.querySelectorAll('[role=option]')].map(l=>l.scrollWidth-l.clientWidth)))
 assert(spill<2)
 const started=Date.now()
 if(w<600){await rows.first().tap();await shown(reader(v))}else await enter(v)
 const duration=Date.now()-started
 const metrics=await footprint(v)
 assert.equal(await shownHit(v).textContent(),primary)
 assert.equal(await shownHit(v).locator('mark').innerText(),theme)
 assert(await button(p,'上一处').isDisabled())
 assert.equal(raw(v).length,1)
 assert.equal(raw(v)[0].only,'true')
 assert.equal(matching(v).filter(x=>x.conditional).length,1)
 if(w<600)await button(p,'下一处').click()
 else await p.keyboard.press('ArrowRight')
 await shown(reader(v).getByText('2 / 20',{exact:true}))
 assert.equal(await shownHit(v).textContent(),v.table.hits[1].data.excerpt)
 await p.keyboard.press('ArrowLeft')
 await shown(reader(v).getByText('1 / 20',{exact:true}))
 await p.keyboard.press('ArrowRight')
 await dialog.getByRole('button',{name:/查看可见文本/}).click()
 const hit=reader(v).locator('.dr-fragment[aria-current=location]')
 await shown(hit)
 assert.equal(await hit.getAttribute('data-row'),'1207')
 assert(await hit.evaluate(e=>e===document.activeElement))
 const jump=dialog.getByRole('button',{name:/跳转到页码/}).first()
 await jump.click()
 const dest=dialog.getByLabel('跳转位置',{exact:true}).first()
 await dest.fill('90')
 await dest.press('ArrowLeft')
 assert.equal(await reader(v).locator('.dr-count').innerText(),'2 / 20')
 await dest.press('Escape')
 assert(await jump.evaluate(el=>document.activeElement===el))
 await jump.click();await dest.fill('90');await dest.press('Enter')
 await shown(reader(v).locator('[data-row="4450"]'))
 await dialog.getByRole('button',{name:'定位命中',exact:true}).first().click()
 await shown(hit)
 assert.equal(await hit.getAttribute('data-row'),'1207')
 assert.equal(raw(v).length,1)
 await p.keyboard.press('Escape')
 await restored(v,1)
 assert.equal(await input.inputValue(),theme)
 await rows.last().click()
 await shown(reader(v))
 assert(await button(p,'下一处').isDisabled())
 assert.equal(await shownHit(v).textContent(),v.table.hits[19].data.excerpt)
 await p.keyboard.press('Control+k')
 await restored(v,19)
 const historyNow=await p.evaluate(()=>[location.href,JSON.stringify(history.state),history.length,scrollY])
 assert.deepEqual(historyNow,before)
 assert.equal(await p.evaluate(([term,title])=>[JSON.stringify(sessionStorage),JSON.stringify(localStorage),location.href,JSON.stringify(history.state)]
   .some(s=>s.includes(term)||s.includes(title)),[theme,title]),false)
 await input.press('Escape');await gone(dialog)
 return {count:20,loads:raw(v).length,ms:duration,spill,...metrics}
}
async function formats(v){
 const {p,table,test,dialog}=v
 const hit=structuredClone(table.hits[0]),doc=structuredClone(table.doc)
 const r=hit.data;r.ordinal=2;r.excerpt='反光。';hit.excerpt=r.excerpt
 r.title=doc.filename='手记.docx'
 r.location={fragment:2,page_basis:'OOXML_EXPLICIT_BREAKS',page:1,position:{paragraph:57},start_char:5,end_char:8}
 doc.extracted={page_basis:'OOXML_EXPLICIT_BREAKS',status:'TEXT',fragments:[
   {page:1,location:{paragraph:56},text:'引言。'},{page:1,location:{paragraph:57},text:'🪞高光前的反光。'}]}
 test.list={items:[stamp(hit)],next_cursor:null}
 test.doc=doc
 await v.search()
 assert.match(await v.rows.first().innerText(),/第 57 段/)
 await enter(v)
 assert.equal(await shownHit(v).innerText(),'🪞高光前的反光。')
 assert.equal(await shownHit(v).locator('mark').innerText(),theme)
 assert.match(await reader(v).innerText(),/段落 57/)
 await button(p,'返回结果').click()
 await restored(v,0)
 await v.input.fill('光线')
 await shown(v.rows.first());await enter(v)
 await button(p,'查看文档与版本').click()
 await gone(dialog)
 await p.waitForURL('https://today.invalid/knowledge')
 await shown(current(p,'查看 v3'))
 assert.equal(await p.getByLabel('资料空间',{exact:true}).inputValue(),space)
}
async function paginate(v){
 const {test,table,p}=v
 const next='next.23.signature',row=table.hits[1]
 const foreign=structuredClone(table.hits[4]);foreign.workspace_id=foreign.navigation.workspace_id=uid(787)
 foreign.data.title='不可见'
 test.list={items:[foreign,table.hits[0]],next_cursor:next}
 test.hook=async({req,url,route,key})=>{
   if(key!=='/api/v1/search'||!url.searchParams.has('cursor'))return false
   assert.equal(url.searchParams.get('cursor'),next)
   const headers={etag:'"page2"','x-mwb-release-access':'daily-core','cache-control':'no-store'}
   const fresh={items:[row,table.hits[2]],next_cursor:null}
   await route.fulfill(req.headers()['if-none-match']===headers.etag?{status:304,headers}:{status:200,json:fresh,headers});return true
 }
 await v.search()
 assert.equal(await v.rows.count(),1)
 await button(p,'更多知识结果').click()
 await shown(v.rows.nth(2));assert.equal(await v.rows.count(),3)
 assert(!(await v.dialog.innerText()).includes('不可见'))
 await v.rows.nth(1).click()
 await shown(reader(v))
 assert.equal(await shownHit(v).textContent(),row.data.excerpt)
 assert.equal(await reader(v).locator('.dr-count').innerText(),'1 / 2')
 await button(p,'下一处').click()
 assert.equal(await shownHit(v).textContent(),table.hits[2].data.excerpt)
 assert(matching(v).slice(-2).every(t=>t.cursor===next))
 await button(p,'返回结果').click();await restored(v,2)
}

async function badReference(v){
 const {p,dialog,rows,table,test}=v
 for(const key of ['locator','excerpt_hash']){
   const item=structuredClone(table.hits[0])
   item.data.reference[key]=key==='locator'?'pdf/page/80/item/3/chars/0-8':'0'.repeat(64)
   test.list={items:[item],next_cursor:null}
   await p.keyboard.press('Control+k')
   await shown(v.input);await button(p,'知识').click()
   await v.input.fill(theme)
   await shown(trouble(v))
   assert.equal(await rows.count(),0)
   assert(!(await dialog.innerText()).includes('柔光板'))
   assert.equal(raw(v).length,0)
   await v.input.press('Escape');await gone(dialog)
 }
}
async function invalidations(v){
 const {p,test,table,dialog,rows,input}=v
 const proof=a=>a.key==='/api/v1/search'&&!!a.req.headers()['if-none-match']
 await v.search()
 test.doc={...table.doc,workspace_id:spaces[0].id}
 await input.press('Enter');await blocked(v)
 test.doc={...table.doc,id:uid(8351)}
 await retry(v);await input.press('Enter');await blocked(v)
 test.doc=table.doc
 const b=structuredClone(table.hits[1]);b.data.title='旧文件B.pdf'
 b.data.version_id=b.navigation.version_id=b.id=uid(905);b.data.source_id=b.navigation.id=uid(906)
 test.list={items:[table.hits[0],stamp(b)],next_cursor:null}
 await retry(v);assert.equal(await rows.count(),2)
 test.list={items:[table.hits[0]],next_cursor:null}
 await input.press('Enter');await blocked(v)
 test.list={items:table.hits,next_cursor:null}
 await retry(v)
 test.hook=async a=>{
    if(!proof(a))return false
    await a.route.fulfill({status:304,headers:{etag:'"new"'}});return true
 }
 await input.press('Enter');await blocked(v)
 test.hook=null
 for(const name of ['offline','pagehide','mwb-data-synced','mwb-data-deleted']){
    await retry(v);await enter(v)
    await p.evaluate(name=>window.dispatchEvent(new Event(name)),name)
    await blocked(v)
 }
 await retry(v)
 test.hook=async a=>{
    if(!proof(a))return false
    await a.reply({error:'FORBIDDEN'},403);return true
 }
 await input.press('Enter')
 await shown(dialog.locator('[role=alert]'))
 assert((await dialog.innerText()).includes('权限已变化'))
 assert.equal(await rows.count(),0)
 assert.equal(await input.inputValue(),'')
 assert.equal(await reader(v).count(),0)
}
async function late(v){
 const {p,input,test,dialog}=v
 let start,release
 const arrived=new Promise(ok=>{start=ok}),gate=new Promise(ok=>{release=ok})
 test.hook=async a=>{
   if(a.key!==versionPath)return false
   start();await gate
   try{await a.reply(test.doc)}catch{}
   return true
 }
 await v.search()
 try{
   await input.press('Enter')
   await Promise.race([arrived,delay(3700).then(()=>{throw Error('missing document read')})])
   await p.keyboard.press('Escape');await restored(v,0)
   await input.fill('换个词')
 }finally{release()}
 await delay(400)
 assert.equal(await reader(v).count(),0)
 assert.equal(await input.inputValue(),'换个词')
 test.hook=null
 await shown(v.rows.first());await enter(v)
 const header=dialog.locator('header button')
 await header.focus();await p.keyboard.press('Control+k')
 await restored(v,0)
 await enter(v)
 await reader(v).evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',keyCode:229,bubbles:true,cancelable:true})))
 assert.equal(await reader(v).count(),1)
 await p.keyboard.press('Escape');await restored(v,0)
}
async function expiry(v){
 const {p,dialog}=v
 await v.search()
 for(const action of ['.dr-expand','.dr-controls > button','header button','.dr-pages .dr-link:not([disabled])']){
   await enter(v)
   if(action.startsWith('.dr-pages'))await dialog.getByRole('button',{name:/查看可见文本/}).click()
   await dialog.evaluate((el,action)=>{
     // Model a busy UI thread running a queued click before the expiry timer.
     const saved=performance.now.bind(performance),descriptor=Object.getOwnPropertyDescriptor(performance,'now')
     Object.defineProperty(performance,'now',{configurable:true,value:()=>saved()+65000})
     try{el.querySelector(action).click()}
     finally{if(descriptor)Object.defineProperty(performance,'now',descriptor);else delete performance.now}
   },action)
   await blocked(v)
   await retry(v)
 }
 assert.equal(await p.evaluate(()=>location.pathname),'/today')
}
async function renewal(v){
 const {p,test}=v
 await v.search();await enter(v)
 let proofs=0
 test.hook=async a=>{
   if(a.key!=='/api/v1/search'||!a.req.headers()['if-none-match'])return false
   proofs++
   if(proofs===1)return false
   await a.reply({error:'CHANGED'},409);return true
 }
 await p.clock.fastForward(46000)
 await p.waitForTimeout(250)
 assert.equal(proofs,1)
 assert.equal(await reader(v).count(),1)
 await p.clock.fastForward(46000)
 await blocked(v)
 assert.equal(proofs,2)
 assert.equal(raw(v).length,1)
}

async function syncRace(v){
 const {p,dialog}=v
 await v.search()
 for(const name of ['mwb-data-deleted','mwb-data-synced']){
   await enter(v)
   await dialog.locator('.cmd-version').evaluate((el,name)=>{
     window.dispatchEvent(new Event(name));el.click()
   },name)
   await blocked(v)
   assert.equal(await p.evaluate(()=>location.pathname),'/today')
   await retry(v)
 }
}
async function deferred(v){
 const {p,input}=v
 let release,notice,calls=0
 const gate=new Promise(ok=>{release=ok}),arrived=new Promise(ok=>{notice=ok})
 await p.route('**/assets/desk-sections-*.js*',async route=>{
   if(++calls===1){await route.abort('failed');return}
   notice();await gate;await route.fallback()
 })
 try{
   await v.search();await input.press('Enter')
   const again=button(p,'重新加载文档快读')
   await again.click()
   await Promise.race([arrived,delay(3800).then(()=>{throw Error('missing retry')})])
   await shown(button(p,'返回结果'))
   assert(await button(p,'返回结果').evaluate(el=>document.activeElement===el))
   await p.keyboard.press('Control+k')
   await restored(v,0)
 }finally{release()}
 await delay(160)
 assert.equal(raw(v).length,0)
 assert.equal(await reader(v).count(),0)
 await enter(v);assert.equal(raw(v).length,1)
}
const sizes=[[320,700],[360,740],[375,812],[390,844],[412,915],[568,320],[667,375],[768,1024],[1024,768],[1280,720],[1440,960],[1920,1080]]
async function main(){
 const app=await start(),results=[]
 try{
   const run=async(test,w,h)=>{
     const v=await setup(app,w,h,test===renewal?{clock:day+'T10:00:00+08:00'}:{})
     try{
       await v.load()
       const result=await test(v)
       v.clean()
       results.push({name:test.name,w,h,...result})
     }catch(e){
       console.log(JSON.stringify({test:test.name,w,h,issue:e.message.slice(0,380),stack:e.stack?.split('\n').filter(s=>s.includes('finder-passages.browser')).slice(0,4),
        errors:v.errors,unexpected:v.unexpected,paths:v.requests.slice(-3)}))
       throw e
     }finally{await v.close()}
   }
   for(const [w,h]of sizes)await run(layout,w,h)
   for(const test of [badReference,syncRace,deferred,formats,paginate,invalidations,late,expiry,renewal]){
     for(const [w,h]of [[390,844],[1440,960]])await run(test,w,h)
   }
 }finally{await app.stop()}
 console.log(JSON.stringify({version:app.version,unexpected:0,writes:0,external:0,errors:0,results}))
}
module.exports={start,setup,shown,gone,enter,reader,raw,current,button,delay,stamp,sizes,space,root,path,versionPath,title,primary,uid,spaces,day}
if(require.main===module)main().catch(e=>{console.error(e.name);process.exitCode=1})
