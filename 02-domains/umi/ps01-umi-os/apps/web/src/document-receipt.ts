import {protectRequest} from './tab-account';
import {api,ApiError} from './shared';

// In this browser document only. A different account, new grant or a paused
// session has a different signal. No file, filename, source, text or digest
// is retained in this index. Closing or reloading the tab drops the index.
type Outcome={status:'confirmed'|'uncertain'}|{status:'declined';reason:string};
export type Submission={documentId:string;versionId:string;number:number;result:Promise<Outcome>};
type Entries=Map<string,Submission>;
const byAccess=new WeakMap<AbortSignal,Entries>();

export function transferSlot(root:string,actor:string,local:Entries){
    const account=protectRequest(root,'GET');
    const scope=account.reads;
    if(scope&&account.headers['X-MWB-Expected-Actor']!==actor)throw Error('账户已变化，请重新打开文档。');
    let index=scope?byAccess.get(scope):local;
    if(!index){
        const items:Entries=new Map();
        byAccess.set(scope!,items);
        scope!.addEventListener('abort',()=>items.clear(),{once:true});
        index=items;
    }
    const entries=index;
    return {
        get(){account.guard();return entries.get(root);},
        drop(entry:Submission){if(entries.get(root)===entry)entries.delete(root);},
        send(documentId:string,versionId:string,number:number,sha256:string,size:number){
            account.guard();
            if(entries.has(root))throw Error('请先核对上一份文档。');
            const packet={documentId,versionId,number,result:finish(versionId,sha256,size)};
            entries.set(root,packet);
            return packet;
        }
    };
}

async function finish(id:string,sha256:string,size:number):Promise<Outcome>{
    try{
        const receipt=await api<{job_id:string;status:string}>('/api/v1/attachments/complete','POST',
            {upload_id:id,sha256,size_bytes:size},crypto.randomUUID(),120000);
        return {status:receipt?.job_id===id&&receipt.status==='COMPLETED'?'confirmed':'uncertain'};
    }catch(e){
        // These two parser checks run before the server begins a version transaction.
        if(e instanceof ApiError&&([400,401,403,404,409,413,415,422].includes(e.status)||
            e.status===429&&e.message==='DOCUMENT_PARSER_BUSY'||e.status===503&&e.message==='PARSER_SANDBOX_UNAVAILABLE')){
            const reason=/^[A-Z][A-Z0-9_]{0,64}$/.test(e.message)?e.message:'';
            return {status:'declined',reason};
        }
        return {status:'uncertain'};
    }
}
