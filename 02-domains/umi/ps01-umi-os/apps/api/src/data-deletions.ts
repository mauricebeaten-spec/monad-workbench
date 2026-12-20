import {createHash, createHmac} from 'node:crypto';
import type {FastifyInstance, FastifyReply, FastifyRequest} from 'fastify';
import type pg from 'pg';
import {transaction} from '../../../packages/domain/database.ts';
import {verifyDeletionDirectory} from '../../../packages/domain/document-cleanup.ts';
import {pgReadOnly} from '../../../packages/domain/pg-admission.ts';
import {AppError} from '../../../packages/domain/security.ts';

const kinds = ['DOCUMENT', 'MEETING', 'LEARNING', 'EXPERIMENT', 'REVIEW'] as const;
type Kind = typeof kinds[number];
type Preview = {workspace_id:string; object_kind:Kind; object_id:string; base_version:number};
type Confirm = {base_version:number; confirmation_token:string; confirmed:true};
type Id = {id:string};
type Receipt = Preview & Id & {status:'PREVIEW'|'CLEANUP_PENDING'|'DELETED'; impact:Record<string,number>;
    expires_at:Date; confirmed_at:Date|null; completed_at:Date|null};
type Work = {object_id:string; size_bytes:number|null; sha256:string|null};
type Store = {removeDeletedObject(id:string,expected?:{size_bytes:number; sha256:string}):Promise<void>};
const uuid = {type:'string', format:'uuid'};
const base = {type:'integer', minimum:1, maximum:2147483647};
const exact = (properties:Record<string,object>) => ({type:'object', additionalProperties:false, properties, required:Object.keys(properties)});
const params = exact({id:uuid});
const previewBody = exact({workspace_id:uuid, object_kind:{type:'string', enum:kinds}, object_id:uuid, base_version:base});
const confirmBody = exact({base_version:base, confirmation_token:{type:'string', pattern:'^[0-9a-f]{64}$'}, confirmed:{type:'boolean',const:true}});
const protectedData = ['CONFIRMED_TASKS','INDEPENDENT_RECORDS','ABILITY_TRANSITIONS'];
const digest = (token:string) => createHash('sha256').update(token).digest('hex');
// The isolated P05 fixture pins this instance in addition to the pool's native physical-admission gate.
const fixtureInstance='f7fa9e7e-2b73-464a-981e-985c6aa4c3ed';
async function verifyDeletionDatabase(c:pg.PoolClient) {
    const denied=()=>new AppError(503,'DATA_DELETION_SANDBOX_REQUIRED');
    try {
        const {rows}=await c.query<{approved:boolean}>(`SELECT current_database()='mwb_e2e' AND
            inet_server_addr()='127.0.0.1'::inet AND inet_server_port()=55455 AND count(*)=1 AND
            bool_and(instance_id=$1::uuid AND purpose='automation') AS approved FROM public.mwb_instance`,[fixtureInstance]);
        if(rows[0]?.approved!==true)throw denied();
    } catch(error) {
        if(['42P01','42703','42501'].includes((error as {code?:string}).code??''))throw denied();
        throw error;
    }
}
function headers(reply:FastifyReply) {
    reply.header('Cache-Control','private, no-store').header('Vary','Cookie, Authorization').header('Referrer-Policy','no-referrer');
}
async function metadata(c:pg.PoolClient,id:string):Promise<Receipt> {
    const {rows} = await c.query<Receipt>(`SELECT id,workspace_id,object_kind,object_id,base_version,impact,status,expires_at,confirmed_at,completed_at
        FROM app.data_deletions WHERE id=$1 AND owner_id=app.actor() AND app.member(workspace_id)`,[id]);
    if (!rows[0]) throw new AppError(404,'NOT_FOUND');
    return rows[0];
}
function response(r:Receipt,token?:string) {
    return {id:r.id, workspace_id:r.workspace_id, row_version:r.status==='PREVIEW'?1:r.status==='CLEANUP_PENDING'?2:3,
        projection_schema:'data-deletion.v1', data:{object_kind:r.object_kind, object_id:r.object_id, base_version:r.base_version,
            status:r.status, impact:r.impact, preserved:protectedData, expires_at:r.expires_at, confirmed_at:r.confirmed_at,
            completed_at:r.completed_at, ...(r.status==='PREVIEW' && token?{confirmation_token:token}:{})}};
}
function mapped(error:unknown):never {
    const e = error as {code?:string; message?:string};
    const statuses:Record<string,number> = {PD400:400,PD403:403,PD404:404,PD409:409,PD410:410};
    if (e.code && statuses[e.code] && e.message && /^[A-Z_]{3,42}$/.test(e.message))
        throw new AppError(statuses[e.code],e.message);
    throw error;
}

