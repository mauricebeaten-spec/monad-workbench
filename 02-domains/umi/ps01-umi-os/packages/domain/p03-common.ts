import {randomUUID} from 'node:crypto';
import type pg from 'pg';
import {p03Kinds,type P03Input} from '../contracts/p03';
import {fields} from './records';
import {AppError} from './security';
import {actionChange,choice,integer,text} from './actions';
export async function requireP03Space(c:pg.PoolClient,space:string,type:'GOVERNANCE'){
 const r=await c.query("SELECT w.id FROM app.workspaces w JOIN app.memberships m ON m.workspace_id=w.id AND m.user_id=app.actor() AND m.status='ACTIVE' WHERE w.id=$1 AND w.type=$2",[space,type]);
 if(!r.rowCount)throw new AppError(404,'NOT_FOUND');
}
export async function p03Base(c:pg.PoolClient,id:string,options:{owner?:boolean;trash?:boolean;anyState?:boolean;lock?:boolean}={}){
 const row=(await c.query(`SELECT ${fields},trashed_at FROM app.records WHERE id=$1 AND record_kind=ANY($2::text[]) AND deleted_at IS NULL AND quarantined_at IS NULL ${options.anyState?'':`AND trashed_at IS ${options.trash?'NOT ':''}NULL`} ${options.owner?'AND created_by=app.actor()':''} ${options.lock?'FOR UPDATE':''}`,[id,[...p03Kinds,'PROJECT','TASK']])).rows[0];
 if(!row)throw new AppError(404,'NOT_FOUND');
 return row;
}
export async function p03Reference(c:pg.PoolClient,space:string,id:unknown,kinds?:readonly string[]){
 if(typeof id!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw new AppError(400,'INVALID_REFERENCE');
 const r=(await c.query(`SELECT ${fields},trashed_at FROM app.records WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL AND quarantined_at IS NULL AND trashed_at IS NULL AND ($3::text[] IS NULL OR record_kind=ANY($3))`,[space,id,kinds||null])).rows[0];
 if(!r)throw new AppError(404,'SOURCE_UNAVAILABLE');return r;
}
export function validateP03Input(v:any,updating=false):P03Input{
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['kind','title','content','visibility','sensitivity','data','base_version'].includes(k)))throw new AppError(400,'INVALID_REQUEST');
 if(!p03Kinds.includes(v.kind)||!v.data||typeof v.data!=='object'||Array.isArray(v.data))throw new AppError(400,'INVALID_REQUEST');
 const content=text(v.content),title=text(v.title,240).trim()||content.split(/\r?\n/).find((s:string)=>s.trim())?.trim().slice(0,240)||'';
 if(!title)throw new AppError(400,'TITLE_REQUIRED');
 if(updating&&!integer(v.base_version,1,2147483647))throw new AppError(400,'BASE_VERSION_REQUIRED');
 return {...v,title,content,visibility:choice(v.visibility,['OWNER_ONLY','WORKSPACE_MEMBERS'],'OWNER_ONLY'),sensitivity:updating&&v.sensitivity===undefined?undefined:choice(v.sensitivity,['S2','S3'],'S2')};
}
export async function createP03Record(c:pg.PoolClient,actor:string,space:string,input:P03Input){
 const r=(await c.query(`INSERT INTO app.records(id,workspace_id,created_by,title,content,visibility,sensitivity,record_kind) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${fields},trashed_at`,[randomUUID(),space,actor,input.title,input.content,input.visibility||'OWNER_ONLY',input.sensitivity||'S2',input.kind])).rows[0];
 await actionChange(c,r,input.kind+'_CREATED');return r;
}
/** Serialize SQL values without ever converting numeric/decimal to JS floating point. */
export function p03Data(row:Record<string,any>){const result={...row};for(const k of ['id','workspace_id','kind'])delete result[k];for(const[k,v]of Object.entries(result))if(v instanceof Date)result[k]=k.endsWith('_date')||k.endsWith('_start')||k.endsWith('_end')?v.toISOString().slice(0,10):v.toISOString();return result;}
