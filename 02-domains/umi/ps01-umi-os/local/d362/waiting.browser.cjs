'use strict'
// Only a local build and synthetic records. All non-fixture requests are blocked in start().
const {start,day,time,dates,user,spaces,uid}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')

const pending=[
 ['确认样件到货时间','五金组','THEY_PROMISED',-2,'WAITING',0],
 ['回复打样清单','工程组','I_PROMISED',null,'READY',0],
 ['核对直播封面修改意见','内容组','THEY_PROMISED',0,'SUBMITTED',1],
 ['约定周末取件地点','家人','THEY_PROMISED',2,'WAITING',4],
 ['跟进下周会议场地','会务组','THEY_PROMISED',2,'WAITING',3],
 ['复查测试记录','工程组','I_PROMISED',null,'IN_PROGRESS',0]
]
const rows=pending.map(([title,person,dir,n,state,x],i)=>({id:uid(2000+i),workspace_id:spaces[x].id,created_by:user.id,record_kind:'TASK',title,content:'',visibility:'OWNER_ONLY',row_version:1,created_at:day+time,updated_at:day+time,data:{state,task_kind:'STANDARD',is_commitment:true,commitment_direction:dir,counterparty_label:person,follow_up_kind:n==null?null:'DATE_ONLY',follow_up_date:n==null?null:dates(day,n),follow_up_timezone:user.timezone,require_feedback:false,...(i===1||i===5?{due_kind:'DATE_ONLY',due_date:dates(day,i===1?0:3),due_timezone:user.timezone}:{})}}))

