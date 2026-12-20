import { DateTime, IANAZone } from 'luxon';
import rrule from 'rrule';
import type { RRule as RecurrenceEngine } from 'rrule';
import type { Recurrence } from '../contracts/p02';

// rrule publishes CommonJS: use its default namespace for the actual Node ESM API runtime.
const { RRule } = rrule;

/** Local wall times are never resolved using the host/device timezone. */
export type TimeAmbiguity = 'REJECT' | 'EARLIER' | 'LATER';
export type ActionTimeInput =
  | { kind: 'DATE_ONLY'; date: string; timezone: string }
  | { kind: 'DATE_TIME'; local: string; timezone: string; ambiguity?: TimeAmbiguity; at?: string };
export type ActionTime =
  | { kind: 'DATE_ONLY'; date: string; timezone: string }
  | { kind: 'DATE_TIME'; local: string; timezone: string; ambiguity: TimeAmbiguity; at: string };

export class TimeValidationError extends Error {
  readonly statusCode = 400;
  constructor(readonly code: string) { super(code); this.name = 'TimeValidationError'; }
}
function fail(code: string): never { throw new TimeValidationError(code); }
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_PATTERN = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
export const MAX_RECURRENCE_QUERY_DAYS = 366;
export const MAX_EVENT_SPAN_DAYS = 366;
const MAX_ANCHOR_LOOKBACK_DAYS = 36_600;

function timezoneName(timezone: string): string {
  if (typeof timezone !== 'string' || !IANAZone.isValidZone(timezone) || ['local', 'system', 'default'].includes(timezone.toLowerCase())) fail('INVALID_TIMEZONE');
  return timezone;
}
function plainDate(value: string): DateTime {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) fail('INVALID_DATE');
  // UTC is an internal calendar arithmetic carrier, never the persisted meaning of DATE_ONLY.
  const parsed = DateTime.fromISO(value, { zone: 'UTC' });
  if (!parsed.isValid || parsed.year < 1 || parsed.toISODate() !== value) fail('INVALID_DATE');
  return parsed;
}
function plainLocal(value: string): DateTime {
  if (typeof value !== 'string' || !LOCAL_PATTERN.test(value)) fail('INVALID_LOCAL_TIME');
  const parsed = DateTime.fromISO(value, { zone: 'UTC' });
  if (!parsed.isValid || parsed.year < 1) fail('INVALID_LOCAL_TIME');
  return parsed;
}
function localString(value: DateTime): string { return value.toFormat("yyyy-MM-dd'T'HH:mm:ss"); }
function instant(value: string | Date): DateTime {
  if (value instanceof Date) {
    const parsed = DateTime.fromJSDate(value, { zone: 'UTC' });
    if (!parsed.isValid) fail('INVALID_INSTANT');
    return parsed;
  }
  if (typeof value !== 'string' || !INSTANT_PATTERN.test(value)) fail('INVALID_INSTANT');
  const parsed = DateTime.fromISO(value, { setZone: true });
  if (!parsed.isValid || parsed.year < 1) fail('INVALID_INSTANT');
  return parsed.toUTC();
}
function utcString(value: DateTime): string { return value.toUTC().toISO()!; }

/** Reject nonexistent clock values; fall-back folds require an explicit earlier/later choice. */
export function toZonedInstant(local: string, timezone: string, ambiguity: TimeAmbiguity = 'REJECT'): string {
  timezoneName(timezone);
  if (!['REJECT', 'EARLIER', 'LATER'].includes(ambiguity)) fail('INVALID_AMBIGUITY');
  const wall = plainLocal(local);
  const zoned = DateTime.fromObject(wall.toObject(), { zone: timezone });
  if (!zoned.isValid || localString(zoned) !== localString(wall)) fail('NONEXISTENT_LOCAL_TIME');
  // getPossibleOffsets is deliberately used instead of Luxon's default fold selection.
  const options = zoned.getPossibleOffsets().sort((a, b) => a.toMillis() - b.toMillis());
  if (options.length > 1 && ambiguity === 'REJECT') fail('AMBIGUOUS_LOCAL_TIME');
  return utcString(ambiguity === 'LATER' ? options.at(-1)! : options[0]);
}

