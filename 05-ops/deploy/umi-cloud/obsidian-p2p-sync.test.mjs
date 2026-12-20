import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { openStore } from './obsidian-sync-store.mjs';
import { startListener, synchronize } from './obsidian-p2p-sync.mjs';

const host = '127.0.0.1', close = s => new Promise(ok => s.close(ok));
function files(dir) { return fs.readdirSync(dir).map(s => path.join(dir, s)); }
function setup() {
  const parent = path.resolve(process.env.MONAD_DRILL_TEMP || os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'umi-c062-peer-')), key = randomBytes(32);
  function peer(name) {
    const base = path.join(root, name), vault = path.join(base, 'vault'), state = path.join(base, 'state');
    for (const d of [base, vault, state]) fs.mkdirSync(d, { mode: 0o700 });
    const config = { vault, state, recovery: root, snapshotNotes: ['我的笔记.md'] }, store = openStore(config, key);
    return { config, vault, state, archive: path.join(vault, 'Umi-归档'), store };
  }
  return { root, key, a: peer('desktop'), b: peer('server'),
    clean() { assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(parent)); fs.rmSync(root, { recursive: true }); } };
}
test('two listening peers, incremental edits, immutable controlled snapshots and recoverable conflicts', async () => {
  const { root, a, b, key, clean } = setup();
  const A = await startListener(a.store, key, host, 0), B = await startListener(b.store, key, host, 0);
  const file = path.join(a.archive, '周记.md'), other = path.join(b.archive, '周记.md');
  const snapshot = path.join(a.vault, '我的笔记.md'), captured = Buffer.from('personal synthetic snapshot ✓');
  const sync = () => synchronize(a.store, key, host, B.address().port);
  try {
    fs.writeFileSync(file, 'desktop-first'); fs.writeFileSync(path.join(b.archive,'捕获.md'), 'server-first');
    fs.writeFileSync(snapshot, captured);
    fs.writeFileSync(path.join(a.vault, 'not-selected.md'), 'private unselected note');
    fs.writeFileSync(path.join(a.archive,'restricted.md'), '企业受限 · 合成');
    const first = await sync();
    assert.equal(first.pushed, 2); assert.equal(first.pulled, 1); assert.ok(first.skipped);
    assert.equal(fs.readFileSync(other, 'utf8'), 'desktop-first');
    assert.equal(fs.readFileSync(path.join(a.archive, '捕获.md'), 'utf8'), 'server-first');
    assert.deepEqual(fs.readFileSync(snapshot), captured);
    assert.equal(fs.existsSync(path.join(b.vault, '我的笔记.md')), false);
    assert.equal(fs.existsSync(path.join(b.vault, 'not-selected.md')), false);
    assert.equal(fs.existsSync(path.join(b.archive, 'restricted.md')), false);
    for (const f of files(b.state)) assert.ok(!fs.readFileSync(f).includes(captured));
    const stable = await sync(); assert.equal(stable.pushed + stable.pulled, 0); assert.equal(stable.unchanged, 3);
    fs.writeFileSync(other, 'server edit');
    const reversed = await synchronize(b.store, key, host, A.address().port);
    assert.equal(reversed.pushed, 1); assert.equal(reversed.pulled, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), 'server edit');
    fs.writeFileSync(snapshot, 'new snapshot');
    assert.equal((await sync()).pushed, 1);
    assert.equal(b.store.manifest().rows.filter(([id]) => id.startsWith('s/')).length, 2);
    fs.writeFileSync(file, 'conflict-A'); fs.writeFileSync(other, 'conflict-B');
    const conflict = await sync(); assert.equal(conflict.conflicts.length, 1);
    const c = conflict.conflicts[0], recovered = path.join(root, 'restored-copy.md');
    a.store.privateCopy(c.id, c.peerRevision, recovered);
    assert.equal(fs.readFileSync(recovered,'utf8'), 'conflict-B');
    assert.throws(() => a.store.privateCopy(c.id, c.peerRevision, recovered));
    assert.throws(() => a.store.privateCopy(c.id, c.peerRevision, snapshot), /RECOVERY_OUTSIDE_VAULT/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'conflict-A'); assert.equal(fs.readFileSync(other, 'utf8'), 'conflict-B');
    fs.writeFileSync(other, 'conflict-A'); assert.equal((await sync()).conflicts.length, 0);
    fs.unlinkSync(other); assert.equal((await sync()).pushed, 1);
    assert.equal(fs.readFileSync(other, 'utf8'), 'conflict-A');
    const reopened = openStore(a.config, key);
    try { assert.equal((await synchronize(reopened, key, host, B.address().port)).unchanged, 4); }
    finally { reopened.close(); }
  } finally { await close(A); await close(B); a.store.close(); b.store.close(); clean(); }
});
test('only literal peer addresses, encrypted wire and authenticated non-replayable operations', async () => {
  const { a,b,key,clean } = setup();
  const s = await startListener(b.store,key,host,0), port = s.address().port;
  let last, captured = [];
  const proxy = http.createServer(async (req, res) => {
    const chunks = []; for await (const part of req) chunks.push(part);
    const wire = Buffer.concat(chunks);
    if (req.url === '/sync') { captured.push(wire); last = wire; }
    const reply = await fetch('http://127.0.0.1:' + port + req.url, { method: req.method, body: req.method === 'POST' ? wire : undefined });
    const answer = Buffer.from(await reply.arrayBuffer()); captured.push(answer);
    res.writeHead(reply.status); res.end(answer);
  });
  await new Promise(ok => proxy.listen(0,host,ok));
  try {
    assert.throws(() => startListener(b.store,key,'0.0.0.0',1), /PRIVATE_IPV4/);
    await assert.rejects(synchronize(a.store,key,'example.invalid',1), /PRIVATE_IPV4/);
    await assert.rejects(synchronize(a.store,randomBytes(32),host,port), /PEER_REJECTED/);
    fs.writeFileSync(path.join(a.archive, 'synthetic-title.md'), 'synthetic-wire-secret');
    assert.equal((await synchronize(a.store,key,host,proxy.address().port)).pushed, 1);
    for (const body of captured) {
      assert.equal(body.includes('synthetic-title'), false); assert.equal(body.includes('synthetic-wire-secret'), false);
    }
    const post = wire => fetch('http://127.0.0.1:' + port + '/sync', { method: 'POST', body: wire });
    assert.equal((await post(last)).status, 409);
    const changed = Buffer.from(last); changed[0] ^= 1;
    assert.equal((await post(changed)).status, 409);
    assert.equal(fs.readFileSync(path.join(b.archive,'synthetic-title.md'),'utf8'), 'synthetic-wire-secret');
  } finally { await close(proxy); await close(s); a.store.close(); b.store.close(); clean(); }
});
test('reject out-of-scope names, redirected directories, hardlinks and stale writes', () => {
  const { a,b,root,clean } = setup();
  try {
    for (const id of ['a/../outside.md','a/X:escape.md','a/CON.md','a/else\\escape.md','a/.obsidian/key.md','a/私密受限/fixture.md','s/'+'0'.repeat(64)+'/'+'0'.repeat(64)]) {
      assert.throws(() => a.store.identify(id));
    }
    fs.symlinkSync(b.archive,path.join(a.archive,'redirect'),process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => a.store.current('a/redirect/synthetic.md'), /UNSAFE_DIRECTORY/);
    const origin = path.join(root,'private.md'); fs.writeFileSync(origin,'private');
    fs.linkSync(origin,path.join(a.archive,'alias.md')); assert.throws(() => a.store.current('a/alias.md'), /UNSAFE_FILE/);
    const id = 'a/file.md', file = path.join(a.archive,'file.md');
    fs.writeFileSync(file,'before'); const original = a.store.current(id);
    fs.writeFileSync(file,'concurrent edit');
    assert.throws(() => a.store.put(id,original,original,Buffer.from('before').toString('base64')), /CONCURRENT_CHANGE/);
    assert.equal(fs.readFileSync(file,'utf8'), 'concurrent edit');
  } finally { a.store.close(); b.store.close(); clean(); }
});
test('a killed publisher recovers canonical filenames and both durable revisions at all six checkpoints', () => {
  const { a,b,key,clean } = setup();
  const id = 'a/一篇归档.md', target = path.join(a.archive,'一篇归档.md'), source = path.join(b.archive,'一篇归档.md');
  const script = [
    "const {openStore}=await import(process.env.UMI_FIXTURE_MODULE);",
    "const p=JSON.parse(process.env.UMI_FIXTURE_INPUT);",
    "const s=openStore(p.config,Buffer.from(p.key,'hex'),step=>{if(step===p.step)process.exit(86)});",
    "s.put(p.id,p.old,p.rev,p.body);",
  ].join('\n');
  try {
    for (const step of ['intent','stage','held','linked','unlinked','committed']) {
      fs.writeFileSync(target,'previous-' + step); fs.writeFileSync(source,'incoming-' + step);
      const old = a.store.current(id), rev = b.store.current(id);
      const body = b.store.get(id,rev);
      const child = spawnSync(process.execPath,['--input-type=module','-e',script], { windowsHide: true, encoding: 'utf8',
        env: { ...process.env, UMI_FIXTURE_MODULE: new URL('./obsidian-sync-store.mjs',import.meta.url).href,
          UMI_FIXTURE_INPUT: JSON.stringify({config:a.config,id,old,rev,body,step,key:key.toString('hex')}) } });
      assert.equal(child.status,86,child.stderr);
      assert.equal(a.store.pending().length,1);
      a.store.manifest();
      assert.equal(a.store.pending().length,0);
      assert.deepEqual(fs.readdirSync(a.archive),['一篇归档.md']);
      const expected = ['linked','unlinked','committed'].includes(step) ? rev : old;
      assert.equal(a.store.current(id),expected);
      assert.ok(a.store.hasRevision(id,old)); assert.ok(a.store.hasRevision(id,rev));
      a.store.put(id,expected,rev,body);
      assert.equal(fs.readFileSync(target,'utf8'),'incoming-' + step);
    }
  } finally { a.store.close(); b.store.close(); clean(); }
});
