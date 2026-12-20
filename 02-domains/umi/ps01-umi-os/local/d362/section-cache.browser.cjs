// Run after the daily build. A fresh browser profile sees only an ephemeral
// loopback server with the compiled code and synthetic release identifiers.
'use strict'
const {chromium}=require('@playwright/test')
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const {once}=require('node:events')
const fs=require('node:fs'),http=require('node:http'),path=require('node:path')
const dist=path.resolve(__dirname,'../../apps/web/dist')
const sha=data=>createHash('sha256').update(data).digest('hex')
const read=name=>{
  assert.match(name,/^(?:sw\.js|index\.html|favicon\.svg|manifest\.webmanifest|assets\/[\w-]+\.(?:js|css))$/)
  const file=path.join(dist,name)
  assert.equal(fs.realpathSync.native(file),file)
  return fs.readFileSync(file,'utf8')
}
const worker=read('sw.js')
const [_,name,list]=worker.match(/^const NAME='(mwb-shell-[a-f0-9]{16})',FILES=(\[.+?\]);/)
const urls=JSON.parse(list),versions=new Set(),panes=new Set()
assert.equal(new Set(urls).size,10)
for(const u of urls){
  if(!u.startsWith('/assets/')){assert.ok(['/','/index.html','/manifest.webmanifest','/favicon.svg'].includes(u));continue}
  const [,v]=u.match(/^\/assets\/[\w-]+\.(?:css|js)\?v=([a-f0-9]{20})$/)
  if(u.startsWith('/assets/desk-sections-')){
    assert.equal(u,'/assets/desk-sections-'+v+'.js?v='+v)
    panes.add(v)
  }else{
    assert.match(u,/^\/assets\/index-[\w-]+\.(?:css|js)\?v=/)
    versions.add(v)
  }
}
assert.equal(versions.size,1)
assert.equal(panes.size,4)
const version=[...versions][0]
assert.equal(name,'mwb-shell-'+version.slice(0,16))
assert.ok(urls.includes('/assets/desk-sections-'+version+'.js?v='+version))

function release(v){
  const id='mwb-shell-'+v.slice(0,16)
  const aliases=new Map([[version,v]])
  for(const key of panes)if(key!==version)aliases.set(key,v===version?key:sha(v+key).slice(0,20))
  assert.equal(new Set(aliases.values()).size,4)
  const replace=text=>{
    for(const [from,to] of aliases)text=text.replaceAll(from,to)
    return text.replaceAll(name,id)
  }
  const assets=new Map(),hashes={}
  for(const key of [...urls,'/sw.js']){
    const n=key==='/'?'index.html':key.slice(1).split('?')[0]
    const body=Buffer.from(replace(read(n)))
    const type={'.js':'text/javascript','.css':'text/css','.webmanifest':'application/manifest+json',
      '.svg':'image/svg+xml','.html':'text/html;charset=utf-8'}[path.extname(n)]
    assets.set(replace(key),{body,type})
    if(key!=='/sw.js')hashes[replace(key)]=sha(body)
  }
  // Keep the HTML integrity attributes valid in synthetic releases too.
  for(const key of ['/','/index.html']){
    const page=assets.get(key)
    let count=0
    page.body=Buffer.from(page.body.toString().replace(/((?:src|href)="(\/assets\/[^"]+)" integrity=")([^"]+)"/g,(_,prefix,url,value)=>{
      const expected='sha256-'+createHash('sha256').update(assets.get(url).body).digest('base64')
      if(v===version)assert.equal(value,expected)
      count++
      return prefix+expected+'"'
    }))
    assert.equal(count,2)
    hashes[key]=sha(page.body)
  }
  const record=assets.get('/sw.js')
  const checks={}
  for(const [key,item] of assets)if(key!=='/sw.js')
    checks[key.split('?')[0]]='sha256-'+createHash('sha256').update(item.body).digest('base64')
  const text=record.body.toString()
  if(v===version)assert.deepEqual(JSON.parse(text.match(/^const INTEGRITY=(\{.*\});$/m)[1]),checks)
  else record.body=Buffer.from(text.replace(/^const INTEGRITY=.*;$/m,'const INTEGRITY='+JSON.stringify(checks)+';'))
  return {id,assets,hashes,code:Object.fromEntries(Object.entries(hashes).filter(([u])=>u.startsWith('/assets/')))}
}

