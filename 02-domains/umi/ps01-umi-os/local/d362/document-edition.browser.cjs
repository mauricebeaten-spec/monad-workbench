'use strict'
// Compiled application in fresh browser contexts. All content is synthetic and all requests intercepted.
const assert=require('node:assert/strict')
const {start,setup,shown,gone,enter,reader,raw,current,button,delay,stamp,sizes,space,root,path,versionPath,
    title,primary,uid,spaces,day}=require('./finder-passages.browser.cjs')
const area=v=>v.p.locator('article.ed-sheet')
const target=v=>area(v).locator('.dr-fragment[aria-current]')
const rail=v=>area(v).locator('.ed-rail')
const item=(v,n)=>area(v).locator('[data-row="'+n+'"]').first()
const controls=v=>area(v).locator('.ed-rail .dr-paging')
const count=v=>controls(v).locator('.dr-jump-count')
const problem=v=>v.p.locator('.ed-problem')
const ready=async v=>{await shown(area(v));await v.p.evaluate(()=>document.fonts.ready)}
const active=loc=>loc.evaluate(e=>document.activeElement===e)
const jump=async(v,value,unit)=>{
  await count(v).click()
  const controls=rail(v)
  const input=controls.getByLabel('跳转位置')
  await shown(input)
  assert(await active(input))
  if(unit)await controls.getByLabel('按什么跳转').selectOption(unit)
  await input.fill(String(value));await input.press('Enter')
}
async function begin(v,n=0){
  await v.search()
  await enter(v)
  for(let i=0;i<n;i++)await v.p.keyboard.press('ArrowRight')
  if(n)await shown(reader(v).getByText(v.table.hits[n].data.excerpt,{exact:true}).first())
}
async function open(v){
  await button(v.p,'查看文档与版本').click()
  await gone(v.dialog)
  await v.p.waitForURL('https://today.invalid/knowledge')
}
async function first(v,n=0){
  await begin(v,n);await open(v);await ready(v)
}
async function fit(v){
  const bounds=await v.p.evaluate(()=>{
     const box=el=>el.getBoundingClientRect()
     const sheet=document.querySelector('.ed-sheet')
     const bar=sheet.querySelector('.ed-rail')
     const buttons=[...sheet.querySelectorAll('.ed-reading button')].map(box).filter(r=>r.width&&r.height)
     return {spill:Math.max(0,document.documentElement.scrollWidth-innerWidth,sheet.scrollWidth-sheet.clientWidth,bar?bar.scrollWidth-bar.clientWidth:0),
      small:buttons.filter(b=>b.width<43.5||b.height<43.5).length}
  })
  assert(bounds.spill<2&&!bounds.small,JSON.stringify(bounds))
}
async function visibleText(loc){
 const data=await loc.evaluate(el=>{
   const r=el.getBoundingClientRect(),rail=el.closest('.ed-sheet')?.querySelector('.ed-rail')?.getBoundingClientRect()
   const top=Math.max(64,rail&&innerHeight>540?rail.bottom:0)
   const margin=innerWidth<=900?70:20
   return {y:Math.round(r.top),low:Math.round(r.bottom),top:Math.round(top),height:innerHeight,
     visible:r.bottom>=top+5&&r.top<innerHeight-margin&&r.left>=-1&&r.right<=innerWidth+1}
 })
 assert(data.visible,JSON.stringify(data))
 return data.y
}
async function privatePlace(v){
 const exposed=await v.p.evaluate(terms=>[location.href,JSON.stringify(history.state),JSON.stringify(localStorage),
  JSON.stringify(sessionStorage)].some(s=>terms.some(t=>s.includes(t))),[title,primary,'反光',v.table.hits[0].data.reference.excerpt_hash])
 assert(!exposed)
}
async function layout(v){
 await first(v)
 const {p}=v,match=target(v)
 await shown(match)
 assert.equal(await match.getAttribute('data-row'),'1175')
 assert.equal(await match.locator('.dr-range').textContent(),primary)
 assert(await active(match))
 const y=await visibleText(match.locator('.dr-anchor'))
 const metrics=await area(v).evaluate(box=>({nodes:box.querySelectorAll('*').length,fragments:box.querySelectorAll('.dr-fragment').length,choices:box.querySelectorAll('.document-draft option').length}))
 assert.equal(metrics.fragments,20)
 assert.equal(metrics.choices,0)
 assert(metrics.nodes<220)
 assert.equal(await count(v).innerText(),'59 / 250')
 assert.deepEqual(raw(v).map(x=>x.only),['true','true'])
 await fit(v)
 await privatePlace(v)
 await current(controls(v),'下组').click()
 await shown(item(v,1180))
 assert(await active(area(v).locator('.dr-pages')))
 assert.equal(await target(v).count(),0)
 await current(controls(v),'定位命中').click()
 await visibleText(target(v).locator('.dr-anchor'))
 await count(v).click()
 await shown(rail(v).getByLabel('跳转位置'))
 await fit(v)
 await p.keyboard.press('Escape')
 assert(await active(count(v)))
 await jump(v,100)
 const end=item(v,4950)
 await shown(end)
 assert(await active(end))
 await visibleText(end.locator('p'))
 await jump(v,151)
 await shown(rail(v).getByText('这个位置没有可见文本。'))
 await p.keyboard.press('Escape')
 await jump(v,250,'group')
 await shown(item(v,4999))
 assert(await current(controls(v),'下组').isDisabled())
 await current(controls(v),'定位命中').click()
 await shown(match)
 await visibleText(match.locator('.dr-anchor'))
 await fit(v)
 assert.equal(raw(v).length,2)
 return {y,...metrics}
}
async function resume(v){
 await first(v,1)
 const {p}=v,hit=target(v)
 assert.equal(await hit.getAttribute('data-row'),'1207')
 assert.equal(await hit.locator('.dr-range').textContent(),v.table.hits[1].data.excerpt)
 await visibleText(hit.locator('.dr-anchor'))
 await current(rail(v),'版本列表').click()
 const same=current(p,'查看 v3')
 assert(await active(same))
 await same.click()
 await visibleText(hit.locator('.dr-anchor'))
 await current(rail(v),'本版操作').click()
 const tools=p.locator('section.ed-tools')
 assert(await active(tools))
 const toggle=tools.locator('summary')
 assert.equal(await tools.locator('.document-draft').count(),0)
 await toggle.click()
 const select=tools.getByLabel('选择文档原段')
 await shown(select)
 await select.selectOption('1207')
 assert.equal(await tools.locator('blockquote').innerText(),v.table.hits[1].data.excerpt)
 await toggle.click()
 await gone(select)
 await current(tools,'返回阅读').click()
 await visibleText(hit.locator('.dr-anchor'))
 await current(rail(v),'本版操作').click()
 await toggle.click()
 assert.equal(await select.inputValue(),'1207')
 await fit(v)
 assert.equal(raw(v).length,2)
}
function old(v){
 const {record}=v.test
 const prior={...record,id:uid(901),filename:'历史稿.pdf',version_no:1,source_label:'较早的样张'}
 const blank={...prior,id:uid(902),filename:'扫描稿.pdf',version_no:2}
 const body=(version,lines)=>({...version,extracted:{status:lines.length?'TEXT':'NO_TEXT_LAYER',page_basis:'PDF_PHYSICAL',fragments:lines}})
 v.test.hook=async({key,reply})=>{
   if(key===path)await reply({versions:[record,blank,prior]})
   else if(key===path+'/'+prior.id)await reply(body(prior,[{page:1,location:{item:4},text:'历史版本摘录。'}]))
   else if(key===path+'/'+blank.id)await reply(body(blank,[]))
   else return false
   return true
 }
}
async function versions(v){
 old(v)
 await first(v)
 const {p}=v
 await current(rail(v),'版本列表').click()
 await current(p,'查看 v1').click()
 await shown(area(v).getByText('历史版本摘录。'))
 assert.match(await area(v).innerText(),/历史版/)
 assert.equal(await area(v).locator('.dr-fragment[aria-current],.dr-range,.document-draft').count(),0)
 assert.equal(raw(v).at(-1).only,null)
 await current(rail(v),'版本列表').click()
 await current(p,'查看 v2').click()
 await shown(area(v).getByText(/未提取到文字层/))
 assert.equal(await area(v).locator('.dr-fragment,.document-draft,.dr-paging').count(),0)
 await current(area(v),'版本列表').click()
 await current(p,'查看 v3').click()
 await shown(item(v,0))
 assert.equal(await target(v).count(),0)
 assert(await current(controls(v),'回开头').isDisabled())
 await current(controls(v),'下组').click()
 await current(controls(v),'回开头').click()
 await shown(item(v,0));await fit(v)
}
async function docx(v){
 const {test,table}=v
 const row=structuredClone(table.hits[0])
 const caption='记录'+uid(710)+'.docx',pre='甲'.repeat(1023)+'🪞',text=pre+'反光再见。'+'乙'.repeat(1900)
 const e='反光再见。'
 row.data.title=caption
 row.data.excerpt=row.excerpt=e
 row.data.ordinal=3
 row.data.location={fragment:3,page_basis:'OOXML_EXPLICIT_BREAKS',page:5,position:{paragraph:57},start_char:[...pre].length,end_char:[...pre+e].length}
 test.list={items:[stamp(row)],next_cursor:null}
 test.record={...test.record,lifecycle_version:0,filename:caption}
 test.doc={...test.record,extracted:{status:'TEXT',page_basis:'OOXML_EXPLICIT_BREAKS',fragments:[
    {page:2,location:{paragraph:30},text:'第一句。'},
    {page:4,location:{paragraph:57},text:'分页前。'},
    {page:5,location:{paragraph:57},text},
    {page:8,location:{paragraph:98},text:'末段。'}
 ]}}
 await first(v)
 const hit=target(v)
 await shown(hit)
 assert.equal(await hit.locator('.dr-range').textContent(),e)
 assert.match(await hit.innerText(),/段落 57/)
 assert(!(await v.p.locator('.knowledge').innerText()).includes(uid(710)))
 await visibleText(hit.locator('.dr-anchor'))
 await fit(v)
 await jump(v,57)
 assert(await active(item(v,1)))
 await jump(v,98)
 assert(await active(item(v,3)))
 await current(controls(v),'定位命中').click()
 assert(await active(hit))
 await visibleText(hit.locator('.dr-anchor'))
}
async function mismatched(v){
 const {test,p}=v
 await begin(v)
 const bad=structuredClone(test.doc)
 bad.extracted.fragments[1175].text='另一处资料，不得展示。'
 test.doc=bad
 await open(v)
 await shown(problem(v))
 assert.equal(await area(v).count(),0)
 assert(!(await p.locator('.knowledge').innerText()).includes(bad.extracted.fragments[1175].text))
 await current(p,'返回版本列表').click()
 test.doc=v.table.doc
 await current(p,'查看 v3').click()
 await shown(item(v,0))
 assert.equal(await target(v).count(),0)
}
async function differentSpace(v){
 await begin(v)
 v.test.doc={...v.test.doc,workspace_id:uid(254)}
 await open(v)
 await shown(problem(v))
 assert.equal(await area(v).count(),0)
 assert(!(await v.p.locator('.knowledge').innerText()).includes(primary))
}
async function changed(v){
 await begin(v)
 const other={...v.test.record,id:uid(900),version_no:4}
 v.test.hook=async({key,reply})=>{
    if(key===root)await reply({documents:[other]})
    else if(key===path)await reply({versions:[other,v.test.record]})
    else return false
    return true
 }
 await open(v)
 await shown(problem(v))
 await shown(current(v.p,'查看 v4'))
 assert.equal(raw(v).length,1)
 assert.equal(await area(v).count(),0)
}
async function declined(v){
 await begin(v)
 v.test.hook=async({key,reply})=>{
   if(key!==versionPath)return false
   await reply({error:'FORBIDDEN'},403);return true
 }
 await open(v)
 await shown(v.p.getByText(/资料权限已变化/))
 assert.equal(await area(v).count(),0)
 assert(!(await v.p.locator('.knowledge').innerText()).includes(title))
}
async function late(v,switchSpace=true){
 const {p,test}=v
 await begin(v)
 let start,release
 const arrived=new Promise(ok=>{start=ok}),gate=new Promise(ok=>{release=ok})
 test.hook=async packet=>{
   if(packet.key!==versionPath)return false
   start();await gate
   try{await packet.reply(test.doc)}catch{}
   return true
 }
 await open(v)
 const field=p.locator('.knowledge input[maxlength="240"]')
 try{
    await Promise.race([arrived,delay(3500).then(()=>{throw Error('missing current read')})])
    if(switchSpace)await p.getByLabel('资料空间',{exact:true}).selectOption(spaces[0].id)
    else await field.fill('先记录新的来源')
 }finally{release()}
 if(switchSpace){
    await delay(150)
    assert.equal(await area(v).count(),0)
    assert(!(await p.locator('.knowledge').innerText()).includes(primary))
 }else{
    await ready(v)
    assert(await active(field))
    assert.equal(await field.inputValue(),'先记录新的来源')
 }
}
async function keepFocus(v){await late(v,false)}
async function disconnect(v){
 await first(v)
 await v.context.setOffline(true)
 await gone(area(v))
 assert.equal(await target(v).count(),0)
 assert(!(await v.p.locator('.knowledge').innerText()).includes(primary))
 await v.context.setOffline(false)
 await shown(current(v.p,title))
 assert.equal(await area(v).count(),0)
}
async function renewed(v){
 await first(v)
 const {p}=v
 await current(controls(v),'下组').click()
 await shown(item(v,1180))
 await p.clock.fastForward(46000)
 await delay(250)
 assert.equal(await count(v).innerText(),'60 / 250')
 assert.equal(raw(v).length,2)
 await p.evaluate(()=>window.dispatchEvent(new Event('mwb-device-revoked')))
 await gone(area(v))
 await shown(p.getByText(/原会话或设备授权已失效|重新登录/).first())
 assert.equal(await p.locator('.knowledge').count(),0)
 const body=await p.locator('body').textContent()
 assert(!body.includes(primary)&&!body.includes(title))
}
async function latest(v){
 await first(v)
 const {test,table,p}=v
 const next={...test.record,id:uid(977),version_no:4}
 const row=structuredClone(table.hits[0])
 row.id=row.data.version_id=row.navigation.version_id=next.id
 row.row_version=row.data.version=4
 row.data.excerpt=row.excerpt='换版核对反光位置。'
 row.data.location.end_char=[...row.excerpt].length
 const nextDoc=structuredClone(test.doc)
 Object.assign(nextDoc,next)
 nextDoc.extracted.fragments[1175].text=row.excerpt
 test.list={items:[stamp(row)],next_cursor:null}
 test.hook=async({key,reply})=>{
    if(key===root)await reply({documents:[next]})
    else if(key===path)await reply({versions:[next,test.record]})
    else if(key===path+'/'+next.id)await reply(nextDoc)
    else return false
    return true
 }
 await begin(v)
 await open(v)
 await shown(current(p,'查看 v4'))
 await shown(target(v))
 assert.equal(await target(v).locator('.dr-range').innerText(),row.excerpt)
 assert.match(await rail(v).innerText(),/v4/)
 await visibleText(target(v).locator('.dr-anchor'))
}
async function large(v){
 const {test,p}=v
 const full=Array.from({length:12000},(_,i)=>({page:Math.floor(i/50)+1,location:{item:i%50+1},text:'样张 '+i+' · '+('对照'.repeat(26))}))
 const hit=structuredClone(v.table.hits[0]),last=full.at(-1)
 last.text=hit.excerpt
 hit.data.ordinal=12000
 Object.assign(hit.data.location,{fragment:12000,page:last.page,position:last.location})
 test.list={items:[stamp(hit)],next_cursor:null}
 test.doc={...test.record,extracted:{status:'TEXT',page_basis:'PDF_PHYSICAL',fragments:full}}
 await first(v)
 assert.equal(await target(v).getAttribute('data-row'),'11999')
 assert.equal(await count(v).innerText(),'600 / 600')
 assert.equal(await area(v).locator('.dr-fragment').count(),20)
 assert.equal(await area(v).locator('.document-draft option').count(),0)
 await visibleText(target(v).locator('.dr-anchor'))
 await fit(v)
 await jump(v,1,'group')
 await shown(item(v,0))
 await current(controls(v),'定位命中').click()
 await visibleText(target(v).locator('.dr-anchor'))
 assert.equal(await p.locator('.knowledge .ed-sheet').count(),1)
}

