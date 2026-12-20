'use strict'
// Isolated Edge contexts. Every request is intercepted by the synthetic today harness.
const {start,uid,spaces,user,day}=require('./today-board.browser.cjs')
const assert=require('node:assert/strict')
const me='/api/v1/me',list='/api/v1/workspaces',today='/api/v1/daily-today',rules='/api/v1/reminders/rule-page'
const other={...user,id:uid(909),name:'乙方模拟'}
const bundle=(profile=user,items=spaces)=>({access:'profile-spaces-v1',profile,spaces:items})
function latch(){let release;const pending=new Promise(r=>release=r);return {pending,release}}
const wait=ms=>new Promise(r=>setTimeout(r,ms))
async function until(check,why,timeout=5400){
 const end=Date.now()+timeout
 while(!await check()){if(Date.now()>end)throw Error('timed out '+why);await wait(25)}
}
const due=(id=uid(700),title='合成到点提醒')=>({id,row_version:1,schedule_version:1,occurrence_id:null,due_at:day+'T01:00:00Z',title,space_name:'个人'})
async function main(){
 const app=await start(),checks=[],bad=[],sizes=[]
 const accessOnly=(audits,legacy=false)=>{
   assert.equal(audits.filter(a=>a.key===me).length,1)
   assert.equal(audits.filter(a=>a.key===list).length,Number(legacy))
   for(const call of audits){
     assert.equal(call.method,'GET')
     assert([me,...(legacy?[list]:[]),'/api/runtime-status'].includes(call.key),call.key)
     if(call.key===list){assert.equal(call.expected,user.id);assert.equal(call.archive,'1')}
   }
 }
 let captureDir
 async function run(name,width,scenario,options={}){
   const height=options.height||(width<600?844:900)
   const v=await app.scene(width,height,options)
   const {page:p,context,operations:ops,state,requests}=v
   const section=[],audits=[]
   const count=k=>requests.filter(x=>x===k).length
   const ready=async()=>{await p.locator('.dt-tasks .dt-task').first().waitFor({state:'visible'})
    await p.locator('.umi-watch-strip').waitFor({state:'visible'})}
   const field=p.locator('.dt-quick textarea'),save=p.locator('.dt-add-direct')
   const go=()=>p.goto('https://today.invalid/today')
   const focus=()=>p.evaluate(()=>window.dispatchEvent(new Event('focus')))
   const toggle=()=>p.evaluate(()=>window.dispatchEvent(new Event('mwb-native-authenticated')))
   const btn=name=>p.getByRole('button',{name,exact:true})
   const check=async(selector='.mwb-entry',button=true)=>{
    const entry=p.locator(selector).first()
    await entry.waitFor({state:'visible'})
    if(button)await entry.locator('button').first().waitFor({state:'visible'})
    await p.evaluate(()=>document.fonts.ready)
    const result=await entry.evaluate(box=>{
      const active=box.querySelector('button')
      const r=active?.getBoundingClientRect()
      const rect=box.querySelector('h1')?.getBoundingClientRect()
      return {overflow:Math.max(document.documentElement.scrollWidth-innerWidth,box.scrollWidth-box.clientWidth),
        inside:r?r.x>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight:null,
        target:r?Math.floor(r.height):0,heading:rect?Math.round(rect.width):0}
    })
    assert(result.overflow<=1)
    if(button){assert(result.inside);assert(result.target>=44);assert(result.heading>=120)}
    sizes.push({width,height,name,...result})
   }
   const configure=(fn=()=>false)=>{
     state.override=async call=>{
       const {key,req,reply}=call,h=req.headers()
       audits.push({key,method:req.method(),expected:h['x-mwb-expected-actor'],desk:h['x-mwb-desk-access'],archive:h['x-mwb-local-archive']})
       if(await fn(call))return true
       if(key===me){await reply(bundle(state.user,state.spaces));return true}
       return false
     }
   }
   configure()
   p.on('request',request=>{if(request.url().includes('/assets/desk-sections-'))section.push(request.url())})
   const shot=async(label)=>{
     if(process.env.MWB_START_SHOTS!=='1'||![320,390,1440].includes(width))return
     const dest=require('node:path'),fs=require('node:fs')
      // Only an actual daily shadow or its isolated mirror may take fixture shots.
      const here=dest.resolve(__dirname,'../..'),local=dest.resolve(here,'../../..')
      assert.equal(here,dest.join(local,'02-domains','umi','ps01-umi-os'))
      const parent=dest.dirname(local)
      const root=dest.basename(parent)==='worktrees'&&dest.basename(dest.dirname(parent))==='06-runtime'
        ?dest.resolve(parent,'../..'):local
      const cache=dest.join(root,'06-runtime','cache','m16-startup')
      assert.equal(fs.realpathSync.native(cache),cache)
      assert.equal(process.env.U_BK,cache)
      assert(/^[a-z0-9-]+$/.test(label))
      if(!captureDir)captureDir=fs.mkdtempSync(dest.join(cache,'edge-'))
      const bytes=await p.screenshot()
      assert.equal(fs.realpathSync.native(captureDir),captureDir)
      fs.writeFileSync(dest.join(captureDir,label+'-'+width+'.png'),bytes,{flag:'wx'})
   }
   try{
     const allow=await scenario({p,context,ops,state,section,audits,count,ready,field,save,go,focus,toggle,btn,check,configure,shot})
     await wait(70)
     assert.deepEqual([v.external,v.unexpected,v.errors],[[],[],[]])
     assert.equal(ops.length,allow||0)
     assert.equal(requests.some(k=>k.includes('ai-')||k.includes('/c03/')||k.includes('/auth/')&&!(name==='one-delivery-per-window-pair'&&k==='/api/auth/sign-out')),false)
     checks.push({name,width,me:count(me),spaces:count(list),today:count(today),writes:ops.length,sections:section.length})
   }catch(e){
     bad.push([name,width])
     console.error('Failed',name,width,e.message.slice(0,280),e.stack.split('\n').find(x=>x.includes('startup.browser.cjs'))?.trim())
   }finally{await v.close()}
 }
 try{
  for(const width of [1440,390]){
   await run('joined-first-session',width,async({go,ready,field,save,p,audits,count,section,shot,ops})=>{
      await go();await ready();await until(()=>audits.length>=7,'read requests')
      assert.equal(count(me),1);assert.equal(count(list),0)
      assert.equal(audits.find(x=>x.key===me).desk,'profile-spaces-v1')
      assert.equal(audits.find(x=>x.key===me).expected,undefined)
      assert.equal(section.length,0)
      for(const k of [today,rules,'/api/v1/notes','/api/umi/tasks','/api/umi/watch'])assert.equal(audits.find(x=>x.key===k)?.expected,user.id,k)
      await shot('today')
      await field.fill('合成草稿')
      const target=await p.locator('.dt-direct-target').inputValue()
      assert(spaces.some(space=>space.id===target))
      await save.click()
      await until(()=>ops.length===1,'single save')
      assert.equal(ops[0].method,'POST')
      assert.equal(ops[0].path,'/api/v1/workspaces/'+target+'/actions')
      assert(ops[0].key)
      assert.equal(JSON.parse(ops[0].body).title,'合成草稿')
      await until(async()=>await field.inputValue()==='','after save')
      for(const a of audits){
        if(a.key!==me&&a.key!=='/api/v1/csrf'&&a.key!=='/api/runtime-status')assert.equal(a.expected,user.id,a.key)
      }
      return 1
   })
   await run('older-server-principal-proof',width,async({configure,go,ready,count,audits})=>{
     configure(async({key,reply})=>{if(key===me){await reply(user);return true}})
     await go();await ready();assert.equal(count(list),1)
     const leg=audits.find(x=>x.key===list)
     assert.equal(leg.expected,user.id);assert.equal(leg.archive,'1')
   })
   await run('older-server-mixed',width,async({configure,go,p,check,shot,count,btn,ready,audits})=>{
     configure(async({key,reply})=>{
       if(key===me){await reply(user);return true}
       if(key===list){await reply({archive_actor:other.id,value:spaces.map(s=>({...s,name:'空间乙'}))});return true}
     })
     await go();await check()
     assert.equal(count(today),0)
     assert.equal(await p.locator('body').innerText().then(t=>t.includes('空间乙')||t.includes(user.name)),false)
     await shot('changed');accessOnly(audits,true);configure();await btn('重新核对').click();await ready()
   })
   for(const [tag,bad,status] of [
    ['legacy-untagged',null,200],['bad-timezone',bundle({...user,timezone:'_bad_zone'}),200],
    ['bad-role',bundle(user,[{...spaces[0],role:'EXTRA'}]),200],['incomplete',{access:'profile-spaces-v1',profile:user},200],
    ['service-secret',{error:'PRIVATE_DIAGNOSTIC'},503],['limit',{error:'RATE_LIMITED'},429],
    ['forbidden',{error:'FORBIDDEN'},403],['misleading-401',{error:'UNAUTHENTICATED'},503],
    ['duplicate-space',bundle(user,[spaces[0],spaces[0]]),200]
   ])await run(tag,width,async({configure,go,p,count,check,shot,btn,ready,audits})=>{
     configure(async({key,reply})=>{
       if(key===me){await reply(tag==='legacy-untagged'?user:bad,status);return true}
       if(key===list){await reply(spaces);return true}
     })
     await go();await check()
     assert.equal(count(today),0);assert.equal(await p.locator('input[type=password]').count(),0)
     assert(!(await p.locator('body').innerText()).includes('PRIVATE_DIAGNOSTIC'))
     if(['service-secret','limit','forbidden'].includes(tag))await shot(tag)
      accessOnly(audits,tag==='legacy-untagged')
     configure();await btn(status===403?'重新核对':'重新连接').press('Enter');await ready()
     assert.equal(count(me),2)
   })
   await run('expired-session-needs-login',width,async({configure,go,p,count,audits})=>{
     configure(async({key,reply})=>{if(key===me){await reply({error:'UNAUTHENTICATED'},401);return true}})
     await go();await p.locator('input[type=password]').waitFor()
     assert.equal(count(today),0);assert.equal(await p.locator('.mwb-entry').count(),0);accessOnly(audits)
   })
   await run('profile-in-one-window-and-late-reply',width,async({configure,go,toggle,ready,p,shot,count,audits})=>{
     const held=latch();let index=0
     configure(async({key,reply})=>{
       if(key!==me)return false
       if(++index===1){await held.pending;await reply(bundle(other));return true}
       return false
     })
     try{
       await go();await until(()=>index===1,'initial read')
       await p.locator('.mwb-entry[data-waiting]').waitFor();await shot('opening');accessOnly(audits)
       await toggle();await ready();held.release();await wait(160)
       assert.equal(await p.locator('.profile strong').textContent(),user.name)
       assert.equal(count(me),2);assert.equal(count(list),0)
     }finally{held.release()}
   })
   await run('denial-after-today-load',width,async({p,configure,go,ready,btn,field,count})=>{
     await go();await ready();await field.fill('留在当前窗口')
     const was=count(today)
     configure(async({key,reply})=>{if(key===today){await reply({error:'FORBIDDEN'},403);return true}})
     await p.evaluate(()=>window.dispatchEvent(new Event('mwb-data-synced')))
     await btn('重新核验').waitFor()
     assert.equal(count(today),was+1)
     assert.equal(await p.locator('.dt-task').count(),0)
     configure();await btn('重新核验').click();await ready()
   })
   await run('account-switch-in-csrf',width,async({p,go,ready,field,save,configure,toggle,state,ops,count})=>{
     const held=latch()
     configure(async({key,reply})=>{
       if(key!=='/api/v1/csrf')return false
       await held.pending;await reply({token:'test-only'});return true
     })
     try{
       await go();await ready()
       await field.fill('仅甲账号');await save.click();await until(()=>count('/api/v1/csrf')===1,'csrf paused')
       state.user=other
       await toggle()
       await until(async()=>await p.locator('.profile strong').textContent()===other.name,'other account')
       held.release();await wait(180)
       assert.equal(await field.inputValue(),'');assert.equal(ops.length,0)
     }finally{held.release()}
   })
   await run('latency-timeout-retry',width,async({go,configure,shot,p,btn,check,ready,count,audits})=>{
     const slow=latch()
     configure(async({key,route})=>{
       if(key!==me)return false
       await slow.pending;await route.abort().catch(()=>{});return true
     })
     try{
       await go()
       await btn('重新连接').waitFor({timeout:18000})
       assert((await p.locator('h1').innerText()).includes('超时'))
       await check();await shot('timeout');accessOnly(audits)
       assert.equal(count(today),0)
       configure();await btn('重新连接').click();await ready()
     }finally{slow.release()}
   })
   await run('settings-lazy',width,async({p,go,ready,section,shot,btn})=>{
     await go();await ready()
     if(width<1024)await p.locator('.nav-toggle').click()
     await p.locator('.profile').click()
     await p.locator('dialog input[name="name"]').waitFor()
     assert.equal(section.length,0)
     await btn('空间与权限').click()
     assert.equal(section.length,0)
     await btn('本地数据备份').click()
     await p.locator('.local-backup h3').waitFor();await shot('backup')
     assert.equal(section.length,1);await p.keyboard.press('Escape')
     await p.locator('dialog').first().waitFor({state:'hidden'})
   })
   await run('deferred-unavailable-logout-still-visible',width,async({context,p,go,ready,section,btn,shot})=>{
     let miss=0
     await context.route('**/assets/desk-sections-*.js*',async r=>{
       if(!miss++){await r.abort();return}
       await r.fallback()
     })
     await go();await ready()
     if(width<1024)await p.locator('.nav-toggle').click()
     await p.locator('.profile').click();await btn('本地数据备份').click()
     await btn('重新加载本地数据备份').waitFor()
     await shot('missing')
     await btn('个人资料与时区').click()
     await p.locator('dialog input[name="name"]').waitFor()
     await p.getByRole('button',{name:/退出登录|退出账户/}).waitFor()
     await btn('本地数据备份').click()
     await btn('重新加载本地数据备份').click();await p.locator('.local-backup').waitFor()
     assert.equal(section.length,2)
   })
   await run('reminder-session-all-pages',width,async({p,configure,go,ready,count,shot,audits})=>{
     configure(async({key,url,reply})=>{
       if(key!==rules)return false
       const next=url.searchParams.has('cursor')
       await reply({view:'desktop',items:[due(uid(next?701:700),'合成提醒'+(next?'二':'一'))],next_cursor:next?null:'next'})
       return true
     })
     await go();await ready()
     await p.locator('.due-trigger').waitFor()
     assert.match(await p.locator('.due-count').innerText(),/2\s*条/)
     assert.equal(count(rules),2);assert(audits.filter(a=>a.key===rules).every(a=>a.expected===user.id))
     await shot('alerts')
     await p.locator('.due-trigger').click()
     assert.equal(await p.locator('.due-line').count(),2)
     await shot('alerts-list')
     await p.keyboard.press('Escape')
     await p.locator('dialog.due-inbox').waitFor({state:'hidden'})
     assert(await p.locator('.due-trigger').evaluate(el=>document.activeElement===el))
     configure(async({key,reply})=>{
       if(key!==rules)return false
       await reply({error:'FORBIDDEN'},403);return true
     })
     await p.evaluate(()=>window.dispatchEvent(new Event('mwb-reminders-changed')))
     await until(async()=>await p.locator('.due-notices').count()===0,'clear on account rejection')
   })
   await run('reminder-cursor-cycle',width,async({p,configure,go,ready,count})=>{
      let page=0
      configure(async({key,reply})=>{
        if(key!==rules)return false
        if(++page>2){await reply({error:'cycle'},500);return true}
        await reply({view:'desktop',items:[due(uid(page+701))],next_cursor:'repeat'});return true
      })
      await go();await ready();await until(()=>page>=2,'second reminder response')
      await wait(150);assert.equal(count(rules),2)
      assert.equal(await p.locator('.due-notices').count(),0)
      configure(async({key,reply})=>{if(key===rules){await reply({view:'desktop',items:[due()],next_cursor:null});return true}})
      await p.evaluate(()=>window.dispatchEvent(new Event('online')))
      await p.locator('.due-notices').first().waitFor()
   })
   await run('no-locks-in-page',width,async({p,context,configure,go,ready,btn,audits})=>{
      await context.addInitScript(()=>Object.defineProperty(navigator,'locks',{value:undefined,configurable:true}))
      configure(async({key,reply})=>{
        if(key===rules){await reply({view:'desktop',items:[due()],next_cursor:null});return true}
        if(key.endsWith('/ack')){await reply({id:uid(960),status:'ACKNOWLEDGED',schedule_version:1});return true}
      })
      await go();await ready()
      await btn('知道了').click()
      await until(async()=>await p.locator('.due-notices').count()===0,'acknowledged')
      assert.equal(audits.find(o=>o.key.endsWith('/ack')).expected,user.id);return 1
   })
  }
  for(const width of [1440,390]){
    await run('denied-while-open',width,async({p,go,ready,toggle,count,configure,field})=>{
      for(const status of [403,401]){
        await go();await ready()
        await field.fill('这段内容应随旧授权隐藏')
        configure(async({key,reply})=>{if(key===me){await reply({error:'NOT_GRANTED'},status);return true}})
        const before=count(me)
        await toggle();await p.locator('.mwb-entry [role=alert]').waitFor()
        assert.equal(count(me),before+1)
        assert.equal(await p.locator('.app-shell').count(),0)
        assert.equal(await field.count(),0)
        configure()
        await p.locator('.mwb-entry button').click();await ready()
        assert.equal(await field.inputValue(),'')
        assert.equal(count(me),before+2)
      }
    })
    await run('quick-uncertain-return-to-space',width,async({go,ready,configure,p,field,save,ops})=>{
      let attempt=0
      configure(async({key,reply,route})=>{
        if(!key.endsWith('/actions'))return false
        switch(++attempt){
          case 1:await route.abort('failed');return true
          case 2:await reply({ok:true});return true
          case 3:await reply({id:uid(998),workspace_id:spaces[2].id,row_version:1,record_kind:'TASK'});return true
          default:return false
        }
      })
      await go();await ready()
      const scope=p.locator('.scope-switch select'),target=p.locator('.dt-direct-target'),note='同一次人工重试'
      const change=async value=>{
        if(width<1024)await p.locator('.nav-toggle').click()
        await scope.selectOption(value)
        if(width<1024&&await p.locator('.sidebar.open').count())await p.locator('.mobile-close').click()
        await ready()
        await until(async()=>await scope.inputValue()===value&&!await p.locator('.dt-freshness').isDisabled(),'space ready')
      }
      const input=async()=>{await target.selectOption(spaces[0].id);await field.fill(note)}
      await input()
      for(let i=1;i<=3;i++){
        await save.click()
        await until(async()=>attempt===i&&await p.getByText(/保存结果待核对/).first().isVisible()&&!await save.isDisabled(),'unknown '+i)
        assert.equal(await field.inputValue(),note)
        await change(spaces[4].id)
        assert.equal(await field.inputValue(),'')
        await change('');await input()
      }
      await save.click()
      await until(async()=>attempt===4&&await field.inputValue()==='','confirmed')
      assert.equal(new Set(ops.map(o=>o.key)).size,1);assert(ops[0].key)
      await input();await save.click()
      await until(async()=>attempt===5&&await field.inputValue()==='','next intentional save')
      assert.notEqual(ops[0].key,ops[4].key)
      assert(ops.every(o=>o.path===ops[0].path&&o.body===ops[0].body))
      return 5
    })
    await run('hold-space-while-reminder-replaced',width,async({p,go,ready,ops,configure})=>{
      let row=due()
      configure(async({key,reply})=>{
        if(key===rules){await reply({view:'desktop',items:[row],next_cursor:null});return true}
        if(key.endsWith('/ack')){await reply({id:uid(960),status:'ACKNOWLEDGED',schedule_version:1});return true}
      })
      await go();await ready()
      const button=p.locator('.due-bar .due-ack')
      await button.focus();await p.keyboard.down('Space')
      try{
        row=due(uid(702),'更新后的提醒')
        await p.evaluate(()=>window.dispatchEvent(new Event('mwb-reminders-changed')))
        await p.locator('.due-trigger',{hasText:'更新后的提醒'}).waitFor()
      }finally{await p.keyboard.up('Space')}
      await wait(140)
      assert.equal(ops.length,0)
      assert(await button.isEnabled())
    })
  }
  await run('restore-sidebar-trigger',390,async({p,go,ready,btn})=>{
    await go();await ready()
    for(const trigger of [p.locator('.nav-toggle'),btn('范围')]){
      await trigger.click()
      await until(()=>p.locator('.mobile-close').evaluate(el=>el===document.activeElement),'close focused')
      await p.keyboard.press('Escape')
      await p.locator('.sidebar.open').waitFor({state:'hidden'})
      await wait(80)
      assert(await trigger.evaluate(el=>el===document.activeElement),'trigger focus')
    }
  })
  await run('deferred-hung-request',390,async({p,go,ready,context,btn,section})=>{
    const gate=latch()
    let miss=0
    await context.addInitScript(()=>{
      const timer=window.setTimeout
      window.setTimeout=(fn,ms,...args)=>timer(fn,ms===12000?360:ms,...args)
    })
    await context.route('**/assets/desk-sections-*.js*',async r=>{
      if(!miss++){await gate.pending;await r.abort();return}
      await r.fallback()
    })
    await go();await ready()
    await p.locator('.nav-toggle').click()
    await p.locator('.profile').click();await btn('本地数据备份').click()
    try{
      await p.getByText(/本地数据备份仍在等待响应/).waitFor({timeout:2500})
      assert.equal(await btn('重新加载本地数据备份').count(),0)
      await btn('个人资料与时区').click()
      await p.locator('dialog input[name="name"]').waitFor()
      await btn('本地数据备份').click()
      await p.getByText(/本地数据备份仍在等待响应/).waitFor()
      assert.equal(section.length,1)
    }finally{gate.release()}
    await btn('重新加载本地数据备份').click()
    await p.locator('.local-backup').waitFor()
    assert.equal(section.length,2)
  })
  // Notification and worker are synthetic. No OS permissions or real system notifications.
  async function worker(context,setting={}){
    await context.addInitScript(mode=>{
      const events=window.testWorker={shown:[],bodies:[],closed:[],observed:0,failAckClose:false}
      const current=[]
      if(mode.existing)for(const tag of mode.existing)current.push({title:'模拟',tag,close(){events.closed.push(tag)}})
      const reg={
        async showNotification(title,{tag,body}){
          events.bodies.push(body)
          events.shown.push(title)
          current.push({title,tag,close(){events.closed.push(tag)}})
        },
        async getNotifications(filter){
          events.observed++
          if(filter?.tag&&events.failAckClose)throw Error('local unavailable')
          return current.filter(n=>!events.closed.includes(n.tag)&&(!filter?.tag||n.tag===filter.tag))
        }
      }
      const sw=Object.assign(new EventTarget(),{
        register:async()=>reg,getRegistration:async()=>reg,ready:mode.stuck?new Promise(()=>{}):Promise.resolve(reg)
      })
      Object.defineProperty(navigator,'serviceWorker',{value:sw,configurable:true})
      Object.defineProperty(window,'Notification',{value:{permission:'granted'},configurable:true})
      if(mode.noChannel)Object.defineProperty(window,'BroadcastChannel',{value:undefined,configurable:true})
    },setting)
  }
  const ackReceipt={id:uid(960),status:'ACKNOWLEDGED',schedule_version:1}
  const feed=items=>({view:'desktop',items,next_cursor:null})
  const notify=p=>p.evaluate(()=>window.dispatchEvent(new Event('mwb-reminders-changed')))
  const shown=p=>p.evaluate(()=>window.testWorker.shown)
  const closed=p=>p.evaluate(()=>window.testWorker.closed)
  const openPeer=async(context,errors)=>{
    const peer=await context.newPage()
    peer.setDefaultTimeout(5000)
    peer.on('pageerror',e=>errors.push(e.name))
    await peer.goto('https://today.invalid/today')
    await peer.locator('.dt-tasks').waitFor()
    return peer
  }
  await run('one-delivery-per-window-pair',1440,async({context,p,go,configure,ready,ops,audits})=>{
    await worker(context)
    const row=due(),errors=[]
    const logout=latch()
    let ended=false
    configure(async({key,reply})=>{
      if(key===rules){await reply(feed([row]));return true}
      if(key==='/api/auth/sign-out'){await logout.pending;ended=true;await reply({success:true});return true}
      if(key===me&&ended){await reply({error:'UNAUTHENTICATED'},401);return true}
    })
    await go();await ready()
    await until(async()=>(await shown(p)).length===1,'shown once')
    const peer=await openPeer(context,errors)
    await peer.locator('.due-trigger').waitFor()
    await peer.locator('.dt-quick textarea').fill('旧窗口的输入')
    assert.equal((await shown(peer)).length,0)
    await p.locator('.profile').click()
    const leave=p.getByRole('button',{name:'退出登录',exact:true})
    try{
      await leave.click();await until(()=>ops.length===1,'sign out')
      assert(await leave.isDisabled())
      assert.equal(ops[0].path,'/api/auth/sign-out')
      assert.equal(audits.find(x=>x.key===ops[0].path).expected,user.id)
    }finally{logout.release()}
    await p.locator('input[type=password]').waitFor()
    await peer.locator('.mwb-entry [role=alert]').waitFor()
    assert.equal(await peer.locator('.app-shell').count(),0)
    await notify(peer);await wait(100)
    assert.equal((await shown(peer)).length,0)
    assert.equal((await closed(p)).length,1);assert.deepEqual(errors,[])
    return 1
  })
  await run('notification-access-changed-before-system-call',1440,async({p,go,ready,configure,context,count,audits})=>{
    await worker(context,{noChannel:true})
    let read=0
    configure(async({key,reply})=>{
      if(key===rules){
        if(++read===1)await reply(feed([due()]))
        else await reply({error:'FORBIDDEN'},403)
        return true
      }
    })
    await go();await ready()
    await until(()=>count(rules)===2,'fresh delivery check')
    await wait(140)
    assert(audits.filter(a=>a.key===rules).every(a=>a.expected===user.id))
    assert.deepEqual(await shown(p),[])
    assert.equal(await p.locator('.due-trigger').count(),0)
  })
  await run('worker-stuck-withdraw-during-wait',1440,async({context,p,go,configure,ready,toggle,count})=>{
    await worker(context,{stuck:true})
    let ended=false
    configure(async({key,reply})=>{
      if(key===rules){await reply(feed([due()]));return true}
      if(ended&&key===me){await reply({error:'UNAUTHENTICATED'},401);return true}
    })
    await go();await ready()
    const scope='mwb.desktop-reminders.v1/'+user.id+'/'
    await until(()=>p.evaluate(()=>window.testWorker.observed>0),'registration observed')
    assert.equal(await p.evaluate(name=>navigator.locks.request(name,{ifAvailable:true},lock=>!!lock),scope),true)
    ended=true;await toggle();await p.locator('input[type=password]').waitFor()
    assert.equal(count(rules),1);assert.deepEqual(await shown(p),[])
  })
  await run('revoke-remembered-notifications-on-cold-denial',1440,async({context,p,go,ready,configure})=>{
    const original='mwb.desktop-reminders.v1/'+user.id+'/first'
    await worker(context,{existing:[original,'mwb.desktop-reminders.v1/'+other.id+'/second','unrelated']})
    await go();await ready();await wait(120)
    configure(async({key,reply})=>{if(key===me){await reply({error:'UNAUTHENTICATED'},401);return true}})
    await p.reload()
    await p.locator('input[type=password]').waitFor()
    await until(async()=>(await closed(p)).length>0,'old notifications closed')
    assert.deepEqual(await closed(p),[original])
  })
  await run('ack-success-with-worker-cleanup-failure',1440,async({context,p,go,ready,configure,ops,btn})=>{
    await worker(context)
    configure(async({key,reply})=>{
      if(key===rules){await reply(feed([due()]));return true}
      if(key.endsWith('/ack')){await reply(ackReceipt);return true}
    })
    await go();await ready();await btn('知道了').waitFor()
    await p.evaluate(()=>{window.testWorker.failAckClose=true})
    await btn('知道了').click()
    await p.getByText(/已知晓.*系统通知/).waitFor({timeout:2600})
    await notify(p);await wait(220)
    assert.equal(await p.locator('.due-trigger').count(),0)
    assert.equal((await shown(p)).length,1)
    assert(ops[0].path.endsWith('/ack'));return 1
  })
  for(const width of [1440,390]){
    await run('held-ack-and-worker-recheck',width,async({go,ready,p,context,btn,ops,configure})=>{
      const held=latch()
      let hits=0
      await context.addInitScript(()=>{
        const timeout=AbortSignal.timeout.bind(AbortSignal)
        AbortSignal.timeout=ms=>timeout(ms===16000?450:ms)
      })
      const rows=[due(),due(uid(808),'不同的一项')]
      configure(async({key,reply})=>{
        if(key===rules){await reply(feed(rows));return true}
        if(key.endsWith('/ack')){
          if(++hits===1)await held.pending
          await reply(ackReceipt);return true
        }
      })
      await go();await ready()
      await p.locator('.due-trigger').click()
      try{
        await p.locator('.due-list .due-ack').first().click()
        await until(()=>ops.length===1,'ack requested')
        assert(await p.locator('.due-list .due-ack').last().isDisabled())
        await p.locator('.due-inbox [role=alert]').waitFor({timeout:2000})
        assert(await p.locator('.due-list .due-ack').last().isEnabled())
        assert.equal(ops.length,1)
        await p.locator('.due-list .due-ack').last().click()
        await until(async()=>await p.locator('.due-line').count()===1,'other reminder')
        assert.equal(ops[1].path,'/api/v1/reminders/'+rows[1].id+'/ack')
      }finally{held.release()}
      assert.equal(hits,2);return 2
    })
    await run('unavailable-local-delivery-cache',width,async({go,ready,p,context,configure,btn})=>{
      await worker(context)
      await context.addInitScript(()=>{
        const put=Storage.prototype.setItem
        Storage.prototype.setItem=function(key,value){
          if(key.startsWith('mwb.desktop-reminders.v1/'))throw new DOMException('storage unavailable','QuotaExceededError')
          return put.apply(this,arguments)
        }
      })
      configure(async({key,reply})=>{
        if(key===rules){await reply(feed([due()]));return true}
        if(key.endsWith('/ack')){await reply(ackReceipt);return true}
      })
      await go();await ready()
      await p.locator('.due-trigger').waitFor({timeout:1900})
      assert.deepEqual(await shown(p),[])
      await btn('知道了').click();await notify(p);await wait(220)
      assert.equal(await p.locator('.due-trigger').count(),0)
      return 1
    })
  }
  await run('cold-unrecognized-401',1440,async({go,p,configure,ready,context,count})=>{
    const original='mwb.desktop-reminders.v1/'+user.id+'/old'
    await worker(context,{existing:[original,'other']})
    await go();await ready();await wait(130)
    configure(async({key,route})=>{
      if(key===me){await route.fulfill({status:401,body:'',contentType:'text/plain'});return true}
    })
    await p.reload();await p.locator('.mwb-entry [role=alert]').waitFor()
    assert.equal(await p.locator('input[type=password]').count(),0)
    await until(async()=>(await closed(p)).length===1,'dismiss old during refusal',1700)
    assert.deepEqual(await closed(p),[original])
    assert.equal(count(today),1)
    configure();await p.locator('.mwb-entry button').click();await ready()
  })
  for(const width of [1440,390]){
    await run('reminder-timer-401',width,async({go,p,configure,ready,field,count,btn})=>{
      await go();await ready();await wait(150)
      await field.fill('旧账号')
      configure(async({key,reply})=>{
        if(key===rules){await reply({error:'UNAUTHENTICATED'},401);return true}
      })
      const before=count(me)
      await notify(p)
      await p.locator('.mwb-entry [role=alert]').waitFor({timeout:1600})
      assert.equal(await p.locator('.app-shell').count(),0)
      configure();await btn('重新核对').click();await ready();await wait(150)
      assert.equal(count(me),before+1)
      assert.equal(await field.inputValue(),'')
    })
    await run('sidecar-rejected-late',width,async({go,p,configure,ready,btn,field})=>{
      const gate=latch()
      configure(async({key,reply})=>{
        if(key==='/api/umi/watch'){await gate.pending;await reply({error:'UNAUTHENTICATED'},401);return true}
      })
      try{
        await go();await field.waitFor();await field.fill('自己的输入')
      }finally{gate.release()}
      await p.locator('.mwb-entry [role=alert]').waitFor({timeout:2000})
      assert.equal(await p.locator('.app-shell').count(),0)
      configure();await btn('重新核对').click();await ready()
    })
    await run('profile-success-then-wrong-receipt',width,async({p,configure,go,ready,btn,ops})=>{
      let patches=0
      configure(async({key,req,reply})=>{
        if(key!==me||req.method()!=='PATCH')return false
        const data=req.postDataJSON()
        await reply(++patches===1?{name:data.name,timezone:data.timezone,timezone_confirmed:true,row_version:data.base_version+1}:{ok:true})
        return true
      })
      await go();await ready()
      if(width<1024)await p.locator('.nav-toggle').click()
      await p.locator('.profile').click()
      const input=p.locator('dialog input[name="name"]')
      await input.fill('首次模拟修改');await btn('保存个人设置').click()
      await p.locator('.save-success').waitFor()
      await input.fill('下一次不能误报');await btn('保存个人设置').click()
      await p.locator('dialog [role=alert]').waitFor({timeout:1700})
      assert.equal(await p.locator('.save-success').count(),0)
      assert.equal(await input.inputValue(),'下一次不能误报')
      assert.notEqual(ops[0].key,ops[1].key)
      return 2
    })
  }
  for(const width of [1440,390]){
    await run('denial-then-offline-reload',width,async({p,go,configure,ready,count,context})=>{
      await go();await ready();await wait(120)
      configure(async({key,reply})=>{if(key===me){await reply({error:'EXPIRED'},401);return true}})
      await p.reload()
      await p.getByRole('button',{name:'重新核对'}).waitFor({timeout:2200})
      await context.addInitScript(()=>Object.defineProperty(navigator,'onLine',{value:false,configurable:true}))
      configure(async({key,route})=>{if(key===me){await route.abort('internetdisconnected');return true}})
      await p.reload();await p.locator('.mwb-entry [role=alert]').waitFor()
      assert.equal(await p.locator('.app-shell').count(),0)
      assert.equal((await p.locator('body').innerText()).includes(user.name),false)
      assert.equal(count(today),1)
      configure();await p.locator('.mwb-entry button').click();await ready()
    })
    await run('denied-headers-before-delayed-body',width,async({p,go,ready,context,toggle,field})=>{
      await context.addInitScript(()=>{
        const request=window.fetch
        window.fetch=async function(url){
          if(window.syntheticDenied&&url==='/api/v1/me')return new Response(new ReadableStream({}),{status:401})
          return request.apply(this,arguments)
        }
      })
      await go();await ready();await field.fill('此前已核验')
      await p.evaluate(()=>window.syntheticDenied=true);await toggle()
      await p.locator('.mwb-entry [role=alert]').waitFor({timeout:2500})
      assert.equal(await p.locator('.app-shell').count(),0)
    })
    await run('cache-load-never-settles',width,async({go,ready,p,context})=>{
      await context.addInitScript(()=>{
        const open=IDBFactory.prototype.open
        window.holdColdCache=true
        IDBFactory.prototype.open=function(){
          if(window.holdColdCache)return new EventTarget()
          return open.apply(this,arguments)
        }
        const timer=window.setTimeout
        window.setTimeout=(fn,ms,...args)=>timer(fn,ms===5000?320:ms,...args)
      })
      await go();await p.getByText(/无法读取本机缓存/).waitFor({timeout:2000})
      await p.evaluate(()=>window.holdColdCache=false)
      await p.locator('.mwb-entry button').click();await ready()
    })
    await run('knowledge-response-then-denied',width,async({configure,p,audits,count})=>{
      const blocked=latch()
      let proof=0
      configure(async({key,reply,req,route})=>{
        if(key==='/api/v1/notes/recent'||key==='/api/v1/actions'||key==='/api/v1/learning-items'){
          await reply({items:[],total:0,next_cursor:null});return true
        }
        if(key.endsWith('/documents')){await reply({documents:[]});return true}
        if(key==='/api/v1/search'){
          if(req.headers()['if-none-match']==='"v1"'){
            proof++;await blocked.pending;await reply({error:'FORBIDDEN'},403)
          }else await route.fulfill({json:{items:[{data:{title:'尚未通过证明的摘录',version:1,source_id:uid(515),version_id:uid(516),field:'TITLE',excerpt:'这里不能提前显示',match:'EXACT'}}],next_cursor:null},
              headers:{etag:'"v1"','cache-control':'no-store'}})
          return true
        }
      })
      await p.goto('https://today.invalid/knowledge')
      await p.getByRole('tab',{name:'文档库与检索'}).click()
      await p.locator('.knowledge select[aria-label="资料空间"]').selectOption(spaces[0].id)
      const input=p.locator('.document-search input')
      await input.fill('试查');await input.press('Enter')
      try{
        await until(()=>count('/api/v1/search')>=1,'search')
        await wait(220)
        assert.equal(await p.getByText(/尚未通过证明|这里不能提前/).count(),0)
        assert.equal(proof,1)
      }finally{blocked.release()}
      await wait(170)
      assert.equal(await p.getByText(/尚未通过证明|这里不能提前/).count(),0)
      const docs=audits.filter(a=>a.key.endsWith('/documents')||a.key==='/api/v1/search'||a.key===me&&!a.desk)
      assert(docs.some(a=>a.key===me)&&docs.some(a=>a.key.endsWith('/documents')))
      assert(docs.every(a=>a.expected===user.id))
    })
    await run('quick-search-account-guard',width,async({go,p,ready,configure,audits})=>{
      configure(async({key,reply})=>{
        if(key==='/api/umi/commands'){await reply({flags:{personas:false,redTeam:false,inbox:false},tasks:[]});return true}
        return false
      })
      await go();await ready()
      await p.keyboard.press('Control+k')
      await until(()=>audits.some(a=>a.key==='/api/umi/commands'),'command data')
      assert(audits.filter(a=>a.key==='/api/umi/commands').every(a=>a.expected===user.id))
      await p.keyboard.press('Escape')
    })
  }
  function rule(row,status='DUE'){
    return {...row,status,workspace_id:spaces[0].id,source_id:uid(678),enabled:status==='DUE',
      absolute_at:row.due_at,completed_at:status==='COMPLETED'?row.due_at:null,anchor:'ABSOLUTE',offset_minutes:0,
      source:{id:uid(678),title:row.title,content:'仅供本机验证',record_kind:'TASK'}}
  }
  for(const [width,height] of [[320,240],[320,568],[344,740],[360,800],[375,812],[390,844],[412,915],[430,844],[540,720],[600,820],[768,1024],[844,390],[960,660],[1024,610],[1100,720],[1101,720],[1280,720],[1366,768],[1440,900],[1600,900],[1920,1080]]){
    await run('reminders-large-list',width,async({go,ready,p,configure,shot,ops,field})=>{
      const all=Array.from({length:26},(_,i)=>due(uid(1200+i),i===4?'超长模拟标题 ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(5):'待处理提醒 '+(i+1)))
      const held=latch()
      configure(async({key,reply})=>{
        if(key===rules){await reply(feed(all));return true}
        if(key.endsWith('/ack')){await held.pending;await reply(ackReceipt);return true}
        const row=all.find(o=>key==='/api/v1/reminders/'+o.id)
        if(row){await reply(rule(row));return true}
      })
      await go();await ready()
      await p.locator('.due-trigger').waitFor()
      await field.fill('写到一半的输入')
      const layout=await p.evaluate(()=>{
        const rect=s=>document.querySelector(s).getBoundingClientRect()
        const bar=rect('.due-bar'),watch=rect('.umi-watch-strip'),quick=rect('.dt-quick textarea')
        return {bar:[bar.y,bar.bottom],watch:[watch.y,watch.bottom],quick:[quick.y,quick.bottom],
          overlap:[watch,quick].some(b=>b.y<bar.bottom-.5&&b.bottom>bar.y+.5),target:rect('.due-trigger').height}
      })
      assert(!layout.overlap&&layout.target>=44)
      await p.locator('.due-trigger').click()
      const line=p.locator('.due-line')
      assert.equal(await line.count(),12)
      const box=p.locator('dialog.due-inbox')
      const measure=await box.evaluate(el=>{
        const rect=el.getBoundingClientRect(),list=el.querySelector('.due-list')
        const over=[el,list,...el.querySelectorAll('article,button,.due-open>strong')].map(o=>o.scrollWidth-o.clientWidth)
        return {overflow:Math.max(...over),inside:rect.top>=-1&&rect.left>=-1&&rect.bottom<=innerHeight+1&&rect.right<=innerWidth+1,
          usable:list.clientHeight,minButton:Math.floor(Math.min(...Array.from(el.querySelectorAll('button'),b=>b.getBoundingClientRect().height)))}
      })
      assert(measure.inside&&measure.overflow<=2&&measure.usable>=100&&measure.minButton>=44,JSON.stringify(measure))
      sizes.push({width,height,name:'reminders-large-list',...layout,...measure})
      if(height>=568)await shot('multiple')
      const more=box.locator('.due-next')
      await more.click()
      await until(()=>line.nth(12).locator('.due-open').evaluate(b=>b===document.activeElement),'next page focus')
      assert.equal(await line.count(),24)
      await more.click();assert.equal(await line.count(),26)
      const last=line.last()
      await last.locator('.due-open').click()
      const detail=p.getByRole('dialog',{name:'提醒详情',exact:true})
      await detail.getByRole('heading',{name:all[25].title}).waitFor()
      await p.keyboard.press('Escape');await detail.waitFor({state:'hidden'})
      assert.equal(ops.length,0)
      assert(await box.isVisible())
      try{
        await last.locator('.due-ack').click()
        await until(()=>ops.length===1,'ack')
        assert.equal(ops[0].path,'/api/v1/reminders/'+all[25].id+'/ack')
        assert.deepEqual(JSON.parse(ops[0].body),{target:'rule',base_version:1,due_at:all[25].due_at})
        assert(await line.first().locator('.due-ack').isDisabled())
      }finally{held.release()}
      await until(async()=>await line.count()===25,'item removed')
      await until(()=>line.last().locator('.due-open').evaluate(b=>b===document.activeElement),'ack focus')
      await p.keyboard.press('Escape')
      assert.equal(await field.inputValue(),'写到一半的输入')
      assert.equal(ops.length,1)
      return 1
    },{height})
  }
  await run('rule-detail-switch-by-notification',1440,async({go,ready,p,configure,context})=>{
    const old=due(),next=due(uid(908),'另一条提醒'),blocked=latch()
    await worker(context)
    let secondRead=false
    configure(async({key,reply})=>{
      if(key===rules){await reply(feed([old,next]));return true}
      if(key.endsWith(old.id)){await reply(rule(old));return true}
      if(key.endsWith(next.id)){secondRead=true;await blocked.pending;await reply(rule(next));return true}
    })
    await go();await ready()
    const open=id=>p.evaluate(data=>navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{data})),{kind:'workbench-reminder',actor:user.id,rule:id})
    await open(old.id)
    const detail=p.getByRole('dialog',{name:'提醒详情',exact:true})
    await detail.getByRole('heading',{name:old.title}).waitFor()
    await open(next.id)
    try{
      await until(()=>secondRead,'second request')
      assert.equal(await detail.getByRole('button',{name:'完成提醒'}).count(),0)
      assert.equal(await detail.getByRole('heading',{name:old.title}).count(),0)
    }finally{blocked.release()}
    await detail.getByRole('heading',{name:next.title}).waitFor()
  })
  for(const width of [1440,390]){
    await run('rule-lost-receipt',width,async({p,go,ready,configure,ops,shot})=>{
      const row=due()
      let completed=false
      configure(async({key,reply,route})=>{
        if(key===rules){await reply(feed(completed?[]:[row]));return true}
        if(key.endsWith(row.id)){await reply(completed?{...rule(row,'COMPLETED'),row_version:2}:rule(row));return true}
        if(key.endsWith('/complete')){completed=true;await route.abort('failed');return true}
      })
      await go();await ready();await p.locator('.due-trigger').click();await p.locator('.due-open').click()
      const detail=p.getByRole('dialog',{name:'提醒详情',exact:true})
      await detail.getByRole('button',{name:'完成提醒'}).click()
      await detail.getByText('已完成',{exact:true}).waitFor()
      assert.equal(await detail.locator('[role=alert]').count(),0)
      assert.equal(await detail.getByRole('button',{name:'完成提醒'}).count(),0)
      assert.equal(ops[0].path,'/api/v1/reminders/'+row.id+'/complete')
      assert.equal(JSON.parse(ops[0].body).base_version,1);assert(ops[0].key)
      await shot('completed')
      await p.keyboard.press('Escape')
      return 1
    })
    await run('knowledge-lease-failure-hides-confirmation',width,async({context,p,ops,configure,count})=>{
      const doc={id:uid(650),document_id:uid(651),filename:'合成资料.pdf',workspace_id:spaces[0].id,version_no:1,lifecycle_version:1}
      await context.addInitScript(()=>{
        const timer=window.setTimeout
        window.setTimeout=(f,delay,...args)=>timer(f,delay===45000?770:delay,...args)
      })
      let denied=false,refused=0
      const pending=latch()
      configure(async({key,reply,route})=>{
        if(denied&&key===list){refused++;await pending.pending;await reply({error:'SERVICE_UNAVAILABLE'},503);return true}
        if(['/api/v1/notes/recent','/api/v1/actions','/api/v1/learning-items'].includes(key)){
          await reply({items:[],total:0,next_cursor:null});return true
        }
        if(key.endsWith('/documents')){await reply({documents:key.includes(spaces[0].id)?[doc]:[]});return true}
        if(key==='/api/v1/search'){
          await route.fulfill({status:304,body:'',headers:{etag:'"early"'}})
          return true
        }
      })
      await p.goto('https://today.invalid/knowledge')
      await p.getByRole('tab',{name:'文档库与检索'}).click()
      await p.locator('.knowledge select[aria-label="资料空间"]').selectOption(spaces[0].id)
      await p.getByRole('button',{name:'移至回收站：'+doc.filename,exact:true}).waitFor()
      const input=p.locator('.document-search input')
      await input.fill('模拟资料');await input.press('Enter')
      await until(()=>count('/api/v1/search')===1,'search sent')
      await wait(400)
      assert.equal(count('/api/v1/search'),1,'unexpected 304 must stop')
      await p.getByRole('button',{name:'移至回收站：'+doc.filename,exact:true}).click()
      const dialog=p.getByRole('dialog',{name:'文档移至回收站'})
      await dialog.waitFor();denied=true
      try{
        await until(()=>refused>0,'space proof attempted',2200)
        assert(await dialog.isVisible());assert.equal(ops.length,0)
      }finally{pending.release()}
      await dialog.waitFor({state:'hidden',timeout:2200})
      assert.equal(await p.getByText(doc.filename,{exact:true}).count(),0)
      assert.equal(ops.length,0)
    })
  }
  for(const [width,total] of [[1440,3],[390,4],[390,305]]){
    await run('backlog-'+total,width,async({context,p,configure,go,ready,count})=>{
      await worker(context)
      await context.addInitScript(()=>{
        const save=Storage.prototype.setItem
        window.backlogWrites=[]
        Storage.prototype.setItem=function(k,v){
          if(k.startsWith('mwb.desktop-reminders.v1/'))window.backlogWrites.push(v)
          return save.call(this,k,v)
        }
      })
      const rows=Array.from({length:total},(_,i)=>due(uid(2000+i),'模拟积压提醒 '+(i+1)))
      configure(async({key,url,reply})=>{
        if(key!==rules)return false
        const skip=Number(url.searchParams.get('cursor')||0)
        await reply({...feed(rows.slice(skip,skip+100)),next_cursor:skip+100<total?String(skip+100):null})
        return true
      })
      await go();await ready();await p.locator('.due-trigger').waitFor()
      const delivered=total>3?1:total
      await until(async()=>(await shown(p)).length>=delivered,'system notification')
      assert.equal((await p.locator('.due-count').innerText()).trim(),total+' 条')
      await p.locator('.due-trigger').click()
      assert.equal(await p.locator('.due-line').count(),Math.min(12,total))
      if(total>12){
        await p.locator('.due-next').click()
        assert.equal(await p.locator('.due-line').count(),24)
      }
      const batches=await p.evaluate(()=>window.backlogWrites)
      assert.equal(batches.length,1);assert.equal(Object.keys(JSON.parse(batches[0])).length,total)
      assert(!batches[0].includes('模拟积压提醒'));assert(!batches[0].includes('个人'))
      assert.equal(count(rules),Math.ceil(total/100)*2)
      assert.deepEqual(await shown(p),rows.slice(0,delivered).map(r=>r.title))
      if(total>3)assert.deepEqual(await p.evaluate(()=>window.testWorker.bodies),['另有 '+(total-1)+' 条到点提醒，打开工作台查看。'])
    })
  }
  for(const width of [1440,390]){
    await run('rule-uncertain-readback',width,async({go,ready,p,configure,ops})=>{
      const row=due(),wrong=due(uid(791),'不应误展示的标题')
      let calls=0
      configure(async({key,reply,route})=>{
        if(key===rules){await reply(feed(calls>=3?[]:[row]));return true}
        if(key.endsWith(row.id)){
          calls++
          if(calls===1)await reply(rule(wrong))
          else if(calls===2)await reply(rule(row))
          else if(calls===3)await reply({error:'UNAVAILABLE'},503)
          else await reply({...rule(row,'COMPLETED'),row_version:2})
          return true
        }
        if(key.endsWith('/complete')){await route.abort();return true}
      })
      await go();await ready();await p.locator('.due-trigger').click();await p.locator('.due-open').click()
      const detail=p.getByRole('dialog',{name:'提醒详情',exact:true}),retry=detail.getByRole('button',{name:'重新读取状态'})
      const complete=detail.getByRole('button',{name:'完成提醒'})
      await retry.waitFor();assert.equal(await detail.getByText(wrong.title).count(),0)
      assert.equal(await complete.count(),0);assert.equal(ops.length,0)
      await retry.click();await complete.click()
      await retry.waitFor();assert.equal(await complete.count(),0);assert.equal(ops.length,1)
      assert.match(await detail.getByRole('alert').innerText(),/待核对/)
      await retry.click();await detail.getByText('已完成',{exact:true}).waitFor()
      assert.equal(await complete.count(),0);assert.equal(calls,4)
      assert.equal(ops[0].path,'/api/v1/reminders/'+row.id+'/complete')
      return 1
    })
    await run('rule-offline-local',width,async({go,ready,p,configure,context,ops})=>{
      await context.addInitScript(()=>Object.defineProperty(navigator,'onLine',{value:false,configurable:true}))
      const row=due()
      let done=false
      configure(async({key,reply})=>{
        if(key===rules){await reply(feed(done?[]:[row]));return true}
        if(key.endsWith(row.id)){await reply(done?{...rule(row,'COMPLETED'),row_version:2}:rule(row));return true}
        if(key.endsWith('/complete')){done=true;await reply({});return true}
      })
      await go();await ready();await p.locator('.due-trigger').click();await p.locator('.due-open').click()
      const detail=p.getByRole('dialog',{name:'提醒详情',exact:true})
      const complete=detail.getByRole('button',{name:'完成提醒'})
      await complete.waitFor();assert(await complete.isEnabled(),'local reminder reachable while Windows reports no internet')
      await complete.click();await detail.getByText('已完成',{exact:true}).waitFor()
      assert.equal(ops[0].path,'/api/v1/reminders/'+row.id+'/complete')
      return 1
    })
  }
  for(const width of [320,344,360,375,390,412,430,540,600,768,844,960,1024,1280,1366,1440,1600,1920])
    await run('network-outage',width,async({configure,p,go,check,shot,ready,btn,audits})=>{
      configure(async({key,route})=>{if(key!==me)return false;await route.abort();return true})
      await go();await check();await shot('connection');accessOnly(audits)
      assert((await p.locator('h1').innerText()).includes('连上'))
      configure();await btn('重新连接').click();await ready()
    },{height:width===844?390:width===320?568:width>=1024?820:844})
 }finally{await app.stop()}
 console.log(JSON.stringify({version:app.version,passed:checks.length,bad,checks,sizes,shots:captureDir&&require('node:path').basename(captureDir)}))
 if(bad.length)process.exitCode=1
}
main().catch(e=>{console.error(String(e.stack).slice(0,760));process.exitCode=1})
