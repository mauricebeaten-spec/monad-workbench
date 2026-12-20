import fs from 'node:fs';
import path from 'node:path';
import {execFile, execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const moduleFile = fileURLToPath(import.meta.url);
const repoRoot = path.win32.resolve(path.dirname(moduleFile),'../../../../..');
export const notesRoot = process.env.UMI_NOTES_ROOT
  ? path.win32.normalize(path.win32.resolve(process.env.UMI_NOTES_ROOT))
  : path.win32.join(repoRoot,'04-vault','umi');
export const archiveFolder = 'Umi-归档';
export const folders = Object.freeze({brief:'01-weekly-reviews', decision:'02-decision-logs',
  capture:'00-captures', crm:'04-private-contacts'});
const fixtureParents = ['02-domains/umi/ps01-umi-os/.local-c02-qa',
  '02-domains/umi/ps01-umi-os/.local-c02-browser-isolated', '06-runtime/cache/umi/vault-tests']
  .map(p => path.win32.join(repoRoot,p) + path.win32.sep);
const childArgs = [moduleFile, '--vault-operation'];
const options = {encoding:'utf8', windowsHide:true, timeout:15000, maxBuffer:512*1024};
const statuses = {INPUT:400, VAULT_CONFLICT:409, UNSAFE_VAULT_PATH:503, VAULT_UNAVAILABLE:503};
const docLimit = 4*1024*1024;
const resultLimit = 40;
const unsafe = () => fail('UNSAFE_VAULT_PATH');
function fail(code) { throw Object.assign(Error(code), {statusCode:statuses[code]}); }

// Reject names that Win32 could interpret as a device, stream or alias.
function literal(name) {
  return typeof name === 'string' && name.length > 0 && !/[. ]$|[\p{C}\\/:*?"<>|]/u.test(name) &&
    !/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?: *\.| *$)/iu.test(name);
}
function validName(name) { return literal(name) && /^[A-Za-z0-9_-]{1,150}\.md$/.test(name); }
export function archivePath(kind,name) {
  if (typeof kind !== 'string' || !Object.hasOwn(folders,kind) || !validName(name)) fail('INPUT');
  return [archiveFolder,folders[kind],name].join('/');
}
function checkRoot(root,fixture) {
  if (process.platform === 'linux') {
    if (fixture || !root || root !== process.env.UMI_NATIVE_VAULT || !path.isAbsolute(root) ||
        root === '/' || path.resolve(root) !== root || !root.slice(1).split('/').every(literal)) unsafe();
    const st = fs.lstatSync(root);
    if (!st.isDirectory() || (st.mode & 0o077) || ![0,process.getuid()].includes(st.uid) ||
        fs.realpathSync.native(root) !== root) unsafe();
    return;
  }
  if (process.platform !== 'win32' || typeof fixture !== 'boolean' || typeof root !== 'string' ||
      !/^[A-Z]:\\/.test(root) || path.resolve(root) !== root ||
      !root.slice(3).split('\\').every(literal) ||
      (fixture ? path.basename(root) !== 'vault' || !fixtureParents.some(p => root.startsWith(p))
               : root !== notesRoot)) unsafe();
}
function sameFile(a,b) { return a.dev === b.dev && a.ino !== 0n && a.ino === b.ino; }
function inspect(file,directory) {
  const stat = fs.lstatSync(file,{bigint:true});
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n) ||
      fs.realpathSync.native(file) !== file) unsafe();
  if (process.platform === 'linux' &&
      (![0n,BigInt(process.getuid())].includes(stat.uid) || (stat.mode & 0o022n) !== 0n)) unsafe();
  return stat;
}

