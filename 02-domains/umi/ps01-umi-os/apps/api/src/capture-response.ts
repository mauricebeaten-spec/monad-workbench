import {createHash} from 'node:crypto';
import {receiptText} from '../../../packages/contracts/capture-receipt';

const id=/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
type CaptureHeaders=Record<string,unknown>&{'x-mwb-capture':string;'idempotency-key':string};
export function captureOptIn(headers:Record<string,unknown>):headers is CaptureHeaders{
 const nonce=headers['x-mwb-capture'],key=headers['idempotency-key'];
 return typeof nonce==='string'&&id.test(nonce)&&typeof key==='string'&&id.test(key);
}
const allowed=new Set([
 '/api/v1/actions/:id/handoffs','/api/v1/workspaces/:space/actions','/api/v1/workspaces/:space/records','/api/v1/learning-items',
 '/api/v1/reminders','/api/v1/daily-today/ai-triage','/api/v1/daily-today/ai-voice-triage'
]);
type Request={method:string;url:string;routeOptions:{url?:string};headers:Record<string,unknown>};
export function captureResponse(req:Request,actor:string|undefined,status:number,value:unknown){
 if(req.method!=='POST'||!allowed.has(req.routeOptions.url??'')||!actor||status<200||status>=300||
    !captureOptIn(req.headers))return value;
 const nonce=req.headers['x-mwb-capture'],key=req.headers['idempotency-key'];
 const text=receiptText({actor,path:req.url,key,nonce},value);
 return {capture:createHash('sha256').update(text).digest('hex'),value};
}
