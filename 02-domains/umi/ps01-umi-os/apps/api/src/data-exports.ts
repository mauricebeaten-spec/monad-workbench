import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {createRequire} from 'node:module';
import type {FastifyInstance, FastifyReply, FastifyRequest} from 'fastify';
import type pg from 'pg';
import {transaction} from '../../../packages/domain/database.ts';
import {pgReadOnly} from '../../../packages/domain/pg-admission.ts';
import type {DocumentStore} from '../../../packages/domain/document-store.ts';
import {AppError,payloadHash} from '../../../packages/domain/security.ts';
import {archiveLimit,encryptedArchive,maximumSensitivity,tooLarge,type Entry,type Item,type Scope,type Sensitivity} from './data-export-format.ts';
import {candidates,epochs,exportContext,identity,loadItem,sameCandidate,sourceMissing,type Candidate,type Loaded} from './data-export-sources.ts';

type Status='QUEUED'|'RUNNING'|'COMPLETED'|'FAILED'|'BLOCKED';
type Job={id:string;owner_id:string;instance_id:string;workspace_ids:string[];formats:Scope['formats'];include_attachments:boolean;
    member_epochs:Record<string,number>;request_hash:string;status:Status;row_version:number;items:number;skipped:number;
    sensitivity:Sensitivity;created_at:Date;expires_at:Date;finished_at:Date|null;failure_code:string|null;failure_stage:string|null};
type Proof={candidate:Candidate;stamp:string};
type Bundle={ciphertext:Buffer;proofs:Proof[];expires:number};
const defs=createRequire(import.meta.url)('../../../contracts/domain.schema.json').$defs;
const uuid={type:'string',format:'uuid'},params={type:'object',additionalProperties:false,required:['id'],properties:{id:uuid}};
const linkQuery={type:'object',additionalProperties:false,required:['expires','signature'],
    properties:{expires:{type:'string',pattern:'^[0-9]{10}$'},signature:{type:'string',pattern:'^[a-f0-9]{64}$'}}};
const keyPattern=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const notFound=()=>new AppError(404,'NOT_FOUND');
const changed=()=>new AppError(409,'SOURCE_CHANGED');
const stale=()=>new AppError(410,'EXPORT_UNAVAILABLE');
const headers=(reply:FastifyReply)=>reply.header('Cache-Control','private, no-store').header('Vary','Cookie, Authorization')
    .header('Referrer-Policy','no-referrer').header('X-Content-Type-Options','nosniff');
function keyHeader(req:FastifyRequest,name:string,size:number) {
    const value=req.headers[name];
    delete req.headers[name];
    const raw=req.raw.rawHeaders;
    for(let i=0;i<raw.length;i+=2) if(raw[i].toLowerCase()===name)raw[i+1]='';
    if(typeof value!=='string'||!/^[A-Za-z0-9_-]+$/.test(value)||value.length!==Math.ceil(size*4/3))
        throw new AppError(400,'INVALID_EXPORT_KEY');
    const bytes=Buffer.from(value,'base64url');
    if(bytes.length!==size||bytes.toString('base64url')!==value){bytes.fill(0);throw new AppError(400,'INVALID_EXPORT_KEY');}
    return bytes;
}
function strictQuery(req:FastifyRequest,allowed:string[]) {
    const query=new URL(req.url,'http://localhost').searchParams;
    for(const key of query.keys())if(!allowed.includes(key)||query.getAll(key).length!==1)throw new AppError(400,'INVALID_REQUEST');
}
const jobScope=(job:Job):Scope=>({workspace_ids:job.workspace_ids,formats:job.formats,include_attachments:job.include_attachments,confirmed:true});
const jobResult=(j:Job,status:Status=j.status)=>({job_id:j.id,status,is_synthetic:true});
const fields='id,owner_id,instance_id,workspace_ids,member_epochs,request_hash,formats,include_attachments,status,row_version,'+
    'items,skipped,sensitivity,created_at,expires_at,finished_at,failure_code,failure_stage';
