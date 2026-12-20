import {randomUUID} from 'node:crypto';
import type pg from 'pg';
import {saveSimpleAction} from '../../../packages/domain/actions.ts';
import {clip,digestText,validClock,type Clock,type SourceRef} from '../../../packages/domain/meeting-drafts.ts';
import {AppError,constantEqual,hashToken,payloadHash} from '../../../packages/domain/security.ts';
import {draftText,invalidDraft,type DraftProvider} from '../../../packages/domain/ai-provider.ts';
import {appendConfirmedLearningExtension} from './learning-records.ts';
import {writeRecord} from './learning-record-service.ts';

type Client = pg.PoolClient;
type Kind = 'KNOWLEDGE_QA'|'TASK_EXTRACT';
type CheckOutput = (value:unknown)=>void;
type JobRequest = {workspace_id:string;task_kind:string;reference_clock:Clock;source_refs:SourceRef[];instruction:string};
type Confirm = {proposal_hash:string;expected_proposal_version:number;confirmation_token:string;accepted_action_indices:number[]};
type Edit = {base_version:number;decision:'EDIT'|'REJECT';fields?:{title?:string;body?:string}};
type Action = {action_type:'TASK_CREATE'|'NOTE_DRAFT';title:string;body:string;evidence_refs:SourceRef[];
    target_id?:string;base_version?:number};
type Output = {actions:[Action];uncertainties:string[];needs_confirmation:true;explanation_summary:string};
type Source = {record_id:string;workspace_id:string;owner_id:string;kind:string;latest:number;source_version:number;
    version_id:string;member_epoch:number;dependency_stamp:string;field:string;origin:string;original:string};
type Job = Pick<Source,'record_id'|'workspace_id'|'owner_id'|'source_version'|'member_epoch'|'dependency_stamp'> & {
    job_id:string;proposal_id:string;task_kind:Kind;input_ref:SourceRef;reference_clock:Clock;request_hash:string};
type Proposal = {revision:number;status:'PENDING'|'CONFIRMED';output:Output & {draft_provider?:'QWEN';draft_live?:true;draft_edited?:true};result_version:number|null;
    result_version_id:string|null;task_id:string|null};
type Receipt = {job_id:string;proposal_id:string;request_hash:string;event:'DRAFTS_CREATED'|'DRAFT_EDITED'|'DRAFT_CONFIRMED'|'CONFIRMATION_REPLAYED'};
const missing=()=>new AppError(404,'NOT_FOUND');
const stale=()=>new AppError(409,'STALE_PROPOSAL');
const conflict=()=>new AppError(409,'IDEMPOTENCY_CONFLICT');
const invalidSource=()=>new AppError(422,'INVALID_LEARNING_SOURCE');
const localUncertainty = '这是一段本地演示建议，适用条件和效果均待本人验证。';
const previousLocalUncertainty = '这是一段 Fake 练习建议，适用条件和效果均待本人验证。';

export function learningJobKind(kind:string):kind is Kind {
    return kind==='KNOWLEDGE_QA' || kind==='TASK_EXTRACT';
}
function coordinate(kind:Kind,ref:SourceRef) {
    const parts=/^(learning|review)\/paragraph\/([1-9][0-9]{0,9})$/.exec(ref.locator);
    const version=Number(ref.source_version),ordinal=Number(parts?.[2]);
    if(!parts || (kind==='KNOWLEDGE_QA'&&parts[1]!=='learning') ||
        !/^[1-9][0-9]{0,9}$/.test(ref.source_version) || version>2147483647 || ordinal>2147483647 ||
        !/^[a-f0-9]{64}$/.test(ref.excerpt_hash??''))throw invalidSource();
    return {version,ordinal};
}

