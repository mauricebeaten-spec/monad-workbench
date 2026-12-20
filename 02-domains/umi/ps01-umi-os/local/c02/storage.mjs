import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createVault,notesRoot} from '../c06/vault.mjs';

// All names below come from code or a validated digest. Reject links throughout
// the configured data roots, including entries replaced between restarts.
function inspect(name) {
  const parent=path.dirname(name);
  if(parent!==name) inspect(parent);
  const st=fs.lstatSync(name,{throwIfNoEntry:false});
  if(st && (st.isSymbolicLink() || st.isFile() && st.nlink!==1 ||
    path.relative(name,fs.realpathSync.native(name))!=='')) throw Error('UNSAFE_DATA_PATH');
  return st;
}
function directory(dir) {
  if(typeof dir!=='string' || !path.isAbsolute(dir) || path.resolve(dir)===path.parse(dir).root) throw Error('DATA_ROOT');
  dir=path.resolve(dir);
  inspect(dir);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(!inspect(dir)?.isDirectory()) throw Error('DATA_ROOT');
  return dir;
}
function syncDir(dir) {
  if(process.platform==='win32') return;
  const fd=fs.openSync(dir,'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function fileAt(dir,name) {
  if(!/^[A-Za-z0-9_.-]{1,160}$/.test(name) || name.startsWith('.')) throw Error('INVALID_NAME');
  const dest=path.join(dir,name);
  inspect(dest);
  return dest;
}
export function files(config,fixture=false) {
  const vault=createVault(config.vaultDir,fixture);
  const rel=path.relative(notesRoot,path.resolve(config.stateDir));
  if(!rel||!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep))throw Error('ROOT_OVERLAP');
  const data=directory(config.stateDir);
  vault.prepareFixture();
  function read(name, fallback=null) {
    const file=fileAt(data,name+'.json');
    if(!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file,'utf8'));
  }
  function save(name,value) {
    const dest=fileAt(data,name+'.json'),tmp=path.join(data,'.umi-'+randomUUID()+'.tmp');
    const body=JSON.stringify(value)+'\n';
    fs.writeFileSync(tmp,body,{flag:'wx',mode:0o600,flush:true});
    try {
      fs.renameSync(tmp,dest);
    } finally { if(fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    syncDir(data);
  }
  return {
    read,save,vault,archive:vault.archive,
    decisions:()=>fs.readdirSync(data).filter(n=>/^decision-[a-f0-9]{24}\.json$/.test(n)).map(n=>read(n.slice(0,-5))),
  };
}
