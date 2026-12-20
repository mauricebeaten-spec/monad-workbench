import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { saveSimpleAction } from '../../../packages/domain/actions.ts';
import { transaction } from '../../../packages/domain/database.ts';
import { pgReadOnly } from '../../../packages/domain/pg-admission.ts';
import { AppError } from '../../../packages/domain/security.ts';

const defs = createRequire(import.meta.url)('../../../contracts/domain.schema.json').$defs;
const uuid = { type: 'string', format: 'uuid' };
const uuidPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const noteParams = { type: 'object', additionalProperties: false, required: ['id'], properties: { id: uuid } };
const pageQuery = {
    type: 'object', additionalProperties: false, required: ['workspace_id'],
    properties: { workspace_id: uuid, cursor: uuid },
};
const detailQuery = {
    type: 'object', additionalProperties: false, required: ['workspace_id'],
    properties: {
        workspace_id: uuid, version: { type: 'string', pattern: '^[1-9][0-9]{0,9}$' },
        current_only: { type: 'string', enum: ['true', 'false'] },
    },
};
const createSchema = {
    type: 'object', additionalProperties: false, required: [...new Set([...defs.NoteCreate.required, 'meeting'])],
    properties: {
        ...defs.NoteCreate.properties,
        sensitivity: defs.Sensitivity, visibility: defs.Visibility,
        source_refs: { type: 'array', items: defs.SourceRef, maxItems: 50 },
        meeting: defs.MeetingPreparation,
    },
    $defs: {
        TimeValue: defs.TimeValue, DateOnly: defs.DateOnly, ZonedTime: defs.ZonedTime,
        TimeWindow: defs.TimeWindow, UnresolvedTime: defs.UnresolvedTime,
    },
};
const projectSchema = {
    ...defs.ProjectCreate,
    properties: { ...defs.ProjectCreate.properties, sensitivity: defs.Sensitivity, visibility: defs.Visibility },
};
const pageSize = 50;
type Sensitivity = 'S0' | 'S1' | 'S2' | 'S3';
type PageQuery = { workspace_id: string; cursor?: string };
type NoteQuery = { workspace_id: string; version?: string; current_only?: 'true' | 'false' };
type SourceRef = { source_id: string; source_version: string; locator: string; excerpt_hash?: string };
type Zoned = { kind: 'ZONED_DATETIME'; instant: string; local: string; tzid: string };
type TimeValue = Zoned | { kind: 'DATE_ONLY'; date: string; tzid: string }
    | { kind: 'TIME_WINDOW'; start: Zoned; end: Zoned; raw_text: string }
    | { kind: 'UNRESOLVED'; raw_text: string; missing_reason: string };
type MeetingPrep = { goal: string; time: TimeValue; participants: string[]; project_id: string | null };
type Create = {
    id: string; workspace_id: string; title: string; markdown: string; sensitivity: Sensitivity;
    visibility?: string; source_refs?: SourceRef[]; meeting: MeetingPrep;
};
type Patch = { base_version: number; title?: string; markdown?: string; visibility?: 'OWNER_ONLY' };
type Project = {
    workspace_id: string; name: string; goal: string; sensitivity: Sensitivity;
    visibility?: string; next_action?: string; blocked_reason?: string | null;
};
type TaskSummary = { id: string; title: string; state: string };
type NoteSummary = {
    id: string; workspace_id: string; version_no: number; version_id: string; title: string;
    goal: string; time_value: TimeValue; participants: string[]; project_id: string | null;
};
type DetailRow = NoteSummary & {
    markdown: string; source_refs: SourceRef[]; confirmed_tasks: (TaskSummary & { source_refs: SourceRef[] })[];
    previous_open_actions: TaskSummary[]; latest_job_id: string | null;
};
type ProjectRow = {
    id: string; workspace_id: string; row_version: number; name: string; goal: string;
    next_action: string; blocked_reason: string; sensitivity: Sensitivity; visibility: 'OWNER_ONLY' | 'WORKSPACE_MEMBERS';
    previous_open_actions: TaskSummary[];
};

