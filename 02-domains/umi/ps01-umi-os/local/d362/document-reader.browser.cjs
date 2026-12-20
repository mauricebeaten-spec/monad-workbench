'use strict'
// Synthetic fixtures only. Run after building the isolated daily shell.
const {start,spaces,uid}=require('./today-board.browser.cjs')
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
   row.text=i===0?primary:['逆光时看反光最亮的位置，适当缩小光源面积。','浅色背景会产生二次反光，调低侧灯之后再看阴影。','控制镜面反光的范围，让纹理在不同角度都能看清。'][i%3]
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
function sparse(){
 const id=uid(7001),version=uid(7002)
 const data={version_id:version,title:'观察笔记',kind:'LEARNING',paragraphs:[
  {ordinal:1,text:'先整理每次观察的环境条件。',content_origin:'COURSE_SOURCE',field:'section'},
  {ordinal:3,text:'不应错配的下一段',content_origin:'PERSONAL_UNDERSTANDING',field:'section'}]}
 const excerpt='确认反光。'
 return {original:{id,workspace_id:space,row_version:2,data},
  hit:envelope({source_id:id,version:2,version_id:version,source_kind:'LEARNING',title:data.title,
     content_origin:'AI_EXTENSION',source_field:'section',source_label:'学习条目',field:'BODY',match:'EXACT',ordinal:2,
     excerpt,location:{fragment:2,page_basis:'LEARNING_PARAGRAPH',page:null,position:{paragraph:2},start_char:0,end_char:[...excerpt].length}})}
}
async function desk(app,w,h){
 const v=await app.scene(w,h),p=v.page,table=fixture(),missing=sparse()
 const requests=[],state={tag:'"read1"',page:{items:table.hits,next_cursor:'cursor2'},original:table.doc,missing}
 const search=p.locator('.document-search')
 const input=search.locator('input[type=search]'),go=search.getByRole('button',{name:'检索',exact:true})
 const result=search.locator('[aria-label="检索结果"]')
 const reader=search.locator('[aria-label="检索命中的文档原文"]')
 v.state.override=async packet=>{
   const {key,req,url,reply,route}=packet
   if(req.method()!=='GET')return false
   if(state.hook&&await state.hook(packet))return true
   if(key==='/api/v1/learning-items'||key==='/api/v1/meetings'||key==='/api/v1/experiments'||key==='/api/v1/learning-links'){
     await reply({items:[],next_cursor:null});return true
   }
   if(key.endsWith('/documents')){
     await reply({documents:key===root?[table.record]:[]});return true
   }
   if(key==='/api/v1/search'){
     const tag=req.headers()['if-none-match']
     requests.push([tag||'-',url.searchParams.get('q'),url.searchParams.get('cursor')])
     if(url.searchParams.get('workspace_id')!==space)v.unexpected.push('wrong space')
     const headers={'cache-control':'no-store','etag':state.tag,'x-mwb-release-access':'daily-core'}
     await route.fulfill(tag===state.tag?{status:304,headers}:{status:200,headers,json:state.page});return true
   }
   if(key.includes('/versions/')||key==='/api/v1/learning-items/'+missing.original.id){
      if(url.searchParams.get('current_only')!=='true')v.unexpected.push('current_only')
      await reply(key===root+'/'+target+'/versions/'+version_id?state.original:missing.original);return true
   }
   return false
 }
 const ask=async (term=theme)=>{
    await input.fill(term);await go.click()
    await result.locator('.dr-hit').first().waitFor({state:'visible'})
 }
 const load=async()=>{
   await p.goto('https://today.invalid/knowledge',{waitUntil:'load'})
   await p.getByRole('tab',{name:'文档库与检索'}).click()
   await p.getByLabel('资料空间',{exact:true}).selectOption(space)
   await input.waitFor({state:'visible'})
 }
 return {...v,p,w,h,table,missing,search,go,result,input,reader,load,ask,test:state,queries:requests}
}

