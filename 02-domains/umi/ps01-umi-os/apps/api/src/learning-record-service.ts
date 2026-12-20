import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { AppError, payloadHash } from '../../../packages/domain/security.ts';
import { abilityStates, currentProjectRef, digestText, LearningEvidence, learningNotFound, lockReferences,
    type Ability, type LearningKind, type SourceRef } from './learning-evidence.ts';

export type Origin = 'COURSE_SOURCE' | 'PERSONAL_UNDERSTANDING' | 'AI_EXTENSION';
export type Section = { content_origin: Origin; text: string; link?: string; source_refs?: SourceRef[];
    provider?: 'FAKE'|'QWEN'; draft_provider?: 'QWEN'; confirmation_id?: string; source_deleted?: boolean };
type History = { from_state: Ability; to_state: Ability; actor: string; at: string; reason: string; evidence_refs: SourceRef[]; evidence_deleted?: boolean };
export type Snapshot = {
    title: string; sensitivity: 'S2'; visibility: 'OWNER_ONLY'; sections: Section[]; source_refs: SourceRef[];
    learning_type?: string; content_origin?: Origin; ability_state?: Ability; ability_history?: History[];
    linked_project_id?: string | null; project_id?: string | null; project_ref?: SourceRef | null;
    learning_item_id?: string | null; learning_item_ref?: SourceRef | null; scenario?: string;
    hypothesis?: string; method?: string; outcome?: string; outcome_basis?: 'MEASURED' | 'ESTIMATED' | 'NOT_MEASURED';
    parent_id?: string; parent_ref?: SourceRef; evidence_refs?: SourceRef[];
    what_worked?: string; actual_effect?: string; deviation?: string; next_step?: string;
};
// Public route schemas validate each operation's exact fields before a request enters this service.
export type Input = Partial<Omit<Snapshot, 'visibility' | 'sensitivity'>> & {
    workspace_id?: string; sensitivity?: string; visibility?: string; text?: string; link?: string;
    section?: Section; base_version?: number; reason?: string;
};
export type RecordRow = { id: string; workspace_id: string; owner_id: string; kind: LearningKind;
    latest: number; version_no: number; version_id: string; body: Snapshot };
