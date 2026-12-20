import {registerDocumentSearch} from './document-search.ts';
import {registerMeetingNotes} from './meeting-notes.ts';
import {registerMeetingProposals} from './meeting-proposals.ts';
import {registerLearningRecords} from './learning-records.ts';
import {registerLearningLinks} from './learning-links.ts';
import {registerDataExports} from './data-exports.ts';
import {registerDataDeletions} from './data-deletions.ts';
import {offlineDeletionRoot} from '../../../packages/domain/document-cleanup.ts';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type pg from 'pg';
import {randomUUID} from 'node:crypto';
import {downloadTtlSeconds,signDownload,validDownload} from './document-download';
import {createRequire} from 'node:module';
import type {Readable} from 'node:stream';
import {transaction} from '../../../packages/domain/database.ts';
import {pgReadOnly} from '../../../packages/domain/pg-admission.ts';
import {AppError,constantEqual,hashToken,payloadHash} from '../../../packages/domain/security.ts';
import {changeDocumentLifecycle,documentLifecycleJoin,documentRevision,documentTrashed,requireActiveDocument} from '../../../packages/domain/document-lifecycle';
import {DocumentStore,documentFormats,extractDocument,maxDocumentBytes,type DocumentMime} from '../../../packages/domain/document-store.ts';
import {createDraftProvider,draftText,invalidDraft} from '../../../packages/domain/ai-provider.ts';
import {saveSimpleAction} from '../../../packages/domain/actions.ts';
import {digestText} from './learning-evidence.ts';
import {saveDocumentLearning} from './learning-proposals.ts';
import {checkDocumentSources,denyAiSource} from './ai-paragraph-scope.ts';
import {noteAiRequest} from '../../../packages/domain/ai-request-log.mjs';
import {storageSettings} from '../../../packages/domain/storage-backend.ts';
import path from 'node:path';

const defs=createRequire(import.meta.url)('../../../contracts/domain.schema.json').$defs;
const uuid={type:'string',format:'uuid'};
const params=(fields:Record<string,object>)=>({type:'object',properties:fields,required:Object.keys(fields),additionalProperties:false});
const notFound=()=>new AppError(404,'NOT_FOUND');
const conflict=()=>new AppError(409,'VERSION_CONFLICT');
type Init={workspace_id:string,filename:string,mime:DocumentMime,size_bytes:number,sha256:string,
    sensitivity:string,document_id?:string,base_version?:number,source_label?:string};
type Complete={upload_id:string,sha256:string,size_bytes:number};
type Upload=Init & {id:string,owner_id:string,document_id:string,base_version:number,source_label:string,
    expires_at:Date,completed:boolean,finish_key:string|null};
const shape=(r:Upload)=>({id:r.id,workspace_id:r.workspace_id,row_version:1,projection_schema:'attachment-upload.v1',
    data:{upload_id:r.id,document_id:r.document_id,upload_url:'/api/v1/attachments/'+r.id+'/content',method:'PUT',expires_at:r.expires_at}});

async function access(c:pg.PoolClient,workspace:string,locking=false) {
    const sql=locking?'SELECT app.document_lock_member($1) ok':'SELECT app.member($1) ok';
    if(!(await c.query(sql,[workspace])).rows[0].ok)throw notFound();
}
async function upload(c:pg.PoolClient,id:string,lock=false):Promise<Upload> {
    const result=await c.query('SELECT * FROM app.document_uploads WHERE id=$1'+(lock?' FOR UPDATE':''),[id]);
    if(!result.rowCount)throw notFound();
    return result.rows[0];
}
function fresh(r:Upload) {
    if(!r.completed && new Date(r.expires_at).getTime()<=Date.now())throw new AppError(409,'UPLOAD_EXPIRED');
}
function bodyMatches(r:Upload,input:Complete) {
    if(input.sha256!==r.sha256 || input.size_bytes!==r.size_bytes)throw new AppError(422,'DOCUMENT_DIGEST_MISMATCH');
}
function completion(id:string){return {job_id:id,status:'COMPLETED',is_synthetic:false};}
const metadata='v.id,v.document_id,v.workspace_id,v.version_no,v.created_at,u.filename,u.mime,u.sensitivity,u.source_label,u.size_bytes';

