import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

// Exercise the real control-loop branches on a private Windows pipe. Only the
// guest liveness signal and desktop proof material belong to this fixture.
test('独立控制管道能辨认失效宿主、交接给新实例并正常关停',{timeout:20000},async()=>{
  const tempRoot=fileURLToPath(new URL('../../../../06-runtime/cache/umi/tmp/',import.meta.url));
  await fs.mkdir(tempRoot,{recursive:true});
  const dir=await fs.mkdtemp(path.join(tempRoot,'c04-control-')),children=[];
  const original=await fs.readFile(new URL('c02-start.mjs',import.meta.url),'utf8');
  const pipe='c04-fixture-'+randomUUID();
  const isolated=original
    .replace("monad-workbench-4349-'+pipeTag",pipe+"'")
    .replace('ensureSecret();','')
    .replace("if(!options.qa && process.platform==='win32')",'if(false)')
    .replace('fs.readFileSync(secret)',"Buffer.from('synthetic-local-control-fixture')");
  assert.ok(isolated.includes(pipe)&&isolated.includes('synthetic-local-control-fixture'));
  try{
    await fs.mkdir(path.join(dir,'d362'));
    await fs.writeFile(path.join(dir,'start.mjs'),isolated);
    await fs.copyFile(new URL('./browser.mjs',import.meta.url),path.join(dir,'browser.mjs'));
    await fs.writeFile(path.join(dir,'c02-inbox.mjs'),'export function localAddon(){throw Error("unexpected DB access")}');
    await fs.writeFile(path.join(dir,'d362/foundation.mjs'),`
      import fs from 'node:fs';
      export async function launchFoundation(){
        const first=!fs.existsSync('first');
        fs.writeFileSync(first?'first':'replacement','started',{flag:'wx'});
        return {checkHealth:async()=>!first||!fs.existsSync('simulate-offline'),
          close:async()=>fs.writeFileSync(first?'closed-first':'closed-replacement','stopped')};
      }`);
    function run(arg){
      const child=spawn(process.execPath,['start.mjs',arg],{cwd:dir,stdio:['ignore','pipe','pipe'],windowsHide:true});
      const handle={child,log:'',done:new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);})};
      child.stdout.on('data',part=>{handle.log+=part.toString();});child.stderr.resume();
      children.push(handle);return handle;
    }
    async function ready(handle){
      const end=Date.now()+9000;
      while(!handle.log.includes('Monad Workbench 已启动')&&handle.child.exitCode===null&&Date.now()<end)await delay(30);
      assert.ok(handle.log.includes('Monad Workbench 已启动'),'隔离控制管道未就绪');
    }
    const first=run('--serve');await ready(first);
    const status=run('--no-open');assert.equal(await status.done,0);assert.match(status.log,/已运行/);
    await fs.writeFile(path.join(dir,'simulate-offline'),'fixture');
    const replacement=run('--serve');await ready(replacement);
    assert.equal(await first.done,0);assert.match(replacement.log,/正在自动重启/);
    assert.ok(await fs.stat(path.join(dir,'closed-first')));
    const stop=run('--stop');assert.equal(await stop.done,0);assert.equal(await replacement.done,0);
    assert.ok(await fs.stat(path.join(dir,'closed-replacement')));
  }finally{
    for(const handle of children)if(handle.child.exitCode===null&&!handle.child.killed)handle.child.kill();
    await Promise.allSettled(children.map(c=>c.done));await fs.rm(dir,{recursive:true,force:true});
  }
});
