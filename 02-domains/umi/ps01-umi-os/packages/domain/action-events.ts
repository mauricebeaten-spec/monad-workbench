import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { DateTime } from 'luxon';
import type { ActionData, ActionInput, ActionRecord, Conflict, Recurrence } from '../contracts/p02';
import { AppError, payloadHash } from './security';
import { requireSpace } from './records';
import { changeLifecycle } from './note-lifecycle';
import {
  actionBase, actionChange, actionOperation, bumpAction, businessZone, choice,
  insertActionBase, instantFields, integer, projectAction, realDate, text,
  typedInsert, typedUpdate, validateActionInput,
} from './actions';
import {
  addCalendarDays, expandEventSeries, findTimeConflicts, localDate, splitRecurrenceAt, recurrenceLocalAt,
  type EventSeriesTime, type EventTimeOccurrence, type OccupancyBlock,
} from './action-time';

type SeriesRow = Record<string, any> & { id: string; workspace_id: string; row_version: number };
export interface SeriesChange {
  base_version: number;
  scope: 'THIS' | 'FUTURE' | 'ALL';
  action: 'edit' | 'trash';
  input?: ActionInput;
}
export function occurrenceId(key: string): string {
  const digest = createHash('sha256').update(key).digest('hex').slice(0, 32);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20)}`;
}
function recurrenceData(row: any): Recurrence {
  return {
    frequency: row.recurrence_frequency, interval: row.recurrence_interval,
    ...(row.recurrence_frequency === 'WEEKLY' && row.recurrence_weekdays?.length ? { weekdays: row.recurrence_weekdays } : {}),
    ...(row.recurrence_count ? { count: row.recurrence_count } : {}),
    ...(row.recurrence_until ? { until: row.recurrence_until instanceof Date ? row.recurrence_until.toISOString().slice(0, 10) : row.recurrence_until } : {}),
  };
}
function seriesTime(row: SeriesRow): EventSeriesTime {
  return { id: row.id, timezone: row.timezone, is_all_day: row.is_all_day, start_local: row.start_local, end_local: row.end_local,
    recurrence_rule: recurrenceData(row), ambiguity: row.ambiguity ?? 'REJECT', firmness: row.firmness, prep_minutes: row.prep_minutes, travel_minutes: row.travel_minutes };
}
function storedEventData(row: SeriesRow): ActionData {
  return { timezone: row.timezone, is_all_day: row.is_all_day, start_local: row.start_local, end_local: row.end_local,
    firmness: row.firmness, location_text: row.location_text, prep_minutes: row.prep_minutes, travel_minutes: row.travel_minutes,
    recurrence_rule: recurrenceData(row), reminder_local: row.reminder_local, reminder_timezone: row.reminder_timezone,
    ...(row.ambiguity ? { ambiguity: row.ambiguity } : {}) };
}
async function seriesRow(c: pg.PoolClient, id: string, owner = false, lock = false, anyState = false): Promise<SeriesRow> {
  const base = await actionBase(c, id, { owner, lock, anyState });
  if (base.record_kind !== 'EVENT_SERIES') throw new AppError(404, 'NOT_FOUND');
  const row = (await c.query('SELECT * FROM app.event_series WHERE id=$1', [id])).rows[0];
  if (!row) throw new AppError(404, 'NOT_FOUND');
  return { ...base, ...row };
}
function assertRange(from: string, until: string) {
  realDate(from); realDate(until);
  const days = DateTime.fromISO(until, { zone: 'UTC' }).diff(DateTime.fromISO(from, { zone: 'UTC' }), 'days').days;
  if (days <= 0 || days > 366) throw new AppError(400, 'INVALID_QUERY_RANGE');
}
function normalizedRule(raw: Recurrence | undefined): Recurrence {
  const value = raw ?? { frequency: 'NONE', interval: 1 };
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['frequency', 'interval', 'weekdays', 'count', 'until'].includes(key))) throw new AppError(400, 'INVALID_RECURRENCE');
  // Empty weekdays is the optional editor state, not an empty recurrence set.
  return { ...value, ...(value.weekdays?.length ? {} : { weekdays: undefined }) };
}
function eventValues(input: ActionInput, id: string, defaultTimezone: string) {
  const data = input.data, timezone = text(data.timezone || defaultTimezone, 100);
  const is_all_day = data.is_all_day === true;
  const ambiguity = (data as any).ambiguity == null ? null : choice((data as any).ambiguity, ['EARLIER', 'LATER'], 'EARLIER');
  const recurrence_rule = normalizedRule(data.recurrence_rule);
  const model: EventSeriesTime = {
    id, timezone, is_all_day, start_local: text(data.start_local, 40), end_local: text(data.end_local, 40),
    ambiguity: ambiguity ?? 'REJECT', recurrence_rule,
    firmness: choice(data.firmness, ['HARD', 'FLEXIBLE'] as const, 'HARD'),
    prep_minutes: integer(data.prep_minutes, 0, 10080, 0)!, travel_minutes: integer(data.travel_minutes, 0, 10080, 0)!,
  };
  const anchorDate = model.start_local.slice(0, 10);
  const initial = expandEventSeries(model, { start_date: anchorDate, end_date: addCalendarDays(anchorDate, 90) });
  // A weekly anchor may precede its selected weekdays; normalize the wall strings
  // independently instead of borrowing a later occurrence's start.
  const canonical = (value: string) => is_all_day ? realDate(value) : DateTime.fromISO(value, { zone: 'UTC' }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
  const values = {
    timezone, is_all_day, start_local: canonical(model.start_local), end_local: canonical(model.end_local!), ambiguity,
    firmness: model.firmness, location_text: text(data.location_text, 500), prep_minutes: model.prep_minutes, travel_minutes: model.travel_minutes,
    recurrence_frequency: recurrence_rule.frequency, recurrence_interval: recurrence_rule.interval,
    recurrence_weekdays: recurrence_rule.weekdays ?? null, recurrence_count: recurrence_rule.count ?? null, recurrence_until: recurrence_rule.until ?? null,
    ...instantFields(data, 'reminder', timezone),
  };
  return { values, initial, from: anchorDate, until: addCalendarDays(anchorDate, 90) };
}
function occurrenceValues(row: EventTimeOccurrence, series: SeriesRow) {
  return {
    original_start_local: row.original_start_local, original_start_at: row.original_start_at,
    start_local: row.start_local, end_local: row.end_local, start_at: row.start_at, end_at: row.end_at,
    start_date: row.is_all_day ? row.start_date : null, end_date: row.is_all_day ? row.end_date : null,
    is_all_day: row.is_all_day, timezone: row.timezone, firmness: series.firmness,
    location_text: series.location_text, prep_minutes: series.prep_minutes, travel_minutes: series.travel_minutes,
  };
}

async function materialize(c: pg.PoolClient, series: SeriesRow, from: string, until: string) {
  if (series.generated_coverage_version === 1 && series.generated_from && series.generated_until
      && from >= series.generated_from && until <= series.generated_until) return 0;
  const candidates = expandEventSeries(seriesTime(series), { start_date: from, end_date: until })
    .filter(item => !series.termination_before_local || item.original_start_local < series.termination_before_local);
  if (!candidates.length) return 0;
  // Most calendar reads revisit existing rows. Existence checks do not require
  // creator impersonation or a parent write lock; only missing identities enter
  // the narrow transactional materializer. Trashed/retired identities count as
  // existing and are deliberately not regenerated.
  const existing = new Set((await c.query('SELECT occurrence_key FROM app.event_occurrences WHERE series_id=$1 AND occurrence_key=ANY($2::text[])', [series.id, candidates.map(row => row.occurrence_key)])).rows.map(row => row.occurrence_key));
  const missing = candidates.filter(row => !existing.has(row.occurrence_key));
  try {
    const result = await c.query('SELECT app.materialize_event_window($1,$2,$3,$4,$5::jsonb) inserted', [series.id, series.row_version, from, until, JSON.stringify(missing)]);
    return result.rows[0].inserted as number;
  } catch (error) {
    if ((error as Error).message.includes('EVENT_GENERATION_VERSION_CONFLICT')) throw new AppError(409, 'VERSION_CONFLICT');
    throw error;
  }
}

/** Materializes only RLS-visible active series; stable ids and tombstones prevent duplicate/revival. */
export async function ensureEventWindow(c: pg.PoolClient, actor: string, fromDate: string, untilDate: string, space?: string) {
  assertRange(fromDate, untilDate);
  if (space) await requireSpace(c, space);
  const current = (await c.query('SELECT app.actor() actor')).rows[0].actor;
  if (current !== actor) throw new AppError(403, 'ACTOR_MISMATCH');
  const rows = (await c.query(`SELECT r.*,s.* FROM app.event_series s JOIN app.records r ON r.id=s.id AND r.workspace_id=s.workspace_id
    WHERE r.trashed_at IS NULL AND ($1::uuid IS NULL OR r.workspace_id=$1) AND s.start_local<$3
    AND (s.termination_before_local IS NULL OR s.termination_before_local>$2) ORDER BY r.id`, [space ?? null, fromDate, untilDate])).rows;
  let inserted = 0;
  for (const row of rows) inserted += await materialize(c, row, fromDate, untilDate);
  return { inserted };
}

async function refreshOccurrences(c: pg.PoolClient, series: SeriesRow) {
  const existing = (await c.query(`SELECT e.*,r.row_version,r.trashed_at FROM app.event_occurrences e JOIN app.records r ON r.id=e.id
    WHERE e.series_id=$1 ORDER BY e.original_start_local,r.id FOR UPDATE OF r`, [series.id])).rows;
  // Old generated rows remain as retired history. Explicit single-instance overrides
  // survive ALL changes; trashed rows are never implicitly restored.
  for (const row of existing) {
    if (row.is_override || row.trashed_at) continue;
    const from = row.original_start_local.slice(0, 10);
    const candidate = expandEventSeries(seriesTime(series), { start_date: from, end_date: addCalendarDays(from, 1) })
      .find(item => item.occurrence_key === row.occurrence_key && (!series.termination_before_local || item.original_start_local < series.termination_before_local));
    await typedUpdate(c, 'event_occurrences', row.id, candidate ? { ...occurrenceValues(candidate, series), retired_generation: false } : { retired_generation: true });
    await bumpAction(c, row.id, row.row_version, candidate ? 'P02_EVENT_OCCURRENCE_REFRESHED' : 'P02_EVENT_OCCURRENCE_RETIRED', candidate ? { title: series.title, content: series.content, visibility: series.visibility } : undefined);
  }
}

async function createSeries(c: pg.PoolClient, actor: string, space: string, input: ActionInput, splitFromId?: string) {
  const id = randomUUID(), prepared = eventValues(input, id, await businessZone(c));
  const base = await insertActionBase(c, actor, space, input, id);
  await typedInsert(c, 'event_series', { id, workspace_id: space, ...prepared.values, split_from_id: splitFromId ?? null });
  await actionChange(c, base, 'P02_EVENT_SERIES_CREATED');
  const series = await seriesRow(c, id);
  await materialize(c, series, prepared.from, prepared.until);
  return base;
}

export async function saveEvent(c: pg.PoolClient, actor: string, space: string, key: string, raw: ActionInput, id?: string): Promise<ActionRecord> {
  const input = validateActionInput(raw, !!id);
  if (input.kind !== 'EVENT_SERIES') throw new AppError(400, 'INVALID_EVENT_KIND');
  return actionOperation(c, actor, key, { space, id, input }, async () => {
    if (!id) {
      return createSeries(c, actor, space, input);
    }
    const old = await seriesRow(c, id, true, true);
    if (old.workspace_id !== space) throw new AppError(404, 'NOT_FOUND');
    if (old.row_version !== input.base_version) throw new AppError(409, 'VERSION_CONFLICT');
    const merged={ ...input, data: { ...storedEventData(old), ...input.data } };
    const prepared = eventValues(merged, id, await businessZone(c));
    const base = await bumpAction(c, id, input.base_version!, 'P02_EVENT_SERIES_SAVED', input);
    await typedUpdate(c, 'event_series', id, { ...prepared.values, generated_coverage_version: 0, generated_from: null, generated_until: null });
    const updated = await seriesRow(c, id);
    await refreshOccurrences(c, updated);
    await materialize(c, updated, prepared.from, prepared.until);
    // Refresh previously visited windows too, using bounded pieces; no open-ended expansion.
    if (old.generated_from && old.generated_until) {
      let from = String(old.generated_from).slice(0, 10);
      const end = String(old.generated_until).slice(0, 10);
      while (from < end) {
        const until = addCalendarDays(from, 90) < end ? addCalendarDays(from, 90) : end;
        await materialize(c, updated, from, until); from = until;
      }
    }
    return base;
  }, newId => projectAction(c, newId));
}

async function retireFuture(c: pg.PoolClient, seriesId: string, cutoff: string) {
  const rows = (await c.query(`SELECT r.id,r.row_version,r.trashed_at FROM app.event_occurrences e JOIN app.records r ON r.id=e.id
    WHERE e.series_id=$1 AND e.original_start_local>=$2 AND NOT e.retired_generation ORDER BY e.original_start_local FOR UPDATE OF r`, [seriesId, cutoff])).rows;
  for (const row of rows) {
    if(row.trashed_at)continue;
    await typedUpdate(c, 'event_occurrences', row.id, { retired_generation: true });
    await bumpAction(c, row.id, row.row_version, 'P02_EVENT_FUTURE_SPLIT');
  }
}

export async function changeSeries(c: pg.PoolClient, actor: string, occurrenceIdValue: string, key: string, change: SeriesChange): Promise<ActionRecord> {
  if (!change || !['THIS', 'FUTURE', 'ALL'].includes(change.scope) || !['edit', 'trash'].includes(change.action) || !Number.isInteger(change.base_version)) throw new AppError(400, 'INVALID_SERIES_CHANGE');
  const existing = await actionBase(c, occurrenceIdValue, { owner: true, anyState: true });
  if (existing.record_kind !== 'EVENT_OCCURRENCE') throw new AppError(400, 'OCCURRENCE_REQUIRED');
  const link = (await c.query('SELECT series_id FROM app.event_occurrences WHERE id=$1', [occurrenceIdValue])).rows[0];
  const series = await seriesRow(c, link.series_id, true, true, true);
  const occurrence = await actionBase(c, occurrenceIdValue, { owner: true, lock: true, anyState: true });
  const detail = (await c.query('SELECT * FROM app.event_occurrences WHERE id=$1', [occurrenceIdValue])).rows[0];
  return actionOperation(c, actor, key, { occurrenceId: occurrenceIdValue, change }, async () => {
    if (series.trashed_at || occurrence.trashed_at) throw new AppError(404, 'NOT_FOUND');
    if (detail.retired_generation) throw new AppError(409, 'OCCURRENCE_RETIRED');
    if (occurrence.row_version !== change.base_version) throw new AppError(409, 'VERSION_CONFLICT');
    const raw = change.action === 'edit' ? validateActionInput(change.input) : null;
    if (raw && raw.kind !== 'EVENT_SERIES') throw new AppError(400, 'INVALID_EVENT_KIND');
    if (change.scope === 'THIS') {
      if (change.action === 'trash') {
        await changeLifecycle(c, actor, occurrence.workspace_id, occurrence.id, 'trash', change.base_version, `${key}:occurrence`);
        return { id: occurrence.id, workspace_id: occurrence.workspace_id };
      }
      const prepared = eventValues({ ...raw!, data: { ...storedEventData({ ...series, ...detail }), ...raw!.data, recurrence_rule: { frequency: 'NONE', interval: 1 } } }, series.id, series.timezone);
      const candidate = prepared.initial[0];
      if (!candidate) throw new AppError(400, 'INVALID_EVENT');
      await typedUpdate(c, 'event_occurrences', occurrence.id, {
        ...occurrenceValues(candidate, { ...series, ...prepared.values }),
        original_start_local: detail.original_start_local, original_start_at: detail.original_start_at,
        is_override: true, retired_generation: false,
      });
      return bumpAction(c, occurrence.id, occurrence.row_version, 'P02_EVENT_OCCURRENCE_OVERRIDDEN', raw!);
    }
    if (change.scope === 'ALL') {
      if (change.action === 'trash') {
        await changeLifecycle(c, actor, series.workspace_id, series.id, 'trash', series.row_version, `${key}:series`);
        return { id: series.id, workspace_id: series.workspace_id };
      }
      await saveEvent(c, actor, series.workspace_id, `${key}:series`, { ...raw!, base_version: series.row_version }, series.id);
      return { id: series.id, workspace_id: series.workspace_id };
    }
    const split = splitRecurrenceAt(seriesTime(series), detail.original_start_local);
    if(series.termination_before_local){
      const remaining=splitRecurrenceAt(seriesTime(series),series.termination_before_local).before_count-split.before_count;
      split.recurrence_rule={...split.recurrence_rule,count:remaining,until:undefined};
    }
    const exceptions = (await c.query(`SELECT e.*,r.title,r.content,r.visibility,r.trashed_at FROM app.event_occurrences e
      JOIN app.records r ON r.id=e.id WHERE e.series_id=$1 AND e.original_start_local>=$2
      AND ($3::text IS NULL OR e.original_start_local<$3) AND NOT e.retired_generation AND (e.is_override OR r.trashed_at IS NOT NULL)
      ORDER BY e.original_start_local FOR UPDATE OF r`, [series.id, detail.original_start_local,series.termination_before_local])).rows;
    await typedUpdate(c, 'event_series', series.id, { termination_before_local: detail.original_start_local });
    await bumpAction(c, series.id, series.row_version, 'P02_EVENT_SERIES_SPLIT');
    await retireFuture(c, series.id, detail.original_start_local);
    const span = DateTime.fromISO(series.end_local,{zone:'UTC'}).toMillis()-DateTime.fromISO(series.start_local,{zone:'UTC'}).toMillis();
    const anchorEnd = DateTime.fromISO(detail.original_start_local,{zone:'UTC'}).plus({milliseconds:span});
    const inherited: ActionInput = {
      kind: 'EVENT_SERIES', title: series.title, content: series.content, visibility: series.visibility,
      data: { timezone: series.timezone, is_all_day: series.is_all_day, start_local: detail.original_start_local,
        end_local: series.is_all_day ? anchorEnd.toISODate()! : anchorEnd.toFormat("yyyy-MM-dd'T'HH:mm:ss"),
        firmness: detail.firmness, location_text: detail.location_text, prep_minutes: detail.prep_minutes, travel_minutes: detail.travel_minutes,
        recurrence_rule: split.recurrence_rule, ...(series.ambiguity ? { ambiguity: series.ambiguity } : {}) },
    };
    const suppliedRule = raw?.data.recurrence_rule;
    const preservesRule = !suppliedRule || payloadHash(normalizedRule(suppliedRule)) === payloadHash(normalizedRule(recurrenceData(series)));
    const next = await createSeries(c, actor, series.workspace_id, raw ? { ...raw, data: { ...inherited.data, ...raw.data, recurrence_rule: preservesRule ? split.recurrence_rule : suppliedRule } } : inherited, series.id);
    const newSeries = await seriesRow(c,next.id);
    // Explicit exceptions follow their ordinal, retaining their actual dates/content.
    // An intentionally shortened new rule does not invent out-of-rule instances.
    for (const exception of exceptions) {
      const ordinal = splitRecurrenceAt(seriesTime(series),exception.original_start_local).before_count-split.before_count;
      const local = recurrenceLocalAt(seriesTime(newSeries),ordinal);
      if (!local) continue;
      await materialize(c,newSeries,local.slice(0,10),addCalendarDays(local.slice(0,10),1));
      const id = occurrenceId(`${next.id}:${local}`), base = await actionBase(c,id,{owner:true,lock:true});
      if (exception.is_override) {
        const fields = Object.fromEntries(['start_local','end_local','start_at','end_at','start_date','end_date','is_all_day','timezone','firmness','location_text','prep_minutes','travel_minutes','status'].map(field=>[field,exception[field]]));
        await typedUpdate(c,'event_occurrences',id,{...fields,is_override:true});
        await bumpAction(c,id,base.row_version,'P021_EVENT_EXCEPTION_CARRIED',{title:exception.title,content:exception.content,visibility:exception.visibility});
      }
      if (exception.trashed_at) {
        const current = await actionBase(c,id,{owner:true});
        await changeLifecycle(c,actor,series.workspace_id,id,'trash',current.row_version,`${key}:exception:${exception.id}`);
      }
    }
    // Capture provenance follows the new series without copying source text.
    await c.query(`INSERT INTO app.action_sources(workspace_id,target_id,source_capture_id,source_kind)
      SELECT workspace_id,$2,source_capture_id,source_kind FROM app.action_sources WHERE target_id=$1`, [series.id, next.id]);
    if (change.action === 'trash') await changeLifecycle(c, actor, series.workspace_id, next.id, 'trash', next.row_version, `${key}:future-trash`);
    return next;
  }, id => projectAction(c, id, change.action === 'trash'));
}

function asIso(value: string | Date): string { return value instanceof Date ? value.toISOString() : value; }
async function ensureConflictWindow(c: pg.PoolClient, actor: string, from: string, until: string) {
  // The public query remains at most 366 days. Internal windows additionally
  // cover the allowed 7-day preparation + 7-day travel and two calendar days
  // for the caller/series timezone difference. Each expansion stays bounded.
  let start = addCalendarDays(from, -2);
  const end = addCalendarDays(until, 16);
  while (start < end) {
    const next = addCalendarDays(start, 90) < end ? addCalendarDays(start, 90) : end;
    await ensureEventWindow(c, actor, start, next); start = next;
  }
}
/** Current scope supplies left items; visible HARD commitments in other spaces remain comparable. */
export async function conflictQuery(c: pg.PoolClient, from: string, until: string, space?: string): Promise<{ items: Conflict[] }> {
  assertRange(from, until);
  if (space) await requireSpace(c, space);
  const timezone = await businessZone(c), actor = (await c.query('SELECT app.actor() actor')).rows[0].actor;
  await ensureConflictWindow(c, actor, from, until);
  const lower = DateTime.fromISO(from, { zone: timezone }).startOf('day').toUTC().toISO()!;
  const upper = DateTime.fromISO(until, { zone: timezone }).startOf('day').toUTC().toISO()!;
  const events = (await c.query(`SELECT e.*,r.title FROM app.event_occurrences e JOIN app.records r ON r.id=e.id JOIN app.records p ON p.id=e.series_id
    WHERE r.trashed_at IS NULL AND p.trashed_at IS NULL AND e.status='SCHEDULED' AND NOT e.retired_generation
    AND ((NOT e.is_all_day AND e.start_at-make_interval(mins=>e.prep_minutes+e.travel_minutes)<$2::timestamptz AND e.end_at>$1::timestamptz)
      OR (e.is_all_day AND e.start_date<$4::date AND e.end_date>$3::date))`, [lower, upper, from, until])).rows;
  const tasks = (await c.query(`SELECT t.*,r.title FROM app.tasks t JOIN app.records r ON r.id=t.id
    WHERE r.trashed_at IS NULL AND t.state NOT IN('DONE','CANCELLED') AND t.planned_start_at IS NOT NULL AND t.planned_duration_minutes IS NOT NULL
    AND t.planned_start_at<$2::timestamptz AND t.planned_start_at+make_interval(mins=>t.planned_duration_minutes)>$1::timestamptz`, [lower, upper])).rows;
  const blocks: OccupancyBlock[] = [
    ...events.map(row => ({ ...row, kind: 'EVENT' as const, ...(row.start_at ? { start_at: asIso(row.start_at), end_at: asIso(row.end_at) } : {}) })),
    ...tasks.map(row => ({ id: row.id, workspace_id: row.workspace_id, kind: 'TASK' as const, start_at: asIso(row.planned_start_at), end_at: DateTime.fromJSDate(row.planned_start_at instanceof Date ? row.planned_start_at : new Date(row.planned_start_at)).plus({ minutes: row.planned_duration_minutes }).toUTC().toISO()! })),
  ];
  const byId = new Map([...events, ...tasks].map(row => [row.id, row]));
  const items: Conflict[] = findTimeConflicts(blocks).filter(fact => !space || byId.get(fact.left_id)?.workspace_id === space || byId.get(fact.right_id)?.workspace_id === space)
    .map(fact => ({ ...fact, left_title: byId.get(fact.left_id).title, right_title: byId.get(fact.right_id).title, protected: false }));
  // P02.1: only the RLS-readable candidate set is authorized. Membership is
  // not a private free/busy grant; do not query or expand other creators' rules.
  return { items };
}

// All implicit clock reads live in the service. The pure engine receives now explicitly.
export async function todayEventWindow(c: pg.PoolClient, actor: string) {
  const today = localDate(await businessZone(c), new Date());
  return ensureEventWindow(c, actor, today, addCalendarDays(today, 1));
}
