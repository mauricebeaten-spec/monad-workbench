import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';
import {execFileSync} from 'node:child_process';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import pg from 'pg';
import {hashPassword} from 'better-auth/crypto';
import {PurgeJournal} from '../packages/domain/purge-journal.ts';
import {parseConfig} from '../packages/domain/config.ts';
import {root,shadow,cache,origin,guarded} from './paths.mjs';

const host='127.0.0.1',port=55449;
const data=path.join(shadow,'.local','pgdata');
const secretFile=path.join(root,'05-ops/secrets/umi-shadow.env');
const sqlRoot=path.join(root,'01-kernel/ssot-schemas');
const hashes={'install.psql':'F1303F86BD38ECE313CD4688AAF26B8C6CDE8CB891F6E442CDD9A40625648131',
 'shared/primary_keys.sql':'8B043F276EB9B7A092402B4E9EAD3BD4F63317CB8F818C5DF6FF0E793A7F229B',
 'umi/schema_v1.sql':'7251D11EDFEDB021EEE91FD09D4EA04E93FAA121F7F2F0881C5F5CC8575C5B7A'};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export function clusterIdentity(dir,seed) {
  // PostgreSQL 17 ControlFileData begins with the immutable uint64 system identifier.
  const control=fs.readFileSync(guarded(path.join(dir,'global/pg_control')));
  if(control.length!==8192 || control.readUInt32LE(8)!==1700)throw Error('PG_CONTROL');
  const mac=createHmac('sha256',seed).update(control.subarray(0,8));
  for(const file of ['postgresql.conf','postgresql.auto.conf','PG_VERSION','pg_ident.conf','pg_hba.conf']){
    mac.update(digest(fs.readFileSync(guarded(path.join(dir,file)))));
  }
  return mac.digest('hex');
}
const pgtool=(name,args,extra={})=>execFileSync(guarded(path.join(cache,'pgsql/bin',name+'.exe')),args,
  {windowsHide:true,stdio:'ignore',...extra});

// Preflight by attempting a bind. Never send a credential to an unknown listener.
export async function checkFree(port){
  const probe=net.createServer();
  await new Promise((resolve,reject)=>{
    probe.once('error',()=>reject(Error('PORT_'+port+'_OCCUPIED')));
    probe.listen({host,port,exclusive:true},()=>probe.close(resolve));
  });
}
function verifiedSQL(){
  for(const file of ['install.psql','shared/primary_keys.sql','umi/schema_v1.sql'])
    fs.readFileSync(guarded(path.join(sqlRoot,file)));
  return fs.readdirSync(guarded('db/migrations')).filter(n=>/^\d{3}_[a-z0-9_]+\.sql$/.test(n)).sort().map(name=>{
    const bytes=fs.readFileSync(guarded(path.join('db/migrations',name)));
    return [name,digest(bytes),bytes.toString()];
  });
}

