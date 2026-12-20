// Bind every result to a workspace, source and version before displaying it.
// Indexes are one-based in search. Character positions are Unicode code points.
type Position={paragraph?:number;item?:number;transform?:number[]};
type Locator={fragment:number;page_basis:string;page:number|null;position:Position;start_char:number;end_char:number};
export type LearningKind='LEARNING'|'EXPERIMENT'|'REVIEW';
export type SearchHit={
    source_id:string;version:number;version_id:string;title:string;source_label:string;
    source_kind?:'MEETING'|LearningKind;content_origin?:string|null;source_field?:string|null;
    field:'TITLE'|'SOURCE'|'BODY';match:'EXACT'|'SEGMENTED';ordinal:number;excerpt:string|null;location:Locator|null;
};
export type Page={items:{data:SearchHit}[];next_cursor:string|null};
export type Fragment={text:string;ordinal?:number;page?:number;location?:Position;content_origin?:string;field?:string};
type Span={start:number;end:number};
export type Source={fragments:Fragment[];index:number;basis:string;span?:Span};

export const collections={LEARNING:'learning-items',EXPERIMENT:'experiments',REVIEW:'reviews'} as const;
const id=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const natural=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const positive=(n:unknown):n is number=>natural(n)&&n>0;
function object(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v);}

function valid(hit:unknown):hit is SearchHit {
    if(!object(hit)||!id(hit.source_id)||!id(hit.version_id)||!positive(hit.version)||
        typeof hit.title!=='string'||typeof hit.source_label!=='string'||
        !(hit.match==='EXACT'||hit.match==='SEGMENTED'))return false;
    const kind=hit.source_kind;
    if(kind!==undefined && kind!=='MEETING' && !(typeof kind==='string'&&Object.hasOwn(collections,kind)))return false;
    if(hit.field!=='BODY'){
        return hit.location===null&&hit.excerpt===null&&((hit.field==='TITLE'&&hit.ordinal===0)||
            (hit.field==='SOURCE'&&hit.ordinal===-1&&kind===undefined));
    }
    const at=hit.location;
    if(!positive(hit.ordinal)||!object(at)||at.fragment!==hit.ordinal||!object(at.position)||
        typeof hit.excerpt!=='string'||!hit.excerpt||hit.excerpt.length>320||
        !natural(at.start_char)||!positive(at.end_char)||at.end_char-at.start_char!==Array.from(hit.excerpt).length)return false;
    if(kind){
        if(at.page!==null||at.position.paragraph!==hit.ordinal)return false;
        if(kind==='MEETING')return at.page_basis==='MEETING_PARAGRAPH';
        return at.page_basis==='LEARNING_PARAGRAPH'&&typeof hit.source_field==='string'&&
            (hit.content_origin==='COURSE_SOURCE'||hit.content_origin==='PERSONAL_UNDERSTANDING'||hit.content_origin==='AI_EXTENSION');
    }
    return positive(at.page)&&(at.page_basis==='PDF_PHYSICAL'?positive(at.position.item):
        at.page_basis==='OOXML_EXPLICIT_BREAKS'&&positive(at.position.paragraph));
}

export function checkedPage(space:string, raw:unknown):Page|null{
    if(!object(raw)||!Array.isArray(raw.items)||raw.items.length>20||
        !(raw.next_cursor===null||typeof raw.next_cursor==='string'&&raw.next_cursor.length>0&&raw.next_cursor.length<=240))return null;
    const items:Page['items']=[],seen=new Set<string>();
    for(const row of raw.items){
        if(!object(row)||!object(row.navigation)||!valid(row.data))return null;
        const nav=row.navigation,hit=row.data,kind=hit.source_kind??'DOCUMENT';
        const key=hit.version_id+'/'+hit.ordinal;
        if(seen.has(key)||row.workspace_id!==space||nav.workspace_id!==space||row.id!==hit.version_id||
            row.row_version!==hit.version||row.kind!==kind||nav.route!=='/knowledge'||nav.kind!==kind||
            nav.id!==hit.source_id||nav.version_id!==hit.version_id)return null;
        seen.add(key);
        items.push({data:hit});
    }
    return {items,next_cursor:raw.next_cursor};
}

function excerptAt(text:string,at:Locator){
    // Avoid making an array of every code point of a long source paragraph.
    let i=0,start=0,end=0;
    for(const ch of text){
        if(i<at.start_char)start+=ch.length;
        end+=ch.length;
        if(++i===at.end_char)return {start,end};
    }
    return null;
}

