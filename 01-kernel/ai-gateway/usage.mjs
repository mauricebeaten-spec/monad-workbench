import {modelId, own, fail} from './protocol.mjs';
import {providerAudioDuration} from './audio-duration.mjs';

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const rate = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
export function prices(config, {provider,model}) {
  const p = config.providers[provider];
  const rates = own(p?.usd_per_1m_tokens,model);
  const minute = own(p?.usd_per_audio_minute,model);
  const standardAudio = provider === 'openai' && ['gpt-transcribe','gpt-4o-transcribe','whisper-1'].includes(model);
  return {currency:'USD',per_tokens:1000000,input:rate(rates?.input),output:rate(rates?.output),cached:rate(rates?.cached),
    usd_per_audio_minute:minute === undefined && standardAudio ? 0.006 : rate(minute)};
}
function fxRate(config) {
  const value = [config?.routing_policy?.usd_to_cny,config?.billing?.usd_to_cny,config?.network?.usd_to_cny,
    config?.usd_to_cny].find(v=>rate(v) > 0);
  return {fx_rate_used:value ?? 7.25,fx_rate_source:value === undefined ? 'baseline' : 'configured'};
}
function tariffModel(selection, reported, table) {
  if (reported == null || reported === selection.model) return selection.model;
  if (!modelId(reported)) return null;
  if (own(table,reported) === undefined && reported.startsWith(selection.model+'-') &&
      reported.length > selection.model.length+1) return selection.model;
  return reported;
}
export function usageFor(config, selection, data, mode, {slot, measured}={}) {
  if (mode === 'deterministic_stub') return {input_tokens:0,output_tokens:0,cached_tokens:0,cost_usd:0,cost_cny:0,billed:false};
  const u = data?.usage || data?.usageMetadata || {};
  const input = count(u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount);
  const googleTotal = count(u.totalTokenCount);
  const output = count(u.completion_tokens ?? u.output_tokens ??
    (googleTotal !== null && input !== null ? googleTotal - input :
      count(u.candidatesTokenCount) === null ? null : u.candidatesTokenCount + (u.thoughtsTokenCount ?? 0)));
  const cached = count(u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens ?? u.cachedContentTokenCount ?? 0);
  const reported = data?.model ?? data?.modelVersion;
  const provider = config.providers[selection.provider];
  const billingModel = tariffModel(selection,reported,provider?.usd_per_1m_tokens);
  const r = billingModel ? prices(config,{provider:selection.provider,model:billingModel}) : {};
  const tokenCost = input !== null && output !== null && cached !== null && cached <= input && r.input != null && r.output != null
    && (!cached || r.cached !== null) ? ((input-cached)*r.input + cached*(r.cached ?? 0) + output*r.output)/1e6 : null;
  const audio = slot === 'AUDIO_TRANSCRIBE';
  const duration = audio ? providerAudioDuration(data) ?? measured : null;
  const minuteModel = audio && tariffModel(selection,reported,provider?.usd_per_audio_minute);
  const minute = minuteModel ? prices(config,{provider:selection.provider,model:minuteModel}).usd_per_audio_minute : null;
  const byMinute = duration?.seconds > 0 && minute !== null;
  const cost = byMinute ? duration.seconds / 60 * minute : tokenCost;
  const fx = fxRate(config);
  return {input_tokens:input,output_tokens:output,cached_tokens:cached,cost_usd:cost,
    cost_cny:cost === null ? null : cost*fx.fx_rate_used,...fx,
    billing_basis:byMinute ? 'audio_minutes' : tokenCost !== null ? 'tokens' : null,
    audio_seconds:duration?.seconds ?? null,duration_source:duration?.source ?? null,usd_per_audio_minute:minute,
    billed:mode === 'live' ? null : false};
}
function counters() {
  return {calls:0,input_tokens:0,output_tokens:0,known_cost_usd:0,known_cost_cny:0,unknown_cost_calls:0,unknown_cny_calls:0};
}
function pool() {
  return {...counters(),by_provider:Object.fromEntries(['openai','gemini','bailian'].map(p=>[p,counters()]))};
}
function reportFields(row) {
  // Do not retain original rows, arbitrary extension payloads or error text.
  const {at,desk,slot,provider,model,mode,status,model_used,requested_model,
    provider_reported_model,model_attribution,latency_ms,usage} = row;
  const kept = {at,desk,slot,provider,model,mode,status,model_used,requested_model,
    provider_reported_model,model_attribution,latency_ms,usage:null};
  if (usage) {
    const {input_tokens,output_tokens,cost_usd,cost_cny,fx_rate_used,fx_rate_source,
      audio_seconds,duration_source,billing_basis,usd_per_audio_minute} = usage;
    kept.usage = {input_tokens,output_tokens,cost_usd,cost_cny,fx_rate_used,fx_rate_source,
      audio_seconds,duration_source,billing_basis,usd_per_audio_minute};
  }
  return kept;
}
// Keep the synchronous API for small in-memory callers. The gateway drives
// the same iterator cooperatively between file blocks and aggregation batches.
export function summarize(rows, mode, deskScope, config) {
  const steps = summarizeBatches([rows],mode,deskScope,config);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}