export function registerDataDeletions(app:FastifyInstance,pool:pg.Pool,actor:(r:FastifyRequest)=>Promise<string>,
    operation:(r:FastifyRequest)=>string,store:Store,secret:string) {
    function key(req:FastifyRequest) {
        const value=operation(req);
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw new AppError(400,'INVALID_IDEMPOTENCY_KEY');
        return value.toLowerCase();
    }
    const get = (user:string,id:string) => pgReadOnly(()=>transaction(pool,user,c=>metadata(c,id)));
    app.post<{Body:Preview}>('/api/v1/deletions/preview',{schema:{body:previewBody}},async(req,reply)=>{
        headers(reply);
        const user=await actor(req), op=key(req), b=req.body;
        await verifyDeletionDirectory(process.env.MWB_P05_LOCAL_ROOT);
        // The unique actor/key identifies exactly one immutable preview, including its captured epoch, expiry and impact.
        const token=createHmac('sha256',secret).update(JSON.stringify(['source-deletion.v1',user,op,b.workspace_id.toLowerCase(),
            b.object_kind,b.object_id.toLowerCase(),b.base_version])).digest('hex');
        const saved = await transaction(pool,user,async c=>{
            await verifyDeletionDatabase(c);
            const r=await c.query<Id>('SELECT app.prepare_data_deletion($1,$2,$3,$4,$5,$6) id',
                [b.workspace_id,b.object_kind,b.object_id,b.base_version,op,digest(token)]);
            return metadata(c,r.rows[0].id);
        }).catch(mapped);
        return response(saved,token);
    });
    app.post<{Params:Id;Body:Confirm}>('/api/v1/deletions/:id/confirm',{schema:{params,body:confirmBody}},async(req,reply)=>{
        headers(reply);
        const user=await actor(req), id=req.params.id, op=key(req), b=req.body;
        await verifyDeletionDirectory(process.env.MWB_P05_LOCAL_ROOT);
        const receipt=await transaction(pool,user,async c=>{
            await verifyDeletionDatabase(c);
            await c.query('SELECT app.confirm_data_deletion($1,$2,$3,$4,$5)',[id,b.base_version,op,digest(b.confirmation_token),b.confirmed]);
            return metadata(c,id);
        }).catch(mapped);
        if (receipt.status==='DELETED') return response(receipt);
        let cleaned:boolean;
        do {
            cleaned=await transaction(pool,user,async c=>{
                await verifyDeletionDatabase(c);
                const {rows}=await c.query<Work>('SELECT * FROM app.next_data_deletion_file($1)',[id]);
                const file=rows[0];
                if (!file) return false;
                try {
                    await store.removeDeletedObject(file.object_id,file.size_bytes!==null && file.sha256!==null
                        ?{size_bytes:file.size_bytes,sha256:file.sha256}:undefined);
                } catch {
                    // No acknowledgement was written. The same confirmed request retries this exact ID.
                    return false;
                }
                await c.query('SELECT app.finish_data_deletion_file($1,$2)',[id,file.object_id]);
                return true;
            }).catch(mapped);
        } while (cleaned);
        return response(await get(user,id));
    });
    app.get<{Params:Id}>('/api/v1/deletions/:id',{schema:{params}},async(req,reply)=>{
        headers(reply);
        return response(await get(await actor(req),req.params.id));
    });
}