// Node lstat does not expose FILE_ATTRIBUTE_REPARSE_POINT for all Windows
// reparse tags. Read this one attribute through the OS command interpreter.
// The command contains generated variable names only. Names enter as delayed
// environment values and are never concatenated into shell code.
function ordinaryPaths(paths) {
  if (process.platform === 'linux') {
    return new Set(paths.filter(file => {
      const st = fs.lstatSync(file,{throwIfNoEntry:false});
      return st && !st.isSymbolicLink() && (st.isDirectory() || st.isFile() && st.nlink === 1);
    }));
  }
  const ordinary = new Set();
  for (let offset=0; offset<paths.length; offset+=32) {
    const batch = paths.slice(offset,offset+32);
    const env = {SystemRoot:process.env.SystemRoot};
    const variables = batch.map((file,i) => {
      const key = 'UMI_PATH_'+i;
      env[key] = file;
      return '"!'+key+'!"';
    });
    const command = 'for %I in ('+variables.join(' ')+') do @echo(%~aI';
    const raw = execFileSync(path.join(env.SystemRoot,'System32','cmd.exe'),
      ['/d','/u','/v:on','/c',command],{env,encoding:'utf16le',windowsHide:true,
        windowsVerbatimArguments:true,timeout:3000,stdio:['ignore','pipe','pipe']});
    const flags = raw.split('\r\n');
    if (flags.pop() !== '' || flags.length !== batch.length) unsafe();
    batch.forEach((file,i) => {
      if (/^[a-z-]+$/i.test(flags[i]) && !/l/i.test(flags[i])) ordinary.add(file);
    });
  }
  return ordinary;
}
function chainTo(dir) {
  const chain = [dir];
  while (path.dirname(chain[0]) !== chain[0]) chain.unshift(path.dirname(chain[0]));
  return chain;
}

// Changing cwd pins this directory on local Windows volumes. The private
// worker owns its cwd; concurrent HTTP requests never change the server cwd.
function pin(dir,stat) {
  process.chdir(dir);
  if (process.cwd() !== dir || !sameFile(stat,fs.statSync('.',{bigint:true})) ||
      !sameFile(stat,inspect(dir,true))) unsafe();
}
function makeDir(dir) {
  try { fs.mkdirSync(dir,{mode:0o700}); }
  catch (err) { if (err.code !== 'EEXIST') throw err; }
}
function pinRoot(root,create) {
  const parent = path.dirname(root), chain = chainTo(parent);
  const stats = chain.map(dir => inspect(dir,true));
  if (ordinaryPaths(chain).size !== chain.length) unsafe();
  pin(parent,stats.at(-1));
  if (!chain.every((dir,i) => sameFile(stats[i],inspect(dir,true)))) unsafe();
  if (create) makeDir(root);
  const rootStat = inspect(root,true);
  if (!ordinaryPaths([root]).has(root)) unsafe();
  pin(root,rootStat);
}
function enterArchive(root,kind,create) {
  for (const dir of [path.join(root,archiveFolder),path.join(root,archiveFolder,folders[kind])]) {
    if (create) makeDir(dir);
    const stat = inspect(dir,true);
    if (!ordinaryPaths([dir]).has(dir)) unsafe();
    pin(dir,stat);
  }
  return process.cwd();
}
function readNote(file,limit) {
  const before = inspect(file,false);
  const fd = fs.openSync(file,'r');
  try {
    const check = () => {
      const stat = fs.fstatSync(fd,{bigint:true});
      if (stat.nlink !== 1n || !sameFile(before,stat) || !sameFile(stat,inspect(file,false))) unsafe();
      return stat;
    };
    const stat = check();
    const buf = Buffer.alloc(Number(stat.size > BigInt(limit) ? BigInt(limit) : stat.size));
    let used = 0;
    while (used < buf.length) {
      const n = fs.readSync(fd,buf,used,buf.length-used,null);
      if (!n) break;
      used += n;
    }
    const after = check();
    if (stat.size !== after.size || stat.mtimeNs !== after.mtimeNs) fail('VAULT_UNAVAILABLE');
    return {bytes:buf.subarray(0,used), truncated:stat.size > BigInt(used)};
  } finally { fs.closeSync(fd); }
}

