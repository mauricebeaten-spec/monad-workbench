import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { AppError, payloadHash } from './security';
export const fields = 'id,workspace_id,title,content,visibility,sensitivity,record_kind,is_synthetic,row_version,created_at,updated_at,created_by';
export async function requireSpace(c: pg.PoolClient, space: string) { const r = await c.query('SELECT id FROM app.workspaces WHERE id=$1', [space]); if (!r.rowCount)
    throw new AppError(404, 'NOT_FOUND'); }
export async function record(c: pg.PoolClient, space: string, id: string, state: 'active'|'trash' = 'active') { const r = await c.query(`SELECT ${fields}${state==='trash'?',trashed_at':''} FROM app.records WHERE workspace_id=$1 AND id=$2 AND record_kind IN('NOTE','DEMO_HARD_COMMITMENT') AND trashed_at IS ${state==='trash'?'NOT ':''}NULL ${state==='trash'?"AND created_by=app.actor() AND record_kind='NOTE'":''}`, [space, id]); if (!r.rowCount)
    throw new AppError(404, 'NOT_FOUND'); return r.rows[0]; }
export async function requireDailyNoteTarget(c:pg.PoolClient,space:string,id:string) {
    const result=await c.query('SELECT record_kind FROM app.records WHERE workspace_id=$1 AND id=$2 AND created_by=app.actor()', [space,id]);
    if(!result.rowCount)throw new AppError(404,'NOT_FOUND');
    if(result.rows[0].record_kind!=='NOTE')throw new AppError(403,'RELEASE_READ_ONLY');
}
export async function writeRecord(c: pg.PoolClient, actor: string, space: string, operation: string, input: {
    title: string;
    content: string;
    visibility: string;
    base_version?: number;
}, id?: string) {
    await requireSpace(c, space);
    if (id) {
        const old = await record(c, space, id);
        if (old.created_by !== actor || old.record_kind !== 'NOTE')
            throw new AppError(404, 'NOT_FOUND');
    }
    const hash = payloadHash({ space, id, input });
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${actor}:${operation}`]);
    const cached = await c.query('SELECT payload_hash,response FROM app.operations WHERE actor=$1 AND operation_id=$2', [actor, operation]);
    if (cached.rowCount) {
        if (cached.rows[0].payload_hash !== hash)
            throw new AppError(409, 'IDEMPOTENCY_CONFLICT');
        // A receipt is not an authorization capability. Creation requests have
        // no path id, so recheck their recorded id just as updates do. Only
        // backfill the new immutable DTO field; keep the original operation's
        // content/version and never rewrite a historical receipt.
        const response = cached.rows[0].response;
        const current = await record(c, space, response.id);
        if (current.created_by !== actor || current.record_kind !== 'NOTE')
            throw new AppError(404, 'NOT_FOUND');
        return { ...response, created_at: response.created_at ?? current.created_at };
    }
    let result;
    if (id) {
        result = await c.query(`UPDATE app.records SET title=$3,content=$4,visibility=$5,row_version=row_version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND row_version=$6 AND created_by=$7 AND trashed_at IS NULL AND record_kind='NOTE' RETURNING ${fields}`, [space, id, input.title, input.content, input.visibility, input.base_version, actor]);
        if (!result.rowCount)
            throw new AppError(409, 'VERSION_CONFLICT');
    }
    else {
        result = await c.query(`INSERT INTO app.records(id,workspace_id,created_by,title,content,visibility) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${fields}`, [randomUUID(), space, actor, input.title, input.content, input.visibility]);
    }
    const r = result.rows[0];
    await c.query('INSERT INTO app.record_versions(workspace_id,record_id,row_version,title,content,actor) VALUES($1,$2,$3,$4,$5,$6)', [space, r.id, r.row_version, r.title, r.content, actor]);
    const seq = await c.query('UPDATE app.workspace_counters SET next_seq=next_seq+1 WHERE workspace_id=$1 RETURNING next_seq', [space]);
    await c.query('INSERT INTO app.change_log(workspace_id,seq,record_id,row_version,visibility) VALUES($1,$2,$3,$4,$5)', [space, seq.rows[0].next_seq, r.id, r.row_version, r.visibility]);
    await c.query('INSERT INTO app.outbox(id,workspace_id,record_id,event,row_version) VALUES($1,$2,$3,\'P01_RECORD_SAVED\',$4)', [randomUUID(), space, r.id, r.row_version]);
    await c.query('INSERT INTO app.operations(actor,operation_id,payload_hash,response,workspace_id) VALUES($1,$2,$3,$4,$5)', [actor, operation, hash, JSON.stringify(r), space]);
    return r;
}
