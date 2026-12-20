'use strict'
// Synthetic responses only. No background profile, production origin or sibling desktop handoff.
const assert=require('node:assert/strict')
function seed(state){
 const rows=structuredClone(state.watch.watches)
 state.watch={enabled:true,watches:rows}
 rows.forEach((w,i)=>Object.assign(w,{
  label:['个人工作台','业务协同通道','执行核验通道','外部提醒通道'][i],
  state:['有效核查后真实无变化','质量下降','正常运行','任务失效'][i],
  at:'2026-12-15T01:31:32.000Z',validForMs:8000,windowSeconds:i===0?35:90,
  durationMs:34,
  reasons:[[],['采集、解析或有效对象不全','对照基线或逐项证据不全'],[],['超过两个核查窗口']][i],
  probeAt:i?'2026-12-15T01:32:00.000Z':null,probeMs:i?6:null,
  availability:'本机服务可达',reachability:i===3?'auth':'online',
  evidence:i?'来源运行快照':'本机实际核查',feedStatus:'available',freshness:i===3?'expired':'current',
  metrics:{'数据新鲜度':'28 秒','采集覆盖率':'4/4','有效率':i===1?'3/4':'4/4','连续重复率':'0/1','实质新增率':'0/3','证据完整性':i===1?'2/3':'4/4','结构可解析性':'4/4','API 成本异常':'0 / 0 分','下游业务转化':'本轮无到期机会'}
 }))
 rows[3].at='2026-12-15T01:28:22.000Z';rows[3].metrics['数据新鲜度']='218 秒'
 rows[0].metrics['实质新增率']='0/4';rows[2].metrics['实质新增率']='1/4'
 return rows
}

