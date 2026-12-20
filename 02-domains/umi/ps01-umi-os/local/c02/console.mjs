import {timingSafeEqual} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {registerAi} from '../c06/ai-routes.mjs';
import {ageWatches,watchCounts} from '../../apps/web/src/umi-watch-status.ts';
import {briefProjection} from '../c06/brief.mjs';
import {registerVault} from '../c06/vault-routes.mjs';
import {registerLoops} from '../c06/semantic-loops.mjs';
import {registerContinuity} from '../c063/continuity.mjs';
import http from 'node:http';
import {isDeepStrictEqual} from 'node:util';
import {deliveredTask,publisherFor,fingerprint,verifyDelivery,publishers} from '../../../../../01-kernel/privacy-gate/delivery.mjs';
import {flatJSON,exportTask} from '../../../../../01-kernel/privacy-gate/gate.mjs';
import {receipt,fleet} from '../../../../../01-kernel/silent-watchdog/fleet.mjs';
import {day,exact,pick,personas,initial,flags,makeDecision,reviewRecord,brief,dailyCounts,outcomes,scenarios} from './content.mjs';

const deny=(status=400,code='INVALID_INPUT')=>{const e=Error(code);e.statusCode=status;throw e;};
const safeEqual=(a,b)=>typeof a==='string' && typeof b==='string' && a.length<1024 &&
  Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
const payload=req=>{try{return flatJSON(new TextDecoder('utf-8',{fatal:true}).decode(req.body));}catch{deny();}};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const isoDay=t=>day(Date.parse(t));