const notFound = () => new AppError(404, 'NOT_FOUND');
function privateHeaders(reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store').header('Vary', 'Cookie, Authorization')
        .header('Referrer-Policy', 'no-referrer');
}
function checkText(value: string, required = false, multiline = false) {
    // Preserve the user's Markdown bytes, including line endings. PostgreSQL text must be valid Unicode.
    const controls = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Surrogate}]/u
        : /[\u0000-\u001f\u007f\p{Surrogate}]/u;
    if (controls.test(value) || (required && !value.trim())) throw new AppError(400, 'INVALID_REQUEST');
}
function checkTimes(value: TimeValue) {
    if (value.kind === 'TIME_WINDOW' || value.kind === 'UNRESOLVED') checkText(value.raw_text, true, true);
    if (value.kind === 'UNRESOLVED') checkText(value.missing_reason, true, true);
    if (value.kind === 'DATE_ONLY' || value.kind === 'ZONED_DATETIME') checkText(value.tzid, true);
    if (value.kind === 'TIME_WINDOW') { checkTimes(value.start); checkTimes(value.end); }
}
async function member(c: pg.PoolClient, space: string, lock = false) {
    const sql = lock ? 'SELECT app.document_lock_member($1) ok' : 'SELECT app.member($1) ok';
    if (!(await c.query(sql, [space])).rows[0].ok) throw notFound();
}
function strictQuery(req: FastifyRequest, allowed: string[]) {
    const params = new URL(req.url, 'http://localhost').searchParams;
    for (const key of params.keys()) {
        if (!allowed.includes(key) || params.getAll(key).length !== 1) throw new AppError(400, 'INVALID_REQUEST');
    }
}
function page<T extends { id: string }>(rows: T[]) {
    const items = rows.slice(0, pageSize);
    return { items, next_cursor: rows.length > pageSize ? items[items.length - 1].id : null };
}

const currentProject = `p.status IN ('ACTIVE','HOLD') AND (r.created_by=app.actor() OR r.visibility='WORKSPACE_MEMBERS')
    AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL`;
const privateTasks = `FROM app.meeting_task_sources s
    JOIN app.tasks t ON t.workspace_id=s.workspace_id AND t.id=s.task_id
    JOIN app.records r ON r.workspace_id=t.workspace_id AND r.id=t.id
    WHERE s.owner_id=app.actor() AND r.created_by=s.owner_id AND r.visibility='OWNER_ONLY'
      AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL`;
const openActions = `COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'title',r.title,'state',t.state)
    ORDER BY r.created_at,t.id) ${privateTasks} AND s.workspace_id=previous.workspace_id AND s.note_id=previous.id
    AND t.state IN ('INBOX','READY','IN_PROGRESS','WAITING','SUBMITTED')), '[]'::jsonb) AS previous_open_actions`;
const earlierOrder = 'earlier.order_at DESC,earlier.created_at DESC,earlier.id DESC';
const noteFields = `n.id,n.workspace_id,v.version_no,v.id AS version_id,v.title,
    v.goal,v.time_value,v.participants,v.project_id`;