type Selection={version_id:string;fragment:number;excerpt_hash:string;kind:'KNOWLEDGE_QA'|'TASK_EXTRACT'};
type ConfirmDocument=Selection&{generation_id:string;token:string;title:string;body:string;confirmed:true};
const selectionFields={version_id:uuid,fragment:{type:'integer',minimum:0,maximum:1000000},
    excerpt_hash:{type:'string',pattern:'^[a-f0-9]{64}$'},kind:{type:'string',enum:['KNOWLEDGE_QA','TASK_EXTRACT']}};
const issuedNamespace='document-ai/issued/',completedNamespace='document-ai/confirmed/';
function selectionIdentity(space:string,id:string,s:Selection){return [space,id,s.version_id,s.fragment,s.excerpt_hash,s.kind];}
async function selectedDocument(c:pg.PoolClient,space:string,id:string,b:Selection,locking=false){
    if(locking){await access(c,space,true);await requireActiveDocument(c,space,id,true);}
    const {rows}=await c.query(`SELECT v.version_no,v.extracted->>'page_basis' AS basis,
        (v.extracted->'fragments')->($4::integer) AS fragment,u.sensitivity,m.auth_epoch,${documentRevision} AS revision
        FROM app.document_files d JOIN app.document_versions v ON (v.workspace_id,v.document_id,v.owner_id,v.version_no)=(d.workspace_id,d.id,d.owner_id,d.latest)
        JOIN app.document_uploads u ON (u.id,u.owner_id,u.workspace_id)=(v.id,v.owner_id,v.workspace_id) AND u.completed
        JOIN app.memberships m ON m.workspace_id=d.workspace_id AND m.user_id=d.owner_id AND m.status='ACTIVE'
        ${documentLifecycleJoin}
        WHERE d.workspace_id=$1 AND d.id=$2 AND v.id=$3 AND d.owner_id=app.actor() AND app.member(d.workspace_id)
        AND NOT ${documentTrashed} AND NOT app.data_source_deleted(d.workspace_id,d.id) AND v.extracted->>'status'='TEXT'`,[space,id,b.version_id,b.fragment]);
    const row=rows[0];if(!row||!row.fragment||!['S0','S1','S2'].includes(row.sensitivity))throw denyAiSource();
    const raw=row.fragment.text;
    if(typeof raw!=='string')throw denyAiSource();
    const line=raw.split(/\r\n|\r|\n/u).find(s=>s.trim());
    if(!line)throw denyAiSource();
    const chars=Array.from(line).slice(0,800),offset=Array.from(raw.slice(0,raw.indexOf(line))).length;
    const text=[chars.join(''),chars.slice(0,Math.ceil(chars.length/2)).join('')].find(s=>digestText(s)===b.excerpt_hash);
    if(!text)throw conflict();
    const f=row.fragment,locator=row.basis==='PDF_PHYSICAL'?'pdf/page/'+f.page+'/item/'+f.location.item:
        'word/document.xml/paragraph/'+f.location.paragraph+'/break-group/'+f.page;
    const ref={source_id:id,source_version:String(row.version_no),locator:locator+'/chars/'+offset+'-'+(offset+Array.from(text).length),excerpt_hash:b.excerpt_hash};
    await checkDocumentSources(c,space,[ref],text);
    return {text,ref,sensitivity:row.sensitivity as 'S0'|'S1'|'S2',epoch:row.auth_epoch,revision:row.revision};
}
async function noteReceipt(c:pg.PoolClient,space:string,operation:string,fingerprint:string,response:unknown){
    const write=await c.query(`INSERT INTO app.operations(actor,operation_id,payload_hash,response,workspace_id)
        VALUES(app.actor(),$1,$2,$3,$4) ON CONFLICT(actor,operation_id) DO NOTHING`,[operation,fingerprint,JSON.stringify(response),space]);
    return write.rowCount===1;
}

