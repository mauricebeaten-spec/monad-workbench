import type pg from 'pg';
import {AppError} from '../../../packages/domain/security';

export async function captureRule(c:pg.PoolClient,key:string,source:string,result:{id:string;row_version:number}){
  // Even a historical replay must still refer to the active rule on the same task.
  const rule=(await c.query(`SELECT j.id,j.row_version,j.workspace_id,j.source_id,j.enabled,j.anchor,j.offset_minutes,
    j.absolute_at,j.importance,j.timezone,j.user_id,op.operation_id AS operation_key,o.operation_id AS task_key
    FROM app.reminder_rules j
    JOIN app.reminder_operations op ON op.user_id=j.user_id AND op.operation_id=$1 AND op.result_id=j.id
    JOIN app.operations o ON o.actor=j.user_id AND o.operation_id=$2 AND o.workspace_id=j.workspace_id
      AND o.response->>'id'=j.source_id::text
    JOIN app.tasks t ON t.id=j.source_id AND t.workspace_id=j.workspace_id AND t.reminder_at=j.absolute_at
    JOIN app.records r ON r.workspace_id=j.workspace_id AND r.id=t.id AND r.created_by=j.user_id
    WHERE j.user_id=app.actor() AND j.id=$3 AND j.row_version=$4 AND j.legacy_intent
      AND j.enabled AND j.completed_at IS NULL AND r.trashed_at IS NULL AND r.deleted_at IS NULL
      AND r.quarantined_at IS NULL`,[key,source,result.id,result.row_version])).rows[0];
  if(!rule)throw new AppError(409,'VERSION_CONFLICT');
  return rule;
}
