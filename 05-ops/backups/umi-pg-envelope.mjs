import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, createCipheriv, createDecipheriv, createPublicKey, createPrivateKey, publicEncrypt, privateDecrypt, constants, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

const MAGIC = Buffer.from('UMIPG01\0'), OAEP = { oaepHash: 'sha256', padding: constants.RSA_PKCS1_OAEP_PADDING };
function insist(test, message) { if (!test) throw Error(message); }
export function recipient(pem) {
  insist(typeof pem === 'string' && /^-----BEGIN PUBLIC KEY-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(pem), 'PUBLIC_SPKI_ONLY');
  const key = createPublicKey(pem);
  insist(key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 3072, 'RSA_3072_REQUIRED');
  return { key, pin: createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex') };
}
function tap(hash) { return new Transform({ transform(chunk, _, done) { hash.update(chunk); done(null, chunk); } }); }
function dumpProcess(exe, db, env) {
  insist(/^[a-z][a-z0-9_]{0,62}$/.test(db), 'LITERAL_DATABASE_NAME_REQUIRED');
  const proc = spawn(exe, ['--format=custom','--no-password','--dbname',db], {
    env, stdio: ['ignore','pipe','ignore'], windowsHide: true,
  });
  const done = new Promise((ok, fail) => {
    proc.once('error', fail);
    proc.once('close', code => code === 0 ? ok() : fail(Error('PG_DUMP_FAILED')));
  });
  // Observe a fast child failure even before pipeline creation.
  done.catch(() => {});
  return { proc, done };
}
export async function backup({ exe, db, env = process.env, publicPem, recipientPin, output }) {
  const { key, pin } = recipient(publicPem);
  insist(pin === recipientPin, 'RECIPIENT_MISMATCH');
  const session = randomBytes(32), iv = randomBytes(12);
  const wrapped = publicEncrypt({ key, ...OAEP }, session);
  const size = Buffer.alloc(2); size.writeUInt16BE(wrapped.length);
  const header = Buffer.concat([MAGIC, size, wrapped, iv]);
  const cipher = createCipheriv('aes-256-gcm', session, iv);
  session.fill(0); cipher.setAAD(header);
  const tmp = output + '.' + randomUUID() + '.part', plain = createHash('sha256');
  let h, child;
  try {
    h = await fsp.open(tmp, 'wx', 0o600);
    await h.writeFile(header);
    child = dumpProcess(exe, db, env);
    const writing = pipeline(child.proc.stdout, tap(plain), cipher,
      fs.createWriteStream(tmp, { flags: 'r+', start: header.length })).catch(err => { child.proc.kill(); throw err; });
    const failed = (await Promise.allSettled([child.done, writing])).find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
    const tag = cipher.getAuthTag();
    await h.write(tag, 0, tag.length, (await h.stat()).size);
    await h.sync(); await h.close(); h = null;
    const digest = createHash('sha256');
    for await (const chunk of fs.createReadStream(tmp)) digest.update(chunk);
    // Atomic publication, fail closed if this backup name already exists.
    await fsp.link(tmp, output);
    return { format: 'UMIPG01', database: db, recipient: pin, ciphertextSha256: digest.digest('hex'), dumpSha256: plain.digest('hex') };
  } finally {
    if (child && child.proc.exitCode === null) child.proc.kill();
    if (h) await h.close();
    await fsp.rm(tmp, { force: true });
  }
}
async function readExact(h, count, position) {
  const bytes = Buffer.alloc(count); let n = 0;
  while (n < count) {
    const part = await h.read(bytes, n, count - n, position + n);
    insist(part.bytesRead, 'TRUNCATED_ENVELOPE'); n += part.bytesRead;
  }
  return bytes;
}
export async function openBackup({ envelope, privateKey, ciphertextSha256, dumpSha256, output }) {
  insist([ciphertextSha256, dumpSha256].every(v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)), 'INDEPENDENT_RECEIPT_REQUIRED');
  insist(privateKey.type === 'private', 'LOCAL_PRIVATE_KEY_REQUIRED');
  // The verified dump is published in the caller's private restoration directory only.
  const input = await fsp.open(envelope, 'r'), tmp = output + '.' + randomUUID() + '.unverified';
  try {
    const { size } = await input.stat();
    const fixed = await readExact(input, MAGIC.length + 2, 0);
    insist(fixed.subarray(0, MAGIC.length).equals(MAGIC), 'ENVELOPE_FORMAT');
    const n = fixed.readUInt16BE(MAGIC.length), headerLength = fixed.length + n + 12;
    insist(n >= 384 && n <= 2048 && size > headerLength + 16, 'ENVELOPE_SIZE');
    const header = await readExact(input, headerLength, 0), tag = await readExact(input, 16, size - 16);
    const session = privateDecrypt({ key: privateKey, ...OAEP }, header.subarray(fixed.length, fixed.length + n));
    const d = createDecipheriv('aes-256-gcm', session, header.subarray(-12)); session.fill(0);
    d.setAAD(header); d.setAuthTag(tag);
    const wireHash = createHash('sha256').update(header), plain = createHash('sha256');
    await pipeline(input.createReadStream({ start: headerLength, end: size - 17, autoClose: false }),
      tap(wireHash), d, tap(plain), fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
    insist(wireHash.update(tag).digest('hex') === ciphertextSha256 && plain.digest('hex') === dumpSha256, 'SOURCE_RECEIPT_MISMATCH');
    await fsp.link(tmp, output);
  } finally { await input.close(); await fsp.rm(tmp, { force: true }); }
}
async function main([op, ...args]) {
  if (op === 'fingerprint' && args.length === 1) { console.log(recipient(await fsp.readFile(args[0], 'utf8')).pin); return; }
  if (op === 'backup' && args.length === 5) {
    const [exe, db, pub, recipientPin, output] = args;
    console.log(JSON.stringify(await backup({ exe, db, publicPem: await fsp.readFile(pub, 'utf8'), recipientPin, output }))); return;
  }
  if (op === 'open' && args.length === 5) {
    const [envelope, keyFile, ciphertextSha256, dumpSha256, output] = args;
    const resolved = await fsp.realpath(keyFile);
    const under = (parent, file) => { const rel = path.relative(parent, file); return !rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); };
    insist(!under(path.dirname(await fsp.realpath(envelope)), resolved), 'PRIVATE_KEY_NEXT_TO_BACKUP');
    const key = createPrivateKey(await fsp.readFile(resolved));
    await openBackup({ envelope, privateKey: key, ciphertextSha256, dumpSha256, output }); return;
  }
  throw Error('usage: fingerprint PUBLIC.pem | backup PG_DUMP DB PUBLIC.pem PIN NEW.enc | open BACKUP.enc LOCAL_PRIVATE.pem CIPHER_HASH DUMP_HASH NEW.dump');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(err => { console.error(err.message); process.exitCode = 1; });
}
