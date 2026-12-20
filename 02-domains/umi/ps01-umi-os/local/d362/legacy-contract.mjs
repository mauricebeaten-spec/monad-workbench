import {createHash} from 'node:crypto';

export const requiredLegacyTables = [
  'app.workspaces', 'app.memberships', 'app.workspace_counters', 'app.records',
  'app.record_versions', 'app.change_log', 'app.outbox', 'authn.preferences',
  'app.document_files', 'app.document_uploads', 'app.document_versions', 'app.document_outbox',
];
// Ordered by the D362 business foreign keys. Auth sessions, credentials, invite
// tokens, export approvals, device grants and operational queues are never imported.
const business = `
  captures projects tasks deadlines task_state_changes task_changes task_focus
  event_series event_occurrences action_sources handoffs handoff_sources
  contract_versions obligations finance_items capital_milestones legal_entries capital_participants
  capital_material_requests capital_conditions capital_issues capital_decisions obligation_confirmations
  professional_state_changes meeting_notes meeting_note_versions meeting_note_outbox meeting_jobs meeting_proposals
  meeting_task_sources meeting_ai_events learning_records learning_versions learning_outbox
  learning_jobs learning_proposals learning_task_sources learning_ai_events note_visits
  reminder_rules reminder_occurrences reminder_acknowledgements reminder_operations
  reminder_deliveries reminder_delivery_attempts
`.trim().split(/\s+/).map(s => 'app.' + s);
export const legacyTables = Object.freeze([...requiredLegacyTables, ...business,
  'app.document_search_scopes', 'app.document_search_passages',
  'app.meeting_search_passages', 'app.learning_search_passages']);

export const digest = data => createHash('sha256').update(data).digest('hex');
export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function parseLegacyJSON(text) {
  return JSON.parse(text,(_key,v,context)=>typeof v==='number' &&
    (!Number.isFinite(v) || Number.isInteger(v) && !Number.isSafeInteger(v) || JSON.stringify(v)!==context.source)
    ? JSON.rawJSON(context.source) : v);
}
export const wechatConfigDigest=s=>digest(canonical([s.channel,s.target_secret,s.morning_brief_enabled,s.morning_brief_hm,s.enabled]));
export const numericText = v => JSON.isRawJSON(v) ? v.rawJSON : String(v);
export function canonical(value) {
  if (JSON.isRawJSON(value)) return value.rawJSON;
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) throw Error('C063_UNSAFE_INTEGER');
  return JSON.stringify(value);
}
export function summarize(rows) {
  const lines = rows.map(row => digest(canonical(row))).sort();
  return {count:lines.length, sha256:digest(lines.join('\n'))};
}
