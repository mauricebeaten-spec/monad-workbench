import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {dirname} from 'node:path';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type pg from 'pg';
import {saveSimpleAction} from '../../../packages/domain/actions.ts';
import {transaction} from '../../../packages/domain/database.ts';
import {pgReadOnly} from '../../../packages/domain/pg-admission.ts';
import {AppError,constantEqual,hashToken,payloadHash} from '../../../packages/domain/security.ts';
import {confirmLearningProposal,createLearningJob,editLearningProposal,generateLearningDraft,learningJobKind,learningTaskRow,
    prepareLearningJob,readLearningJob} from './learning-proposals.ts';
import {draftText,invalidDraft,type DraftProvider} from '../../../packages/domain/ai-provider.ts';
import {checkDocumentSources,checkExternalSelection,denyAiSource} from './ai-paragraph-scope.ts';
import {noteAiRequest} from '../../../packages/domain/ai-request-log.mjs';
import {
    type Clock,type Draft,type Editable,type MeetingTime,type SourceRef,
    clip,digestText,editDraft,fakeMeetingDrafts,isDirectParagraph,noteRef,paragraphs,proposalOutput,validClock,validEvidence
} from '../../../packages/domain/meeting-drafts.ts';

type Client = pg.PoolClient;
type JobRequest = {workspace_id:string; task_kind:string; instruction:string; reference_clock:Clock; source_refs:SourceRef[]};
type EditRequest = {base_version:number; decision:'EDIT'|'REJECT'; fields?:Partial<Editable> & {body?:string}};
type ConfirmRequest = {proposal_hash:string; expected_proposal_version:number; confirmation_token:string; accepted_action_indices:number[]};
type Scope = {workspace_id:string; owner_id:string; note_id:string; source_version:number};
type Job = Scope & {id:string; source_hash:string; member_epoch:number; reference_clock:Clock; summary:string;
    source_refs:SourceRef[]; input_ref:SourceRef; coverage:ReturnType<typeof fakeMeetingDrafts>['coverage'] & {draft_provider?:'QWEN';draft_live?:true}};
type Proposal = Scope & {id:string; job_id:string; ordinal:number; revision:number; status:'PENDING'|'CONFIRMED'|'REJECTED'; draft:Draft; task_id:string|null};
type Note = Scope & {latest:number; version_id:string; markdown:string; source_refs:SourceRef[]; project_id:string|null; project_current:boolean; member_epoch:number};
type Event = {job_id:string;proposal_id:string|null;request_hash:string;event:string};
const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;
const uuidFormat={type:'string',format:'uuid'};
const params={type:'object',additionalProperties:false,required:['id'],properties:{id:uuidFormat}};
const notFound=()=>new AppError(404,'NOT_FOUND');
const stale=()=>new AppError(409,'STALE_PROPOSAL');
const reused=()=>new AppError(409,'IDEMPOTENCY_CONFLICT');

function validators() {
    const require=createRequire(import.meta.url);
    const compiler=createRequire(require.resolve('@fastify/ajv-compiler',{paths:[dirname(require.resolve('fastify'))]}));
    const Ajv=compiler('ajv/dist/2020');
    const ajv=new Ajv({strict:true,strictRequired:false,coerceTypes:false,removeAdditional:false,useDefaults:false});
    compiler('ajv-formats')(ajv);
    const schema=require('../../../contracts/domain.schema.json');
    const ref=(name:string)=>({$ref:schema.$id+'#/$defs/'+name});
    ajv.addSchema(schema);
    const contracts=new Map<string,(value:unknown)=>boolean>();
    for(const name of ['AIRequest','AIConfirm','AIProposalOutput','MeetingProposalEdit','TaskRecord']){
        contracts.set(name,ajv.compile(ref(name)));
    }
    const draft=ajv.compile({
        type:'object',additionalProperties:false,
        required:['title','owner_label','direction','time','uncertainties','evidence_refs'],
        properties:{
            title:{type:'string',minLength:1,maxLength:240},owner_label:{type:'string',maxLength:160},
            direction:{enum:['UNRESOLVED','I_PROMISED','THEY_PROMISED']},
            time:ref('TimeValue'),
            uncertainties:{type:'array',maxItems:30,items:{type:'string',minLength:1,maxLength:2000}},
            evidence_refs:{type:'array',minItems:1,maxItems:1,items:ref('SourceRef')}
        }
    });
    return {
        input(name:string,value:unknown){
            if(!contracts.get(name)!(value))throw new AppError(400,'INVALID_REQUEST');
        },
        draft(value:Draft) {
            if(!draft(value))throw new AppError(422,'INVALID_MEETING_OUTPUT');
            const output=proposalOutput(value);
            if(!contracts.get('AIProposalOutput')!(output))throw new AppError(422,'INVALID_MEETING_OUTPUT');
            return output;
        },
        task(value:unknown) {
            if(!contracts.get('TaskRecord')!(value))throw new AppError(500,'INVALID_TASK_PROJECTION');
        },
        learningOutput(value:unknown) {
            if(!contracts.get('AIProposalOutput')!(value))throw new AppError(422,'INVALID_LEARNING_OUTPUT');
        }
    };
}

