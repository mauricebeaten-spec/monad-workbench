import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { check, decrypt, derive, encrypt, MAX_ENTRIES, openStore } from './obsidian-sync-store.mjs';

const MAX_WIRE = 9 * 1024 * 1024, WINDOW_MS = 60000;
const token = () => randomBytes(16).toString('hex');
const noncePattern = /^[0-9a-f]{32}$/, revPattern = /^[0-9a-f]{64}$/;
const exec = promisify(execFile);
async function requireDirect(host) {
  if (host === '127.0.0.1') return;
  async function direct() {
    const { stdout } = await exec('tailscale', ['status', '--json'], { timeout: 4000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    const status = JSON.parse(stdout);
    const peer = Object.values(status.Peer ?? {}).find(p => p.TailscaleIPs?.includes(host));
    return status.BackendState === 'Running' && peer?.Online && peer.CurAddr && !peer.PeerRelay;
  }
  if (await direct()) return;
  await exec('tailscale', ['ping', '--c=3', '--timeout=2s', '--until-direct', host], { timeout: 8000, windowsHide: true });
  check(await direct(), 'DIRECT_PEER_REQUIRED');
}
function privateHost(host) {
  if (net.isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number);
  return host === '127.0.0.1' || (a === 100 && b >= 64 && b <= 127);
}
function address(host, port, ephemeral = false) {
  check(privateHost(host) && Number.isInteger(port) && port >= (ephemeral ? 0 : 1) && port <= 65535, 'PRIVATE_IPV4_REQUIRED');
}
function fields(v, keys) {
  check(v && typeof v === 'object' && Object.keys(v).sort().join(',') === keys.split(' ').sort().join(','), 'MESSAGE_FIELDS');
}
function pack(key, purpose, value) {
  const c = encrypt(derive(key, 'wire/' + purpose), Buffer.from(JSON.stringify(value)), purpose);
  const mac = createHmac('sha256', derive(key, 'mac/' + purpose)).update(c).digest();
  return Buffer.concat([mac, c]);
}
function unpack(key, purpose, wire) {
  check(wire.length >= 60 && wire.length <= MAX_WIRE, 'MESSAGE_LENGTH');
  const c = wire.subarray(32), mac = createHmac('sha256', derive(key, 'mac/' + purpose)).update(c).digest();
  check(timingSafeEqual(wire.subarray(0, 32), mac), 'MESSAGE_AUTH');
  return JSON.parse(decrypt(derive(key, 'wire/' + purpose), c, purpose).toString('utf8'));
}
async function readBody(stream) {
  const chunks = []; let size = 0;
  for await (const part of stream) {
    size += part.length; check(size <= MAX_WIRE, 'MESSAGE_LENGTH'); chunks.push(part);
  }
  return Buffer.concat(chunks);
}
export function startListener(store, key, host, port, expectedPeer = '127.0.0.1') {
  address(host, port, true);
  check(privateHost(expectedPeer) && (host === '127.0.0.1') === (expectedPeer === '127.0.0.1'), 'PEER_SCOPE');
  const session = token(), used = new Map();
  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 15000 }, async (req, res) => {
    req.setTimeout(15000, () => req.destroy());
    try {
      check(req.socket.remoteAddress === expectedPeer, 'PEER_ADDRESS');
      await requireDirect(expectedPeer);
      if (req.method === 'GET' && req.url === '/session') {
        res.setHeader('Cache-Control', 'no-store'); res.end(session); return;
      }
      check(req.method === 'POST' && req.url === '/sync', 'ROUTE');
      const msg = unpack(key, 'request', await readBody(req));
      fields(msg, 'session nonce ts op args');
      const now = Date.now();
      check(msg.session === session && noncePattern.test(msg.nonce) && Number.isSafeInteger(msg.ts) &&
        Math.abs(now - msg.ts) <= WINDOW_MS, 'STALE_REQUEST');
      for (const [n, expires] of used) if (expires < now) used.delete(n);
      check(!used.has(msg.nonce) && used.size < 32000, 'REPLAY');
      used.set(msg.nonce, msg.ts + WINDOW_MS);
      const { args, op } = msg;
      let result;
      if (op === 'manifest') { fields(args, ''); result = store.manifest(); }
      else if (op === 'get') { fields(args, 'id rev'); result = store.get(args.id, args.rev); }
      else if (op === 'put') { fields(args, 'id rev expected raw'); store.put(args.id, args.expected, args.rev, args.raw); result = true; }
      else if (op === 'ack') { fields(args, 'id rev'); store.ack(args.id, args.rev); result = true; }
      else throw Error('UNKNOWN_OPERATION');
      const response = pack(key, 'response', { session, nonce: msg.nonce, result });
      check(response.length <= MAX_WIRE, 'RESPONSE_LIMIT');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(response);
    } catch { if (!res.headersSent) res.writeHead(409); res.end(); }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
async function request(host, port, method, route, body) {
  await requireDirect(host);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: host, port, path: route, method, agent: false,
      signal: AbortSignal.timeout(30000), headers: body ? { 'Content-Length': body.length } : {} }, async res => {
      try { check(res.statusCode === 200, 'PEER_REJECTED'); resolve(await readBody(res)); }
      catch (err) { res.destroy(); reject(err); }
    });
    req.on('error', reject);
    req.end(body);
  });
}
export async function synchronize(store, key, host, port) {
  address(host, port);
  const session = (await request(host, port, 'GET', '/session')).toString();
  check(noncePattern.test(session), 'SESSION_FORMAT');
  const call = async (op, args) => {
    const nonce = token();
    const body = pack(key, 'request', { session, nonce, ts: Date.now(), op, args });
    const reply = unpack(key, 'response', await request(host, port, 'POST', '/sync', body));
    fields(reply, 'nonce result session');
    check(reply.session === session && reply.nonce === nonce, 'RESPONSE_BINDING');
    return reply.result;
  };
  const local = store.manifest(), remote = await call('manifest', {});
  const names = new Map();
  function index(rows) {
    check(Array.isArray(rows) && rows.length <= MAX_ENTRIES, 'MANIFEST_LIMIT');
    const result = new Map();
    for (const [id, row] of rows) {
      store.identify(id);
      fields(row, 'rev base');
      check(revPattern.test(row.rev) && (row.base === null || revPattern.test(row.base)), 'MANIFEST_REVISION');
      const lower = id.toLowerCase();
      check(!result.has(id) && (!names.has(lower) || names.get(lower) === id), 'MANIFEST_ALIAS');
      names.set(lower, id); result.set(id, row);
    }
    return result;
  }
  const a = index(local.rows), b = index(remote.rows);
  const result = { pushed: 0, pulled: 0, unchanged: 0, conflicts: [], skipped: local.skipped + remote.skipped };
  for (const id of names.values()) {
    const l = a.get(id), r = b.get(id);
    if (l && r && l.rev === r.rev) {
      if (l.base !== l.rev) store.ack(id, l.rev);
      if (r.base !== r.rev) await call('ack', { id, rev: r.rev });
      result.unchanged++; continue;
    }
    if (!r || (l && l.base === r.base && r.rev === r.base)) {
      await call('put', { id, expected: r?.rev ?? null, rev: l.rev, raw: store.get(id, l.rev) });
      store.ack(id, l.rev); result.pushed++; continue;
    }
    if (!l || (l.base === r.base && l.rev === l.base)) {
      const raw = await call('get', { id, rev: r.rev });
      store.put(id, l?.rev ?? null, r.rev, raw);
      await call('ack', { id, rev: r.rev }); result.pulled++; continue;
    }
    // Record both versions locally for private manual reconciliation. Keep both working files untouched.
    if (!store.hasRevision(id, r.rev)) store.rememberConflict(id, r.rev, await call('get', { id, rev: r.rev }));
    result.conflicts.push({ id, localRevision: l.rev, peerRevision: r.rev });
  }
  return result;
}
async function main([cmd, configPath, ...args]) {
  check(configPath && ['serve','sync','watch','list','history','pending','recover'].includes(cmd), 'USAGE: serve|sync|watch|list|history|pending|recover CONFIG');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const k = fs.lstatSync(config.keyFile);
  check(k.isFile() && k.nlink === 1 && fs.realpathSync.native(config.keyFile) === path.resolve(config.keyFile), 'UNSAFE_KEY');
  if (process.platform !== 'win32') check((k.mode & 0o077) === 0, 'PRIVATE_KEY_PERMISSIONS');
  for (const root of [config.vault, config.state]) {
    const rel = path.relative(path.resolve(root), path.resolve(config.keyFile));
    check(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel), 'KEY_IN_DATA_DIRECTORY');
  }
  const secret = fs.readFileSync(config.keyFile, 'utf8').trim();
  check(revPattern.test(secret), 'KEY_FORMAT');
  const key = Buffer.from(secret, 'hex'), store = openStore(config, key);
  try {
    if (cmd === 'serve') { address(config.host, config.port); await startListener(store, key, config.host, config.port, config.peerHost); return; }
    if (cmd === 'list') { console.log(JSON.stringify(store.manifest())); return; }
    if (cmd === 'pending') { console.log(JSON.stringify(store.pending())); return; }
    if (cmd === 'history') { console.log(JSON.stringify(store.revisions(args[0]))); return; }
    if (cmd === 'recover') { check(args.length === 3, 'recover CONFIG ID REV NEW_FILE'); store.privateCopy(...args); return; }
    const interval = config.intervalSeconds ?? 120;
    check(Number.isInteger(interval) && interval >= 10, 'INTERVAL');
    do {
      try {
        const r = await synchronize(store, key, config.peerHost, config.peerPort);
        console.log(JSON.stringify({ pushed: r.pushed, pulled: r.pulled, unchanged: r.unchanged, conflicts: r.conflicts.length, skipped: r.skipped }));
        if (cmd === 'sync' && r.conflicts.length) process.exitCode = 2;
      } catch (err) {
        if (cmd === 'sync') throw err;
        console.error('SYNC_RETRY_PENDING');
      }
      if (cmd === 'watch') await new Promise(resolve => setTimeout(resolve, interval * 1000));
    } while (cmd === 'watch');
  } finally { if (cmd !== 'serve') store.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(err => { console.error(err.code || (/^[A-Z_]+$/.test(err.message) ? err.message : 'SYNC_FAILED')); process.exitCode = 1; });
}
