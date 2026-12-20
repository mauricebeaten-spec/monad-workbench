import type pg from 'pg';
import {p03Kinds,type P03Input,type P03Page,type P03Record} from '../contracts/p03';
import {fields,requireSpace} from './records';
import {AppError,payloadHash} from './security';
import {p03Base,p03Reference} from './p03-common';
import {professionalProject,professionalListProject,saveProfessional,professionalCommand,professionalTables} from './p03-professional';
import {changeLifecycle} from './note-lifecycle';
export async function projectSpecialty(c:pg.PoolClient,id:string,trash=false):Promise<P03Record>{const row=await p03Base(c,id,{trash});return professionalProject(c,row);}
export async function saveSpecialty(c:pg.PoolClient,actor:string,space:string,key:string,input:P03Input,id?:string){return saveProfessional(c,actor,space,key,input,id);}
export async function commandSpecialty(c:pg.PoolClient,actor:string,id:string,key:string,command:string,data:any){
 await p03Base(c,id);
 return professionalCommand(c,actor,id,key,command,data);
}
export type P03Query={space?:string;kind?:string;q?:string;state?:string;cursor?:string;limit?:string;project_id?:string;contract_version_id?:string;finance_kind?:string};
export async function listSpecialties(c:pg.PoolClient,q:P03Query):Promise<P03Page>{
 if(q.space)await requireSpace(c,q.space);
 for(const [id,kinds]of [[q.project_id,['PROJECT']],[q.contract_version_id,['CONTRACT_VERSION']]] as const){if(id){const parent=await p03Base(c,id);await p03Reference(c,q.space||parent.workspace_id,id,kinds);}}
 if(q.kind&&!p03Kinds.includes(q.kind as any))throw new AppError(400,'INVALID_KIND');
 if(q.state&&!['active','trash'].includes(q.state))throw new AppError(400,'INVALID_REQUEST');
 const limit=q.limit===undefined?30:Number(q.limit);if(!Number.isInteger(limit)||limit<1||limit>50)throw new AppError(400,'INVALID_REQUEST');
 const actor=(await c.query('SELECT app.actor() actor')).rows[0].actor;
 const context=payloadHash({...q,cursor:undefined,limit:undefined,actor});let after:{at:string;id:string}|null=null;
 if(q.cursor){try{const v=JSON.parse(Buffer.from(q.cursor,'base64url').toString('utf8'));if(v.context!==context||typeof v.at!=='string'||!Number.isFinite(Date.parse(v.at))||! /^[0-9a-f-]{36}$/i.test(v.id))throw Error();after={at:v.at,id:v.id};}catch{throw new AppError(400,'INVALID_CURSOR');}}
 const trash=q.state==='trash',params:unknown[]=[q.kind?[q.kind]:p03Kinds,q.space||null,'%'+(q.q||'').replace(/[\\%_]/g,'\\$&')+'%'],bind=(value:unknown)=>{params.push(value);return '$'+params.length;};
 const extraSearch=q.q?" OR EXISTS(SELECT 1 FROM app.contract_versions cv WHERE cv.id=records.id AND cv.version_label ILIKE $3 ESCAPE '\\')":'';
 let where=`record_kind=ANY($1::text[]) AND ($2::uuid IS NULL OR workspace_id=$2) AND (title ILIKE $3 ESCAPE '\\' OR content ILIKE $3 ESCAPE '\\'${extraSearch}) AND trashed_at IS ${trash?'NOT ':''}NULL AND deleted_at IS NULL AND quarantined_at IS NULL ${trash?'AND created_by=app.actor()':''}`;
 if(q.project_id){const parameter=bind(q.project_id),predicates=Object.entries(professionalTables).filter(([kind])=>kind==='CONTRACT_VERSION'||kind==='LEGAL_ENTRY'||kind.startsWith('CAPITAL_')).map(([kind,table])=>`EXISTS(SELECT 1 FROM app.${table} t WHERE t.id=records.id AND t.${kind==='CONTRACT_VERSION'?'contract_record_id':'project_id'}=${parameter}::uuid)`);predicates.push(`EXISTS(SELECT 1 FROM app.obligations o JOIN app.contract_versions v ON v.id=o.contract_version_id WHERE o.id=records.id AND v.contract_record_id=${parameter}::uuid)`);where+=' AND ('+predicates.join(' OR ')+')';}
 if(q.contract_version_id)where+=` AND EXISTS(SELECT 1 FROM app.obligations o WHERE o.id=records.id AND o.contract_version_id=${bind(q.contract_version_id)}::uuid)`;
 if(q.finance_kind)where+=` AND EXISTS(SELECT 1 FROM app.finance_items f WHERE f.id=records.id AND f.finance_kind=${bind(q.finance_kind)})`;
 const total=(await c.query(`SELECT count(*)::int n FROM app.records WHERE ${where}`,params)).rows[0].n;
 if(after)where+=` AND (created_at,id)<(${bind(after.at)}::timestamptz,${bind(after.id)}::uuid)`;
 const rows=(await c.query(`SELECT ${fields},trashed_at,created_at::text AS cursor_at FROM app.records WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT $${params.length+1}`,[...params,limit+1])).rows;
 const professionalRows=await professionalListProject(c,rows.slice(0,limit)),professionalById=new Map(professionalRows.map(row=>[row.id,row]));
 const items=rows.slice(0,limit).map(row=>professionalById.get(row.id)!);
 const has_more=rows.length>limit,last=rows[limit-1];return{items:items.map(({cursor_at:_,...row}:any)=>row),total,has_more,next_cursor:has_more?Buffer.from(JSON.stringify({context,at:last.cursor_at,id:last.id})).toString('base64url'):null};
}
export async function specialtyLifecycle(c:pg.PoolClient,actor:string,id:string,key:string,action:'trash'|'restore',version:number){
 const row=await p03Base(c,id,{anyState:true,owner:true});
 await changeLifecycle(c,actor,row.workspace_id,id,action,version,key);
 return projectSpecialty(c,id,action==='trash');
}
