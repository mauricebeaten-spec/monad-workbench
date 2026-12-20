import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {fork} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createRequire} from 'node:module';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {once} from 'node:events';
import pg from 'pg';
import {hashPassword} from 'better-auth/crypto';
import {createApp} from '../../apps/api/src/app.ts';
import {requirePhysicalPgBoundary} from '../../packages/domain/pg-admission.ts';
import {mergeLegacy,lookupLegacy,frozenImageSnapshot} from './legacy-merge.mjs';
import {importWechatState,parseWechatAccounts,readState} from '../../packages/domain/reminders.ts';
import {startOutbound} from './outbound-guest.mjs';
import {parseLegacyJSON,wechatConfigDigest} from './legacy-contract.mjs';

const sha=v=>createHash('sha256').update(v).digest('hex');
const instanceId='f7fa9e7e-2b73-464a-981e-985c6aa4c3ed'; // Fixed in the D362 physical journal format.
const origin='http://127.0.0.1:4349';
const roles=['mwb_e2e_app','mwb_e2e_worker'];
const passwords=roles.map(()=>randomBytes(32).toString('hex'));
const login={email:'owner@umi.test',password:randomBytes(32).toString('hex')};
const sys={host:'/c02/pgtemp',port:55455,user:'umi',connectionTimeoutMillis:5000};
const marker='c02-workbench-v1';
const migrations=fs.readdirSync('db/migrations').filter(x=>/^\d{3}_[a-z0-9_]+\.sql$/.test(x)).sort();
const digest='9da538ff71ae59cc050d5129bcdfe68db33715493d79807a7beed216f30b4bde';
const sql=migrations.map(name=>[name,fs.readFileSync(path.join('db/migrations',name))]);
const ledgerHash=rows=>sha(rows.map(row=>row.name+'\t'+row.sha256+'\n').join(''));
const expected=sql.map(([name,bytes])=>({name,sha256:sha(bytes)}));
if(expected.length!==52||ledgerHash(expected)!==digest)throw Error('C02_SOURCE_MIGRATIONS');
requirePhysicalPgBoundary();

