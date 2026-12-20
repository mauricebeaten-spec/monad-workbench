import {closeSync,constants,fstatSync,fsyncSync,openSync,writeSync} from 'node:fs';
import path from 'node:path';
import {AppError} from './security.ts';

export type DraftEntry='MEETING_SUMMARY'|'KNOWLEDGE_QA'|'TASK_EXTRACT'|'TODAY_AI_TRIAGE'|'TODAY_VOICE_ASR'|'TODAY_VOICE_TRIAGE';
export type UpstreamHttpDetails={upstream_status:number|'UNOBSERVED';upstream_code:string};
// Reserve space for a maximum-length error name and a redacted status.
const width=42+',"upstream_status":"UNOBSERVED","upstream_code":'.length+66;
const unavailable=()=>new AppError(503,'AI_OUTBOUND_AUDIT_UNAVAILABLE');

function codeSlot(code:string,upstream?:UpstreamHttpDetails){
    if(!/^[A-Z][A-Z0-9_]{0,39}$/u.test(code))throw unavailable();
    const suffix=upstream
        ?',"upstream_status":'+JSON.stringify(upstream.upstream_status)+',"upstream_code":'+JSON.stringify(upstream.upstream_code)
        :'';
    const value=JSON.stringify(code)+suffix;
    if(value.length>width)throw unavailable();
    return Buffer.from(value.padEnd(width,' '),'ascii');
}

function writeAll(fd:number,data:Buffer,position:number){
    let written=0;
    while(written<data.length){
        const count=writeSync(fd,data,written,data.length-written,position+written);
        if(count<=0)throw unavailable();
        written+=count;
    }
}

// Called with the cross-process Qwen quota lock held. One durable row is
// reserved before the socket opens. Positional writes settle independent rows.
export function beginOutboundAudit(runtime:string,time:Date,entry:DraftEntry,characters:number){
    let fd:number|undefined;
    try{
        const file=path.join(runtime,'qwen-outbound-events.jsonl');
        const handle=openSync(file,constants.O_RDWR|constants.O_CREAT|(constants.O_NOFOLLOW||0),0o600);
        fd=handle;
        const info=fstatSync(handle);
        if(!info.isFile()||info.nlink!==1||
            (process.platform==='linux'&&(info.uid!==process.getuid?.()||(info.mode&0o777)!==0o600)))throw unavailable();
        const prefix=Buffer.from(JSON.stringify({time:time.toISOString(),entry,characters}).slice(0,-1)+',"result_code":');
        const offset=info.size+prefix.length;
        writeAll(handle,Buffer.concat([prefix,codeSlot('AI_OUTBOUND_UNOBSERVED'),Buffer.from('}\n')]),info.size);
        fsyncSync(handle);
        if(process.platform==='linux'){
            const parent=openSync(runtime,'r');
            try{fsyncSync(parent);}finally{closeSync(parent);}
        }
        return (code:string,upstream?:UpstreamHttpDetails)=>{
            try{
                writeAll(handle,codeSlot(code,upstream),offset);
                fsyncSync(handle);
            }catch{throw unavailable();}
            finally{closeSync(handle);}
        };
    }catch{
        if(fd!==undefined)closeSync(fd);
        throw unavailable();
    }
}
