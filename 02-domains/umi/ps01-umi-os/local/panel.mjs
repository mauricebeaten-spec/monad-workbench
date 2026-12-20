import fs from 'node:fs';
import path from 'node:path';
import {AppError} from '../packages/domain/security.ts';
import {workerState} from '../apps/api/src/shadow-runtime.ts';
import {flatJSON,exportTask} from '../../../../01-kernel/privacy-gate/gate.mjs';
import {localTarget,testTasks} from '../../../../01-kernel/privacy-gate/shadow-links.mjs';
import {cardMonitor} from '../../../../01-kernel/silent-watchdog/local-cards.mjs';
import {decision,day,verified,meta,followup,outcomes,scenarios} from './decision.mjs';
import {root,vault,guarded} from './paths.mjs';
import {createVault} from './c06/vault.mjs';

const reject=()=>{throw new AppError(400,'REJECTED');};
function checked(fn){
  try{return fn();}catch{return reject();}
}
const target=relative=>guarded(path.join(root,relative));
const obsidian=createVault();
function noteNames(){
  return [...new Set([...fs.readdirSync(guarded(vault)),...obsidian.decisionNames()])];
}
function noteBody(name){
  const old=guarded(path.join(vault,name));
  if(!fs.existsSync(old))return obsidian.decisionBody(name);
  const st=fs.statSync(old);
  if(!st.isFile()||st.size>8192)reject();
  return fs.readFileSync(old,'utf8');
}
function readNote(name){
  if(!meta(name))reject();
  return verified(name,noteBody(name));
}
function index(){
  const names=noteNames();
  return names.filter(meta).sort().map(name=>{
    const entry=readNote(name);
    const prefix=name.slice(0,-3)+'_';
    const reviews=names.filter(n=>n.startsWith(prefix)).sort().map(n=>{
      const [,date,result]=/^(\d{4}-\d\d-\d\d)_([a-z]+)\.md$/.exec(n.slice(prefix.length))||[];
      if(!date||!Object.hasOwn(outcomes,result)||
         followup(name,result,date).body!==noteBody(n))throw Error('INVALID_REVIEW');
      return {result,date};
    });
    const last=reviews.at(-1);
    return {...entry,review:last?outcomes[last.result]:null,pending:!last||last.result==='pending'};
  });
}
function archive(record){
  obsidian.archive('decision',record.name,record.body);
  return record;
}