// Only a currently authorized version may supply text to the provider.
// A write also holds the member, head and mutable upstream permissions to COMMIT.
async function source(c:Client,space:string,kind:Kind,ref:SourceRef,lock=false):Promise<Source> {
    const {version,ordinal}=coordinate(kind,ref);
    if(lock){
        const head=await c.query('SELECT app.learning_lock_record($1,$2) AS ok',[space,ref.source_id]);
        if(!head.rows[0].ok)throw missing();
        const dependencies=await c.query(`SELECT app.learning_lock_dependencies(v.workspace_id,v.body) AS ok
            FROM app.learning_versions v WHERE v.workspace_id=$1 AND v.owner_id=app.actor()
            AND v.record_id=$2 AND v.version_no=$3`,[space,ref.source_id,version]);
        if(!dependencies.rows[0]?.ok)throw missing();
    }
    const result=await c.query<Source>(`WITH owned AS MATERIALIZED (
        SELECT h.id AS record_id,h.workspace_id,h.owner_id,h.kind,h.latest,v.version_no AS source_version,
            v.id AS version_id,v.body,m.auth_epoch AS member_epoch,
            app.learning_dependency_stamp(h.workspace_id,v.body) AS dependency_stamp
        FROM app.learning_records h
        JOIN app.learning_versions v ON v.workspace_id=h.workspace_id AND v.owner_id=h.owner_id AND v.record_id=h.id
        JOIN app.memberships m ON m.workspace_id=h.workspace_id AND m.user_id=h.owner_id AND m.status='ACTIVE'
        WHERE h.workspace_id=$1 AND h.id=$2 AND h.owner_id=app.actor() AND app.member(h.workspace_id) AND v.version_no=$3
    ), authorized AS MATERIALIZED (SELECT * FROM owned WHERE dependency_stamp IS NOT NULL)
    SELECT a.record_id,a.workspace_id,a.owner_id,a.kind,a.latest,a.source_version,a.version_id,a.member_epoch,
        a.dependency_stamp,x.field,x.origin,x.original
    FROM authorized a CROSS JOIN LATERAL app.learning_parts(a.kind,a.body) x WHERE x.ordinal=$4`,
        [space,ref.source_id,version,ordinal]);
    const row=result.rows[0];
    if(!row)throw missing();
    const learning=row.kind==='LEARNING'&&ref.locator.startsWith('learning/')&&row.field==='section'&&['COURSE_SOURCE','PERSONAL_UNDERSTANDING'].includes(row.origin);
    const review=row.kind==='REVIEW'&&ref.locator.startsWith('review/')&&row.field==='next_step';
    if(!learning&&!(kind==='TASK_EXTRACT'&&review))throw invalidSource();
    if(!row.original?.trim() || ref.excerpt_hash!==digestText(row.original))throw stale();
    return row;
}

function fakeOutput(kind:Kind,src:Source,ref:SourceRef):Output {
    const text=src.original.trim();
    if(kind==='KNOWLEDGE_QA'){
        const excerpt=clip(text,360);
        return {actions:[{action_type:'NOTE_DRAFT',title:'把这段内容写成一个可验证的练习',
            body:'围绕「'+excerpt+(excerpt.length<text.length?'…':'')+'」，写下一个适用场景和一个可能失效的场景。先给出预测，再用一次小练习记录观察结果。',
            target_id:src.record_id,base_version:src.source_version,evidence_refs:[ref]}],
            uncertainties:[localUncertainty],
            needs_confirmation:true,explanation_summary:'依据选中的手工原段提出练习。确认后保存为 AI 延伸。'};
    }
    const body=clip(text,4000);
    const uncertainties=['执行时间、协作人和预期效果仍待明确。'];
    if(body.length<text.length)uncertainties.push('任务草稿保留了原段的开头，完整下一步可从所附引用回查。');
    return {actions:[{action_type:'TASK_CREATE',title:clip(text.replace(/\s+/gu,' '),240),
        body,evidence_refs:[ref]}],uncertainties,
        needs_confirmation:true,explanation_summary:src.kind==='LEARNING'?'根据所选学习原段拟定行动，确认后保存任务。':'提取复盘中手工记录的下一步。确认后建立本人可见的普通任务。'};
}

