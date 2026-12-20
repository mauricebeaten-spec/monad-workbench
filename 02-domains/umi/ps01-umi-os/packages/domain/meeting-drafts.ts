import {createHash} from 'node:crypto';
import {DateTime, IANAZone} from 'luxon';
import {toZonedInstant} from './action-time.ts';
import {AppError} from './security.ts';

export type SourceRef = {source_id:string; source_version:string; locator:string; excerpt_hash:string};
export type Clock = {kind:'ZONED_DATETIME'; instant:string; local:string; tzid:string};
export type MeetingTime =
    | {kind:'UNRESOLVED'; raw_text:string; missing_reason:string}
    | {kind:'TIME_WINDOW'; raw_text:string; start:Clock; end:Clock}
    | {kind:'DATE_ONLY'; date:string; tzid:string}
    | Clock;
export type Direction = 'UNRESOLVED'|'I_PROMISED'|'THEY_PROMISED';
export type Draft = {
    title:string; owner_label:string; direction:Direction; time:MeetingTime;
    uncertainties:string[]; evidence_refs:SourceRef[];
};
export type Editable = Pick<Draft,'title'|'owner_label'|'direction'|'time'>;

export const digestText = (value:string) => createHash('sha256').update(value,'utf8').digest('hex');
export const paragraphs = (markdown:string) => markdown.split(/\r\n|\r|\n/u);
export function noteRef(id:string, version:number, markdown:string):SourceRef {
    return {source_id:id,source_version:String(version),locator:'meeting/note',excerpt_hash:digestText(markdown)};
}
function paragraphRef(id:string, version:number, number:number, line:string):SourceRef {
    return {source_id:id,source_version:String(version),locator:'meeting/paragraph/'+number,excerpt_hash:digestText(line)};
}
export function validEvidence(refs:SourceRef[], id:string, version:number, lines:string[]) {
    if(!Array.isArray(refs) || refs.length!==1 || typeof refs[0]?.locator!=='string')throw new AppError(409,'STALE_PROPOSAL');
    const ref=refs[0], match=/^meeting\/paragraph\/([1-9][0-9]*)$/.exec(ref.locator);
    const line=match?lines[Number(match[1])-1]:undefined;
    if(ref.source_id!==id || ref.source_version!==String(version) || line===undefined ||
        !line.trim() || ref.excerpt_hash!==digestText(line))throw new AppError(409,'STALE_PROPOSAL');
    return line;
}
export function clip(value:string, max:number) {
    // Action titles use a UTF-16 length limit. Keep surrogate pairs intact.
    let clipped=value.slice(0,max);
    if(/[\uD800-\uDBFF]$/.test(clipped))clipped=clipped.slice(0,-1);
    return clipped;
}

