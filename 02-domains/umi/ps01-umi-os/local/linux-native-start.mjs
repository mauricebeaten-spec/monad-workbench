import fs from 'node:fs/promises';
import path from 'node:path';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {nativeWeb} from './linux-native-web.mjs';

const appRoot = path.resolve(import.meta.dirname,'..');
const host = '127.0.0.1';
const fail = code=>{ throw Error(code); };

export async function startNative() {
  if (process.platform !== 'linux' || process.getuid() === 0) fail('UMI_NATIVE_SERVICE_USER_REQUIRED');
  if (process.env.STORAGE_BACKEND !== 'local' || process.env.MWB_PROFILE !== 'e2e' ||
      process.env.MWB_DAILY_MODE !== '1' || process.env.MWB_DAILY_CORE_WRITES !== '1' ||
      process.env.PGOPTIONS !== undefined ||
      !path.isAbsolute(process.env.MWB_RELEASE_MAINTENANCE || '')) fail('UMI_NATIVE_PROFILE');
  const {loadConfig} = await import('../packages/domain/config.ts');
  const cfg = loadConfig('e2e');
  const consoleConfig = JSON.parse(await fs.readFile(process.env.UMI_CONFIG,'utf8'));
  if (consoleConfig.vaultDir !== process.env.UMI_NATIVE_VAULT || consoleConfig.desktopLauncher ||
      consoleConfig.origin !== cfg.origin || consoleConfig.authBase !== 'http://127.0.0.1:'+cfg.port ||
      consoleConfig.port !== 4351 || cfg.port !== 4348 || cfg.webPort !== 60443) fail('UMI_NATIVE_CONFIG');
  const {startConsole,settings} = await import('./c02/service.mjs');
  const {publishers} = await import('../../../../01-kernel/privacy-gate/delivery.mjs');
  const keys = Object.fromEntries(Object.keys(publishers).flatMap(k=>{
    const value = process.env['UMI_KEY_'+k.toUpperCase()];
    return value ? [[k,value]] : [];
  }));
  const inboxUrl = process.env.UMI_INBOX_URL, personalUrl = process.env.UMI_PERSONAL_URL;
  if (!personalUrl) fail('UMI_NATIVE_PERSONAL_DB_REQUIRED');
  settings(consoleConfig,inboxUrl,keys,true);
  const pg = (await import('pg')).default;
  for (const url of [cfg.databaseUrl,inboxUrl]) {
    const db = new pg.Client({connectionString:url,connectionTimeoutMillis:3500});
    try {
      await db.connect();
      const result = await db.query("SELECT current_setting('server_version_num')::int/10000 AS major, inet_server_addr()=inet '127.0.0.1' AS local");
      if (result.rows[0]?.major !== 17 || !result.rows[0]?.local) fail('UMI_NATIVE_PG17_REQUIRED');
    } finally { await db.end(); }
  }
  const server = await nativeWeb({origin:cfg.origin,dist:path.join(appRoot,'apps/web/dist'),apiPort:cfg.port,addonPort:consoleConfig.port});
  const children = [];
  let addon,closing,failed,ready=false;
  const {promise:stopped,resolve:finish} = Promise.withResolvers();
  async function close() {
    if (closing) return closing;
    closing = (async()=>{
      try {
        if (server.listening) await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
        await addon?.close();
      } finally {
        await Promise.all(children.map(async({child,exited})=>{
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
          let timer;
          try {
            await Promise.race([exited,new Promise(resolve=>{timer=setTimeout(resolve,15000);})]);
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
            await exited;
          } finally { clearTimeout(timer); }
        }));
        finish();
      }
    })();
    return closing;
  }
  function launch(script,serviceId,dailyApi) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('UMI_')));
    env.MWB_SERVICE_ID = serviceId;
    // The API has a read-only baseline; the worker uses its own restricted write role.
    if (dailyApi) env.PGOPTIONS = '-c default_transaction_read_only=on';
    const args = ['--import','tsx'];
    if (dailyApi) args.push('--require','./ops/release-v2/daily-write.cjs');
    args.push(script);
    const child = spawn(process.execPath,args,{cwd:appRoot,env,stdio:['ignore','inherit','inherit']});
    const exited = new Promise(resolve=>child.once('close',resolve));
    child.once('error',()=>{ failed=true; });
    children.push({child,exited});
    exited.then(()=>{
      if (closing) return;
      failed=true;
      if (ready) void close();
    });
    return child;
  }
  async function waitFor(check) {
    const deadline = Date.now()+60000;
    do {
      if (failed) fail('UMI_NATIVE_CHILD_EXIT');
      if (await check().catch(()=>false)) return;
      await delay(200);
    } while (Date.now()<deadline);
    fail('UMI_NATIVE_START_TIMEOUT');
  }
  try {
    // Hold an abstract socket across startup/shutdown to exclude a second launcher.
    const {createServer} = await import('node:net');
    const lock = createServer(socket=>socket.destroy());
    const locked = once(lock,'listening');
    lock.listen('\0umi-native-workbench-60443');
    await locked;
    stopped.then(()=>lock.close());
    const apiId = randomUUID(), api = launch('apps/api/src/main.ts',apiId,true);
    await waitFor(async()=>{
      const r = await fetch(consoleConfig.authBase+'/api/health',{signal:AbortSignal.timeout(3500),redirect:'error'});
      const info = await r.json();
      return r.ok && info.pid === api.pid && info.service_id === apiId && info.instance_id === cfg.instanceId;
    });
    addon = await startConsole(consoleConfig,{inboxUrl,personalUrl,keys});
    const workerId = randomUUID(), created = new Date().toISOString(), worker = launch('apps/worker/src/main.ts',workerId,false);
    const {receiptPath} = await import('../ops/service-runtime.mjs');
    await waitFor(async()=>{
      const beat = JSON.parse(await fs.readFile(receiptPath(cfg.profile,workerId),'utf8'));
      return beat.status === 'RUNNING' && beat.pid === worker.pid && beat.service_id === workerId && beat.instance_id === cfg.instanceId;
    });
    const registry = path.join(appRoot,'.local','e2e-processes.json');
    const pending = registry+'.'+workerId;
    await fs.writeFile(pending,JSON.stringify([{name:'worker',service_id:workerId,created,pid:worker.pid}]),{mode:0o600,flag:'wx',flush:true});
    await fs.rename(pending,registry);
    const listening = once(server,'listening');
    server.listen(cfg.webPort,host);
    await listening;
    ready=true;
    if (failed) fail('UMI_NATIVE_CHILD_EXIT');
    return {close,stopped,failed:()=>Boolean(failed)};
  } catch (error) { await close(); throw error; }
}

if (import.meta.main) {
  try {
    const runtime = await startNative();
    for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>void runtime.close());
    console.log('UMI_NATIVE_READY');
    await runtime.stopped;
    if (runtime.failed()) process.exitCode=1;
  } catch (error) {
    console.error(/^[A-Z][A-Z0-9_]{2,64}$/.test(error.message) ? error.message : 'UMI_NATIVE_START_FAILED');
    process.exitCode=1;
  }
}
