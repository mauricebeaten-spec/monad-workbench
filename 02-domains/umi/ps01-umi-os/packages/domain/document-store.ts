import {createHash, randomUUID} from 'node:crypto';
import {constants as fs} from 'node:fs';
import {open, link, lstat, realpath, unlink} from 'node:fs/promises';
import {basename,isAbsolute, join} from 'node:path';
import {removeConfirmedDocumentUpload,removeSandboxObject,removeSandboxUpload,verifyDeletionDirectory} from './document-cleanup.ts';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import type {Readable} from 'node:stream';
import {AppError} from './security.ts';

export const maxDocumentBytes = 52428800;
export const documentFormats = {
    'application/pdf':'pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx'
} as const;
export type DocumentMime = keyof typeof documentFormats;
export type BlobMetadata = {id:string, mime:DocumentMime, sha256:string, size_bytes:number};
export type Extracted = {status:'TEXT'|'NO_TEXT_LAYER',page_basis:'PDF_PHYSICAL'|'OOXML_EXPLICIT_BREAKS',isolation:'landlock'|'seccomp',
    fragments:{page:number,location:Record<string,unknown>,text:string}[]};
const parser = fileURLToPath(new URL('../document-parser/extract.py',import.meta.url));
const sha = (b:Buffer) => createHash('sha256').update(b).digest('hex');
let parsing = 0;

function formatMatches(bytes:Buffer, mime:DocumentMime) {
    return mime==='application/pdf' ? bytes.subarray(0,5).equals(Buffer.from('%PDF-')) :
        bytes.subarray(0,4).equals(Buffer.from([0x50,0x4b,3,4]));
}

export class DocumentStore {
    constructor(private readonly root:string|undefined) {}

    private async directory() {
        const path=this.root;
        if (!path || !isAbsolute(path) || process.platform!=='linux' || typeof process.getuid!=='function' || process.getuid()===0)
            throw new AppError(503,'DOCUMENT_STORE_UNAVAILABLE');
        const info=await lstat(path);
        if (await realpath(path)!==path || !info.isDirectory() || info.uid!==process.getuid() || (info.mode&0o077)!==0)
            throw new AppError(503,'DOCUMENT_STORE_UNAVAILABLE');
        return path;
    }

    private async file(meta:BlobMetadata) {
        if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(meta.id)) throw new AppError(400,'INVALID_DOCUMENT_ID');
        return join(await this.directory(),meta.id);
    }

    async bytes(meta:BlobMetadata) {
        const path=await this.file(meta);
        const file=await open(path,fs.O_RDONLY|fs.O_NOFOLLOW).catch((e:NodeJS.ErrnoException)=>{
            if(e.code==='ENOENT')throw new AppError(409,'UPLOAD_INCOMPLETE');
            throw e;
        });
        try {
            const stat=await file.stat();
            if(!stat.isFile() || stat.size!==meta.size_bytes || stat.size>maxDocumentBytes || (stat.mode&0o077)!==0 || stat.uid!==process.getuid!())
                throw new AppError(422,'DOCUMENT_DIGEST_MISMATCH');
            const bytes=await file.readFile();
            if(bytes.length!==meta.size_bytes || sha(bytes)!==meta.sha256)throw new AppError(422,'DOCUMENT_DIGEST_MISMATCH');
            return bytes;
        } finally { await file.close(); }
    }

    async receive(meta:BlobMetadata, body:Readable) {
        const confined=process.env.MWB_P05_D220_SANDBOX!==undefined;
        if(confined)await verifyDeletionDirectory(this.root);
        const path=await this.file(meta), temp=path+'.'+randomUUID()+'.part';
        const file=await open(temp,'wx',0o600);
        let length=0, header=Buffer.alloc(0);
        const hash=createHash('sha256');
        try {
            for await(const part of body) {
                const bytes=Buffer.from(part);
                length+=bytes.length;
                if(length>meta.size_bytes || length>maxDocumentBytes)throw new AppError(413,'DOCUMENT_TOO_LARGE');
                if(header.length<8)header=Buffer.concat([header,bytes.subarray(0,8-header.length)]);
                hash.update(bytes);
                await file.writeFile(bytes);
            }
            if(length!==meta.size_bytes || hash.digest('hex')!==meta.sha256)throw new AppError(422,'DOCUMENT_DIGEST_MISMATCH');
            if(!formatMatches(header,meta.mime))throw new AppError(422,'DOCUMENT_TYPE_MISMATCH');
            await file.sync();
            try { await link(temp,path); }
            catch(e) { if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e; await this.bytes(meta); }
            const dir=await open(await this.directory(),'r');
            try { await dir.sync(); } finally { await dir.close(); }
        } finally {
            try{
                if(confined)await removeSandboxObject(this.root,basename(temp),{part:await file.stat()});
                else if(join(await this.directory(),basename(temp))===temp)await unlink(temp);
            }finally{await file.close();}
        }
    }

    async removeDeletedObject(id:string,expected?:{size_bytes:number;sha256:string}) {
        await removeSandboxUpload(this.root,id,expected);
    }

    async removeConfirmedTrashUpload(id:string,expected:{size_bytes:number;sha256:string}) {
        await removeConfirmedDocumentUpload(this.root,id,expected);
    }
}