async function jobScope(c:Client,id:string,by:'job'|'proposal'):Promise<Job> {
    const column=by==='job'?'j.id':'p.id';
    const result=await c.query<Job>(`SELECT j.id AS job_id,p.id AS proposal_id,j.workspace_id,j.owner_id,j.record_id,
        j.source_version,j.task_kind,j.input_ref,j.member_epoch,j.dependency_stamp,j.reference_clock,j.request_hash
        FROM app.learning_jobs j JOIN app.learning_proposals p ON p.job_id=j.id
        WHERE ${column}=$1 AND j.owner_id=app.actor() AND app.member(j.workspace_id)`,[id]);
    if(!result.rows[0])throw missing();
    return result.rows[0];
}
async function proposal(c:Client,job:Job,lock=false):Promise<Proposal> {
    const result=await c.query<Proposal>(`SELECT p.revision,p.status,p.output,p.result_version,v.id AS result_version_id,
        r.id AS task_id FROM app.learning_proposals p
        LEFT JOIN app.learning_versions v ON v.workspace_id=p.workspace_id AND v.owner_id=p.owner_id
            AND v.record_id=p.record_id AND v.version_no=p.result_version
        LEFT JOIN app.learning_task_sources s ON s.workspace_id=p.workspace_id AND s.owner_id=p.owner_id AND s.proposal_id=p.id
        LEFT JOIN app.records r ON r.workspace_id=s.workspace_id AND r.id=s.task_id AND r.created_by=s.owner_id
            AND r.record_kind='TASK' AND r.visibility='OWNER_ONLY' AND r.sensitivity IN('S2','S3')
            AND r.trashed_at IS NULL AND r.quarantined_at IS NULL AND r.deleted_at IS NULL
        WHERE p.id=$1 AND p.job_id=$2 AND p.owner_id=app.actor() AND app.member(p.workspace_id)`+
        (lock?' FOR UPDATE OF p':''),[job.proposal_id,job.job_id]);
    if(!result.rows[0])throw missing();
    return result.rows[0];
}
function checkedDraft(job:Job,p:Proposal,src:Source,check:CheckOutput) {
    const {draft_provider,draft_live,draft_edited,...output}=p.output;
    check(output);
    const expected=fakeOutput(job.task_kind,src,job.input_ref);
    if((draft_provider!==undefined&&draft_provider!=='QWEN')||(draft_edited!==undefined&&draft_edited!==true)||
        (draft_live!==undefined&&(draft_live!==true||draft_provider!=='QWEN')))throw new AppError(422,'INVALID_LEARNING_OUTPUT');
    if(draft_provider==='QWEN'||draft_edited){
        const [action]=output.actions;
        expected.actions[0].title=draftText(action.title,240);
        expected.actions[0].body=draftText(action.body,4000);
        if(draft_provider==='QWEN')expected.uncertainties=qwenUncertainties;
    }
    if(payloadHash(output)!==payloadHash(expected)){
        // Previously signed local drafts remain valid with their original bytes.
        if(job.task_kind!=='KNOWLEDGE_QA'||draft_provider==='QWEN' ||
            payloadHash(output)!==payloadHash({...expected,uncertainties:[previousLocalUncertainty]}))
            throw new AppError(422,'INVALID_LEARNING_OUTPUT');
    }
    return output;
}
function validScope(job:Job,src:Source) {
    return job.member_epoch===src.member_epoch && job.dependency_stamp===src.dependency_stamp;
}
function currentForConfirmation(job:Job,p:Proposal,src:Source) {
    if(!validScope(job,src))return false;
    if(src.latest===job.source_version)return true;
    // Its own successful extension advanced the source. A replay still refers
    // to that single immutable result and must return the original receipt.
    return job.task_kind==='KNOWLEDGE_QA' && p.status==='CONFIRMED' &&
        p.result_version===job.source_version+1 && p.result_version===src.latest;
}
async function recheckRead(c:Client,job:Job,start:Source) {
    const end=await source(c,job.workspace_id,job.task_kind,job.input_ref);
    if(start.latest!==end.latest || start.member_epoch!==end.member_epoch ||
       start.dependency_stamp!==end.dependency_stamp || start.version_id!==end.version_id)throw stale();
}
function seal(job:Job,p:Proposal,src:Source,secret:string) {
    const hash=payloadHash({schema:'learning-confirm.v1',owner:job.owner_id,workspace:job.workspace_id,
        job:job.job_id,proposal:job.proposal_id,revision:confirmationRevision(p),action_index:0,mode:p.output.draft_provider??'FAKE',member_epoch:job.member_epoch,
        dependency_stamp:job.dependency_stamp,request_hash:job.request_hash,reference_clock:job.reference_clock,
        source:{version_id:src.version_id,field:src.field,origin:src.origin,ref:job.input_ref},
        output:p.output,target:{kind:job.task_kind,owner:job.owner_id,sensitivity:'S2',visibility:'OWNER_ONLY'}});
    return {proposal_hash:hash,confirmation_token:hashToken('learning-confirm.v1/'+hash,secret)};
}
const confirmationRevision=(p:Proposal)=>p.status==='CONFIRMED'?p.revision-1:p.revision;
function envelope(id:string,space:string,revision:number,projection:string,data:unknown) {
    return {id,workspace_id:space,row_version:revision,projection_schema:projection,data};
}