function verifyExisting(file,bytes) {
  inspect(file,false);
  if (!ordinaryPaths([file]).has(file)) unsafe();
  const existing = readNote(file,bytes.length);
  if (existing.truncated || !existing.bytes.equals(bytes)) fail('VAULT_CONFLICT');
}
function archive(root,{kind,name,body}) {
  const rel = archivePath(kind,name);
  if (typeof body !== 'string' || Buffer.byteLength(body) > 65536) fail('INPUT');
  const dir = enterArchive(root,kind,true), dest = path.join(dir,name), bytes = Buffer.from(body);
  try { verifyExisting(dest,bytes); return rel; }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  const temp = path.join(dir,'.umi-'+randomUUID()+'.tmp');
  const fd = fs.openSync(temp,'wx',0o600);
  try {
    const own = fs.fstatSync(fd,{bigint:true});
    try {
      if (!sameFile(own,inspect(temp,false))) unsafe();
      fs.writeFileSync(fd,bytes);
      fs.fsyncSync(fd);
      if (!sameFile(own,inspect(temp,false))) unsafe();
      // Publish without replacing an existing archive. Both OS primitives
      // accept only allowlisted basenames in the pinned private directory.
      try {
        if (process.platform === 'linux') {
          execFileSync('/usr/bin/python3',['-I','-c',
            'import ctypes,os,sys; f=ctypes.CDLL(None,use_errno=True).renameat2; '+
            'sys.exit(0 if f(-100,os.fsencode(sys.argv[1]),-100,os.fsencode(sys.argv[2]),1)==0 else 1)',
            path.basename(temp),name],{cwd:dir,timeout:3000,stdio:'ignore'});
        } else {
          execFileSync(path.join(process.env.SystemRoot,'System32','cmd.exe'),
            ['/d','/c','ren',path.basename(temp),name],
            {cwd:dir,windowsHide:true,timeout:3000,stdio:'ignore'});
        }
      } catch (err) {
        if (!fs.lstatSync(dest,{throwIfNoEntry:false})) throw err;
        verifyExisting(dest,bytes);
        return rel;
      }
      if (!sameFile(own,inspect(dest,false))) unsafe();
      if (process.platform === 'linux') {
        const directory = fs.openSync(dir,fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
      }
    } finally {
      // Never clean up a replacement or a pre-existing destination by name.
      const left = fs.lstatSync(temp,{bigint:true,throwIfNoEntry:false});
      if (left && sameFile(left,own)) fs.unlinkSync(temp);
    }
  } finally { fs.closeSync(fd); }
  verifyExisting(dest,bytes);
  return rel;
}

const sensitive = text => /私密受限|企业受限|禁用于公开外发|private[-_ ]restricted|enterprise[-_ ]restricted/iu.test(text.normalize('NFKC'));
function readMarkdown(root,relative) {
  const parts = relative.split('/');
  if (!parts.every(n => literal(n) && !n.startsWith('.')) || !/\.md$/i.test(parts.at(-1))) unsafe();
  let place = root;
  for (const name of parts.slice(0,-1)) {
    place = path.join(place,name);
    if (!ordinaryPaths([place]).has(place)) unsafe();
    pin(place,inspect(place,true));
  }
  const file = path.join(place,parts.at(-1));
  if (!ordinaryPaths([file]).has(file)) unsafe();
  const {bytes,truncated} = readNote(file,32*1024*1024);
  if (truncated) fail('VAULT_UNAVAILABLE');
  const body = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const restricted = sensitive(relative) || sensitive(body);
  const url = new URL('obsidian://open');
  url.searchParams.set('vault',path.basename(root));
  url.searchParams.set('file',relative);
  return {body,restricted,uri:url.href.replaceAll('+','%20')};
}
function search(root,query,offset=0) {
  if(!Number.isSafeInteger(offset)||offset<0||offset>100000)fail('INPUT');
  let matched=0,hasMore=false;
  if (typeof query !== 'string' || query.length > 120 || /\p{C}/u.test(query)) fail('INPUT');
  const fold = text => text.toUpperCase().toLowerCase();
  const term = fold(query.trim()), results = [];
  let truncated = false;
  function visit(dir,restricted) {
    const parentStat = inspect(dir,true);
    const names = fs.readdirSync(dir).filter(n => !n.startsWith('.') && literal(n))
      .sort((a,b) => a.localeCompare(b,'en'));
    const allowed = ordinaryPaths(names.map(n => path.join(dir,n)));
    for (const name of names) {
      if (hasMore) break;
      const file = path.join(dir,name);
      if (!allowed.has(file)) { truncated = true; continue; }
      let enter = false;
      try {
        const st = fs.lstatSync(file);
        if (st.isDirectory()) {
          const child = inspect(file,true);
          enter = true;
          pin(file,child);
          visit(file,restricted || sensitive(name));
        } else if (path.extname(name).toLowerCase() === '.md') {
          const {bytes,truncated:cut} = readNote(file,docLimit);
          truncated ||= cut;
          const note = bytes.toString('utf8').replace(/^\uFEFF/,''), stem = path.parse(name).name;
          const at = fold(note).indexOf(term);
          if (at < 0 && !fold(stem).includes(term)) continue;
          if(matched++<offset)continue;
          if(results.length===resultLimit){hasMore=true;break;}
          const title = /^#[ \t]+(.{1,200})[ \t]*$/m.exec(note.slice(0,8192))?.[1].trim() || stem;
          const start = Math.max(0,at-35), snippet = note.slice(start,start+170).trim().replace(/\s+/g,' ');
          const marked = restricted || cut || sensitive(name) || sensitive(note);
          results.push({relative:path.relative(root,file).split(path.sep).join('/'),title,snippet,restricted:marked,label:marked?'企业受限 · 禁用于公开外发':'仅本机检索'});
        }
      } catch { truncated = true; }
      finally { if (enter) pin(dir,parentStat); }
    }
  }
  visit(root,false);
  return {results,truncated:truncated||hasMore,...(hasMore?{nextOffset:offset+results.length}:{})};
}
function run(req) {
  const {root,fixture,op,name} = req;
  checkRoot(root,fixture);
  if (op === 'archive') archivePath(req.kind,name);
  if (op === 'decision-read' && (!validName(name) || !name.startsWith('SQ6_'))) fail('INPUT');
  pinRoot(root,fixture && (op === 'prepare' || op === 'archive'));
  if (op === 'prepare' && fixture) return true;
  if (op === 'archive') return archive(root,req);
  if (op === 'search') return search(root,req.query,req.offset);
  if (op === 'read') return readMarkdown(root,req.relative);
  if (op === 'decision-list' || op === 'decision-read') {
    let dir;
    try { dir = enterArchive(root,'decision',false); }
    catch (err) { if (op === 'decision-list' && err.code === 'ENOENT') return []; throw err; }
    if (op === 'decision-list') {
      const paths = fs.readdirSync(dir).filter(n => validName(n) && n.startsWith('SQ6_')).map(n => path.join(dir,n));
      return [...ordinaryPaths(paths)].filter(p => {
        try { inspect(p,false); return true; } catch { return false; }
      }).sort().map(p => path.basename(p));
    }
    const file = path.join(dir,name);
    if (!ordinaryPaths([file]).has(file)) unsafe();
    const {bytes,truncated} = readNote(file,8192);
    if (truncated) fail('INPUT');
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }
  fail('INPUT');
}
if (process.argv[1] === moduleFile && process.argv[2] === '--vault-operation') {
  let result;
  try { result = {value:run(JSON.parse(fs.readFileSync(0,'utf8')))}; }
  catch (err) { result = {error:Object.hasOwn(statuses,err.message) ? err.message : 'VAULT_UNAVAILABLE'}; }
  process.stdout.write(JSON.stringify(result));
}
function reply(stdout) {
  const result = JSON.parse(stdout);
  if (result.error) fail(result.error);
  return result.value;
}
export function createVault(root=notesRoot,fixture=false) {
  checkRoot(root,fixture);
  const references = new Map();
  const request = (op,fields) => JSON.stringify({op,root,fixture,...fields});
  function sync(op,fields) {
    let stdout;
    try { stdout = execFileSync(process.execPath,childArgs,{...options,input:request(op,fields)}); }
    catch { fail('VAULT_UNAVAILABLE'); }
    return reply(stdout);
  }
  function background(op,fields,limits=options) {
    return new Promise((resolve,reject) => {
      const child = execFile(process.execPath,childArgs,limits,(err,stdout) => {
        try { if (err) fail('VAULT_UNAVAILABLE'); resolve(reply(stdout)); } catch (error) { reject(error); }
      });
      child.stdin.on('error',() => {});
      child.stdin.end(request(op,fields));
    });
  }
  return {
    prepareFixture() { if (fixture) sync('prepare'); },
    archive(kind,name,body) {
      archivePath(kind,name);
      if (typeof body !== 'string' || Buffer.byteLength(body) > 65536) fail('INPUT');
      return sync('archive',{kind,name,body});
    },
    decisionNames:() => sync('decision-list'),
    decisionBody:name => sync('decision-read',{name}),
    async search(query,offset=0) {
      if (typeof query !== 'string' || query.length > 120 || /\p{C}/u.test(query)) fail('INPUT');
      const page = await background('search',{query,offset});
      page.results = page.results.map(({relative,...item}) => {
        const ref = createHash('sha256').update(relative).digest('hex');
        references.delete(ref);
        references.set(ref,relative);
        if (references.size > 4096) references.delete(references.keys().next().value);
        return {...item,ref};
      });
      return page;
    },
    async read(ref) {
      if (typeof ref !== 'string' || !references.has(ref)) fail('INPUT');
      return background('read',{relative:references.get(ref)},{...options,maxBuffer:192*1024*1024});
    },
  };
}
