import type {Pool} from 'pg';
import type {Profile} from '../packages/domain/config.ts';

export const runtimeRoot:string;
export function runtimeBuild():string;
export function safeFailure(error:unknown):{code:string;summary:string;frames:[];cause_code:string|null};
export function schemaReadiness(client:Pick<Pool,'query'>,role:'api'|'worker'):Promise<void>;
export function validReceipt(receipt:unknown,item:unknown,instanceId:string,now?:number):boolean;
export function receiptPath(profile:Profile,serviceId:string):string;
export function installShutdown(serviceId:string|undefined,close:()=>Promise<void>):()=>void;
