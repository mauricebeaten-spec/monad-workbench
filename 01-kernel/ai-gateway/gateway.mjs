import {randomUUID} from 'node:crypto';
import {setImmediate} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {defaults, dialogueModel, GatewayError, fail, matchesSlot, modelId, object, route, slots, conforms, stubObject} from './protocol.mjs';
import {FileStore, loadProtectedConfig} from './store.mjs';
import {connection, httpsTransport} from './transport.mjs';
import {buildRequest, parseText, prepare} from './provider.mjs';
import {prices, summarizeBatches, usageFor} from './usage.mjs';
import {measureUpload, providerAudioDuration} from './audio-duration.mjs';
import {createRelayClient,relayMode} from './relay.mjs';
import {privacyAudit} from './privacy-audit.mjs';

export {GatewayError};
const root = fileURLToPath(new URL('../../',import.meta.url)).replace(/[\\/]+$/, '');
const primary = ['openai','gemini'];
function stubConfig() {
  const providers = Object.fromEntries(primary.map(provider=>[provider,{enabled:true,selectable_models:
    [...new Set(slots.flatMap(defaults).filter(r=>r.provider===provider).map(r=>r.model))]}]));
  providers.bailian = {enabled:false};
  return {schema:'monad.ai_connectors.v3',providers};
}
function bundled(config, slot) {
  const spec = defaults(slot);
  const entry = config.routing_policy?.slots?.[slot];
  const choices = entry?.step_up_choices ?? spec.slice(1);
  if (!Array.isArray(choices)) fail('AI_CONFIG_INVALID');
  return [route(entry?.default ?? spec[0]),...choices.map(route)];
}
function knownModels(config, settings, provider) {
  const p = config.providers[provider];
  const configured = [p?.selectable_models,Array.isArray(p?.models) ? p.models : Object.values(p?.models || {})]
    .flatMap(list=>Array.isArray(list) ? list : []);
  const seeds = slots.flatMap(slot=>bundled(config,slot)).filter(r=>r.provider===provider).map(r=>r.model);
  return [...new Set([...seeds,...configured,...(settings.catalogs[provider] || [])].filter(dialogueModel))].sort();
}
function resolveSelection(slot, selection, config, settings) {
  defaults(slot);
  const value = route(selection ?? settings.slots[slot] ?? bundled(config,slot)[0]);
  if (!config.providers[value.provider]?.enabled || !matchesSlot(slot,value.model) ||
      !knownModels(config,settings,value.provider).includes(value.model)) fail('AI_MODEL_NOT_SELECTABLE');
  return value;
}
function healthProviders(config, mode) {
  return Object.fromEntries([...primary,'bailian'].map(provider => {
    const p = config.providers?.[provider];
    let configured = false;
    if (mode !== 'deterministic_stub') {
      try { connection(config,provider); configured = true; } catch {}
    }
    return [provider,{enabled:p?.enabled === true,configured,...(provider==='bailian' ? {emergency_only:true} : {})}];
  }));
}
const safeFailure = error => error instanceof GatewayError ? error : new GatewayError('AI_GATEWAY_FAILED');

const validDesk = desk => typeof desk === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/.test(desk);
const providersWithUsage = ['openai','gemini','bailian'];
const validCount = value => value == null || (Number.isSafeInteger(value) && value >= 0);
const validRate = value => value == null || (Number.isFinite(value) && value >= 0);
const validLabel = value => value == null || modelId(value);
function checkReceipt(row,mode) {
  const u = row.usage;
  if (row.mode !== mode || !modelId(row.request_id) || !validDesk(row.desk) ||
      (row.status === 'pending' && u != null) ||
      !providersWithUsage.includes(row.provider) || !['succeeded','failed','pending'].includes(row.status) ||
      (row.requested_provider != null && !providersWithUsage.includes(row.requested_provider)) ||
      (row.provider_used != null && row.provider_used !== row.provider) ||
      !slots.includes(row.slot) || typeof row.at !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(row.at) || !Number.isFinite(Date.parse(row.at)) ||
      !modelId(row.model) || !validLabel(row.model_used) || !validLabel(row.requested_model) ||
      !validLabel(row.provider_reported_model) || !validLabel(row.model_attribution) || !validCount(row.latency_ms) ||
      (u != null && (!object(u) || !validCount(u.input_tokens) || !validCount(u.output_tokens) ||
       !validCount(u.cached_tokens) || !validRate(u.cost_usd) || !validRate(u.cost_cny) || !validRate(u.fx_rate_used) ||
       !validRate(u.audio_seconds) || !validRate(u.usd_per_audio_minute) || !validLabel(u.fx_rate_source) ||
       !validLabel(u.duration_source) || !validLabel(u.billing_basis)))) fail('AI_LEDGER_CORRUPT');
}