function sourceParts(hit:SearchHit, value:Record<string,unknown>):{fragments:Fragment[];basis:string}|null{
    if(!hit.source_kind){
        const body=value.extracted;
        if(value.id!==hit.version_id||value.document_id!==hit.source_id||value.version_no!==hit.version||
            value.filename!==hit.title||value.source_label!==hit.source_label||!object(body)||
            !Array.isArray(body.fragments)||!(body.status==='TEXT'||body.status==='NO_TEXT_LAYER')||
            (body.status==='NO_TEXT_LAYER'&&body.fragments.length!==0))return null;
        const basis=body.page_basis;
        if(basis!=='PDF_PHYSICAL'&&basis!=='OOXML_EXPLICIT_BREAKS')return null;
        for(const f of body.fragments){
            if(!object(f)||!positive(f.page)||!object(f.location)||typeof f.text!=='string'||
                !positive(basis==='PDF_PHYSICAL'?f.location.item:f.location.paragraph))return null;
        }
        return {fragments:body.fragments,basis};
    }
    const data=value.data;
    if(value.id!==hit.source_id||value.row_version!==hit.version||!object(data)||
        data.version_id!==hit.version_id||data.title!==hit.title)return null;
    if(hit.source_kind==='MEETING'){
        if(typeof data.markdown!=='string'||data.kind!==undefined&&data.kind!=='MEETING')return null;
        return {basis:'MEETING_PARAGRAPH',fragments:data.markdown.split(/\r\n|\r|\n/).map((text,i)=>({text,ordinal:i+1}))};
    }
    if(data.kind!==hit.source_kind||!Array.isArray(data.paragraphs))return null;
    const fragments:Fragment[]=[];
    let last=-1;
    for(const p of data.paragraphs){
        if(!object(p)||!natural(p.ordinal)||p.ordinal<=last||typeof p.text!=='string'||
            typeof p.field!=='string'||typeof p.content_origin!=='string')return null;
        last=p.ordinal;
        if(p.ordinal>0)fragments.push({ordinal:p.ordinal,text:p.text,field:p.field,content_origin:p.content_origin});
    }
    return {fragments,basis:'LEARNING_PARAGRAPH'};
}

export function verifiedSource(space:string,hit:SearchHit,value:unknown):Source|null {
    if(!valid(hit)||!object(value)||value.workspace_id!==space)return null;
    const parts=sourceParts(hit,value);
    if(!parts)return null;
    if(!hit.location)return {...parts,index:-1};
    const {fragments,basis}=parts;
    // Hidden learning paragraphs leave gaps. Never fall back to array position.
    const index=hit.source_kind?fragments.findIndex(f=>f.ordinal===hit.ordinal):hit.ordinal-1;
    const f=fragments[index],at=hit.location;
    if(!f||basis!==at.page_basis)return null;
    const span=excerptAt(f.text,at);
    if(!span||f.text.slice(span.start,span.end)!==hit.excerpt)return null;
    if(!hit.source_kind){
        if(f.page!==at.page||(basis==='PDF_PHYSICAL'?f.location?.item!==at.position.item:
            f.location?.paragraph!==at.position.paragraph))return null;
    }else if(hit.source_kind!=='MEETING'&&(f.content_origin!==hit.content_origin||f.field!==hit.source_field))return null;
    return {...parts,index,span};
}

export function literalMatch(value:string) {
    const s=value.trim();
    return (s.startsWith('"')&&s.endsWith('"')||s.startsWith('“')&&s.endsWith('”'))?s.slice(1,-1).trim():s;
}
const fold=(s:string)=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
export function splitMark(value:string,term:string){
    if(!term)return [value];
    const parts:string[]=[],line=fold(value),query=fold(term);
    let cursor=0;
    while(parts.length<24){
        const found=line.indexOf(query,cursor);
        if(found<0)break;
        parts.push(value.slice(cursor,found),value.slice(found,found+term.length));
        cursor=found+term.length;
    }
    parts.push(value.slice(cursor));
    return parts;
}

// Never split a visible system identifier across independently formatted runs.
const reference=/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{8}([\da-f]{4})/gi;
export const display=(s:string)=>s.replace(reference,(_,end:string)=>'#'+end.toUpperCase());
function wholeReference(text:string,edge:number,after:boolean){
    if(edge<=0||edge>=text.length)return edge;
    const begin=Math.max(0,edge-35);
    for(const match of text.slice(begin,edge+35).matchAll(reference)){
        const from=begin+match.index,to=from+match[0].length;
        if(from<edge&&edge<to)return after?to:from;
    }
    return edge;
}
export function displayRange(text:string,start:number,end:number){
    const low=wholeReference(text,start,false),high=wholeReference(text,end,true);
    return [display(text.slice(0,low)),display(text.slice(low,high)),display(text.slice(high))];
}
function boundary(text:string,end:number){
    if(end>=text.length)return text.length;
    if((text.charCodeAt(end-1)>=0xd800&&text.charCodeAt(end-1)<=0xdbff)||
        (text[end-1]==='\r'&&text[end]==='\n'))return end+1;
    return wholeReference(text,end,true);
}

// The authenticated 304 has its own send time, including on the first page.
// Expiry always runs from dispatch, never from completion.
export function lease(proofSent:number,now:number,daily:boolean){
    const elapsed=now-proofSent;
    const expires=(daily?60000:1500)-elapsed;
    return {expires,renew:Math.max(1,(daily?45000:750)-elapsed)};
}

// Bound both text and DOM work. Keep the verified range intact if it straddles a cut.
type Run={index:number;start:number;end:number};
export function textPlan({fragments,index,span}:Source){
    const groups:Run[][]=[];
    let page:Run[]=[],size=0,home=0;
    for(let i=0;i<fragments.length;i++){
        const text=fragments[i].text;
        let start=0;
        do{
            let end=boundary(text,start+1024);
            if(i===index&&span&&end>span.start&&end<span.end)end=boundary(text,span.end);
            if(page.length>=20||size+end-start>2048){
                groups.push(page);page=[];size=0;
            }
            if(i===index&&(!span?start===0:start<=span.start&&span.end<=end))home=groups.length;
            page.push({index:i,start,end});
            size+=end-start;
            start=end;
        }while(start<text.length);
    }
    if(page.length)groups.push(page);
    return {groups,home};
}