async function getJob(c:pg.PoolClient,id:string) {
    const j=(await c.query<Job>('SELECT '+fields+' FROM app.data_exports WHERE id=$1 AND owner_id=app.actor()',[id])).rows[0];
    if(!j)throw notFound();
    return j;
}
async function checkEpochs(c:pg.PoolClient,job:Job) {
    if(payloadHash(await epochs(c,job.workspace_ids))!==payloadHash(job.member_epochs))throw new AppError(403,'EXPORT_SCOPE_CHANGED');
}
function failureCode(error:unknown) {
    if(error instanceof AppError&&/^[A-Z0-9_]{2,80}$/.test(error.code))return error.code;
    const e=error as {code?:unknown;severity?:unknown;message?:unknown};
    if(e&&['ERROR','FATAL','PANIC'].includes(String(e.severity))&&/^[0-9A-Z]{5}$/.test(String(e.code)))return 'EXPORT_DB_'+e.code;
    if(e&&['EACCES','ELOOP','ENOENT','EPERM','EIO'].includes(String(e.code)))return 'EXPORT_FILE_'+e.code;
    if(e&&['PG_WRITER_BUSY','PG_LEASE_CLIENT_BUSY','READ_ONLY_CONTEXT_CANNOT_WRITE','PG_CONNECTION_WITHOUT_ADMISSION',
        'PG_EMBEDDED_TRANSACTION_CONTROL','PG_EXPLICIT_TRANSACTION_REQUIRED'].includes(String(e.message)))return 'EXPORT_'+e.message;
    return error instanceof TypeError?'EXPORT_INVALID_DATA':'EXPORT_INTERNAL_ERROR';
}
function sameOrigin(req:FastifyRequest) {
    let origin:URL;
    try {origin=new URL(String(req.headers.origin));}catch{throw new AppError(403,'ORIGIN_REJECTED');}
    if(origin.origin!==req.headers.origin||origin.host.toLowerCase()!==req.headers.host?.toLowerCase()||
        !['http:','https:'].includes(origin.protocol)||req.headers['sec-fetch-site']==='cross-site')
        throw new AppError(403,'ORIGIN_REJECTED');
}