async function reports(store,mode,deskScope,config,privacyOnly=false) {
  // Privacy checks are gateway-wide. Never bring other desks' receipts into
  // the usage report, even when the requested desk has no matching records.
  const emergency = new Map(), origins = new Map(), labels = new Map();
  function* checkedBatches() {
    const batches = store.ledgerBatches ? store.ledgerBatches() : [store.ledger()];
    for (const batch of batches) {
      for (const row of batch) {
        if (store.ledgerBatches) checkReceipt(row,mode);
        if (row.mode !== mode) continue;
        const {request_id,desk,provider,requested_provider} = row;
        // A request cannot change desks or funding pools between intent and
        // receipt. Check before filtering, retaining only a small origin index.
        const label = desk+'|'+provider+'|'+(requested_provider ?? '');
        if (!labels.has(label)) labels.set(label,labels.size);
        const origin = labels.get(label);
        if (origins.has(request_id) && origins.get(request_id) !== origin) fail('AI_LEDGER_CORRUPT');
        origins.set(request_id,origin);
        if (provider === 'bailian') emergency.set(request_id,{mode,request_id,provider,requested_provider});
      }
      yield batch;
    }
  }
  const steps = privacyOnly ? checkedBatches() : summarizeBatches(checkedBatches(),mode,deskScope,config);
  let step = steps.next();
  while (!step.done) {
    await setImmediate();
    step = steps.next();
  }
  return {usage:step.value,privacy_audit:privacyAudit([...emergency.values()],mode)};
}