export function* summarizeBatches(batches,mode,deskScope,config) {
  const latest = new Map();
  for (const rows of batches) {
    for (const row of rows) {
      if (deskScope !== undefined && row.desk !== deskScope) continue;
      if (row.mode !== mode || !row.request_id || !['openai','gemini','bailian'].includes(row.provider)) continue;
      // Keep a terminal receipt if a duplicated intent is appended after it.
      const previous = latest.get(row.request_id);
      if (previous && (previous.desk !== row.desk || previous.provider !== row.provider))
        fail('AI_LEDGER_CORRUPT');
      if (row.status === 'pending' && previous) continue;
      latest.set(row.request_id,reportFields(row));
    }
    yield;
  }
  const ordered = [];
  const total = pool(), desks = new Map();
  const fallback = fxRate(config);
  function costs(usage) {
    const usd = rate(usage?.cost_usd), cny = rate(usage?.cost_cny);
    if (cny === null && usd !== null) {
      const savedRate = rate(usage?.fx_rate_used);
      const fx = savedRate > 0 ? savedRate : fallback.fx_rate_used;
      return {cost_usd:usd,cost_cny:usd*fx,fx_rate_used:fx,
        fx_rate_source:savedRate > 0 ? 'receipt' : fallback.fx_rate_source+'_on_read'};
    }
    return {cost_usd:usd,cost_cny:cny,fx_rate_used:usage?.fx_rate_used ?? null,fx_rate_source:usage?.fx_rate_source ?? null};
  }
  for (const row of latest.values()) {
    const {cost_usd,cost_cny} = costs(row.usage);
    const targets = [total,total.by_provider[row.provider]];
    if (typeof row.desk === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/.test(row.desk)) {
      if (!desks.has(row.desk)) desks.set(row.desk,pool());
      const desk=desks.get(row.desk);
      targets.push(desk,desk.by_provider[row.provider]);
    }
    for (const c of targets) {
      c.calls++;
      c.input_tokens += row.usage?.input_tokens ?? 0;
      c.output_tokens += row.usage?.output_tokens ?? 0;
      if (cost_usd === null) c.unknown_cost_calls++; else c.known_cost_usd += cost_usd;
      if (cost_cny === null) c.unknown_cny_calls++; else c.known_cost_cny += cost_cny;
    }
    if (!Number.isSafeInteger(total.input_tokens) || !Number.isSafeInteger(total.output_tokens) ||
        !Number.isFinite(total.known_cost_usd) || !Number.isFinite(total.known_cost_cny)) fail('AI_LEDGER_CORRUPT');
    if (total.calls % 2048 === 0) yield;
    // Only the most recent thirty are displayed. Keep the first-seen order
    // for equal timestamps, as in the previous stable sort.
    if (ordered.length === 30 && ordered[29].at.localeCompare(row.at) >= 0) continue;
    let lo = 0, hi = ordered.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ordered[mid].at.localeCompare(row.at) < 0) hi = mid;
      else lo = mid + 1;
    }
    ordered.splice(lo,0,row);
    if (ordered.length > 30) ordered.pop();
  }
  const receipt = r=>({
    at:r.at,desk:r.desk,slot:r.slot,provider:r.provider,model:r.model_used ?? r.model,mode:r.mode,status:r.status,
    requested_model:r.requested_model ?? r.model,provider_reported_model:r.provider_reported_model ?? null,
    model_attribution:r.model_attribution ?? null,
    latency_ms:r.latency_ms ?? null,input_tokens:r.usage?.input_tokens ?? null,output_tokens:r.usage?.output_tokens ?? null,
    ...costs(r.usage),audio_seconds:r.usage?.audio_seconds ?? null,duration_source:r.usage?.duration_source ?? null,
    billing_basis:r.usage?.billing_basis ?? null,usd_per_audio_minute:r.usage?.usd_per_audio_minute ?? null
  });
  const recent=ordered.map(receipt);
  return {currency:'USD',...total,by_desk:Object.fromEntries(desks),recent};
}