type Verb = 'CREATE' | 'PATCH' | 'ABILITY' | 'CONFIRM_EXTENSION';
const invalid = () => new AppError(400, 'INVALID_REQUEST');
const conflict = () => new AppError(409, 'VERSION_CONFLICT');
export function checkText(text: string, required = true, multiline = true) {
    const bad = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Surrogate}]/u : /[\u0000-\u001f\u007f\p{Surrogate}]/u;
    if (typeof text !== 'string' || bad.test(text) || required && !text.trim()) throw invalid();
}
export async function member(c: pg.PoolClient, space: string, lock = false) {
    const { rows } = await c.query(lock ? 'SELECT app.document_lock_member($1) AS ok' : 'SELECT app.member($1) AS ok', [space]);
    if (!rows[0].ok) throw learningNotFound();
}
export async function loadRecord(c: pg.PoolClient, space: string, id: string, kind: LearningKind | null = null,
    version: number | null = null, currentOnly = false): Promise<RecordRow> {
    const result = await c.query<RecordRow>(
        'SELECT r.id,r.workspace_id,r.owner_id,r.kind,r.latest,v.id AS version_id,v.version_no,v.body ' +
        'FROM app.learning_records r JOIN app.learning_versions v ON v.workspace_id=r.workspace_id AND v.owner_id=r.owner_id ' +
        'AND v.record_id=r.id AND v.version_no=COALESCE($4::integer,r.latest) ' +
        'WHERE r.workspace_id=$1 AND r.id=$2 AND r.owner_id=app.actor() AND app.member($1) ' +
        'AND ($3::text IS NULL OR r.kind=$3) AND (NOT $5::boolean OR r.latest=v.version_no)', [space, id, kind, version, currentOnly],
    );
    if (!result.rows[0]) throw learningNotFound();
    return result.rows[0];
}
async function lockedRecord(c: pg.PoolClient, space: string, id: string, kind: LearningKind | null = null) {
    if (!(await c.query('SELECT app.learning_lock_record($1,$2) AS ok', [space, id])).rows[0].ok) throw learningNotFound();
    return loadRecord(c, space, id, kind);
}
function recordTitleRef(row: RecordRow): SourceRef {
    return { source_id: row.id, source_version: String(row.version_no), locator: row.kind.toLowerCase() + '/paragraph/0',
        excerpt_hash: digestText(row.body.title) };
}
async function receipt(c: pg.PoolClient, space: string, key: string, fingerprint: string) {
    await member(c, space, true);
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended(app.actor()||':learning:'||$1::text,0))", [key]);
    const { rows } = await c.query<{ workspace_id: string; record_id: string; version_no: number; request_hash: string }>(
        'SELECT workspace_id,record_id,version_no,request_hash FROM app.learning_versions WHERE owner_id=app.actor() AND operation_key=$1', [key],
    );
    if (rows[0] && (rows[0].workspace_id !== space.toLowerCase() || rows[0].request_hash !== fingerprint))
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT');
    return rows[0];
}
async function publish(c: pg.PoolClient, space: string, id: string, kind: LearningKind, previous: number,
    key: string, fingerprint: string, verb: Verb, body: Snapshot) {
    try {
        const row = (await c.query<{ id: string; version_no: number }>(
            'SELECT id,version_no FROM app.publish_learning_version($1,$2,$3,$4,$5,$6,$7,$8::jsonb)',
            [space, id, kind, previous, key, fingerprint, verb, body],
        )).rows[0];
        return { id, versionId: row.id, version: row.version_no };
    } catch (error) {
        switch ((error as { code?: string }).code) {
            case 'PL400': throw invalid();
            case 'PL404': throw learningNotFound();
            case 'PL409': throw conflict();
            case 'PL422': {
                const code = (error as Error).message;
                const known = ['INVALID_SOURCE_REFERENCE', 'INVALID_ABILITY_TRANSITION', 'INSUFFICIENT_ABILITY_EVIDENCE',
                    'INVALID_EXPERIMENT_OUTCOME', 'MEASUREMENT_EVIDENCE_REQUIRED', 'INVALID_REVIEW_PARENT'];
                throw new AppError(422, known.includes(code) ? code : 'INVALID_SOURCE_REFERENCE');
            }
            case '23505': throw new AppError(409, 'IDEMPOTENCY_CONFLICT');
            default: throw error;
        }
    }
}
function manualSection(section: Section, refs: SourceRef[]): Section {
    if (!['COURSE_SOURCE', 'PERSONAL_UNDERSTANDING'].includes(section.content_origin)) throw new AppError(422, 'INVALID_CONTENT_ORIGIN');
    checkText(section.text, !section.link);
    if (section.link) checkText(section.link, true, false);
    return { content_origin: section.content_origin, text: section.text, ...(section.link ? { link: section.link } : {}), source_refs: refs };
}
async function project(c: pg.PoolClient, space: string, body: Snapshot, id: string | null, name: 'linked_project_id' | 'project_id') {
    const ref = id ? await currentProjectRef(c, space, id) : null;
    body[name] = ref?.source_id ?? null;
    body.project_ref = ref;
}
async function experiment(c: pg.PoolClient, space: string, body: Snapshot, input: Input, evidence: LearningEvidence) {
    for (const field of ['hypothesis', 'method', 'outcome', 'scenario'] as const) {
        if (input[field] !== undefined) {
            checkText(input[field], field === 'hypothesis' || field === 'method');
            body[field] = input[field];
        }
    }
    if (input.project_id !== undefined) await project(c, space, body, input.project_id, 'project_id');
    if (input.learning_item_id !== undefined) {
        const item = input.learning_item_id ? await lockedRecord(c, space, input.learning_item_id, 'LEARNING') : null;
        body.learning_item_id = item?.id ?? null;
        body.learning_item_ref = item ? recordTitleRef(item) : null;
    }
    if (input.evidence_refs !== undefined) body.evidence_refs = await evidence.canonicalRefs(input.evidence_refs);
    if (input.outcome_basis !== undefined) body.outcome_basis = input.outcome_basis;
    if (!body.hypothesis || !body.method || !body.outcome_basis) throw invalid();
    if (body.outcome_basis === 'NOT_MEASURED') {
        if (body.outcome?.trim()) throw new AppError(422, 'INVALID_EXPERIMENT_OUTCOME');
        body.outcome = '';
    } else {
        if (!body.outcome?.trim()) throw new AppError(422, 'INVALID_EXPERIMENT_OUTCOME');
        if (body.outcome_basis === 'MEASURED') {
            await lockReferences(c, space, body.evidence_refs ?? []);
            if (!await evidence.measurement(body.evidence_refs ?? [])) throw new AppError(422, 'MEASUREMENT_EVIDENCE_REQUIRED');
        }
    }
}
async function changeAbility(c: pg.PoolClient, owner: string, body: Snapshot, input: Input, evidence: LearningEvidence) {
    const old = body.ability_state!, target = input.ability_state!, reason = input.reason!;
    checkText(reason);
    const delta = abilityStates.indexOf(target) - abilityStates.indexOf(old);
    if (delta === 0 || delta > 1) throw new AppError(422, 'INVALID_ABILITY_TRANSITION');
    const refs = await evidence.canonicalRefs(input.evidence_refs ?? []);
    const status = await evidence.ability(target, refs, delta < 0);
    if (status === 'INSUFFICIENT' || status === 'UNAVAILABLE') throw new AppError(422, 'INSUFFICIENT_ABILITY_EVIDENCE');
    const at = (await c.query<{ at: Date }>('SELECT clock_timestamp() AS at')).rows[0].at.toISOString();
    body.ability_state = target;
    body.ability_history = [...body.ability_history ?? [], { from_state: old, to_state: target, actor: owner, at, reason, evidence_refs: refs }];
}
async function makeReview(c: pg.PoolClient, space: string, body: Snapshot, input: Input, evidence: LearningEvidence) {
    const parent = await lockedRecord(c, space, input.parent_id!);
    if (parent.kind === 'REVIEW') throw new AppError(422, 'INVALID_REVIEW_PARENT');
    if (parent.version_no !== input.base_version) throw conflict();
    body.parent_id = parent.id;
    body.parent_ref = recordTitleRef(parent);
    body.evidence_refs = await evidence.canonicalRefs(input.evidence_refs ?? []);
    for (const field of ['what_worked', 'actual_effect', 'deviation', 'next_step'] as const) {
        checkText(input[field]!, field !== 'next_step');
        body[field] = input[field];
    }
}
export async function writeRecord(c: pg.PoolClient, owner: string, space: string, kind: LearningKind,
    target: string | null, verb: 'CREATE' | 'PATCH' | 'ABILITY', key: string, input: Input) {
    const hash = payloadHash({ space, kind, target, verb, input });
    const prior = await receipt(c, space, key, hash);
    if (prior) return loadRecord(c, space, prior.record_id, kind, prior.version_no);
    const row = target ? await lockedRecord(c, space, target, kind) : null;
    if (row && input.base_version !== row.version_no) throw conflict();
    if (input.visibility !== undefined && input.visibility !== 'OWNER_ONLY' || input.sensitivity !== undefined && input.sensitivity !== 'S2')
        throw new AppError(403, 'LEARNING_RECORD_PRIVATE');
    if (input.title !== undefined) checkText(input.title, true, false);
    const evidence = new LearningEvidence(c, space);
    const firstLine = (input.hypothesis ?? input.what_worked ?? '').trim().split(/[\r\n]/, 1)[0];
    const body: Snapshot = row?.body ?? {
        title: input.title ?? Array.from(firstLine).slice(0, 120).join(''),
        sensitivity: 'S2', visibility: 'OWNER_ONLY', sections: [], source_refs: [],
    };
    if (input.title !== undefined) body.title = input.title;
    if (input.source_refs !== undefined) body.source_refs = await evidence.canonicalRefs(input.source_refs);
    if (kind === 'REVIEW') {
        await makeReview(c, space, body, input, evidence);
    } else if (kind === 'EXPERIMENT') {
        await experiment(c, space, body, input, evidence);
    } else if (verb === 'ABILITY') {
        await changeAbility(c, owner, body, input, evidence);
    } else {
        if (!row) {
            if (input.ability_state !== 'SEEN') throw new AppError(422, 'INVALID_INITIAL_STATE');
            if (input.content_origin === 'AI_EXTENSION') throw new AppError(422, 'INVALID_CONTENT_ORIGIN');
            body.learning_type = input.learning_type; body.content_origin = input.content_origin;
            body.ability_state = 'SEEN'; body.ability_history = [];
            if (input.text?.length || input.link) body.sections.push(manualSection({
                content_origin: input.content_origin!, text: input.text ?? '', link: input.link,
            }, body.source_refs));
        } else if (input.section) {
            const sectionRefs = input.section.source_refs !== undefined ? await evidence.canonicalRefs(input.section.source_refs)
                : input.source_refs !== undefined ? body.source_refs : [];
            body.sections = [...body.sections, manualSection(input.section, sectionRefs)];
        }
        if (input.scenario !== undefined) { checkText(input.scenario, false); body.scenario = input.scenario; }
        if (input.linked_project_id !== undefined) await project(c, space, body, input.linked_project_id, 'linked_project_id');
    }
    const published = await publish(c, space, row?.id ?? randomUUID(), kind, row?.version_no ?? 0, key, hash, verb, body);
    return loadRecord(c, space, published.id, kind, published.version);
}
export async function appendConfirmedLearningExtension(c: pg.PoolClient, input: {
    workspaceId: string; ownerId: string; recordId: string; baseVersion: number; text: string; sourceRefs?: SourceRef[]; confirmationId?: string;
    draftProvider?: 'QWEN'; liveProvider?: true;
}) {
    const { workspaceId: space, recordId: id, confirmationId: confirmation, baseVersion, text } = input;
    if (!confirmation || !input.sourceRefs?.length) throw invalid();
    checkText(text);
    const row = await lockedRecord(c, space, id, 'LEARNING');
    if (row.owner_id !== input.ownerId) throw learningNotFound();
    const hash = payloadHash(input);
    const prior = (await c.query<{ id: string; version_no: number; request_hash: string }>(
        'SELECT id,version_no,request_hash FROM app.learning_versions WHERE workspace_id=$1 AND record_id=$2 ' +
        "AND owner_id=app.actor() AND action='CONFIRM_EXTENSION' AND body->'sections'->-1->>'confirmation_id'=$3",
        [space, row.id, confirmation],
    )).rows[0];
    if (prior) {
        if (prior.request_hash !== hash) throw new AppError(409, 'CONFIRMATION_MISMATCH');
        return { id: row.id, versionId: prior.id, version: prior.version_no };
    }
    if (row.version_no !== baseVersion) throw conflict();
    await lockReferences(c, space, input.sourceRefs);
    const section: Section = { content_origin: 'AI_EXTENSION', text, provider: input.liveProvider?'QWEN':'FAKE', confirmation_id: confirmation, source_refs: input.sourceRefs,
        ...(input.draftProvider?{draft_provider:input.draftProvider}:{}) };
    const body = { ...row.body, sections: [...row.body.sections, section] };
    // The externally visible proposal UUID is a provenance key. Human
    // Idempotency-Key values occupy a separate namespace from this internal write.
    return publish(c, space, id, 'LEARNING', baseVersion, randomUUID(), hash, 'CONFIRM_EXTENSION', body);
}
