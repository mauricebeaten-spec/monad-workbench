export class GatewayError extends Error {
  constructor(code) { super(code); this.name = 'GatewayError'; this.code = code; }
}
export const fail = code => { throw new GatewayError(code); };
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const own = (obj, key) => object(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined;

const pairs = {
  FAST_TRIAGE: ['openai:gpt-6-luna', 'gemini:gemini-3.8-flash', 'gemini:gemini-4-hydrogen', 'openai:gpt-6.2-sol'],
  DEEP_REASONING_AND_LEGAL: ['openai:gpt-6.2-sol', 'openai:gpt-6.2-astra', 'gemini:gemini-4-neon', 'gemini:gemini-4-argon', 'gemini:gemini-4-carbon'],
  BILINGUAL_COPY_AND_ROLEPLAY: ['gemini:gemini-4-hydrogen', 'gemini:gemini-4-neon', 'openai:gpt-6.2-sol', 'openai:gpt-6.2-astra', 'gemini:gemini-4-carbon'],
  VISION_OCR_AND_INSPECTION: ['gemini:gemini-3.8-flash', 'gemini:gemini-4-hydrogen', 'gemini:gemini-4-neon', 'openai:gpt-6.2-sol'],
  AUDIO_TRANSCRIBE: ['openai:gpt-transcribe', 'gemini:gemini-3.5-transcribe', 'openai:gpt-4o-transcribe']
};
export const slots = Object.freeze(Object.keys(pairs));
export const modelId = model => typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,139}$/.test(model);
export function route(value) {
  const pair = typeof value === 'string' ? value.split(':') : [];
  const provider = pair[0] || value?.provider;
  const model = pair[1] || value?.model;
  if (!['openai', 'gemini'].includes(provider) || !modelId(model)) fail('AI_ROUTE_NOT_ALLOWED');
  return {provider, model};
}
export function defaults(slot) {
  if (!slots.includes(slot)) fail('AI_SLOT_INVALID');
  return pairs[slot].map(route);
}
export const audioModel = model => /transcrib|whisper/i.test(model);
export const dialogueModel = model => modelId(model) && !/(embed|tts|imagen|veo-|imagegen|image-generation|gpt-image|dall-e|moderation|realtime|native-audio|computer-use|robotics|deep-research|codex|instruct|babbage|davinci|aqa|lyria|sora|asr)/i.test(model);
export function matchesSlot(slot, model) {
  return dialogueModel(model) && (slot === 'AUDIO_TRANSCRIBE' ? audioModel(model) : !audioModel(model));
}

const localKeywords = ['minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems'];
const upstreamKeys = ['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'description'];
const types = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];
// The shared subset covers the structure supported by both providers. Validate local
// size/range constraints after generation even if the provider cannot enforce them.
export function wireSchema(s, depth = 0) {
  if (!object(s) || !types.includes(s.type) || depth > 12 ||
      Object.keys(s).some(k => ![...localKeywords, ...upstreamKeys].includes(k))) fail('AI_SCHEMA_UNSUPPORTED');
  const out = {type:s.type};
  if (s.description !== undefined) {
    if (typeof s.description !== 'string' || s.description.length > 1000) fail('AI_SCHEMA_INVALID');
    out.description = s.description;
  }
  if (s.enum !== undefined) {
    if (!Array.isArray(s.enum) || !s.enum.length || s.enum.some(v => typeof v === 'object' && v !== null)) fail('AI_SCHEMA_INVALID');
    out.enum = s.enum;
  }
  for (const k of localKeywords) if (s[k] !== undefined && !Number.isFinite(s[k])) fail('AI_SCHEMA_INVALID');
  if (s.type === 'object') {
    if (!object(s.properties) || Object.keys(s.properties).length > 100 ||
        s.additionalProperties === true || (s.required !== undefined && !Array.isArray(s.required))) fail('AI_SCHEMA_INVALID');
    const keys = Object.keys(s.properties);
    if ((s.required || []).some(k => !keys.includes(k))) fail('AI_SCHEMA_INVALID');
    // OpenAI strict object schema requires all declared properties to be required.
    if (keys.some(k => !s.required?.includes(k))) fail('AI_SCHEMA_OPTIONAL_UNSUPPORTED');
    out.properties = Object.fromEntries(keys.map(k => [k,wireSchema(s.properties[k], depth + 1)]));
    out.required = keys;
    out.additionalProperties = false;
  }
  if (s.type === 'array') out.items = wireSchema(s.items, depth + 1);
  return out;
}
export function conforms(value, s) {
  if (s.enum && !s.enum.includes(value)) return false;
  switch (s.type) {
    case 'object':
      return object(value) && Object.keys(value).every(k => Object.hasOwn(s.properties, k)) &&
        Object.entries(s.properties).every(([k, sub]) => Object.hasOwn(value, k) && conforms(value[k], sub));
    case 'array':
      return Array.isArray(value) && value.length >= (s.minItems ?? 0) && value.length <= (s.maxItems ?? Infinity) &&
        value.every(v => conforms(v, s.items));
    case 'string': return typeof value === 'string' && [...value].length >= (s.minLength ?? 0) && [...value].length <= (s.maxLength ?? Infinity);
    case 'integer':
    case 'number': return Number.isFinite(value) && (s.type === 'number' || Number.isInteger(value)) &&
        value >= (s.minimum ?? -Infinity) && value <= (s.maximum ?? Infinity);
    case 'null': return value === null;
    case 'boolean': return typeof value === 'boolean';
    default: return false;
  }
}
export function stubObject(s) {
  if (s.enum) return s.enum[0];
  switch (s.type) {
    case 'object': return Object.fromEntries(Object.entries(s.properties).map(([k,v]) => [k,stubObject(v)]));
    case 'array': return Array.from({length:Math.min(32,Math.max(0,s.minItems || 0))}, () => stubObject(s.items));
    case 'boolean': return false;
    case 'null': return null;
    case 'number':
    case 'integer': return s.minimum ?? Math.min(0, s.maximum ?? 0);
    default: return '离线样例'.padEnd(Math.min(8192,s.minLength || 0),'样').slice(0, s.maxLength ?? 8192);
  }
}