export async function startCluster(){
  await checkFree(port);
  const sql=verifiedSQL();
  const fresh=!fs.existsSync(guarded(data));
  if (!fs.existsSync(guarded(secretFile))){
    if(!fresh)throw Error('SHADOW_SEED_MISSING');
    execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',guarded('local/init-secret.ps1')],
      {windowsHide:true,stdio:'ignore'});
  }
  const seed=fs.readFileSync(guarded(secretFile),'utf8');
  if(!/^(?:UMI|SQ6)=[A-F0-9]{64}$/.test(seed))throw Error('SHADOW_SEED_INVALID');
  const derive=k=>createHmac('sha256',seed).update(k).digest('hex');
  const stamp=derive('cluster');
  const id=[stamp.slice(0,8),stamp.slice(8,12),'4'+stamp.slice(13,16),'8'+stamp.slice(17,20),stamp.slice(20,32)].join('-');
  const marker=guarded('.local/cluster-id');
  const binding=guarded('.local/pg-binding');
  if(fresh){
    fs.mkdirSync(guarded('.local'),{recursive:true});
    if(fs.existsSync(marker)||fs.existsSync(binding))throw Error('CLUSTER_MISSING');
    pgtool('initdb',['-D',data,'-E','UTF8','--locale=C','--auth=scram-sha-256','--username=umi_admin','--pwfile='+secretFile]);
    fs.writeFileSync(marker,id,{flag:'wx'});
    fs.writeFileSync(binding,clusterIdentity(data,seed),{flag:'wx'});
  }else if(fs.readFileSync(marker,'utf8')!==id)throw Error('WRONG_CLUSTER');
  if(fs.readFileSync(binding,'utf8')!==clusterIdentity(data,seed) ||
     ['standby.signal','recovery.signal','backup_label','postmaster.pid'].some(k=>fs.existsSync(path.join(data,k))) ||
     fs.readdirSync(path.join(data,'pg_tblspc')).length)throw Error('CLUSTER_REFUSED');
  const options='-c data_directory='+data.replaceAll('\\','/')+
    ' -h 127.0.0.1 -p 55449 -c shared_buffers=32MB -c max_connections=25 -c log_min_error_statement=panic -c log_statement=none';
  pgtool('pg_ctl',['start','-D',data,'-l',guarded('.local/postgres.log'),'-o',options,'-w','-t','30']);
  const pidFile=path.join(data,'postmaster.pid');
  const instance=()=>fs.readFileSync(guarded(pidFile),'utf8').split(/\r?\n/).slice(0,4).join('|');
  const owned=instance();
  const stop=()=>{
    if(!fs.existsSync(pidFile))return;
    if(instance()!==owned)throw Error('POSTMASTER_CHANGED');
    pgtool('pg_ctl',['stop','-D',data,'-m','fast','-w','-t','20']);
  };
  async function admin(database,fn){
    const client=new pg.Client({host,port,database,user:'umi_admin',password:seed,connectionTimeoutMillis:3000});
    try{
      await client.connect();
      const {rows:[row]}=await client.query("SELECT current_setting('data_directory') dir, current_setting('listen_addresses') addr, current_database() db");
      if(row.db!==database||path.resolve(row.dir)!==data||row.addr!==host)throw Error('WRONG_CLUSTER');
      return await fn(client);
    }finally{await client.end();}
  }
  const login={email:'owner@umi.test',password:derive('demo-login')};
  try{
    if(fresh){
      await admin('postgres',async a=>{
        await a.query('CREATE ROLE umi_owner NOLOGIN');
        for(const name of ['mwb_app','mwb_worker','umi_inbox']){
          // Static role names and HMAC hex only. No user content in DDL.
          await a.query("CREATE ROLE "+name+" LOGIN NOINHERIT PASSWORD '"+derive(name)+"'");
        }
        for(const db of ['umi_shadow','umi_core']){
          await a.query('CREATE DATABASE '+db+' OWNER umi_owner');
          await a.query('REVOKE ALL ON DATABASE '+db+' FROM PUBLIC');
        }
        await a.query('REVOKE ALL ON DATABASE postgres,template1 FROM PUBLIC');
      });
      await admin('umi_shadow',async a=>{
        await a.query('BEGIN; SET LOCAL ROLE umi_owner');
        await a.query('CREATE TABLE public.mwb_migrations(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
        await a.query('CREATE TABLE public.mwb_instance(singleton boolean PRIMARY KEY CHECK(singleton),instance_id uuid NOT NULL,purpose text NOT NULL)');
        await a.query("INSERT INTO public.mwb_instance VALUES(true,$1,'manual')",[id]);
        for(const [name,hash,body] of sql){
          try{await a.query(body);}catch(err){throw Error('MIGRATE_'+name.slice(0,3)+'_'+err.code);}
          await a.query('INSERT INTO public.mwb_migrations(name,sha256) VALUES($1,$2)',[name,hash]);
        }
        await a.query('GRANT CONNECT ON DATABASE umi_shadow TO mwb_app,mwb_worker; GRANT SELECT ON public.mwb_instance TO mwb_app,mwb_worker');
        const journal=new PurgeJournal({instanceId:id});
        await a.query('INSERT INTO public.mwb_purge_anchor(singleton,journal_id) VALUES(true,$1)',[journal.initialize()]);
        const user=randomUUID(),space=randomUUID();
        const ownerName=process.env.UMI_OWNER_NAME?.trim()||'Alex';
        await a.query('INSERT INTO authn."user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)',[user,ownerName,login.email]);
        await a.query("INSERT INTO authn.account(id,\"accountId\",\"providerId\",\"userId\",password) VALUES($1,$2,'credential',$2,$3)",[randomUUID(),user,await hashPassword(login.password)]);
        await a.query('INSERT INTO authn.preferences(user_id) VALUES($1)',[user]);
        await a.query("SELECT set_config('mwb.actor',$1,true)",[user]);
        await a.query("INSERT INTO app.workspaces(id,type,name,owner_id) VALUES($1,'NOTES','随手记',$2)",[space,user]);
        await a.query("INSERT INTO app.memberships(workspace_id,user_id,role) VALUES($1,$2,'OWNER')",[space,user]);
        await a.query('INSERT INTO app.workspace_counters(workspace_id) VALUES($1)',[space]);
        await a.query('COMMIT');
      });
      // C00's own empty-database installer. Never put enterprise schemas in this database.
      pgtool('psql',['-X','-w','-v','ON_ERROR_STOP=1','-h',host,'-p',String(port),'-U','umi_admin','-d','umi_core',
        '-c','SET ROLE umi_owner','-f',guarded(path.join(sqlRoot,'install.psql'))],{env:{...process.env,PGCLIENTENCODING:'UTF8',PGPASSWORD:seed}});
      await admin('umi_core',a=>a.query('GRANT CONNECT ON DATABASE umi_core TO umi_inbox; GRANT USAGE ON SCHEMA umi_core TO umi_inbox; GRANT EXECUTE ON FUNCTION umi_core.receive_task(json) TO umi_inbox; GRANT SELECT,INSERT,UPDATE(codename_summary,due_at) ON umi_core.umi_task TO umi_inbox'));
    }
    const owner=await admin('umi_shadow',async a=>{
      const applied=(await a.query('SELECT name,sha256 FROM public.mwb_migrations ORDER BY name')).rows;
      if(applied.length!==sql.length||sql.some(([n,h],i)=>n!==applied[i].name||h!==applied[i].sha256))throw Error('SQL_LEDGER_MISMATCH');
      const users=(await a.query('SELECT id,email FROM authn."user"')).rows;
      if(users.length!==1||users[0].email!==login.email)throw Error('UNEXPECTED_USERS');
      return users[0].id;
    });
    const url=(role,db='umi_shadow')=>'postgresql://'+role+':'+derive(role)+'@127.0.0.1:55449/'+db;
    const cfg=parseConfig({PROFILE:'manual',DATA_PURPOSE:'manual',INSTANCE_ID:id,APP_ENV:'local',HOST:host,
      PORT:4349,WEB_PORT:4349,APP_PUBLIC_ORIGIN:origin,AUTH_SECRET:derive('auth'),
      DATABASE_URL:url('mwb_app'),WORKER_DATABASE_URL:url('mwb_worker'),
      LIVE_AI_ENABLED:false,EXTERNAL_FETCH_ENABLED:false,EXTERNAL_WRITE_ENABLED:false,NOTIFICATIONS_ENABLED:false,
      INVITE_DELIVERY_ENABLED:false,PRODUCTION_APPROVED:false,LOCAL_HTTP_ONLY:true,MODEL_MODE:'fake',OBJECT_STORAGE_MODE:'local_private'});
    return {cfg,owner,login,stop,inboxURL:url('umi_inbox','umi_core')};
  }catch(e){stop();throw e;}
}