async function main(){
  const a=release(version),b=release(sha('alternate').slice(0,20)),c=release(sha('third').slice(0,20))
  let active=a,broken=false,brokenFile='',offline=null,host,browser
  let blocked=0
  const outside=[],errors=[],leaks=[]
  const server=http.createServer((q,r)=>{
    const refuse=()=>{r.writeHead(503,{'cache-control':'no-store','content-type':'text/plain'});r.end('offline')}
    if(q.headers.host!==host||q.method!=='GET')return refuse()
    if(offline){
      // A rejected install can still have in-flight requests for its own URLs.
      // Tag every synthetic read so it cannot be confused with the failed
      // install's late requests for the same / or /index.html. Refuse both.
      if(q.headers['x-offline-probe']==='1')leaks.push(q.url)
      return refuse()
    }
    if(q.url==='/projects'){r.writeHead(403,{'cache-control':'no-store'});r.end('forbidden');return}
    if(q.url==='/api/v1/me'||q.url==='/api/runtime-status'){r.writeHead(401);r.end('{}');return}
    if(q.url==='/probe'){
      r.writeHead(200,{'content-type':'text/html','cache-control':'no-store'})
      r.end('<!doctype html><link rel="icon" href="data:,"><title>Release cycle</title>');return
    }
    const module=q.url===brokenFile
    const wrongPage=broken==='mixed'&&q.url==='/index.html'
    if(broken==='missing'&&module){blocked++;return refuse()}
    if(wrongPage||broken==='corrupt'&&module)blocked++
    const file=(wrongPage?a:active).assets.get(q.url==='/today'?'/index.html':q.url)
    if(!file)return refuse()
    r.writeHead(200,{'content-type':file.type,'x-content-type-options':'nosniff','cache-control':'no-store'})
    r.end(broken==='corrupt'&&module?Buffer.concat([file.body,Buffer.from('!')]):file.body)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
    host='127.0.0.1:'+server.address().port
    const origin='http://'+host
    browser=await chromium.launch({channel:'msedge',headless:true,args:['--disable-background-networking',
      '--disable-sync','--disable-quic','--proxy-server=http://127.0.0.1:0','--proxy-bypass-list=<-loopback>;'+host]})
    const ctx=await browser.newContext({acceptDownloads:false}),page=await ctx.newPage()
    ctx.on('request',q=>{if(new URL(q.url()).origin!==origin)outside.push('other origin')})
    page.on('pageerror',()=>errors.push('uncaught page error'))
    page.setDefaultTimeout(8000)
    await page.goto(origin+'/probe')
    await page.evaluate(async()=>{
      await caches.open('unrelated')
      await caches.open('mwb-shell-not-a-release')
      await navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'})
    })
    const sync=async (unit,previous)=>{
      const want={[unit.id]:Object.keys(unit.hashes).sort()}
      if(previous)want[previous.id]=Object.keys(previous.code).sort()
      const until=Date.now()+9000
      while(!await page.evaluate(async wanted=>{
        if(navigator.serviceWorker.controller?.state!=='activated')return false
        const names=await caches.keys()
        if(!names.includes('unrelated')||!names.includes('mwb-shell-not-a-release'))return false
        const shells=names.filter(k=>/^mwb-shell-[a-f0-9]{16}$/.test(k))
        if(shells.length!==Object.keys(wanted).length)return false
        for(const k of shells){
          if(!wanted[k])return false
          const records=await (await caches.open(k)).keys()
          const keys=records.map(r=>new URL(r.url)).map(u=>u.pathname+u.search).sort()
          if(JSON.stringify(keys)!==JSON.stringify(wanted[k]))return false
        }
        return true
      },want)){
        if(Date.now()>until)throw Error('cache activation not complete '+JSON.stringify(await page.evaluate(async()=>[navigator.serviceWorker.controller?.state,await caches.keys()])))
        await page.waitForTimeout(55)
      }
    }
    const verify=async (unit,previous)=>{
      const expected={...unit.hashes,...previous?.code}
      offline=new Set(Object.keys(expected))
      try{
        await ctx.setOffline(true)
        assert.ok(offline.size>=10)
        const observed=await page.evaluate(async keys=>{
          const result={}
          for(const key of keys){
            const r=await fetch(key,{headers:{'X-Offline-Probe':'1'}}).catch(()=>{throw Error('missing offline '+key)})
            if(!r.ok)throw Error('shell resource missing')
            const bytes=await crypto.subtle.digest('SHA-256',await r.arrayBuffer())
            result[key]=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
          }
          for(const key of ['/api','/api/v1/me','/native-authorize','/today?ticket=synthetic','/assets/other.js?v=12345678901234567890']){
            if(await fetch(key).then(r=>r.ok,()=>false))throw Error('unexpected cached data')
          }
          return result
        },Object.keys(expected))
        assert.deepEqual(observed,expected)
      }finally{await ctx.setOffline(false);offline=null}
    }
    const step=async (unit,previous)=>{
      active=unit
      if(previous)await page.evaluate(async()=>{const reg=await navigator.serviceWorker.ready;await reg.update()})
      await sync(unit,previous)
      await verify(unit,previous)
    }
    async function navigateInstalled(){
      const tab=await ctx.newPage()
      try{
        // Navigate through the controlling worker, including an online server
        // already serving the rejected release. A plain fetch is insufficient.
        const r=await tab.goto(origin+'/today',{waitUntil:'domcontentloaded'})
        assert.equal(r.status(),200)
        assert.equal(sha(await r.body()),a.hashes['/index.html'],'unverified navigation')
        assert.equal(tab.url(),origin+'/today')
        assert.equal((await tab.goto(origin+'/projects')).status(),403)
        assert.equal((await tab.goto(origin+'/today?ticket=synthetic')).status(),503)
        assert.equal((await tab.goto(origin+'/native-authorize')).status(),503)
      }finally{await tab.close()}
    }
    await step(a)
    // Do not drop a working shell when the new section cannot be installed.
    const optional=Object.keys(b.code).filter(u=>u.startsWith('/assets/desk-sections-'))
    assert.equal(optional.length,4)
    const faults=[['mixed',''],...optional.flatMap(file=>[['missing',file],['corrupt',file]])]
    for(const [mode,file] of faults){
      brokenFile=file
      const prior=blocked
      broken=mode;active=mode==='mixed'?c:b
      await page.evaluate(async()=>{
        const reg=await navigator.serviceWorker.ready
        const failed=new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(Error('missing failed worker')),7000)
          reg.addEventListener('updatefound',()=>{
            const w=reg.installing
            w.addEventListener('statechange',()=>{
              if(w.state==='redundant'){clearTimeout(timer);resolve()}
            })
          },{once:true})
        })
        await reg.update().catch(()=>{})
        await failed
      })
      assert.ok(blocked>prior,mode)
      await navigateInstalled()
      await sync(a)
      await verify(a)
    }
    broken=false
    await step(b,a)
    await step(c,b)
    await step(b,c)
    await step(a,b)
    assert.deepEqual([outside,errors,leaks],[[],[],[]])
    console.log(JSON.stringify({browser:browser.version(),installs:5,failedUpdatesRecovered:faults.length,
      shell:Object.keys(a.hashes).length,precedingCode:Object.keys(a.code).length,external:outside.length}))
    await ctx.close()
  }finally{
    if(browser)await browser.close()
    server.closeAllConnections()
    server.close()
  }
}
main().catch(e=>{console.error(e.message.slice(0,380));process.exitCode=1})
