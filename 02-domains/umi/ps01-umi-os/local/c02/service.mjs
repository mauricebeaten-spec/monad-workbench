import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import pg from 'pg';
import {files} from './storage.mjs';
import {registerConsole,upstream} from './console.mjs';
import {publishers} from '../../../../../01-kernel/privacy-gate/delivery.mjs';
import {flags} from './content.mjs';

const productionTargets={work:['https://work.example.invalid'],ops:['https://ops.example.invalid'],external:['https://external.example.invalid']};
const loopback=u=>u.protocol==='http:'&&u.hostname==='127.0.0.1'&&u.port!=='';
function origin(value) {
  const u=new URL(value);
  if(value!==u.origin)throw Error('ORIGIN_CONFIG');
  return u;
}
export function settings(cfg,inboxUrl,keys,withPersonal=false) {
  const publicUrl=origin(cfg.origin),auth=origin(cfg.authBase),db=new URL(inboxUrl);
  if(!loopback(auth)||!loopback(publicUrl)&&publicUrl.protocol!=='https:' ||
    !Number.isInteger(cfg.port)||cfg.port<1024||cfg.port>65535||auth.port===String(cfg.port)||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(cfg.ownerId)||!path.isAbsolute(cfg.stateDir)||!path.isAbsolute(cfg.vaultDir)||
    !['postgres:','postgresql:'].includes(db.protocol)||db.hostname!=='127.0.0.1'||
    db.username!=='umi_inbox'||db.pathname!=='/umi_core'||!db.password||db.search||db.hash)throw Error('CONSOLE_CONFIG');
  const state=path.resolve(cfg.stateDir),vault=path.resolve(cfg.vaultDir);
  const within=(parent,child)=>{const rel=path.relative(parent,child);return rel===''||!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);};
  if(within(state,vault)||within(vault,state))throw Error('ROOT_OVERLAP');
  for(const [k,v] of Object.entries(cfg.origins??{})){
    const u=origin(v);
    if(!Object.hasOwn(productionTargets,k)||!productionTargets[k].includes(v)&&!(loopback(publicUrl)&&loopback(u)) ||
      publicUrl.protocol==='https:' && publicUrl.hostname===u.hostname)throw Error('TARGET_CONFIG');
  }
  for(const [k,v] of Object.entries(cfg.policies??{})){
    if(!Object.hasOwn(publishers,k)||!v||Object.keys(v).sort().join()!=='api_budget,expected,max_age_seconds'||
      !Number.isSafeInteger(v.expected)||v.expected<1||!Number.isSafeInteger(v.api_budget)||v.api_budget<0||
      !Number.isSafeInteger(v.max_age_seconds)||v.max_age_seconds<1)throw Error('POLICY_CONFIG');
  }
  for(const [k,v] of Object.entries(keys))if(!Object.hasOwn(publishers,k)||typeof v!=='string'||!/^[a-f0-9]{64}$/i.test(v))throw Error('SIGNER_CONFIG');
  if(new Set(Object.values(keys).map(k=>k.toLowerCase())).size!==Object.keys(keys).length)throw Error('DUPLICATE_SIGNER');
  if(Object.entries(cfg.defaultFlags??{}).some(([k,v])=>!Object.hasOwn(flags,k)||typeof v!=='boolean'))throw Error('FLAG_CONFIG');
  return {...cfg,origins:cfg.origins??{},policies:{...cfg.policies,umi:{expected:withPersonal?3:2,api_budget:0,max_age_seconds:35}}};
}
export async function startConsole(config,{inboxUrl,keys={},personalUrl,localMonitor}) {
  const qaPorts=new Set(['15460','15462','15464','15466','55460']);
  const cfg=settings(config,inboxUrl,keys,Boolean(personalUrl)),store=files(cfg,qaPorts.has(new URL(inboxUrl).port));
  const pool=new pg.Pool({connectionString:inboxUrl,max:4,connectionTimeoutMillis:3500,statement_timeout:7000});
  pool.on('error',()=>console.error('UMI_INBOX_CONNECTION'));
  const app=Fastify({logger:false,bodyLimit:8192,requestTimeout:10000,trustProxy:false});
  let timer,ticking,privatePool;
  app.addHook('onClose',async()=>{clearInterval(timer);await ticking;await Promise.all([pool.end(),privatePool?.end()]);});
  try{
    const {rows:[r]}=await pool.query(`SELECT current_database() db,current_user usr,
      (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR
       EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid) OR EXISTS (SELECT FROM pg_database
        WHERE datallowconn AND datname<>current_database() AND has_database_privilege(current_user,oid,'CONNECT')) OR
       has_table_privilege('umi_core.umi_task','DELETE,TRUNCATE') OR has_column_privilege('umi_core.umi_task','deep_link','UPDATE') OR
       has_column_privilege('umi_core.umi_task','source_domain','UPDATE')
      ) unsafe,has_function_privilege('umi_core.receive_task(json)','EXECUTE') permitted FROM pg_roles r WHERE rolname=current_user`);
    if(r.db!=='umi_core'||r.usr!=='umi_inbox'||r.unsafe||!r.permitted)throw Error('INBOX_ROLE');
    await pool.query('SELECT source_domain,codename_summary,due_at,deep_link FROM umi_core.umi_task LIMIT 0');
    let c03;
    if(personalUrl){
      const {openPersonal}=await import('../c03/database.mjs');
      const {personalController}=await import('../c03/controller.mjs');
      privatePool=await openPersonal(personalUrl,inboxUrl);
      c03=personalController(privatePool,cfg,store,upstream);
    }
    const {lock,watchEnabled}=registerConsole(app,{cfg,store,pool,keys,c03,localMonitor});
    await lock(async()=>{
      const identity=store.read('owner');
      if(identity && identity!==cfg.ownerId)throw Error('OWNER_BINDING');
      if(!identity)store.save('owner',cfg.ownerId);
    });
    const measure=async()=>{
      if(!watchEnabled())return;
      const started=performance.now();
      const [db,api,personal]=await Promise.allSettled([pool.query(`SELECT md5(COALESCE(string_agg(
        source_domain||'|'||codename_summary||'|'||due_at||'|'||deep_link, E'\n' ORDER BY deep_link),'')) digest FROM umi_core.umi_task`),
        upstream(cfg,'/api/v1/health/ready'),c03?.ready()]);
      const checks=[db.status==='fulfilled'?db.value.rows[0].digest:null,api.status==='fulfilled' && api.value.status===200 && api.value.value?.status==='ok'?'ready':null];
      if(c03)checks.push(personal.status==='fulfilled'?'ready':null);
      return lock(async()=>{
        if(!watchEnabled())return;
        const old=store.read('run-umi'),valid=checks.filter(Boolean).length;
        const comparable=checks.map((v,i)=>!!v && typeof old?.checks?.[i]==='string');
        const compared=comparable.filter(Boolean).length,added=checks.filter((v,i)=>comparable[i]&&v!==old.checks[i]).length;
        const run={observed_at:new Date().toISOString(),expected:checks.length,attempted:checks.length,parsed:valid,valid,evidenced:valid,
          compared,added,http406:api.status==='fulfilled'&&api.value.status===406?1:0,repeat_runs:0,window_runs:1,
          api_cost:0,opportunities:0,converted:0};
        store.save('run-umi',{checks,run,durationMs:Math.round(performance.now()-started)});
      });
    };
    const tick=()=>{if(!ticking)ticking=measure().catch(()=>{}).finally(()=>{ticking=undefined;});};
    timer=setInterval(tick,15000);timer.unref();
    await app.listen({port:cfg.port,host:'127.0.0.1'});tick();return app;
  }catch(e){await app.close().catch(()=>{});throw e;}
}
if(import.meta.main){
  try {
    const cfg=JSON.parse(fs.readFileSync(process.env.UMI_CONFIG,'utf8'));
    const keys=Object.fromEntries(Object.keys(publishers).flatMap(k=>{
      const value=process.env['UMI_KEY_'+k.toUpperCase()];return value?[[k,value]]:[];
    }));
    const app=await startConsole(cfg,{inboxUrl:process.env.UMI_INBOX_URL,keys});
    process.once('SIGINT',()=>void app.close());process.once('SIGTERM',()=>void app.close());
  }catch{console.error('UMI_BOOT_FAILED');process.exitCode=1;}
}