// Talk only to three established read endpoints and the health endpoint. Never
// forward arbitrary browser URLs, request bodies, proxy headers or redirects.
export function upstream(cfg,route,cookie='') {
  if(!['/api/v1/me','/api/v1/csrf','/api/v1/daily-today','/api/v1/health/ready','/api/v1/workspaces'].includes(route)&&
    !/^\/api\/v1\/actions\?kind=(?:PROJECT&space=[0-9a-f-]{36}|TASK)&limit=50(?:&cursor=[A-Za-z0-9_-]{1,1600})?$/.test(route))throw Error('UPSTREAM_PATH');
  return new Promise((resolve,reject)=>{
    const req=http.get(new URL(route,cfg.authBase),{signal:AbortSignal.timeout(4500),
      headers:{host:new URL(cfg.origin).host,accept:'application/json',cookie}},res=>{
      let size=0;const parts=[];
      res.on('error',reject);
      res.on('data',chunk=>{size+=chunk.length;if(size>2000000)res.destroy(Error('UPSTREAM_SIZE'));else parts.push(chunk);});
      res.on('end',()=>{try{resolve({status:res.statusCode,value:JSON.parse(Buffer.concat(parts).toString())});}catch{reject(Error('UPSTREAM_FORMAT'));}});
    });req.on('error',reject);
  });
}
export function registerConsole(app,{cfg,store,pool,keys,c03,localMonitor,readUpstream=upstream}) {
  const defaults={...initial,flags:{...flags,...cfg.defaultFlags}};
  const prefs=()=>store.read('preferences',structuredClone(defaults));
  const feature=k=>{if(!prefs().flags[k]) deny(403,'FEATURE_OFF');};
  const lock=async fn=>{
    const c=await pool.connect();
    let discard=false;
    try {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(80602,1)');
      const result=await fn(c);await c.query('COMMIT');return result;
    } catch(e) {
      // An interrupted rollback leaves the session unsafe for the next reader.
      try{await c.query('ROLLBACK');}catch{discard=true;}
      throw e;
    } finally { c.release(discard); }
  };
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json',{parseAs:'buffer',bodyLimit:8192},(_,body,done)=>done(null,body));
  app.addHook('onRequest',async(req,reply)=>{
    reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer').header('X-Content-Type-Options','nosniff');
    if(req.url.includes('?')) deny();
    if(req.method==='POST' && !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']??'')) deny(415);
  });
  app.setErrorHandler((err,req,reply)=>{
    const inputErrors=['INPUT','PRIVACY_BLOCKED','SOURCE_SCOPE','INVALID_RECEIPT'];
    const status=err.message==='VAULT_CONFLICT'?409:err.statusCode??err.status??(inputErrors.includes(err.message)?400:503);
    const code=['UNAUTHENTICATED','OWNER_ONLY','CSRF','FEATURE_OFF','NO_TARGET','STALE_DELIVERY','PREVIEW_CHANGED','REVIEW_CLOSED','VAULT_CONFLICT','AUTH_REQUIRED','SOURCE_NOT_CONFIGURED',
      'PRIVACY_BLOCKED','VERSION_CONFLICT','ID_CONFLICT','BUDGET_EXCEEDED','BUDGET_UNKNOWN','DIALOGUE_COMPLETE','PROJECTS_UNAVAILABLE','LEDGER_SOURCE','ALIAS_IN_USE','PREVIEW_STALE','USE_C03_LEDGER','NOT_FOUND','RECORD_NOT_FOUND'].includes(err.message)?err.message:
      status>=500?'SERVICE_UNAVAILABLE':'REJECTED';
    reply.code(status).send({error:code});
  });
  app.get('/api/umi/ready',async()=>{
    await pool.query('SELECT deep_link FROM umi_core.umi_task LIMIT 0');
    if(c03)await c03.ready();
    return {status:'ok',release:localMonitor?'C04':c03?'C03':'C02'};
  });
  async function acceptDelivery(source,kind,req,reply){
    const stamp=req.headers['x-umi-at'];
    if(!Object.hasOwn(publishers,source)||!['tasks','runs'].includes(kind)) deny(404);
    try { verifyDelivery(keys,source,kind,stamp,req.headers['x-umi-signature'],req.body); } catch { deny(401,'AUTH_REQUIRED'); }
    let raw;
    try { raw=new TextDecoder('utf-8',{fatal:true}).decode(req.body); } catch {deny();}
    const task=kind==='tasks'?deliveredTask(raw,source):null;
    const run=kind==='runs'?receipt(raw):null;
    const key=task?'task-'+fingerprint(task.deep_link):'run-'+source;
    await lock(async c=>{
      feature(task?'inbox':'watchdog');
      if(task&&!cfg.origins[source] || run&&!cfg.policies[source]&&!(localMonitor&&Object.hasOwn(cfg.origins,source))) deny(409,'SOURCE_NOT_CONFIGURED');
      const previous=store.read(key),hash=fingerprint(req.body),ms=Number(stamp);
      if(previous && (ms<previous.ms || ms===previous.ms && hash!==previous.hash ||
        task && previous.source && previous.source!==source ||
        run && (Date.parse(previous.run.observed_at)>Date.parse(run.observed_at) ||
          Date.parse(previous.run.observed_at)===Date.parse(run.observed_at) && !isDeepStrictEqual(previous.run,run)))) deny(409,'STALE_DELIVERY');
      if(task){
        const prior=(await c.query('SELECT codename_summary,source_domain,due_at,deep_link FROM umi_core.umi_task WHERE deep_link=$1',[task.deep_link])).rows[0];
        if(prior && publisherFor(exportTask(prior))!==source) deny(409,'STALE_DELIVERY');
        // Persist the watermark first. A retry with identical signed bytes can
        // finish a DB commit interrupted by a crash, but an older delivery cannot win.
        store.save(key,{ms,hash,source});
        await c.query('SELECT umi_core.receive_task($1::json)',[JSON.stringify(task)]);
      }else if(!previous || previous.hash!==hash || previous.ms!==ms) store.save(key,{ms,hash,run});
    });
    return reply.code(200).send(localMonitor?{accepted:true,received_at:new Date().toISOString()}:{accepted:true});
  }
  app.post('/api/umi/incoming/:source/:kind',(req,reply)=>acceptDelivery(req.params.source,req.params.kind,req,reply));
  if(localMonitor)app.post('/api/umi/inbox',(req,reply)=>{
    const sources=Object.keys(cfg.origins),claim=req.headers['x-umi-source'];
    const source=claim??sources.find(id=>{
      try{verifyDelivery(keys,id,'tasks',req.headers['x-umi-at'],req.headers['x-umi-signature'],req.body);return true;}catch{return false;}
    });
    if(!sources.includes(source))deny(401,'AUTH_REQUIRED');
    return acceptDelivery(source,'tasks',req,reply);
  });
  function watched() {
    const runs={};
    const self=store.read('run-umi');
    runs.umi=self?.run;
    for(const key of Object.keys(publishers))runs[key]=store.read('run-'+key)?.run;
    const legacy=fleet(cfg.policies,runs);
    if(!localMonitor)return legacy;
    return localMonitor.report({...legacy[0],durationMs:self?.durationMs??null,evidence:self?'本机实际核查':null},runs,cfg.policies);
  }
  function publicDecision(d) {
    const latest=d.reviews.at(-1);
    return {id:d.id,name:d.name,label:d.label,due:d.due,result:latest?.result??null,body:d.body,reviewPath:latest?.name??null};
  }
  async function listTasks(c){
    const {rows}=await c.query('SELECT source_domain,codename_summary,due_at,deep_link FROM umi_core.umi_task ORDER BY due_at,deep_link');
    return rows.map(task=>exportTask(task));
  }
  async function resolveTask(c,domain,id){
    feature('inbox');
    if(!['work','external'].includes(domain)||!uuid.test(id))deny(404);
    const link='/internal/'+domain+'/tasks/'+id;
    const {rows}=await c.query('SELECT source_domain,codename_summary,due_at,deep_link FROM umi_core.umi_task WHERE deep_link=$1',[link]);
    if(!rows.length)deny(404);
    const task=exportTask(rows[0]),station=publisherFor(task),target=cfg.origins[station];
    if(!target)deny(409,'NO_TARGET');
    return {station,url:new URL(task.deep_link,target).href};
  }
  // A response can wait for COMMIT and private aggregation after it reads a probe.
  // Keep the monotonic clock local. Only elapsed durations leave the process.
  const sampled=Symbol('watch start');
  function chargeWatchTime(state,requestStart){
    const now=performance.now();
    state.watches=ageWatches(state.watches,now-state[sampled]);
    state[sampled]=now;
    if(requestStart!=null)state.watchServerMs=Math.floor(now-requestStart);
    return state;
  }
  function watchContext(watches,enabled){
    const health=enabled?watchCounts(watches):null;
    return {trouble:health?health['质量下降']+health['任务失效']:null,
      pending:health?.['待核']??null,disconnected:health?.['未连接']??null};
  }
  function makeBriefs(date,counts,context){
    return Object.fromEntries(['morning','evening'].map(k=>[k,brief(k,date,counts?.date===date?counts:null,context)]));
  }
  async function snapshot(c,counts) {
    const p=prefs(),date=day();
    const tasks=p.flags.inbox?await listTasks(c):[];
    const decisions=p.flags.redTeam?store.decisions().map(publicDecision).sort((a,b)=>a.due.localeCompare(b.due)||a.id.localeCompare(b.id)):[];
    const at=performance.now(),watches=p.flags.watchdog?watched():[];
    const context={due:p.flags.inbox?tasks.filter(t=>isoDay(t.due_at)<=date).length:null,
      reviews:p.flags.redTeam?decisions.filter(d=>d.due<=date&&(!d.result||d.result==='pending')).length:null,
      ...watchContext(watches,p.flags.watchdog)};
    const briefs=p.flags.brief?makeBriefs(date,counts,context):{};
    return {date,settings:p,personas,scenarios:Object.fromEntries(Object.entries(scenarios).map(([k,[v]])=>[k,v])),
      outcomes,context,tasks,watches,decisions,briefs,[sampled]:at};
  }
  async function personal(req) {
    try {const r=await readUpstream(cfg,'/api/v1/daily-today',req.headers.cookie);return r.status===200?dailyCounts(r.value):null;}
    catch {return null;}
  }
  async function dashboard(req,counts,requestStart=performance.now()) {
    if(localMonitor&&prefs().flags.watchdog)await localMonitor.refresh();
    const s=await lock(c=>snapshot(c,counts));
    if(c03){
      s.c03=await c03.home(req.headers.cookie,s,counts);
      s.context.reviews=s.settings.flags.redTeam?s.c03.due.length:null;
    }
    chargeWatchTime(s,requestStart);
    Object.assign(s.context,watchContext(s.watches,s.settings.flags.watchdog));
    if(s.settings.flags.brief)s.briefs=makeBriefs(s.date,counts,s.context);
    return s;
  }
  app.register(async owner=>{
    owner.addHook('onRequest',async req=>{
      if(req.headers.host!==new URL(cfg.origin).host || req.headers.origin&&req.headers.origin!==cfg.origin ||
        ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) deny(403,'CSRF');
      if(!req.headers.cookie) deny(401,'UNAUTHENTICATED');
      const info=await readUpstream(cfg,'/api/v1/me',req.headers.cookie);
      if(info.status!==200) deny(info.status>=500?503:401,'UNAUTHENTICATED');
      if(typeof cfg.ownerId!=='string'||!cfg.ownerId.trim()||info.value?.id!==cfg.ownerId) deny(403,'OWNER_ONLY');
      const expected=req.headers['x-mwb-expected-actor'];
      if(expected!==undefined&&expected!==info.value.id) deny(403,'OWNER_ONLY');
      if(req.method==='POST'){
        if(req.headers.origin!==cfg.origin) deny(403,'CSRF');
        const csrf=await readUpstream(cfg,'/api/v1/csrf',req.headers.cookie);
        if(csrf.status!==200||!csrf.value?.token||!safeEqual(csrf.value.token,req.headers['x-csrf-token'])) deny(403,'CSRF');
      }
    });
    if(c03)registerContinuity(owner,{cfg,store,c03,list:()=>lock(listTasks),
      read:(route,cookie)=>readUpstream(cfg,route,cookie),empty:req=>exact(payload(req),[])});
    // Command search needs the current switches and validated inbox links only.
    // Keep the preference check and the task read under the same lock as settings.
    owner.get('/api/umi/commands',()=>lock(async c=>{
      const {personas,redTeam,inbox}=prefs().flags;
      if([personas,redTeam,inbox].some(value=>typeof value!=='boolean'))deny(503);
      return {flags:{personas,redTeam,inbox},tasks:inbox?await listTasks(c):[]};
    }));
    owner.get('/api/umi/state',async req=>{
      const started=performance.now();
      const counts=prefs().flags.brief?await personal(req):null;
      return dashboard(req,counts,started);
    });
    if(c03&&localMonitor&&cfg.origin==='http://127.0.0.1:4349'){
      registerVault(owner,store);
      registerLoops(owner,{enabled:()=>prefs().flags.redTeam,
        decision:(req,id)=>c03.decisionForReview(req.headers.cookie,id),
        saveReview:(req,review)=>c03.saveDeviation(req.headers.cookie,review),
        defaultWorkspace:async req=>{
          const spaces=await readUpstream(cfg,'/api/v1/workspaces',req.headers.cookie);
          const list=spaces.status===200&&Array.isArray(spaces.value)?spaces.value:[];
          const chosen=list.find(s=>s.type==='NOTES')??list.find(s=>s.type==='WORK')??list[0];
          return chosen?chosen.id:null;
        }});
      registerAi(owner,{prefs,briefContext:async req=>{
        if(prefs().flags.watchdog)await localMonitor.refresh();
        const counts=await personal(req),state=await lock(c=>snapshot(c,counts));
        const details=await c03.brief(req.headers.cookie,state.settings.flags);
        if(!isDeepStrictEqual(prefs().flags,state.settings.flags))deny(409,'PREVIEW_CHANGED');
        return briefProjection(chargeWatchTime(state),counts,details);
      }});
    }
    owner.get('/api/umi/tasks',()=>lock(async c=>{
      const {flags,low}=prefs();
      return {enabled:flags.inbox,low,date:day(),tasks:flags.inbox?await listTasks(c):[]};
    }));
    const stationEntry=async req=>{
      const entry=await localMonitor?.probeEntry(req.params.id);
      if(!entry)deny(404);
      return entry;
    };
    const taskEntry=async req=>{
      const {domain,id}=req.params,task=await lock(c=>resolveTask(c,domain,id));
      const entry=await localMonitor?.probeEntry(task.station);
      if(!entry||new URL(entry.url).origin!==new URL(task.url).origin)deny(409,'NO_TARGET');
      return {...entry,url:task.url};
    };
    for(const [route,lookup] of [['stations/:id',stationEntry],['task-source/:domain/:id',taskEntry]]){
      owner.get('/api/umi/'+route,lookup);
      if(cfg.desktopLauncher)owner.post('/api/umi/desktop/'+route,async req=>{
        exact(payload(req),[]);
        const entry=await lookup(req);
        if(!['online','auth'].includes(entry.availability)||!['2','4','5'].includes(entry.key))deny(409,'NO_TARGET');
        try{
          await promisify(execFile)(cfg.desktopLauncher,['--backlink',entry.key,entry.url],{windowsHide:true,timeout:185000,maxBuffer:8192});
        }catch{deny(503,'DESKTOP_HANDOFF_FAILED');}
        return {opened:true};
      });
    }
    if(c03)owner.post('/api/umi/c03/:action',{bodyLimit:32768},async req=>{
      const {decodePrivate}=await import('../c03/controller.mjs');
      const input=decodePrivate(req.body,false,['capture.save','capture.preview'].includes(req.params.action)?32768:8192);
      return lock(()=>c03.action(req.params.action,input,req.headers.cookie,prefs().flags));
    });
    owner.get('/api/umi/watch',async()=>{
      const started=performance.now();
      if(localMonitor&&prefs().flags.watchdog)await localMonitor.refresh();
      const report=await lock(async()=>{
        const enabled=prefs().flags.watchdog;
        return {enabled,[sampled]:performance.now(),watches:enabled?watched():[]};
      });
      return chargeWatchTime(report,started);
    });
    owner.post('/api/umi/settings',async req=>{
      const b=payload(req);exact(b,['key','value']);
      return lock(async()=>{
        const p=prefs(),{key,value}=b;
        if(key==='persona'){feature('personas');pick(personas,value);if(value==='red')feature('redTeam');p.persona=value;}
        else if(typeof value==='boolean'&&key==='low') p.low=value;
        else if(typeof value==='boolean'&&typeof key==='string'&&Object.hasOwn(flags,key)){
          p.flags={...p.flags,[key]:value};
          if(!value && (key==='personas'||key==='redTeam'&&p.persona==='red')) p.persona='steward';
        }else deny();
        store.save('preferences',p);return p;
      });
    });
    owner.get('/api/umi/open/:domain/:id',async(req,reply)=>{
      const {domain,id}=req.params;
      const task=await lock(c=>resolveTask(c,domain,id));
      return reply.redirect(task.url,303);
    });
    owner.post('/api/umi/decision/preview',async req=>{feature('redTeam');return makeDecision(payload(req));});
    owner.post('/api/umi/decision/archive',async req=>{
      if(c03)deny(409,'USE_C03_LEDGER');
      const {preview,...data}=payload(req);
      return lock(async()=>{
        feature('redTeam');const d=makeDecision(data);
        if(preview!==d.id) deny(409,'PREVIEW_CHANGED');
        const saved=store.archive('decision',d.name,d.body);
        if(!store.read('decision-'+d.id))store.save('decision-'+d.id,{...d,reviews:[]});
        return {path:saved,id:d.id};
      });
    });
    owner.post('/api/umi/decision/review',async req=>{
      if(c03)deny(409,'USE_C03_LEDGER');
      const b=payload(req);exact(b,['id','result']);if(!/^[a-f0-9]{24}$/.test(b.id))deny();
      return lock(async()=>{
        feature('redTeam');const d=store.read('decision-'+b.id);if(!d)deny(404);
        const date=day(),last=d.reviews.at(-1),r=reviewRecord(d,b.result,date);
        if(last && last.result!=='pending' && last.result!==b.result)deny(409,'REVIEW_CLOSED');
        if(last?.result===b.result && (last.date===date||last.result!=='pending'))return {path:store.archive('decision',last.name,reviewRecord(d,last.result,last.date).body)};
        const saved=store.archive('decision',r.name,r.body);
        d.reviews.push({date,result:b.result,name:r.name});store.save('decision-'+b.id,d);
        return {path:saved};
      });
    });
    owner.post('/api/umi/brief/export',async req=>{
      feature('brief');
      const b=payload(req);exact(b,['period','preview']);
      if(!['morning','evening'].includes(b.period))deny();
      const counts=await personal(req);
      if(c03){
        const s=await dashboard(req,counts);
        return lock(async()=>{
          feature('brief');
          if(!isDeepStrictEqual(prefs().flags,s.settings.flags))deny(409,'PREVIEW_CHANGED');
          const {watches}=chargeWatchTime(s);
          const context={...s.context,...watchContext(watches,s.settings.flags.watchdog)};
          const record=s.briefs[b.period]&&makeBriefs(s.date,counts,context)[b.period];
          if(!record||b.preview!==record.name)deny(409,'PREVIEW_CHANGED');
          return {path:store.archive('brief',record.name,record.body)};
        });
      }
      return lock(async c=>{
        feature('brief');const s=await snapshot(c,counts),record=s.briefs[b.period];
        if(b.preview!==record.name)deny(409,'PREVIEW_CHANGED');
        return {path:store.archive('brief',record.name,record.body)};
      });
    });
  });
  return {lock,watchEnabled:()=>prefs().flags.watchdog};
}