const asOf=day+time
const views=['ALL','FOLLOW_UP','UNSCHEDULED','THEY_PROMISED','I_PROMISED','SUBMITTED']
function match(v,{data:d},when){
 if(v==='FOLLOW_UP')return d.commitment_direction==='THEY_PROMISED'&&!!(d.follow_up_date&&d.follow_up_date<=day||d.follow_up_at&&Date.parse(d.follow_up_at)<=Date.parse(when))
 if(v==='UNSCHEDULED')return d.commitment_direction==='THEY_PROMISED'&&!d.follow_up_kind
 return v==='ALL'||v===d.commitment_direction||v==='SUBMITTED'&&d.state===v
}
function response(items,q,when){
 const view=q.waiting_view||'ALL',limit=Number(q.limit||30),start=Number(q.cursor||0)
 const base=items.filter(r=>(!q.space||r.workspace_id===q.space)&&(!q.q||[r.title,r.content,r.data.counterparty_label].some(s=>s?.includes(q.q)))&&
    (!q.status||r.data.state===q.status)&&(!q.due_date||r.data.due_date===q.due_date)&&(!q.project_id||r.data.project_id===q.project_id))
 const counts=Object.fromEntries(views.map(v=>[v,base.filter(row=>match(v,row,when)).length]))
 const list=base.filter(r=>match(view,r,when))
 const has_more=list.length>start+limit
 const next=base.map(r=>r.data).filter(d=>d.commitment_direction==='THEY_PROMISED'&&d.follow_up_at&&Date.parse(d.follow_up_at)>Date.parse(when))
   .map(d=>d.follow_up_at).sort((a,b)=>Date.parse(a)-Date.parse(b))[0]??null
 return {items:list.slice(start,start+limit),total:list.length,next_cursor:has_more?String(start+limit):null,has_more,
   waiting:{date:day,timezone:user.timezone,as_of:when,next_change_at:next,counts,view}}
}
function setup(v,extra={}){
 const state=Object.assign({items:structuredClone(rows),calls:[],headers:[],projects:[],when:asOf,skip:()=>false},extra)
 v.state.override=async arg=>{
  const {key,req,url,reply}=arg, q=Object.fromEntries(url.searchParams)
  const send=async (value,status=200)=>{await reply(value,status);return true}
  if(key==='/api/v1/notes/recent')return send({items:[]})
  if(key.startsWith('/api/v1/actions'))state.headers.push([key,req.headers()['x-mwb-expected-actor']])
  if(key==='/api/v1/actions'&&q.kind==='TASK')state.calls.push(q)
  if(await state.skip({...arg,q,send}))return true
  if(key==='/api/v1/actions'&&q.kind==='PROJECT'){
    state.projects.push(q)
    return send({items:[],total:0,has_more:false,next_cursor:null})
  }
  if(key==='/api/v1/actions')return send(response(state.items,q,state.when))
  const current=state.items.find(r=>key==='/api/v1/actions/'+r.id)
  if(current&&req.method()==='GET')return send(current)
  if(current&&req.method()==='PATCH'){
    const body=req.postDataJSON()
    if(body.base_version!==current.row_version)return send({error:'VERSION_CONFLICT'},409)
    Object.assign(current,{content:body.content,row_version:current.row_version+1,data:{...current.data,...body.data}})
    if(!current.data.is_commitment&&current.data.state==='READY')state.items=state.items.filter(t=>t!==current)
    return send(current)
  }
  return false
 }
 return state
}
const open=p=>p.goto('https://today.invalid/waiting')
const row=(p,i=0)=>p.locator('.action-row').nth(i)
const button=(el,name)=>el.getByRole('button',{name,exact:true})
const tab=(p,name)=>p.locator('[data-wait-view="'+name+'"]')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn){
 for(let i=0;i<95;i++){if(await fn())return;await sleep(45)}
 throw Error('condition timeout')
}
async function layout(p){
 const overflow=await p.evaluate(()=>Array.from(document.querySelectorAll('html,.wait-desk,.wait-desk .action-row,.wait-desk .flow-tools,.wait-desk button,.wait-desk .wait-views,dialog[open]'))
  .filter(el=>el.offsetWidth&&el.scrollWidth>el.clientWidth+2).map(el=>el.className||el.tagName))
 assert.deepEqual(overflow,[])
}
async function main(){
 const h=await start()
 const passed=[]
 const run=async(name,width,fn,extra={},options={})=>{
  const v=await h.scene(width,width<600?844:900,options),p=v.page,state=setup(v,extra)
  try{
   await open(p)
   await fn(p,state,v)
   assert.deepEqual([v.unexpected,v.external,v.errors],[[],[],[]])
   assert(state.headers.every(entry=>entry[1]===user.id))
   passed.push(name+'-'+width)
  }catch(e){console.error('failed in',name,width,JSON.stringify([v.unexpected,v.errors,state.calls.length]).slice(0,360));throw e}
  finally{await v.close()}
 }
 try{
  for(const width of [1440,390,320,360,430,768,1024,1280,1920])await run('first paint',width,async(p,s,v)=>{
   await row(p).waitFor();await p.waitForTimeout(300)
   assert.equal(s.calls.length,1)
   assert.equal(s.calls[0].waiting_view,'ALL')
   assert.equal(s.projects.length,0)
   assert.equal(await p.locator('.action-row').count(),6)
   assert.equal(await p.locator('.wait-views button').count(),6)
   assert.match(await tab(p,'FOLLOW_UP').innerText(),/2/)
   assert.equal(v.operations.length,0)
   const box=await row(p,1).boundingBox()
   assert(box.y+box.height<(width<600?777:880),'first two tasks must fit')
   await layout(p)
   await button(p,'筛选与排序').click();await p.getByLabel('事项排序').waitFor()
   await layout(p)
  })
  for(const width of [390,1440]){
   await run('search and tabs',width,async(p,s,v)=>{
    const search=p.getByLabel('查找事项')
    await row(p).waitFor()
    await search.fill('工程组')
    await until(async()=>await p.locator('.action-row').count()===2)
    assert.match(await tab(p,'I_PROMISED').innerText(),/2/)
    await tab(p,'FOLLOW_UP').click();await p.locator('.wait-empty').waitFor()
    await button(p,'重置筛选').click()
    await until(async()=>await p.locator('.action-row').count()===2)
    await tab(p,'UNSCHEDULED').click()
    await p.locator('.wait-empty').waitFor()
    await button(p,'查看全部').click()
    await row(p).waitFor()
    await tab(p,'SUBMITTED').click()
    await button(p,'筛选与排序').click()
    await p.getByLabel('任务状态筛选').selectOption('READY')
    await p.locator('.wait-empty').waitFor()
    await p.getByLabel('截止日期筛选').fill(day)
    await p.getByLabel('事项排序').selectOption('due')
    await until(()=>s.calls.at(-1).sort==='due')
    const q=s.calls.at(-1)
    assert.equal(q.waiting_view,'SUBMITTED')
    assert.equal(q.status,'READY');assert.equal(q.due_date,day)
    assert(!q.direction);assert(s.projects.length>0)
    await button(p,'清除筛选').click()
    await row(p).waitFor()
    assert.match(await row(p).innerText(),/直播封面/)
    await tab(p,'THEY_PROMISED').click()
    await until(async()=>await p.locator('.action-row').count()===4)
    assert.equal(v.operations.length,0);await layout(p)
   })
   await run('date-only change',width,async(p,s,v)=>{
    await button(row(p),'跟进').click()
    await button(p,'明天').click()
    assert.equal(await p.getByLabel('下次跟进日期').inputValue(),dates(day,1))
    await button(p,'只改时间').click()
    await p.locator('.wait-review').waitFor({state:'hidden'})
    assert.equal(v.operations.length,1)
    const op=v.operations[0],payload=JSON.parse(op.body)
    assert.equal(op.method,'PATCH');assert(op.key)
    assert.deepEqual(payload.data,{follow_up_kind:'DATE_ONLY',follow_up_date:dates(day,1),follow_up_timezone:user.timezone})
    assert.equal(payload.content,'')
    assert.equal(payload.base_version,1)
    await until(async()=>/明天/.test(await row(p).innerText()))
    assert.match(await p.locator('.wait-status').innerText(),/跟进改为 2026-12-16/)
   })
   await run('cancel and return',width,async(p,s,v)=>{
    const r=row(p,1)
    await button(r,'转回待办').click()
    const box=p.locator('.wait-review')
    await button(box,'确认转回今日').waitFor()
    assert((await box.innerText()).includes(day))
    assert((await box.innerText()).includes('清除承诺方向'))
    await layout(p)
    await p.keyboard.press('Escape')
    await box.waitFor({state:'hidden'})
    assert.equal(v.operations.length,0)
    await button(r,'转回待办').click()
    await button(box,'确认转回今日').click()
    await box.waitFor({state:'hidden'})
    assert.equal(v.operations.length,1)
    const body=JSON.parse(v.operations[0].body)
    assert.equal(body.data.due_date,day)
    assert.equal(body.data.state,'READY')
    assert.equal(body.data.is_commitment,false)
    assert.equal(body.data.commitment_direction,null)
    assert.equal(body.data.counterparty_label,'')
    assert.equal(body.data.follow_up_kind,null)
    assert.equal(body.content,'');await layout(p)
   })
   await run('precise follow-up',width,async(p,s,v)=>{
    await button(row(p),'跟进').click()
    await button(p,'延 3 天').waitFor()
    const date=p.getByLabel('下次跟进日期'),clock=p.getByLabel('下次跟进时刻')
    assert.equal(await date.inputValue(),dates(day,13));assert.equal(await clock.inputValue(),'16:30')
    await date.fill(day);await clock.fill('')
    await p.getByText(/原来的具体时刻将清除/).waitFor()
    await clock.fill('09:00')
    await button(p,'只改时间').click()
    await p.getByText(/请选一个还未到的有效时间/).waitFor()
    assert.equal(v.operations.length,0)
    await date.fill(dates(day,2));await clock.fill('15:10')
    await layout(p)
    await button(p,'已跟进并记录').evaluate(el=>{el.click();el.click()})
    await p.locator('.wait-review').waitFor({state:'hidden'})
    assert.equal(v.operations.length,1)
    const body=JSON.parse(v.operations[0].body)
    assert.deepEqual(body.data,{follow_up_kind:'DATE_TIME',follow_up_date:null,follow_up_local:dates(day,2)+'T15:10',follow_up_timezone:user.timezone})
    assert.match(await p.locator('.wait-status').innerText(),/已记录跟进，下次为 2026-12-17 15:10/)
    assert.equal(body.content,'既有记录\n[12-15 已跟进，下次跟进 2026-12-17 15:10]')
   },{items:[{...rows[0],content:'既有记录',data:{...rows[0].data,follow_up_date:null,follow_up_kind:'DATE_TIME',follow_up_at:dates(day,10)+'T16:30:00+08:00'}}]})
   await run('stale row',width,async(p,s,v)=>{
    await button(row(p),'跟进').click()
    await button(p,'只改时间').waitFor()
    s.items[0].row_version++
    await button(p,'只改时间').click()
    await p.locator('.wait-review [role=alert]').waitFor()
    await until(async()=>/事项或工作日期已变/.test(await p.locator('.wait-review').innerText()))
    assert(await button(p,'只改时间').isDisabled())
    assert.equal(v.operations.length,0)
   })
   await run('lost update response',width,async(p,s,v)=>{
    await button(row(p),'跟进').click()
    await button(p,'已跟进并记录').waitFor()
    let first=true
    s.skip=async({req,send})=>{
     if(req.method()!=='PATCH')return false
     if(!first)return send(s.items[0])
     first=false;const body=req.postDataJSON(),item=s.items[0]
     item.row_version+=1;item.data={...item.data,...body.data};item.content=body.content
     return send({error:'TEMPORARY_FAILURE'},503)
    }
    await button(p,'已跟进并记录').click()
    await p.locator('.wait-review [role=alert]').waitFor()
    await button(p,'已跟进并记录').click()
    await p.locator('.wait-review').waitFor({state:'hidden'})
    assert.equal(v.operations.length,2)
    assert.deepEqual(v.operations[0],v.operations[1])
    assert.equal(s.items[0].row_version,2)
    assert.equal(s.items[0].content,'[12-15 已跟进，下次跟进 2026-12-18]')
   })
   await run('lost permission',width,async(p,s,v)=>{
    await button(row(p),'跟进').click();await button(p,'只改时间').waitFor()
    s.skip=async({key,send})=>key==='/api/v1/actions/'+rows[0].id?send({error:'FORBIDDEN'},403):false
    await button(p,'只改时间').click()
    await p.locator('[role=alert]').first().waitFor()
    await sleep(210)
    assert.equal(v.operations.length,0)
   })
   await run('legacy and retry',width,async(p,s,v)=>{
    await p.locator('.wait-desk [role=alert]').waitFor()
    assert.equal(await p.locator('.wait-desk .action-row').count(),0)
    s.skip=()=>false
    await button(p.locator('.wait-desk'),'重试').click()
    await row(p).waitFor()
    assert.equal(s.calls.length,2)
   },{skip:({key,send})=>key==='/api/v1/actions'?send({items:[rows[0]],total:1,next_cursor:null,has_more:false}):false})
   const many=Array.from({length:62},(_,i)=>({...rows[0],id:uid(4500+i),title:'跟进事项 '+(i+1)}))
   await run('append and cursor recovery',width,async(p,s,v)=>{
    await button(p,'加载更多事项').click()
    await row(p,59).waitFor()
    assert.equal(s.calls.length,2)
    s.skip=async({q,send})=>q.cursor==='60'?send({error:'INVALID_CURSOR'},400):false
    await button(p,'加载更多事项').click()
    await until(()=>s.calls.length===4)
    await until(async()=>await p.locator('.action-row').count()===30)
    assert(!s.calls.at(-1).cursor)
    await layout(p)
   },{items:many})
   await run('old response ignored',width,async(p,s,v)=>{
    await row(p).waitFor()
    const search=p.getByLabel('查找事项')
    await search.fill('会务组')
    await until(()=>s.calls.at(-1).q==='会务组')
    await search.fill('五金组')
    await row(p).waitFor()
    await sleep(770)
    assert.match(await row(p).innerText(),/五金组/)
    assert.equal(await p.locator('.action-row').count(),1)
   },{skip:async({q})=>{if(q.q==='会务组')await sleep(680);return false}})
   await run('two distinct followups',width,async(p,s,v)=>{
    await button(row(p),'跟进').click()
    await p.getByLabel('下次跟进日期').fill(dates(day,3))
    await button(p,'已跟进并记录').click()
    await p.locator('.wait-review').waitFor({state:'hidden'})
    assert.equal(v.operations.length,1)
    assert.equal(JSON.parse(v.operations[0].body).content,'[12-15 已跟进，下次跟进 2026-12-18]\n[12-15 已跟进，下次跟进 2026-12-18]')
   },{items:[{...rows[0],content:'[12-15 已跟进，下次跟进 2026-12-18]',data:{...rows[0].data,follow_up_date:dates(day,3)}}]})
   await run('slow detail cannot destroy a draft',width,async(p,s,v)=>{
    await row(p).locator('.action-row-main').click()
    await until(()=>s.headers.some(([key])=>key.endsWith(rows[0].id)))
    await button(p,'记录承诺').click()
    const text=p.getByLabel('正文',{exact:true})
    await text.fill('临时编辑内容')
    await sleep(900)
    assert.equal(await text.inputValue(),'临时编辑内容')
    assert.equal(v.operations.length,0)
   },{skip:async({key})=>{if(key.endsWith(rows[0].id))await sleep(780);return false}})
   await run('slow detail cannot open over different filter',width,async(p,s,v)=>{
    await row(p).locator('.action-row-main').click()
    await until(()=>s.headers.some(([key])=>key.endsWith(rows[0].id)))
    await tab(p,'I_PROMISED').click()
    await sleep(750)
    assert.equal(await p.locator('.action-detail').count(),0)
    assert.equal(v.operations.length,0)
   },{skip:async({key})=>{if(key.endsWith(rows[0].id))await sleep(580);return false}})
   await run('slow reload freezes acknowledged return',width,async(p,s,v)=>{
    await button(row(p),'转回待办').click()
    s.skip=async({q})=>{if(q.waiting_view)await sleep(760);return false}
    await button(p,'确认转回今日').click()
    await p.locator('.wait-review').waitFor({state:'hidden'})
    assert(await button(row(p),'跟进').isDisabled())
    await until(async()=>await p.locator('.action-row').count()===5)
    assert.equal(v.operations.length,1)
   })
   await run('time boundary',width,async(p,s,v)=>{
    await row(p).waitFor()
    assert.equal(await row(p).locator('[data-late="true"]').count(),0)
    s.when=day+'T09:32:06+08:00'
    await p.clock.fastForward(6400)
    await until(()=>s.calls.length>=2)
    await row(p).locator('[data-late="true"]').waitFor()
    assert.match(await tab(p,'FOLLOW_UP').innerText(),/0/)
    s.when=day+'T09:32:12+08:00'
    await p.clock.fastForward(6500)
    await until(async()=>/1/.test(await tab(p,'FOLLOW_UP').innerText()))
    assert.equal(v.operations.length,0)
   },{items:[{...rows[0],data:{...rows[0].data,follow_up_kind:'DATE_TIME',follow_up_date:null,follow_up_at:day+'T09:32:11+08:00',due_kind:'DATE_TIME',due_at:day+'T09:32:05+08:00'}}]},{clock:asOf})
   await run('midnight',width,async(p,s,v)=>{
    await row(p).waitFor()
    await button(row(p),'跟进').click()
    await button(p,'只改时间').waitFor()
    const next=dates(day,1)
    s.skip=async({key,q,send})=>{
     if(key!=='/api/v1/actions')return false
     const data=response(s.items,q,next+'T00:00:01+08:00')
     data.waiting.date=next
     return send(data)
    }
    await p.clock.fastForward(14000)
    await until(()=>s.calls.length>=2)
    await p.locator('.wait-review [role=alert]').waitFor()
    assert(await button(p,'只改时间').isDisabled())
    assert.equal(v.operations.length,0)
   },{when:day+'T23:59:50+08:00'},{clock:day+'T23:59:50+08:00'})
   await run('offline before confirmation',width,async(p,s,v)=>{
    await button(row(p),'跟进').click();await button(p,'只改时间').waitFor()
    s.skip=async({key,route})=>{if(!key.endsWith(rows[0].id))return false;await route.abort();return true}
    await button(p,'只改时间').click()
    await p.locator('.wait-review [role=alert]').waitFor()
    assert.equal(v.operations.length,0)
    assert.match(await p.locator('.wait-review [role=alert]').innerText(),/尚未确认是否保存/)
    s.skip=()=>false
    await button(p,'只改时间').click()
    await p.locator('.wait-review').waitFor({state:'hidden'})
    assert.equal(v.operations.length,1)
   })
   await run('dispatch time already passed',width,async(p,s,v)=>{
    await button(row(p),'跟进').click()
    await p.getByLabel('下次跟进日期').fill(day)
    await p.getByLabel('下次跟进时刻').fill('09:33')
    let delayed=0
    s.skip=async({key})=>{
     if(key==='/api/v1/csrf'){
      delayed++
      await p.clock.setFixedTime(new Date(day+'T09:33:01+08:00'))
     }
     return false
    }
    await button(p,'只改时间').click()
    await p.getByText(/已到所选时刻/).waitFor()
    assert.equal(delayed,1)
    assert.equal(v.operations.length,0)
   })
   await run('later change after lost response',width,async(p,s,v)=>{
    await button(row(p),'跟进').click()
    await button(p,'只改时间').waitFor()
    let first=true
    s.skip=async({req,send})=>{
     if(req.method()!=='PATCH')return false
     const current=s.items[0]
     if(!first)return send(current)
     first=false
     current.row_version+=2
     current.data={...current.data,follow_up_date:dates(day,10)}
     return send({error:'TEMPORARY_FAILURE'},503)
    }
    await button(p,'只改时间').click()
    await p.locator('.wait-review [role=alert]').waitFor()
    await button(p,'只改时间').click()
    await p.locator('.wait-review').waitFor({state:'hidden'})
    await p.getByText(/事项另有更新/).waitFor()
    assert.equal(v.operations.length,2)
    assert.deepEqual(v.operations[0],v.operations[1])
    assert.doesNotMatch(await p.locator('.wait-status').innerText(),/2026-12-18/)
   })
   await run('long and shared',width,async(p,s,v)=>{
    await row(p).waitFor()
    assert.equal(await row(p).locator('.flow-tools,.row-more').count(),0)
    await layout(p)
    assert.doesNotMatch(await row(p).innerText(),/[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-/i)
    assert.equal(v.operations.length,0)
   },{items:[{...rows[0],created_by:uid(70),title:'e'.repeat(220),data:{...rows[0].data,counterparty_label:'W'.repeat(198)}}]})
  }
  console.log('PASS waiting',h.version,passed.length,'scenarios')
 }finally{await h.stop()}
}
if(require.main===module)main().catch(e=>{console.error(e.stack?.slice(0,820));process.exitCode=1})
module.exports={setup,open,row,button,tab}