const detailSql = `SELECT ${noteFields},v.markdown,COALESCE((
    SELECT jsonb_agg(CASE WHEN app.data_evidence_deleted(n.workspace_id,entry.ref)
      THEN jsonb_build_object('source_id',entry.ref->>'source_id','status','SOURCE_DELETED','label','来源已删除','locator','deleted')
      WHEN app.meeting_valid_material(n.workspace_id,entry.ref) THEN entry.ref ELSE jsonb_build_object('available',false) END ORDER BY entry.seq)
    FROM jsonb_array_elements(v.source_refs) WITH ORDINALITY entry(ref,seq)),'[]'::jsonb) AS source_refs,${openActions},
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'title',r.title,'state',t.state,'source_refs',s.source_refs)
        ORDER BY r.created_at,t.id) ${privateTasks}
        AND s.workspace_id=n.workspace_id AND s.note_id=n.id AND s.source_version<=v.version_no),'[]'::jsonb) AS confirmed_tasks,
    (SELECT j.id FROM app.meeting_jobs j WHERE j.note_id=n.id AND j.workspace_id=n.workspace_id AND j.owner_id=n.owner_id
        AND j.source_version=v.version_no ORDER BY j.created_at DESC,j.id DESC LIMIT 1) AS latest_job_id
    FROM app.meeting_notes n JOIN app.meeting_note_versions v
      ON v.note_id=n.id AND v.workspace_id=n.workspace_id AND v.owner_id=n.owner_id AND v.version_no=COALESCE($3::integer,n.latest)
    LEFT JOIN LATERAL (
        SELECT earlier.id,earlier.workspace_id FROM app.meeting_notes earlier
        JOIN app.projects p ON p.workspace_id=earlier.workspace_id AND p.id=earlier.project_id
        JOIN app.records r ON r.workspace_id=p.workspace_id AND r.id=p.id
        WHERE earlier.workspace_id=n.workspace_id AND earlier.owner_id=n.owner_id AND earlier.project_id=n.project_id
          AND ${currentProject} AND r.sensitivity<>'S3'
          AND (earlier.order_at,earlier.created_at,earlier.id)<(n.order_at,n.created_at,n.id)
        ORDER BY ${earlierOrder} LIMIT 1
    ) previous ON true
    WHERE n.workspace_id=$1 AND n.id=$2 AND n.owner_id=app.actor() AND app.member($1)
      AND (NOT $4::boolean OR n.latest=v.version_no)`;
const meetingListSql = `SELECT ${noteFields} FROM app.meeting_notes n JOIN app.meeting_note_versions v
      ON v.note_id=n.id AND v.workspace_id=n.workspace_id AND v.owner_id=n.owner_id AND v.version_no=n.latest
    WHERE n.workspace_id=$1 AND n.owner_id=app.actor() AND app.member($1) AND ($2::uuid IS NULL OR
      (n.order_at,n.created_at,n.id)<(SELECT a.order_at,a.created_at,a.id FROM app.meeting_notes a
        WHERE a.id=$2 AND a.workspace_id=$1 AND a.owner_id=app.actor()))
    ORDER BY n.order_at DESC,n.created_at DESC,n.id DESC LIMIT $3`;
const projectFields = `SELECT r.id,r.workspace_id,r.row_version,r.title AS name,r.sensitivity,r.visibility,p.goal,
    p.next_step_text AS next_action,p.blocker AS blocked_reason,${openActions}
    FROM app.projects p JOIN app.records r ON r.workspace_id=p.workspace_id AND r.id=p.id
    LEFT JOIN LATERAL (
        SELECT earlier.id,earlier.workspace_id FROM app.meeting_notes earlier
        WHERE earlier.workspace_id=p.workspace_id AND earlier.project_id=p.id AND earlier.owner_id=app.actor()
        ORDER BY ${earlierOrder} LIMIT 1
    ) previous ON true
    WHERE p.workspace_id=$1 AND app.member($1) AND ${currentProject}`;
const projectListSql = `${projectFields} AND r.sensitivity<>'S3' AND ($2::uuid IS NULL OR (r.created_at,r.id)<(
    SELECT a.created_at,a.id FROM app.records a JOIN app.projects anchor ON anchor.workspace_id=a.workspace_id AND anchor.id=a.id
    WHERE a.id=$2 AND a.workspace_id=$1 AND (a.created_by=app.actor() OR a.visibility='WORKSPACE_MEMBERS')
      AND a.sensitivity<>'S3' AND a.trashed_at IS NULL AND anchor.status IN ('ACTIVE','HOLD')))
    ORDER BY r.created_at DESC,r.id DESC LIMIT $3`;

