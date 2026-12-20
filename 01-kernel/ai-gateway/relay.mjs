import http from 'node:http';
import {isIPv4} from 'node:net';
import {networkInterfaces} from 'node:os';
import {createHmac,createCipheriv,createDecipheriv,hkdfSync,randomBytes,timingSafeEqual} from 'node:crypto';
import {defaults,fail,object,route} from './protocol.mjs';
import {prepare} from './provider.mjs';
import {sensitiveCloudText} from '../privacy-gate/cloud-input.mjs';

export const relayPath = '/v1/gateway';
const plainLimits = {request:20*1024*1024,response:6*1024*1024};
const wireLimit = n=>4*Math.ceil((n+28)/3)+32;
export const requestLimit = wireLimit(plainLimits.request);
export const responseLimit = wireLimit(plainLimits.response);
export const clockWindow = 60_000;

export function privateHost(host) {
  if (host==='127.0.0.1') return host;
  if (isIPv4(host)) {
    const [a,b] = host.split('.').map(Number);
    if (a===100 && b>=64 && b<=127) return host;
  }
  fail('AI_RELAY_PRIVATE_IP_REQUIRED');
}
export function interfaceAddress(host, forBinding=false) {
  privateHost(host);
  if (host==='127.0.0.1') return host;
  for (const [name,addresses] of Object.entries(networkInterfaces())) {
    if (!/tailscale/i.test(name)) continue;
    for (const entry of addresses || []) {
      if (entry.family==='IPv4' && (!forBinding || entry.address===host) &&
          /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(entry.address)) return entry.address;
    }
  }
  fail('AI_RELAY_TAILSCALE_INTERFACE_REQUIRED');
}
export function relayKey(secret) {
  if (typeof secret!=='string' || !/^[0-9a-f]{64}$/i.test(secret)) fail('AI_RELAY_SECRET_INVALID');
  return Buffer.from(secret,'hex');
}
export function sign(key,ts,nonce,body,prefix='') {
  return createHmac('sha256',key).update(prefix+ts+'.'+nonce+'.').update(body).digest('hex');
}
export function validSignature(actual,expected) {
  return typeof actual==='string' && /^[a-f0-9]{64}$/.test(actual) &&
    timingSafeEqual(Buffer.from(actual,'hex'),Buffer.from(expected,'hex'));
}
function cipherKey(key,direction) {
  return hkdfSync('sha256',key,'monad.gateway.relay.v1',direction,32);
}
export function seal(key,ts,nonce,direction,value) {
  const plain=Buffer.from(JSON.stringify(value));
  if (plain.length>plainLimits[direction]) fail('AI_RELAY_SIZE_LIMIT');
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',cipherKey(key,direction),iv);
  cipher.setAAD(Buffer.from(ts+'.'+nonce));
  const data=Buffer.concat([cipher.update(plain),cipher.final()]);
  return Buffer.from(JSON.stringify({v:1,box:Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64')}));
}
export function unseal(key,ts,nonce,direction,raw) {
  try {
    const envelope=JSON.parse(raw.toString('utf8'));
    if (envelope?.v!==1 || typeof envelope.box!=='string' || Object.keys(envelope).length!==2) throw Error();
    const bytes=Buffer.from(envelope.box,'base64');
    if (bytes.length<=28 || bytes.length-28>plainLimits[direction] || bytes.toString('base64')!==envelope.box) throw Error();
    const decipher=createDecipheriv('aes-256-gcm',cipherKey(key,direction),bytes.subarray(0,12));
    decipher.setAAD(Buffer.from(ts+'.'+nonce));
    decipher.setAuthTag(bytes.subarray(12,28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8'));
  } catch {fail('AI_RELAY_PROTOCOL');}
}
export function relayMode(config) {
  return config.network?.mode==='tailscale_relay' || config.mode==='tailscale_relay';
}
function clientEndpoint(config) {
  const network=config.network;
  if (!relayMode(config) || !object(network) ||
      Object.keys(config).some(k=>!['schema','providers','network','mode'].includes(k)) ||
      (config.providers!==undefined && (!object(config.providers) || Object.keys(config.providers).length)) ||
      Object.keys(network).some(k=>!['mode','relay_url','relay_secret'].includes(k)))
    fail('AI_RELAY_CLIENT_CONFIG_REJECTED');
  if (typeof network.relay_url!=='string' || !/^http:\/\/[\d.]+:[1-9]\d{0,4}\/?$/.test(network.relay_url))
    fail('AI_RELAY_ENDPOINT_INVALID');
  let url;
  try { url = new URL(network.relay_url); } catch { fail('AI_RELAY_ENDPOINT_INVALID'); }
  const host = network.relay_url.slice(7).split(':')[0];
  if (privateHost(host)!==url.hostname) fail('AI_RELAY_ENDPOINT_INVALID');
  return {url:new URL(relayPath,url),key:relayKey(network.relay_secret),localAddress:interfaceAddress(host)};
}
export async function readBounded(stream,max) {
  const chunks=[]; let size=0;
  for await (const chunk of stream) {
    size+=chunk.length;
    if (size>max) fail('AI_RELAY_SIZE_LIMIT');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,size);
}
function deskScope(value) {
  if (value!==undefined && (typeof value!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/.test(value)))
    fail('AI_DESK_INVALID');
  if (value && sensitiveCloudText(value)) fail('AI_PRIVACY_BLOCKED');
  return value;
}
function cleanRun(input) {
  if (!object(input)) fail('AI_INPUT_INVALID');
  defaults(input.slot);
  const prepared=prepare(input,'live');
  const request = {slot:input.slot,desk:deskScope(input.desk ?? undefined)};
  for (const k of ['system','input','schema','reasoning_effort','classification','max_output_tokens','content_kind'])
    if (input[k]!==undefined) request[k]=input[k];
  if (input.media_privacy==='reviewed_for_cloud') request.media_privacy=input.media_privacy;
  if (input.override!==undefined && input.override!==null) request.override=route(input.override);
  for (const k of ['image','audio']) if (input[k]) request[k]={mime:prepared.media.mime,data:prepared.media.data};
  // Unknown fields, upstream headers, network settings and fallback requests never leave the client.
  return request;
}
export function createRelayClient(config) {
  const {url,key,localAddress}=clientEndpoint(config);
  async function rpc(action,fields={}) {
    const ts=String(Date.now()),nonce=randomBytes(16).toString('hex');
    const raw=seal(key,ts,nonce,'request',{action,...fields});
    if (raw.length>requestLimit) fail('AI_RELAY_SIZE_LIMIT');
    let res;
    try {
      res=await new Promise((resolve,reject)=>{
        const req=http.request(url,{method:'POST',agent:false,localAddress,signal:AbortSignal.timeout(100_000),headers:{
          'content-type':'application/json','content-length':raw.length,'x-monad-timestamp':ts,'x-monad-nonce':nonce,
          'x-monad-signature':sign(key,ts,nonce,raw)
        }},resolve);
        req.once('error',reject); req.end(raw);
      });
      const bytes=await readBounded(res,responseLimit);
      if (!validSignature(res.headers['x-monad-signature'],sign(key,ts,nonce,bytes,'reply.'))) fail('AI_RELAY_RESPONSE_UNVERIFIED');
      const result=unseal(key,ts,nonce,'response',bytes);
      if (res.statusCode!==200 || result?.ok!==true)
        fail(/^AI_[A-Z0-9_]{1,70}$/.test(result?.error) ? result.error : 'AI_RELAY_FAILED');
      return result.result;
    } catch(error) {
      if (error?.code?.startsWith('AI_')) throw error;
      fail('AI_RELAY_UNAVAILABLE');
    } finally { res?.destroy(); }
  }
  return {
    runAI:async input=>rpc('runAI',{request:cleanRun(input)}),
    listAvailableModels:async provider=>{
      if (!['openai','gemini'].includes(provider)) fail('AI_ROUTE_NOT_ALLOWED');
      return rpc('listAvailableModels',{provider});
    },
    saveSlotPreference:async (slot,provider,model)=>{
      defaults(slot); const selected=route({provider,model});
      if (sensitiveCloudText(selected.model)) fail('AI_PRIVACY_BLOCKED');
      return rpc('saveSlotPreference',{slot,...selected});
    },
    getRouting:async desk=>rpc('getRouting',{desk:deskScope(desk)}),
    gatewayHealth:()=>rpc('gatewayHealth'),
    gatewayPrivacyAudit:()=>rpc('gatewayPrivacyAudit')
  };
}