module.exports=async function watchCases({run,until,day,time,latch,wait}){
 const endpoint='/api/umi/watch'
 for(const width of [320,390,768,1440]){
  await run('watch-first-failure-'+width,width,async({load,state,el,ops,p,button})=>{
   seed(state)
   await load()
   const strip=el('.umi-watch-strip')
   assert.match(await strip.innerText(),/先查外部提醒通道/)
   await strip.click()
   const tabs=el('.umi-watch-switch button')
   await el('.umi-watch-detail').waitFor()
   assert.equal(await tabs.count(),4)
   assert((await tabs.nth(3).getAttribute('aria-pressed'))==='true')
   assert.match(await el('.umi-watch-verdict').innerText(),/超过两个核查窗口/)
   assert.match(await el('.umi-fleet-facts').innerText(),/2026-12-15 09:28:22/)
   assert.match(await el('.umi-fleet-facts').innerText(),/可达 · 需登录/)
   assert.match(await el('.umi-watch-evidence h4').innerText(),/上次指标/)
   assert.equal(await el('.umi-fleet-metrics>div').count(),9)
   const visual=await p.evaluate(()=>{
    const q=selector=>document.querySelector(selector)
    const scroll=q('.umi-drawer .dt-drawer-scroll')
    return {
     over:scroll.scrollWidth>scroll.clientWidth||document.documentElement.scrollWidth>innerWidth,
     entryVisible:q('.umi-watch-open').getBoundingClientRect().bottom<=scroll.getBoundingClientRect().bottom,
     labels:[...scroll.querySelectorAll('.umi-watch-switch button')].every(n=>n.offsetWidth>=44&&n.offsetHeight>=44&&
      [...n.children].every(s=>s.offsetHeight<=parseFloat(getComputedStyle(s).lineHeight)+1))
    }
   })
   assert.deepEqual(visual,{over:false,entryVisible:true,labels:true})
   await tabs.nth(0).focus()
   await p.keyboard.press('Space')
   assert.match(await el('.umi-watch-verdict').innerText(),/真实无变化/)
   assert.equal(await el('.umi-watch-open').count(),0)
   await button('关闭抽屉').click()
   await until(()=>strip.evaluate(n=>n===document.activeElement),'focus restoration')
   assert.equal(ops.length,0)
  },{zone:'America/Los_Angeles'})
 }
 await run('watch-replace-and-expire',1440,async({load,el,state,ops,p,cnt})=>{
  const rows=seed(state)
  await load()
  const strip=el('.umi-watch-strip')
  await strip.click()
  await el('.umi-watch-switch button').nth(2).click()
  const gate=latch()
  let served=0
  state.override=async({key,reply})=>{
   if(key===endpoint){
    served++
    if(served===1)await gate.pending
    if(served===2)await reply({error:'SERVICE_UNAVAILABLE'},503)
    else await reply(state.watch)
    return true
   }
   return false
  }
  try{
   await p.clock.fastForward(5400)
   await until(()=>served===1,'blocked poll')
   await p.clock.fastForward(7300)
   await until(async()=>!(await el('.umi-watch-verdict').count()),'stale verdict withdrawn')
   assert.doesNotMatch(await strip.innerText(),/外部提醒|失效|正常/)
   assert.equal(cnt(endpoint),2)
   rows[2].feedStatus='regressed'
   rows[2].state='待核'
   rows[2].reasons=['来源快照时间倒退或同一时刻的内容被改写。']
  }finally{gate.release()}
  await el('.umi-watch-verdict').filter({hasText:'快照需核查'}).waitFor()
  assert.match(await el('.umi-watch-verdict').innerText(),/执行核验通道/)
  await p.clock.fastForward(5100)
  await until(async()=>served===2&&(await strip.innerText()).includes('状态待核'))
  assert.equal(await el('.umi-fleet-metrics').count(),0)
  await p.clock.fastForward(5100)
  await el('.umi-watch-verdict').filter({hasText:'执行核验通道'}).waitFor()
  assert.match(await el('.umi-watch-verdict').innerText(),/快照需核查/)
  assert.equal(ops.length,0)
 },{clock:day+time})
 await run('watch-expire-one-desk-only',390,async({load,p,el,state,ops})=>{
  const rows=seed(state)
  rows[2].validForMs=2600
  await load()
  await el('.umi-watch-strip').click()
  await el('.umi-watch-switch button').nth(2).click()
  assert.match(await el('.umi-watch-verdict').innerText(),/正常运行/)
  await p.clock.fastForward(2800)
  await el('.umi-watch-verdict').filter({hasText:'核查已过期'}).waitFor()
  assert.match(await el('.umi-watch-strip').innerText(),/先查外部提醒通道/)
  assert.equal(ops.length,0)
 },{clock:day+time})
 for(const width of [390,1440])await run('watch-dashboard-'+width,width,async({p,load,state,el,button,ops})=>{
  const rows=seed(state)
  const home={focus:0,personalToday:0,preferences:{minutes:15,risk:'low',version:1},layers:[],due:[],budget:null,trend:[],contacts:0,contactDue:0}
  const flags={watchdog:true,inbox:true,brief:true,redTeam:false,personas:false}
  const preview={heading:'早间简报',lines:['两项个人待办','已核对'],name:'synthetic.md',body:'合成监工统计'}
  const data={date:day,settings:{low:false,flags,persona:'steward'},watches:rows,tasks:[],personas:{steward:'个人管家'},briefs:{morning:preview,evening:preview},context:{},c03:home}
  state.override=async({key,reply})=>{
   if(key==='/api/v1/notes/recent'){await reply({items:[],total:0,next_cursor:null});return true}
   if(key==='/api/umi/state'){await reply(data);return true}
   if(key==='/api/umi/ai/routing'){await reply({mode:'local',slots:{},usage:{by_desk:{}}});return true}
   return false
  }
  await load()
  await el('.umi-watch-strip').click()
  await button('打开 Umi 总控台').click()
  await el('.umi-fleet-rows').waitFor()
  assert.equal(await el('body').evaluate(e=>e.scrollWidth-innerWidth),0)
  assert.equal(await el('.umi-fleet-rows button').count(),4)
  await el('.umi-fleet-rows button').nth(2).click()
  await el('.umi-watch-verdict').filter({hasText:'执行核验通道'}).waitFor()
  await button('查看本台 AI 分池用量').click()
  await button('刷新用量').waitFor()
  await el('.umi-watch-switch button').nth(3).click()
  assert.equal(await button('刷新用量').count(),0)
  assert.match(await el('.umi-watch-verdict').innerText(),/外部提醒通道/)
  await p.keyboard.press('Escape')
  await el('dialog[open]').waitFor({state:'detached'})
  rows[2].validForMs=2400
  await el('.umi-role-card .umi-primary').filter({hasText:'早晚简报'}).click()
  await el('.umi-md').waitFor()
  await p.clock.fastForward(2750)
  await el('[role=status]').filter({hasText:'监工统计正在更新'}).waitFor()
  assert.equal(await el('.umi-md').count(),0)
  assert.equal(await button('归档到 Obsidian').count(),0)
  assert.equal(ops.length,0)
 },{clock:day+time})
}