function noteRecord(row: NoteSummary) {
    return {
        id: row.id, workspace_id: row.workspace_id, row_version: row.version_no, projection_schema: 'meeting-note.v1',
        data: {
            title: row.title, goal: row.goal, time: row.time_value, participants: row.participants,
            project_id: row.project_id, sensitivity: 'S2', visibility: 'OWNER_ONLY', version_id: row.version_id,
        },
    };
}
function projectRecord(row: ProjectRow) {
    return {
        id: row.id, workspace_id: row.workspace_id, row_version: row.row_version, projection_schema: 'project.v1',
        data: {
            name: row.name, goal: row.goal, next_action: row.next_action, blocked_reason: row.blocked_reason || null,
            sensitivity: row.sensitivity, visibility: row.visibility, previous_open_actions: row.previous_open_actions,
        },
    };
}
async function detail(c: pg.PoolClient, space: string, id: string, version: number | null, currentOnly: boolean) {
    const row = (await c.query<DetailRow>(detailSql, [space, id, version, currentOnly])).rows[0];
    if (!row) throw notFound();
    const basic = noteRecord(row);
    return {
        ...basic, data: {
            ...basic.data, markdown: row.markdown, source_refs: row.source_refs, confirmed_tasks: row.confirmed_tasks,
            previous_open_actions: row.previous_open_actions, latest_job_id: row.latest_job_id,
            source_ref: {
                source_id: row.id, source_version: String(row.version_no), locator: 'meeting/note',
                excerpt_hash: createHash('sha256').update(row.markdown).digest('hex'),
            },
        },
    };
}
async function save(c: pg.PoolClient, space: string, id: string, patch: boolean, key: string, body: Create | Patch) {
    try {
        const result = await c.query('SELECT app.save_meeting_note($1,$2,$3,$4,$5) AS version_no',
            [space, id, patch, key, JSON.stringify(body)]);
        return detail(c, space, id, result.rows[0].version_no, false);
    } catch (error) {
        const code = (error as { code?: string }).code;
        switch (code) {
            case 'PN400': throw new AppError(400, 'INVALID_MEETING');
            case 'PN404': throw notFound();
            case 'PN409': throw new AppError(409, 'VERSION_CONFLICT');
            case 'PN412': throw new AppError(409, 'IDEMPOTENCY_CONFLICT');
            case 'PN422': throw new AppError(422, 'INVALID_SOURCE_REFERENCE');
            default: throw error;
        }
    }
}

