import type {FastifyInstance,FastifyRequest} from 'fastify';
import type pg from 'pg';
import {transaction} from '../../../packages/domain/database';
import {AppError,payloadHash} from '../../../packages/domain/security';
import {revokeDevice} from '../../../packages/domain/sync';

const uuid={type:'string',format:'uuid'};
const spaceParams={type:'object',required:['space'],additionalProperties:false,properties:{space:uuid}};
const deviceParams={...spaceParams,required:['space','id'],properties:{space:uuid,id:uuid}};
const versionBody={type:'object',additionalProperties:false,required:['base_version'],
    properties:{base_version:{type:'integer',minimum:1,maximum:2147483647}}};

async function ensureOwner(c:pg.PoolClient,space:string) {
    const {rows:[{allowed}]}=await c.query('SELECT app.space_owner($1) AS allowed',[space]);
    if(!allowed)throw new AppError(403,'FORBIDDEN');
}

async function retireMember(c:pg.PoolClient,space:string,person:string,baseVersion:number|undefined,selfLeave:boolean) {
    const {rows:[{decision}]}=await c.query('SELECT app.retire_permission_membership($1,$2,$3,$4) AS decision',
        [space,person,baseVersion??null,selfLeave]);
    if(decision!=='REVOKED'){
        const status=decision==='FORBIDDEN'?403:decision==='VERSION_CONFLICT'?409:404;
        throw new AppError(status,decision);
    }
    return {status:'REVOKED',offline_cleanup:'ON_RECONNECT',original_responsible_user_id:person,
        responsibility_fallback:'OWNER_REVIEW_REQUIRED'};
}

export function revokeWorkspaceMember(c:pg.PoolClient,space:string,person:string,baseVersion?:number) {
    return retireMember(c,space,person,baseVersion,false);
}

async function withPermissionReceipt<T>(c:pg.PoolClient,actor:string,key:string,request:object,apply:()=>Promise<T>):Promise<T> {
    const digest=payloadHash(request);
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor+key]);
    const {rows:[prior]}=await c.query('SELECT payload_hash,response FROM authn.receipts WHERE actor=$1 AND key=$2',[actor,key]);
    if(prior){
        if(prior.payload_hash!==digest)throw new AppError(409,'IDEMPOTENCY_CONFLICT');
        return prior.response;
    }
    const result=await apply();
    await c.query('INSERT INTO authn.receipts(actor,key,payload_hash,response) VALUES($1,$2,$3,$4)',
        [actor,key,digest,JSON.stringify(result)]);
    return result;
}

export function registerPermissionLifecycle(app:FastifyInstance,pool:pg.Pool,
    actor:(req:FastifyRequest)=>Promise<string>,operation:(req:FastifyRequest)=>string,sessionBinding:(id:string)=>string) {
    type Space={space:string};
    type Device={space:string;id:string};
    type Version={base_version:number};

    app.post<{Params:Space;Body:Version}>('/api/v1/workspaces/:space/members/self/leave',
        {schema:{params:spaceParams,body:versionBody}},async req=>{
            const person=await actor(req),key=operation(req),{space}=req.params,version=req.body.base_version;
            return transaction(pool,person,c=>withPermissionReceipt(c,person,key,{action:'LEAVE',space,version},
                ()=>retireMember(c,space,person,version,true)));
        });
    app.get<{Params:Space}>('/api/v1/workspaces/:space/permission-audit',{schema:{params:spaceParams}},async req=>{
        const person=await actor(req),{space}=req.params;
        return transaction(pool,person,async c=>{
            await ensureOwner(c,space);
            const rows=await c.query('SELECT id,workspace_id,actor_id,target_user_id,target_device_id,action,created_at '+
                'FROM app.permission_audit WHERE workspace_id=$1 ORDER BY id DESC LIMIT 200',[space]);
            return rows.rows;
        });
    });
    app.get<{Params:Space}>('/api/v1/workspaces/:space/member-devices',{schema:{params:spaceParams}},async req=>{
        const person=await actor(req),{space}=req.params;
        return transaction(pool,person,async c=>{
            await ensureOwner(c,space);
            return (await c.query('SELECT id,user_id,platform,status,base_version,offline_cleanup FROM app.permission_member_devices($1)',[space])).rows;
        });
    });
    app.post<{Params:Device;Body:Version}>('/api/v1/workspaces/:space/member-devices/:id/revoke',
        {schema:{params:deviceParams,body:versionBody}},async req=>{
            const person=await actor(req),key=operation(req),{space,id}=req.params,version=req.body.base_version;
            return transaction(pool,person,async c=>{
                await ensureOwner(c,space);
                return withPermissionReceipt(c,person,key,{action:'REVOKE_MEMBER_DEVICE',space,id,version},
                    ()=>revokeDevice(c,id,sessionBinding,space,version));
            });
        });
}
