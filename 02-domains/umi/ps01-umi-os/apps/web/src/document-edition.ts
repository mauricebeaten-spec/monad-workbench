import {object,textDigest} from './finder-key.ts';
import type {CheckedSource} from './finder-passages.ts';
import type {Source} from './document-reader.ts';

export type Version={id:string;workspace_id:string;document_id:string;version_no:number;filename:string;source_label:string;sensitivity:string};
export type DocumentRow=Version&{lifecycle_version:number};
export type Detail=Version&{extracted:{status:string;page_basis:string;fragments:{page:number;location:{paragraph?:number;item?:number};text:string}[]}};
export type DocumentPlace={
    space:string;doc:string;version:string;number:number;basis:string;page:number;position:number;
    index:number;start:number;end:number;digest:string;
};

// Carry only a location and its proof between views. No filename, search text or extracted passage.
export function documentPlace(space:string,source:CheckedSource):DocumentPlace{
    const {hit,basis,span,index,digest}=source,at=hit.location!;
    return {space,doc:hit.source_id,version:hit.version_id,number:hit.version,basis,page:at.page!,
        position:(basis==='PDF_PHYSICAL'?at.position.item:at.position.paragraph)!,
        index,start:span!.start,end:span!.end,digest};
}

const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
const id=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
function header(value:unknown,space:string){
    return object(value)&&value.workspace_id===space&&id(value.id)&&id(value.document_id)&&positive(value.version_no)&&
        typeof value.filename==='string'&&!!value.filename.trim();
}

// Keep legacy list summaries readable. Require the full metadata for opening a version.
export function checkedDocuments(space:string,rows:DocumentRow[]):DocumentRow[]|null{
    if(!Array.isArray(rows)||!rows.every(v=>header(v,space)&&(v.lifecycle_version===0||positive(v.lifecycle_version))))return null;
    return new Set(rows.map(v=>v.document_id)).size===rows.length&&new Set(rows.map(v=>v.id)).size===rows.length?rows:null;
}
function metadata(value:Version,space:string){
    return header(value,space)&&typeof value.source_label==='string'&&typeof value.sensitivity==='string'&&/^S[0-3]$/.test(value.sensitivity);
}
function sameVersion(a:Version,b:Version){
    return a.id===b.id&&a.document_id===b.document_id&&a.workspace_id===b.workspace_id&&a.version_no===b.version_no&&
        a.filename===b.filename&&a.source_label===b.source_label&&a.sensitivity===b.sensitivity;
}
export function checkedVersions(space:string,current:Version,rows:Version[]):Version[]|null{
    if(!metadata(current,space)||!Array.isArray(rows)||!rows.length||!rows.every((v,i)=>metadata(v,space)&&
        v.document_id===current.document_id&&(!i||v.version_no<rows[i-1].version_no)))return null;
    // This route is newest-first. Never silently combine two different snapshots of the list.
    return sameVersion(rows[0],current)&&new Set(rows.map(v=>v.id)).size===rows.length?rows:null;
}

export function checkedDetail(space:string,wanted:Version,value:Detail):Detail|null{
    if(!metadata(value,space)||!sameVersion(wanted,value)||!object(value.extracted))return null;
    const {page_basis:basis,fragments,status}=value.extracted,pdf=basis==='PDF_PHYSICAL';
    if((!pdf&&basis!=='OOXML_EXPLICIT_BREAKS')||!Array.isArray(fragments)||fragments.length>12000||
        status!==(fragments.length?'TEXT':'NO_TEXT_LAYER'))return null;
    let page=0,position=0,units=0;
    for(const f of fragments){
        if(!object(f)||!positive(f.page)||!object(f.location)||typeof f.text!=='string')return null;
        const n=pdf?f.location.item:f.location.paragraph;
        // A Word paragraph may span two or more explicit break groups.
        if(!positive(n)||page>f.page||page===f.page&&position>=n||!pdf&&n<position)return null;
        page=f.page;position=n;units+=f.text.length;
        if(units>(pdf?750000:1500000))return null;
    }
    return value;
}

function split(text:string,i:number){
    return i>0&&i<text.length&&/[\uD800-\uDBFF]/.test(text[i-1])&&/[\uDC00-\uDFFF]/.test(text[i]);
}
export function matchesVersion(place:DocumentPlace,current:Version){
    return place.space===current.workspace_id&&place.doc===current.document_id&&
        place.version===current.id&&place.number===current.version_no;
}
// The version route has its own access grant. Compare the exact UTF-16 span again
// against the independently retrieved body before ever marking a passage.
export async function locate(detail:Detail,place:DocumentPlace):Promise<Source|null>{
    const {page_basis:basis,fragments}=detail.extracted;
    const {index,start,end,digest}=place;
    if(!matchesVersion(place,detail)||place.basis!==basis||!Number.isSafeInteger(index)||index<0||
        !Number.isSafeInteger(start)||start<0||!positive(end)||end<=start||end-start>320||
        typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))return null;
    const row=fragments[index];
    if(!row||row.page!==place.page||place.position!==(basis==='PDF_PHYSICAL'?row.location.item:row.location.paragraph)||
        end>row.text.length||split(row.text,start)||split(row.text,end))return null;
    const excerpt=row.text.slice(start,end);
    if(/[\uD800-\uDFFF]/u.test(excerpt)||await textDigest(excerpt)!==digest)return null;
    return {fragments,basis,index,span:{start,end}};
}

// Hold the browser upload to the ticket returned for this workspace. Checking
// just the route shape would also accept a different attachment's address.
export function checkedUpload(space:string,owner:string|undefined,rows:DocumentRow[],result:unknown){
    if(!object(result)||result.workspace_id!==space||!id(result.id)||typeof result.id!=='string'||
        result.row_version!==1||result.projection_schema!=='attachment-upload.v1'||!object(result.data))return null;
    const ticket=result.data,document=ticket.document_id;
    if(!id(document)||typeof document!=='string'||document===result.id||ticket.upload_id!==result.id||
        ticket.method!=='PUT'||ticket.upload_url!=='/api/v1/attachments/'+result.id+'/content'||
        rows.some(row=>row.id===result.id))return null;
    if(owner?document!==owner||!rows.some(row=>row.document_id===owner):rows.some(row=>row.document_id===document))return null;
    return {documentId:document,versionId:result.id,url:ticket.upload_url};
}
