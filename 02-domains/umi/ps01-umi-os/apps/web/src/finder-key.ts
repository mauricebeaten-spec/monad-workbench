// This is the small command-menu projection. It cannot open a document
// by itself. Never put the query, excerpt, or file name in a target or key.
export type Anchor={
    space:string;documentId:string;versionId:string;ordinal:number;
    slot:number;cursor?:string;key:string;position:string;
};
export type Offered=Anchor&{snapshot:string};

const id=(s:unknown):s is string=>typeof s==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s);
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
export function object(v:unknown):v is Record<string,unknown>{
    return !!v&&typeof v==='object'&&!Array.isArray(v);
}

// Bind the compact label to the same authorized record as the list item.
// Check the locator before showing an excerpt. The deferred reader then
// proves it against the current version and rechecks this exact result page.
export function anchor(space:string,row:unknown,slot:number,cursor?:string):Anchor|null{
    if(!id(space)||!Number.isSafeInteger(slot)||slot<0||slot>=20||cursor!==undefined&&(!cursor||cursor.length>240)||
        !object(row)||row.workspace_id!==space||row.kind!=='DOCUMENT'||row.projection_schema!=='document-search.v1')return null;
    const nav=row.navigation,h=row.data;
    if(!object(nav)||nav.workspace_id!==space||nav.tab!=='documents'||nav.route!=='/knowledge'||
        nav.kind!==row.kind||!id(nav.id)||!id(nav.version_id)||nav.version_id!==row.id||
        !object(h)||h.source_kind!==undefined||nav.id!==h.source_id||nav.version_id!==h.version_id||
        !positive(h.version)||row.row_version!==h.version||h.field!=='BODY'||!positive(h.ordinal)||
        typeof h.excerpt!=='string'||!h.excerpt||h.excerpt.length>320||h.excerpt!==row.excerpt)return null;
    const at=h.location;
    if(!object(at)||at.fragment!==h.ordinal||!positive(at.page)||!object(at.position))return null;
    const pdf=at.page_basis==='PDF_PHYSICAL';
    if(pdf?!positive(at.position.item):at.page_basis!=='OOXML_EXPLICIT_BREAKS'||!positive(at.position.paragraph))return null;
    const ref=h.reference,start=at.start_char,end=at.end_char;
    if(typeof h.source_label!=='string'||typeof h.title!=='string'||!(h.match==='EXACT'||h.match==='SEGMENTED')||
        !(start===0||positive(start))||!positive(end)||end-start!==Array.from(h.excerpt).length||
        !object(ref)||ref.source_id!==nav.id||ref.source_version!==String(h.version)||typeof ref.excerpt_hash!=='string'||
        !/^[0-9a-f]{64}$/.test(ref.excerpt_hash))return null;
    const locator=pdf?'pdf/page/'+at.page+'/item/'+at.position.item:
        'word/document.xml/paragraph/'+at.position.paragraph+'/break-group/'+at.page;
    if(ref.locator!==locator+'/chars/'+start+'-'+end)return null;
    return {space,slot,cursor,documentId:nav.id,versionId:nav.version_id,ordinal:h.ordinal,
        key:['passage',space,nav.id,nav.version_id,h.ordinal].join('|'),
        position:pdf?'第 '+at.page+' 页 · 文本项 '+at.position.item:'第 '+at.position.paragraph+' 段'};
}
export function groupFor<T extends Anchor>(selected:T,all:T[]){
    return all.filter(p=>p.space===selected.space&&p.cursor===selected.cursor&&
        p.documentId===selected.documentId&&p.versionId===selected.versionId);
}
export async function textDigest(text:string){
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
}
export function pageStamp(page:{items:unknown[];next_cursor:string|null}){
    return textDigest(JSON.stringify([page.items,page.next_cursor]));
}
