import type pg from 'pg';
import { DateTime } from 'luxon';
import type { ActionKind, ActionRecord, Recurrence } from '../contracts/p02';
import { actionKinds, businessZone, taskOverdue, typedTables } from './actions';
import { fields } from './records';
import { AppError } from './security';

function serializeRow(row: any) {
  const result = { ...row };
  for (const key of ['id', 'workspace_id', 'kind']) delete result[key];
  for (const [key, value] of Object.entries(result)) if (value instanceof Date) {
    result[key] = key.endsWith('_date') || key === 'recurrence_until' ? value.toISOString().slice(0, 10) : value.toISOString();
  }
  return result;
}
function recurrence(row: any): Recurrence {
  return { frequency: row.recurrence_frequency, interval: row.recurrence_interval,
    ...(row.recurrence_frequency === 'WEEKLY' ? { weekdays: row.recurrence_weekdays } : {}),
    ...(row.recurrence_count ? { count: row.recurrence_count } : {}),
    ...(row.recurrence_until ? { until: row.recurrence_until } : {}) };
}

/** Ordered shallow DTOs, using the current transaction actor and forced RLS at every read. */
export async function projectActions(c: pg.PoolClient, ids: string[], trash = false): Promise<ActionRecord[]> {
  if (!ids.length) return [];
  const uniqueIds = [...new Set(ids)];
  const rows = (await c.query(`SELECT ${fields.split(',').map(field => 'r.' + field).join(',')},r.trashed_at
    FROM app.records r
    LEFT JOIN app.event_occurrences eo ON eo.id=r.id AND r.record_kind='EVENT_OCCURRENCE'
    LEFT JOIN app.records parent ON parent.id=eo.series_id AND parent.workspace_id=eo.workspace_id
    WHERE r.id=ANY($1::uuid[]) AND r.record_kind=ANY($2::text[]) AND r.trashed_at IS ${trash ? 'NOT ' : ''}NULL
    AND (r.record_kind<>'EVENT_OCCURRENCE' OR (parent.id IS NOT NULL ${trash ? '' : 'AND parent.trashed_at IS NULL AND NOT eo.retired_generation'}))`, [uniqueIds, actionKinds])).rows;
  if (rows.length !== uniqueIds.length) throw new AppError(404, 'NOT_FOUND');
  const baseById = new Map(rows.map(row => [row.id, row]));
  const dataById = new Map<string, any>();
  // A normal list has one kind. Mixed lists still need at most one typed read per
  // kind; no query count grows with the number of projected records.
  for (const kind of actionKinds) {
    const table = typedTables[kind as ActionKind], kindIds = rows.filter(row => row.record_kind === kind).map(row => row.id);
    if (!table || !kindIds.length) continue;
    for (const typed of (await c.query(`SELECT * FROM app.${table} WHERE id=ANY($1::uuid[])`, [kindIds])).rows) dataById.set(typed.id, serializeRow(typed));
  }
  const taskIds = rows.filter(row => row.record_kind === 'TASK').map(row => row.id);
  const listedProjects=rows.filter(row=>row.record_kind==='PROJECT').map(row=>row.id);
  if(listedProjects.length){
    const remaining=await c.query(`SELECT t.project_id,count(*)::int n FROM app.tasks t
      JOIN app.records r ON (r.workspace_id,r.id)=(t.workspace_id,t.id) WHERE t.project_id=ANY($1::uuid[])
      AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL AND t.state NOT IN('DONE','CANCELLED') GROUP BY t.project_id`,[listedProjects]);
    const counts=new Map(remaining.rows.map(row=>[row.project_id,row.n]));
    for(const id of listedProjects){
      const data=dataById.get(id);
      data.open_task_count=data.remaining_tasks=counts.get(id)??0;
    }
  }
  if (taskIds.length) {
    const zone = await businessZone(c), today = DateTime.now().setZone(zone).toISODate()!;
    const deadlines = new Map((await c.query(`SELECT task_id,due_kind,to_char(due_date,'YYYY-MM-DD') due_date,due_at,due_local,due_timezone,deadline_note
      FROM app.deadlines WHERE task_id=ANY($1::uuid[])`, [taskIds])).rows.map(({ task_id, ...deadline }) => [task_id, serializeRow(deadline)]));
    const focus = new Map((await c.query(`SELECT task_id,to_char(focus_date,'YYYY-MM-DD') today_focus_date,rank today_focus_rank
      FROM app.task_focus WHERE task_id=ANY($1::uuid[]) AND user_id=app.actor() AND focus_date=$2`, [taskIds, today])).rows.map(({ task_id, ...value }) => [task_id, value]));
    for (const id of taskIds) {
      const data = { ...dataById.get(id), ...(deadlines.get(id) ?? { due_kind: null, due_date: null, due_at: null }),
        ...(focus.get(id) ?? { today_focus_date: null, today_focus_rank: null }) };
      data.focus_rank=data.today_focus_rank;
      data.overdue = taskOverdue(data,today,zone);
      dataById.set(id, data);
    }
  }
  const seriesIds = [...new Set(rows.filter(row => row.record_kind === 'EVENT_OCCURRENCE').map(row => dataById.get(row.id)?.series_id))];
  const seriesById = new Map(seriesIds.length ? (await c.query(`SELECT id,recurrence_frequency,recurrence_interval,recurrence_weekdays,recurrence_count,to_char(recurrence_until,'YYYY-MM-DD') recurrence_until
    FROM app.event_series WHERE id=ANY($1::uuid[])`, [seriesIds])).rows.map(row => [row.id, row]) : []);
  const sourceIds = [...new Set([...uniqueIds, ...seriesIds])];
  const sources = new Map((await c.query(`SELECT s.target_id,s.source_capture_id,r.id visible_id,r.title
    FROM app.action_sources s LEFT JOIN app.records r ON r.id=s.source_capture_id AND r.workspace_id=s.workspace_id AND r.trashed_at IS NULL
    WHERE s.target_id=ANY($1::uuid[])`, [sourceIds])).rows.map(row => [row.target_id, row]));
  const projectIds = [...new Set([...dataById.values()].map(data => data.project_id).filter(Boolean))];
  const projects = new Map(projectIds.length ? (await c.query('SELECT id,title,trashed_at FROM app.records WHERE id=ANY($1::uuid[])', [projectIds])).rows.map(row => [row.id, row]) : []);
  const projected=ids.map(id => {
    const base = baseById.get(id)!, data = { ...(dataById.get(id) ?? {}) };
    if (base.record_kind === 'EVENT_SERIES') data.recurrence_rule = recurrence(data);
    if (base.record_kind === 'EVENT_OCCURRENCE') {
      const series = seriesById.get(data.series_id);
      if (!series) throw new AppError(404, 'NOT_FOUND');
      data.recurrence_rule = recurrence(series);
      data.must_act_at = data.firmness === 'HARD' && !data.is_all_day ? DateTime.fromISO(data.start_at).minus({ minutes: data.prep_minutes + data.travel_minutes }).toUTC().toISO() : null;
    }
    const source = sources.get(id) ?? (base.record_kind === 'EVENT_OCCURRENCE' ? sources.get(data.series_id) : undefined);
    const result: ActionRecord = { ...base, data, source: source ? { kind: 'CAPTURE', id: source.visible_id || null, available: !!source.visible_id,
      ...(source.visible_id ? { title: source.title } : {}), status: source.visible_id ? 'AVAILABLE' : 'DELETED_OR_UNAVAILABLE' } : { kind: 'MANUAL', available: true } };
    if(base.record_kind==='TASK')result.focus_rank=data.focus_rank;
    if(base.record_kind==='PROJECT')result.open_task_count=data.open_task_count;
    if (data.project_id) {
      const project = projects.get(data.project_id);
      result.project = project ? { id: project.id, title: project.title, status: project.trashed_at ? 'TRASHED' : 'ACTIVE' } : { id: data.project_id, status: 'UNAVAILABLE' };
    }
    return result;
  });
  return projected;
}