export function normalizeActionTime(input: ActionTimeInput): ActionTime {
  timezoneName(input.timezone);
  if (input.kind === 'DATE_ONLY') return { kind: input.kind, date: plainDate(input.date).toISODate()!, timezone: input.timezone };
  if (input.kind !== 'DATE_TIME') fail('INVALID_TIME_KIND');
  const at = toZonedInstant(input.local, input.timezone, input.ambiguity);
  if (input.at !== undefined && instant(input.at).toMillis() !== instant(at).toMillis()) fail('INSTANT_LOCAL_MISMATCH');
  return { kind: input.kind, local: localString(plainLocal(input.local)), timezone: input.timezone, ambiguity: input.ambiguity ?? 'REJECT', at };
}

export function localDate(timezone: string, now: string | Date): string {
  return instant(now).setZone(timezoneName(timezone)).toISODate()!;
}
export function addCalendarDays(date: string, days: number): string {
  if (!Number.isInteger(days) || Math.abs(days) > MAX_ANCHOR_LOOKBACK_DAYS) fail('INVALID_DAY_OFFSET');
  const result = plainDate(date).plus({ days });
  if (result.year < 1 || result.year > 9999) fail('INVALID_DATE');
  return result.toISODate()!;
}
export function isActionTimeOverdue(time: ActionTime | null | undefined, now: string | Date): boolean {
  if (!time) return false;
  return time.kind === 'DATE_ONLY' ? localDate(time.timezone, now) > time.date : instant(now).toMillis() > instant(time.at).toMillis();
}
/** A follow-up becomes due at the start of its business date; overdue starts after that date. */
export function isActionTimeDue(time: ActionTime | null | undefined, now: string | Date): boolean {
  if (!time) return false;
  return time.kind === 'DATE_ONLY' ? localDate(time.timezone, now) >= time.date : instant(now).toMillis() >= instant(time.at).toMillis();
}

export interface EventSeriesTime {
  id: string;
  timezone: string;
  is_all_day: boolean;
  start_local: string;
  /** Exclusive end date for all-day, explicit wall-clock end for timed events. */
  end_local?: string | null;
  recurrence_rule?: Recurrence | null;
  ambiguity?: TimeAmbiguity;
  firmness?: 'HARD' | 'FLEXIBLE';
  prep_minutes?: number;
  travel_minutes?: number;
}
export interface OccurrenceException {
  occurrence_key: string;
  status?: 'ACTIVE' | 'CANCELLED';
  start_local?: string;
  end_local?: string;
  ambiguity?: TimeAmbiguity;
}
export interface EventTimeOccurrence {
  series_id: string;
  occurrence_key: string;
  original_start_local: string;
  /** null for date-only or an explicitly overridden non-existent original wall time. */
  original_start_at: string | null;
  is_all_day: boolean;
  timezone: string;
  start_local: string;
  end_local: string;
  start_date: string;
  end_date: string;
  start_at: string | null;
  end_at: string | null;
  must_act_at: string | null;
  is_override: boolean;
}
export interface OccurrenceRange { start_date: string; end_date: string }

/** Count before a split in the original floating recurrence, independent of generated windows. */
export function splitRecurrenceAt(series: EventSeriesTime, originalStartLocal: string): { before_count: number; recurrence_rule: Recurrence } {
  const parse = series.is_all_day ? plainDate : plainLocal;
  const anchor = parse(series.start_local), split = parse(originalStartLocal);
  if (split < anchor || split.diff(anchor, 'days').days > MAX_ANCHOR_LOOKBACK_DAYS) fail('INVALID_SPLIT_POINT');
  const rule = recurrence(series.recurrence_rule, anchor);
  const candidates = rule ? rule.between(anchor.toJSDate(), split.toJSDate(), true) : [anchor.toJSDate()];
  if (!candidates.length || candidates.at(-1)!.getTime() !== split.toMillis()) fail('INVALID_SPLIT_POINT');
  const before_count = candidates.length - 1;
  const originalRule = series.recurrence_rule ?? { frequency: 'NONE' as const, interval: 1 };
  return { before_count, recurrence_rule: { ...originalRule, ...(originalRule.count === undefined ? {} : { count: originalRule.count - before_count }) } };
}