async function continued(v){
 const {test,table,p}=v
 const e='反光在手柄旁。',tail='甲'.repeat(1500)
 const row=structuredClone(table.hits[0])
 row.data.excerpt=row.excerpt=e
 row.data.ordinal=1
 row.data.location={fragment:1,page_basis:'PDF_PHYSICAL',page:1,position:{item:2},start_char:1500,end_char:1500+e.length}
 test.list={items:[stamp(row)],next_cursor:null}
 test.doc={...test.record,extracted:{status:'TEXT',page_basis:'PDF_PHYSICAL',
    fragments:[{page:1,location:{item:2},text:tail+e+'乙'.repeat(293)}]}}
 await first(v)
 const hit=target(v)
 assert.equal(await area(v).locator('[data-row="0"]').count(),2)
 assert.equal(await hit.locator('.dr-range').textContent(),e)
 const before=await visibleText(hit.locator('.dr-anchor'))
 await current(rail(v),'本版操作').click()
 await current(area(v),'返回阅读').click()
 assert(await active(hit))
 const after=await visibleText(hit.locator('.dr-anchor'))
 assert(Math.abs(after-before)<3,JSON.stringify({before,after}))
 await current(rail(v),'版本列表').click()
 await current(p,'查看 v3').click()
 assert(await active(hit))
 await visibleText(hit.locator('.dr-anchor'))
}
async function revised(v){
 await first(v)
 const changed={...v.test.record,id:uid(605),version_no:4,filename:'修订文档.pdf'}
 v.test.hook=async({key,reply})=>{
     if(key===root)await reply({documents:[changed]})
     else if(key===path)await reply({versions:[changed,v.test.record]})
     else return false
     return true
 }
 await v.p.clock.fastForward(46000)
 await gone(area(v))
 await shown(v.p.getByText(/文档已变化、删除或不可访问/))
 await shown(current(v.p,changed.filename))
 assert.equal(await current(v.p,title).count(),0)
 assert.equal(raw(v).length,2)
 assert(!(await v.p.locator('.knowledge').innerText()).includes(primary))
}
async function blockedRead(v){
 await begin(v)
 let count=0
 v.test.hook=async({key,reply})=>{
   if(key!==versionPath||++count>1)return false
   await reply({error:'SERVICE_UNAVAILABLE'},503);return true
 }
 await open(v)
 await shown(problem(v))
 assert.equal(await area(v).count(),0)
 await current(v.p,'重读列表').click()
 await ready(v)
 await shown(target(v))
 assert.equal(await target(v).locator('.dr-range').textContent(),primary)
 assert.equal(raw(v).length,3)
 await visibleText(target(v).locator('.dr-anchor'))
}