export function validClock(value:Clock) {
    if(!IANAZone.isValidZone(value.tzid) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.0+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value.instant))
        throw new AppError(422,'INVALID_MEETING_TIME');
    const instant=DateTime.fromISO(value.instant,{setZone:true});
    if(!instant.isValid || instant.setZone(value.tzid).toFormat("yyyy-MM-dd'T'HH:mm:ss")!==value.local)
        throw new AppError(422,'INVALID_MEETING_TIME');
}
function validTime(time:MeetingTime) {
    if(time?.kind==='ZONED_DATETIME'){validClock(time);return;}
    if(time?.kind==='DATE_ONLY'){
        const date=DateTime.fromISO(time.date,{zone:'UTC'});
        if(!date.isValid || date.toISODate()!==time.date || !IANAZone.isValidZone(time.tzid))
            throw new AppError(422,'INVALID_MEETING_TIME');
        return;
    }
    if(!time || !['TIME_WINDOW','UNRESOLVED'].includes(time.kind) || !time.raw_text?.trim())
        throw new AppError(422,'INVALID_MEETING_TIME');
    if(time.kind==='UNRESOLVED'){
        if(!time.missing_reason.trim())throw new AppError(422,'INVALID_MEETING_TIME');
        return;
    }
    validClock(time.start); validClock(time.end);
    if(Date.parse(time.start.instant)>=Date.parse(time.end.instant))throw new AppError(422,'INVALID_MEETING_TIME');
}
// An extractive fixture: no person inference, calendar arithmetic for relative
// language, transcript processing, model connection or notification scheduling.
const relativeTime=/(?:下个?星期|这(?:个)?星期|本周|这周|下周|月底|月初|下月|下个月|本月|明年|后天|明天|今天|周末|近期|最近|有空时?|找时间|晚一点|晚些时候|稍后|尽快|过几天|改天|会后|稍晚|回头|以后|之后|届时|稍早|tomorrow|next\s+(?:week|month)|this\s+week|sometime|later|soon)/iu;
const explicitWindow=/(\d{4}-\d{2}-\d{2})[T \t]+(\d{2}:\d{2}(?::\d{2})?)[ \t]*(?:至|到|—|–|~|～|\bto\b|-)[ \t]*(?:(\d{4}-\d{2}-\d{2})[T \t]+)?(\d{2}:\d{2}(?::\d{2})?)(?![\d:])/giu;
const uncertainSpeech=/设想|猜测|假想|假装|待审批|待批准|待拍板|待核实|需审批|审批后|取消|撤回|撤销|作废|废止|改期|暂缓|拒绝|辟谣|放弃|玩笑|误传|传言|看审批|\b(?:pending|approval|subject\s+to|conditional|contingent|tentative|hypothetical|unless|until|cancell?ed|withdrawn|declined|rejected|postponed|on\s+hold)\b/iu;
function extractTime(line:string, clock:Clock, direct:boolean):MeetingTime {
    const uncertain=(raw:string, reason:string):MeetingTime=>({kind:'UNRESOLVED',raw_text:raw,missing_reason:reason});
    const relative=relativeTime.exec(line);
    const windows=line.matchAll(explicitWindow), window=windows.next().value;
    // raw_text remains a verbatim substring. The reference separately covers
    // the entire paragraph, including portions beyond this bounded excerpt.
    const firstMatch=relative??window;
    let near=firstMatch?Math.max(0,firstMatch.index!-40):0;
    if(near>0 && /[\uDC00-\uDFFF]/u.test(line.charAt(near)))near--;
    const excerpt=(line.length<=200?line:clip(line.slice(near),200)).trim()||clip(line.trim(),200);
    if(!direct || uncertainSpeech.test(line) ||
        /[?？“”「」]|(?:没|否|不|未确定|暂定|待定|假如|如果|也许|可能|据说|转述|原话|\b(?:not|never|maybe|possibly|said|if)\b)/iu.test(line))
        return uncertain(excerpt,'该段包含引述、不确定条件或失效安排，需本人重新核对。');
    if(relative || !window || !windows.next().done)
        return uncertain(excerpt,relative?'原文使用相对或含糊时间，需本人明确。':'原文未给出唯一、明确的起止时间。');
    const [raw,startDate,startClock,endDate,endClock]=window;
    // If a source names a different zone or an offset, the reference zone is
    // insufficient to disambiguate the expression. Preserve the original.
    if(/\b(?:UTC|GMT|CST|PST|PDT|EST|EDT|CET|CEST|JST|BST|[A-Za-z_]+\/[A-Za-z_]+)\b|(?<=\d)(?:Z\b|[+-]\d{2}:?\d{2})|北京时间|当地时间|时区/iu.test(line))
        return uncertain(excerpt,'原文带有独立时区说明，需本人核对。');
    try{
        const bound=(date:string, at:string):Clock=>{
            const local=date+'T'+(at.length===5?at+':00':at);
            return {kind:'ZONED_DATETIME',local,tzid:clock.tzid,instant:toZonedInstant(local,clock.tzid)};
        };
        const time:MeetingTime={kind:'TIME_WINDOW',raw_text:raw,start:bound(startDate,startClock),end:bound(endDate||startDate,endClock)};
        validTime(time); return time;
    }catch{return uncertain(excerpt,'区间起止、时区或夏令时需本人核对。');}
}

