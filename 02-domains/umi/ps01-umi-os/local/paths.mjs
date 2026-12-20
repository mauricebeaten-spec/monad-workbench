import fs from 'node:fs';
import path from 'node:path';

export const shadow = path.resolve(import.meta.dirname, '..');
export const root = path.resolve(shadow, '../../..');
export const cache = path.join(root, '06-runtime/cache/umi');
export const vault = path.join(root, '04-vault/umi/02-decision-logs');
export const origin = 'http://127.0.0.1:4349';

export function guarded(p, tree=false) {
  const abs=path.resolve(p);
  if(abs!==root && !abs.startsWith(root+path.sep))throw Error('SHADOW_LOCATION');
  const st=fs.lstatSync(abs,{throwIfNoEntry:false});
  if(!st){guarded(path.dirname(abs));return abs;}
  if(st.isSymbolicLink() || fs.realpathSync.native(abs)!==abs ||
      st.isFile() && st.nlink!==1)throw Error('SHADOW_LINK');
  if(tree&&st.isDirectory())for(const name of fs.readdirSync(abs))guarded(path.join(abs,name),true);
  return abs;
}
export function localOnly(){
  if(process.platform!=='win32'||path.resolve(process.cwd())!==shadow)throw Error('SHADOW_LOCATION');
  for(const k of Object.keys(process.env))
    if(/^(PG|MWB_|DATABASE_|WORKER_DATABASE_|BETTER_AUTH_|AUTH_|VITE_|PUBLIC_|EVIDENCE_|LIVE_AI_|EXTERNAL_)/i.test(k))delete process.env[k];
  process.env.BETTER_AUTH_TELEMETRY='false';
  fs.mkdirSync(cache,{recursive:true});
  guarded(shadow);guarded(cache);guarded(path.join(shadow,'.local'),true);
}