async function focusButton(v){
 const {p,test}=v
 await begin(v)
 let start,release
 const arrived=new Promise(ok=>{start=ok}),gate=new Promise(ok=>{release=ok})
 test.hook=async packet=>{
   if(packet.key!==versionPath)return false
   start();await gate;await packet.reply(test.doc);return true
 }
 await open(v)
 const other=current(p,'添加新版本')
 try{
    await Promise.race([arrived,delay(3500).then(()=>{throw Error('missing version')})])
    await other.focus()
 }finally{release()}
 await ready(v)
 assert(await active(other))
}
async function reselect(v){
 await first(v)
 const {p}=v
 await current(rail(v),'本版操作').click()
 const form=area(v).locator('.ed-tools'),select=form.getByLabel('选择文档原段')
 await form.locator('summary').click()
 await select.selectOption('1207')
 await begin(v,1)
 await open(v)
 await shown(area(v).locator('.dr-fragment[aria-current][data-row="1207"]'))
 await visibleText(target(v).locator('.dr-anchor'))
 assert.equal(await select.inputValue(),'1207')
 assert.equal(await form.locator('blockquote').textContent(),v.table.hits[1].data.excerpt)
 assert.equal(raw(v).length,3)
 assert.equal(v.requests.filter(o=>o.key===path).length,2)
 await privatePlace(v)
}

