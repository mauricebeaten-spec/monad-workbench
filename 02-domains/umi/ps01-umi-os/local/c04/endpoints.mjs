import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const repoRoot=path.resolve(fileURLToPath(new URL('../../../../',import.meta.url)));
export const receivers=Object.freeze({work:'http://127.0.0.1:4351',ops:'http://127.0.0.1:4351',external:'http://127.0.0.1:4351'});
export const receiverOrigin='http://127.0.0.1:4351';
export function endpointManifest(keys){
  const hmac_keys=Object.fromEntries(Object.keys(receivers).map(source=>[source,keys[source]]));
  if(Object.values(hmac_keys).some(key=>typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))||new Set(Object.values(hmac_keys)).size!==3)throw Error('C04_LOCAL_KEYS');
  return {version:1,origin:receiverOrigin,receiver_url:receiverOrigin+'/api/umi/inbox',hmac_keys};
}
export function writeLocalEndpoints(keys){
  const dir=path.join(repoRoot,'05-ops/secrets'),dest=path.join(dir,'umi-local-endpoints.json');
  fs.mkdirSync(dir,{recursive:true});
  const stat=fs.lstatSync(dest,{throwIfNoEntry:false});
  if(fs.realpathSync.native(dir).toLowerCase()!==dir.toLowerCase()||stat&&(!stat.isFile()||stat.nlink!==1||fs.realpathSync.native(dest).toLowerCase()!==dest.toLowerCase()))throw Error('C04_ENDPOINT_PATH');
  const script=fileURLToPath(new URL('write-endpoints.ps1',import.meta.url));
  try{
    execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-File',script],{windowsHide:true,timeout:12000,
        input:Buffer.from(JSON.stringify(endpointManifest(keys))+'\n'),stdio:['pipe','ignore','pipe']});
  }catch(error){
    const code=/^C04_ENDPOINT_[A-Za-z0-9]+_\d+$/.exec(String(error.stderr??'').trim())?.[0];
    throw Error(code??'C04_ENDPOINT_ACL_OR_WRITE');
  }
}
