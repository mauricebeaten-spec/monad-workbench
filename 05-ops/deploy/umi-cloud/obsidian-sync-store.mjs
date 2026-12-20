import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomUUID } from 'node:crypto';

const MAX_NOTE = 4 * 1024 * 1024;
export const MAX_ENTRIES = 8192;
const restricted = s => /私密受限|企业受限|禁用于公开外发|private[-_ ]restricted|enterprise[-_ ]restricted/iu.test(s.normalize('NFKC'));
const hex = /^[0-9a-f]{64}$/;
const utf8 = new TextDecoder('utf-8', { fatal: true });
export function check(ok, message) { if (!ok) throw Error(message); }
export function derive(key, role) {
  return Buffer.from(hkdfSync('sha256', key, 'Monad/Umi/Obsidian/v1', role, 32));
}
export function encrypt(key, bytes, aad) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  return Buffer.concat([iv, c.update(bytes), c.final(), c.getAuthTag()]);
}
export function decrypt(key, sealed, aad) {
  check(sealed.length >= 28, 'SEALED_FORMAT');
  const c = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
  c.setAAD(Buffer.from(aad));
  c.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([c.update(sealed.subarray(12, -16)), c.final()]);
}
function validPart(s) {
  return s.length && s.length <= 180 && s === s.normalize('NFC') &&
    !/^[.]|[. ]$|[<>:"/\\|?*~\p{C}]/u.test(s) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.| *$)/iu.test(s);
}
function notePath(s) {
  check(typeof s === 'string' && Buffer.byteLength(s) <= 512 && s.split('/').length <= 16 &&
    s.endsWith('.md') && s.split('/').every(validPart) && !restricted(s), 'UNSAFE_NOTE_PATH');
  return s;
}
function dir(dirPath) {
  const full = path.resolve(dirPath);
  if (process.platform === 'win32') check(/^[A-Za-z]:\\/.test(full), 'LOCAL_DRIVE_REQUIRED');
  const parent = path.dirname(full);
  if (parent !== full) dir(parent);
  const st = fs.lstatSync(full);
  check(st.isDirectory() && !st.isSymbolicLink() && fs.realpathSync.native(full) === full, 'UNSAFE_DIRECTORY');
  return full;
}
function childDir(parent, name, create) {
  dir(parent);
  const file = path.join(parent, name);
  if (create) {
    try { fs.mkdirSync(file, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  return dir(file);
}
function readRegular(file, max) {
  const before = fs.lstatSync(file, { bigint: true });
  check(before.isFile() && before.nlink === 1n && fs.realpathSync.native(file) === file, 'UNSAFE_FILE');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    check(before.dev === opened.dev && before.ino === opened.ino && opened.size <= BigInt(max), 'UNSAFE_FILE');
    const bytes = Buffer.alloc(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      check(n > 0, 'CONCURRENT_CHANGE'); offset += n;
    }
    const after = fs.fstatSync(fd, { bigint: true });
    check(after.size === opened.size && after.ctimeNs === opened.ctimeNs && after.nlink === 1n, 'CONCURRENT_CHANGE');
    return bytes;
  } finally { fs.closeSync(fd); }
}
function isolated(a, b) {
  const rel = path.relative(a, b);
  return rel !== '' && (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel));
}
export function openStore(config, key, checkpoint = () => {}) {
  const vault = dir(config.vault), state = dir(config.state);
  check(isolated(vault, state) && isolated(state, vault) && key.length === 32, 'PRIVATE_STATE_REQUIRED');
  if (process.platform !== 'win32') check((fs.statSync(state).mode & 0o077) === 0, 'PRIVATE_STATE_REQUIRED');
  const archive = childDir(vault, 'Umi-归档', true);
  const encKey = derive(key, 'version storage'), idKey = derive(key, 'object identifiers');
  const token = (scope, data) => createHmac('sha256', idKey).update(scope + '\0').update(data).digest('hex');
  const fingerprint = bytes => token('version', bytes);
  const sources = new Map();
  for (const rel of config.snapshotNotes ?? []) {
    notePath(rel);
    check(rel.split('/')[0].toLowerCase() !== 'umi-归档', 'SNAPSHOT_SCOPE');
    sources.set(token('note', rel), rel);
  }
  // Only keyed identifiers enter the SQLite index. Content and titles stay inside GCM records.
  const dbPath = path.join(state, 'versions.sqlite');
  const lockPath = path.join(state, 'publication-lock.sqlite');
  for (const dest of [dbPath,lockPath].flatMap(p => ['', '-journal', '-shm', '-wal'].map(s => p + s))) {
    if (fs.existsSync(dest)) {
      const st = fs.lstatSync(dest);
      check(st.isFile() && st.nlink === 1 && fs.realpathSync.native(dest) === dest, 'UNSAFE_STATE');
    }
  }
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS objects (oid TEXT, rev TEXT, data BLOB NOT NULL, PRIMARY KEY(oid,rev)); CREATE TABLE IF NOT EXISTS baseline (oid TEXT PRIMARY KEY, rev TEXT NOT NULL); CREATE TABLE IF NOT EXISTS snapshots (source TEXT, rev TEXT, PRIMARY KEY(source,rev));');
  db.exec('CREATE TABLE IF NOT EXISTS pair (singleton INTEGER PRIMARY KEY CHECK(singleton=1), marker TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS pending (uid TEXT PRIMARY KEY, note BLOB NOT NULL)');
  const marker = token('pair', 'state identity');
  db.prepare('INSERT OR IGNORE INTO pair VALUES(1,?)').run(marker);
  if (db.prepare('SELECT marker FROM pair WHERE singleton=1').get().marker !== marker) { db.close(); throw Error('PAIR_KEY_MISMATCH'); }
  // This second database holds an OS-released process lock. The main database can
  // durably commit intent records while a publication is still in progress.
  const locks = new DatabaseSync(lockPath, { timeout: 5000 });
  function locked(action) {
    locks.exec('BEGIN IMMEDIATE');
    try { return action(); } finally { locks.exec('ROLLBACK'); }
  }
  const oid = id => token('id', id);
  function remember(id, bytes) {
    const rev = fingerprint(bytes), object = oid(id);
    if (!db.prepare('SELECT 1 FROM objects WHERE oid=? AND rev=?').get(object, rev)) {
      const blob = encrypt(encKey, bytes, object + rev);
      db.prepare('INSERT OR IGNORE INTO objects VALUES(?,?,?)').run(object, rev, blob);
    }
    return rev;
  }
  function history(id, rev) {
    check(hex.test(rev), 'BAD_REVISION');
    const object = oid(id);
    const row = db.prepare('SELECT data FROM objects WHERE oid=? AND rev=?').get(object, rev);
    check(row, 'UNKNOWN_REVISION');
    return decrypt(encKey, Buffer.from(row.data), object + rev);
  }
  function identify(id) {
    check(typeof id === 'string', 'BAD_ID');
    if (id.startsWith('a/')) return { archive: notePath(id.slice(2)) };
    const [, src, rev] = /^s\/([0-9a-f]{64})\/([0-9a-f]{64})$/.exec(id) ?? [];
    check(src && sources.has(src), 'SNAPSHOT_NOT_APPROVED');
    return { src, rev };
  }
  function locate(base, rel, create = false) {
    const parts = rel.split('/');
    let parent = dir(base);
    for (const name of parts.slice(0, -1)) parent = childDir(parent, name, create);
    return path.join(parent, parts.at(-1));
  }
  function checkBytes(bytes) {
    check(bytes.length <= MAX_NOTE, 'NOTE_SIZE');
    check(!restricted(utf8.decode(bytes)), 'RESTRICTED_NOTE');
  }
  function current(id) {
    const entry = identify(id);
    if (entry.src) {
      return db.prepare('SELECT 1 FROM snapshots WHERE source=? AND rev=?').get(entry.src, entry.rev) ? entry.rev : null;
    }
    try {
      const bytes = readRegular(locate(archive, entry.archive), MAX_NOTE);
      checkBytes(bytes);
      return remember(id, bytes);
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  function baseline(id) { return db.prepare('SELECT rev FROM baseline WHERE oid=?').get(oid(id))?.rev ?? null; }
  function ack(id, rev) {
    check(current(id) === rev && hex.test(rev), 'CONCURRENT_CHANGE');
    db.prepare('INSERT INTO baseline VALUES(?,?) ON CONFLICT(oid) DO UPDATE SET rev=excluded.rev').run(oid(id), rev);
  }
  function manifest() {
    const rows = new Map(), folded = new Set();
    let skipped = 0;
    function add(id, rev) {
      check(rows.size < MAX_ENTRIES && !folded.has(id.toLowerCase()), 'MANIFEST_LIMIT_OR_ALIAS');
      folded.add(id.toLowerCase()); rows.set(id, { rev, base: baseline(id) });
    }
    function scan(base, prefix) {
      for (const ent of fs.readdirSync(dir(base), { withFileTypes: true })) {
        if (ent.name.startsWith('.umi-previous-')) throw Error('PENDING_ARCHIVE_RECOVERY');
        if (!validPart(ent.name) || restricted(ent.name)) { skipped++; continue; }
        const rel = prefix + ent.name;
        if (ent.isSymbolicLink()) { skipped++; continue; }
        if (ent.isDirectory()) {
          check(rel.split('/').length < 16, 'PATH_DEPTH');
          scan(childDir(base, ent.name, false), rel + '/');
        } else if (ent.isFile() && ent.name.endsWith('.md')) {
          const id = 'a/' + rel;
          try { const rev = current(id); if (rev) add(id, rev); }
          catch (e) { if (e.message !== 'RESTRICTED_NOTE') throw e; skipped++; }
        }
      }
    }
    scan(archive, '');
    for (const [src, rel] of sources) {
      let bytes;
      try { bytes = readRegular(locate(vault, rel), MAX_NOTE); checkBytes(bytes); }
      catch (e) {
        if (e.code === 'ENOENT') continue;
        if (e.message === 'RESTRICTED_NOTE') { skipped++; continue; }
        throw e;
      }
      const rev = fingerprint(bytes);
      remember('s/' + src + '/' + rev, bytes);
      db.prepare('INSERT OR IGNORE INTO snapshots VALUES(?,?)').run(src, rev);
    }
    for (const { source, rev } of db.prepare('SELECT source,rev FROM snapshots').iterate()) {
      if (sources.has(source)) add('s/' + source + '/' + rev, rev);
    }
    return { rows: [...rows], skipped };
  }
  function pending() {
    return db.prepare('SELECT uid,note FROM pending').all().map(({ uid,note }) =>
      ({ uid, ...JSON.parse(decrypt(encKey,Buffer.from(note),'pending:' + uid).toString('utf8')) }));
  }
  function syncDirectory(parent) {
    if (process.platform === 'win32') return;
    const fd = fs.openSync(parent,'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  function inspectOptional(file) {
    const st = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (st) check(st.isFile() && fs.realpathSync.native(file) === file, 'PENDING_ARCHIVE_RECOVERY');
    return st;
  }
  function same(a,b) { return a && b && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino; }
  function recoverPending() {
    for (const { uid, id, expected } of pending()) {
      const entry = identify(id);
      check(entry.archive && /^[0-9a-f-]{36}$/.test(uid), 'PENDING_ARCHIVE_RECOVERY');
      const file = locate(archive, entry.archive), parent = path.dirname(file);
      const stage = path.join(parent,'.umi-stage-' + uid), saved = path.join(parent,'.umi-previous-' + uid);
      const stageStat = inspectOptional(stage), savedStat = inspectOptional(saved);
      let dest = inspectOptional(file);
      // A crash after linking the stage may leave two names for the new inode.
      if (stageStat) {
        check(stageStat.nlink === 1n || (stageStat.nlink === 2n && same(stageStat,dest)), 'PENDING_ARCHIVE_RECOVERY');
        fs.unlinkSync(stage); dest = inspectOptional(file);
      }
      if (savedStat) {
        check(expected !== null, 'PENDING_ARCHIVE_RECOVERY');
        if (!dest) {
          check(savedStat.nlink === 1n, 'PENDING_ARCHIVE_RECOVERY');
          fs.linkSync(saved, file); syncDirectory(parent); dest = inspectOptional(file);
        }
        if (same(savedStat, dest)) {
          check(inspectOptional(saved).nlink === 2n, 'PENDING_ARCHIVE_RECOVERY');
        } else {
          // A separate working file won publication. Preserve even a late edit to the prior inode.
          const previous = readRegular(saved, MAX_NOTE);
          checkBytes(previous); remember(id,previous);
        }
        fs.unlinkSync(saved);
      }
      syncDirectory(parent);
      db.prepare('DELETE FROM pending WHERE uid=?').run(uid);
    }
  }
  // Keep the previous inode while publishing. link() never clobbers a concurrently created file.
  function publish(id, file, bytes, expected, rev) {
    const parent = path.dirname(file), uid = randomUUID();
    const stage = path.join(parent, '.umi-stage-' + uid), saved = path.join(parent, '.umi-previous-' + uid);
    const details = encrypt(encKey, Buffer.from(JSON.stringify({ id, expected, rev })), 'pending:' + uid);
    db.prepare('INSERT INTO pending VALUES(?,?)').run(uid, details);
    checkpoint('intent');
    const fd = fs.openSync(stage, 'wx', 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDirectory(parent); checkpoint('stage');
    let held = false;
    try {
      if (expected !== null) {
        fs.renameSync(file, saved); held = true; syncDirectory(parent); checkpoint('held');
        check(fingerprint(readRegular(saved, MAX_NOTE)) === expected, 'CONCURRENT_CHANGE');
      }
      fs.linkSync(stage, file);
      syncDirectory(parent); checkpoint('linked');
      fs.unlinkSync(stage); syncDirectory(parent); checkpoint('unlinked');
      if (held) {
        check(fingerprint(readRegular(saved, MAX_NOTE)) === expected, 'PENDING_ARCHIVE_RECOVERY');
        fs.unlinkSync(saved); held = false;
      }
      syncDirectory(parent); checkpoint('committed');
    } catch (e) {
      if (held && !fs.existsSync(file)) { fs.linkSync(saved, file); fs.unlinkSync(saved); }
      throw e;
    } finally {
      if (fs.existsSync(stage)) fs.unlinkSync(stage);
      if (!fs.existsSync(saved)) { syncDirectory(parent); db.prepare('DELETE FROM pending WHERE uid=?').run(uid); }
    }
  }
  function put(id, expected, rev, raw) {
    const entry = identify(id);
    check(typeof raw === 'string' && raw.length <= Math.ceil(MAX_NOTE / 3) * 4, 'NOTE_SIZE');
    const bytes = Buffer.from(raw, 'base64');
    checkBytes(bytes);
    check(fingerprint(bytes) === rev && current(id) === expected, 'CONCURRENT_CHANGE');
    remember(id, bytes);
    if (entry.src) {
      check(entry.rev === rev, 'SNAPSHOT_REVISION');
      db.prepare('INSERT OR IGNORE INTO snapshots VALUES(?,?)').run(entry.src, rev);
    } else if (rev !== expected) {
      publish(id, locate(archive, entry.archive, true), bytes, expected, rev);
    }
    ack(id, rev);
  }
  function get(id, rev) {
    check(current(id) === rev, 'CONCURRENT_CHANGE');
    return history(id, rev).toString('base64');
  }
  function privateCopy(id, rev, dest) {
    identify(id);
    const full = path.resolve(dest);
    check(isolated(vault, full) && isolated(state, full), 'RECOVERY_OUTSIDE_VAULT');
    check(typeof config.recovery === 'string' && dir(config.recovery) === dir(path.dirname(full)), 'PRIVATE_RECOVERY_DIRECTORY_REQUIRED');
    if (process.platform !== 'win32') check((fs.statSync(config.recovery).mode & 0o077) === 0, 'PRIVATE_RECOVERY_DIRECTORY_REQUIRED');
    fs.writeFileSync(full, history(id, rev), { flag: 'wx', mode: 0o600 });
  }
  function rememberConflict(id, rev, raw) {
    check(identify(id).archive && typeof raw === 'string' && raw.length <= Math.ceil(MAX_NOTE / 3) * 4, 'BAD_CONFLICT');
    const bytes = Buffer.from(raw, 'base64');
    checkBytes(bytes);
    check(fingerprint(bytes) === rev, 'BAD_REVISION');
    remember(id, bytes);
  }
  return { manifest() { return locked(() => { recoverPending(); return manifest(); }); },
    put(...args) { return locked(() => { recoverPending(); return put(...args); }); },
    current, baseline, get, ack, identify, privateCopy, rememberConflict, pending,
    hasRevision: (id, rev) => Boolean(db.prepare('SELECT 1 FROM objects WHERE oid=? AND rev=?').get(oid(id), rev)),
    revisions(id) { identify(id); return db.prepare('SELECT rev FROM objects WHERE oid=?').all(oid(id)).map(r => r.rev); },
    close() { locks.close(); db.close(); } };
}
