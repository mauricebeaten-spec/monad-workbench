import {captureOptIn} from './capture-response';
import { createRequire } from 'node:module';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { transaction } from '../../../packages/domain/database.ts';
import { pgReadOnly } from '../../../packages/domain/pg-admission.ts';
import { AppError } from '../../../packages/domain/security.ts';
import { abilityStates, digestText, LearningEvidence, learningNotFound, type LearningKind, type SourceRef } from './learning-evidence.ts';
import { loadRecord, member, writeRecord, type Input, type Origin, type RecordRow } from './learning-record-service.ts';
export { appendConfirmedLearningExtension } from './learning-record-service.ts';

const defs = createRequire(import.meta.url)('../../../contracts/domain.schema.json').$defs;
const uuid = { type: 'string', format: 'uuid' };
const version = { type: 'string', pattern: '^[1-9][0-9]{0,9}$' };
const uuidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const object = (properties: Record<string, object>, required: string[] = Object.keys(properties)) =>
    ({ type: 'object', additionalProperties: false, properties, required });
const params = object({ id: uuid });
const detailQuery = object({ workspace_id: uuid, version, current_only: { type: 'string', enum: ['true', 'false'] } }, ['workspace_id']);
const writeQuery = object({ workspace_id: uuid }, []);
const pageSize = 50;
const domainSchema = (name: string) => ({ ...defs[name], $defs: {
    SourceRef: defs.SourceRef, Visibility: defs.Visibility, ManualLearningSection: defs.ManualLearningSection,
} });
const routes: { kind: LearningKind; path: string; create: string; patch?: string }[] = [
    { kind: 'LEARNING', path: '/api/v1/learning-items', create: 'LearningItem', patch: 'LearningPatch' },
    { kind: 'EXPERIMENT', path: '/api/v1/experiments', create: 'Experiment', patch: 'ExperimentPatch' },
    { kind: 'REVIEW', path: '/api/v1/reviews', create: 'LearningReview' },
];
type DetailQuery = { workspace_id: string; version?: string; current_only?: 'true' | 'false' };
type PageQuery = { workspace_id: string; cursor?: string; parent_id?: string };
type DetailRequest = { Params: { id: string }; Querystring: DetailQuery };
type WriteRequest = { Params: { id: string }; Body: Input; Querystring: { workspace_id?: string } };
function privateHeaders(reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store').header('Vary', 'Cookie, Authorization').header('Referrer-Policy', 'no-referrer');
}
function strictQuery(req: FastifyRequest, allowed: string[]) {
    const query = new URL(req.url, 'http://localhost').searchParams;
    for (const key of query.keys()) if (!allowed.includes(key) || query.getAll(key).length !== 1) throw new AppError(400, 'INVALID_REQUEST');
}
function envelope(row: RecordRow) {
    return {
        id: row.id, workspace_id: row.workspace_id, row_version: row.version_no,
        projection_schema: row.kind.toLowerCase() + '.v1',
        data: {
            kind: row.kind, title: row.body.title, visibility: 'OWNER_ONLY', sensitivity: 'S2', version_id: row.version_id,
            learning_type: row.body.learning_type, ability_state: row.body.ability_state, outcome_basis: row.body.outcome_basis,
        },
    };
}
async function allowedRefs(evidence: LearningEvidence, refs: SourceRef[] = []) {
    const results = [];
    for (const ref of refs) results.push(await evidence.visibleRef(ref));
    return results;
}
export async function projectDetail(c: pg.PoolClient, row: RecordRow) {
    const { workspace_id: space, body } = row;
    const basic = envelope(row);
    const evidence = new LearningEvidence(c, space);
    const observed = (await c.query<{ stamp: string; complete: boolean; refs: SourceRef[] }>(
        "SELECT o.stamp,o.complete,COALESCE((SELECT jsonb_agg(ref ORDER BY ref) FROM app.learning_record_refs($2::jsonb) refs(ref)),'[]'::jsonb) AS refs " +
        'FROM app.learning_observation($1,$2::jsonb) o', [space, body],
    )).rows[0];
    if (!observed) throw learningNotFound();
    const references = await evidence.summaries(observed.refs);
    const textRows = (await c.query<{ ordinal: number; field: string; origin: Origin; original: string }>(
        'SELECT ordinal,field,origin,original FROM app.learning_texts($1,$2::jsonb) p ' +
        "WHERE p.origin<>'AI_EXTENSION' OR app.learning_paragraph_visible($3,$1,$2::jsonb,p.ordinal) ORDER BY ordinal", [row.kind, body, space],
    )).rows;
    const paragraphs = textRows.map(p => ({
        ordinal: p.ordinal, field: p.field, content_origin: p.origin, text: p.original,
        reference: { source_id: row.id, source_version: String(row.version_no), locator: row.kind.toLowerCase() + '/paragraph/' + p.ordinal,
            excerpt_hash: digestText(p.original) },
    }));
    const sections = [];
    for (const section of body.sections) {
        if(section.source_deleted){
            sections.push({content_origin:section.content_origin,available:false,source_deleted:true,text:'',
                source_refs:[{available:false,status:'SOURCE_DELETED',label:'来源已删除'}]});
            continue;
        }
        if (section.content_origin === 'AI_EXTENSION') {
            const { rows } = await c.query('SELECT app.learning_dependency_stamp($1,$2::jsonb) AS stamp', [
                space, { source_refs: section.source_refs },
            ]);
            if (rows[0].stamp === null) {
                sections.push({ content_origin: section.content_origin, available: false, text: '', source_refs: [{ available: false }] });
                continue;
            }
        }
        sections.push({ ...section, source_refs: await allowedRefs(evidence, section.source_refs) });
    }
    const history = [];
    for (const h of body.ability_history ?? []) {
        const downward = abilityStates.indexOf(h.to_state) < abilityStates.indexOf(h.from_state);
        history.push({ ...h, evidence_refs: h.evidence_deleted?[{available:false,status:'SOURCE_DELETED',label:'证据已删除'}]:await allowedRefs(evidence, h.evidence_refs),
            evidence_status: h.evidence_deleted?'EVIDENCE_DELETED':await evidence.ability(h.to_state, h.evidence_refs, downward) });
    }
    const projectRef = body.project_ref ? await evidence.visibleRef(body.project_ref) : null;
    const parentRef = body.parent_ref ? await evidence.visibleRef(body.parent_ref) : null;
    const itemRef = body.learning_item_ref ? await evidence.visibleRef(body.learning_item_ref) : null;
    const { rows: related } = await c.query(
        'SELECT r.id,r.kind,r.latest AS row_version,v.body->>\'title\' AS title FROM app.learning_records r JOIN app.learning_versions v ' +
        'ON (r.workspace_id,r.owner_id,r.id,r.latest)=(v.workspace_id,v.owner_id,v.record_id,v.version_no) ' +
        'WHERE r.workspace_id=$1 AND r.owner_id=app.actor() AND app.member($1) AND EXISTS(SELECT 1 FROM ' +
        '(VALUES(v.body->\'parent_ref\'),(v.body->\'learning_item_ref\')) links(ref) WHERE ref->>\'source_id\'=$2::text ' +
        'AND ($3::boolean OR ref->>\'source_version\'=$4::text) AND EXISTS(SELECT 1 FROM app.learning_ref_info($1,ref))) ' +
        'ORDER BY r.created_at DESC,r.id DESC', [space, row.id, row.version_no === row.latest, String(row.version_no)],
    );
    const tasks = [];
    if (row.kind !== 'EXPERIMENT' && observed.complete) {
        const { rows } = await c.query<{ id: string; title: string; state: string; row_version: number; source_refs: SourceRef[] }>(
            'SELECT t.id,r.title,t.state,r.row_version,s.source_refs FROM app.learning_task_sources s ' +
            'JOIN app.tasks t ON t.workspace_id=s.workspace_id AND t.id=s.task_id ' +
            'JOIN app.records r ON r.workspace_id=t.workspace_id AND r.id=t.id AND r.created_by=s.owner_id ' +
            "JOIN app.learning_proposals p ON p.id=s.proposal_id AND p.job_id=s.job_id AND p.status='CONFIRMED' " +
            "JOIN app.learning_jobs j ON j.id=s.job_id AND j.task_kind='TASK_EXTRACT' AND j.owner_id=s.owner_id " +
            'AND j.workspace_id=s.workspace_id AND j.record_id=s.record_id AND j.source_version=s.source_version ' +
            'WHERE s.workspace_id=$1 AND s.record_id=$2 AND s.source_version=$3 AND s.owner_id=app.actor() AND app.member($1) ' +
            "AND r.record_kind='TASK' AND r.visibility='OWNER_ONLY' AND r.sensitivity IN ('S2','S3') AND r.trashed_at IS NULL AND r.deleted_at IS NULL " +
            "AND s.source_refs=jsonb_build_array(j.input_ref) AND EXISTS(SELECT 1 FROM app.learning_ref_info($1,j.input_ref) i " +
            "WHERE (i.source_kind='REVIEW' AND i.field='next_step') OR (i.source_kind='LEARNING' AND i.field='section')) " +
            'AND r.quarantined_at IS NULL ORDER BY r.created_at,t.id', [space, row.id, row.version_no],
        );
        for (const task of rows) tasks.push({ ...task, source_refs: await allowedRefs(evidence, task.source_refs) });
    }
    const status = history.at(-1)?.evidence_status ?? 'NO_EVIDENCE_REQUIRED';
    let latestJobId: string | null = null;
    if (observed.complete && row.version_no === row.latest && row.kind !== 'EXPERIMENT') {
        const { rows } = await c.query<{ id: string }>(
            'SELECT j.id FROM app.learning_jobs j JOIN app.learning_records r ON r.workspace_id=j.workspace_id ' +
            'AND r.owner_id=j.owner_id AND r.id=j.record_id AND r.latest=j.source_version ' +
            'JOIN app.memberships m ON m.workspace_id=r.workspace_id AND m.user_id=r.owner_id AND m.auth_epoch=j.member_epoch ' +
            'JOIN app.learning_proposals p ON p.job_id=j.id AND p.workspace_id=r.workspace_id AND p.owner_id=r.owner_id ' +
            "WHERE j.workspace_id=$1 AND r.id=$2 AND r.owner_id=app.actor() AND m.status='ACTIVE' AND app.member($1) " +
            'AND j.source_version=$3 AND j.dependency_stamp=$4 AND j.task_kind=ANY($5::text[]) AND EXISTS(' +
            'SELECT 1 FROM app.learning_ref_info($1,j.input_ref) i WHERE i.source_kind=r.kind AND i.field=$6) ' +
            "ORDER BY (p.status='PENDING') DESC,j.created_at DESC,j.id DESC LIMIT 1",
            [space, row.id, row.version_no, observed.stamp, row.kind === 'REVIEW' ? ['TASK_EXTRACT'] : ['KNOWLEDGE_QA','TASK_EXTRACT'],
                row.kind === 'REVIEW' ? 'next_step' : 'section'],
        );
        latestJobId = rows[0]?.id ?? null;
    }
    const finalObservation = (await c.query('SELECT stamp FROM app.learning_observation($1,$2::jsonb)', [space, body])).rows[0];
    if (!finalObservation) throw learningNotFound();
    if (observed.stamp !== finalObservation.stamp) throw new AppError(409, 'SOURCE_CHANGED');
    return {
        ...basic, data: {
            ...basic.data, content_origin: body.content_origin, scenario: body.scenario, sections, paragraphs, references,
            source_refs: await allowedRefs(evidence, body.source_refs), evidence_refs: await allowedRefs(evidence, body.evidence_refs),
            ability_history: history, evidence_status: status, related_records: related, confirmed_tasks: tasks, latest_job_id: latestJobId,
            project_ref: projectRef, linked_project_id: row.kind === 'LEARNING' && projectRef && 'source_id' in projectRef ? projectRef.source_id : null,
            project_id: row.kind === 'EXPERIMENT' && projectRef && 'source_id' in projectRef ? projectRef.source_id : null,
            parent_ref: parentRef, parent_id: parentRef && 'source_id' in parentRef ? parentRef.source_id : null,
            learning_item_ref: itemRef, learning_item_id: itemRef && 'source_id' in itemRef ? itemRef.source_id : null,
            hypothesis: body.hypothesis, method: body.method, outcome: body.outcome, outcome_basis: body.outcome_basis,
            what_worked: body.what_worked, actual_effect: body.actual_effect, deviation: body.deviation, next_step: body.next_step,
        },
    };
}
export function registerLearningRecords(app: FastifyInstance, pool: pg.Pool, actor: (req: FastifyRequest) => Promise<string>,
    operation: (req: FastifyRequest) => string, daily = false) {
    const read = <T>(user: string, fn: (client: pg.PoolClient) => Promise<T>) => pgReadOnly(() => transaction(pool, user, fn));
    function operationKey(req: FastifyRequest) {
        const key = operation(req);
        if (!uuidPattern.test(key)) throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY');
        return key;
    }
    async function update(req: FastifyRequest<WriteRequest>, reply: FastifyReply, kind: LearningKind, verb: 'PATCH' | 'ABILITY') {
        privateHeaders(reply);
        strictQuery(req, ['workspace_id']);
        const user = await actor(req), key = operationKey(req);
        return transaction(pool, user, async c => {
            const row = (await c.query<{ workspace_id: string }>(
                'SELECT workspace_id FROM app.learning_records WHERE id=$1 AND kind=$2 AND owner_id=app.actor() AND app.member(workspace_id)',
                [req.params.id, kind],
            )).rows[0];
            if (!row || (req.query.workspace_id && req.query.workspace_id.toLowerCase() !== row.workspace_id)) throw learningNotFound();
            return projectDetail(c, await writeRecord(c, user, row.workspace_id, kind, req.params.id, verb, key, req.body));
        });
    }
    for (const route of routes) {
        app.post<{ Body: Input }>(route.path, { schema: { body: domainSchema(route.create), querystring: object({}) } },
            async (req, reply) => {
                privateHeaders(reply); strictQuery(req, []);
                const user = await actor(req), key = operationKey(req);
                const value = await transaction(pool, user, async c => {
                    const row = await writeRecord(c, user, req.body.workspace_id!, route.kind, null, 'CREATE', key, req.body);
                    const data = await projectDetail(c, row);
                    return route.kind==='LEARNING' && process.env.MWB_DAILY_CORE_WRITES==='1' && captureOptIn(req.headers)
                        ? {...data,owner_id:row.owner_id} : data;
                });
                return reply.code(201).send(value);
            });
        if (route.patch) app.patch<WriteRequest>(route.path + '/:id', {
            schema: { params, querystring: writeQuery, body: domainSchema(route.patch) },
        }, (req, reply) => update(req, reply, route.kind, 'PATCH'));
        if (route.kind === 'LEARNING') app.post<WriteRequest>(route.path + '/:id/ability', {
            schema: { params, querystring: writeQuery, body: domainSchema('AbilityChange') },
        }, (req, reply) => update(req, reply, 'LEARNING', 'ABILITY'));
        app.get<DetailRequest>(route.path + '/:id', { schema: { params, querystring: detailQuery } }, async (req, reply) => {
            privateHeaders(reply); strictQuery(req, ['workspace_id', 'version', 'current_only']);
            const user = await actor(req), { workspace_id: space, current_only, version: v } = req.query;
            if (v && Number(v) > 2147483647) throw new AppError(400, 'INVALID_REQUEST');
            return read(user, async c => {
                const load = () => loadRecord(c, space, req.params.id, route.kind, v ? Number(v) : null, current_only === 'true');
                let row = await load();
                for (let attempt = 0; attempt < 2; attempt++) {
                    const value = await projectDetail(c, row);
                    const current = await load();
                    if (row.version_id === current.version_id) return value;
                    row = current;
                }
                throw new AppError(409, 'SOURCE_CHANGED');
            });
        });
        const pageFields = { workspace_id: uuid, cursor: uuid, ...(route.kind === 'REVIEW' ? { parent_id: uuid } : {}) };
        app.get<{ Querystring: PageQuery }>(route.path, { schema: { querystring: object(pageFields, ['workspace_id']) } }, async (req, reply) => {
            privateHeaders(reply); strictQuery(req, Object.keys(pageFields));
            const user = await actor(req), { workspace_id: space, cursor, parent_id: parent } = req.query;
            return read(user, async c => {
                await member(c, space);
                if (parent) await loadRecord(c, space, parent);
                const records = (await c.query<RecordRow>(
                    'SELECT r.id,r.workspace_id,r.owner_id,r.kind,r.latest,v.version_no,v.id AS version_id,v.body FROM app.learning_records r ' +
                    'JOIN app.learning_versions v ON (r.workspace_id,r.owner_id,r.id,r.latest)=(v.workspace_id,v.owner_id,v.record_id,v.version_no) ' +
                    'WHERE r.workspace_id=$1 AND r.owner_id=app.actor() AND app.member($1) AND r.kind=$2 ' +
                    'AND ($3::uuid IS NULL OR (r.created_at,r.id)<(SELECT a.created_at,a.id FROM app.learning_records a WHERE a.id=$3 AND ' +
                    'a.workspace_id=$1 AND a.owner_id=app.actor() AND a.kind=$2)) ' +
                    "AND ($4::uuid IS NULL OR v.body->>'parent_id'=($4::uuid)::text) ORDER BY r.created_at DESC,r.id DESC LIMIT $5",
                    [space, route.kind, cursor ?? null, parent ?? null, pageSize + 1],
                )).rows;
                await member(c, space);
                return { items: records.slice(0, pageSize).map(envelope), next_cursor: records.length > pageSize ? records[pageSize - 1].id : null };
            });
        });
    }
}