// Only a single, direct, affirmative first-person clause can suggest a
// commitment. Quotations, reported speech and competing clauses fail closed.
const indirect=/[?？!！“”‘’"'「」『』《》:：;；，,]|[。.]\s*\S|(?:不|没|未|否|无意|并非|无须|能否|是否|可否|如果|假如|要是|即使|除非|倘若|假设|有空|有机会|条件|可能|也许|或许|大概|估计|尽量|争取|看看|看情况|试试|试着|考虑|待定|暂定|再说|希望|愿望|仅供讨论|只是建议|仅是提议|只是计划|打算|提到|转述|转告|代为|原话|听说|据说|复述|说过|说|表示|告诉|提问|询问|问过|举例|示例|样例|例如|声称|认为|要求|请我|有人|对方|同事|老板|他们|她们|但是|不过|然而|否则|或者|还是|能不能|的话|吗|么|吧)|\b(?:no|not|never|maybe|might|could|possibly|if|unless|wish|hope|try|said|says|asked|heard|allegedly|consider|perhaps|but|or)\b/iu;
function directPromise(sentence:string) {
    if(indirect.test(sentence) || uncertainSpeech.test(sentence))return false;
    const zh=/^(?:我(?:本人)?(?:明确)?(?:答应|承诺|保证|负责|来|会|将)|由我负责)\s*(?:在)?(?:(?:今天|明天|本周|下周|周[一二三四五六日]|会后|月底)(?:前|内|上午|下午)?\s*)?(?:把.{1,40}?(?:整理|提交|发给|发出|补齐|更新)|整理|提交|发送|发出|发给|确认|核查|核实|核对|验证|复核|检查|审核|安排|跟进|跟踪|联系|联络|更新|汇总|补充|补齐|回传|反馈|回复|完成|交付|交给|草拟|起草|撰写|编写|提供|准备|制作|记录|测试|归档|打印|校对|上传|同步|负责|处理)\S*/u;
    const en=/^I\s+(?:will|promise\s+to|commit\s+to)\s+(?:draft|send|prepare|submit|review|verify|finish|update|deliver|complete|check|write|organize|follow\s+up)\b/iu;
    return zh.test(sentence)||en.test(sentence);
}
const ownLabel=/^(?:本人|自己|我|我自己|me|myself|I)$/iu;
const unspecifiedLabel=/^(?:待明确|待确认|未知|未明确|不确定|unknown|tbd|someone)?$/iu;
const verificationTitle=/^(?:核实|核查|核对|确认|询问|查明|澄清|跟进核实|verify\b|clarify\b|check\b)/iu;
// Markdown can distribute a quotation, speaker heading or example across
// multiple physical lines. Keep that context even for a one-paragraph job.
function* speechLines(markdown:string) {
    let fence='',attributed=false,awaitingQuote=false,quoted=0,straightQuote=false;
    for(const [index,line] of paragraphs(markdown).entries()){
        const trimmed=line.trim();
        const marker=/^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
        if(marker){
            if(!fence)fence=marker;
            else if(marker[0]===fence[0] && marker.length>=fence.length)fence='';
            yield {number:index+1,line,direct:false};continue;
        }
        if(fence){yield {number:index+1,line,direct:false};continue;}
        if(!trimmed){
            if(!awaitingQuote)attributed=false;
            yield {number:index+1,line,direct:false};continue;
        }
        const blockQuote=/^>/u.test(trimmed);
        const direct=!attributed && quoted===0 && !straightQuote && !blockQuote && !/^( {4}|\t)/u.test(line);
        for(const match of line.matchAll(/[“”「」『』"]/gu)){
            if(match[0]==='"')straightQuote=!straightQuote;
            else if('“「『'.includes(match[0]))quoted++;
            else quoted=Math.max(0,quoted-1);
        }
        const neutral=/^(?:#+\s*)?(?:会议笔记|会议记录|行动项|待办事项|我的行动|会后行动)\s*[:：]$/u.test(trimmed);
        const header=!neutral && /(?:[:：]|(?:发言|原话|转述|示例|举例|样例|假设|讨论记录|引用)(?:如下|是|如下所示)?[。.]?)\s*$/u.test(trimmed);
        attributed=attributed || header || blockQuote;
        awaitingQuote=header;
        yield {number:index+1,line,direct};
    }
}
export function isDirectParagraph(markdown:string, number:number) {
    for(const entry of speechLines(markdown))if(entry.number===number)return entry.direct;
    return false;
}
function observedPromise(line:string, label:string) {
    const sentence=cleanSentence(line);
    if(!sentence.startsWith(label)||indirect.test(sentence)||uncertainSpeech.test(sentence))return false;
    const statement=sentence.slice(label.length).trim();
    const zh=/^(?:明确)?(?:答应(?:了)?(?:我|本人)?|承诺(?:向我)?|保证)(?:会|将)?(.+)$/u.exec(statement);
    if(zh)return directPromise('我承诺'+zh[1]);
    const en=/^(?:promised|committed)\s+(?:me\s+)?to\s+(.+)$/iu.exec(statement);
    return !!en && directPromise('I will '+en[1]);
}
function cleanSentence(line:string) {
    // Strip list bullets only. A Markdown quotation must remain attributed.
    return line.trim().replace(/^(?:[-*+]\s+|\d+[.)、]\s*)/u,'').trim();
}
function uncertainties(draft:Editable):string[] {
    const items:string[]=[];
    if(draft.direction==='UNRESOLVED')items.push('原文未确认承诺方向，仅可建立普通跟进任务。');
    if(unspecifiedLabel.test(draft.owner_label))items.push('负责人待明确。');
    if(draft.direction==='THEY_PROMISED')items.push('对方承诺由当前用户作为观察者记录。');
    if(draft.time.kind==='UNRESOLVED')items.push(clip(draft.time.missing_reason,2000));
    return items;
}
export function editDraft(original:Draft, fields:Partial<Editable>, line:string, directParagraph:boolean):Draft {
    const edited={...original,...fields};
    edited.title=edited.title.trim(); edited.owner_label=edited.owner_label.trim();
    if(!edited.title || edited.title.length>240 || /[\x00-\x1f\x7f]/u.test(edited.title+edited.owner_label))
        throw new AppError(422,'INVALID_MEETING_DRAFT');
    if(edited.direction==='THEY_PROMISED'){
        if(unspecifiedLabel.test(edited.owner_label)||ownLabel.test(edited.owner_label))
            throw new AppError(422,'COUNTERPARTY_REQUIRED');
        if(!directParagraph || !observedPromise(line,edited.owner_label))throw new AppError(422,'OBSERVATION_EVIDENCE_REQUIRED');
    }
    if(edited.direction==='I_PROMISED'){
        if(!ownLabel.test(edited.owner_label))throw new AppError(422,'SELF_OWNER_REQUIRED');
        if((!directParagraph || !directPromise(cleanSentence(line)))&&!verificationTitle.test(edited.title))
            throw new AppError(422,'HUMAN_VERIFICATION_REQUIRED');
    }
    validTime(edited.time);
    return {...edited,uncertainties:uncertainties(edited)};
}
export function fakeMeetingDrafts(id:string, version:number, markdown:string, clock:Clock, selectedParagraph?:number) {
    validClock(clock);
    const drafts:Draft[]=[], summaryLines:string[]=[], sourceRefs:SourceRef[]=[];
    let total=0,first:number|null=null,last:number|null=null;
    for(const {number,line,direct} of speechLines(markdown)){
        if(!line.trim())continue;
        total++;
        if(drafts.length>=10 || (selectedParagraph!==undefined && number!==selectedParagraph))continue;
        first??=number;last=number;
        const ref=paragraphRef(id,version,number,line);
        const sentence=cleanSentence(line)||line.trim(), self=direct && directPromise(sentence);
        const title=sentence.replace(/[\x00-\x1f\x7f]+/gu,' ').trim();
        const fields:Editable={title:clip(self?title:'核实：'+(title||'原段'),240),owner_label:self?'我':'待明确',
            direction:self?'I_PROMISED':'UNRESOLVED',time:extractTime(line,clock,direct)};
        drafts.push({...fields,evidence_refs:[ref],uncertainties:uncertainties(fields)});
        if(summaryLines.length<6){
            summaryLines.push(clip(sentence,160)+(sentence.length>160?'…':''));
            sourceRefs.push(ref);
        }
    }
    const omitted=total-drafts.length;
    const lead=omitted?'正文共 '+total+' 个非空段落，本次为 '+drafts.length+' 段生成草稿，其余 '+omitted+' 段保留在笔记中。':'';
    const extract=drafts.length>summaryLines.length?'纪要摘录本次前 '+summaryLines.length+' 段。':'';
    const summary=[lead,extract,...summaryLines].filter(Boolean).join('\n')||'笔记中暂无可整理的正文段落。';
    return {drafts,summary,source_refs:sourceRefs,coverage:{total_paragraphs:total,proposed_paragraphs:drafts.length,
        omitted_paragraphs:omitted,first_paragraph:first,last_paragraph:last,limit:10,
        selection:selectedParagraph===undefined?'FIRST_TEN':'SINGLE_PARAGRAPH'}};
}
export function proposalOutput(draft:Draft) {
    return {
        actions:[{action_type:'TASK_CREATE',title:draft.title,suggested_time:draft.time,evidence_refs:draft.evidence_refs}],
        uncertainties:draft.uncertainties,needs_confirmation:true,
        explanation_summary:'根据会议原文提出一项草稿，负责人、方向和时间需逐条核对。'
    };
}
