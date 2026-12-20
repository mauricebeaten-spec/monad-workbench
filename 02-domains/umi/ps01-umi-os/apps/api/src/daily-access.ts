import type {PoolClient} from 'pg';
import {AppError} from '../../../packages/domain/security';

// Shared with the legacy list. Authorization is derived exclusively from the
// session-bound database transaction. The caller cannot choose a user or space.
const activeSpaces = `SELECT w.id,w.type,CASE WHEN $1::boolean AND w.type='NOTES' THEN '随手记' ELSE w.name END AS name,
       m.role,m.auth_epoch FROM app.workspaces w JOIN app.memberships m ON m.workspace_id=w.id
       AND m.user_id=app.actor() AND m.status='ACTIVE' ORDER BY w.type`;
export function includeSpaces(daily:boolean,headers:Record<string,unknown>){
    return daily && headers['x-mwb-desk-access']==='profile-spaces-v1' && headers['x-mwb-local-archive']===undefined;
}
export async function readSpaces(c:Pick<PoolClient,'query'>,daily:boolean){
    return (await c.query(activeSpaces,[daily])).rows;
}
export async function getDeskAccess(c:Pick<PoolClient,'query'>,user:{id:string},mode:'local'|'qwen'){
    // One statement also gives a single membership/preferences snapshot at READ COMMITTED.
    const {rows}=await c.query(`SELECT u.name,u.email,p.timezone,p.timezone_confirmed,p.row_version,
        (SELECT coalesce(json_agg(s ORDER BY s.type),'[]'::json) FROM (${activeSpaces}) AS s) AS spaces
        FROM authn.preferences p JOIN authn."user" u ON u.id=p.user_id
        WHERE p.user_id=app.actor() AND p.user_id=$2 AND u.quarantined_at IS NULL`,[true,user.id]);
    if(rows.length!==1)throw new AppError(503,'SERVICE_UNAVAILABLE');
    const {name,email,timezone,timezone_confirmed,row_version,spaces}=rows[0];
    return {
        access:'profile-spaces-v1' as const,
        profile:{id:user.id,name,email,timezone,timezone_confirmed,row_version,ai_draft_mode:mode},
        spaces
    };
}
