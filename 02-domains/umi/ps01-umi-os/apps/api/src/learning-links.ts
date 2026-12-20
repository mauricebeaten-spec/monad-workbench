import type {FastifyInstance,FastifyRequest} from 'fastify';
import type pg from 'pg';
import {AppError} from '../../../packages/domain/security.ts';

type ReadScope=<T>(user:string,fn:(client:pg.PoolClient)=>Promise<T>)=>Promise<T>;
type Query={workspace_id:string;source_id:string;version?:string;cursor?:string};
const uuid={type:'string',format:'uuid'};

export function registerLearningLinks(app:FastifyInstance,actor:(r:FastifyRequest)=>Promise<string>,read:ReadScope,daily=false){
    app.get<{Querystring:Query}>('/api/v1/learning-links',{schema:{querystring:{type:'object',additionalProperties:false,
        required:['workspace_id','source_id'],properties:{workspace_id:uuid,source_id:uuid,version:{type:'string',pattern:'^[1-9][0-9]{0,8}$'},cursor:uuid}}}},
    async(req,reply)=>{
        reply.header('Cache-Control','private, no-store').header('Vary','Cookie, Authorization');
        const {workspace_id:space,source_id:source,version,cursor}=req.query;
        return read(await actor(req),async c=>{
            if(!(await c.query('SELECT app.member($1) ok',[space])).rows[0].ok)throw new AppError(403,'FORBIDDEN');
            const records=await c.query(`WITH owned AS MATERIALIZED (
                SELECT r.id,r.kind,r.latest,v.body FROM app.learning_records r JOIN app.learning_versions v
                    ON (v.workspace_id,v.owner_id,v.record_id,v.version_no)=(r.workspace_id,r.owner_id,r.id,r.latest)
                WHERE r.workspace_id=$1 AND r.owner_id=app.actor() AND app.member($1)
                    AND ($4::uuid IS NULL OR r.id>$4)
            ), cited AS MATERIALIZED (
                SELECT r.id,r.kind,r.latest,r.body->>'title' title,ref FROM owned r
                CROSS JOIN LATERAL app.learning_record_refs(r.body) AS refs(ref)
                WHERE ref->>'source_id'=$2::text AND ($3::text IS NULL OR ref->>'source_version'=$3)
                UNION ALL
                SELECT r.id,r.kind,r.latest,r.body->>'title',ref
                FROM owned r JOIN app.learning_task_sources s ON s.record_id=r.id AND s.workspace_id=$1 AND s.owner_id=app.actor()
                JOIN app.records t ON (t.workspace_id,t.id,t.created_by)=(s.workspace_id,s.task_id,s.owner_id)
                JOIN app.learning_proposals p ON p.id=s.proposal_id AND p.job_id=s.job_id AND p.status='CONFIRMED'
                JOIN app.learning_jobs j ON (j.id,j.workspace_id,j.owner_id,j.record_id,j.source_version)=(s.job_id,s.workspace_id,s.owner_id,r.id,r.latest)
                CROSS JOIN LATERAL jsonb_array_elements(s.source_refs) AS refs(ref)
                WHERE r.kind='REVIEW' AND t.id=($2::text)::uuid AND t.record_kind='TASK' AND t.trashed_at IS NULL
                  AND t.deleted_at IS NULL AND t.quarantined_at IS NULL AND j.task_kind='TASK_EXTRACT'
                  AND s.source_refs=jsonb_build_array(j.input_ref) AND app.learning_dependency_stamp($1,r.body) IS NOT NULL
                  AND t.visibility='OWNER_ONLY' AND t.sensitivity IN ('S2','S3') AND ($3::text IS NULL OR t.row_version::text=$3)
            )
            SELECT c.id,c.kind,c.latest,c.title,jsonb_agg(DISTINCT c.ref ORDER BY c.ref) AS refs FROM cited c
            WHERE EXISTS(SELECT 1 FROM app.learning_ref_info($1,c.ref))
            GROUP BY c.id,c.kind,c.latest,c.title ORDER BY c.id LIMIT 51`,[space,source,version??null,cursor??null]);
            const rows=records.rows.slice(0,50);
            return {items:rows.map(r=>({id:r.id,workspace_id:space,row_version:r.latest,projection_schema:'learning-link.v1',
                data:{kind:r.kind,title:r.title,reference:r.refs[0],references:r.refs}})),next_cursor:records.rows.length>50?rows[49].id:null};
        });
    });
}
