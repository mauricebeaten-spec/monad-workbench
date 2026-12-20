import * as shared from './gateway.mjs';
import {matchesSlot, slots} from './protocol.mjs';

const labels = {
  FAST_TRIAGE:'高频初筛', DEEP_REASONING_AND_LEGAL:'深度研究与审查',
  BILINGUAL_COPY_AND_ROLEPLAY:'多语种文案与对练', VISION_OCR_AND_INSPECTION:'图像识别与核验',
  AUDIO_TRANSCRIBE:'语音转写',
};
function modelEntry(provider,model) {
  return {provider,model,slots:slots.filter(slot => matchesSlot(slot,model))};
}
function routeChoices(items) {
  const choices = new Map();
  for (const {provider,model} of items) choices.set(provider+':'+model,{provider,model});
  return [...choices.values()];
}

// The shared kernel owns transport, privacy, price accounting, catalog and preferences.
// This adapter only translates the field names used by the domain desk.
export function adaptGateway(core) {
  async function getRouting(deskScope) {
    const routing = await core.getRouting(deskScope);
    const catalog = Object.fromEntries(Object.entries(routing.providers)
      .filter(([provider,p]) => ['openai','gemini'].includes(provider) && p.enabled)
      .map(([provider,p]) => [provider,p.models.map(model=>modelEntry(provider,model))]));
    const entries = Object.entries(routing.slots).map(([slot,config])=>{
      const selected={provider:config.provider,model:config.model};
      const available=Object.values(catalog).flat().filter(entry=>entry.slots.includes(slot));
      const keys=new Set(available.map(entry=>entry.provider+':'+entry.model));
      const choices=routeChoices([selected,config.default,...config.step_up_choices,...available])
        .filter(route=>keys.has(route.provider+':'+route.model));
      return [slot,{...config,label:labels[slot],selected,choices}];
    });
    return {...routing,slots:Object.fromEntries(entries),catalog};
  }
  async function listModels(provider) {
    const result=await core.listAvailableModels(provider);
    return {...result,models:result.models.map(model=>modelEntry(provider,model)),
      refreshed_at:result.mode==='deterministic_stub' ? null : new Date().toISOString()};
  }
  function setRoute(slot,{provider,model}) {
    return core.saveSlotPreference(slot,provider,model);
  }
  async function runAI({slot,instruction,input,override,schema,media,media_privacy,content_kind,local_only,effort='low',classification,desk='kernel',allowEmergency=false}) {
    const request = {slot,system:instruction,input,override,schema,reasoning_effort:effort,classification,desk,
      media_privacy,content_kind,local_only,allow_emergency_fallback:allowEmergency===true};
    if (media !== undefined && media !== null) {
      const mediaField = slot === 'VISION_OCR_AND_INSPECTION' ? 'image' : slot === 'AUDIO_TRANSCRIBE' ? 'audio' : null;
      if (!mediaField) throw new shared.GatewayError('AI_SLOT_MEDIA_MISMATCH');
      request[mediaField] = {mime:media.mime_type,data:media.data_base64};
    }
    const result = await core.runAI(request);
    return {...result,data:result.json,provider:result.provider_used,model:result.model_used,elapsed_ms:result.latency_ms};
  }
  return {getRouting,listModels,setRoute,runAI};
}
export const {getRouting,listModels,setRoute,runAI} = adaptGateway(shared);