export function registerDocumentRoutes(app:FastifyInstance,pool:pg.Pool,actor:(r:FastifyRequest)=>Promise<string>,
       operation:(r:FastifyRequest)=>string,options:{root?:string,secret:string,daily?:boolean}) {
    const store=new DocumentStore(options.root);
    const read=<T>(user:string,fn:(c:pg.PoolClient)=>Promise<T>)=>pgReadOnly(()=>transaction(pool,user,fn));
    const write=<T>(user:string,fn:(c:pg.PoolClient)=>Promise<T>)=>transaction(pool,user,fn);
    registerDocumentSearch(app,actor,read,options.secret);
    const meetingActor=async(req:FastifyRequest)=>{
        const authenticated=await actor(req);
        const expected=req.headers['x-mwb-expected-actor'];
        if(expected!==undefined && expected!==authenticated)throw new AppError(403,'MEETING_ACCOUNT_CHANGED');
        return authenticated;
    };
    registerMeetingNotes(app,pool,meetingActor,operation,options.daily);
    const provider=createDraftProvider(process.env,path.join(storageSettings().root,'runtime'));
    const validateOutput=registerMeetingProposals(app,pool,meetingActor,operation,options.secret,provider);
    registerLearningRecords(app,pool,meetingActor,operation,options.daily);
    registerLearningLinks(app,meetingActor,read,options.daily);
    const documentParams=params({space:uuid,id:uuid});
    app.post<{Params:{space:string;id:string};Body:Selection&{consent:true}}>('/api/v1/workspaces/:space/documents/:id/draft',
        {schema:{params:documentParams,body:params({...selectionFields,consent:{const:true}})}},async(req,reply)=>{
            const who=await meetingActor(req),gen=key(req),{space,id}=req.params,b=req.body;
            const outbound=req.headers['x-mwb-ai-outbound-consent']==='selected-paragraph-v1'&&req.headers['x-mwb-expected-actor']===who;
            if(req.headers['x-mwb-expected-actor']!==who||!b.consent||(provider.mode==='QWEN'&&!outbound))throw denyAiSource();
            noteAiRequest(req,{entry:b.kind});
            const fingerprint=payloadHash(selectionIdentity(space,id,b));
            const source=await write(who,async c=>{
                const selected=await selectedDocument(c,space,id,b,true);
                // A lost response cannot turn a transport retry into a second model request.
                if(!await noteReceipt(c,space,'document-ai/reserved/'+gen,fingerprint,{}))throw new AppError(409,'AI_REQUEST_IN_PROGRESS');
                return selected;
            });
            const summary=b.kind==='KNOWLEDGE_QA';
            const generated=await provider.generate({entry:b.kind,source:source.text,sensitivity:source.sensitivity,outboundApproved:outbound,
                instruction:summary?'从这个文档短段提炼可复核的学习要点。':'从这个文档短段拟定一条待本人确认的任务，不假设责任人和日期。',
                shape:'{"title":"候选标题","body":"候选正文"}',onSend:characters=>noteAiRequest(req,{characters}),
                fake:()=>({title:summary?'文档选段要点':'跟进文档选段',body:(summary?'要点：':'核对并处理：')+source.text}),
                decode(data){if(!data||typeof data!=='object'||Object.keys(data).sort().join(',')!=='body,title')throw invalidDraft();
                    const fields=data as Record<string,unknown>;return {title:draftText(fields.title,200),body:draftText(fields.body,4000)};}});
            const stamp={epoch:source.epoch,revision:source.revision,digest:payloadHash(generated),mode:provider.mode,synthetic:provider.isSynthetic};
            await write(who,async c=>{
                const fresh=await selectedDocument(c,space,id,b,true);
                if(fresh.epoch!==stamp.epoch||fresh.revision!==stamp.revision)throw conflict();
                if(!await noteReceipt(c,space,issuedNamespace+gen,fingerprint,stamp))throw conflict();
            });
            const token=hashToken(payloadHash([who,gen,fingerprint,stamp]),options.secret);
            return reply.header('Cache-Control','private, no-store').send({...generated,generation_id:gen,workspace_id:space,document_id:id,
                version_id:b.version_id,reference:source.ref,kind:b.kind,token,mode:stamp.mode,is_synthetic:stamp.synthetic});
        });
    app.post<{Params:{space:string;id:string};Body:ConfirmDocument}>('/api/v1/workspaces/:space/documents/:id/draft/confirm',
        {schema:{params:documentParams,body:params({...selectionFields,generation_id:uuid,token:{type:'string',pattern:'^h1:[a-f0-9]{64}$'},
            title:{type:'string',minLength:1,maxLength:200},body:{type:'string',minLength:1,maxLength:4000},confirmed:{const:true}})}},async(req,reply)=>{
            const who=await meetingActor(req),{space,id}=req.params,b=req.body;
            key(req);noteAiRequest(req,{entry:b.kind});
            if(req.headers['x-mwb-expected-actor']!==who||!b.confirmed)throw denyAiSource();
            const fingerprint=payloadHash(selectionIdentity(space,id,b)),gen=b.generation_id;
            const title=draftText(b.title,200),body=draftText(b.body,4000),confirmation=payloadHash([fingerprint,title,body]);
            const saved=await write(who,async c=>{
                const source=await selectedDocument(c,space,id,b,true);
                const receipt=async(name:string)=>(await c.query('SELECT payload_hash,response FROM app.operations WHERE workspace_id=$1 AND actor=app.actor() AND operation_id=$2',
                    [space,name+gen])).rows[0];
                const issued=await receipt(issuedNamespace),stamp=issued?.response;
                if(!stamp||issued.payload_hash!==fingerprint||stamp.epoch!==source.epoch||stamp.revision!==source.revision||
                    stamp.mode!==provider.mode||!constantEqual(b.token,hashToken(payloadHash([who,gen,fingerprint,stamp]),options.secret)))
                    throw new AppError(409,'CONFIRMATION_MISMATCH');
                const prior=await receipt(completedNamespace);
                if(prior){if(prior.payload_hash!==confirmation)throw new AppError(409,'IDEMPOTENCY_CONFLICT');return prior.response;}
                let result;
                if(b.kind==='KNOWLEDGE_QA')result=await saveDocumentLearning(c,who,space,source.ref,source.text,title,body,provider,stamp.synthetic,options.secret,validateOutput);
                else{
                    const record=await saveSimpleAction(c,who,space,'document-task/'+gen,{kind:'TASK',title,content:body,visibility:'OWNER_ONLY',
                        data:{source_text:'文档 '+id+' · v'+source.ref.source_version+' · '+source.ref.locator}},undefined,'S2');
                    result={workspace_id:space,id:record.id,kind:'TASK'};
                }
                if(!await noteReceipt(c,space,completedNamespace+gen,confirmation,result))throw conflict();
                return result;
            });
            return reply.header('Cache-Control','private, no-store').send(saved);
        });
    if(!options.daily && process.env.MWB_P05_D220_SANDBOX===offlineDeletionRoot && options.root===offlineDeletionRoot+'/document-objects'){
        registerDataExports(app,pool,meetingActor,operation,store,options.secret);
        registerDataDeletions(app,pool,meetingActor,operation,store,options.secret);
    }
    function key(req:FastifyRequest) {
        const value=operation(req);
        if(!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value))throw new AppError(400,'INVALID_IDEMPOTENCY_KEY');
        return value;
    }
    async function downloadGrant(req:FastifyRequest,user:string,id:string){
        const session=(req as FastifyRequest & {p04SessionBinding?:string}).p04SessionBinding;
        if(!session)throw notFound();
        return read(user,async c=>{
            const row=await upload(c,id);
            const member=await c.query("SELECT auth_epoch FROM app.memberships WHERE workspace_id=$1 AND user_id=app.actor() AND status='ACTIVE'",[row.workspace_id]);
            if(!row.completed||!member.rowCount)throw notFound();
            await requireActiveDocument(c,row.workspace_id,row.document_id);
            return {row,grant:{actor:user,session,epoch:Number(member.rows[0].auth_epoch),attachment:id}};
        });
    }
    const initSchema={...defs.AttachmentInit,properties:{...defs.AttachmentInit.properties,sensitivity:defs.Sensitivity}};
    app.post<{Body:Init}>('/api/v1/attachments/init',{schema:{body:initSchema}},async(req,reply)=>{
        const user=await actor(req), op=key(req), b=req.body;
        if(!Object.hasOwn(documentFormats,b.mime) || !b.filename.toLowerCase().endsWith('.'+documentFormats[b.mime]) ||
           /[\\/\x00-\x1f\x7f]/.test(b.filename))throw new AppError(422,'DOCUMENT_TYPE_MISMATCH');
        if(b.sensitivity==='S3')throw new AppError(403,'S3_REFERENCE_ONLY');
        if(Boolean(b.document_id)!==(b.base_version!==undefined))throw new AppError(400,'BASE_VERSION_REQUIRED');
        const hash=payloadHash(b);
        const result=await write(user,async c=>{
            await access(c,b.workspace_id,true);
            await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[user+':document-init:'+op]);
            const prior=await c.query('SELECT * FROM app.document_uploads WHERE owner_id=$1 AND init_key=$2',[user,op]);
            if(prior.rowCount){if(prior.rows[0].request_hash!==hash)throw new AppError(409,'IDEMPOTENCY_CONFLICT');return shape(prior.rows[0]);}
            if(b.document_id){
                const latest=await requireActiveDocument(c,b.workspace_id,b.document_id,true);
                if(latest!==b.base_version)throw conflict();
                const last=await c.query('SELECT u.sensitivity FROM app.document_versions v JOIN app.document_uploads u ON u.id=v.id WHERE v.document_id=$1 AND v.version_no=$2',[b.document_id,b.base_version]);
                if(!last.rowCount || last.rows[0].sensitivity>b.sensitivity)throw new AppError(403,'SENSITIVITY_DOWNGRADE');
            }
            const row=await c.query(`INSERT INTO app.document_uploads(id,workspace_id,owner_id,document_id,base_version,init_key,request_hash,filename,mime,size_bytes,sha256,sensitivity,source_label)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
                [randomUUID(),b.workspace_id,user,b.document_id??randomUUID(),b.base_version??0,op,hash,b.filename,b.mime,b.size_bytes,b.sha256,b.sensitivity,b.source_label?.trim()||b.filename]);
            return shape(row.rows[0]);
        });
        return reply.code(201).send(result);
    });
    app.register(async transfer=>{
        transfer.addContentTypeParser('application/octet-stream',(req,stream,done)=>done(null,stream));
        // Count mislabeled uploads in bytes until the authenticated handler rejects their media type.
        transfer.addContentTypeParser('text/plain',{parseAs:'buffer'},(_req,_bytes,done)=>done(null,null));
        transfer.put<{Params:{id:string},Body:Readable}>('/api/v1/attachments/:id/content',
            {bodyLimit:maxDocumentBytes,schema:{params:params({id:uuid})}},async(req,reply)=>{
            const user=await actor(req);
            if(req.headers['content-type']!=='application/octet-stream')throw new AppError(415,'DOCUMENT_TYPE_MISMATCH');
            const initial=await read(user,c=>upload(c,req.params.id));
            await write(user,async c=>{
                await access(c,initial.workspace_id,true);
                const row=await upload(c,initial.id,true);fresh(row);
                if(row.completed)throw new AppError(409,'UPLOAD_ALREADY_COMPLETE');
                if(row.base_version>0)await requireActiveDocument(c,row.workspace_id,row.document_id,true);
                const declared=req.headers['content-length'];
                if(declared && Number(declared)>row.size_bytes)throw new AppError(413,'DOCUMENT_TOO_LARGE');
                await store.receive(row,req.body);
            });
            return reply.code(204).send();
        });
    });
    app.post<{Body:Complete}>('/api/v1/attachments/complete',{schema:{body:defs.AttachmentComplete}},async(req,reply)=>{
        const user=await actor(req), op=key(req), b=req.body;
        const row=await read(user,c=>upload(c,b.upload_id));
        bodyMatches(row,b);fresh(row);
        if(!row.completed){
            const extracted=await extractDocument(await store.bytes(row),row.mime);
            await write(user,async c=>{
                await access(c,row.workspace_id,true);
                const current=await upload(c,row.id,true);bodyMatches(current,b);fresh(current);
                if(current.completed)return;
                await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[user+':document-complete:'+op]);
                if((await c.query('SELECT 1 FROM app.document_uploads WHERE owner_id=$1 AND finish_key=$2 AND id<>$3',[user,op,row.id])).rowCount)
                    throw new AppError(409,'IDEMPOTENCY_CONFLICT');
                if(current.base_version===0){
                    await c.query('INSERT INTO app.document_files(id,workspace_id,owner_id,latest) VALUES($1,$2,$3,1)',[row.document_id,row.workspace_id,user]);
                }else{
                    const latest=await requireActiveDocument(c,row.workspace_id,row.document_id,true);
                    if(latest!==current.base_version)throw conflict();
                    const change=await c.query('UPDATE app.document_files SET latest=latest+1 WHERE id=$1 AND workspace_id=$2 AND latest=$3',[row.document_id,row.workspace_id,current.base_version]);
                    if(change.rowCount!==1)throw conflict();
                }
                await c.query('INSERT INTO app.document_versions(id,workspace_id,document_id,owner_id,version_no,extracted) VALUES($1,$2,$3,$4,$5,$6)',
                    [row.id,row.workspace_id,row.document_id,user,current.base_version+1,JSON.stringify(extracted)]);
                await c.query('INSERT INTO app.document_outbox(version_id,workspace_id,owner_id,event) VALUES($1,$2,$3,\'DOCUMENT_VERSION_ADDED\')',[row.id,row.workspace_id,user]);
                await c.query('UPDATE app.document_uploads SET finish_key=$2,completed=true WHERE id=$1',[row.id,op]);
            });
        }
        return reply.code(202).send(completion(row.id));
    });
    const trashBody={type:'object',additionalProperties:false,required:['base_version','lifecycle_version'],properties:{
        base_version:{type:'integer',minimum:1},lifecycle_version:{type:'integer',minimum:0}}};
    app.post<{Params:{space:string;id:string};Body:{base_version:number;lifecycle_version:number}}>(
        '/api/v1/workspaces/:space/documents/:id/trash',{schema:{params:params({space:uuid,id:uuid}),body:trashBody}},
        async req=>{
            const user=await actor(req), op=key(req);
            const result=await write(user,c=>changeDocumentLifecycle(c,user,req.params.space,req.params.id,
                {action:'trash',baseVersion:req.body.base_version,revision:req.body.lifecycle_version},op));
            if(!result)throw notFound();
            return result;
        },
    );
    app.get<{Params:{space:string}}>('/api/v1/workspaces/:space/documents',{schema:{params:params({space:uuid})}},async req=>{
        const user=await actor(req);
        return read(user,async c=>{
            await access(c,req.params.space);
            return {documents:(await c.query(`
                SELECT ${metadata},${documentRevision} AS lifecycle_version
                FROM app.document_files d JOIN app.document_versions v ON v.document_id=d.id AND v.version_no=d.latest
                JOIN app.document_uploads u ON v.id=u.id
                ${documentLifecycleJoin}
                WHERE d.workspace_id=$1 AND NOT ${documentTrashed}
                ORDER BY v.created_at DESC,v.id`,[req.params.space])).rows};
        });
    });
    app.get<{Params:{space:string,id:string}}>('/api/v1/workspaces/:space/documents/:id/versions',{schema:{params:params({space:uuid,id:uuid})}},async req=>{
        const user=await actor(req);
        return read(user,async c=>{
            const rows=await c.query(`SELECT ${metadata} FROM app.document_versions v JOIN app.document_uploads u ON u.id=v.id
                JOIN app.document_files d ON (d.workspace_id,d.id,d.owner_id)=(v.workspace_id,v.document_id,v.owner_id)
                ${documentLifecycleJoin}
                WHERE v.workspace_id=$1 AND v.document_id=$2 AND NOT ${documentTrashed}
                ORDER BY version_no DESC`,[req.params.space,req.params.id]);
            if(!rows.rowCount)throw notFound();
            return {versions:rows.rows};
        });
    });
    app.get<{Params:{space:string,id:string,version:string},Querystring:{current_only?:'true'|'false'}}>('/api/v1/workspaces/:space/documents/:id/versions/:version',
        {schema:{params:params({space:uuid,id:uuid,version:uuid}),querystring:{type:'object',properties:{current_only:{type:'string',enum:['true','false']}},additionalProperties:false}}},async(req,reply)=>{
            reply.header('Cache-Control','private, no-store');
            const user=await actor(req);
            return read(user,async c=>{
                const result=await c.query(`SELECT ${metadata},v.extracted - 'isolation' AS extracted,u.sha256 FROM app.document_versions v JOIN app.document_uploads u ON u.id=v.id
                    JOIN app.document_files d ON (d.workspace_id,d.id,d.owner_id)=(v.workspace_id,v.document_id,v.owner_id)
                    ${documentLifecycleJoin}
                    WHERE v.workspace_id=$1 AND v.document_id=$2 AND v.id=$3 AND NOT ${documentTrashed}
                    AND (NOT $4::boolean OR d.latest=v.version_no)`,[req.params.space,req.params.id,req.params.version,req.query.current_only==='true']);
                if(!result.rowCount)throw notFound();return result.rows[0];
            });
        });
    app.get<{Params:{id:string}}>('/api/v1/attachments/:id/download',{schema:{params:params({id:uuid})}},async req=>{
        const user=await actor(req), {row,grant}=await downloadGrant(req,user,req.params.id);
        const expires=String(Math.floor(Date.now()/1000)+downloadTtlSeconds);
        return {id:row.id,workspace_id:row.workspace_id,row_version:row.base_version+1,projection_schema:'attachment-download.v1',
            data:{url:`/api/v1/attachments/${row.id}/content?expires=${expires}&signature=${signDownload(options.secret,grant,expires)}`,expires_at:new Date(+expires*1000).toISOString()}};
    });
    app.get<{Params:{id:string},Querystring:{expires:string,signature:string}}>('/api/v1/attachments/:id/content',
        {schema:{params:params({id:uuid}),querystring:params({expires:{type:'string',pattern:'^[0-9]{10}$'},signature:{type:'string',pattern:'^[0-9a-f]{64}$'}})}},async(req,reply)=>{
            const user=await actor(req), {expires,signature:mac}=req.query;
            const {row,grant}=await downloadGrant(req,user,req.params.id);
            if(!validDownload(options.secret,grant,expires,mac,Math.floor(Date.now()/1000)))throw notFound();
            const bytes=await store.bytes(row);
            const current=await downloadGrant(req,user,row.id);
            if(!validDownload(options.secret,current.grant,expires,mac,Math.floor(Date.now()/1000)))throw notFound();
            return reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff')
                .header('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(row.filename).replace(/'/g,'%27'))
                .type('application/octet-stream').send(bytes);
        });
}