async function receipt(c:Client,actor:string,key:string,requestHash:string,lock=true):Promise<Receipt|undefined> {
    if(lock)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor+':meeting-ai:'+key]);
    const previous=(await c.query<Receipt>('SELECT job_id,proposal_id,request_hash,event FROM app.learning_ai_events WHERE owner_id=app.actor() AND operation_key=$1',[key])).rows[0];
    if(previous && previous.request_hash!==requestHash)throw conflict();
    return previous;
}
async function journal(c:Client,key:string,requestHash:string,job:Job,event:Receipt['event']) {
    try{
        await c.query(`INSERT INTO app.learning_ai_events(owner_id,operation_key,workspace_id,record_id,source_version,
            job_id,proposal_id,event,request_hash) VALUES(app.actor(),$1,$2,$3,$4,$5,$6,$7,$8)`,
            [key,job.workspace_id,job.record_id,job.source_version,job.job_id,job.proposal_id,event,requestHash]);
    }catch(error){
        const db=error as {code?:string;constraint?:string};
        if(db.code==='23505' && db.constraint==='learning_ai_events_pkey')throw conflict();
        throw error;
    }
}

export async function prepareLearningJob(c:Client,actor:string,key:string,input:JobRequest,lock=false) {
    if(!learningJobKind(input.task_kind) || input.source_refs.length!==1)throw invalidSource();
    validClock(input.reference_clock);
    if(!(await c.query('SELECT app.meeting_valid_time($1::jsonb) AS ok',[input.reference_clock])).rows[0].ok)
        throw new AppError(422,'INVALID_REFERENCE_CLOCK');
    const raw=input.source_refs[0],ref={...raw,source_id:raw.source_id.toLowerCase()};
    const src=await source(c,input.workspace_id,input.task_kind,ref,lock);
    const requestHash=payloadHash({operation:'LEARNING_JOB',body:input});
    const prior=await receipt(c,actor,key,requestHash,lock);
    let old:{id:string;isSynthetic:boolean}|undefined;
    if(prior){
        const saved=await jobScope(c,prior.job_id,'job'),p=await proposal(c,saved);
        if(prior.event!=='DRAFTS_CREATED' || !currentForConfirmation(saved,p,src))throw stale();
        old={id:saved.job_id,isSynthetic:p.output.draft_live!==true};
    }else if(src.latest!==src.source_version)throw stale();
    return {src,ref,kind:input.task_kind,requestHash,old,stamp:payloadHash(src)};
}

const qwenUncertainties=['模型草稿的适用条件和效果仍待本人核实。'];
export function generateLearningDraft(provider:DraftProvider,start:Awaited<ReturnType<typeof prepareLearningJob>>,outboundApproved:boolean,
    onSend?:(characters:number)=>void){
    const {src,ref,kind}=start;
    const instruction = kind==='KNOWLEDGE_QA' ? '根据这一学习原段拟一条可核对的延伸，标明不确定项。' :
        '根据这一学习或复盘原段拟一条待确认的行动，标明不确定项。';
    const fake=()=>fakeOutput(kind,src,ref);
    return provider.generate({
        source:src.original,instruction,shape:'{"title":"候选标题","body":"候选正文"}',
        sensitivity:'S2',entry:kind,outboundApproved,onSend,fake,decode(value){
            if(!value||typeof value!=='object'||Object.keys(value).sort().join(',')!=='body,title')throw invalidDraft();
            const fields=value as Record<string,unknown>;
            const output=fake();
            output.actions[0].title=draftText(fields.title,240);
            output.actions[0].body=draftText(fields.body,4000);
            output.uncertainties=qwenUncertainties;
            return output;
        }
    });
}

