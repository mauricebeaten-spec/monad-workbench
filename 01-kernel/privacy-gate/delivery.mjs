import {createHash, createHmac, timingSafeEqual} from 'node:crypto';
import {receiveTask} from './gate.mjs';

// Transport identity is outside the four-field business envelope. The ERP and
// the commercial desk share an enterprise, but never share a signing key.
export const publishers = Object.freeze({
  work: {domain:'work', labels:['复核跟进事项','复核提案','复核合同']},
  ops: {domain:'work', labels:['核验批次']},
  external: {domain:'external', labels:['复核合同','核对预算','核验标签','紧急复核']},
  radar: {domain:'work', labels:[]}
});
export const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex');
export function publisherFor(task) {
  return Object.keys(publishers).find(key => {
    const p = publishers[key];
    return p.domain === task.source_domain && p.labels.includes(task.codename_summary);
  });
}
export function deliveredTask(raw, source) {
  const task = receiveTask(raw);
  if (!Object.hasOwn(publishers, source) || publisherFor(task) !== source) throw Error('SOURCE_SCOPE');
  return task;
}
// Send the same bytes, stamp and signature again after an uncertain receipt.
export function signature(key, source, kind, stamp, bytes) {
  if (!/^[a-f0-9]{64}$/i.test(key ?? '') || !Object.hasOwn(publishers,source) ||
      !['tasks','runs'].includes(kind) || !/^\d{13}$/.test(stamp)) throw Error('SIGNATURE_INPUT');
  return createHmac('sha256',Buffer.from(key,'hex')).update(['umi-v1',source,kind,stamp,fingerprint(bytes)].join('\n')).digest('hex');
}
export function verifyDelivery(keys, source, kind, stamp, signed, bytes, now=Date.now()) {
  if (!Object.hasOwn(keys,source) || typeof signed !== 'string' || !/^[a-f0-9]{64}$/.test(signed) ||
      typeof stamp !== 'string' || Math.abs(now-Number(stamp)) > 300000) throw Error('AUTH_REQUIRED');
  const expected = signature(keys[source],source,kind,stamp,bytes);
  if (!timingSafeEqual(Buffer.from(signed,'hex'),Buffer.from(expected,'hex'))) throw Error('AUTH_REQUIRED');
}
