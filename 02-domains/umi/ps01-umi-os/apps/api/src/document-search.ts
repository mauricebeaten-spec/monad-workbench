import {createHash,createHmac} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type pg from 'pg';
import {AppError} from '../../../packages/domain/security.ts';
import {documentLifecycleJoin,documentTrashed} from '../../../packages/domain/document-lifecycle';

const pageSize=20;
const segmenter=new Intl.Segmenter('zh-Hans',{granularity:'word'});
const fold=(s:string)=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
type ScopedRead=<T>(user:string,fn:(client:pg.PoolClient)=>Promise<T>)=>Promise<T>;
type SearchQuery={workspace_id?:string,q:string,cursor?:string};
const uuid={type:'string',format:'uuid'};
const querySchema={type:'object',additionalProperties:false,required:['q'],
    properties:{workspace_id:uuid,q:{type:'string',minLength:1,maxLength:1000},cursor:{type:'string',minLength:1,maxLength:240}}};

export function parseDocumentQuery(input:string){
    if(/[\u0000-\u001f\u007f]/u.test(input))throw new AppError(400,'INVALID_REQUEST');
    const trimmed=fold(input.trim());
    const quoted=(trimmed.startsWith('"')&&trimmed.endsWith('"')) || (trimmed.startsWith('“')&&trimmed.endsWith('”'));
    const literal=quoted?trimmed.slice(1,-1).trim():trimmed;
    if(!literal)throw new AppError(400,'INVALID_REQUEST');
    const words=[...new Set(Array.from(segmenter.segment(literal)).filter(s=>s.isWordLike).map(s=>s.segment))];
    const exactOnly=quoted || words.length===0;
    const grams=new Set<string>();
    for(const word of exactOnly?[literal]:words){
        const chars=Array.from(word);
        if(chars.length===1)grams.add(chars[0]);
        else for(let i=1;i<chars.length;i++)grams.add(chars[i-1]+chars[i]);
    }
    return {literal,words,exactOnly,grams:[...grams]};
}