function makeGateway({mode,config,store,transport}) {
  const record = row=>store.record(row, receipt=>checkReceipt(receipt,mode));
  async function query(c, provider, path, method='GET', headers={}, body) {
    const conn = connection(c,provider);
    try { return await transport({url:conn.base + path,proxy:conn.proxy,directTLS:conn.directTLS===true,method,headers:{...conn.headers,...headers},body}); }
    catch(error) { throw safeFailure(error); }
  }
  async function getRouting(deskScope) {
    if (deskScope !== undefined && !validDesk(deskScope)) fail('AI_DESK_INVALID');
    const c = config(), settings = store.settings();
    const providers = healthProviders(c,mode);
    for (const p of Object.keys(providers)) providers[p].models = primary.includes(p) ? knownModels(c,settings,p) : [];
    const routes = Object.fromEntries(slots.map(slot=>{
      const [defaultRoute,...step_up_choices] = bundled(c,slot);
      const selected = route(settings.slots[slot] ?? defaultRoute);
      return [slot,{...selected,default:defaultRoute,step_up_choices,pricing:prices(c,selected)}];
    }));
    return {mode,slots:routes,providers,...await reports(store,mode,deskScope,c)};
  }
  async function gatewayHealth() {
    try {
      const providers = healthProviders(config(),mode);
      const configured = primary.every(p=>providers[p].configured);
      return {ok:mode==='deterministic_stub' || configured,mode,configured,providers,slots:[...slots]};
    } catch {
      return {ok:false,mode,configured:false,providers:healthProviders({providers:{}},mode),slots:[...slots]};
    }
  }
  async function listAvailableModels(provider) {
    if (!primary.includes(provider)) fail('AI_ROUTE_NOT_ALLOWED');
    const c = config();
    if (mode === 'deterministic_stub') return {mode,provider,models:knownModels(c,store.settings(),provider)};
    const gemini = provider === 'gemini', models = new Set(), cursors = new Set();
    let token = '';
    for (;;) {
      const params = new URLSearchParams(gemini ? {pageSize:'1000'} : {});
      if (token) params.set(gemini ? 'pageToken' : 'after',token);
      const data = await query(c,provider,'/models'+(params.size ? '?'+params : ''));
      const rows = gemini ? data?.models : data?.data;
      if (!Array.isArray(rows)) fail('AI_CATALOG_INVALID');
      for (const row of rows) {
        const id = gemini ? row?.name?.replace(/^models\//,'') : row?.id;
        if (dialogueModel(id) && (!gemini || row?.supportedGenerationMethods?.includes('generateContent'))) models.add(id);
      }
      token = gemini ? data.nextPageToken : data.has_more ? (data.last_id || rows.at(-1)?.id) : '';
      if (!gemini && data.has_more && !token) fail('AI_CATALOG_INVALID');
      if (!token) break;
      if (typeof token !== 'string' || token.length > 4096 || cursors.has(token) || cursors.size >= 500) fail('AI_CATALOG_PAGINATION_INVALID');
      cursors.add(token);
    }
    const values = [...models].sort();
    store.update(settings=>({...settings,catalogs:{...settings.catalogs,[provider]:values}}));
    return {mode,provider,models:values};
  }
  async function saveSlotPreference(slot,provider,model) {
    const c = config();
    store.update(settings=>{
      const selected = resolveSelection(slot,{provider,model},c,settings);
      return {...settings,slots:{...settings.slots,[slot]:selected}};
    });
    return {slot,provider,model};
  }
  async function runAI(options) {
    if (!object(options)) fail('AI_INPUT_INVALID');
    const {slot,override} = options;
    defaults(slot);
    const c = config(), settings = store.settings();
    const requested = resolveSelection(slot,override,c,settings);
    const prepared = prepare(options,mode);
    const desk = options.desk ?? 'kernel';
    if (!validDesk(desk)) fail('AI_DESK_INVALID');
    const operation_id = randomUUID();
    const runAttempt = selection => attempt({selection,requested,operation_id,slot,desk,c,prepared,schema:options.schema});
    try { return await runAttempt(requested); }
    catch(error) {
      if (error.code !== 'AI_CONNECTIVITY_UNAVAILABLE' || options.allow_emergency_fallback !== true || mode === 'deterministic_stub') throw error;
      const choices = c.routing_policy?.slots?.[slot]?.fallback;
      if (!Array.isArray(choices)) throw error;
      const tried = new Set([requested.provider+':'+requested.model]);
      // A reachable mainstream route always wins, even if the source array was misordered.
      const ordered = [...choices.filter(v=>primary.includes(v?.provider)),...choices.filter(v=>v?.provider === 'bailian')];
      let lastError = error;
      for (const candidate of ordered) {
        const key = candidate.provider+':'+candidate.model;
        if (tried.has(key)) continue;
        tried.add(key);
        if (!modelId(candidate.model) || !matchesSlot(slot,candidate.model)) fail('AI_EMERGENCY_POLICY_INVALID');
        if (candidate.provider === 'bailian' && (slot === 'AUDIO_TRANSCRIBE' || !/^qwen[\w.-]+$/i.test(candidate.model)))
          fail('AI_EMERGENCY_POLICY_INVALID');
        try { return await runAttempt({provider:candidate.provider,model:candidate.model}); }
        catch(nextError) {
          if (nextError.code !== 'AI_CONNECTIVITY_UNAVAILABLE') throw nextError;
          lastError = nextError;
        }
      }
      throw lastError;
    }
  }
  async function attempt({selection,requested,operation_id,slot,desk,c,prepared,schema}) {
    if (mode !== 'deterministic_stub') connection(c,selection.provider);
    const request = mode === 'deterministic_stub' ? null : buildRequest(selection,slot,prepared);
    const request_id = randomUUID(), start = performance.now();
    const info = {request_id,operation_id,at:new Date().toISOString(),mode,desk,slot,...selection,
      requested_provider:requested.provider,requested_model:requested.model,attempt_requested_model:selection.model,
      provider_used:selection.provider,model_used:selection.model,provider_reported_model:null,model_attribution:'request'};
    // A durable intent survives process death after dispatch. Unfinished calls
    // carry unknown usage and are never retried automatically.
    record({...info,status:'pending',latency_ms:null,usage:null});
    let data, text, json = null, failure;
    try {
      if (mode === 'deterministic_stub') {
        json = schema ? stubObject(schema) : null;
        text = json === null ? '离线模拟 · ' + slot : JSON.stringify(json);
      } else {
        data = await query(c,selection.provider,request.path,'POST',request.headers,request.body);
        const actual = data?.model ?? data?.modelVersion;
        if (modelId(actual)) Object.assign(info,{model_used:actual,provider_reported_model:actual,model_attribution:'provider'});
        text = parseText(selection.provider,slot,data);
        if (schema) { try { json = JSON.parse(text); } catch { fail('AI_OUTPUT_SCHEMA_INVALID'); } }
      }
      if (schema && !conforms(json,schema)) fail('AI_OUTPUT_SCHEMA_INVALID');
    } catch(error) { failure = safeFailure(error); }
    // Local audio is evidence of processed duration only after the provider
    // returned a transcript. A lost response or rejection remains unpriced.
    const measured = slot === 'AUDIO_TRANSCRIBE' && selection.provider === 'openai' && !failure &&
      data && !providerAudioDuration(data) ? await measureUpload(prepared.media) : null;
    const usage = failure?.code === 'AI_CONNECTIVITY_UNAVAILABLE' ?
      {input_tokens:0,output_tokens:0,cached_tokens:0,cost_usd:0,cost_cny:0,billed:false} :
      usageFor(c,selection,data,mode,{slot,measured});
    const latency_ms = Math.round(performance.now()-start);
    record({...info,status:failure ? 'failed' : 'succeeded',error:failure?.code,latency_ms,usage});
    if (failure) throw failure;
    return {...info,ok:true,text,json,usage,latency_ms};
  }
  return {runAI,listAvailableModels,saveSlotPreference,getRouting,gatewayHealth,
    gatewayPrivacyAudit:async()=>(await reports(store,mode,undefined,undefined,true)).privacy_audit};
}

// Injection is explicitly test-only; it cannot use the live credentials or store.
export function createTestGateway({config,store,transport}) {
  if (!object(config) || !store || typeof transport !== 'function') fail('AI_TEST_CONFIGURATION_INVALID');
  if (relayMode(config)) return createRelayClient(config);
  return makeGateway({mode:'transport_test',config:()=>config,store,transport});
}
export function createProviderHost({requireProxyFor}={}) {
  const c=loadProtectedConfig(root);
  if (relayMode(c)) fail('AI_RELAY_HOST_CANNOT_CHAIN');
  if (requireProxyFor && !connection(c,requireProxyFor).proxy) fail('AI_PROXY_REQUIRED');
  return makeGateway({mode:'live',config:()=>c,store:new FileStore(root,'live'),transport:httpsTransport});
}
function active() {
  const mode = process.env.MONAD_AI_MODE || 'live';
  if (!['deterministic_stub','live'].includes(mode)) fail('AI_MODE_INVALID');
  const c=mode==='deterministic_stub' ? stubConfig() : loadProtectedConfig(root);
  if (relayMode(c)) return createRelayClient(c);
  return makeGateway({mode,config:()=>c,
    store:new FileStore(root,mode),transport:httpsTransport});
}
export const runAI = async args => active().runAI(args);
export const listAvailableModels = async provider => active().listAvailableModels(provider);
export const listModels = listAvailableModels;
export const saveSlotPreference = async (slot,provider,model) => active().saveSlotPreference(slot,provider,model);
export const getRouting = async (deskScope) => active().getRouting(deskScope);
export const gatewayHealth = async () => {
  try { return await active().gatewayHealth(); } catch(error) {
    return {ok:false,mode:process.env.MONAD_AI_MODE || 'live',configured:false,error:safeFailure(error).code,
      providers:healthProviders({providers:{}},'live'),slots:[...slots]};
  }
};
export const gatewayPrivacyAudit = async () => active().gatewayPrivacyAudit();

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    let length = 0; const chunks = [];
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > 21*1024*1024) fail('AI_INPUT_TOO_LARGE');
      chunks.push(chunk);
    }
    const args = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    let result;
    switch(args.action) {
      case 'runAI': result = await runAI(args.request); break;
      case 'listAvailableModels': result = await listAvailableModels(args.provider); break;
      case 'saveSlotPreference': result = await saveSlotPreference(args.slot,args.provider,args.model); break;
      case 'getRouting': result = await getRouting(args.desk); break;
      case 'gatewayHealth': result = await gatewayHealth(); break;
      case 'gatewayPrivacyAudit': result = await gatewayPrivacyAudit(); break;
      default: fail('AI_ACTION_INVALID');
    }
    process.stdout.write(JSON.stringify({ok:true,result}));
  } catch(error) {
    process.stdout.write(JSON.stringify({ok:false,error:safeFailure(error).code})); process.exitCode = 1;
  }
}

