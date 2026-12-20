-- Preserve the existing per-record predicate and verify document-containing batches.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE FUNCTION app.purge_restore_applied(note uuid,operation uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH members AS (
     SELECT t.actor,'R:'||t.workspace_id::text||':'||t.record_id::text AS item,true AS complete,false AS document
     FROM app.purge_tombstones t WHERE t.preview_id=operation
     UNION ALL
     SELECT d.owner_id,'D:'||d.workspace_id::text||':'||d.object_id::text,
         d.status='DELETED' AND d.completed_at IS NOT NULL
             AND NOT EXISTS(SELECT 1 FROM app.document_files f WHERE f.id=d.object_id)
             AND NOT EXISTS(SELECT 1 FROM app.document_uploads u WHERE u.document_id=d.object_id)
             AND NOT EXISTS(SELECT 1 FROM app.data_deletion_files f WHERE f.deletion_id=d.id),
         true
     FROM app.data_deletions d
     JOIN app.data_deletion_tombstones t ON t.deletion_id=d.id
        AND (t.object_kind,t.object_id,t.workspace_id,t.owner_id,t.base_version)=
            (d.object_kind,d.object_id,d.workspace_id,d.owner_id,d.base_version)
     WHERE d.object_kind='DOCUMENT' AND d.preview_key=d.confirm_key
        AND d.preview_key=substring(encode(sha256(convert_to(
           'trash-document/v1/'||operation::text||'/'||d.object_id::text,'UTF8')),'hex'),1,32)::uuid
 )
 SELECT EXISTS(SELECT 1 FROM app.purge_tombstones WHERE record_id=note AND preview_id=operation)
    OR EXISTS (
     SELECT 1 FROM members GROUP BY actor
     HAVING bool_and(complete) AND bool_or(document)
        AND substring(encode(sha256(convert_to(
          'trash-confirmation/v2/'||operation::text||'/'||actor||chr(10)||
          string_agg(item,chr(10) ORDER BY item COLLATE "C"),'UTF8')),'hex'),1,32)::uuid=note
    )
 $$;
COMMIT;
