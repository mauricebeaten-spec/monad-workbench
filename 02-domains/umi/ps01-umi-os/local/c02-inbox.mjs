import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHmac} from 'node:crypto';
import pg from 'pg';
import {startConsole} from './c02/service.mjs';
import {publishers} from '../../../../01-kernel/privacy-gate/delivery.mjs';
import {provisionPersonal} from './c03/database.mjs';
import {alignInboxConstraint} from './c04/inbox-constraint.mjs';
import {receivers,writeLocalEndpoints} from './c04/endpoints.mjs';
import {localWatch} from './c04/watch.mjs';
import {useLocalBridgeHost} from './d362/static.mjs';
import {notesRoot} from './c06/vault.mjs';

const shadow=fileURLToPath(new URL('../',import.meta.url)),root=path.resolve(shadow,'../../..');
const host='127.0.0.1';
function resolvePgBin(){
  const candidates=[
    process.env.UMI_PG_BIN,
    path.join(root,'06-runtime/cache/umi/pgsql/bin'),
    path.join(root,'06-runtime/cache/sq6/pgsql/bin'),
    'C:\\Program Files\\PostgreSQL\\17\\bin',
    'D:\\Program Files\\PostgreSQL\\17\\bin',
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE,'scoop/apps/postgresql/current/bin') : null,
    ...((process.env.PATH||'').split(';').map(p=>p.trim().replace(/^"|"$/g,'')).filter(Boolean))
  ].filter(Boolean);
  for(const dir of candidates){
    if(fs.existsSync(path.join(dir,'pg_ctl.exe'))&&fs.existsSync(path.join(dir,'initdb.exe')))return dir;
  }
  throw Error('PG17_BIN_NOT_FOUND');
}
function free(port){
  return new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',()=>reject(Error('C02_PORT_BUSY')));s.listen(port,host,()=>s.close(resolve));});
}
async function pickPort(candidates){
  for(const candidate of candidates){try{await free(candidate);return candidate;}catch{}}
  throw Error('C02_PORT_BUSY');
}
function regular(file){
  const s=fs.lstatSync(file);
  if(!s.isFile()||s.nlink!==1||fs.realpathSync.native(file).toLowerCase()!==path.resolve(file).toLowerCase())throw Error('C02_FILE_IDENTITY');
  return fs.readFileSync(file);
}
function identity(data,seed){
  const control=regular(path.join(data,'global/pg_control'));
  if(control.length!==8192||control.readUInt32LE(8)!==1700)throw Error('C02_PG_VERSION');
  const tag=createHmac('sha256',seed).update(control.subarray(0,8));
  for(const n of ['PG_VERSION','postgresql.conf','postgresql.auto.conf','pg_ident.conf','pg_hba.conf'])tag.update(regular(path.join(data,n)));
  return tag.digest('hex');
}
export async function startInbox(qa=false,ui=false,withPersonal=false){
  if(process.platform!=='win32')throw Error('C02_WINDOWS_REQUIRED');
  const bin=resolvePgBin();
  const dir=path.join(shadow,qa?(ui?'.local-c02-browser-isolated':'.local-c02-qa'):'.local-c02');
  const port=await pickPort(qa?[15460,15462,15464,15466]:[15459,15461,15463,15465]);
  const name=qa?'umi-c02-qa':'umi-c02-shadow',secret=path.join(root,'05-ops/secrets',name+'.env');
  fs.mkdirSync(dir,{recursive:true});
  if(fs.realpathSync.native(dir).toLowerCase()!==dir.toLowerCase())throw Error('C02_PATH');
  const data=path.join(dir,'pgdata'),mark=path.join(dir,'cluster-binding');
  const fresh=!fs.existsSync(data);
  if(!fs.existsSync(secret)){
    if(!fresh)throw Error('C02_SEED_MISSING');
    execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-File',path.join(shadow,'local/init-secret.ps1'),'-Name',name],{windowsHide:true,stdio:'ignore'});
  }
  const seed=regular(secret).toString('ascii');
  if(!/^(?:UMI|SQ6)=[A-F0-9]{64}$/.test(seed))throw Error('C02_SEED');
  const derive=k=>createHmac('sha256',seed).update(name+'|'+k).digest('hex');
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PG')));
  const tool=(cmd,args,extra={})=>execFileSync(path.join(bin,cmd+'.exe'),args,{windowsHide:true,stdio:'ignore',env:{...env,PGCLIENTENCODING:'UTF8',...extra}});
  if(fresh){
    if(fs.existsSync(mark))throw Error('C02_CLUSTER_MISSING');
    tool('initdb',['-D',data,'-E','UTF8','--locale=C','--auth=scram-sha-256','--username=umi_c02_admin','--pwfile='+secret]);
    fs.writeFileSync(mark,identity(data,seed),{flag:'wx',flush:true});
  }
  if(regular(mark).toString()!==identity(data,seed)||
    ['standby.signal','recovery.signal','backup_label'].some(n=>fs.existsSync(path.join(data,n)))||
    fs.readdirSync(path.join(data,'pg_tblspc')).length)throw Error('C02_WRONG_CLUSTER');
  const lockFile=path.join(data,'postmaster.pid');
  if(fs.existsSync(lockFile)){
    const [pid,pgdir,started,bound]=regular(lockFile).toString().split(/\r?\n/);
    if(!/^[1-9]\d*$/.test(pid)||path.resolve(pgdir??'').toLowerCase()!==path.resolve(data).toLowerCase()||
      !/^[1-9]\d+$/.test(started)||Number(started)*1000>Date.now()||!/^[1-9]\d{0,4}$/.test(bound??'')||Number(bound)>65535)throw Error('C02_PID_UNCERTAIN');
    const probe=spawnSync(path.join(bin,'pg_ctl.exe'),['status','-D',data],{windowsHide:true,stdio:'ignore',env:{...env,PGCLIENTENCODING:'UTF8'}});
    if(probe.status===0)throw Error('C02_PID_ACTIVE');
    if(probe.status!==3)throw Error('C02_PID_UNCERTAIN');
  }
  tool('pg_ctl',['start','-D',data,'-l',path.join(dir,'postgres.log'),'-o',
    '-h 127.0.0.1 -p '+port+' -c shared_buffers=24MB -c max_connections=20 -c log_min_error_statement=panic -c log_statement=none','-w','-t','40']);
  const instance=()=>regular(path.join(data,'postmaster.pid')).toString().split(/\r?\n/).slice(0,4).join('|');
  const pid=instance();let stopped=false;
  function stop(){if(stopped)return;if(instance()!==pid)throw Error('C02_POSTMASTER_CHANGED');tool('pg_ctl',['stop','-D',data,'-m','fast','-w']);stopped=true;}
  async function admin(database,fn){
    const c=new pg.Client({host,port,user:'umi_c02_admin',password:seed,database,connectionTimeoutMillis:3500});
    try{await c.connect();const {rows:[r]}=await c.query("SELECT current_setting('data_directory') dir,current_database() db");
      if(path.resolve(r.dir).toLowerCase()!==path.resolve(data).toLowerCase()||r.db!==database)throw Error('C02_WRONG_DB');
      return await fn(c);}finally{await c.end();}
  }
  try{
    await admin('postgres',async c=>{
      if(!(await c.query("SELECT FROM pg_roles WHERE rolname='umi_owner'")).rowCount)await c.query('CREATE ROLE umi_owner NOLOGIN');
      if(!(await c.query("SELECT FROM pg_roles WHERE rolname='umi_inbox'")).rowCount)await c.query("CREATE ROLE umi_inbox LOGIN NOINHERIT PASSWORD '"+derive('inbox')+"'");
      if(!(await c.query("SELECT FROM pg_database WHERE datname='umi_core'")).rowCount)await c.query('CREATE DATABASE umi_core OWNER umi_owner');
      await c.query('REVOKE ALL ON DATABASE postgres,template1 FROM PUBLIC');
    });
    await admin('umi_core',async c=>{
      if(!(await c.query("SELECT to_regclass('umi_core.umi_task') installed")).rows[0].installed)
        tool('psql',['-X','-w','-v','ON_ERROR_STOP=1','-h',host,'-p',String(port),'-U','umi_c02_admin','-d','umi_core',
          '-c','SET ROLE umi_owner','-f',path.join(root,'01-kernel/ssot-schemas/install.psql')],{PGPASSWORD:seed});
      await alignInboxConstraint(c);
      await c.query('GRANT CONNECT ON DATABASE umi_core TO umi_inbox; GRANT USAGE ON SCHEMA umi_core TO umi_inbox; GRANT EXECUTE ON FUNCTION umi_core.receive_task(json) TO umi_inbox; GRANT SELECT,INSERT,UPDATE(codename_summary,due_at) ON umi_core.umi_task TO umi_inbox');
    });
    const personalUrl=withPersonal?await provisionPersonal(admin,derive('personal-c03'),port):undefined;
    return {stop,dir,personalUrl,inboxUrl:'postgresql://umi_inbox:'+derive('inbox')+'@127.0.0.1:'+port+'/umi_core',
      keys:Object.fromEntries(Object.keys(publishers).map(k=>[k,derive(k)]))};
  }catch(e){stop();throw e;}
}
export async function localAddon(ownerId,options={}){
  const bridge=!options.qa||options.bridge===true;
  const inbox=await startInbox(Boolean(options.qa),Boolean(options.ui),true);
  let app;
  try{
    fs.mkdirSync(notesRoot,{recursive:true});
    const cfg={port:4351,origin:'http://127.0.0.1:4349',authBase:'http://127.0.0.1:4349',ownerId,
      stateDir:path.join(inbox.dir,'state'),vaultDir:options.qa?path.join(inbox.dir,'vault'):notesRoot,
      origins:bridge?receivers:(options.origins??{work:'https://work.example.invalid',ops:'https://ops.example.invalid',external:'https://external.example.invalid'}),
      policies:options.policies??{}};
    const feedDir=options.qa?(options.feedDirectory??path.join(inbox.dir,'watchdog-feeds')):path.join(root,'06-runtime/logs/watchdog-feeds');
    app=await startConsole(cfg,{...inbox,localMonitor:bridge?localWatch(feedDir):undefined});
    if(!options.qa)writeLocalEndpoints(inbox.keys);
    useLocalBridgeHost(bridge);
    return {app,keys:inbox.keys,cfg,close:async()=>{try{await app.close();}finally{useLocalBridgeHost(false);inbox.stop();}}};
  }catch(e){try{await app?.close();}finally{inbox.stop();}throw e;}
}
