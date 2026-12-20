import type {DraftEntry} from './ai-outbound-audit.ts';
import {AppError} from './security.ts';

type Delegate=(entry:DraftEntry,payload:unknown,signal:AbortSignal)=>Promise<unknown>;
let delegate:Delegate|undefined;
let selected=false;

// A desktop guest gets exactly one host. Closing it never selects another transport.
export const desktopSelected=()=>selected;
export const desktopReady=()=>delegate!==undefined;
export function attachDesktop(send:Delegate){
    if(selected||typeof send!=='function')throw Error('BRIDGE_ALREADY_SET');
    selected=true;
    delegate=send;
    return ()=>{delegate=undefined;};
}

export async function requestDesktop(entry:DraftEntry,body:string,signal:AbortSignal,onSend:()=>void){
    signal.throwIfAborted();
    const send=delegate;
    if(!send||Buffer.byteLength(body)>20*1024*1024)throw Error('BRIDGE_UNAVAILABLE');
    const wait=send(entry,JSON.parse(body),signal);
    try{onSend();}catch(e){void wait.catch(()=>{});throw e;}
    const result=await wait;
    signal.throwIfAborted();
    if(delegate!==send||!result||typeof result!=='object')throw Error('BRIDGE_UNAVAILABLE');
    const text=JSON.stringify(result);
    if(Buffer.byteLength(text)>64_000)throw new AppError(422,'AI_OUTPUT_TOO_LONG');
    return text;
}