/** A bounded ordinal lookup used to carry explicit exceptions into a split series. */
export function recurrenceLocalAt(series: EventSeriesTime, index: number): string | null {
  if (!Number.isInteger(index) || index < 0 || index >= 10_000) fail('INVALID_SPLIT_POINT');
  const anchor = (series.is_all_day ? plainDate : plainLocal)(series.start_local);
  const rule = recurrence(series.recurrence_rule, anchor);
  const date = rule ? rule.all((_date, ordinal) => ordinal <= index)[index] : index === 0 ? anchor.toJSDate() : null;
  if (!date) return null;
  const value = DateTime.fromJSDate(date, {zone:'UTC'});
  return series.is_all_day ? value.toISODate()! : localString(value);
}

function recurrence(rule: Recurrence | null | undefined, anchor: DateTime): RecurrenceEngine | null {
  if (!rule) return null;
  if (!['NONE', 'DAILY', 'WEEKLY', 'MONTHLY'].includes(rule.frequency) || !Number.isInteger(rule.interval) || rule.interval < 1 || rule.interval > 365) fail('INVALID_RECURRENCE');
  if (rule.count !== undefined && (!Number.isInteger(rule.count) || rule.count < 1 || rule.count > 10_000)) fail('INVALID_RECURRENCE');
  if (rule.count !== undefined && rule.until !== undefined) fail('INVALID_RECURRENCE');
  if (rule.weekdays !== undefined && (rule.frequency !== 'WEEKLY' || !Array.isArray(rule.weekdays) || !rule.weekdays.length || rule.weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7) || new Set(rule.weekdays).size !== rule.weekdays.length)) fail('INVALID_RECURRENCE');
  const until = rule.until === undefined ? undefined : plainDate(rule.until).endOf('day');
  if (until && until < anchor) fail('INVALID_RECURRENCE');
  if (rule.frequency === 'NONE') {
    if (rule.count !== undefined || rule.until !== undefined || rule.weekdays !== undefined) fail('INVALID_RECURRENCE');
    return null;
  }
  return new RRule({
    freq: RRule[rule.frequency], dtstart: anchor.toJSDate(), interval: rule.interval,
    wkst: RRule.MO, byweekday: rule.weekdays?.map(day => day - 1),
    count: rule.count, until: until?.toJSDate(),
  }, true);
}

/**
 * RRULE operates on floating local calendar values. Luxon resolves each actual instant separately.
 * Windows are local dates [start_date,end_date), max 366 days; duration can overlap the left edge.
 * Invalid month days are skipped by RRULE. DST gaps/folds reject unless an explicit exception/fold
 * choice resolves them. Exceptions retain original keys even when moved outside the original window.
 * Persisted exception authorization, versioning and future-series splitting belong to the service.
 */
