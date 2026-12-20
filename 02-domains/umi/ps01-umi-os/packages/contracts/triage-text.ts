// Pure checks shared by the Windows host, the guest and the consent preview.
const identifier=/[a-f0-9]{8}(?:-?[a-f0-9]{4}){3}-?[a-f0-9]{12}/iu;
export function hasLocalId(text:string){
    const normalized=text.normalize('NFKC');
    return identifier.test(normalized)||/req_[a-p]{16}/iu.test(normalized);
}
export function realDay(date:unknown):date is string{
    if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/u.test(date))return false;
    const value=new Date(date+'T00:00:00Z');
    return Number.isFinite(value.getTime())&&value.toISOString().slice(0,10)===date;
}

// A generic measure phrase alone isn't a learning platform trigger.
export function courseName(text:string) {
    return /研修营(?:的|平台|课|训练营|同学|老师|作业|听课|上课|报名|复习|打卡|线下课|直播课|[：:，,。！？\s]|$)/u.test(text);
}
export function transcriptCourse(text:string){
    return text.replace(/(?:言修营|研习营)(?=(?:的)?(?:听课|上课|作业|平台|课程|训练营|直播课|线下课))/gu,'研修营');
}
export function lessonAction(text:string){
    return courseName(text)&&/听.{0,8}课|上课|作业/u.test(text);
}
export function previewBytes(text:string,focused:boolean,date:string){
    return new TextEncoder().encode(JSON.stringify(['mwb-triage-preview-v1',text,focused,date]));
}
export function validPreview(value:unknown):value is string{
    return typeof value==='string'&&/^v1\.[0-9a-f]{64}$/u.test(value);
}

// Compare the original and the intended space inside the local API. Only the
// short preview digest is needed to check the rendered text again on the host.
export function bindingBytes(original:string,scope:string|undefined,date:string,tag:string){
    return new TextEncoder().encode(JSON.stringify(['mwb-local-preview-v1',original,scope||'',date,tag]));
}
export function validLocalPreview(value:unknown):value is string{
    return typeof value==='string'&&/^v1\.[0-9a-f]{64}\.[0-9a-f]{64}$/u.test(value);
}
