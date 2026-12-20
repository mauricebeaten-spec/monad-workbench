import http from 'node:http';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {GatewayError,fail} from './protocol.mjs';
import {clockWindow,interfaceAddress,privateHost,readBounded,relayKey,relayPath,requestLimit,responseLimit,seal,sign,unseal,validSignature} from './relay.mjs';
import {createProviderHost} from './gateway.mjs';
import {loadProtectedConfig} from './store.mjs';

async function dispatch(api,envelope) {
  const fields={runAI:['request'],getRouting:['desk'],gatewayHealth:[],gatewayPrivacyAudit:[],
    listAvailableModels:['provider'],saveSlotPreference:['slot','provider','model']};
  if (!envelope || !Object.hasOwn(fields,envelope.action) ||
      Object.keys(envelope).some(k=>k!=='action'&&!fields[envelope.action].includes(k))) fail('AI_RELAY_FIELDS');
  if (envelope.action==='runAI') {
    const keys=['slot','desk','system','input','schema','reasoning_effort','classification','max_output_tokens','content_kind','media_privacy','override','image','audio'];
    const p=envelope.request;
    if (!p || typeof p!=='object' || Array.isArray(p) || Object.keys(p).some(k=>!keys.includes(k))) fail('AI_RELAY_FIELDS');
    for (const [name,valid] of [['override',['provider','model']],['audio',['data','mime']],['image',['data','mime']]]) {
      if (p[name]!==undefined && (!p[name] || typeof p[name]!=='object' || Array.isArray(p[name]) ||
          Object.keys(p[name]).some(k=>!valid.includes(k)))) fail('AI_RELAY_FIELDS');
    }
  }
  switch(envelope?.action) {
    case 'runAI': return api.runAI({...envelope.request,allow_emergency_fallback:false});
    case 'getRouting': return api.getRouting(envelope.desk);
    case 'gatewayHealth': return api.gatewayHealth();
    case 'gatewayPrivacyAudit': return api.gatewayPrivacyAudit();
    case 'listAvailableModels': return api.listAvailableModels(envelope.provider);
    case 'saveSlotPreference': return api.saveSlotPreference(envelope.slot,envelope.provider,envelope.model);
    default: fail('AI_ACTION_INVALID');
  }
}
export async function startRelay({host='127.0.0.1',port,secret,api}) {
  interfaceAddress(host,true);
  if (!Number.isInteger(port) || port<0 || port>65535) fail('AI_RELAY_PORT_INVALID');
  const key=relayKey(secret),nonces=new Map();
  let inFlight=0;
  const server=http.createServer({requestTimeout:20_000,headersTimeout:10_000,maxHeaderSize:8_192},async(req,res)=>{
    let authenticated=false,handling=false;
    const ts=req.headers['x-monad-timestamp'],nonce=req.headers['x-monad-nonce'],sig=req.headers['x-monad-signature'];
    function reply(status,message) {
      const bytes=authenticated?seal(key,ts,nonce,'response',message):Buffer.from(JSON.stringify(message));
      if (bytes.length>responseLimit) fail('AI_RELAY_SIZE_LIMIT');
      const headers={'content-type':'application/json','content-length':bytes.length,'cache-control':'no-store','connection':'close'};
      if (authenticated) headers['x-monad-signature']=sign(key,ts,nonce,bytes,'reply.');
      res.writeHead(status,headers); res.end(bytes);
    }
    try {
      privateHost(req.socket.remoteAddress);
      if (req.method!=='POST' || req.url!==relayPath || req.headers['content-type']!=='application/json' ||
          req.headers['transfer-encoding']!==undefined || req.headers['content-encoding']!==undefined)
        fail('AI_RELAY_PROTOCOL');
      if (!/^\d{13}$/.test(ts) || !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(sig) ||
          Math.abs(Date.now()-Number(ts))>clockWindow) fail('AI_RELAY_AUTH_FAILED');
      const length=Number(req.headers['content-length']);
      if (!Number.isSafeInteger(length) || length<=0 || length>requestLimit) fail('AI_RELAY_SIZE_LIMIT');
      if (inFlight>=4) fail('AI_RELAY_BUSY');
      inFlight++; handling=true;
      const raw=await readBounded(req,requestLimit);
      const now=Date.now();
      if (raw.length!==length || Math.abs(now-Number(ts))>clockWindow || !validSignature(sig,sign(key,ts,nonce,raw)))
        fail('AI_RELAY_AUTH_FAILED');
      authenticated=true;
      for (const [id,expires] of nonces) if (expires<now) nonces.delete(id);
      if (nonces.has(nonce)) fail('AI_RELAY_REPLAY');
      if (nonces.size>=4096) fail('AI_RELAY_BUSY');
      nonces.set(nonce,Number(ts)+clockWindow);
      const envelope=unseal(key,ts,nonce,'request',raw);
      reply(200,{ok:true,result:await dispatch(api,envelope)});
    } catch(error) {
      if (!res.headersSent && !res.destroyed)
        reply(authenticated ? (error?.code==='AI_RELAY_FIELDS'?422:400) : 403,{ok:false,error:error instanceof GatewayError ? error.code : 'AI_RELAY_FAILED'});
    } finally { if (handling) inFlight--; }
  });
  server.maxConnections=12; server.maxRequestsPerSocket=1;
  server.setTimeout(105_000,socket=>socket.destroy());
  await new Promise((resolve,reject)=>{server.once('error',reject); server.listen(port,host,resolve);});
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const root=fileURLToPath(new URL('../../',import.meta.url)).replace(/[\\/]+$/,'');
    const config=loadProtectedConfig(root);
    const listener=config.network?.relay_server;
    if (!listener) fail('AI_RELAY_CONFIG_REQUIRED');
    await startRelay({host:listener.bind,port:listener.port,secret:listener.secret,api:createProviderHost()});
    process.stdout.write('Private gateway relay listening.\n');
  } catch(error) {
    process.stderr.write((error instanceof GatewayError ? error.code : 'AI_RELAY_START_FAILED')+'\n'); process.exitCode=1;
  }
}
