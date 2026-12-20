// Only load and verify document text for an explicit preview.
import {checkedPage,verifiedSource,type SearchHit,type Source} from './document-reader.ts';
import {anchor,groupFor,object,pageStamp,textDigest,type Anchor,type Offered} from './finder-key.ts';

export type Passage=Anchor&{hit:SearchHit;locator:string;digest:string};
export type CheckedSource=Source&{hit:SearchHit;digest:string};
export function passage(space:string,row:unknown,slot:number,cursor?:string):Passage|null{
    const selected=anchor(space,row,slot,cursor);
    if(!selected||!object(row)||!object(row.data))return null;
    const hit=checkedPage(space,{items:[row],next_cursor:null})?.items[0]?.data;
    if(!hit||hit.source_kind||hit.field!=='BODY'||!hit.location||!hit.excerpt||row.excerpt!==hit.excerpt)return null;
    const ref=row.data.reference;
    if(!object(ref)||typeof ref.excerpt_hash!=='string'||typeof ref.locator!=='string')return null;
    return {...selected,hit,locator:ref.locator,digest:ref.excerpt_hash};
}
export function pagePath(q:string,scope:string,selected:Anchor){
    if(!q.trim()||q.length>100||scope&&scope!==selected.space)throw Error('INVALID_SEARCH_SCOPE');
    const params=new URLSearchParams({q});
    if(scope)params.set('workspace_id',scope);
    if(selected.cursor)params.set('cursor',selected.cursor);
    return '/api/v1/search?'+params;
}

// This can be an all-spaces page. Check each original slot independently,
// never project other rows into the selected workspace.
export async function checkPassages(group:Offered[],fresh:unknown,original:unknown):Promise<CheckedSource[]|null>{
    if(!group.length||group.length>20||groupFor(group[0],group).length!==group.length||
        !object(fresh)||!Array.isArray(fresh.items)||fresh.items.length>20||
        !(fresh.next_cursor===null||typeof fresh.next_cursor==='string'&&fresh.next_cursor.length>0&&fresh.next_cursor.length<=240)||
        fresh.offline_cache_only||new Set(group.map(p=>p.key)).size!==group.length)return null;
    const stamp=await pageStamp({items:fresh.items,next_cursor:fresh.next_cursor});
    if(group.some(p=>p.snapshot!==stamp))return null;
    const sources:CheckedSource[]=[],excerpts:Passage[]=[];
    for(const p of group){
        const live=passage(p.space,fresh.items[p.slot],p.slot,p.cursor);
        if(!live||p.key!==live.key||p.documentId!==live.documentId||p.versionId!==live.versionId||
            p.ordinal!==live.ordinal||p.position!==live.position)return null;
        const source=verifiedSource(p.space,live.hit,original);
        if(!source)return null;
        sources.push({...source,hit:live.hit,digest:live.digest});excerpts.push(live);
    }
    const proofs=await Promise.all(excerpts.map(async p=>(await textDigest(p.hit.excerpt!))===p.digest));
    return proofs.every(Boolean)?sources:null;
}
