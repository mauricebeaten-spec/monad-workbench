// Run once with --live for an authorized, billable synthetic request. No payload/key is printed.
import {fork} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createRelayClient} from './relay.mjs';
import {fail} from './protocol.mjs';

if (process.argv[2]==='--client' && process.send) {
  process.once('message',async({config,desk})=>{
    try {
      const client=createRelayClient(config);
      const r=await client.runAI({slot:'FAST_TRIAGE',override:{provider:'openai',model:'gpt-6-luna'},
        desk,input:'Reply with the single word OK.',classification:'synthetic',max_output_tokens:512});
      if (!r?.ok || !r.text?.trim() || r.mode!=='live' || r.provider_used!=='openai') fail('AI_RELAY_SMOKE_RECEIPT_INVALID');
      process.send({request_id:r.request_id,provider:r.provider_used,model:r.model_used,usage:r.usage},()=>process.disconnect());
    } catch(error) {
      process.send({error:error.code || 'AI_RELAY_SMOKE_FAILED'},()=>process.disconnect());
    }
  });
} else if (process.argv.length===3 && process.argv[2]==='--live') {
  const {createProviderHost}=await import('./gateway.mjs');
  const {startRelay}=await import('./relay-server.mjs');
  const {FileStore}=await import('./store.mjs');
  const root=fileURLToPath(new URL('../../',import.meta.url)).replace(/[\\/]+$/,'');
  const desk='relay-smoke-'+Array.from(randomBytes(16),byte=>String.fromCharCode(97+(byte&15))).join('');
  let relay,child;
  try {
    const api=createProviderHost({requireProxyFor:'openai'});
    const secret=randomBytes(32).toString('hex');
    relay=await startRelay({port:0,secret,api});
    const network={mode:'tailscale_relay',relay_secret:secret,relay_url:'http://127.0.0.1:'+relay.address().port};
    const env=Object.fromEntries(['SystemRoot','WINDIR','TEMP','TMP','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
    child=fork(fileURLToPath(import.meta.url),['--client'],{env,execArgv:[],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
    const ans=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('AI_RELAY_SMOKE_TIMEOUT')),105_000);
      child.once('message',msg=>{ clearTimeout(timer); resolve(msg); });
      child.once('error',e=>{ clearTimeout(timer); reject(e); });
      child.once('exit',()=>{ clearTimeout(timer); reject(new Error('AI_RELAY_CLIENT_EXITED')); });
      child.send({config:{schema:'monad.ai_connectors.v3',network},desk});
    });
    if (ans.error) fail(ans.error);
    const rows=new FileStore(root,'live').ledger().filter(r=>r.desk===desk);
    if (rows.length!==2 || rows[0].status!=='pending' || rows[1].status!=='succeeded' ||
        rows.some(r=>r.request_id!==ans.request_id || r.provider!=='openai') ||
        !Number.isFinite(ans.usage.input_tokens) || !Number.isFinite(ans.usage.output_tokens) ||
        !Number.isFinite(ans.usage.cost_usd) || !Number.isFinite(ans.usage.cost_cny)) fail('AI_RELAY_SMOKE_LEDGER_INVALID');
    console.log(JSON.stringify({ok:true,desk,client_provider_keys:0,private_signed_loopback:true,provider_transport:'local_connect_proxy',
      relay_ledger_calls:1,bailian_calls:0,...ans}));
  } catch(error) {
    console.log(JSON.stringify({ok:false,desk,error:/^AI_[A-Z0-9_]+$/.test(error?.code) ? error.code : 'AI_RELAY_SMOKE_FAILED'}));
    process.exitCode=1;
  } finally {
    if (child && child.exitCode===null) child.kill();
    if (relay) await new Promise(resolve=>relay.close(resolve));
  }
} else {
  process.stderr.write('Run with --live for one billable synthetic request.\n'); process.exitCode=2;
}