export function expandEventSeries(series: EventSeriesTime, range: OccurrenceRange, exceptions: readonly OccurrenceException[] = []): EventTimeOccurrence[] {
  timezoneName(series.timezone);
  if (typeof series.id !== 'string' || !series.id || typeof series.is_all_day !== 'boolean') fail('INVALID_SERIES');
  const from = plainDate(range.start_date), until = plainDate(range.end_date);
  const rangeDays = until.diff(from, 'days').days;
  if (rangeDays <= 0) fail('INVALID_QUERY_RANGE');
  if (rangeDays > MAX_RECURRENCE_QUERY_DAYS) fail('QUERY_RANGE_TOO_LARGE');
  const parseWall = series.is_all_day ? plainDate : plainLocal;
  const wallString = series.is_all_day ? (value: DateTime) => value.toISODate()! : localString;
  const anchor = parseWall(series.start_local);
  if (!series.end_local) fail('END_TIME_REQUIRED');
  const anchorEnd = parseWall(series.end_local);
  const span = anchorEnd.toMillis() - anchor.toMillis();
  if (span <= 0 || span > MAX_EVENT_SPAN_DAYS * 86_400_000) fail('INVALID_EVENT_SPAN');
  if (until.diff(anchor, 'days').days > MAX_ANCHOR_LOOKBACK_DAYS) fail('ANCHOR_RANGE_TOO_LARGE');
  const rule = recurrence(series.recurrence_rule, anchor);
  const lower = from.minus({ milliseconds: span });
  const originalStarts = rule
    ? rule.between(lower.toJSDate(), until.toJSDate(), true).map(value => DateTime.fromJSDate(value, { zone: 'UTC' }))
    : [anchor];
  const originals = new Map(originalStarts.map(value => [wallString(value), value]));
  const exceptionMap = new Map<string, OccurrenceException>();
  for (const exception of exceptions) {
    if (!exception.occurrence_key.startsWith(`${series.id}:`) || exceptionMap.has(exception.occurrence_key) || (exception.status !== undefined && !['ACTIVE', 'CANCELLED'].includes(exception.status))) fail('INVALID_OCCURRENCE_KEY');
    const original = parseWall(exception.occurrence_key.slice(series.id.length + 1));
    if (Math.abs(original.diff(anchor, 'days').days) > MAX_ANCHOR_LOOKBACK_DAYS) fail('ANCHOR_RANGE_TOO_LARGE');
    if (exception.occurrence_key !== `${series.id}:${wallString(original)}` || (rule ? rule.between(original.toJSDate(), original.toJSDate(), true).length !== 1 : original.toMillis() !== anchor.toMillis())) fail('INVALID_OCCURRENCE_KEY');
    exceptionMap.set(exception.occurrence_key, exception);
    originals.set(wallString(original), original);
  }
  const results: EventTimeOccurrence[] = [];
  for (const [originalLocal, original] of originals) {
    const key = `${series.id}:${originalLocal}`, exception = exceptionMap.get(key);
    if (exception?.status === 'CANCELLED') continue;
    const start = exception?.start_local ? parseWall(exception.start_local) : original;
    const end = exception?.end_local ? parseWall(exception.end_local) : start.plus({ milliseconds: span });
    if (end <= start || end.diff(start, 'days').days > MAX_EVENT_SPAN_DAYS) fail('INVALID_EVENT_SPAN');
    if (start >= until || end <= from) continue;
    const startLocal = wallString(start), endLocal = wallString(end);
    const ambiguity = exception?.ambiguity ?? series.ambiguity;
    const startAt = series.is_all_day ? null : toZonedInstant(startLocal, series.timezone, ambiguity);
    const endAt = series.is_all_day ? null : toZonedInstant(endLocal, series.timezone, ambiguity);
    if (startAt && endAt && instant(endAt) <= instant(startAt)) fail('INVALID_EVENT_SPAN');
    let originalAt: string | null = null;
    if (!series.is_all_day) {
      try { originalAt = toZonedInstant(originalLocal, series.timezone, series.ambiguity); }
      catch (error) {
        // An explicit per-occurrence correction may resolve a nonexistent/ambiguous original time.
        // Never fabricate original_start_at in that case; original_start_local remains the key.
        if (!exception || !(error instanceof TimeValidationError) || !['NONEXISTENT_LOCAL_TIME', 'AMBIGUOUS_LOCAL_TIME'].includes(error.code)) throw error;
      }
    }
    results.push({
      series_id: series.id, occurrence_key: key, original_start_local: originalLocal, original_start_at: originalAt,
      is_all_day: series.is_all_day, timezone: series.timezone,
      start_local: startLocal, end_local: endLocal, start_date: start.toISODate()!, end_date: end.toISODate()!,
      start_at: startAt, end_at: endAt,
      must_act_at: startAt && series.firmness === 'HARD' ? mustActAt(startAt, series.prep_minutes, series.travel_minutes) : null,
      is_override: Boolean(exception),
    });
  }
  return results.sort((a, b) => a.start_local.localeCompare(b.start_local) || a.occurrence_key.localeCompare(b.occurrence_key));
}

