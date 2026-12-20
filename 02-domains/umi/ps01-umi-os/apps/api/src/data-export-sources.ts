import type pg from 'pg';
import { actionKinds, projectAction } from '../../../packages/domain/actions.ts';
import { projectSpecialty } from '../../../packages/domain/p03.ts';
import { documentFormats, type BlobMetadata } from '../../../packages/domain/document-store.ts';
import { AppError, payloadHash } from '../../../packages/domain/security.ts';
import { projectDetail } from './learning-records.ts';
import { loadRecord } from './learning-record-service.ts';
import { type SourceRef } from './learning-evidence.ts';
import { archiveLimit, tooLarge, type Item, type Scope, type Sensitivity } from './data-export-format.ts';

export type Candidate = Pick<Item,'workspace_id'|'id'|'kind'|'version'|'sensitivity'> & { stamp:string };
type Original = BlobMetadata & { path:string; sensitivity:Sensitivity };
export type Loaded = {item:Item; originals:Original[]; stamp:string; size:number};
const sourceChanged = () => new AppError(409,'SOURCE_CHANGED');
export const sourceMissing = (error:unknown) => error instanceof AppError &&
    (error.status===404 || ['SOURCE_CHANGED','UPLOAD_INCOMPLETE','DOCUMENT_DIGEST_MISMATCH','VERSION_CONFLICT'].includes(error.code));
const maxItems=4096;
const activeRecord='r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL';
const effectiveEvent=`(r.record_kind<>'EVENT_OCCURRENCE' OR EXISTS(SELECT FROM app.event_occurrences e
    JOIN app.records parent ON parent.id=e.series_id AND parent.workspace_id=e.workspace_id
    WHERE e.id=r.id AND e.workspace_id=r.workspace_id AND NOT e.retired_generation AND parent.trashed_at IS NULL))`;