// Both materialization boundaries precede comparison with any passage text.
// GIN keys include the selected workspace and actor. Hash hits require a literal recheck.
export const documentSearchSql=`WITH authorized AS MATERIALIZED (
    SELECT d.workspace_id,d.id AS source_id,v.id AS version_id,v.version_no,u.filename,u.source_label,'DOCUMENT'::text AS source_kind,NULL::jsonb AS learning_body
    FROM app.document_files d
    JOIN app.document_versions v ON v.workspace_id=d.workspace_id AND v.document_id=d.id AND v.owner_id=d.owner_id AND v.version_no=d.latest
    JOIN app.document_uploads u ON u.id=v.id AND u.completed
    ${documentLifecycleJoin}
    WHERE ($1::uuid IS NULL OR d.workspace_id=$1) AND d.owner_id=app.actor() AND app.member(d.workspace_id) AND NOT ${documentTrashed}
      AND NOT app.data_source_deleted(d.workspace_id,d.id)
    UNION ALL
    SELECT n.workspace_id,n.id,v.id,v.version_no,v.title,'会议笔记','MEETING',NULL::jsonb
    FROM app.meeting_notes n JOIN app.meeting_note_versions v ON v.note_id=n.id AND v.version_no=n.latest
      AND v.workspace_id=n.workspace_id AND v.owner_id=n.owner_id
    WHERE ($1::uuid IS NULL OR n.workspace_id=$1) AND n.owner_id=app.actor() AND app.member(n.workspace_id)
      AND NOT app.data_source_deleted(n.workspace_id,n.id)
    UNION ALL
    SELECT r.workspace_id,r.id,v.id,v.version_no,v.body->>'title',
           CASE r.kind WHEN 'LEARNING' THEN '学习条目' WHEN 'EXPERIMENT' THEN '实验' ELSE '复盘' END,r.kind,v.body
    FROM app.learning_records r JOIN app.learning_versions v ON (v.record_id,v.workspace_id,v.owner_id,v.version_no)=(r.id,r.workspace_id,r.owner_id,r.latest)
    WHERE ($1::uuid IS NULL OR r.workspace_id=$1) AND r.owner_id=app.actor() AND app.member(r.workspace_id)
      AND NOT app.data_source_deleted(r.workspace_id,r.id)
), eligible AS MATERIALIZED (
    SELECT p.ordinal,p.original,p.page_basis,p.page_no,p.position,NULL::text AS content_origin,NULL::text AS source_field,a.*
    FROM authorized a JOIN app.document_search_passages p ON p.source_id=a.source_id AND p.version_id=a.version_id
    WHERE a.source_kind='DOCUMENT' AND p.workspace_id=a.workspace_id AND p.owner_id=app.actor()
      AND p.search_keys @> ARRAY(SELECT app.search_scope_key(a.workspace_id,app.actor(),g) FROM unnest($2::text[]) AS terms(g))
    UNION ALL
    SELECT p.ordinal,p.original,'MEETING_PARAGRAPH',NULL::integer,jsonb_build_object('paragraph',p.ordinal),NULL::text,NULL::text,a.*
    FROM authorized a JOIN app.meeting_search_passages p ON p.source_id=a.source_id AND p.version_id=a.version_id
    WHERE a.source_kind='MEETING' AND p.workspace_id=a.workspace_id AND p.owner_id=app.actor()
      AND p.search_keys @> ARRAY(SELECT app.search_scope_key(a.workspace_id,app.actor(),g) FROM unnest($2::text[]) AS terms(g))
    UNION ALL
    SELECT p.ordinal,p.original,'LEARNING_PARAGRAPH',NULL::integer,jsonb_build_object('paragraph',p.ordinal),p.origin,p.field,a.*
    FROM authorized a JOIN app.learning_search_passages p ON p.source_id=a.source_id AND p.version_id=a.version_id
    WHERE a.source_kind IN ('LEARNING','EXPERIMENT','REVIEW') AND p.workspace_id=a.workspace_id AND p.owner_id=app.actor()
      AND (p.origin<>'AI_EXTENSION' OR app.learning_paragraph_visible(a.workspace_id,a.source_kind,a.learning_body,p.ordinal))
      AND p.search_keys @> ARRAY(SELECT app.search_scope_key(a.workspace_id,app.actor(),g) FROM unnest($2::text[]) AS terms(g))
), compared AS (
    SELECT e.*,app.search_fold(original) AS folded,strpos(app.search_fold(original),$3) AS phrase FROM eligible e
), matches AS (
    SELECT c.*,
           (CASE WHEN phrase>0 THEN 0 ELSE 3 END)+(CASE ordinal WHEN 0 THEN 0 WHEN -1 THEN 2 ELSE 1 END) AS priority,
           greatest(1,(CASE WHEN phrase>0 THEN phrase ELSE strpos(folded,($4::text[])[1]) END)-36) AS excerpt_start
    FROM compared c WHERE phrase>0 OR (NOT $5::boolean AND NOT EXISTS (
        SELECT 1 FROM unnest($4::text[]) AS words(word) WHERE strpos(folded,word)=0))
)
SELECT workspace_id,source_id,version_id,version_no,filename,source_label,source_kind,content_origin,source_field,ordinal,page_basis,page_no,position,phrase>0 AS exact,
       CASE WHEN ordinal>0 THEN substring(original FROM excerpt_start FOR 160) END AS excerpt,
       excerpt_start-1 AS start_char
FROM matches ORDER BY priority,workspace_id,source_id,source_kind,ordinal LIMIT $6 OFFSET $7`;

type Row={workspace_id:string,source_id:string,version_id:string,version_no:number,filename:string,source_label:string,source_kind:'DOCUMENT'|'MEETING'|'LEARNING'|'EXPERIMENT'|'REVIEW',
    content_origin:string|null,source_field:string|null,ordinal:number,page_basis:string,
    page_no:number|null,position:{paragraph?:number,item?:number,part?:string,transform?:number[],width?:number,height?:number}|null,
    exact:boolean,excerpt:string|null,start_char:number};
function result(row:Row){
    const space=row.workspace_id;
    const text=row.excerpt;
    const field=row.ordinal===0?'TITLE':row.ordinal===-1?'SOURCE':'BODY';
    const location=text===null?null:{fragment:row.ordinal,page_basis:row.page_basis,page:row.page_no,position:row.position,
        start_char:row.start_char,end_char:row.start_char+Array.from(text).length};
    const meeting=row.source_kind==='MEETING';
    const learning=['LEARNING','EXPERIMENT','REVIEW'].includes(row.source_kind);
    const prefix=row.source_kind.toLowerCase();
    let locator=(meeting||learning)?prefix+'/title':field==='TITLE'?'filename':'source_label';
    if(location)locator=((meeting||learning)?prefix+'/paragraph/'+row.ordinal:row.page_basis==='PDF_PHYSICAL'?'pdf/page/'+row.page_no+'/item/'+row.position?.item:
        'word/document.xml/paragraph/'+row.position?.paragraph+'/break-group/'+row.page_no)+'/chars/'+location.start_char+'-'+location.end_char;
    const reference={source_id:row.source_id,source_version:String(row.version_no),locator,
        ...(text===null?{}:{excerpt_hash:createHash('sha256').update(text).digest('hex')})};
    const tab=row.source_kind==='DOCUMENT'?'documents':meeting?'meetings':row.source_kind==='EXPERIMENT'?'experiments':'learning';
    return {id:row.version_id,workspace_id:space,row_version:row.version_no,kind:row.source_kind,excerpt:text??row.filename,
        navigation:{workspace_id:space,route:'/knowledge',tab,id:row.source_id,kind:row.source_kind,version_id:row.version_id},
        projection_schema:learning?'learning-search.v1':meeting?'meeting-search.v1':'document-search.v1',
        data:{...(row.source_kind==='DOCUMENT'?{}:{source_kind:row.source_kind}),...(learning?{content_origin:row.content_origin,source_field:row.source_field}:{}),
            source_id:row.source_id,version:row.version_no,version_id:row.version_id,title:row.filename,source_label:row.source_label,
            field,match:row.exact?'EXACT':'SEGMENTED',ordinal:row.ordinal,excerpt:text,location,reference}};
}

