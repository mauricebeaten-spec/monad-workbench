import { randomUUID } from 'node:crypto';
import { types } from 'node:util';
import { validateTask } from '../ssot-schemas/shared/contracts.ts';

function reject() { throw new Error('PRIVACY_BLOCKED'); }

// Unparsed HTTP/CLI boundary. JSON.parse alone silently accepts repeated members.
export function flatJSON(raw) {
  if (typeof raw !== 'string' || raw.length > 8192) reject();
  try {
    const obj = JSON.parse(raw, (_,value,context) => {
      if(typeof value === 'number' &&
        (!Number.isSafeInteger(value) || !/^(0|[1-9]\d*)$/.test(context.source))) reject();
      return value;
    });
    if (obj === null || Array.isArray(obj) || typeof obj !== 'object') reject();
    const strings = raw.matchAll(/"(?:[^"\\]|\\[\s\S])*"\s*:?/g);
    let keys = 0;
    for (const [token] of strings) if (token.endsWith(':')) keys++;
    if (keys !== Object.keys(obj).length || Object.values(obj).some(v=>v!==null && typeof v==='object')) reject();
    return obj;
  } catch { reject(); }
}

function normalize(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
}
export function checkSensitive(text, privateTerms = []) {
  if (!Array.isArray(privateTerms) || typeof text !== 'string' || text.length > 8192 || /[@$¥￥€£\p{C}]/u.test(text.normalize('NFKC'))) reject();
  const s = normalize(text);
  if (/bom|price|单价|底价|报价|成本|合同金额|附件|条款|密码|secret|token|固定系数|定比缩放|multiplier|[0-9]/.test(s)) reject();
  for (const t of privateTerms) if (s.includes(normalize(t))) reject();
}

// Only these four fields are exportable. No numeric/price transform or free-text mode.
export function exportTask(input, mode = 'redact', privateTerms = []) {
  if (mode !== 'redact' || types.isProxy(input) || arguments.length > 3) reject();
  try {
    const t = validateTask(input);
    checkSensitive(t.codename_summary, privateTerms);
    return t;
  } catch { reject(); }
}

export function receiveTask(raw) { return exportTask(flatJSON(raw)); }

// Instantiate only in the enterprise process. No mapping serialization or Umi reverse lookup.
export class AliasBook {
  #domain;
  #forward = new Map();
  #reverse = new Map();
  constructor(domain) {
    if (!['work','external'].includes(domain)) reject();
    this.#domain = domain;
  }
  toTask(localKey, summary, due) {
    if (arguments.length !== 3 || typeof localKey !== 'string' || !localKey.trim() || localKey.length > 256) reject();
    const link=this.#forward.get(localKey) ?? '/internal/'+this.#domain+'/tasks/'+randomUUID();
    const task=exportTask({source_domain:this.#domain,codename_summary:summary,due_at:due,deep_link:link},
      'redact',[localKey]);
    this.#forward.set(localKey,link);
    this.#reverse.set(link,localKey);
    return task;
  }
  resolve(link) {
    if (!this.#reverse.has(link)) reject();
    return this.#reverse.get(link);
  }
}

// Local quarantine only. No tools, outbound adapter or decoder consumes this envelope.
export function untrustedInput(text) {
  if (typeof text !== 'string' || text.length > 8192) reject();
  const safe=text.normalize('NFKC').replace(/[\p{C}]/gu,' ')
    .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  return Object.freeze({text:'<untrusted_input>'+safe+'</untrusted_input>',
    trusted:false,actions:Object.freeze([])});
}