function bufferMinutes(value: number | null | undefined): number {
  if (value == null) return 0;
  if (!Number.isInteger(value) || value < 0 || value > 10_080) fail('INVALID_BUFFER');
  return value;
}
export function mustActAt(startAt: string, prepMinutes?: number | null, travelMinutes?: number | null): string {
  return utcString(instant(startAt).minus({ minutes: bufferMinutes(prepMinutes) + bufferMinutes(travelMinutes) }));
}
export interface OccupancyBlock {
  id: string;
  workspace_id: string;
  kind: 'EVENT' | 'TASK' | 'DEADLINE';
  firmness?: 'HARD' | 'FLEXIBLE';
  start_at?: string | null;
  end_at?: string | null;
  is_all_day?: boolean;
  start_date?: string;
  end_date?: string;
  timezone?: string;
  prep_minutes?: number | null;
  travel_minutes?: number | null;
}
export interface TimeConflictFact {
  left_id: string;
  right_id: string;
  start_at: string;
  end_at: string;
  severity: 'HARD' | 'WARNING' | 'ADVISORY';
  same_workspace: boolean;
  includes_buffer: boolean;
  buffer_only: boolean;
  left_hard: boolean;
  right_hard: boolean;
}
interface Occupancy { block: OccupancyBlock; start: number; formalStart: number; end: number; hard: boolean }
function occupancy(block: OccupancyBlock): Occupancy | null {
  if (block.kind === 'DEADLINE') return null;
  let start: DateTime, end: DateTime;
  if (block.is_all_day) {
    if (!block.start_date || !block.end_date || !block.timezone) fail('INVALID_ALL_DAY_BLOCK');
    plainDate(block.start_date); plainDate(block.end_date); timezoneName(block.timezone);
    // Derived occupancy only: an all-day event spans business date boundaries, not 24 fixed hours.
    start = DateTime.fromISO(block.start_date, { zone: block.timezone }).startOf('day');
    end = DateTime.fromISO(block.end_date, { zone: block.timezone }).startOf('day');
  } else {
    if (!block.start_at || !block.end_at) return null;
    start = instant(block.start_at); end = instant(block.end_at);
  }
  if (!start.isValid || !end.isValid || end <= start) fail('INVALID_OCCUPANCY');
  const hard = block.kind === 'EVENT' && block.firmness === 'HARD';
  const buffer = hard && !block.is_all_day ? bufferMinutes(block.prep_minutes) + bufferMinutes(block.travel_minutes) : 0;
  return { block, start: start.toMillis() - buffer * 60_000, formalStart: start.toMillis(), end: end.toMillis(), hard };
}

/** Pure facts only. The service must apply permissions before exposing any object identity/title. */
export function findTimeConflicts(blocks: readonly OccupancyBlock[]): TimeConflictFact[] {
  const occupied = blocks.map(occupancy).filter((item): item is Occupancy => item !== null)
    .sort((a, b) => a.start - b.start || a.block.id.localeCompare(b.block.id));
  const result: TimeConflictFact[] = [];
  for (let i = 0; i < occupied.length; i++) {
    const first = occupied[i];
    for (let j = i + 1; j < occupied.length && occupied[j].start < first.end; j++) {
      const second = occupied[j];
      if (first.block.id === second.block.id) continue;
      if (!first.hard && !second.hard && !(first.block.kind === 'TASK' && second.block.kind === 'TASK')) continue;
      const [left, right] = first.block.id.localeCompare(second.block.id) <= 0 ? [first, second] : [second, first];
      const start = Math.max(left.start, right.start), end = Math.min(left.end, right.end);
      if (start >= end) continue;
      result.push({
        left_id: left.block.id, right_id: right.block.id, start_at: utcString(DateTime.fromMillis(start, { zone: 'UTC' })), end_at: utcString(DateTime.fromMillis(end, { zone: 'UTC' })),
        severity: left.hard && right.hard ? 'HARD' : left.hard || right.hard ? 'WARNING' : 'ADVISORY',
        same_workspace: left.block.workspace_id === right.block.workspace_id,
        includes_buffer: start < left.formalStart || start < right.formalStart,
        buffer_only: Math.max(left.formalStart, right.formalStart) >= end,
        left_hard: left.hard, right_hard: right.hard,
      });
    }
  }
  return result.sort((a, b) => a.left_id.localeCompare(b.left_id) || a.right_id.localeCompare(b.right_id));
}
