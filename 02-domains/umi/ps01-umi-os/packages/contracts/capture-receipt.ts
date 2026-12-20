// A per-dispatch receipt, separate from the reusable idempotency key.
// This detects a mixed or truncated response. Authentication stays with the session.
export type Dispatch={actor:string;path:string;key:string;nonce:string};
export function receiptText(req:Dispatch,value:unknown){
 return JSON.stringify(['mwb-capture-v1',req.actor,req.path,req.key,req.nonce,value]);
}
export async function unpackReceipt<T>(req:Dispatch,body:unknown){
 const packet=body as {capture?:unknown;value?:T}|null;
 if(!packet||typeof packet.capture!=='string'||!packet.value)throw Error('UNCONFIRMED_RECORD');
 const bytes=new TextEncoder().encode(receiptText(req,packet.value));
 const hash=await crypto.subtle.digest('SHA-256',bytes);
 if(Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')!==packet.capture)throw Error('UNCONFIRMED_RECORD');
 return packet.value;
}