async function provision(){
  const admin=new pg.Client({...sys,database:'postgres'});
  try{
    await admin.connect();
    const {rows:[state]}=await admin.query("SELECT current_setting('data_directory') dir,current_user usr,current_setting('server_version_num')::int version");
    if(state.dir!=='/c02/pgdata'||state.usr!=='umi'||Math.floor(state.version/10000)!==17)throw Error('C02_DATABASE_IDENTITY');
    const existing=await admin.query("SELECT 1 FROM pg_database WHERE datname='mwb_e2e'");
    if(!existing.rowCount){
      await admin.query('BEGIN');
      const known=new Set((await admin.query('SELECT rolname FROM pg_roles')).rows.map(row=>row.rolname));
      for(const group of ['mwb_migrator','mwb_app','mwb_worker'])if(!known.has(group))await admin.query('CREATE ROLE '+group+' NOLOGIN NOSUPERUSER NOBYPASSRLS');
      for(const [i,role] of roles.entries())if(!known.has(role))await admin.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS IN ROLE '+(i?'mwb_worker':'mwb_app'));
      await admin.query('COMMIT');
      await admin.query('CREATE DATABASE mwb_e2e OWNER mwb_migrator');
    }
    await admin.query('REVOKE CONNECT ON DATABASE mwb_e2e,postgres,template1 FROM PUBLIC');
    await admin.query('GRANT CONNECT ON DATABASE mwb_e2e TO mwb_e2e_app,mwb_e2e_worker');
    for(const [i,role] of roles.entries())await admin.query("ALTER ROLE "+role+" PASSWORD '"+passwords[i]+"'");
    await admin.query('ALTER ROLE mwb_e2e_app SET default_transaction_read_only=on');
  }finally{await admin.end();}
  const db=new pg.Client({...sys,database:'mwb_e2e'});
  try{
    await db.connect();
    const fresh=!(await db.query("SELECT to_regclass('public.mwb_migrations') existing")).rows[0].existing;
    await db.query('BEGIN');
    if(fresh){
      await db.query('SET LOCAL ROLE mwb_migrator');
      await db.query('CREATE TABLE public.mwb_migrations(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
      for(const [name,bytes] of sql){
        await db.query(/^065_/.test(name)?'RESET ROLE':'SET LOCAL ROLE mwb_migrator');
        try{await db.query(bytes.toString());}catch(error){throw Error('C02_MIGRATION_'+name.slice(0,3)+'_'+error.code);}
        await db.query('INSERT INTO public.mwb_migrations(name,sha256) VALUES($1,$2)',[name,sha(bytes)]);
      }
      // These two published enhancements have their own BEGIN/COMMIT wrappers.
      // Enclose their verified statements in the same initialization transaction.
      await db.query('SET LOCAL ROLE mwb_migrator');
      for(const [file,pin] of [
        ['handoff-access.sql','0e3a6e30ae04aa08a11bf1c2da063b9c601bf5c3983b6365189ef8557de81e69'],
        ['trash-document-restore-proof.sql','aab9d91a7ae13db3960008e8ebb5d5809be20dfb51471e363dfc162d4a2858c2'],
      ]){
        const bytes=fs.readFileSync('local/d362/'+file);
        if(sha(bytes)!==pin)throw Error('C02_ADDITIONAL_SQL_CHANGED');
        const body=bytes.toString().replace(/^BEGIN;\r?$/m,'').replace(/^COMMIT;\s*$/m,'').replaceAll('__APP_ROLE__','"mwb_e2e_app"');
        await db.query(body);
      }
      await db.query('RESET ROLE');
      await db.query('CREATE TABLE public.mwb_instance(instance_id uuid NOT NULL,purpose text NOT NULL)');
      await db.query("INSERT INTO public.mwb_instance VALUES($1,'automation')",[instanceId]);
      await db.query('GRANT SELECT ON public.mwb_instance TO mwb_app,mwb_worker');
      await db.query('CREATE TABLE public.c02_shadow_identity(contract text PRIMARY KEY,owner_id uuid NOT NULL)');
      const owner=randomUUID();
      const ownerName=process.env.UMI_OWNER_NAME?.trim()||'Alex';
      await db.query('INSERT INTO public.c02_shadow_identity VALUES($1,$2)',[marker,owner]);
      const anchor=path.join('/c02/store/runtime','p01-'+instanceId.replaceAll('-','')+'.genesis');
      const genesis=fs.existsSync(anchor)?JSON.parse(fs.readFileSync(anchor,'utf8')):{id:randomUUID(),seq:0,hash:'GENESIS'};
      if(genesis.seq!==0||genesis.hash!=='GENESIS')throw Error('C02_GENESIS');
      if(!fs.existsSync(anchor))fs.writeFileSync(anchor,JSON.stringify(genesis),{mode:0o600,flag:'wx'});
      await db.query('INSERT INTO public.mwb_purge_anchor(singleton,journal_id,journal_seq) VALUES(true,$1,0)',[genesis.id]);
      await db.query('INSERT INTO authn."user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)',[owner,ownerName,login.email]);
      await db.query("INSERT INTO authn.preferences(user_id,timezone,timezone_confirmed) VALUES($1,'Asia/Shanghai',true)",[owner]);
      await db.query("INSERT INTO authn.bootstrap(singleton,token_hash,completed_at) VALUES(true,'synthetic',now())");
      await db.query("INSERT INTO authn.account(id,\"accountId\",\"providerId\",\"userId\",password) VALUES($1,$2,'credential',$2,$3)",[randomUUID(),owner,await hashPassword(login.password)]);
      const seedSpaces=process.argv.includes('--desktop')
        ?[['WORK','核心工作'],['GOVERNANCE','专业事务'],['NOTES','随手记'],['STUDY','学习成长']]
        :[['NOTES','随手记']];
      for(const [wType,wName] of seedSpaces){
        const space=randomUUID();
        await db.query('INSERT INTO app.workspaces(id,type,name,owner_id) VALUES($1,$2,$3,$4)',[space,wType,wName,owner]);
        await db.query("INSERT INTO app.memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[space,owner]);
        await db.query('INSERT INTO app.workspace_counters(workspace_id) VALUES($1)',[space]);
      }
    }
    const entries=(await db.query('SELECT name,sha256 FROM public.mwb_migrations ORDER BY name')).rows;
    if(entries.length!==52||ledgerHash(entries)!==digest)throw Error('C02_INSTALLED_MIGRATIONS');
    const result=await db.query('SELECT x.owner_id FROM public.c02_shadow_identity x JOIN authn."user" u ON u.id=x.owner_id::text WHERE x.contract=$1 AND u.email=$2',[marker,login.email]);
    if(result.rowCount!==1)throw Error('C02_OWNER');
    const owner=result.rows[0].owner_id;
    if(!fresh){
      const ownerName=process.env.UMI_OWNER_NAME?.trim()||'Alex';
      await db.query(`UPDATE authn."user" SET name=$2 WHERE id=$1 AND name IN ('Umi 本机测试','Owner')`,[owner,ownerName]);
      await db.query("UPDATE authn.account SET password=$1 WHERE \"userId\"=$2 AND \"providerId\"='credential'",[await hashPassword(login.password),owner]);
    }
    await db.query('COMMIT');
    return owner;
  }finally{await db.end();}
}

const connection=(role,i)=>'postgresql://'+role+':'+passwords[i]+'@127.0.0.1:55455/mwb_e2e';
const cfg={profile:'e2e',purpose:'automation',instanceId,appEnv:'local',host:'127.0.0.1',
  port:4348,webPort:60443,origin,localHttp:true,secret:randomBytes(48).toString('hex'),
  databaseUrl:connection(roles[0],0),workerUrl:connection(roles[1],1)};
const respond=message=>process.stdout.write(JSON.stringify(message)+'\n');
let api,worker,ending,outbound;
async function stop(){
  if(ending)return ending;
  ending=(async()=>{
    if(worker&&worker.exitCode===null&&worker.signalCode===null){const finished=once(worker,'exit');worker.kill('SIGTERM');await finished;}
    outbound?.close();
    await api?.close();
  })();
  return ending;
}
function forward(message){
  return new Promise((resolve,reject)=>{
    const body=Buffer.from(message.body||'','base64');
    const headers={...message.headers,host:'127.0.0.1:4349','content-length':String(body.length),'x-mwb-web-proxy':'1'};
    const request=http.request({host:'127.0.0.1',port:4359,path:message.path,method:message.method,headers},reply=>{
      const buffers=[];reply.on('error',reject);reply.on('data',v=>buffers.push(v));
      reply.on('end',()=>resolve({status:reply.statusCode,headers:reply.headers,body:Buffer.concat(buffers).toString('base64')}));
    });
    request.once('error',reject);request.setTimeout(40000,()=>request.destroy(Error('UPSTREAM_TIMEOUT')));request.end(body);
  });
}
try{
  const ownerId=await provision();
  if(process.argv.includes('--desktop'))outbound=await startOutbound(respond);
  const workerEnv={...process.env};
  Object.assign(process.env,{MWB_DAILY_MODE:'1',MWB_DAILY_CORE_WRITES:'1',PGOPTIONS:'-c default_transaction_read_only=on',MWB_RELEASE_MAINTENANCE:'/c02/maintenance-inactive'});
  createRequire(import.meta.url)(path.resolve('ops/release-v2/daily-write.cjs'));
  api=(await createApp(cfg)).app;
  await api.listen({host:'127.0.0.1',port:4359});
  const workerId=randomUUID(),created=new Date().toISOString();
  worker=fork('local/d362/worker.mjs',[],{execArgv:['--import','tsx'],stdio:['ignore','pipe','inherit','ipc'],env:{...workerEnv,MWB_SERVICE_ID:workerId}});
  worker.stdout.resume();
  fs.writeFileSync('.local/e2e-processes.json',JSON.stringify([{name:'worker',service_id:workerId,created,pid:worker.pid}]));
  worker.send(cfg);
  respond({ready:true,ownerId,migrations:52,postgres:17});
  const input=createInterface({input:process.stdin,crlfDelay:Infinity});
  input.on('line',line=>{
    const m=parseLegacyJSON(line);
    if(m.outboundId){outbound?.receive(m);return;}
    if(m.stop){input.close();process.stdin.destroy();return;}
    if(!Number.isSafeInteger(m.id))return;
    if(m.checkWechat){
      try{
        const config=readState('/c02/store/runtime/wechat-push-state.json').get(ownerId);
        respond({id:m.id,data:!!config&&config.enabled&&wechatConfigDigest(config)===m.checkWechat});
      }catch{respond({id:m.id,data:false});}return;
    }
    if(m.login){respond({id:m.id,data:login});return;}
    if(m.legacyMerge || m.legacyLookup){
      const db=new pg.Client({...sys,database:'mwb_e2e'});
      void (async()=>{
        try{
          await db.connect();
          if(m.legacyMerge?.wechat)parseWechatAccounts(m.legacyMerge.wechat);
          const data=m.legacyMerge
            ? await mergeLegacy({db,targetOwner:ownerId,objectRoot:'/c02/document-objects',snapshot:frozenImageSnapshot},m.legacyMerge)
            : await lookupLegacy(db,m.legacyLookup,ownerId);
          if(m.legacyMerge&&m.legacyMerge.sourceMode==='live_ssh'){
            try {data.wechat=m.legacyMerge.wechat ? await importWechatState(db,m.legacyMerge.wechat,m.legacyMerge.ownerId,ownerId,'/c02/store/runtime/wechat-push-state.json',m.localOwnsWechat===true) : {configured:false,changed:false};} catch {data.wechat={error:'WECHAT_IMPORT_FAILED',verified:false};}
          }
          respond({id:m.id,data});
        }catch(e){
          const reason=/^C063_[A-Z_]+$/.test(e.message)?e.message:'C063_RECONCILE_FAILED';
          respond({id:m.id,error:reason});
        }finally{await db.end().catch(()=>{});}
      })();
      return;
    }
    if(!/^\/api\//.test(m.path)||!['GET','HEAD','POST','DELETE','PUT','PATCH','OPTIONS'].includes(m.method)){respond({id:m.id,error:'C02_INVALID_REQUEST'});return;}
    forward(m).then(data=>respond({id:m.id,data}),()=>respond({id:m.id,error:'C02_UPSTREAM'}));
  });
  input.once('close',()=>void stop());
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{input.close();process.stdin.destroy();});
}catch(error){
  const code=[error.code,error.message].find(x=>typeof x==='string'&&/^[A-Z0-9_]{3,100}$/.test(x))||'C02_GUEST_START_FAILED';
  process.stderr.write('C02_START '+code+'\n');await stop();process.exitCode=1;
}
