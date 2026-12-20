import {AppError} from '../../../packages/domain/security.ts';

// Each local API process holds only actor + operation IDs. Do not evict while
// it is running. The first attempt can be billable even when no result arrives.
export function triageOnce(kind:'TRIAGE'|'VOICE'){
    const keys=new Set<string>();
    return async function once<T>(actor:string,key:unknown,run:(reserved:()=>void)=>Promise<T>){
        if(typeof key!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key))
            throw new AppError(400,'IDEMPOTENCY_KEY_REQUIRED');
        const token=actor+':'+key.toLowerCase();
        if(keys.has(token))throw new AppError(409,kind+'_ALREADY_SUBMITTED');
        if(keys.size>=32768)throw new AppError(503,kind+'_REPLAY_CAPACITY');
        keys.add(token);
        let retained=false;
        try{
            const value=await run(()=>{retained=true;});
            retained=true;
            return value;
        }finally{
            if(!retained)keys.delete(token);
        }
    };
}
