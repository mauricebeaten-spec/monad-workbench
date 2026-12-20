import fs from 'node:fs';
import {isUtf8} from 'node:buffer';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {fail, object} from './protocol.mjs';

// Refuse symlinks/junctions and hardlinked data files, including intermediate directories.
function regular(target, directory) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1))
    fail('AI_STORAGE_PATH_REJECTED');
}
function safeDir(root, parts, create = false) {
  regular(root, true);
  if (path.relative(root,fs.realpathSync.native(root))) fail('AI_STORAGE_PATH_REJECTED');
  let curr = root;
  for (const part of parts) {
    curr = path.join(curr,part);
    if (create) {
      try { fs.mkdirSync(curr, {mode:0o700}); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    regular(curr, true);
  }
  return curr;
}
function ensureFile(target) {
  try { regular(target, false); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
export function loadProtectedConfig(root) {
  try {
    const filename = path.join(safeDir(root,['05-ops','secrets']), 'monad-ai-connectors.local.json');
    regular(filename, false);
    const config = JSON.parse(fs.readFileSync(filename,'utf8').replace(/^\uFEFF/, ''));
    const client=config?.network?.mode==='tailscale_relay' || config?.mode==='tailscale_relay';
    if (config?.schema !== 'monad.ai_connectors.v3' || (!client && !object(config.providers))) fail('AI_CONFIG_INVALID');
    return config;
  } catch (error) { fail(error.code === 'AI_CONFIG_INVALID' ? error.code : 'AI_CONFIG_UNAVAILABLE'); }
}

// Receipts contain identifiers and numeric usage. A normal entry is under 2 KiB.
// Never materialize an unbounded file or parse arbitrary-length damaged input.
const MAX_ROW = 64 * 1024, BLOCK = 128 * 1024;
function readAt(fd, start, length) {
  const block = Buffer.allocUnsafe(length);
  for (let filled = 0; filled < length;) {
    const n = fs.readSync(fd,block,filled,length-filled,start+filled);
    if (!n) fail('AI_LEDGER_CHANGED');
    filled += n;
  }
  return block;
}
function decodeRow(bytes, unterminated = false) {
  if (bytes.at(-1) === 13) bytes = bytes.subarray(0,-1);
  if (bytes.length > MAX_ROW) fail('AI_LEDGER_ROW_TOO_LARGE');
  const error = unterminated ? 'AI_LEDGER_INCOMPLETE' : 'AI_LEDGER_CORRUPT';
  if (!isUtf8(bytes)) fail(error);
  let row;
  try { row = JSON.parse(bytes.toString()); }
  catch { fail(error); }
  if (!object(row)) fail(error);
  return row;
}
function ledgerStat(fd, filename) {
  const stat = fs.fstatSync(fd,{bigint:true}), link = fs.lstatSync(filename,{bigint:true});
  if (!stat.isFile() || !link.isFile() || stat.nlink !== 1n || link.nlink !== 1n ||
      stat.ino !== link.ino || stat.dev !== link.dev || stat.size > BigInt(Number.MAX_SAFE_INTEGER))
    fail('AI_STORAGE_PATH_REJECTED');
  return {size:Number(stat.size),mtime:stat.mtimeNs};
}
// Check only the append boundary in the writer transaction. Never rewrite,
// truncate or guess a partial receipt. A valid final object may lack its LF.
function separator(fd,size,validate) {
  if (!size) return '';
  const offset = Math.max(0,size-MAX_ROW-3);
  const tail = readAt(fd,offset,size-offset);
  const terminated = tail.at(-1) === 10;
  const end = tail.length - Number(terminated);
  const first = end === 0 ? 0 : tail.lastIndexOf(10,end-1) + 1;
  if (offset && !first) fail('AI_LEDGER_ROW_TOO_LARGE');
  const previous = decodeRow(tail.subarray(first,end),!terminated);
  validate?.(previous);
  return terminated ? '' : '\n';
}
function* batches(fd,size) {
  let carry = Buffer.alloc(0);
  for (let at=0; at<size; at+=BLOCK) {
    const bytes = readAt(fd,at,Math.min(size-at,BLOCK));
    const chunk = carry.length ? Buffer.concat([carry,bytes]) : bytes;
    const rows = [];
    let first = 0;
    for (let next; (next = chunk.indexOf(10,first)) !== -1;) {
      rows.push(decodeRow(chunk.subarray(first,next)));
      first = next+1;
    }
    carry = chunk.subarray(first);
    if (carry.length > MAX_ROW+1) fail('AI_LEDGER_ROW_TOO_LARGE');
    if (rows.length) yield rows;
  }
  if (carry.length) yield [decodeRow(carry,true)];
}

export class FileStore {
  constructor(root, mode) { this.root = root; this.mode = mode; }
  directory() {
    const parts = ['06-runtime','logs'];
    if (this.mode !== 'live') parts.push('ai-gateway-' + this.mode);
    return safeDir(this.root, parts, true);
  }
  // SQLite supplies a crash-released interprocess write lock. Actual preferences and
  // usage remain interoperable JSON/JSONL. Keep the critical section synchronous.
  transact(fn) {
    try {
      const dir = this.directory();
      const dbFile = path.join(dir, 'ai-gateway-lock.sqlite');
      ensureFile(dbFile);
      const db = new DatabaseSync(dbFile);
      try {
        db.exec('PRAGMA busy_timeout=5000');
        db.exec('BEGIN IMMEDIATE');
        const result = fn(dir);
        db.exec('COMMIT');
        return result;
      } finally { db.close(); }
    } catch(error) { fail(error.code?.startsWith('AI_') ? error.code : 'AI_STORAGE_UNAVAILABLE'); }
  }
  settings() { return this.transact(dir => readSettings(dir)); }
  update(fn) {
    return this.transact(dir => {
      const previous = readSettings(dir);
      const updated = fn(previous);
      const name = path.join(dir,'ai-route-preferences.json');
      const temporary = path.join(dir, '.ai-route-' + randomUUID() + '.tmp');
      const fd = fs.openSync(temporary, 'wx', 0o600);
      try {
        try { fs.writeFileSync(fd, JSON.stringify(updated,null,2) + '\n'); fs.fsyncSync(fd); }
        finally { fs.closeSync(fd); }
        fs.renameSync(temporary, name);
      } finally {
        try { fs.unlinkSync(temporary); } catch(error) { if (error.code !== 'ENOENT') throw error; }
      }
      return updated;
    });
  }
  record(row,validate) {
    this.transact(dir => {
      const text = JSON.stringify(row);
      validate?.(row);
      if (!object(row) || typeof text !== 'string') fail('AI_LEDGER_CORRUPT');
      if (Buffer.byteLength(text) > MAX_ROW) fail('AI_LEDGER_ROW_TOO_LARGE');
      const filename = path.join(dir,'ai-usage-ledger.jsonl');
      ensureFile(filename);
      const fd = fs.openSync(filename,'a+',0o600);
      try {
        const {size} = ledgerStat(fd,filename);
        fs.writeFileSync(fd,separator(fd,size,validate) + text + '\n');
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    });
  }
  *ledgerBatches() {
    // Writers append only. Capture the handle and high-water mark under
    // the lock, then read that immutable prefix with no writer lock held.
    let fd, filename;
    try {
      const snapshot = this.transact(dir=>{
        filename = path.join(dir,'ai-usage-ledger.jsonl');
        if (!ensureFile(filename)) return null;
        fd = fs.openSync(filename,'r');
        return ledgerStat(fd,filename);
      });
      if (!snapshot) return;
      yield* batches(fd,snapshot.size);
      const end = ledgerStat(fd,filename);
      if (end.size < snapshot.size || (end.size === snapshot.size && end.mtime !== snapshot.mtime))
        fail('AI_LEDGER_CHANGED');
    } catch(error) {
      fail(error.code?.startsWith('AI_') ? error.code : 'AI_STORAGE_UNAVAILABLE');
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { fail('AI_STORAGE_UNAVAILABLE'); }
      }
    }
  }
  ledger() {
    const rows = [];
    for (const batch of this.ledgerBatches()) for (const row of batch) rows.push(row);
    return rows;
  }
}
function readSettings(dir) {
  const filename = path.join(dir,'ai-route-preferences.json');
  if (!ensureFile(filename)) return {slots:{},catalogs:{}};
  const value = JSON.parse(fs.readFileSync(filename,'utf8'));
  if (!object(value.slots) || !object(value.catalogs)) fail('AI_PREFERENCES_CORRUPT');
  return value;
}

