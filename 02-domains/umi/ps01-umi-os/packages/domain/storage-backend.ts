import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export function storageSettings(env:NodeJS.ProcessEnv=process.env,platform=process.platform){
 const backend=env.STORAGE_BACKEND??'windows_bridge';
 if(backend==='windows_bridge'){
  // Preserve the frozen Windows runtime and its native manifest. The original
  // copy stays in place; this isolated adaptation does not rebuild that bridge.
  const core=fileURLToPath(new URL('../../../../P04/journal-seq-fix-20261029-56/core/bin/temp-measure-fix-01/',import.meta.url));
  return {backend,root:path.resolve(core,'../../storage'),command:path.join(core,'WorkbenchApprovalBridge.exe'),args:[] as string[],core};
 }
 if(backend!=='local')throw Error('STORAGE_BACKEND_REFUSED');
 if(platform!=='linux')throw Error('LOCAL_STORAGE_REQUIRES_LINUX');
 const root=env.MVP06_STORAGE_ROOT,manifest=env.MVP06_STORAGE_MANIFEST;
 if(!root||!manifest||!path.posix.isAbsolute(root)||!path.posix.isAbsolute(manifest)||/[\\\x00-\x1f]/.test(root+manifest)||path.posix.normalize(root)!==root||path.posix.normalize(manifest)!==manifest||root==='/'||root.endsWith('/'))throw Error('LOCAL_STORAGE_PATH_REQUIRED');
 return {backend,root,command:'/usr/bin/python3',args:['-I',fileURLToPath(new URL('../../ops/linux/local-storage.py',import.meta.url)),manifest,root],core:''};
}
export function verifiedStorageCommand(){
 const settings=storageSettings();
 const artifact=settings.backend==='local'?settings.args[1]:settings.command;
 const manifestFile=settings.backend==='local'?fileURLToPath(new URL('../../ops/linux/backend-build.json',import.meta.url)):path.join(settings.core,'bridge-build.json');
 const build=JSON.parse(fs.readFileSync(manifestFile,'utf8').replace(/^\uFEFF/,''));
 if(createHash('sha256').update(fs.readFileSync(artifact)).digest('hex')!==build.sha256)throw Error('PG_ADMISSION_BUILD_MISMATCH');
 return settings;
}

export function allowedLocalOrigin(origin:string,loopback:string,backend:string,pinned?:string){
 if(origin===loopback)return true;
 if(backend!=='local'||origin!==pinned)return false;
 try{const u=new URL(origin);return u.origin===origin&&u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.[a-z0-9-]+\.ts\.net$/.test(u.hostname);}
 catch{return false;}
}