export async function createLearningJob(c:Client,actor:string,key:string,input:JobRequest,check:CheckOutput,
    provider:DraftProvider,generated?:{stamp:string;output:Output;isSynthetic:boolean;reviewed?:boolean}) {
    const start=await prepareLearningJob(c,actor,key,input,true);
    const {src,ref,requestHash,kind}=start;
    if(start.old)return start.old;
    if(provider.mode==='QWEN'&&(!generated||generated.stamp!==start.stamp))throw stale();
    const output=generated?.output??await generateLearningDraft(provider,start,false);
    check(output);
    const job:Job={job_id:randomUUID(),proposal_id:randomUUID(),workspace_id:src.workspace_id,owner_id:src.owner_id,
        record_id:src.record_id,source_version:src.source_version,member_epoch:src.member_epoch,
        dependency_stamp:src.dependency_stamp,task_kind:kind,input_ref:ref,
        request_hash:requestHash,reference_clock:input.reference_clock};
    await c.query(`INSERT INTO app.learning_jobs(id,workspace_id,owner_id,record_id,source_version,task_kind,input_ref,
        member_epoch,dependency_stamp,request_hash,reference_clock) VALUES($1,$2,app.actor(),$3,$4,$5,$6,$7,$8,$9,$10)`,
        [job.job_id,job.workspace_id,job.record_id,job.source_version,job.task_kind,ref,job.member_epoch,
            job.dependency_stamp,job.request_hash,job.reference_clock]);
    const isSynthetic=generated?.isSynthetic??true;
    const stored={...output,...(provider.mode==='QWEN'?{draft_provider:'QWEN',...(!isSynthetic?{draft_live:true}:{})}:{}),
        ...(generated?.reviewed?{draft_edited:true}:{})};
    await c.query(`INSERT INTO app.learning_proposals(id,job_id,workspace_id,owner_id,record_id,source_version,output)
        VALUES($1,$2,$3,app.actor(),$4,$5,$6)`,[job.proposal_id,job.job_id,job.workspace_id,job.record_id,job.source_version,stored]);
    await journal(c,key,requestHash,job,'DRAFTS_CREATED');
    return {id:job.job_id,isSynthetic};
}

// Called only on explicit document-draft confirmation. The first version retains
// the cited source excerpt. The next version records the reviewed AI extension
// using the same proposal, reference and permission checks as other learning notes.
export async function saveDocumentLearning(c:Client,actor:string,space:string,ref:SourceRef,excerpt:string,
    title:string,body:string,provider:DraftProvider,isSynthetic:boolean,secret:string,check:CheckOutput){
    const row=await writeRecord(c,actor,space,'LEARNING',null,'CREATE',randomUUID(),{title,learning_type:'COURSE',ability_state:'SEEN',
        content_origin:'COURSE_SOURCE',text:excerpt,source_refs:[ref]});
    const learningRef={source_id:row.id,source_version:String(row.version_no),locator:'learning/paragraph/1',excerpt_hash:digestText(excerpt)};
    const local=new Date().toISOString().slice(0,19);
    const request:JobRequest={workspace_id:space,task_kind:'KNOWLEDGE_QA',instruction:'根据当前文档选段提炼要点。',
        reference_clock:{kind:'ZONED_DATETIME',tzid:'UTC',local,instant:local+'Z'},source_refs:[learningRef]};
    const op=randomUUID(),start=await prepareLearningJob(c,actor,op,request,true);
    const output=fakeOutput('KNOWLEDGE_QA',start.src,learningRef);
    output.actions[0].title=title;output.actions[0].body=body;
    if(provider.mode==='QWEN')output.uncertainties=qwenUncertainties;
    const issued=await createLearningJob(c,actor,op,request,check,provider,{stamp:start.stamp,output,isSynthetic,reviewed:true});
    const job=await jobScope(c,issued.id,'job'),proposalRow=await proposal(c,job,true);
    const seal=viewLearningProposal(job,proposalRow,start.src,secret,check);
    if(!seal.confirmation_token)throw stale();
    await confirmLearningProposal(c,actor,randomUUID(),job.proposal_id,{proposal_hash:seal.proposal_hash,confirmation_token:seal.confirmation_token,
        expected_proposal_version:seal.version,accepted_action_indices:[0]},secret,check,()=>{});
    return {id:row.id,workspace_id:space,kind:'LEARNING' as const};
}

function viewLearningProposal(job:Job,p:Proposal,src:Source,secret:string,check:CheckOutput){
    const output=checkedDraft(job,p,src,check),action=output.actions[0];
    const status=currentForConfirmation(job,p,src)?p.status:'STALE';
    const signed=seal(job,p,src,secret);
    return {id:job.proposal_id,version:p.revision,status,proposal_hash:signed.proposal_hash,
        confirmation_token:status==='PENDING'?signed.confirmation_token:null,title:action.title,body:action.body,
        evidence_refs:action.evidence_refs,uncertainties:output.uncertainties.map(item=>item===previousLocalUncertainty?localUncertainty:item),output,
        task_id:p.task_id,learning_version:p.result_version};
}