// A second hit on the same edition must check the entire visible index.
async function changedAgain(v,reason){
 const {p,test}=v
 old(v)
 await first(v)
 await shown(current(p,'查看 v1'))
 await begin(v,1)
 const next={...test.record,filename:'下一版样张.pdf',id:uid(993),version_no:4}
 test.hook=async({key,reply})=>{
   if(key===path){
     if(reason==='removed')await reply({versions:[test.record]})
     else if(reason==='replaced')await reply({versions:[next,test.record]})
     else await reply({error:'UNAVAILABLE'},reason)
   }else if(key===root){
     if(reason===404)await reply({documents:[]})
     else await reply({documents:reason==='replaced'?[next]:[test.record]})
   }else return false
   return true
 }
 await open(v)
 if(reason===403)await shown(p.getByText(/资料权限已变化/))
 else{
   await shown(p.getByText(/文档已变化、删除或不可访问/))
   if(reason==='replaced')await shown(current(p,next.filename))
 }
 assert.equal(await p.locator('.ed-versions, .ed-sheet, .ed-tools').count(),0)
 const rendered=await p.locator('.knowledge').textContent()
 assert(!rendered.includes('较早的样张')&&!rendered.includes(primary))
 if(reason!=='removed')assert(!rendered.includes(title))
 assert.equal(raw(v).length,3)
}
async function olderWithdrawn(v){await changedAgain(v,'removed')}
async function newerAvailable(v){await changedAgain(v,'replaced')}
async function documentGone(v){await changedAgain(v,404)}
async function accessGone(v){await changedAgain(v,403)}
async function retryFromList(v){await retryAgain(v,true)}
async function retryAgain(v,fromList=false){
 await first(v)
 const {p,test}=v
 await current(rail(v),'本版操作').click()
 const tools=area(v).locator('.ed-tools'),select=tools.getByLabel('选择文档原段')
 await tools.locator('summary').click()
 await select.selectOption('1207')
 await begin(v,1)
 test.hook=async({key,reply})=>{
   if(key!==path)return false
   await reply({error:'OVERLOADED'},503);return true
 }
 await open(v)
 const retry=current(p,'重试核对')
 await shown(retry)
 await gone(tools)
 assert.equal(await area(v).locator('.dr-fragment').count(),0)
 assert(!(await p.locator('.knowledge').innerText()).includes('不一致'))
 assert.equal(await select.inputValue(),'1207')
 test.hook=null
 if(fromList){
   await current(area(v),'返回版本列表').click()
   await current(p,'查看 v3').click()
 }else await retry.click()
 await shown(area(v).locator('.dr-fragment[aria-current][data-row="1207"]'))
 assert(await active(target(v)))
 await visibleText(target(v).locator('.dr-anchor'))
 assert.equal(await select.inputValue(),'1207')
 assert.equal(await tools.locator('blockquote').textContent(),v.table.hits[1].data.excerpt)
 assert.equal(raw(v).length,3)
 assert.equal(v.requests.filter(o=>o.key===path).length,3)
 await privatePlace(v)
}
async function queuedClick(v,action){
 await first(v)
 const loc=action==='open'?area(v).locator('summary'):current(controls(v),'下组')
 const result=await loc.evaluate(el=>{
    let reached=0
    el.addEventListener('click',()=>reached++,{once:true})
    const saved=performance.now.bind(performance),descriptor=Object.getOwnPropertyDescriptor(performance,'now')
    Object.defineProperty(performance,'now',{configurable:true,value:()=>saved()+65000})
    try{el.click();return reached}
    finally{if(descriptor)Object.defineProperty(performance,'now',descriptor);else delete performance.now}
 })
 assert.equal(result,0)
 await gone(area(v))
 await shown(v.p.getByText(/文档已变化、删除或不可访问/))
 assert.equal(await v.p.locator('.ed-versions,.ed-extra,.dr-fragment').count(),0)
 assert.equal(raw(v).length,2)
}
async function queuedGroup(v){await queuedClick(v,'next')}
async function queuedForm(v){await queuedClick(v,'open')}
async function lateProof(v){
 await first(v)
 const {p,test}=v
 let start,release
 const arrived=new Promise(ok=>{start=ok}),gate=new Promise(ok=>{release=ok})
 test.hook=async packet=>{
   if(packet.key!==path)return false
   start();await gate
   try{await packet.reply({versions:[test.record]})}catch{}
   return true
 }
 await p.clock.fastForward(46000)
 try{
   await Promise.race([arrived,delay(3500).then(()=>{throw Error('missing renewal')})])
   await delay(180)
   await p.evaluate(()=>{
      const prev=performance.now.bind(performance)
      Object.defineProperty(performance,'now',{configurable:true,value:()=>prev()+18000})
   })
 }finally{release()}
 await gone(area(v))
 await shown(problem(v))
 assert.match(await problem(v).innerText(),/暂时无法核对空间|重新打开/)
 assert.equal(raw(v).length,2)
}
async function overviewRetry(v){
 await first(v)
 const {p,test}=v
 const responses=[null,'truncated',37,{documents:[null]}]
 test.hook=async({key,reply,route})=>{
   if(key!==root||!responses.length)return false
   await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(responses.shift())})
   return true
 }
 await p.getByLabel('资料空间',{exact:true}).selectOption('')
 const retry=current(p,'重新读取')
 for(let i=0;i<4;i++){
    await shown(retry)
    await shown(p.getByText(/资料与当前空间不符/))
    assert.equal(responses.length,3-i)
    await retry.click()
 }
 await shown(current(p,title))
 assert.equal(await retry.count(),0)
}