const sizes=[[320,700],[360,740],[375,812],[390,844],[412,915],[568,320],[667,375],[768,1024],[1024,768],[1280,720],[1440,960],[1920,1080]]
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true})
const hit=(v,n=0)=>v.result.locator('.dr-hit').nth(n)
const shown=loc=>loc.waitFor({state:'visible'}),gone=loc=>loc.waitFor({state:'detached'})
const noWidth=async v=>assert.equal(await v.p.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0)
async function centered(loc,kind){
 const box=await loc.evaluate(el=>{
    const b=el.getBoundingClientRect(),x=b.left+b.width/2,y=b.top+b.height/2
    return [Math.round(b.top),Math.round(b.bottom),el.contains(document.elementFromPoint(x,y))]
 })
 assert.equal(box[2],true,kind+' '+box)
 return box.slice(0,2)
}
const clean=v=>{
 for(const a of [v.unexpected,v.errors,v.external,v.operations])assert.equal(a.length,0,'unexpected activity')
}
async function scan(v){
 const {reader,result,p,w,h,table}=v
 await v.ask('“反光”')
 const start=await result.evaluate(el=>{
   const visible=Array.from(el.querySelectorAll('.dr-hit')).filter(b=>b.getBoundingClientRect().bottom<innerHeight-66)
   return {full:visible.length,marks:el.querySelectorAll('.dr-preview mark').length}
 })
 assert.equal(start.marks,20)
 if(w===390)assert(start.full>=3)
 if(w===1440)assert(start.full>=4)
 await noWidth(v)
 const tabs=await p.getByRole('tablist',{name:'知识分类'}).evaluate(el=>Array.from(el.querySelectorAll('button')).map(b=>b.offsetTop))
 assert.equal(new Set(tabs).size,1)
 await hit(v).press('Enter')
 await shown(reader)
 const before=await reader.evaluate(el=>({
    top:Math.round(el.getBoundingClientRect().top),paragraphs:el.querySelectorAll('p').length,
    all:el.querySelectorAll('*').length,focus:document.activeElement===el
 }))
 assert(before.focus&&before.paragraphs<=3&&before.all<65)
 const mark=await centered(reader.locator('.dr-passage mark').first(),'opening')
 assert.equal(await reader.locator('.dr-passage').textContent(),primary)
 assert.equal(await reader.locator('.dr-fragment').count(),0)
 assert(await btn(reader,'上一处').isDisabled())
 await noWidth(v)
 await reader.locator('.dr-expand').click()
 const current=reader.locator('.dr-fragment[aria-current]')
 await shown(current)
 assert.equal(await current.locator('p').textContent(),primary)
 await centered(current.locator('mark'),'expanded')
 const jump=reader.getByRole('navigation',{name:'原文翻页 · 开头'})
 if(w===320||w===1440||w===390){
   await btn(jump,'跳转到页码或文本组').click()
   const value=jump.getByLabel('跳转位置')
   await value.fill('101');await value.press('Enter')
   await shown(jump.getByText('这个位置没有可见文本。'))
   await value.fill('96');await value.press('Enter')
   const got=reader.getByText('PDF 第 96 页 · 文本项 1',{exact:true})
   await shown(got);await centered(got,'jump')
   await noWidth(v)
   await btn(jump,'跳转到页码或文本组').click()
   await value.fill('96');await value.press('Enter')
   assert(await got.evaluate(el=>el.parentElement===document.activeElement))
   await btn(jump,'跳转到页码或文本组').click()
   await value.press('Escape')
   assert.equal(await value.isVisible(),false);await shown(reader)
   await btn(jump,'跳转到页码或文本组').click()
   await jump.getByLabel('按什么跳转').selectOption('group')
   await value.fill('250');await btn(jump,'跳转').click()
   await shown(reader.getByText('PDF 第 100 页 · 文本项 50',{exact:true}))
   await btn(jump,'定位命中').click()
   await centered(current.locator('mark'),'jump back')
 }
 const total=await reader.locator('.dr-fragment').count()
 assert.equal(total,20)
 await noWidth(v)
 if(h>540)await centered(btn(reader,'返回结果'),'back')
 await btn(reader,'下组').last().click()
 await gone(current)
 assert.equal(await reader.locator('.dr-fragment').count(),20)
 await btn(reader,'定位命中').first().click()
 await shown(current)
 await centered(current.locator('mark'),'relocated')
 await reader.locator('.dr-expand').click()
 await gone(current)
 assert(await reader.locator('.dr-expand').evaluate(b=>b===document.activeElement))
 await btn(reader,'下一处').click()
 await shown(reader.getByText('2 / 20',{exact:true}))
 assert.equal(await reader.locator('.dr-passage').textContent(),table.hits[1].data.excerpt)
 await p.keyboard.press('Escape')
 await gone(reader)
 await centered(hit(v,1),'second')
 assert(await hit(v,1).evaluate(el=>el===document.activeElement))
 await hit(v,19).click()
 await shown(reader.getByText('20 / 20',{exact:true}))
 assert(await btn(reader,'下一处').isDisabled())
 await centered(reader.locator('.dr-passage mark'),'last')
 await btn(reader,'返回结果').click()
 await gone(reader)
 await centered(hit(v,19),'return')
 assert(await hit(v,19).evaluate(el=>el===document.activeElement))
 await noWidth(v)
 return {w,h,full:start.full,mark,...before,total}
}
function barrier(){
 let open,arrived
 const done=new Promise(resolve=>open=resolve),entered=new Promise(resolve=>arrived=resolve)
 return {open,entered,async wait(){arrived();await done}}
}
async function hidden(v){
 assert.equal(await v.reader.count(),0)
 assert.equal(await v.search.getByText('不应错配的下一段').count(),0)
}
async function changed(v,tag,items,next_cursor=null){
 v.test.tag='"'+tag+'"'
 v.test.page={items,next_cursor}
 await v.input.fill('')
 await v.ask(tag==='segmented'?'反光 范围':tag==='TITLE'?'光线':tag==='SOURCE'?'周末':theme)
}
async function fail(v){
 await shown(v.search.getByText(/原文未能核对/))
 await hidden(v)
 assert.equal(await v.result.count(),0)
}
async function withHold(v,match,action){
 const gate=barrier()
 let blocked=false
 v.test.hook=async packet=>{
    if(blocked||!match(packet))return false
    blocked=true
    await gate.wait()
    return false
 }
 try{
   await action(()=>Promise.race([gate.entered,delay(3800).then(()=>{throw Error('request not seen')})]))
 }finally{
   gate.open();v.test.hook=null
 }
 await delay(80)
}
async function kinds(v){
 const {reader,table,test,p,missing,search}=v
 const rows=table.hits
 await changed(v,'hidden',[missing.hit])
 await hit(v).click()
 await fail(v)
 const real=missing.original.data.paragraphs[1]
 real.text='可见的反光观察'
 const record={...missing.hit.data,ordinal:3,content_origin:real.content_origin,excerpt:real.text}
 record.location={...record.location,fragment:3,position:{paragraph:3},end_char:[...real.text].length}
 await changed(v,'present',[envelope(record)])
 await hit(v).click();await shown(reader)
 assert.equal(await reader.locator('.dr-neighbor').count(),0)
 assert.equal(await reader.locator('.dr-passage').textContent(),real.text)
 await btn(reader,'查看学习引用').click()
 await shown(reader.getByText('本页没有可见的学习引用。'))
 const prior=missing.original.data.paragraphs
 prior.push({ordinal:4,text:'应区分的延伸',content_origin:'AI_EXTENSION',field:'section'})
 await changed(v,'adjacent',[envelope(record)])
 await hit(v).click();await shown(reader)
 assert.equal(await reader.getByText('应区分的延伸').count(),0)
 await reader.locator('.dr-expand').click()
 assert((await reader.locator('.dr-fragment').last().textContent()).includes('AI 延伸'))
 const note=uid(8081),words='🟡 留意反光范围'
 test.hook=async({key,reply,url})=>{
    if(key!=='/api/v1/notes/'+note)return false
    if(url.searchParams.get('workspace_id')!==space||url.searchParams.get('current_only')!=='true'||url.searchParams.get('version')!=='3')
        v.unexpected.push('unbound meeting')
    await reply({id:note,row_version:3,workspace_id:space,data:{title:'观察记录',version_id:uid(8082),markdown:'先做准备\r\n\r\n'+words}})
    return true
 }
 await changed(v,'note',[envelope({...rows[0].data,source_kind:'MEETING',source_id:note,title:'观察记录',
    source_label:'会议笔记',version_id:uid(8082),excerpt:words,ordinal:3,location:{fragment:3,page:null,page_basis:'MEETING_PARAGRAPH',
    position:{paragraph:3},start_char:0,end_char:[...words].length}})])
 await hit(v).click();await shown(reader)
 assert.equal(await reader.locator('.dr-passage').textContent(),words)
 test.hook=null
 const item=rows[0].data,location={paragraph:19},label='<>长文 & 笔记.docx'
 const leading='灯'.repeat(936),full=leading+words+'<em data-sample>结束</em>'
 const loc={fragment:1,page_basis:'OOXML_EXPLICIT_BREAKS',position:location,page:1,start_char:936,end_char:936+[...words].length}
 test.original={...table.record,filename:label,extracted:{status:'TEXT',page_basis:loc.page_basis,fragments:[{text:full,page:1,location}]}}
 await changed(v,'word',[envelope({...item,ordinal:1,location:loc,title:label,excerpt:words})])
 await hit(v).click();await shown(reader)
 assert.equal(await reader.locator('.dr-passage').textContent(),words)
 assert((await reader.textContent()).includes('Word 分页标记段 1 · 段落 19'))
 await reader.locator('.dr-expand').click()
 assert.equal(await reader.locator('.dr-fragment p').textContent(),full)
 assert.equal(await reader.locator('.dr-fragment p em[data-sample]').count(),0)
 await centered(reader.locator('.dr-fragment mark'),'long paragraph')
 await noWidth(v)
 await changed(v,'segmented',[envelope({...item,ordinal:1,match:'SEGMENTED',location:loc,title:label,excerpt:words})])
 await hit(v).click();await shown(reader)
 await reader.locator('.dr-expand').click()
 await centered(reader.locator('.dr-fragment .dr-range'),'segmented range')
 await noWidth(v)
 const id=uid(99),end='💡心里有光',span='\n反光'+end
 const body='灯'.repeat(8191)+'\r'+span+'。'.repeat(20000)
 const lineLoc={...loc,start_char:8192,end_char:8192+[...span].length}
 test.original={...table.record,filename:label,extracted:{status:'TEXT',page_basis:loc.page_basis,fragments:[{text:body,page:1,location}]}}
 await changed(v,'edges',[envelope({...item,ordinal:1,location:lineLoc,title:label,excerpt:span})])
 await hit(v).click();await shown(reader)
 await reader.locator('.dr-expand').click()
 const active=reader.locator('.dr-fragment[aria-current] .dr-range')
 assert.equal(await active.textContent(),span)
 await centered(active.locator('mark'),'from CRLF')
 await btn(reader,'下组').last().click();await gone(active);await noWidth(v)
 await btn(reader,'定位命中').first().click();await centered(active.locator('mark'),'after relocation')
 const nav=reader.getByRole('navigation',{name:'原文翻页 · 开头'})
 await btn(nav,'跳转到段号或文本组').click()
 await nav.getByLabel('跳转位置').fill('19')
 await btn(nav,'跳转').click()
 await shown(reader.getByText('Word 分页标记段 1 · 段落 19 · 未完',{exact:true}))
 await gone(active);await noWidth(v)
 await btn(nav,'定位命中').click()
 await centered(active.locator('mark'),'Word return')
 const repeat='反光方向'+id+'反光'
 const partial=id.slice(-8)+'反光',at=[...repeat].length
 test.original={...table.record,filename:label,extracted:{status:'TEXT',page_basis:loc.page_basis,fragments:[{text:repeat,page:1,location}]}}
 await changed(v,'code',[envelope({...item,ordinal:1,location:{...loc,start_char:at-[...partial].length,end_char:at},
    title:label,excerpt:partial})])
 await hit(v).click();await shown(reader)
 await reader.locator('.dr-expand').click()
 assert(!(await reader.textContent()).includes(id))
 assert.equal(await active.textContent(),'#0099反光')
 assert.equal(await reader.locator('.dr-fragment mark').count(),1)
 const blank={...table.record,extracted:{...table.doc.extracted,status:'NO_TEXT_LAYER',fragments:[]}}
 test.original=blank
 for(const field of ['TITLE','SOURCE']){
   await changed(v,field,[envelope({...item,field,ordinal:field==='TITLE'?0:-1,location:null,excerpt:null})])
   await hit(v).click();await shown(reader)
   assert.equal(await reader.locator('.dr-expand').count(),0)
   assert((await reader.textContent()).includes(field==='SOURCE'?blank.source_label:blank.filename))
 }
 const longName=uid(88)+'深度记录'.repeat(25)+'.pdf'
 const longDoc={...table.doc,filename:longName}
 test.original=longDoc
 await changed(v,'long',[envelope({...item,title:longName})])
 await hit(v).click();await shown(reader)
 await centered(reader.locator('.dr-passage mark'),'long title')
 assert(!(await reader.textContent()).includes(uid(88)))
 await noWidth(v)
 test.original=table.doc
 await v.input.fill('“ ”')
 assert(await v.go.isDisabled())
 assert.equal(await search.locator('.dr-reading').count(),0)
 await hidden(v)
 test.page={items:[],next_cursor:null}
 await v.input.fill('无匹配');await v.input.press('Enter')
 await shown(search.getByText('此空间没有匹配的资料。'))
 assert.equal(await p.locator('[aria-label="检索结果"] .dr-hit').count(),0)
}
async function pages(v){
 const {result,test,table,queries}=v
 const at=n=>result.getByText('第 '+n+' 页',{exact:false})
 await changed(v,'one',table.hits,'b')
 async function turn(name,n,cursor,next,tag='page'+n){
    test.tag='"'+tag+'"'
    test.page={items:[table.hits[n]],next_cursor:next}
    await btn(result,name).last().click()
    await shown(at(n))
    assert.equal(queries.at(-1)[2],cursor)
    assert.equal(queries.at(-1)[0],test.tag)
    await noWidth(v)
 }
 await turn('下一页',2,'b','c')
 await turn('下一页',3,'c',null)
 await turn('上一页',2,'b','c')
 await turn('上一页',1,null,'b')
 let conflict=0
 test.hook=async({key,url,reply})=>{
    if(key!=='/api/v1/search'||!url.searchParams.get('cursor'))return false
    conflict++;await reply({error:'SEARCH_RESULTS_CHANGED'},409);return true
 }
 await turn('下一页',1,null,'b','fresh')
 assert.equal(conflict,1);test.hook=null
 test.page={items:[table.hits[0]],next_cursor:'b'}
 test.tag='"loop"'
 await btn(result,'下一页').first().click()
 await shown(v.search.getByText(/检索结果无法核对/))
 assert.equal(await result.count(),0)
}
async function timings(v){
 const {table,test,search,result,reader,input,p}=v
 const raw=({key})=>key.includes('/versions/')
 const proof=({key,req})=>key==='/api/v1/search'&&!!req.headers()['if-none-match']
 async function start(){
    await input.fill('');await v.ask()
 }
 await withHold(v,proof,async wait=>{
    await input.fill('反光');await v.go.click();await wait()
    assert.equal(await result.count(),0)
    await input.fill('新词')
 })
 await hidden(v)
 assert.equal(await result.count(),0)
 await start()
 await withHold(v,raw,async wait=>{
    await hit(v).click();await wait()
    await hit(v,1).click()
    await shown(reader.getByText('2 / 20',{exact:true}))
 })
 assert.equal(await reader.locator('.dr-passage').textContent(),table.hits[1].data.excerpt)
 await btn(reader,'返回结果').click()
 await withHold(v,raw,async wait=>{
    await hit(v).click();await wait()
    await hit(v,1).focus()
 })
 await shown(v.result.locator('.dr-hit[aria-busy=false]').first())
 await gone(v.result.locator('.dr-hit[aria-busy=true]'))
 assert(await hit(v,1).evaluate(el=>el===document.activeElement))
 await hidden(v)
 await withHold(v,proof,async wait=>{
    await hit(v).click();await wait()
    await hidden(v)
    await input.fill('另一个查询')
 })
 await hidden(v)
 await start()
 test.hook=async packet=>{
    if(!proof(packet))return false
    await packet.route.fulfill({status:304,headers:{etag:'"other"'}});return true
 }
 await hit(v,19).click();await fail(v)
 await centered(search.locator('.dr-note'),'error')
 test.hook=null
 for(const patch of [{workspace_id:spaces[0].id},{version_no:2},{document_id:uid(55)}]){
    test.original={...table.doc,...patch}
    await start();await hit(v).click();await fail(v)
 }
 test.original=table.doc
 test.page={items:[{...table.hits[0],workspace_id:spaces[0].id}],next_cursor:null}
 await input.fill('');await input.fill('反光');await v.go.click()
 await shown(search.getByText(/检索结果无法核对/));await hidden(v)
 test.page={items:table.hits,next_cursor:'b'}
 await start()
 await hit(v).click();await shown(reader)
 await p.evaluate(d=>window.dispatchEvent(new CustomEvent('mwb-data-deleted',{detail:d})),{space,id:target,kind:'DOCUMENT'})
 await gone(reader);await gone(result)
 await start()
 await hit(v).click();await shown(reader)
 await v.context.setOffline(true)
 await gone(reader);await gone(result)
 await v.context.setOffline(false)
 await shown(hit(v))
 await hit(v).click();await shown(reader)
 await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
 await gone(reader);await gone(result)
 await p.evaluate(()=>window.dispatchEvent(new Event('pageshow')))
 await shown(hit(v))
 await withHold(v,raw,async wait=>{
    await hit(v).click();await wait()
    await p.getByLabel('资料空间',{exact:true}).selectOption(spaces[1].id)
 })
 await hidden(v)
 assert.equal(await input.inputValue(),'')
 assert.equal(await result.count(),0)
 await p.getByLabel('资料空间',{exact:true}).selectOption(space)
 await start()
 test.hook=async packet=>{
    if(!proof(packet))return false
    await packet.reply({error:'FORBIDDEN'},403);return true
 }
 await hit(v).click()
 await shown(p.getByText(/资料权限已变化/))
 await gone(search)
}
async function main(){
 const app=await start(),results=[]
 try{
   const run=async(name,w,h,test)=>{
     const v=await desk(app,w,h)
     try{
        await v.load()
        const data=await test(v)
        clean(v)
        results.push({name,w,h,...data})
     }catch(e){
        console.log(JSON.stringify({name,w,h,errors:v.errors,unexpected:v.unexpected,requests:v.requests.slice(-6),
           message:e.message?.slice(0,450),stack:e.stack?.split('\n').filter(x=>x.includes('document-reader.browser')).slice(0,3)}))
        throw e
     }finally{await v.close()}
   }
   for(const test of [kinds,pages,timings]){
     for(const [w,h]of [[390,844],[1440,960]])await run(test.name,w,h,test)
   }
   for(const [w,h] of sizes)await run('viewport',w,h,scan)
 }finally{await app.stop()}
 console.log(JSON.stringify({browser:app.version,external:0,writes:0,unexpected:0,errors:0,results}))
}
main().catch(e=>{console.error(e.name);process.exitCode=1})