export async function exportContext(c:pg.PoolClient) {
    await c.query("SELECT set_config('mwb.export_read','on',true)");
}
export async function epochs(c:pg.PoolClient,spaces:string[],lock=false):Promise<Record<string,number>> {
    if(lock) for(const space of [...spaces].sort()) {
        if(!(await c.query('SELECT app.document_lock_member($1) ok',[space])).rows[0]?.ok) throw new AppError(403,'FORBIDDEN');
    }
    const rows=(await c.query('SELECT m.workspace_id,m.auth_epoch FROM app.memberships m JOIN authn."user" u ON u.id=m.user_id '+
        "WHERE m.user_id=app.actor() AND u.quarantined_at IS NULL AND m.status='ACTIVE' AND m.workspace_id=ANY($1::uuid[]) ORDER BY m.workspace_id",[spaces])).rows;
    if(rows.length!==spaces.length) throw new AppError(403,'FORBIDDEN');
    return Object.fromEntries(rows.map(r=>[r.workspace_id,r.auth_epoch]));
}
export async function candidates(c:pg.PoolClient,scope:Scope) {
    const structured=scope.formats.some(f=>f!=='ICS');
    const rows=(await c.query<Candidate>(`SELECT * FROM (
        SELECT r.id,r.workspace_id,r.record_kind AS kind,r.row_version AS version,r.sensitivity,r.xmin::text AS stamp
        FROM app.records r WHERE r.workspace_id=ANY($1::uuid[]) AND app.member(r.workspace_id)
          AND ${activeRecord} AND ${effectiveEvent} AND ($2 OR r.record_kind='EVENT_OCCURRENCE')
        UNION ALL SELECT d.id,d.workspace_id,'DOCUMENT',d.latest,u.sensitivity,d.xmin::text
        FROM app.document_files d JOIN app.document_versions v ON (v.workspace_id,v.owner_id,v.document_id,v.version_no)=(d.workspace_id,d.owner_id,d.id,d.latest)
        JOIN app.document_uploads u ON (u.workspace_id,u.owner_id,u.id,u.document_id)=(v.workspace_id,v.owner_id,v.id,v.document_id) AND u.completed
        WHERE ($2 OR $3) AND d.workspace_id=ANY($1) AND d.owner_id=app.actor() AND app.member(d.workspace_id)
        UNION ALL SELECT n.id,n.workspace_id,'MEETING',n.latest,'S2',n.xmin::text||'/'||o.stamp
        FROM app.meeting_notes n JOIN app.meeting_note_versions v ON (v.workspace_id,v.owner_id,v.note_id,v.version_no)=(n.workspace_id,n.owner_id,n.id,n.latest)
        CROSS JOIN LATERAL app.learning_observation(n.workspace_id,jsonb_build_object('source_refs',v.source_refs)) o
        WHERE $2 AND n.workspace_id=ANY($1) AND n.owner_id=app.actor() AND app.member(n.workspace_id)
        UNION ALL SELECT h.id,h.workspace_id,h.kind,h.latest,'S2',h.xmin::text||'/'||o.stamp
        FROM app.learning_records h JOIN app.learning_versions v ON (v.workspace_id,v.owner_id,v.record_id,v.version_no)=(h.workspace_id,h.owner_id,h.id,h.latest)
        CROSS JOIN LATERAL app.learning_observation(h.workspace_id,v.body) o
        WHERE $2 AND h.workspace_id=ANY($1) AND h.owner_id=app.actor() AND app.member(h.workspace_id)
        UNION ALL SELECT e.id,e.workspace_id,'CONTROLLED_REFERENCE',e.version,'S3',e.stamp
        FROM app.export_controlled_refs($1) e WHERE $2
    ) sources ORDER BY workspace_id,kind,id LIMIT $4`,[scope.workspace_ids,structured,scope.include_attachments,maxItems+1])).rows;
    if(rows.length>maxItems)throw tooLarge();
    return rows;
}
export const identity=(item:Candidate)=>[item.workspace_id,item.kind,item.id].join('/');
export const sameCandidate=(a:Candidate,b:Candidate|undefined)=>!!b&&a.version===b.version&&a.sensitivity===b.sensitivity&&a.stamp===b.stamp;
async function versionsFit(c:pg.PoolClient,row:Candidate,attachments:boolean) {
    const result=await c.query(`SELECT COALESCE(sum(octet_length((v.extracted - 'isolation')::text) + CASE WHEN $3 THEN u.size_bytes ELSE 0 END),0) bytes
        FROM app.document_versions v JOIN app.document_uploads u ON (u.id,u.workspace_id,u.owner_id,u.document_id)=(v.id,v.workspace_id,v.owner_id,v.document_id)
        WHERE v.workspace_id=$1 AND v.document_id=$2 AND v.owner_id=app.actor() AND u.completed`,[row.workspace_id,row.id,attachments]);
    if(Number(result.rows[0].bytes)>archiveLimit)throw tooLarge();
}
async function document(c:pg.PoolClient,row:Candidate,includeOriginals:boolean,item:Item) {
    await versionsFit(c,row,includeOriginals);
    type Version=BlobMetadata & {version:number;filename:string;source_label:string;sensitivity:Sensitivity;extracted:unknown;created_at:Date};
    const versions=(await c.query<Version>(`SELECT v.id,v.version_no AS version,u.filename,u.source_label,u.mime,u.size_bytes,
        u.sha256,u.sensitivity,v.extracted - 'isolation' AS extracted,v.created_at FROM app.document_files d
        JOIN app.document_versions v ON (v.workspace_id,v.owner_id,v.document_id)=(d.workspace_id,d.owner_id,d.id)
        JOIN app.document_uploads u ON (u.id,u.workspace_id,u.owner_id,u.document_id)=(v.id,v.workspace_id,v.owner_id,v.document_id)
        WHERE d.id=$1 AND d.workspace_id=$2 AND d.owner_id=app.actor() AND app.member(d.workspace_id) AND
        d.latest=$3 AND u.completed ORDER BY v.version_no`,[row.id,row.workspace_id,row.version])).rows;
    if(versions.length!==row.version) throw sourceChanged();
    item.title=versions.at(-1)!.filename;
    item.data={versions:versions.map(({id,...v})=>({version_id:id,...v}))};
    return includeOriginals?versions.map(v=>({id:v.id,mime:v.mime,size_bytes:v.size_bytes,sha256:v.sha256,sensitivity:v.sensitivity,
        path:'attachments/'+row.id+'/'+v.id+'.'+documentFormats[v.mime]})):[];
}
async function meeting(c:pg.PoolClient,row:Candidate,item:Item) {
    const v=(await c.query(`SELECT v.id,v.title,v.markdown,v.goal,v.time_value,v.participants,p.id AS project_id,
        COALESCE((SELECT jsonb_agg(CASE WHEN app.meeting_valid_material(v.workspace_id,x.ref) THEN x.ref
            WHEN app.data_evidence_deleted(v.workspace_id,x.ref) THEN '{"available":false,"status":"SOURCE_DELETED","label":"来源已删除"}'::jsonb
            ELSE '{"available":false}'::jsonb END ORDER BY x.ord)
            FROM jsonb_array_elements(v.source_refs) WITH ORDINALITY x(ref,ord)),'[]'::jsonb) AS source_refs
        FROM app.meeting_note_versions v JOIN app.meeting_notes n ON (n.workspace_id,n.owner_id,n.id,n.latest)=(v.workspace_id,v.owner_id,v.note_id,v.version_no)
        LEFT JOIN app.meeting_eligible_projects p ON p.workspace_id=v.workspace_id AND p.id=v.project_id
        WHERE n.workspace_id=$1 AND n.id=$2 AND n.latest=$3 AND n.owner_id=app.actor() AND app.member(n.workspace_id)`,
        [row.workspace_id,row.id,row.version])).rows[0];
    if(!v)throw sourceChanged();
    item.title=v.title;item.content=v.markdown;
    item.data={version_id:v.id,goal:v.goal,time:v.time_value,participants:v.participants,project_id:v.project_id,source_refs:v.source_refs};
}
async function taskReferences(c:pg.PoolClient,row:Candidate) {
    const deleted=(await c.query('SELECT source_id FROM app.data_deleted_task_sources WHERE workspace_id=$1 AND task_id=$2 '+
        'AND owner_id=app.actor() AND app.member(workspace_id)',[row.workspace_id,row.id])).rows[0];
    if(deleted) return [{source_id:deleted.source_id,locator:'deleted',status:'SOURCE_DELETED',label:'来源已删除'}];
    const refs=(await c.query<{ref:SourceRef}>(`SELECT CASE WHEN EXISTS(SELECT FROM app.learning_ref_info($1,x.ref))
        AND app.learning_dependency_stamp($1,jsonb_build_object('source_refs',jsonb_build_array(x.ref))) IS NOT NULL THEN x.ref
        WHEN app.data_evidence_deleted($1,x.ref) THEN '{"available":false,"status":"SOURCE_DELETED","label":"来源已删除"}'::jsonb
        ELSE '{"available":false}'::jsonb END ref FROM (
            SELECT source_refs FROM app.meeting_task_sources WHERE workspace_id=$1 AND task_id=$2 AND owner_id=app.actor()
            UNION ALL SELECT source_refs FROM app.learning_task_sources WHERE workspace_id=$1 AND task_id=$2 AND owner_id=app.actor()
        ) links CROSS JOIN LATERAL jsonb_array_elements(links.source_refs) WITH ORDINALITY x(ref,n) ORDER BY x.n`,[row.workspace_id,row.id])).rows;
    return refs.map(r=>r.ref);
}
// Some ordinary detail DTOs retain UUIDs for unavailable links so an editor
// can preserve existing relations. An exported snapshot has no such write need.
const linkedRecordFields=new Set(['project_id','contract_record_id','supersedes_version_id','replacement_version_id','contract_version_id',
    'linked_task_id','source_record_id','event_series_id','source_capture_id','source_note_id','series_id','split_from_id',
    'active_occurrence_id','occurrence_id','target_id','source_id']);
