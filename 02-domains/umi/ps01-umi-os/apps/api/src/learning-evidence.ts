import { createHash } from 'node:crypto';
import type pg from 'pg';
import { AppError } from '../../../packages/domain/security.ts';

export type SourceRef = { source_id: string; source_version: string; locator: string; excerpt_hash?: string };
export type LearningKind = 'LEARNING' | 'EXPERIMENT' | 'REVIEW';
export const abilityStates = ['SEEN', 'EXPLAINABLE', 'PRACTICED', 'DELIVERABLE', 'REUSABLE'] as const;
export type Ability = typeof abilityStates[number];
export type EvidenceStatus = 'VERIFIED' | 'UNAVAILABLE' | 'NO_EVIDENCE_REQUIRED' | 'INSUFFICIENT';
type Info = {
    source_kind: LearningKind | 'TASK' | 'PROJECT' | 'DOCUMENT' | 'MEETING';
    field: string; original: string; measured: boolean; delivered: boolean; practice: boolean; explainable: boolean;
    project_id: string | null; scenario: string | null; proof_refs: SourceRef[]; stamp: string;
};
export const digestText = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
export const refKey = (ref: SourceRef) => JSON.stringify([ref.source_id.toLowerCase(), ref.source_version, ref.locator, ref.excerpt_hash ?? '']);
export const learningNotFound = () => new AppError(404, 'NOT_FOUND');
export async function resolveEvidence(c: pg.PoolClient, space: string, ref: SourceRef): Promise<Info | null> {
    return (await c.query<Info>('SELECT * FROM app.learning_ref_info($1,$2::jsonb) WHERE NOT app.data_evidence_deleted($1,$2::jsonb)', [space, ref])).rows[0] ?? null;
}
export async function lockReferences(c: pg.PoolClient, space: string, refs: SourceRef[]) {
    if (!refs.length) return;
    const { rows } = await c.query('SELECT app.learning_lock_dependencies($1,$2::jsonb) AS ok', [space, { source_refs: refs }]);
    if (!rows[0].ok) throw new AppError(422, 'INVALID_SOURCE_REFERENCE');
}
export async function currentProjectRef(c: pg.PoolClient, space: string, id: string): Promise<SourceRef> {
    if (!(await c.query('SELECT app.meeting_lock_project($1,$2) AS ok', [space, id])).rows[0].ok) throw learningNotFound();
    const row = (await c.query('SELECT id,row_version,title FROM app.records WHERE workspace_id=$1 AND id=$2', [space, id])).rows[0];
    if (!row) throw learningNotFound();
    return { source_id: row.id, source_version: String(row.row_version), locator: 'project/title', excerpt_hash: digestText(row.title) };
}
export class LearningEvidence {
    private readonly info = new Map<string, Info | null>();
    constructor(private readonly client: pg.PoolClient, private readonly space: string) {}
    async load(ref: SourceRef) {
        const key = refKey(ref);
        if (!this.info.has(key)) this.info.set(key, await resolveEvidence(this.client, this.space, ref));
        return this.info.get(key) ?? null;
    }
    async preload(refs: SourceRef[]) {
        const pending = [...new Map(refs.filter(ref => !this.info.has(refKey(ref))).map(ref => [refKey(ref), ref])).values()];
        if (!pending.length) return;
        const rows = (await this.client.query<Info & { ordinal: number }>(
            'SELECT t.n::integer AS ordinal,i.* FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY t(ref,n) ' +
            'LEFT JOIN LATERAL app.learning_ref_info($1,t.ref) i ON NOT app.data_evidence_deleted($1,t.ref)', [this.space, JSON.stringify(pending)],
        )).rows;
        for (const row of rows) this.info.set(refKey(pending[row.ordinal - 1]), row.source_kind ? row : null);
    }
    async canonicalRefs(refs: SourceRef[]) {
        await lockReferences(this.client, this.space, refs);
        await this.preload(refs);
        const result: SourceRef[] = [];
        for (const ref of refs) {
            const info = await this.load(ref);
            if (!info) throw new AppError(422, 'INVALID_SOURCE_REFERENCE');
            result.push({ ...ref, source_id: ref.source_id.toLowerCase(), excerpt_hash: digestText(info.original) });
        }
        return result;
    }
    async visibleRef(ref: SourceRef) {
        if(await this.load(ref))return ref;
        return this.unavailable(ref);
    }
    private async unavailable(ref: SourceRef) {
        const {rows}=await this.client.query('SELECT app.data_evidence_deleted($1,$2::jsonb) AS deleted',[this.space,ref]);
        return rows[0]?.deleted?{available:false as const,status:'SOURCE_DELETED',label:'来源已删除'}:{available:false as const};
    }
    async summaries(refs: SourceRef[]) {
        const distinct = [...new Map(refs.map(ref => [refKey(ref), ref])).values()];
        await this.preload(distinct);
        const results = [];
        for (const ref of distinct) {
            const info = await this.load(ref);
            results.push(info ? {
                available: true, reference: ref, kind: info.source_kind, field: info.field, text: info.original,
            } : await this.unavailable(ref));
        }
        return results;
    }
    async measurement(refs: SourceRef[]) {
        return (await this.ability('MEASURED', refs)) === 'VERIFIED';
    }
    async ability(state: Ability | 'MEASURED', refs: SourceRef[], downgrade = false): Promise<EvidenceStatus> {
        const { rows } = await this.client.query<{ status: EvidenceStatus }>(
            'SELECT app.learning_evidence_status($1,$2,$3::jsonb,$4) AS status', [this.space, state, JSON.stringify(refs), downgrade],
        );
        return rows[0].status;
    }
}
