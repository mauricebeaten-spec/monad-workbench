'use strict'
// Synthetic attachment transport. No real file reads. The isolated browser's request router
// serves the compiled static client and aborts requests outside https://today.invalid.
const assert=require('node:assert/strict')
const {start,setup,space,root,path,versionPath,uid,current,shown,gone,delay,title}=require('./finder-passages.browser.cjs')
const {first,begin,open,rail,area}=require('./document-edition.browser.cjs')
const init='/api/v1/attachments/init',complete='/api/v1/attachments/complete'
const data=Buffer.from('%PDF-1.7\n% synthetic\n%%EOF','utf8')
const name='周末记录.pdf',source='休息日观察'
const versionId=uid(1201),docId=uid(1202),content='/api/v1/attachments/'+versionId+'/content'
const attachment={name,mimeType:'application/pdf',buffer:data}
function pending(){
 let release
 const wait=new Promise(f=>{release=f})
 return {wait,release}
}
async function desk(app,w,h,opts={}){
 const v=await setup(app,w,h)
 const {p,test,state}=v,docs=v.table.record
 const who=state.user.id
 let staged=null
 const transport={wrongUrl:false,sent:false,done:false,reads:0,complete:pending(),writing:pending(),reading:pending(),
    completeGate:pending(),readGate:pending(),progress:[],failed:[],histories:0}
 const view=p.locator('.knowledge')
 const sourceField=view.locator('input[maxlength="240"]'),file=view.locator('input[type=file]'),submit=current(view,'上传并提取')
 const list=[docs]
 const incoming=(row={})=>({id:versionId,document_id:docId,workspace_id:space,version_no:1,filename:name,
    source_label:source,sensitivity:'S2',lifecycle_version:0,...row})
 const later=()=>({...staged,id:uid(8263),version_no:staged.version_no+1,filename:'其他窗口刚才的版本.pdf'})
 const original=state.override
 state.override=async packet=>{
    const {key,req,reply,route}=packet
    if(req.method()==='GET'){
        if(opts.later&&transport.done&&key===root+'/'+staged.document_id+'/versions'){
            transport.histories++
            if(opts.emptyHistory){await route.fulfill({status:200,contentType:'application/json',body:'null'});return true}
            const prior=opts.other?{...staged,id:uid(9997)}:staged
            await reply({versions:[later(),prior,...list.filter(d=>d.document_id===staged.document_id)]})
            return true
        }
        if(key===root){
            if(req.headers()['x-mwb-expected-actor']!==who)transport.failed.push('actor')
            if(transport.done){
                transport.reads++;transport.reading.release()
                if(transport.reads===1){
                  if(opts.holdList)await transport.readGate.wait
                  if(opts.emptyList){await route.fulfill({status:200,contentType:'application/json',body:'null'});return true}
                  if(opts.retryRead){await reply({error:'SERVICE_UNAVAILABLE'},503);return true}
                  if(opts.mixed){await reply({documents:[{...staged,workspace_id:uid(87)}]},200);return true}
                }
            }
            const rows=transport.done&&!opts.missing?[opts.later?later():staged,...list.filter(d=>d.document_id!==staged.document_id)]:list
            await reply({documents:rows});return true
        }
        return original(packet)
    }
    const verb=req.method(),headers=req.headers()
    transport.progress.push(verb+' '+key)
    if(!headers['x-csrf-token']||!headers['idempotency-key']||headers['x-mwb-expected-actor']!==who)transport.failed.push('guard')
    if(key===init&&verb==='POST'){
       const f=req.postDataJSON()
       if(f.filename!==name||f.workspace_id!==space||f.size_bytes!==data.length||f.source_label!==source||
          f.sha256!==require('node:crypto').createHash('sha256').update(data).digest('hex'))transport.failed.push('metadata')
       if(opts.version){
          if(f.document_id!==docs.document_id||f.base_version!==docs.version_no)transport.failed.push('base')
          staged=incoming({document_id:docs.document_id,version_no:docs.version_no+1})
       }else{
          if(f.document_id||f.base_version!=null)transport.failed.push('new')
          staged=incoming()
       }
       await reply({id:versionId,workspace_id:space,projection_schema:'attachment-upload.v1',row_version:1,
          data:{upload_id:versionId,document_id:staged.document_id,method:'PUT',upload_url:(opts.wrongUrl?'/api/v1/attachments/'+uid(1203)+'/content':content)}},201)
       return true
    }
    if(key===content&&verb==='PUT'){
       if(!req.postDataBuffer().equals(data))transport.failed.push('bytes')
       await route.fulfill({status:204});return true
    }
    if(key===complete&&verb==='POST'){
       const f=req.postDataJSON()
       if(f.upload_id!==versionId||f.size_bytes!==data.length)transport.failed.push('finish')
       transport.sent=true;transport.writing.release()
       if(opts.commitBefore)transport.done=true
       if(opts.hold)await transport.completeGate.wait
       if(opts.declined){
          await reply({error:opts.declined},opts.declined==='PARSER_SANDBOX_UNAVAILABLE'?503:opts.declined==='DOCUMENT_PARSER_BUSY'?429:422)
          transport.complete.release()
          return true
       }
       transport.done=true
       if(opts.uncertain)await reply({error:'SERVICE_UNAVAILABLE'},opts.uncertain)
       else if(opts.badReceipt)await reply({job_id:uid(7),status:'COMPLETED'},202)
       else if(opts.drop)await route.abort('failed')
       else await reply({job_id:versionId,status:'COMPLETED'},202)
       transport.complete.release()
       return true
    }
    transport.failed.push('unexpected request')
    await route.abort('failed')
    return true
 }
 async function load(){
    await p.goto('https://today.invalid/knowledge',{waitUntil:'load'})
    await p.getByRole('tab',{name:'文档库与检索'}).click()
    await p.getByLabel('资料空间',{exact:true}).selectOption(space)
    await shown(current(view,title))
    if(opts.version){
       await current(view,title).click()
       await current(view,'添加新版本').click()
    }
 }
 async function attach(){
    await file.setInputFiles(attachment)
    await sourceField.fill(source)
 }
 async function send(){
    await attach()
    await submit.click()
    await Promise.race([transport.writing.wait,delay(4000).then(()=>{throw Error('completion not reached')})])
 }
 function safe(n=3){
    assert.deepEqual(transport.progress,['POST '+init,'PUT '+content,'POST '+complete].slice(0,n))
    assert.deepEqual(transport.failed,[])
    assert.deepEqual([v.errors,v.unexpected,v.external],[[],[],[]])
    assert.equal(v.operations.length,n)
    assert.equal(new Set(v.operations.map(op=>op.key)).size,n)
 }
 const close=async()=>{transport.completeGate.release();transport.readGate.release();await v.close()}
 return {...v,view,file,sourceField,submit,transport,load,attach,send,safe,close}
}
const saved=v=>v.view.getByText('版本已保存。',{exact:true})
const retry=v=>current(v.view,'重读列表')
const sync=v=>v.p.evaluate(()=>window.dispatchEvent(new Event('mwb-data-synced')))
async function reset(v){
 await shown(saved(v))
 assert.equal(await v.sourceField.inputValue(),'')
 assert.equal(await v.file.inputValue(),'')
 assert(await v.submit.isDisabled())
 assert(await current(v.view,name).isVisible())
 assert(await v.sourceField.isEnabled())
 assert(await v.file.isEnabled())
 v.safe()
}
async function retryList(v){
 await v.send()
 await shown(retry(v))
 assert(await retry(v).isEnabled())
 assert(!await v.submit.isVisible()||await v.submit.isDisabled())
 await retry(v).click()
 await reset(v)
 assert.equal(v.transport.reads,2)
}
async function syncOnce(v){
 await v.send()
 await sync(v);await delay(250)
 assert(await v.sourceField.isDisabled())
 assert(await v.file.isDisabled())
 assert(!await v.submit.isVisible()||await v.submit.isDisabled())
 v.transport.completeGate.release()
 await reset(v)
 assert(v.transport.reads>=1)
}
async function mismatch(v){
 await v.send()
 await shown(v.view.getByText(/列表已核对到本次版本/))
 assert(!await saved(v).isVisible())
 assert.equal(await v.file.inputValue(),'')
 assert.equal(await v.sourceField.inputValue(),'')
 assert(await v.submit.isDisabled())
 v.safe()
}
async function missingReceipt(v){
 await v.send()
 await shown(retry(v))
 assert(!await saved(v).isVisible())
 assert.match(await v.view.innerText(),/请勿重复上传/)
 assert(!await v.submit.isVisible()||await v.submit.isDisabled())
 await retry(v).click()
 await shown(retry(v))
 assert(v.transport.reads>=2)
 await current(v.view,'结束核对并清空选择').click()
 assert.equal(await v.file.inputValue(),'')
 assert.equal(await v.sourceField.inputValue(),'')
 assert(await v.submit.isDisabled())
 v.safe()
}
async function binding(v){
 await v.attach()
 await current(v.view,title).click()
 await current(v.view,'添加新版本').click()
 await shown(v.view.getByText(/请先.*清空/))
 assert.equal(await v.sourceField.inputValue(),source)
 assert.equal(await v.file.evaluate(el=>el.files[0].name),name)
 await current(v.view,'清空选择').click()
 await current(v.view,'添加新版本').click()
 await shown(current(v.view,'改为新文档'))
 assert.equal(await v.sourceField.inputValue(),'')
 assert.equal(await v.file.inputValue(),'')
 v.safe(0)
}
async function lateRead(v){
 await v.attach()
 v.test.hook=async({key,reply})=>{
   if(key!==versionPath)return false
   await reply({error:'NOT_FOUND'},404);return true
 }
 await current(v.view,title).click()
 await current(v.view,'查看 v3').click()
 await shown(v.view.getByText(/文档已变化|文档已删除/))
 assert.equal(await v.sourceField.inputValue(),source)
 assert.equal(await v.file.evaluate(el=>el.files[0].name),name)
 assert(await v.submit.isEnabled())
 v.safe(0)
}
async function wrongIdentity(v){
 await v.attach();await v.submit.click()
 await shown(v.view.getByText(/上传目标与当前文档不一致/))
 v.safe(1)
}
async function cancelled(v){
 await v.send()
 await v.p.getByLabel('资料空间',{exact:true}).selectOption('')
 await gone(v.file)
 v.transport.completeGate.release()
 await delay(180)
 assert.equal(await saved(v).count(),0)
 assert.equal(await v.view.getByText(source,{exact:true}).count(),0)
 v.safe()
}
async function held(v){
 await v.send()
 await v.transport.reading.wait
 assert(!await saved(v).isVisible())
 assert(!await v.submit.isVisible()||await v.submit.isDisabled())
 v.transport.readGate.release()
 await reset(v)
}
async function revisit(v){
 await v.send()
 const change=v.p.getByLabel('资料空间',{exact:true})
 await change.selectOption('')
 await gone(v.file)
 assert.equal(await v.view.getByText(/等待保存回执/).count(),0)
 await change.selectOption(space)
 await shown(current(v.view,title))
 await shown(v.view.getByText(/等待保存回执/))
 assert(await v.file.isDisabled())
 assert(await v.sourceField.isDisabled())
 assert.equal(await v.sourceField.inputValue(),'')
 assert.equal(await v.file.inputValue(),'')
 assert.equal(await saved(v).count(),0)
 v.transport.completeGate.release()
 await reset(v)
 assert.equal(v.transport.reads,1)
}
async function background(v){
 await v.send()
 await v.context.setOffline(true)
 await gone(v.file)
 v.transport.completeGate.release()
 await v.transport.complete.wait
 await v.context.setOffline(false)
 await shown(current(v.view,name))
 await shown(v.view.getByText(/版本已保存|列表已核对到本次版本/))
 assert.equal(await v.file.inputValue(),'')
 assert.equal(await v.sourceField.inputValue(),'')
 v.safe()
}
async function nextVersion(v){
 await v.send()
 await shown(v.view.getByText(/文档另有较新版/))
 assert.equal(await v.sourceField.inputValue(),'')
 assert.equal(await v.file.inputValue(),'')
 assert(await v.submit.isDisabled())
 assert.equal(v.transport.histories,1)
 v.safe()
}
async function badIndex(v){
 await v.send()
 await shown(retry(v))
 assert.equal(await saved(v).count(),0)
 assert.equal(await v.view.getByText(/文档另有较新版/).count(),0)
 assert.equal(v.transport.histories,1)
 assert(await v.file.isDisabled())
 v.safe()
}
async function newFile(v){
 await v.send()
 await reset(v)
 await v.file.setInputFiles({...attachment,name:'未提交的下一份.pdf'})
 assert.equal(await saved(v).count(),0)
 assert.equal(await v.sourceField.inputValue(),'')
 assert(await v.submit.isEnabled())
 await v.sourceField.fill('新的来源')
 await current(v.view,'清空选择').click()
 assert.equal(await saved(v).count(),0)
 v.safe()
}
async function denied(v,opts){
 await v.send()
 const expected={DOCUMENT_INVALID:'无法安全读取此文件。',UNSAFE_DOCUMENT:'文件未通过安全检查，未保存为文档版本。',
    PARSER_SANDBOX_UNAVAILABLE:'本地解析隔离环境不可用。',DOCUMENT_PARSER_BUSY:'本地解析正忙，请稍后再试。'}
 await shown(v.view.getByText(expected[opts.declined],{exact:true}))
 assert.equal(await saved(v).count(),0)
 assert.equal(v.transport.reads,0)
 assert(await v.file.isEnabled())
 v.safe()
}
async function noLeak(v){
 await v.send()
 await v.p.evaluate(()=>window.dispatchEvent(new Event('mwb-device-revoked')))
 await gone(v.view)
 v.transport.completeGate.release()
 await delay(220)
 const body=await v.p.locator('body').textContent()
 assert(![name,source,'本次版本','保存回执','版本已保存'].some(s=>body.includes(s)))
 v.safe()
}
const cases=[
  [retryList,{emptyList:true}],[badIndex,{later:true,emptyHistory:true}],
  [mismatch,{uncertain:503}],[mismatch,{uncertain:429}],
  [revisit,{hold:true}],[revisit,{hold:true,version:true}],[nextVersion,{later:true}],
  [nextVersion,{later:true,version:true,drop:true}],[badIndex,{later:true,other:true}],
  [newFile,{}],[denied,{declined:'DOCUMENT_INVALID'}],[background,{hold:true}],[noLeak,{hold:true}],
  [retryList,{retryRead:true}],[retryList,{mixed:true,version:true}],
  [syncOnce,{version:true,hold:true,commitBefore:true}],[syncOnce,{version:true,hold:true}],
  [mismatch,{badReceipt:true}],[mismatch,{drop:true}],[missingReceipt,{missing:true,drop:true}],
  [missingReceipt,{missing:true}],[binding,{}],[lateRead,{}],[wrongIdentity,{wrongUrl:true}],
  [cancelled,{hold:true}],[held,{holdList:true}],[denied,{declined:'UNSAFE_DOCUMENT'}],
  [denied,{declined:'PARSER_SANDBOX_UNAVAILABLE'}],[denied,{declined:'DOCUMENT_PARSER_BUSY'}]
]
async function main(){
 const app=await start(),results=[]
 try{
    for(const [fn,opts]of cases)for(const [w,h]of [[390,844],[1440,960]]){
        const v=await desk(app,w,h,opts)
        try{
          await v.load()
          await fn(v,opts)
          results.push({case:fn.name,w,h,requests:v.operations.length,readbacks:v.transport.reads})
        }catch(e){
          console.log(JSON.stringify({case:fn.name,w,h,opts,message:e.message.slice(0,320),passed:results.length,
            stack:e.stack.split('\n').filter(l=>l.includes('document-receipt.browser.cjs')).slice(0,4),
            errors:v.errors,unexpected:v.unexpected,failed:v.transport.failed,requests:v.operations.length,
            readbacks:v.transport.reads}))
          throw e
        }finally{await v.close()}
    }
 }finally{await app.stop()}
 console.log(JSON.stringify({version:app.version,errors:0,external:0,unexpected:0,realWrites:0,results}))
}
module.exports={desk,cases}
if(require.main===module)main().catch(e=>{console.error(e.name);process.exitCode=1})