export async function readLearningJob(c:Client,id:string,secret:string,check:CheckOutput) {
    const job=await jobScope(c,id,'job');
    const src=await source(c,job.workspace_id,job.task_kind,job.input_ref);
    const p=await proposal(c,job),view=viewLearningProposal(job,p,src,secret,check);
    await recheckRead(c,job,src);
    return envelope(job.job_id,job.workspace_id,1,'learning-job.v1',{
        mode:p.output.draft_provider??'FAKE',is_synthetic:p.output.draft_live!==true,status:'COMPLETED',task_kind:job.task_kind,
        source_current:validScope(job,src) && src.latest===job.source_version,source_refs:[job.input_ref],
        proposals:[view]
    });
}

export async function editLearningProposal(c:Client,actor:string,key:string,id:string,input:Edit,secret:string,check:CheckOutput,onEntry:(kind:Kind)=>void){
    if(input.decision!=='EDIT'||!input.fields||Object.keys(input.fields).some(k=>k!=='title'&&k!=='body'))
        throw new AppError(422,'INVALID_LEARNING_OUTPUT');
    const job=await jobScope(c,id,'proposal');
    onEntry(job.task_kind);
    const proposalId=job.proposal_id;
    const src=await source(c,job.workspace_id,job.task_kind,job.input_ref,true);
    const p=await proposal(c,job,true);
    if(!currentForConfirmation(job,p,src)||p.status!=='PENDING')throw stale();
    const requestHash=payloadHash({operation:'EDIT_LEARNING_DRAFT',id:proposalId,body:input});
    const prior=await receipt(c,actor,key,requestHash);
    if(prior && (prior.event!=='DRAFT_EDITED'||prior.proposal_id!==proposalId))throw conflict();
    if(!prior){
        if(p.revision!==input.base_version)throw new AppError(409,'VERSION_CONFLICT');
        const output=checkedDraft(job,p,src,check);
        const [action]=output.actions;
        if(input.fields.title!==undefined)action.title=draftText(input.fields.title,240);
        if(input.fields.body!==undefined)action.body=draftText(input.fields.body,4000);
        check(output);
        p.output={...p.output,...output,draft_edited:true};
        await c.query('UPDATE app.learning_proposals SET output=$2,revision=revision+1 WHERE id=$1',[proposalId,p.output]);
        p.revision++;
        await journal(c,key,requestHash,job,'DRAFT_EDITED');
    }
    return envelope(proposalId,job.workspace_id,p.revision,'learning-proposal.v1',viewLearningProposal(job,p,src,secret,check));
}

