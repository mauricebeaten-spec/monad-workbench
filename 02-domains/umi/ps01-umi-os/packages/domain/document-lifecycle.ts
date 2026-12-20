import type pg from 'pg';
import {AppError,payloadHash} from './security';

const namespace='document-lifecycle/v1/';
const responseKind='DOCUMENT_LIFECYCLE_V1';

// Document versions are immutable. The workspace-scoped operation receipt is
// also the lifecycle event. Every new event is serialized on the document row.
export const documentLifecycleJoin=`LEFT JOIN LATERAL (
    SELECT o.response,o.created_at
    FROM app.operations o
    WHERE o.actor=d.owner_id AND o.workspace_id=d.workspace_id
        AND o.operation_id LIKE '${namespace}' || d.id::text || '/%'
        AND o.response->>'kind'='${responseKind}'
    ORDER BY (o.response->>'revision')::integer DESC
    LIMIT 1
) lifecycle ON true`;

export const documentTrashed="COALESCE((lifecycle.response->>'trashed')::boolean,false)";
export const documentRevision="COALESCE((lifecycle.response->>'revision')::integer,0)";

async function current(c:pg.PoolClient,space:string,id:string){
    return (await c.query<{latest:number;revision:number;trashed:boolean}>(`
        SELECT d.latest,${documentRevision} AS revision,${documentTrashed} AS trashed
        FROM app.document_files d ${documentLifecycleJoin}
        WHERE d.workspace_id=$1 AND d.id=$2 AND d.owner_id=app.actor()
    `,[space,id])).rows[0];
}

export async function requireActiveDocument(c:pg.PoolClient,space:string,id:string,lock=false){
    if(lock){
        const target=await c.query(
            'SELECT id FROM app.document_files WHERE workspace_id=$1 AND id=$2 AND owner_id=app.actor() FOR UPDATE',
            [space,id],
        );
        if(!target.rowCount)throw new AppError(404,'NOT_FOUND');
    }
    const row=await current(c,space,id);
    if(!row||row.trashed)throw new AppError(404,'NOT_FOUND');
    return row.latest;
}

export async function confirmTrashDocument(c:pg.PoolClient,space:string,id:string,
    version:number,revision:number,epoch:number,preview:string,session:string){
    if(!(await c.query('SELECT app.document_lock_member($1) ok',[space])).rows[0].ok)return undefined;
    const target=await c.query(
        'SELECT id FROM app.document_files WHERE workspace_id=$1 AND id=$2 AND owner_id=app.actor() FOR UPDATE',
        [space,id],
    );
    if(!target.rowCount)return undefined;
    const row=await current(c,space,id);
    const membership=await c.query('SELECT auth_epoch FROM app.memberships WHERE workspace_id=$1 AND user_id=app.actor() AND status=\'ACTIVE\'',[space]);
    if(!row?.trashed||row.latest!==version||row.revision!==revision||membership.rows[0]?.auth_epoch!==epoch)
        return undefined;

    // The recovery predicate derives the same key from the confirmed trash
    // preview and document ID. Only the existing DOCUMENT source path is called.
    const key=(await c.query<{key:string}>(`SELECT substring(encode(sha256(convert_to(
        'trash-document/v1/'||$1::uuid::text||'/'||$2::uuid::text,'UTF8')),'hex'),1,32)::uuid AS key`,
        [preview,id])).rows[0].key;
    const digest=payloadHash([key,space,version,revision,session]);
    const receipt=(await c.query<{id:string}>(
        "SELECT app.prepare_data_deletion($1,'DOCUMENT',$2,$3,$4,$5) id",[space,id,version,key,digest],
    )).rows[0].id;
    await c.query('SELECT app.confirm_data_deletion($1,$2,$3,$4,true)',[receipt,version,key,digest]);
    return receipt;
}

type DocumentChange=
    | {action:'trash';baseVersion:number;revision:number}
    | {action:'restore';baseVersion:number};

export async function changeDocumentLifecycle(c:pg.PoolClient,actor:string,space:string,id:string,
                                              change:DocumentChange,requestKey:string){
    const membership=await c.query<{ok:boolean}>('SELECT app.document_lock_member($1) AS ok',[space]);
    if(!membership.rows[0].ok)return undefined;
    const target=await c.query(
        'SELECT id FROM app.document_files WHERE workspace_id=$1 AND id=$2 AND owner_id=$3 FOR UPDATE',
        [space,id,actor],
    );
    if(!target.rowCount)return undefined;
    const key=`${namespace}${id}/request/${payloadHash(requestKey)}`;
    const hash=payloadHash({space,id,change});
    const replay=(await c.query('SELECT payload_hash,response FROM app.operations WHERE actor=$1 AND operation_id=$2',
        [actor,key])).rows[0];
    if(replay){
        if(replay.payload_hash!==hash)throw new AppError(409,'IDEMPOTENCY_CONFLICT');
        return replay.response;
    }
    const row=await current(c,space,id);
    if(!row)throw new AppError(404,'NOT_FOUND');
    const trash=change.action==='trash';
    if(trash?(row.latest!==change.baseVersion||row.revision!==change.revision):row.revision!==change.baseVersion)
        throw new AppError(409,'VERSION_CONFLICT');
    if(row.trashed===trash)throw new AppError(409,'INVALID_DOCUMENT_STATE');
    const result={kind:responseKind,id,workspace_id:space,revision:row.revision+1,trashed:trash};
    await c.query(`INSERT INTO app.operations(actor,operation_id,payload_hash,response,workspace_id,created_at)
        VALUES($1,$2,$3,$4,$5,clock_timestamp())`,[actor,key,hash,JSON.stringify(result),space]);
    await c.query('INSERT INTO authn.audit_events(actor,action,object_id) VALUES($1,$2,$3)',
        [actor,trash?'DOCUMENT_TRASHED':'DOCUMENT_RESTORED',id]);
    return result;
}

