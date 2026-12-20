-- SELECT ... FOR UPDATE evaluates UPDATE RLS as well as SELECT RLS. Restore
-- replay must lock an identity even when the old snapshot revoked its creator.
-- Authority is minted only by private cleanup, never by a caller-set GUC.
CREATE POLICY records_cleanup_lock ON app.records FOR UPDATE
 USING(app.purge_identity_context(workspace_id,id,'DELETE') OR app.purge_identity_context(workspace_id,id,'RESTORE'))
 WITH CHECK(app.purge_identity_context(workspace_id,id,'DELETE') OR app.purge_identity_context(workspace_id,id,'RESTORE'));