export function registerDataExports(app:FastifyInstance,pool:pg.Pool,actor:(req:FastifyRequest)=>Promise<string>,
    operation:(req:FastifyRequest)=>string,store:Pick<DocumentStore,'bytes'>,secret:string) {
    const instance=randomUUID(), bundles=new Map<string,Bundle>(), tasks=new Set<Promise<void>>(), running=new Set<string>();
    let active=0,closing=false;
    const read=<T>(user:string,fn:(c:pg.PoolClient)=>Promise<T>)=>pgReadOnly(()=>transaction(pool,user,async c=>{
        await exportContext(c);return fn(c);
    }));
    const write=<T>(user:string,fn:(c:pg.PoolClient)=>Promise<T>)=>transaction(pool,user,fn);
    const signature=(user:string,id:string,expires:string)=>createHmac('sha256',secret)
        .update(JSON.stringify(['export-download',instance,user,id,expires])).digest('hex');
    function forget(id:string) {const b=bundles.get(id);if(b){bundles.delete(id);b.ciphertext.fill(0);}}
    function expire() {for(const [id,b] of bundles)if(b.expires<=Date.now())forget(id);}
    // Do not keep sensitive buffers alive merely because the owner never polls again.
    const timer=setInterval(expire,30_000);timer.unref();
    app.addHook('onClose',async()=>{closing=true;clearInterval(timer);await Promise.allSettled([...tasks]);for(const id of bundles.keys())forget(id);});
    function effective(job:Job):Status {
        if(job.instance_id!==instance&&['QUEUED','RUNNING'].includes(job.status))return 'FAILED';
        if(job.status==='COMPLETED'&&!bundles.has(job.id)&&running.has(job.id))return 'RUNNING';
        if(job.status==='COMPLETED'&&(!bundles.has(job.id)||job.expires_at.getTime()<=Date.now()))return 'BLOCKED';
        return job.status;
    }
    async function lockScope(c:pg.PoolClient,job:Job) {
        await checkEpochs(c,job);
        // Acquire in the same order for all jobs. Mutations of any projected
        // source, including indirect evidence, hold the shared side until commit.
        for(const space of [...job.workspace_ids].sort())await c.query('SELECT pg_advisory_xact_lock(app.export_scope_key($1))',[space]);
        await checkEpochs(c,job);
    }
    async function verify(c:pg.PoolClient,job:Job,proofs:Proof[],visit:(entry:Loaded)=>Promise<void>) {
        const current=new Map((await candidates(c,jobScope(job))).map(x=>[identity(x),x]));
        const accepted:Proof[]=[];
        for(const proof of proofs){
            if(!sameCandidate(proof.candidate,current.get(identity(proof.candidate))))continue;
            try{
                const entry=await loadItem(c,proof.candidate,job.include_attachments);
                if(entry.stamp!==proof.stamp)continue;
                await visit(entry);accepted.push(proof);
            }catch(e){if(!sourceMissing(e))throw e;}
        }
        return accepted;
    }
    async function collect(job:Job,initial:Candidate[]) {
        const current=await read(job.owner_id,async c=>{
            await checkEpochs(c,job);return new Map((await candidates(c,jobScope(job))).map(x=>[identity(x),x]));
        });
        const result:Proof[]=[];
        let size=0;
        for(const candidate of initial){
            if(!sameCandidate(candidate,current.get(identity(candidate))))continue;
            try{
                const loaded=await read(job.owner_id,async c=>{
                    await checkEpochs(c,job);return loadItem(c,candidate,job.include_attachments);
                });
                size+=loaded.size;if(size>archiveLimit)throw tooLarge();
                result.push({candidate,stamp:loaded.stamp});
            }catch(e){if(!sourceMissing(e))throw e;}
        }
        return result;
    }
    async function execute(job:Job,initial:Candidate[],key:Buffer,salt:Buffer) {
        let packed:Buffer|undefined;
        let stage='START';
        try{
            await write(job.owner_id,c=>c.query("UPDATE app.data_exports SET status='RUNNING',row_version=row_version+1 "+
                "WHERE id=$1 AND owner_id=app.actor() AND status='QUEUED'",[job.id]));
            stage='COLLECT';
            const prepared=await collect(job,initial),scope=jobScope(job);
            const proofs=await write(job.owner_id,async c=>{
                stage='VERIFY';
                await exportContext(c);await lockScope(c,job);
                const current=await getJob(c,job.id);
                if(closing||current.status!=='RUNNING'||current.expires_at.getTime()<=Date.now())throw stale();
                const files:Entry[]=[],items:Item[]=[];
                try{
                    const accepted=await verify(c,job,prepared,async entry=>{
                        const ownFiles:Entry[]=[];
                        try{
                            stage='ORIGINALS';
                            for(const meta of entry.originals)ownFiles.push({path:meta.path,bytes:await store.bytes(meta),sensitivity:meta.sensitivity});
                            files.push(...ownFiles);items.push(entry.item);
                            stage='VERIFY';
                        }catch(e){for(const file of ownFiles)file.bytes.fill(0);throw e;}
                    });
                    const skipped=initial.length-items.length;
                    stage='ENCRYPT';
                    packed=encryptedArchive({id:job.id,scope,items,originals:files,skipped,key,salt,created_at:job.created_at.toISOString()});
                    expire();
                    if([...bundles.values()].reduce((n,x)=>n+x.ciphertext.length,packed.length)>3*archiveLimit)throw tooLarge();
                    stage='PUBLISH';
                    const ack=await c.query("UPDATE app.data_exports SET status='COMPLETED',items=$2,skipped=$3,sensitivity=$4,"+
                        "row_version=row_version+1,finished_at=clock_timestamp() WHERE id=$1 AND owner_id=app.actor() AND status='RUNNING' "+
                        'AND row_version=$5 AND expires_at>clock_timestamp() RETURNING id',
                        [job.id,items.length,skipped,maximumSensitivity(items.map(i=>i.sensitivity)),current.row_version]);
                    if(!ack.rowCount)throw stale();
                    if(skipped)await c.query(`DELETE FROM app.data_export_inputs i WHERE i.export_id=$1 AND i.owner_id=app.actor()
                        AND NOT EXISTS (SELECT FROM jsonb_to_recordset($2::jsonb) x(workspace_id uuid,kind text,id uuid)
                        WHERE (x.workspace_id,x.kind,x.id)=(i.workspace_id,i.object_kind,i.object_id))`,
                        [job.id,JSON.stringify(items.map(({workspace_id,kind,id})=>({workspace_id,kind,id})))]);
                    return accepted;
                }finally{for(const f of files)f.bytes.fill(0);}
            });
            bundles.set(job.id,{ciphertext:packed!,proofs,expires:job.expires_at.getTime()});
            packed=undefined;
        }catch(error){
            const code=failureCode(error);
            app.log.warn({code,stage},'export job ended');
            await write(job.owner_id,c=>c.query("UPDATE app.data_exports SET status=$2,failure_code=$3,failure_stage=$4,row_version=row_version+1,"+
                "finished_at=clock_timestamp() WHERE id=$1 AND owner_id=app.actor() AND status IN ('QUEUED','RUNNING')",
                [job.id,error instanceof AppError&&error.status===403?'BLOCKED':'FAILED',code,stage]));
        }finally{packed?.fill(0);key.fill(0);salt.fill(0);}
    }
    app.post<{Body:Scope}>('/api/v1/exports',{schema:{body:defs.ExportRequest}},async(req,reply)=>{
        headers(reply);strictQuery(req,[]);sameOrigin(req);
        const user=await actor(req),op=operation(req);
        if(!keyPattern.test(op))throw new AppError(400,'INVALID_IDEMPOTENCY_KEY');
        const key=keyHeader(req,'x-mwb-export-key',32);
        let salt:Buffer|undefined,reserved=false,dispatched=false;
        try{
            salt=keyHeader(req,'x-mwb-export-salt',16);
            const scope:Scope={...req.body,workspace_ids:req.body.workspace_ids.map(id=>id.toLowerCase()).sort(),
                formats:[...req.body.formats].sort()};
            if(new Set(scope.workspace_ids).size!==scope.workspace_ids.length)throw new AppError(400,'INVALID_REQUEST');
            const fingerprint=payloadHash({scope,wrapping:createHmac('sha256',secret).update(key).update(salt).digest('hex')});
            const result=await write(user,async c=>{
                await exportContext(c);
                const memberEpochs=await epochs(c,scope.workspace_ids,true);
                await c.query("SELECT pg_advisory_xact_lock(hashtextextended(app.actor()||':export:'||$1::text,0))",[op]);
                const previous=(await c.query<Job>('SELECT '+fields+' FROM app.data_exports WHERE owner_id=app.actor() AND operation_key=$1',[op])).rows[0];
                if(previous){
                    if(previous.request_hash!==fingerprint)throw new AppError(409,'IDEMPOTENCY_CONFLICT');
                    await checkEpochs(c,previous);return {job:previous,initial:null};
                }
                if(closing||active>=2)throw new AppError(429,'EXPORT_BUSY');
                active++;reserved=true;
                const initial=await candidates(c,scope),id=randomUUID();
                const job=(await c.query<Job>(`INSERT INTO app.data_exports(id,owner_id,operation_key,request_hash,instance_id,
                    workspace_ids,member_epochs,formats,include_attachments) VALUES($1,app.actor(),$2,$3,$4,$5,$6::jsonb,$7,$8)
                    RETURNING ${fields}`,[id,op,fingerprint,instance,scope.workspace_ids,memberEpochs,scope.formats,scope.include_attachments])).rows[0];
                if(initial.length)await c.query(`INSERT INTO app.data_export_inputs(export_id,owner_id,workspace_id,object_kind,object_id)
                    SELECT $1,app.actor(),workspace_id,kind,id FROM jsonb_to_recordset($2::jsonb) x(workspace_id uuid,kind text,id uuid)`,
                    [id,JSON.stringify(initial.map(({workspace_id,kind,id})=>({workspace_id,kind,id})))]);
                return {job,initial};
            });
            if(result.initial){
                const initial=result.initial,bytes=salt;
                running.add(result.job.id);
                const task=new Promise<void>(resolve=>setImmediate(resolve)).then(()=>execute(result.job,initial,key,bytes))
                    .catch(()=>{app.log.error({code:'EXPORT_AUDIT_UNAVAILABLE'},'export audit update failed');})
                    .finally(()=>{active--;running.delete(result.job.id);tasks.delete(task);});
                tasks.add(task);dispatched=true;
            }
            return reply.code(202).send(jobResult(result.job,effective(result.job)));
        }finally{if(!dispatched){key.fill(0);salt?.fill(0);if(reserved)active--;}}
    });
    app.get<{Params:{id:string}}>('/api/v1/exports/:id',{schema:{params}},async(req,reply)=>{
        headers(reply);strictQuery(req,[]);expire();
        const user=await actor(req);
        const job=await read(user,async c=>{const j=await getJob(c,req.params.id);await checkEpochs(c,j);return j;});
        const status=effective(job);
        if(job.status==='BLOCKED')forget(job.id);
        const expires=String(Math.min(Math.floor(job.expires_at.getTime()/1000),Math.floor(Date.now()/1000)+60));
        return {id:job.id,workspace_id:job.workspace_ids[0],row_version:job.row_version,projection_schema:'data-export.v1',
            data:{status,items:job.items,skipped:job.skipped,sensitivity:job.sensitivity,workspace_ids:job.workspace_ids,
                formats:job.formats,include_attachments:job.include_attachments,expires_at:job.expires_at.toISOString(),
                created_at:job.created_at.toISOString(),finished_at:job.finished_at?.toISOString()??null,
                ...(job.failure_code?{failure_code:job.failure_code,failure_stage:job.failure_stage}:{}),
                ...(status==='COMPLETED'?{download_url:'/api/v1/exports/'+job.id+'/download?expires='+expires+
                    '&signature='+signature(user,job.id,expires)}:{})}};
    });
    app.get<{Params:{id:string};Querystring:{expires:string;signature:string}}>('/api/v1/exports/:id/download',
        {schema:{params,querystring:linkQuery}},async(req,reply)=>{
            headers(reply);strictQuery(req,['expires','signature']);expire();
            const user=await actor(req),id=req.params.id,{expires,signature:mac}=req.query;
            const remaining=Number(expires)-Math.floor(Date.now()/1000);
            if(remaining<=0||remaining>60||!timingSafeEqual(Buffer.from(mac),Buffer.from(signature(user,id,expires))))throw notFound();
            const bytes=await read(user,async c=>{
                const job=await getJob(c,id);
                await lockScope(c,job);
                const status=(await getJob(c,id)).status,bundle=bundles.get(id);
                if(status==='BLOCKED'){forget(id);throw changed();}
                if(status!=='COMPLETED'||!bundle||job.expires_at.getTime()<=Date.now())throw stale();
                const valid=await verify(c,job,bundle.proofs,async entry=>{
                    for(const original of entry.originals){const bytes=await store.bytes(original);bytes.fill(0);}
                });
                if(valid.length!==bundle.proofs.length){forget(id);throw changed();}
                if(bundles.get(id)!==bundle||Number(expires)*1000<=Date.now())throw stale();
                return Buffer.from(bundle.ciphertext);
            });
            return reply.header('Content-Disposition','attachment; filename="workbench-'+id+'.mwbexp"')
                .type('application/octet-stream').send(bytes);
        });
}