export function registerPanel(app,actor,owner,db){
  const flags={CROSS_DOMAIN_TODO:false,DAILY_BRIEF:true,WATCHDOG:true,RED_TEAM:false};
  let alert={count:0}, latest, writes=0;
  const targets=testTasks(day()).map(t=>[localTarget(t),t.source_domain==='work'?'WK-01':'EX-01']);
  let monitor=cardMonitor(targets,target);
  function enabled(key){if(!flags[key])throw new AppError(403,'FEATURE_OFF');}
  function validTask(item){
    const task=exportTask(item);
    localTarget(task);
    return task;
  }
  // The Web API cannot write to an enterprise. Only owner-authenticated, known aliases enter SQL.
  app.register(async scope=>{
    scope.addHook('onRequest',async req=>{
      if(await actor(req)!==owner)throw new AppError(403,'OWNER_REQUIRED');
      if(req.method==='POST'&&!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'')) reject();
    });
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('application/json',{parseAs:'buffer',bodyLimit:8192},(req,bytes,done)=>{
      try{done(null,flatJSON(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));}
      catch{done(new AppError(400,'REJECTED'));}
    });
    scope.setErrorHandler((e,req,reply)=>{
      const status=e instanceof AppError?e.status:([400,413,415].includes(e.statusCode)?e.statusCode:500);
      if(req.routeOptions.url==='/api/umi/tasks'&&status!==401){
        alert={count:alert.count+1,at:new Date().toISOString(),code:status};
      }
      reply.code(status).send({error:status===500?'LOCAL_FAILURE':status===403?'FORBIDDEN':'REJECTED'});
    });
    scope.get('/api/umi/state',async ()=>{
      const issues={};
      let tasks=[],notes=[];
      if(flags.CROSS_DOMAIN_TODO){
        try{tasks=(await db.query('SELECT * FROM umi_core.umi_task ORDER BY due_at,deep_link')).rows.map(validTask);}
        catch{issues.tasks=true;}
      }
      if(flags.RED_TEAM){try{notes=index();}catch{issues.notes=true;}}
      if(!flags.CROSS_DOMAIN_TODO){tasks=[];delete issues.tasks;}
      return {date:day(),flags:{...flags},alert,tasks,issues,samples:flags.CROSS_DOMAIN_TODO?testTasks(day()):[],
        watch:flags.WATCHDOG?monitor.read(workerState.error):null,lastAlert:flags.WATCHDOG?latest:null,
        notes,kinds:Object.entries(scenarios).map(([key,[label]])=>[key,label]),outcomes};
    });
    scope.post('/api/umi/switch',async req=>{
      const {name,on}=req.body;
      if(Object.keys(req.body).length!==2||typeof name!=='string'||!Object.hasOwn(flags,name)||typeof on!=='boolean')reject();
      if(name==='CROSS_DOMAIN_TODO'&&!on&&writes)throw new AppError(409,'RETRY_SWITCH');
      if(name==='WATCHDOG'&&!on){monitor=cardMonitor(targets,target);latest=undefined;}
      flags[name]=on;
      return flags;
    });
    scope.post('/api/umi/tasks',async req=>{
      enabled('CROSS_DOMAIN_TODO');
      const task=checked(()=>validTask(req.body));
      if(!fs.statSync(target(localTarget(task))).isFile())reject();
      writes++;
      try{await db.query('SELECT umi_core.receive_task($1::json)',[JSON.stringify(task)]);}
      finally{writes--;}
      return task;
    });
    scope.get('/internal/:domain/tasks/:id',async(req,reply)=>{
      enabled('CROSS_DOMAIN_TODO');
      const source=testTasks(day()).find(t=>t.deep_link===req.raw.url);
      if(!source)throw new AppError(404,'UNKNOWN_LINK');
      const {rows}=await db.query('SELECT * FROM umi_core.umi_task WHERE deep_link=$1',[source.deep_link]);
      enabled('CROSS_DOMAIN_TODO');
      if(!rows.length)throw new AppError(404,'UNKNOWN_LINK');
      const task=validTask(rows[0]), file=target(localTarget(task));
      if(!fs.statSync(file).isFile())throw new AppError(404,'SOURCE_UNAVAILABLE');
      // Mapping contains only two checked, constant Markdown paths. Never load a body into Umi.
      const label=task.source_domain==='work'?'业务协同 · WK-01':'外部提醒 · EX-01';
      return reply.type('text/html; charset=utf-8').send(
        '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>原卡入口</title>'+
        '<body style="max-width:600px;margin:10vh auto;padding:20px;font:17px/1.8 system-ui;color:#203352;overflow-wrap:anywhere">'+
        '<p>本地回链 · '+label+'</p><h1>'+task.codename_summary+'</h1><p>原卡已定位。此入口不能审批或完成待办。</p>'+
        '<a href="obsidian://open?path='+encodeURIComponent(file)+'">在 Obsidian 打开原卡</a>'+
        '<p>若目录未加入 Obsidian，可复制路径到文件管理器。</p><code>'+file+'</code><p><a href="/umi">返回 Umi</a></p></body></html>');
    });
    scope.post('/api/umi/preview',async req=>{
      enabled('RED_TEAM');return checked(()=>decision(req.body));
    });
    scope.post('/api/umi/decide',async req=>{
      enabled('RED_TEAM');
      const {preview,...data}=req.body;
      const record=checked(()=>decision(data));
      if(record.name!==preview)reject();
      return archive(record);
    });
    scope.post('/api/umi/review',async req=>{
      enabled('RED_TEAM');
      if(Object.keys(req.body).length!==2)reject();
      const {name,result}=req.body;
      checked(()=>readNote(name));
      const date=day();
      const record=checked(()=>followup(name,result,date));
      const prefix=name.slice(0,-3)+'_'+date+'_';
      if(noteNames().some(n=>n.startsWith(prefix)&&n!==record.name))throw new AppError(409,'CONFLICT');
      return archive(record);
    });
  });
  return async()=>{
    if(!flags.WATCHDOG)return;
    monitor.check();
    const report=monitor.read(false);
    if(report.state!=='有效核查后真实无变化'&&workerState.beats>0)
      latest={at:report.at,state:report.state,reasons:report.reasons};
  };
}