export async function confirmLearningProposal(c:Client,actor:string,key:string,id:string,input:Confirm,
    secret:string,check:CheckOutput,onEntry:(kind:Kind)=>void) {
    const job=await jobScope(c,id,'proposal');
    onEntry(job.task_kind);
    const src=await source(c,job.workspace_id,job.task_kind,job.input_ref,true);
    const p=await proposal(c,job,true),action=checkedDraft(job,p,src,check).actions[0];
    if(!currentForConfirmation(job,p,src))throw stale();
    const signed=seal(job,p,src,secret);
    if(input.expected_proposal_version!==confirmationRevision(p) || !constantEqual(input.proposal_hash,signed.proposal_hash) ||
        !constantEqual(input.confirmation_token,signed.confirmation_token))throw new AppError(409,'CONFIRMATION_MISMATCH');
    const requestHash=payloadHash({operation:'CONFIRM_LEARNING_ACTION',id:job.proposal_id,body:input});
    const prior=await receipt(c,actor,key,requestHash);
    if(prior && (prior.proposal_id!==job.proposal_id ||
        !['DRAFT_CONFIRMED','CONFIRMATION_REPLAYED'].includes(prior.event) || p.status!=='CONFIRMED'))throw conflict();
    const firstConfirmation=p.status==='PENDING';
    if(firstConfirmation){
        const extension=job.task_kind==='KNOWLEDGE_QA';
        p.result_version=extension?job.source_version+1:null;
        await c.query("UPDATE app.learning_proposals SET status='CONFIRMED',revision=revision+1,result_version=$2 WHERE id=$1",
            [job.proposal_id,p.result_version]);
        if(extension){
            const saved=await appendConfirmedLearningExtension(c,{workspaceId:job.workspace_id,ownerId:job.owner_id,
                recordId:job.record_id,baseVersion:job.source_version,text:action.body,
                sourceRefs:action.evidence_refs,confirmationId:job.proposal_id,
                ...(p.output.draft_provider==='QWEN'?{draftProvider:'QWEN'}:{}),
                ...(p.output.draft_live===true?{liveProvider:true}:{})});
            if(saved.id!==job.record_id || saved.version!==p.result_version)throw new AppError(500,'INVALID_LEARNING_RESULT');
            p.result_version_id=saved.versionId;
        }else{
            const saved=await saveSimpleAction(c,actor,job.workspace_id,'learning-task:'+randomUUID(),{
                kind:'TASK',title:action.title,content:action.body,visibility:'OWNER_ONLY',data:{}
            },undefined,'S2');
            await c.query(`INSERT INTO app.learning_task_sources(task_id,workspace_id,owner_id,record_id,
                source_version,job_id,proposal_id,source_refs) VALUES($1,$2,app.actor(),$3,$4,$5,$6,$7)`,
                [saved.id,job.workspace_id,job.record_id,job.source_version,job.job_id,job.proposal_id,JSON.stringify(action.evidence_refs)]);
            p.task_id=saved.id;
        }
        p.revision++;
    }
    if(job.task_kind==='TASK_EXTRACT'?!p.task_id:!p.result_version_id)throw missing();
    if(!prior)await journal(c,key,requestHash,job,firstConfirmation?'DRAFT_CONFIRMED':'CONFIRMATION_REPLAYED');
    const result=job.task_kind==='TASK_EXTRACT'?{task_id:p.task_id}:
        {learning_id:job.record_id,learning_version:p.result_version,learning_version_id:p.result_version_id};
    return envelope(job.proposal_id,job.workspace_id,p.revision,'learning-confirmation.v1',
        {status:'CONFIRMED',source_refs:action.evidence_refs,...result});
}

// Return only authorized fields for the existing TaskRecord projection.
export async function learningTaskRow(c:Client,id:string,workspace:string|null) {
    const edge=(await c.query(`SELECT job_id FROM app.learning_task_sources WHERE task_id=$1
        AND owner_id=app.actor() AND app.member(workspace_id) AND ($2::uuid IS NULL OR workspace_id=$2)`,[id,workspace])).rows[0];
    if(!edge)throw missing();
    const job=await jobScope(c,edge.job_id,'job');
    const src=await source(c,job.workspace_id,'TASK_EXTRACT',job.input_ref);
    const result=(await c.query(`SELECT r.id,r.workspace_id,r.title,r.content,r.sensitivity,r.visibility,r.row_version,
        r.created_at,r.updated_at,project.id AS project_id,t.state,t.require_feedback,t.estimated_minutes,
        t.planned_start_at,t.planned_local,t.planned_timezone,s.source_refs,NULL::jsonb AS time_value
        FROM app.learning_task_sources s JOIN app.tasks t ON t.workspace_id=s.workspace_id AND t.id=s.task_id
        JOIN app.records r ON r.workspace_id=s.workspace_id AND r.id=s.task_id AND r.created_by=s.owner_id
        JOIN app.learning_proposals p ON p.id=s.proposal_id AND p.job_id=s.job_id AND p.status='CONFIRMED'
        LEFT JOIN app.meeting_eligible_projects project ON project.workspace_id=t.workspace_id AND project.id=t.project_id
        WHERE s.task_id=$1 AND s.job_id=$2 AND s.owner_id=app.actor() AND app.member(s.workspace_id)
            AND r.record_kind='TASK' AND r.visibility='OWNER_ONLY' AND r.sensitivity IN('S2','S3')
            AND r.trashed_at IS NULL AND r.quarantined_at IS NULL AND r.deleted_at IS NULL`,[id,job.job_id])).rows[0];
    if(!result || job.task_kind!=='TASK_EXTRACT' || payloadHash(result.source_refs)!==payloadHash([job.input_ref]))throw missing();
    await recheckRead(c,job,src);
    return result;
}