async function main(){
 const app=await start(),results=[]
 try{
   const run=async(test,w,h)=>{
      const v=await setup(app,w,h,[renewed,revised,lateProof].includes(test)?{clock:day+'T10:00:00+08:00'}:{})
      try{
          await v.load()
          const outcome=await test(v)
          v.clean()
          results.push({case:test.name,w,h,...outcome})
      }catch(e){
          console.log(JSON.stringify({case:test.name,w,h,error:e.message.slice(0,320),
            stack:e.stack.split('\n').filter(x=>x.includes('document-edition.browser.cjs')).slice(0,5),
            errors:v.errors,unexpected:v.unexpected,reads:raw(v).length,passed:results.length}))
          throw e
      }finally{await v.close()}
   }
   for(const [w,h]of sizes)await run(layout,w,h)
   for(const test of [queuedGroup,queuedForm,lateProof,accessGone,documentGone,newerAvailable,olderWithdrawn,retryAgain,retryFromList,overviewRetry,continued,blockedRead,revised,focusButton,reselect,renewed,latest,large,resume,versions,docx,mismatched,differentSpace,changed,declined,late,keepFocus,disconnect]){
     for(const [w,h]of [[390,844],[1440,960]])await run(test,w,h)
   }
 }finally{await app.stop()}
 console.log(JSON.stringify({version:app.version,writes:0,unexpected:0,errors:0,external:0,results}))
}
module.exports={start,setup,first,layout,large,docx,versions,latest,ready,begin,open,jump,fit,rail,controls,shown,target,area,current,
  continued,blockedRead,revised,focusButton,reselect,renewed,resume,keepFocus,disconnect}
if(require.main===module)main().catch(e=>{console.error(e.name);process.exitCode=1})