export function registerDocumentSearch(app:FastifyInstance,actor:(r:FastifyRequest)=>Promise<string>,read:ScopedRead,secret:string){
    const sign=(parts:unknown[])=>createHmac('sha256',secret).update(JSON.stringify(parts)).digest('base64url');
    app.get<{Querystring:SearchQuery}>('/api/v1/search',{schema:{querystring:querySchema}},async(req,reply)=>{
        reply.header('Cache-Control','private, no-store').header('Vary','Cookie, Authorization').header('Referrer-Policy','no-referrer');
        const user=await actor(req);
        const raw=new URL(req.url,'http://localhost').searchParams;
        for(const name of raw.keys()){
            if(!['workspace_id','q','cursor'].includes(name)||raw.getAll(name).length!==1)throw new AppError(400,'INVALID_REQUEST');
        }
        const {workspace_id:space=null,q,cursor}=req.query;
        const parsed=parseDocumentQuery(q);
        const scopeVersion=async(c:pg.PoolClient)=>{
            // A source may be revoked while the learning head stays at the same version.
            // Bind conditional GETs and cursors to the current visibility of its derived passages.
            const row=await c.query(`SELECT s.workspace_id,s.generation,m.auth_epoch,(
                SELECT md5(string_agg(p.version_id::text || ':' || p.ordinal::text || ':' ||
                    app.learning_paragraph_visible(s.workspace_id,'LEARNING',v.body,p.ordinal)::text,',' ORDER BY p.version_id,p.ordinal))
                FROM app.learning_search_passages p JOIN app.learning_versions v ON v.id=p.version_id
                WHERE p.workspace_id=s.workspace_id AND p.owner_id=app.actor() AND p.origin='AI_EXTENSION'
            ) AS derived,(SELECT count(*)::text FROM app.operations o WHERE o.workspace_id=s.workspace_id AND o.actor=s.owner_id
                AND o.operation_id LIKE 'document-lifecycle/v1/%' AND o.response->>'kind'='DOCUMENT_LIFECYCLE_V1') AS lifecycle
            FROM app.document_search_scopes s JOIN app.memberships m ON m.workspace_id=s.workspace_id AND m.user_id=s.owner_id
            WHERE ($1::uuid IS NULL OR s.workspace_id=$1) AND s.owner_id=app.actor() AND m.status='ACTIVE' AND app.member(s.workspace_id)
            ORDER BY s.workspace_id`,[space]);
            if(space&&!row.rowCount)throw new AppError(403,'FORBIDDEN');
            return sign(row.rows);
        };
        const value=await read(user,async c=>{
            const generation=await scopeVersion(c);
            const context=['knowledge-search/v1',user,space,q];
            const makeCursor=(n:number)=>[n,generation,sign([...context,'cursor',generation,n])].join('.');
            let offset=0;
            if(cursor){
                const [number,stamp,tag,...rest]=cursor.split('.');
                offset=Number(number);
                if(rest.length||!Number.isSafeInteger(offset)||offset<0||offset>2147483600||number!==String(offset)||
                    tag!==sign([...context,'cursor',stamp,offset]))throw new AppError(400,'INVALID_CURSOR');
                if(stamp!==generation)throw new AppError(409,'SEARCH_RESULTS_CHANGED');
            }
            const etag='"'+sign([...context,'revision',generation,offset])+'"';
            if(req.headers['if-none-match']===etag)return {etag,page:null};
            const hits=await c.query<Row>(documentSearchSql,[space,parsed.grams,parsed.literal,parsed.words,parsed.exactOnly,pageSize+1,offset]);
            if(await scopeVersion(c)!==generation)throw new AppError(409,'SEARCH_RESULTS_CHANGED');
            return {etag,page:{items:hits.rows.slice(0,pageSize).map(result),next_cursor:hits.rows.length>pageSize?makeCursor(offset+pageSize):null}};
        });
        reply.header('ETag',value.etag);
        return value.page===null?reply.code(304).send():reply.send(value.page);
    });
}
