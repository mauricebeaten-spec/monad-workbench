import type pg from 'pg';
import {AppError} from '../../../packages/domain/security.ts';
import {documentLifecycleJoin,documentTrashed} from '../../../packages/domain/document-lifecycle';
import type {SourceRef} from '../../../packages/domain/meeting-drafts.ts';

export const denyAiSource = () => new AppError(403, 'AI_SOURCE_EXTERNAL_DENIED');

const invalidSelection = new Set(['INVALID_LEARNING_SOURCE', 'INVALID_MEETING_SOURCE', 'NOT_FOUND', 'STALE_PROPOSAL']);

export async function checkExternalSelection<T>(read: Promise<T>): Promise<T> {
    try { return await read; }
    catch (error) {
        if (error instanceof AppError && invalidSelection.has(error.code)) throw denyAiSource();
        throw error;
    }
}

export async function checkDocumentSources(client: pg.PoolClient, space: string, refs: SourceRef[], paragraph: string) {
    if (!refs.length) return;
    // Compare within the already-authorized versions. Only the Boolean leaves
    // Postgres. No extracted text or attachment bytes enter the model payload.
    const {rows} = await client.query<{blocked:boolean}>(String.raw`
        SELECT EXISTS (
            SELECT 1 FROM jsonb_array_elements($2::jsonb) AS related(ref)
            JOIN app.document_versions v ON v.workspace_id=$1 AND v.owner_id=app.actor()
                AND v.document_id::text=lower(ref->>'source_id') AND v.version_no::text=ref->>'source_version'
            JOIN app.document_uploads u ON u.id=v.id AND u.owner_id=v.owner_id AND u.workspace_id=v.workspace_id AND u.completed
            JOIN app.document_files d ON (d.workspace_id,d.id,d.owner_id)=(v.workspace_id,v.document_id,v.owner_id)
            ${documentLifecycleJoin}
            WHERE ${documentTrashed} OR u.sensitivity='S3' OR (
                v.extracted->>'status'='TEXT' AND regexp_replace($3,'[[:space:]]+','','g') =
                (SELECT regexp_replace(string_agg(f->>'text','' ORDER BY n),'[[:space:]]+','','g')
                    FROM jsonb_array_elements(v.extracted->'fragments') WITH ORDINALITY AS fragments(f,n))
            )
        ) AS blocked
    `, [space, JSON.stringify(refs), paragraph]);
    if (rows[0].blocked) throw denyAiSource();
}
