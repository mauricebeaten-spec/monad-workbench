import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';

export const projectRoot=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export function canonicalPath(value,base=projectRoot){
 if(value instanceof URL)value=fileURLToPath(value);
 if(Buffer.isBuffer(value))value=value.toString();
 if(typeof value!=='string')return null;
 const full=path.resolve(base,value.replaceAll('\\',path.sep));
 let existing=full;const tail=[];
 while(!fs.existsSync(existing)&&path.dirname(existing)!==existing){tail.unshift(path.basename(existing));existing=path.dirname(existing);}
 return path.join(fs.existsSync(existing)?fs.realpathSync(existing):existing,...tail).replaceAll('\\','/').toLowerCase();
}
export function assertEvidenceWrite(value,base=projectRoot){
 const normalized=canonicalPath(value,base);
 rejectAccepted(normalized);
 return value;
}
function rejectAccepted(normalized){if(normalized&&/(?:^|\/)outputs\/p0[123][^/]*(?:\/|$)/i.test(normalized))throw new Error('ACCEPTED_EVIDENCE_WRITE_REFUSED: '+normalized);}
export function evidenceRoot(){
 if(!process.env.EVIDENCE_OUTPUT_ROOT){const id=new Date().toISOString().replaceAll(':','-')+'-'+randomUUID();process.env.EVIDENCE_OUTPUT_ROOT=path.join(projectRoot,'outputs/P04/runs',id);}
 const root=path.resolve(process.env.EVIDENCE_OUTPUT_ROOT);assertEvidenceWrite(root);
 const canonical=canonicalPath(root),allowed=canonicalPath(path.join(projectRoot,'outputs/P04/runs'))+'/';
 if(!canonical.startsWith(allowed)||canonical.slice(allowed.length).includes('/'))throw new Error('EVIDENCE_RUN_ROOT_REFUSED');
 fs.mkdirSync(root,{recursive:true});return root;
}
export function evidencePath(relative=''){const root=evidenceRoot(),target=path.resolve(root,relative);assertEvidenceWrite(target);if(target!==root&&!target.startsWith(root+path.sep))throw new Error('EVIDENCE_PATH_ESCAPE');return target;}
const canonicalProjectRoot=canonicalPath(projectRoot);
function rejectAncestor(name,p){if(p&&['rm','rmdir','rename','cp'].includes(name)&&(p.endsWith('/outputs')||canonicalProjectRoot.startsWith(p+'/')||p===canonicalProjectRoot))throw new Error('ACCEPTED_EVIDENCE_ANCESTOR_REFUSED');}
export function assertEvidenceAncestor(name,value){rejectAncestor(name,canonicalPath(value,process.cwd()));}
export function installEvidenceWriteGuard(){
 const marker=Symbol.for('mwb.evidence.guard');if(globalThis[marker])return;globalThis[marker]=true;
 const indexes={writeFile:[0],appendFile:[0],mkdir:[0],mkdtemp:[0],unlink:[0],rm:[0],rmdir:[0],truncate:[0],rename:[0,1],copyFile:[1],cp:[1],link:[1],symlink:[1],chmod:[0],chown:[0],utimes:[0],createWriteStream:[0]};
 function check(name,args,indices){
  for(const i of indices){const p=canonicalPath(args[i],process.cwd());rejectAccepted(p);
   // Recursive/rename operations on a parent must not bypass child protection.
   rejectAncestor(name,p);
   if(p&&name!=='mkdir'&&/\/.local\/evidence-archive\/(?:before-blobs\/|[^/]+\/before-manifest\.json$)/.test(p)&&fs.existsSync(args[i]))throw new Error('IMMUTABLE_BEFORE_ARCHIVE_REFUSED');
  }
 }
 for(const [name,indices]of Object.entries(indexes))for(const [owner,key]of [[fs,name],[fs,name+'Sync'],[fsp,name]])if(typeof owner[key]==='function'){const original=owner[key];owner[key]=function(...args){check(name,args,indices);return original.apply(this,args);};}
 for(const [owner,key]of [[fs,'open'],[fs,'openSync'],[fsp,'open']]){const original=owner[key];owner[key]=function(...args){const flags=args[1];if(typeof flags==='number'?Boolean(flags&(fs.constants.O_WRONLY|fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_APPEND)):/[wa+]/.test(flags??'r'))check('open',args,[0]);return original.apply(this,args);};}
 syncBuiltinESMExports();
}
export function enableEvidenceProtection(){
 evidenceRoot();installEvidenceWriteGuard();
 const preload=pathToFileURL(fileURLToPath(new URL('./evidence-preload.mjs',import.meta.url))).href;
 if(!(process.env.NODE_OPTIONS??'').includes(preload))process.env.NODE_OPTIONS=((process.env.NODE_OPTIONS??'')+' --import='+preload).trim();
}
export function acceptedInventory(root=projectRoot){
 const files=[];const outputs=path.join(root,'outputs');
 function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isSymbolicLink())throw new Error('ACCEPTED_ARCHIVE_SYMLINK_REFUSED');if(e.isDirectory())walk(p);else{const bytes=fs.readFileSync(p);files.push({path:path.relative(root,p).replaceAll('\\','/'),size:bytes.length,sha256:sha256(bytes)});}}}
 if(fs.existsSync(outputs))for(const d of fs.readdirSync(outputs,{withFileTypes:true}))if(d.isDirectory()&&/^P0[123]/i.test(d.name))walk(path.join(outputs,d.name));
 return files.sort((a,b)=>a.path.localeCompare(b.path));
}
export function archiveAccepted(label='run',root=projectRoot){
 const archive=path.join(root,'.local/evidence-archive'),run=path.join(archive,new Date().toISOString().replaceAll(':','-')+'-'+label+'-'+randomUUID());
 fs.mkdirSync(run,{recursive:true});fs.mkdirSync(path.join(archive,'before-blobs'),{recursive:true});const files=acceptedInventory(root);
 for(const entry of files){const bytes=fs.readFileSync(path.join(root,entry.path));if(sha256(bytes)!==entry.sha256)throw new Error('ACCEPTED_CHANGED_DURING_ARCHIVE');const blob=path.join(archive,'before-blobs',entry.sha256);if(!fs.existsSync(blob))fs.writeFileSync(blob,bytes,{flag:'wx'});if(sha256(fs.readFileSync(blob))!==entry.sha256)throw new Error('BEFORE_ARCHIVE_CORRUPT');}
 const manifest={created_at:new Date().toISOString(),root,run,files};fs.writeFileSync(path.join(run,'before-manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});return manifest;
}
export function compareAccepted(before){
 const after=acceptedInventory(before.root),previous=new Map(before.files.map(f=>[f.path,f])),current=new Map(after.map(f=>[f.path,f]));
 const changed=[...new Set([...previous.keys(),...current.keys()])].filter(p=>previous.get(p)?.sha256!==current.get(p)?.sha256);
 const afterCopies=[];
 for(const p of changed){const source=path.join(before.root,p);if(fs.existsSync(source)){const destination=path.join(before.run,'after-changed',sha256(Buffer.from(p))+'.bytes');fs.mkdirSync(path.dirname(destination),{recursive:true});fs.copyFileSync(source,destination,fs.constants.COPYFILE_EXCL);afterCopies.push({original_path:p,copy:destination,sha256:sha256(fs.readFileSync(destination))});}}
 const result={status:changed.length?'FAIL':'PASS',before_manifest:path.join(before.run,'before-manifest.json'),before_bytes_directory:path.join(before.root,'.local/evidence-archive/before-blobs'),file_count:before.files.length,changed,after_copies:afterCopies,meaning:'Current accepted files unchanged during this run; not a claim of original incident recovery'};
 fs.writeFileSync(path.join(before.run,'comparison.json'),JSON.stringify(result,null,2),{flag:'wx'});return result;
}