async function lockNote(c:Client, space:string, note:string) {
    if(!(await c.query('SELECT app.meeting_lock_note($1::uuid,$2::uuid) AS ok',[space,note])).rows[0].ok)throw notFound();
}
async function databaseTime(c:Client, value:MeetingTime) {
    if(!(await c.query('SELECT app.meeting_valid_time($1::jsonb) AS ok',[value])).rows[0].ok)
        throw new AppError(422,'INVALID_MEETING_TIME');
}
async function loadNote(c:Client, space:string, note:string, version:number|null=null,includeText=true):Promise<Note> {
    const result=await c.query<Note & {materials_ok:boolean;project_ok:boolean}>(`
        SELECT n.id AS note_id,n.workspace_id,n.owner_id,n.latest,v.version_no AS source_version,
            v.id AS version_id,CASE WHEN $4::boolean THEN v.markdown ELSE '' END AS markdown,v.source_refs,
            v.project_id,n.project_id IS NOT DISTINCT FROM v.project_id AS project_current,
            m.auth_epoch AS member_epoch,
            NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.source_refs) AS refs(ref)
                WHERE app.meeting_valid_material(n.workspace_id,refs.ref) IS NOT TRUE) AS materials_ok,
            v.project_id IS NULL OR EXISTS(SELECT 1 FROM app.projects p JOIN app.records r ON r.id=p.id AND r.workspace_id=p.workspace_id
                WHERE p.id=v.project_id AND p.workspace_id=n.workspace_id AND p.status IN('ACTIVE','HOLD')
                AND r.record_kind='PROJECT' AND r.sensitivity<>'S3' AND r.trashed_at IS NULL
                AND r.quarantined_at IS NULL AND r.deleted_at IS NULL) AS project_ok
        FROM app.meeting_notes n
        JOIN app.memberships m ON m.workspace_id=n.workspace_id AND m.user_id=n.owner_id AND m.status='ACTIVE'
        JOIN app.meeting_note_versions v ON v.workspace_id=n.workspace_id AND v.note_id=n.id AND v.owner_id=n.owner_id
            AND v.version_no=COALESCE($3::integer,n.latest)
        WHERE n.workspace_id=$1 AND n.id=$2 AND n.owner_id=app.actor() AND app.member(n.workspace_id)`,
        [space,note,version,includeText]);
    const row=result.rows[0];
    if(!row || !row.materials_ok || !row.project_ok)throw notFound();
    return row;
}
async function findJob(c:Client, id:string):Promise<Job|undefined> {
    const result=await c.query<Job>('SELECT * FROM app.meeting_jobs WHERE id=$1 AND owner_id=app.actor() AND app.member(workspace_id)',[id]);
    return result.rows[0];
}
async function loadJob(c:Client,id:string):Promise<Job> {
    const job=await findJob(c,id);
    if(!job)throw notFound();
    return job;
}
const proposalSelect=`SELECT p.*,r.id AS task_id FROM app.meeting_proposals p
    LEFT JOIN app.meeting_task_sources s ON s.proposal_id=p.id AND s.workspace_id=p.workspace_id AND s.owner_id=p.owner_id
    LEFT JOIN app.records r ON r.id=s.task_id AND r.workspace_id=s.workspace_id AND r.created_by=app.actor()
        AND r.record_kind='TASK' AND r.visibility='OWNER_ONLY' AND r.sensitivity IN('S2','S3')
        AND r.trashed_at IS NULL AND r.quarantined_at IS NULL AND r.deleted_at IS NULL`;