export async function extractDocument(bytes:Buffer, mime:DocumentMime):Promise<Extracted> {
    if(parsing>=2)throw new AppError(429,'DOCUMENT_PARSER_BUSY');
    if(process.platform!=='linux')throw new AppError(503,'PARSER_SANDBOX_UNAVAILABLE');
    parsing++;
    try {
        return await new Promise<Extracted>((resolve,reject)=>{
            const child=spawn('/usr/bin/python3',['-I','-B',parser,documentFormats[mime],process.execPath],{
                env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8',LC_ALL:'C.UTF-8'},stdio:['pipe','pipe','ignore'],cwd:'/'});
            let total=0, timedOut=false;const chunks:Buffer[]=[];
            const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},12000);
            child.stdin.on('error',()=>{ /* Exit status classifies a closed input pipe. */ });
            child.stdout.on('data',(part:Buffer)=>{
                total+=part.length;
                if(total>6*1024*1024)child.kill('SIGKILL');else chunks.push(part);
            });
            child.once('error',()=>{clearTimeout(timer);reject(new AppError(503,'PARSER_SANDBOX_UNAVAILABLE'));});
            child.once('close',(code,signal)=>{
                clearTimeout(timer);
                if(timedOut || total>6*1024*1024){reject(new AppError(422,'DOCUMENT_LIMIT'));return;}
                if(signal==='SIGSYS'){reject(new AppError(422,'UNSAFE_DOCUMENT'));return;}
                let data;
                try {data=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {reject(new AppError(422,'DOCUMENT_INVALID'));return;}
                if(code!==0 || data.error){
                    const known=['UNSAFE_DOCUMENT','DOCUMENT_LIMIT','DOCUMENT_TYPE_MISMATCH','PARSER_SANDBOX_UNAVAILABLE'];
                    reject(new AppError(data.error==='PARSER_SANDBOX_UNAVAILABLE'?503:422, known.includes(data.error)?data.error:'DOCUMENT_INVALID'));return;
                }
                if(!['landlock','seccomp'].includes(data.isolation) || !['TEXT','NO_TEXT_LAYER'].includes(data.status) ||
                   !['OOXML_EXPLICIT_BREAKS','PDF_PHYSICAL'].includes(data.page_basis) ||
                   !Array.isArray(data.fragments) || data.fragments.length>12000 ||
                   !data.fragments.every((f:Extracted['fragments'][number])=>Number.isInteger(f.page)&&f.page>0&&typeof f.text==='string'&&f.location&&typeof f.location==='object')) {
                    reject(new AppError(422,'DOCUMENT_INVALID'));return;
                }
                resolve(data);
            });
            child.stdin.end(bytes);
        });
    } finally {parsing--;}
}