export function registerMeetingNotes(app: FastifyInstance, pool: pg.Pool, actor: (r: FastifyRequest) => Promise<string>,
    operation: (r: FastifyRequest) => string, daily=false) {
    const read = <T>(user: string, fn: (c: pg.PoolClient) => Promise<T>) => pgReadOnly(() => transaction(pool, user, fn));
    function operationKey(req: FastifyRequest) {
        const key = operation(req);
        if (!uuidPattern.test(key)) throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY');
        return key;
    }
    app.post<{ Body: Create }>('/api/v1/notes', { schema: { body: createSchema } }, async (req, reply) => {
        privateHeaders(reply);
        const user = await actor(req), key = operationKey(req), b = req.body;
        if (b.sensitivity !== 'S2' || (b.visibility !== undefined && b.visibility !== 'OWNER_ONLY')) {
            throw new AppError(403, 'MEETING_NOTE_PRIVATE');
        }
        checkText(b.title, true); checkText(b.markdown, false, true); checkText(b.meeting.goal, true, true);
        for (const p of b.meeting.participants) checkText(p, true);
        for (const ref of b.source_refs ?? []) { checkText(ref.source_version, true); checkText(ref.locator, true); }
        checkTimes(b.meeting.time);
        const value = await transaction(pool, user, c => save(c, b.workspace_id, b.id, false, key, b));
        return reply.code(201).send(value);
    });
    app.patch<{ Params: { id: string }; Body: Patch; Querystring: { workspace_id?: string } }>('/api/v1/notes/:id',
        { schema: {
            params: noteParams, body: {...defs.NotePatch,
                properties:{...defs.NotePatch.properties,visibility:{const:'OWNER_ONLY'}},
                required:daily?['base_version','visibility']:['base_version'],
                anyOf:[{required:['markdown']},{required:['title']}]},
            querystring: { type: 'object', additionalProperties: false, properties: { workspace_id: uuid } },
        } }, async (req, reply) => {
            privateHeaders(reply);
            const user = await actor(req), key = operationKey(req), id = req.params.id;
            strictQuery(req, ['workspace_id']);
            return transaction(pool, user, async c => {
                const row = (await c.query('SELECT workspace_id FROM app.meeting_notes WHERE id=$1 AND owner_id=app.actor() AND app.member(workspace_id)', [id])).rows[0];
                if (!row || (req.query.workspace_id && req.query.workspace_id.toLowerCase() !== row.workspace_id)) throw notFound();
                if (req.body.title !== undefined) checkText(req.body.title, true);
                if (req.body.markdown !== undefined) checkText(req.body.markdown, false, true);
                // Visibility is a checked access assertion. The version routine accepts only mutable note fields.
                const {visibility,...changes}=req.body;
                if(daily&&visibility!=='OWNER_ONLY')throw new AppError(403,'MEETING_NOTE_PRIVATE');
                return save(c, row.workspace_id, id, true, key, changes);
            });
        });
    app.get<{ Params: { id: string }; Querystring: NoteQuery }>('/api/v1/notes/:id',
        { schema: { params: noteParams, querystring: detailQuery } }, async (req, reply) => {
            privateHeaders(reply);
            const user = await actor(req), { workspace_id: space, version, current_only } = req.query;
            strictQuery(req, ['workspace_id', 'version', 'current_only']);
            if (version && Number(version) > 2147483647) throw new AppError(400, 'INVALID_REQUEST');
            return read(user, async c => {
                const value = await detail(c, space, req.params.id, version ? Number(version) : null, current_only === 'true');
                const current = (await c.query('SELECT latest FROM app.meeting_notes WHERE workspace_id=$1 AND id=$2 AND owner_id=app.actor()',
                    [space, req.params.id])).rows[0];
                if (!current || ((!version || current_only === 'true') && current.latest !== value.row_version)) throw notFound();
                return value;
            });
        });
    app.get<{ Querystring: PageQuery }>('/api/v1/meetings', { schema: { querystring: pageQuery } }, async (req, reply) => {
        privateHeaders(reply);
        const user = await actor(req), { workspace_id: space, cursor } = req.query;
        strictQuery(req, ['workspace_id', 'cursor']);
        return read(user, async c => {
            await member(c, space);
            const rows = (await c.query<NoteSummary>(meetingListSql, [space, cursor ?? null, pageSize + 1])).rows;
            await member(c, space);
            return page(rows.map(noteRecord));
        });
    });
    app.get<{ Querystring: PageQuery }>('/api/v1/projects', { schema: { querystring: pageQuery } }, async (req, reply) => {
        privateHeaders(reply);
        const user = await actor(req), { workspace_id: space, cursor } = req.query;
        strictQuery(req, ['workspace_id', 'cursor']);
        return read(user, async c => {
            await member(c, space);
            const rows = (await c.query<ProjectRow>(projectListSql, [space, cursor ?? null, pageSize + 1])).rows;
            await member(c, space);
            return page(rows.map(projectRecord));
        });
    });
    if (!daily) app.post<{ Body: Project }>('/api/v1/projects', { schema: { body: projectSchema } }, async (req, reply) => {
        privateHeaders(reply);
        const user = await actor(req), key = operationKey(req), b = req.body;
        checkText(b.name, true); checkText(b.goal, true, true);
        if (b.next_action) checkText(b.next_action, false, true);
        if (b.blocked_reason) checkText(b.blocked_reason, false, true);
        const value = await transaction(pool, user, async c => {
            await member(c, b.workspace_id, true);
            const project = await saveSimpleAction(c, user, b.workspace_id, 'meeting-project:' + key, {
                kind: 'PROJECT', title: b.name, content: '', visibility: b.visibility === 'WORKSPACE_MEMBERS' ? b.visibility : 'OWNER_ONLY',
                data: { goal: b.goal, next_step_text: b.next_action ?? '', blocker: b.blocked_reason ?? '' },
            }, undefined, b.sensitivity);
            const row = (await c.query<ProjectRow>(projectFields + ' AND p.id=$2', [b.workspace_id, project.id])).rows[0];
            if (!row) throw notFound();
            return projectRecord(row);
        });
        return reply.code(201).send(value);
    });
}
