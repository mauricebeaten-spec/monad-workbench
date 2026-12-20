import fs from 'node:fs';
import path from 'node:path';
import {openWorkbench} from './browser.mjs';
import {randomBytes} from 'node:crypto';
import {createInterface} from 'node:readline';
import pg from 'pg';
import {guarded,localOnly,origin,cache} from './paths.mjs';
import {startCluster,checkFree} from './cluster.mjs';
import {createApp} from '../apps/api/src/main.ts';
import {verifyIsolation} from '../apps/api/src/shadow-runtime.ts';
import {startWorker} from '../apps/worker/src/main.ts';
import {installLocalNetworkBoundary} from '../packages/domain/local-network.ts';
import {constantEqual,AppError} from '../packages/domain/security.ts';
import {registerPanel} from './panel.mjs';

function web(app){
  const dir=guarded('apps/web/dist',true);
  const index=fs.readFileSync(path.join(dir,'index.html'));
  const types={js:'text/javascript',css:'text/css',svg:'image/svg+xml',webmanifest:'application/manifest+json'};
  const files=['favicon.svg','manifest.webmanifest',...fs.readdirSync(path.join(dir,'assets')).map(n=>'assets/'+n)];
  for(const file of files){
    const type=types[file.split('.').at(-1)];
    if(!/^(assets\/)?[\w.-]+$/.test(file)||!type)throw Error('UNEXPECTED_ASSET');
    const data=fs.readFileSync(guarded(path.join(dir,file)));
    app.get('/'+file,(_,reply)=>reply.type(type).send(data));
  }
  for (const page of ['','umi','today','tasks','inbox','waiting','calendar','projects','notes','trash','progress',
                      'knowledge','information','professional','acceptance','ai','search','sync','workspaces/:id'])
    app.get('/'+page,(_,reply)=>reply.type('text/html; charset=utf-8').send(index));
  app.setNotFoundHandler((_,reply)=>reply.code(404).send({error:'NOT_FOUND'}));
}

function access(app,cluster){
  let code,until;
  app.post('/api/umi/enter',async(req,reply)=>{
    const ticket=req.body?.ticket;
    if(!code||typeof ticket!=='string'||Date.now()>=until||!constantEqual(ticket,code))
      throw new AppError(403,'TICKET_REJECTED');
    code=undefined;
    const r=await app.inject({method:'POST',url:'/api/auth/sign-in/email',payload:cluster.login,
      headers:{host:'127.0.0.1:4349',origin,cookie:req.headers.cookie,'x-csrf-token':req.headers['x-csrf-token']}});
    if(r.statusCode!==200 || !r.headers['set-cookie'])throw new AppError(403,'LOGIN_FAILED');
    return reply.header('set-cookie',r.headers['set-cookie']).send({ok:true});
  });
  return ()=>{
    code=randomBytes(32).toString('hex');until=Date.now()+60000;
    return origin+'/umi#'+code;
  };
}

export async function launch(){
  localOnly();
  installLocalNetworkBoundary();
  await checkFree(4349);
  const cluster=await startCluster();
  let api,worker,inbox;
  let closing;
  const close=()=>closing??=(async()=>{
    try{await api?.app.close();await worker?.();await inbox?.end();}
    finally{cluster.stop();}
  })();
  try{
    inbox=new pg.Pool({connectionString:cluster.inboxURL,max:2,connectionTimeoutMillis:3000});
    await verifyIsolation(inbox);
    const {rows:[role]}=await inbox.query("SELECT current_database() db,current_user usr,has_table_privilege('umi_core.umi_task','DELETE,TRUNCATE') OR has_column_privilege('umi_core.umi_task','deep_link','UPDATE') OR has_column_privilege('umi_core.umi_task','source_domain','UPDATE') unsafe");
    if(role.db!=='umi_core'||role.usr!=='umi_inbox'||role.unsafe)throw Error('INBOX_ROLE');
    await inbox.query('SELECT * FROM umi_core.umi_task LIMIT 0');
    api=await createApp(cluster.cfg);
    api.app.addHook('onSend',async(_,reply,body)=>{
      reply.header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
      return body;
    });
    const issue=access(api.app,cluster);
    const measure=registerPanel(api.app,api.actor,cluster.owner,inbox);
    web(api.app);
    worker=await startWorker(cluster.cfg,measure);
    await api.app.listen({host:'127.0.0.1',port:4349});
    return {issue,close};
  }catch(e){await close();throw e;}
}
function report(e){
  const detail=/^[A-Z0-9_]{2,64}$/.test(e.code||e.message)?e.code||e.message:'START_OR_STOP_FAILED';
  console.error('影子区操作未完成 · '+detail+'。检查本机端口、目录权限或 .local/postgres.log。');
  process.exitCode=1;
}
if(import.meta.main){
  try{
    const service=await launch();
    const consoleInput=createInterface({input:process.stdin,terminal:false});
    let stopping=false;
    function stop(){
      if(stopping)return;
      stopping=true;
      consoleInput.close();
      process.stdin.destroy();
      void service.close().then(()=>console.log('影子工作台与测试库已关闭。'),report);
    }
    function open(){
      const failed=()=>console.error('测试窗口未打开，请检查 Edge 和测试目录后按回车重试，或输入 q 退出。');
      try{
        openWorkbench(service.issue(),{isolated:process.argv.includes('--isolated-browser'),profile:guarded(path.join(cache,'edge-umi'))});
      }catch{failed();}
    }
    console.log('Monad Workbench 本地版已启动　'+origin+'/umi');
    console.log('按回车重新打开个人工作台，输入 q 回车安全退出。');
    consoleInput.on('line',line=>{if(!line.trim())open();else if(line.trim()==='q')stop();});
    consoleInput.on('close',stop);
    for(const signal of ['SIGINT','SIGTERM','SIGBREAK','SIGHUP'])process.once(signal,stop);
    if(process.argv.includes('--open'))open();
  }catch(e){report(e);}
}