async function filterLinkedIds(c:pg.PoolClient,space:string,data:Record<string,unknown>) {
    const refs:{node:Record<string,unknown>;key:string;value:string}[]=[];
    const scan=(node:unknown)=>{
        if(!node||typeof node!=='object')return;
        for(const [key,value] of Object.entries(node)){
            if(linkedRecordFields.has(key)&&typeof value==='string')refs.push({node:node as Record<string,unknown>,key,value});
            else if(typeof value==='object')scan(value);
        }
    };
    scan(data);
    if(!refs.length)return;
    const permitted=new Set((await c.query('SELECT id FROM app.records WHERE workspace_id=$1 AND id=ANY($2::uuid[])',
        [space,[...new Set(refs.map(r=>r.value))]])).rows.map(r=>r.id));
    for(const ref of refs)if(!permitted.has(ref.value))ref.node[ref.key]=null;
}
async function ordinary(c:pg.PoolClient,row:Candidate,item:Item) {
    const base=(await c.query(`SELECT r.title,r.content,r.visibility,r.created_at,r.updated_at FROM app.records r
        WHERE r.workspace_id=$1 AND r.id=$2 AND r.row_version=$3 AND r.record_kind=$4 AND r.sensitivity=$5
        AND app.member(r.workspace_id) AND ${activeRecord} AND ${effectiveEvent}`,
        [row.workspace_id,row.id,row.version,row.kind,row.sensitivity])).rows[0];
    if(!base)throw sourceChanged();
    item.title=base.title;item.content=base.content;
    const metadata={visibility:base.visibility,created_at:base.created_at,updated_at:base.updated_at};
    if(row.kind==='DEMO_HARD_COMMITMENT'){item.data=metadata;return;}
    const action=actionKinds.some(kind=>kind===row.kind);
    const projected=action?await projectAction(c,row.id,false,false):await projectSpecialty(c,row.id);
    if(projected.row_version!==row.version||projected.workspace_id!==row.workspace_id)throw sourceChanged();
    const data:Record<string,unknown>={...projected.data,...metadata};
    if('source' in projected) data.source=projected.source;
    if('project' in projected && projected.project?.status==='ACTIVE') data.project=projected.project;
    await filterLinkedIds(c,row.workspace_id,data);
    if(row.kind==='TASK')data.source_refs=await taskReferences(c,row);
    item.data=data;
}
export async function loadItem(c:pg.PoolClient,row:Candidate,includeOriginals:boolean):Promise<Loaded> {
    const {workspace_id,id,kind,version,sensitivity}=row;
    const item:Item={workspace_id,id,kind,version,sensitivity};
    let originals:Original[]=[];
    if(kind==='DOCUMENT')originals=await document(c,row,includeOriginals,item);
    else if(kind==='MEETING')await meeting(c,row,item);
    else if(kind==='LEARNING'||kind==='EXPERIMENT'||kind==='REVIEW'){
        const detail=await projectDetail(c,await loadRecord(c,workspace_id,id,kind,version,true));
        const {title,latest_job_id,...data}=detail.data;
        item.title=title;item.data=data;
    }else if(kind==='CONTROLLED_REFERENCE'){
        if(!(await c.query('SELECT 1 FROM app.export_controlled_refs($1::uuid[]) WHERE id=$2 AND version=$3 AND stamp=$4',
            [[workspace_id],id,version,row.stamp])).rowCount)throw sourceChanged();
    }else await ordinary(c,row,item);
    const encoded=JSON.stringify(item),size=Buffer.byteLength(encoded)+originals.reduce((n,v)=>n+v.size_bytes,0);
    if(size>archiveLimit)throw tooLarge();
    return {item,originals,size,stamp:payloadHash(JSON.parse(encoded))};
}
