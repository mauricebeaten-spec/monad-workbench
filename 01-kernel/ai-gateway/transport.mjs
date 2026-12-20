import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import {fail, GatewayError} from './protocol.mjs';

const endpoints = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta'
};
function bailianBase(value) {
  if (typeof value !== 'string' || !/^https:\/\/(?:dashscope\.aliyuncs\.com|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cn-beijing\.maas\.aliyuncs\.com)\/compatible-mode\/v1\/?$/.test(value))
    fail('AI_ORIGIN_REJECTED');
  return value.replace(/\/$/,'');
}
export function connection(config, provider) {
  if (config.network?.mode === 'tailscale_relay' || config.mode === 'tailscale_relay') fail('AI_RELAY_ONLY');
  const p = config.providers?.[provider];
  if (p?.enabled !== true || typeof p.api_key !== 'string' || !p.api_key.trim() || /[\r\n]/.test(p.api_key))
    fail('AI_PROVIDER_UNAVAILABLE');
  if (provider === 'bailian') {
    if (p.tier !== 'emergency_fallback_only' || p.use_proxy !== false) fail('AI_EMERGENCY_POLICY_INVALID');
    return {base:bailianBase(p.base_url),proxy:null,headers:{authorization:'Bearer ' + p.api_key}};
  }
  if (!Object.hasOwn(endpoints,provider) || p.base_url?.replace(/\/$/,'') !== endpoints[provider]) fail('AI_ORIGIN_REJECTED');
  const headers = provider === 'gemini' ? {'x-goog-api-key':p.api_key} : {authorization:'Bearer ' + p.api_key};
  if (p.use_proxy === false && p.direct_tls === true && config.network?.allow_direct_overseas_tls === true)
    return {base:endpoints[provider],proxy:null,directTLS:true,headers};
  if (p.use_proxy !== true) fail('AI_PROXY_REQUIRED');
  let proxy;
  try { proxy = new URL(config.network?.overseas_http_proxy); } catch { fail('AI_PROXY_REQUIRED'); }
  if (proxy.protocol !== 'http:' || !['127.0.0.1','[::1]','localhost'].includes(proxy.hostname) ||
      !proxy.port || proxy.username || proxy.password || proxy.pathname !== '/' || proxy.search || proxy.hash)
    fail('AI_PROXY_REJECTED');
  if (proxy.hostname === 'localhost') proxy.hostname = '127.0.0.1';
  return {base:endpoints[provider], proxy, headers};
}
function openTunnel(proxy,target,signal) {
  return new Promise((resolve,reject) => {
    const authority = target.hostname + ':443';
    const req = http.request(proxy,{agent:false,method:'CONNECT',path:authority,headers:{host:authority},signal});
    req.on('error',error => {
      // Only a failed CONNECT proves no credential or request body reached the provider.
      const unreachable = ['ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ECONNRESET','ABORT_ERR'];
      reject(unreachable.includes(error.code) ? new GatewayError('AI_CONNECTIVITY_UNAVAILABLE') : error);
    });
    req.on('connect',(res,socket,head) => {
      if (res.statusCode !== 200 || head.length) { socket.destroy(); reject(new GatewayError('AI_PROXY_DENIED')); }
      else resolve(socket);
    });
    req.end();
  });
}
function assertProviderRequest(target,method,headers,body,directTLS,proxy) {
  if (target.protocol !== 'https:' || target.username || target.password || target.port || target.hash)
    fail('AI_ORIGIN_REJECTED');
  const openai = target.origin === new URL(endpoints.openai).origin;
  const gemini = target.origin === new URL(endpoints.gemini).origin;
  const catalog = method === 'GET' && target.pathname === (openai ? '/v1/models' : '/v1beta/models');
  if (openai || gemini) {
    if (!proxy && directTLS !== true) fail('AI_PROXY_REQUIRED');
    const allowed = openai ? ['/v1/chat/completions','/v1/audio/transcriptions'].includes(target.pathname) :
      /^\/v1beta\/models\/[\w.:-]+:generateContent$/.test(target.pathname);
    if (!catalog && (method !== 'POST' || !allowed || target.search)) fail('AI_ORIGIN_REJECTED');
    if (openai && target.pathname === '/v1/chat/completions') {
      let payload;
      try { payload = JSON.parse(body); } catch { fail('AI_PRIVACY_BLOCKED'); }
      if (payload?.store !== false) fail('AI_PRIVACY_BLOCKED');
    }
  } else {
    if (proxy || method !== 'POST' || target.pathname !== '/compatible-mode/v1/chat/completions' || target.search)
      fail('AI_ORIGIN_REJECTED');
    bailianBase(target.origin+'/compatible-mode/v1');
  }
  // No account/evaluation opt-in or arbitrary forwarded header reaches an upstream provider.
  const allowedHeaders = [gemini ? 'x-goog-api-key' : 'authorization','content-type'];
  if (Object.keys(headers).some(key=>!allowedHeaders.includes(key))) fail('AI_HEADERS_REJECTED');
}
export async function httpsTransport({url,proxy,directTLS=false,headers,method,body}) {
  const target = new URL(url);
  assertProviderRequest(target,method,headers,body,directTLS,proxy);
  const agent = new https.Agent({keepAlive:false,rejectUnauthorized:true,minVersion:'TLSv1.2'});
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(),90000);
  let tunnel;
  try {
    // CONNECT carries no API key. The key is transmitted only over verified TLS
    // to the official origin. Refuse redirects and never retry a billed request.
    if (proxy) {
      tunnel = await openTunnel(proxy,target,controller.signal);
      agent.createConnection = () => tls.connect({socket:tunnel,servername:target.hostname,rejectUnauthorized:true,minVersion:'TLSv1.2'});
    }
    return await new Promise((resolve,reject) => {
      const req = https.request(target,{agent,method,headers,signal:controller.signal},res => {
        const status = res.statusCode;
        if (status < 200 || status >= 300) {
          res.destroy();
          reject(new GatewayError(status === 401 || status === 403 || status === 451 ? 'AI_PROVIDER_DENIED' :
            status === 429 ? 'AI_PROVIDER_LIMITED' : 'AI_PROVIDER_HTTP_' + status)); return;
        }
        const chunks = []; let size = 0;
        res.on('error',reject);
        res.on('data', chunk => {
          size += chunk.length;
          if (size > 4*1024*1024) { res.destroy(); reject(new GatewayError('AI_RESPONSE_TOO_LARGE')); }
          else chunks.push(chunk);
        });
        res.on('end',() => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch { reject(new GatewayError('AI_RESPONSE_INVALID')); }
        });
      });
      req.on('error',reject);
      req.end(body);
    });
  } catch(error) {
    if (error instanceof GatewayError) throw error;
    fail(controller.signal.aborted ? 'AI_TIMEOUT' : 'AI_TRANSPORT_FAILED');
  } finally { clearTimeout(timer); agent.destroy(); tunnel?.destroy(); }
}