async function meetingScope(c:Client,id:string):Promise<Scope|undefined> {
    // Resolve only the two identifiers needed to acquire the locks. RLS also
    // guards this lookup. Re-read the proposal itself only after the note lock.
    return (await c.query<Scope>('SELECT workspace_id,note_id FROM app.meeting_proposals WHERE id=$1 AND owner_id=app.actor()',[id])).rows[0];
}
async function lockedProposal(c:Client,id:string,knownScope?:Scope) {
    const scope=knownScope??await meetingScope(c,id);
    if(!scope)throw notFound();
    await lockNote(c,scope.workspace_id,scope.note_id);
    const proposal=(await c.query<Proposal>(proposalSelect+' WHERE p.id=$1 AND p.owner_id=app.actor() FOR UPDATE OF p',[id])).rows[0];
    if(!proposal)throw notFound();
    const job=await loadJob(c,proposal.job_id);
    const note=await loadNote(c,job.workspace_id,job.note_id,job.source_version);
    if(!current(job,note))throw stale();
    const line=validEvidence(proposal.draft.evidence_refs,note.note_id,note.source_version,paragraphs(note.markdown));
    if(proposal.draft.evidence_refs[0].locator!=='meeting/paragraph/'+proposal.ordinal)throw stale();
    return {job,proposal,note,line};
}
function current(job:Job,note:Note) {
    return note.note_id===job.note_id && note.workspace_id===job.workspace_id && note.owner_id===job.owner_id &&
        note.latest===job.source_version && note.project_current && note.member_epoch===job.member_epoch &&
        job.source_hash===digestText(note.markdown);
}
async function receipt(c:Client, actor:string, key:string, hash:string,lock=true) {
    if(lock)await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor+':meeting-ai:'+key]);
    const prior=(await c.query<Event>('SELECT job_id,proposal_id,event,request_hash FROM app.meeting_ai_events WHERE owner_id=app.actor() AND operation_key=$1',[key])).rows[0];
    if(prior && prior.request_hash!==hash)throw reused();
    return prior;
}
async function journal(c:Client, key:string, hash:string, job:Scope & {id:string}, proposal:string|null, revision:number, event:string) {
    try{
        await c.query(`INSERT INTO app.meeting_ai_events(owner_id,operation_key,workspace_id,note_id,source_version,job_id,proposal_id,revision,event,request_hash)
            VALUES(app.actor(),$1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [key,job.workspace_id,job.note_id,job.source_version,job.id,proposal,revision,event,hash]);
    }catch(error){
        const db=error as {code?:string;constraint?:string};
        if(db.code==='23505' && db.constraint==='meeting_ai_events_pkey')throw reused();
        throw error;
    }
}
function envelope(id:string,space:string,revision:number,projection:string,data:unknown) {
    return {id,workspace_id:space,row_version:revision,projection_schema:projection,data};
}
function signed(p:Proposal, job:Job, note:Note, secret:string, revision=p.revision) {
    const hash=payloadHash({schema:'meeting-confirm.v1',owner:p.owner_id,workspace:p.workspace_id,
        auth_epoch:job.member_epoch,job:p.job_id,proposal:p.id,revision,action_index:0,
        source:{id:p.note_id,version:p.source_version,version_id:note.version_id,hash:job.source_hash},
        input_ref:job.input_ref,reference_clock:job.reference_clock,action:p.draft,
        target:{kind:'TASK',project_id:note.project_id,owner:p.owner_id,visibility:'OWNER_ONLY',sensitivity:'S2'}});
    return {proposal_hash:hash,confirmation_token:hashToken('meeting-confirm.v1/'+hash,secret)};
}

export function registerMeetingProposals(app:FastifyInstance,pool:pg.Pool,actor:(req:FastifyRequest)=>Promise<string>,
                                         operation:(req:FastifyRequest)=>string,secret:string,provider:DraftProvider) {
    const validate=validators();
    const inFlight=new Set<string>();
    function key(req:FastifyRequest){
        const value=operation(req);
        if(!uuid.test(value))throw new AppError(400,'INVALID_IDEMPOTENCY_KEY');
        return value.toLowerCase();
    }
    const read=<T>(user:string,fn:(c:Client)=>Promise<T>)=>pgReadOnly(()=>transaction(pool,user,fn));
    function view(p:Proposal,job:Job,note:Note,line:string,fresh:boolean) {
        const status=fresh?p.status:'STALE',seal=signed(p,job,note,secret);
        return {id:p.id,status,version:p.revision,...p.draft,source_text:clip(line,600),source_text_truncated:line.length>600,output:validate.draft(p.draft),
            task_id:p.task_id,proposal_hash:seal.proposal_hash,confirmation_token:status==='PENDING'?seal.confirmation_token:null};
    }
    async function createJob(user:string,op:string,b:JobRequest,outboundApproved:boolean,onSend:(characters:number)=>void){
        if(learningJobKind(b.task_kind)){
            let generated:Parameters<typeof createLearningJob>[6];
            if(provider.mode==='QWEN'){
                const start=await checkExternalSelection(read(user,async c=>{
                    const prepared=await prepareLearningJob(c,user,op,b);
                    if(!prepared.old){
                        const {rows}=await c.query<{ref:SourceRef}>(`SELECT d.ref FROM app.learning_versions v
                            CROSS JOIN LATERAL app.learning_dependencies(v.workspace_id,v.body) d(ref)
                            WHERE v.workspace_id=$1 AND v.owner_id=app.actor() AND v.id=$2`,
                            [b.workspace_id,prepared.src.version_id]);
                        await checkDocumentSources(c,b.workspace_id,rows.map(row=>row.ref),prepared.src.original);
                    }
                    return prepared;
                }));
                if(start.old)return start.old;
                generated={stamp:start.stamp,isSynthetic:provider.isSynthetic,
                    output:await generateLearningDraft(provider,start,outboundApproved,onSend)};
            }
            return transaction(pool,user,c=>createLearningJob(c,user,op,b,validate.learningOutput,provider,generated));
        }
        if(b.task_kind!=='MEETING_SUMMARY')throw new AppError(422,'LOCAL_MEETING_ONLY');
        if(b.source_refs.length!==1 || !/^(?:meeting\/note|meeting\/paragraph\/[1-9]\d*)$/.test(b.source_refs[0].locator) || !b.source_refs[0].excerpt_hash)
            throw new AppError(422,'INVALID_MEETING_SOURCE');
        validClock(b.reference_clock);
        const ref=b.source_refs[0], hash=payloadHash({operation:'MEETING_SUMMARY',body:b});
        if(provider.mode==='QWEN'&&ref.locator==='meeting/note')throw new AppError(422,'AI_SELECTION_REQUIRED');
        async function prepare(c:Client,lock=false){
            if(lock)await lockNote(c,b.workspace_id,ref.source_id);
            await databaseTime(c,b.reference_clock);
            const note=await loadNote(c,b.workspace_id,ref.source_id);
            const lines=paragraphs(note.markdown),fullHash=digestText(note.markdown);
            const target=ref.locator==='meeting/note'?undefined:Number(ref.locator.split('/').at(-1));
            if(!note.project_current || ref.source_version!==String(note.source_version))throw stale();
            if(target===undefined){if(ref.excerpt_hash!==fullHash)throw stale();}
            else validEvidence([ref],note.note_id,note.source_version,lines);
            const prior=await receipt(c,user,op,hash,lock);
            let old:{id:string;isSynthetic:boolean}|undefined;
            if(prior){
                const prev=await loadJob(c,prior.job_id);
                if(!current(prev,note))throw stale();
                old={id:prev.id,isSynthetic:prev.coverage.draft_live!==true};
            }
            return {note,lines,fullHash,target,old,stamp:payloadHash(note)};
        }
        function generate(start:Awaited<ReturnType<typeof prepare>>){
            const {note,lines,target}=start;
            const base=fakeMeetingDrafts(note.note_id,note.source_version,note.markdown,b.reference_clock,target);
            const text=base.drafts.map(d=>validEvidence(d.evidence_refs,note.note_id,note.source_version,lines));
            const selected=target===undefined?'':lines[target-1];
            if(provider.mode==='QWEN'&&!selected?.trim())throw new AppError(422,'AI_SELECTION_REQUIRED');
            return provider.generate({
                source:selected,instruction:'根据这一会议原段拟纪要和行动草稿，标明责任、时间和疑问。',shape:'{"summary":"摘要","titles":["所选原段的一个草稿标题"]}',
                sensitivity:'S2',entry:'MEETING_SUMMARY',outboundApproved,onSend,fake:()=>base,decode(value){
                    if(!value||typeof value!=='object'||Object.keys(value).sort().join(',')!=='summary,titles')throw invalidDraft();
                    const {summary,titles}=value as Record<string,unknown>;
                    if(!Array.isArray(titles)||titles.length!==base.drafts.length)throw invalidDraft();
                    return {...base,summary:draftText(summary,2000),drafts:base.drafts.map((draft,index)=>
                        editDraft(draft,{title:draftText(titles[index],240)},text[index],
                            isDirectParagraph(note.markdown,Number(draft.evidence_refs[0].locator.split('/').at(-1)))))};
                }
            });
        }
        let generated:{stamp:string;result:Awaited<ReturnType<typeof generate>>;isSynthetic:boolean}|undefined;
        if(provider.mode==='QWEN'){
            const start=await checkExternalSelection(read(user,async c=>{
                const prepared=await prepare(c);
                if(!prepared.old && prepared.target!==undefined)
                    await checkDocumentSources(c,b.workspace_id,prepared.note.source_refs,prepared.lines[prepared.target-1]);
                return prepared;
            }));
            if(start.old)return start.old;
            generated={stamp:start.stamp,isSynthetic:provider.isSynthetic,result:await generate(start)};
        }
        return transaction(pool,user,async c=>{
            const start=await prepare(c,true);
            const {note,lines,fullHash}=start;
            if(start.old)return start.old;
            if(provider.mode==='QWEN'&&(!generated||generated.stamp!==start.stamp))throw stale();
            const result=generated?.result??await generate(start);
            for(const citation of result.source_refs)validEvidence([citation],note.note_id,note.source_version,lines);
            const entries=result.drafts.map(draft=>{
                validate.draft(draft);
                validEvidence(draft.evidence_refs,note.note_id,note.source_version,lines);
                return {id:randomUUID(),ordinal:Number(draft.evidence_refs[0].locator.split('/').at(-1)),draft};
            });
            const job={...note,id:randomUUID()};
            const isSynthetic=generated?.isSynthetic??true;
            const coverage=provider.mode==='QWEN'?{...result.coverage,draft_provider:'QWEN',...(!isSynthetic?{draft_live:true}:{})}:result.coverage;
            await c.query(`INSERT INTO app.meeting_jobs(id,workspace_id,owner_id,note_id,source_version,source_hash,member_epoch,reference_clock,summary,source_refs,input_ref,coverage)
                VALUES($1,$2,app.actor(),$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
                [job.id,job.workspace_id,job.note_id,job.source_version,fullHash,note.member_epoch,b.reference_clock,result.summary,JSON.stringify(result.source_refs),ref,
                    coverage]);
            if(entries.length)await c.query(`INSERT INTO app.meeting_proposals(id,workspace_id,owner_id,note_id,source_version,job_id,ordinal,draft)
                SELECT e.id,$1,app.actor(),$2,$3,$4,e.ordinal,e.draft
                FROM jsonb_to_recordset($5::jsonb) AS e(id uuid,ordinal integer,draft jsonb)`,
                [job.workspace_id,job.note_id,job.source_version,job.id,JSON.stringify(entries)]);
            await journal(c,op,hash,job,null,1,'DRAFTS_CREATED');
            return {id:job.id,isSynthetic};
        });
    }
    app.post<{Body:JobRequest}>('/api/v1/ai/jobs',async(req,reply)=>{
        const user=await actor(req),op=key(req),b=req.body;
        noteAiRequest(req,{entry:b?.task_kind});
        const outboundApproved=req.headers['x-mwb-ai-outbound-consent']==='selected-paragraph-v1'&&
            req.headers['x-mwb-expected-actor']===user;
        if(provider.mode==='QWEN'){
            const refs=b?.source_refs;
            const prefix=b?.task_kind==='MEETING_SUMMARY'?'meeting':b?.task_kind==='KNOWLEDGE_QA'?'learning':
                b?.task_kind==='TASK_EXTRACT'?'(?:learning|review)':undefined;
            if(!outboundApproved || !prefix || !Array.isArray(refs) || refs.length!==1 ||
                !new RegExp('^'+prefix+'/paragraph/[1-9][0-9]{0,9}$').test(refs[0]?.locator) ||
                !/^[a-f0-9]{64}$/.test(refs[0]?.excerpt_hash??''))throw denyAiSource();
        }
        validate.input('AIRequest',b);
        const keyForCall=provider.mode==='QWEN'?user+':'+op:undefined;
        if(keyForCall&&inFlight.has(keyForCall))throw new AppError(409,'AI_REQUEST_IN_PROGRESS');
        if(keyForCall)inFlight.add(keyForCall);
        try{
            const result=await createJob(user,op,b,outboundApproved,characters=>noteAiRequest(req,{characters}));
            return reply.code(202).send({job_id:result.id,status:'COMPLETED',is_synthetic:result.isSynthetic});
        }finally{if(keyForCall)inFlight.delete(keyForCall);}
    });
    app.get<{Params:{id:string}}>('/api/v1/ai/jobs/:id',{schema:{params}},async(req,reply)=>{
        reply.header('Cache-Control','private, no-store').header('Vary','Cookie, Authorization');
        const user=await actor(req);
        return read(user,async c=>{
            const job=await findJob(c,req.params.id);
            if(!job)return readLearningJob(c,req.params.id,secret,validate.learningOutput);
            const note=await loadNote(c,job.workspace_id,job.note_id,job.source_version);
            const lines=paragraphs(note.markdown), fresh=current(job,note);
            if(job.source_hash!==digestText(note.markdown))throw stale();
            for(const ref of job.source_refs)validEvidence([ref],note.note_id,note.source_version,lines);
            const rows=(await c.query<Proposal>(proposalSelect+' WHERE p.job_id=$1 AND p.owner_id=app.actor() ORDER BY p.ordinal',[job.id])).rows;
            const proposals=rows.map(p=>{
                const line=validEvidence(p.draft.evidence_refs,note.note_id,note.source_version,lines);
                if(p.draft.evidence_refs[0].locator!=='meeting/paragraph/'+p.ordinal)throw stale();
                return view(p,job,note,line,fresh);
            });
            const end=await loadNote(c,job.workspace_id,job.note_id,job.source_version,false);
            if(end.latest!==note.latest || end.member_epoch!==note.member_epoch || end.project_current!==note.project_current)throw stale();
            const {draft_provider,draft_live,...coverage}=job.coverage;
            return envelope(job.id,job.workspace_id,1,'meeting-job.v1',{mode:draft_provider??'FAKE',status:'COMPLETED',is_synthetic:draft_live!==true,
                note_id:note.note_id,source_version:job.source_version,source_current:fresh,
                note_ref:noteRef(note.note_id,note.source_version,note.markdown),input_ref:job.input_ref,coverage,
                summary:job.summary,source_refs:job.source_refs,proposals});
        });
    });
    app.patch<{Params:{id:string};Body:EditRequest}>('/api/v1/ai/proposals/:id',{schema:{params}},async req=>{
        const user=await actor(req),op=key(req),b=req.body;
        validate.input('MeetingProposalEdit',b);
        const hash=payloadHash({operation:'MEETING_DECISION',id:req.params.id,body:b});
        return transaction(pool,user,async c=>{
            const scope=await meetingScope(c,req.params.id);
            if(!scope)return editLearningProposal(c,user,op,req.params.id,b,secret,validate.learningOutput,entry=>noteAiRequest(req,{entry}));
            noteAiRequest(req,{entry:'MEETING_SUMMARY'});
            if(b.fields?.body!==undefined)throw new AppError(422,'INVALID_MEETING_DRAFT');
            const {job,proposal:p,note,line}=await lockedProposal(c,req.params.id,scope);
            const prior=await receipt(c,user,op,hash);
            if(!prior){
                if(p.status!=='PENDING')throw new AppError(409,'PROPOSAL_NOT_PENDING');
                if(b.base_version!==p.revision)throw new AppError(409,'VERSION_CONFLICT');
                const draft=b.decision==='EDIT'?editDraft(p.draft,b.fields!,line,isDirectParagraph(note.markdown,p.ordinal)):p.draft;
                validate.draft(draft);
                if(b.fields?.time)await databaseTime(c,draft.time);
                const status=b.decision==='EDIT'?'PENDING':'REJECTED';
                await c.query('UPDATE app.meeting_proposals SET draft=$2,status=$3,revision=revision+1 WHERE id=$1',[p.id,draft,status]);
                p.draft=draft;p.status=status;p.revision++;
                await journal(c,op,hash,job,p.id,p.revision,b.decision==='EDIT'?'DRAFT_EDITED':'DRAFT_REJECTED');
            }
            return envelope(p.id,p.workspace_id,p.revision,'meeting-proposal.v1',view(p,job,note,line,true));
        });
    });
    app.post<{Params:{id:string};Body:ConfirmRequest}>('/api/v1/ai/proposals/:id/confirm',{schema:{params}},async req=>{
        const user=await actor(req),op=key(req),b=req.body;
        validate.input('AIConfirm',b);
        if(b.accepted_action_indices.length!==1 || b.accepted_action_indices[0]!==0)throw new AppError(422,'INVALID_ACTION_INDEX');
        const hash=payloadHash({operation:'CONFIRM_MEETING_ACTION',id:req.params.id,body:b});
        return transaction(pool,user,async c=>{
            const scope=await meetingScope(c,req.params.id);
            if(!scope)return confirmLearningProposal(c,user,op,req.params.id,b,secret,validate.learningOutput,entry=>noteAiRequest(req,{entry}));
            noteAiRequest(req,{entry:'MEETING_SUMMARY'});
            const {job,proposal:p,note,line}=await lockedProposal(c,req.params.id,scope);
            validate.draft(p.draft);
            editDraft(p.draft,{},line,isDirectParagraph(note.markdown,p.ordinal));
            const prior=await receipt(c,user,op,hash);
            const accepted=prior?.event==='DRAFT_CONFIRMED' && prior.proposal_id===p.id && p.status==='CONFIRMED';
            const expected=accepted?p.revision-1:p.revision, seal=signed(p,job,note,secret,expected);
            if(b.expected_proposal_version!==expected || !constantEqual(b.proposal_hash,seal.proposal_hash)
                || !constantEqual(b.confirmation_token,seal.confirmation_token))throw new AppError(409,'CONFIRMATION_MISMATCH');
            if(!accepted){
                if(prior)throw reused();
                if(p.status!=='PENDING')throw new AppError(409,'PROPOSAL_NOT_PENDING');
                // Action writers lock their existing project before the standard
                // record trigger takes the workspace counter.
                if(note.project_id){
                    if(!(await c.query('SELECT app.meeting_lock_project($1,$2) AS ok',[p.workspace_id,note.project_id])).rows[0].ok)throw notFound();
                }
                const d=p.draft, commitment=d.direction!=='UNRESOLVED';
                const task=await saveSimpleAction(c,user,p.workspace_id,'meeting-task:'+randomUUID(),{
                    kind:'TASK',title:d.title,content:'',visibility:'OWNER_ONLY',data:{project_id:note.project_id,
                        is_commitment:commitment,commitment_direction:d.direction==='UNRESOLVED'?null:d.direction,
                        counterparty_label:d.direction==='THEY_PROMISED'?d.owner_label:''}
                },undefined,'S2');
                await c.query("UPDATE app.meeting_proposals SET status='CONFIRMED',revision=revision+1 WHERE id=$1",[p.id]);
                await c.query(`INSERT INTO app.meeting_task_sources(task_id,workspace_id,owner_id,note_id,source_version,job_id,proposal_id,source_refs,time_value)
                    VALUES($1,$2,app.actor(),$3,$4,$5,$6,$7,$8)`,
                    [task.id,p.workspace_id,p.note_id,p.source_version,job.id,p.id,JSON.stringify(d.evidence_refs),d.time]);
                p.task_id=task.id;p.revision++;
                await journal(c,op,hash,job,p.id,p.revision,'DRAFT_CONFIRMED');
            }
            if(!p.task_id)throw notFound();
            return envelope(p.id,p.workspace_id,p.revision,'meeting-confirmation.v1',
                {task_id:p.task_id,source_refs:p.draft.evidence_refs,status:'CONFIRMED'});
        });
    });
    app.get<{Params:{id:string};Querystring:{workspace_id?:string}}>('/api/v1/tasks/:id',
        {schema:{params,querystring:{type:'object',additionalProperties:false,properties:{workspace_id:uuidFormat}}}},async(req,reply)=>{
        reply.header('Cache-Control','private, no-store').header('Vary','Cookie, Authorization');
        const user=await actor(req);
        return read(user,async c=>{
            let r=(await c.query(`SELECT r.id,r.workspace_id,r.title,r.content,r.sensitivity,r.visibility,r.row_version,r.created_at,r.updated_at,
                t.project_id,t.state,t.require_feedback,t.estimated_minutes,t.planned_start_at,t.planned_local,t.planned_timezone,
                s.note_id,s.source_version,s.source_refs,s.time_value,v.markdown
                FROM app.meeting_task_sources s JOIN app.tasks t ON t.workspace_id=s.workspace_id AND t.id=s.task_id
                JOIN app.records r ON r.workspace_id=s.workspace_id AND r.id=s.task_id AND r.created_by=s.owner_id
                JOIN app.meeting_note_versions v ON v.workspace_id=s.workspace_id AND v.owner_id=s.owner_id AND v.note_id=s.note_id AND v.version_no=s.source_version
                JOIN app.meeting_notes n ON n.id=v.note_id AND n.workspace_id=v.workspace_id AND n.owner_id=v.owner_id
                WHERE s.task_id=$1 AND s.owner_id=app.actor() AND app.member(s.workspace_id) AND ($2::uuid IS NULL OR s.workspace_id=$2)
                    AND r.record_kind='TASK' AND r.visibility='OWNER_ONLY' AND r.sensitivity IN('S2','S3')
                    AND r.trashed_at IS NULL AND r.quarantined_at IS NULL AND r.deleted_at IS NULL
                    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v.source_refs) refs(ref) WHERE app.meeting_valid_material(s.workspace_id,refs.ref) IS NOT TRUE)`,
                [req.params.id,req.query.workspace_id??null])).rows[0];
            if(r)validEvidence(r.source_refs,r.note_id,r.source_version,paragraphs(r.markdown));
            else {
                // A confirmed task remains independently owned after its source is erased.
                r=(await c.query(`SELECT r.id,r.workspace_id,r.title,r.content,r.sensitivity,r.visibility,r.row_version,
                    r.created_at,r.updated_at,p.id AS project_id,t.state,t.require_feedback,t.estimated_minutes,
                    t.planned_start_at,t.planned_local,t.planned_timezone,to_jsonb(s)->'time_value' AS time_value,
                    jsonb_build_array(jsonb_build_object('source_id',s.source_id,'locator','deleted',
                    'status','SOURCE_DELETED','label','来源已删除')) AS source_refs
                    FROM app.data_deleted_task_sources s JOIN app.tasks t ON (t.workspace_id,t.id)=(s.workspace_id,s.task_id)
                    JOIN app.records r ON (r.workspace_id,r.id,r.created_by)=(s.workspace_id,s.task_id,s.owner_id)
                    LEFT JOIN app.meeting_eligible_projects p ON (p.workspace_id,p.id)=(t.workspace_id,t.project_id)
                    WHERE s.task_id=$1 AND s.owner_id=app.actor() AND app.member(s.workspace_id)
                    AND ($2::uuid IS NULL OR s.workspace_id=$2) AND r.record_kind='TASK' AND r.visibility='OWNER_ONLY'
                    AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL`,[req.params.id,req.query.workspace_id??null])).rows[0];
                if(!r)r=await learningTaskRow(c,req.params.id,req.query.workspace_id??null);
            }
            const planned=r.planned_start_at?{kind:'ZONED_DATETIME',local:r.planned_local,tzid:r.planned_timezone,
                instant:new Date(r.planned_start_at).toISOString()}:r.time_value as MeetingTime;
            const task={id:r.id,workspace_id:r.workspace_id,title:r.title,description:r.content,kind:'GENERAL',
                ...(uuid.test(user)?{owner_user_id:user}:{}),project_id:r.project_id,planned_time:planned,
                ...(r.estimated_minutes?{estimated_minutes:r.estimated_minutes}:{}),require_feedback:r.require_feedback,
                source_refs:r.source_refs,sensitivity:r.sensitivity,visibility:r.visibility,status:r.state,row_version:r.row_version,
                created_at:new Date(r.created_at).toISOString(),updated_at:new Date(r.updated_at).toISOString(),deleted_at:null};
            validate.task(task);
            return task;
        });
    });
    return validate.learningOutput;
}
