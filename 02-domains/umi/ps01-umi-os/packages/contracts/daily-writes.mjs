// The release preload, the API and the web build consume this exact policy.
export const writeRoutes = [
  ['POST', '/api/auth/sign-in/email', 'sign-in'],
  ['POST', '/api/auth/sign-out', 'sign-out'],
  ['PATCH', '/api/v1/me', 'edit-profile'],
  ['POST', '/api/v1/workspaces/:space/records', 'create-note'],
  ['PATCH', '/api/v1/workspaces/:space/records/:id', 'edit-note'],
  ['POST', '/api/v1/workspaces/:space/records/:id/trash', 'trash-note'],
  ['POST', '/api/v1/workspaces/:space/records/:id/restore', 'restore-note'],
  ['POST', '/api/v1/workspaces/:space/actions', 'create-task'],
  ['PATCH', '/api/v1/actions/:id', 'edit-task'],
  ['POST', '/api/v1/actions/:id/handoffs', 'append-project-handoff'],
  ['PATCH', '/api/v1/actions/:id/handoffs/:handoff', 'edit-project-handoff'],
  ['DELETE', '/api/v1/actions/:id/handoffs/:handoff', 'delete-project-handoff'],
  ['POST', '/api/v1/actions/:id/transition', 'complete-task'],
  ['POST', '/api/v1/actions/:id/focus', 'set-task-focus'],
  ['POST', '/api/v1/actions/:id/trash', 'trash-task'],
  ['POST', '/api/v1/actions/:id/restore', 'restore-action'],
  ['POST', '/api/v1/workspaces/:space/specialties', 'create-specialty'],
  ['PATCH', '/api/v1/specialties/:id', 'edit-specialty'],
  ['POST', '/api/v1/specialties/:id/trash', 'trash-specialty'],
  ['POST', '/api/v1/specialties/:id/restore', 'restore-specialty'],
  ['POST', '/api/v1/reminders', 'create-reminder'],
  ['PATCH', '/api/v1/reminders/:id', 'edit-or-cancel-reminder'],
  ['POST', '/api/v1/reminders/:id/ack', 'acknowledge-reminder'],
  ['POST', '/api/v1/reminders/:id/complete', 'complete-reminder'],
  ['POST', '/api/v1/reminders/wechat-push', 'configure-wechat-push'],
  ['POST', '/api/v1/reminders/wechat-push/test', 'test-wechat-push'],
  ['POST', '/api/v1/attachments/init', 'start-document-upload'],
  ['PUT', '/api/v1/attachments/:id/content', 'upload-document-bytes'],
  ['POST', '/api/v1/attachments/complete', 'publish-document-version'],
  ['POST', '/api/v1/workspaces/:space/documents/:id/trash', 'trash-document'],
  ['POST', '/api/v1/workspaces/:space/documents/:id/draft', 'propose-document-draft'],
  ['POST', '/api/v1/workspaces/:space/documents/:id/draft/confirm', 'confirm-document-draft'],
  ['POST', '/api/v1/trash/purge/preview', 'preview-trash-purge'],
  ['POST', '/api/v1/trash/purge/execute', 'confirm-trash-purge'],
  ['POST', '/api/v1/trash/purge/preview/:id/cancel', 'cancel-trash-purge'],
  ['POST', '/api/v1/learning-items', 'save-learning-item'],
  ['PATCH', '/api/v1/learning-items/:id', 'edit-learning-item'],
  ['POST', '/api/v1/learning-items/:id/ability', 'set-learning-ability'],
  ['POST', '/api/v1/experiments', 'create-experiment'],
  ['PATCH', '/api/v1/experiments/:id', 'edit-experiment'],
  ['POST', '/api/v1/reviews', 'write-learning-review'],
  ['POST', '/api/v1/notes', 'create-meeting-note'],
  ['PATCH', '/api/v1/notes/:id', 'edit-meeting-note'],
  ['POST', '/api/v1/daily-today/ai-triage', 'triage-today-input'],
  ['POST', '/api/v1/daily-today/ai-voice-triage', 'triage-today-voice'],
  ['POST', '/api/v1/ai/jobs', 'create-ai-draft'],
  ['PATCH', '/api/v1/ai/proposals/:id', 'edit-ai-draft'],
  ['POST', '/api/v1/ai/proposals/:id/confirm', 'confirm-ai-draft'],
];
const uuid = '[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}';
const uuidPattern = new RegExp('^' + uuid + '$');
const taskStates = new Set(['INBOX','READY','IN_PROGRESS','WAITING','SUBMITTED','DONE','CANCELLED']);
const specialtyKinds = new Set(['CONTRACT_VERSION','OBLIGATION','FINANCE_ITEM','CAPITAL_MILESTONE','LEGAL_ENTRY','CAPITAL_PARTICIPANT','CAPITAL_MATERIAL_REQUEST','CAPITAL_CONDITION','CAPITAL_ISSUE','CAPITAL_DECISION']);
const hasVersion = body => Number.isSafeInteger(body?.base_version) && body.base_version > 0;
const onlyFields = (body, fields) => body != null && typeof body === 'object' && !Array.isArray(body) &&
  Object.keys(body).every(key => fields.includes(key));
function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value+'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value;
}
const routes = writeRoutes.map(([method, template, action]) => ({
  method, action, path: new RegExp('^' + template.replace(/:(space|id|handoff)/g, uuid) + '$'),
}));
export function dailyWriteAction(method, rawUrl) {
  return routes.find(route => route.method === method && route.path.test(rawUrl))?.action;
}
function validPurgeScope(scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope) ||
      !Object.keys(scope).every(key => ['mode', 'space', 'q', 'ids'].includes(key))) return false;
  const uuidValue = value => typeof value === 'string' && uuidPattern.test(value);
  if (scope.space !== undefined && !uuidValue(scope.space)) return false;
  if (scope.q !== undefined && (typeof scope.q !== 'string' || scope.q.length > 100)) return false;
  if (scope.mode === 'scope') return scope.ids === undefined;
  return ['single', 'selected'].includes(scope.mode) && Array.isArray(scope.ids) &&
    scope.ids.length >= 1 && scope.ids.length <= (scope.mode === 'single' ? 1 : 50) &&
    new Set(scope.ids).size === scope.ids.length && scope.ids.every(uuidValue);
}
export function allowsDailyWrite(action, body) {
  if (!action || body?.device_id !== undefined || body?.sync_operations !== undefined) return false;
  if (action === 'triage-today-voice') return body?.consent === true && body.format === 'wav' &&
    typeof body.audio === 'string' && body.audio.length >= 1200 && body.audio.length <= 1_960_000 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(body.audio) &&
    (body.scope === undefined || typeof body.scope === 'string' && uuidPattern.test(body.scope)) &&
    Object.keys(body).every(key => ['consent', 'format', 'audio', 'scope'].includes(key));
  if (action === 'triage-today-input') return body?.consent === true &&
    typeof body.text === 'string' && body.text.length <= 2000 && body.text.trim().length > 0 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(body.text) &&
    (body.scope === undefined || typeof body.scope === 'string' && uuidPattern.test(body.scope)) &&
    Object.keys(body).every(key => ['consent', 'text', 'scope'].includes(key));
  if (action === 'create-task' || action === 'edit-task') return body?.kind === 'TASK' || body?.kind === 'PROJECT';
  if (action === 'append-project-handoff') return Number.isSafeInteger(body?.base_version) &&
    body.base_version > 0 && Array.isArray(body.source_refs) && (body.create_task === undefined || typeof body.create_task === 'boolean');
  if (action === 'edit-project-handoff') return Number.isSafeInteger(body?.base_version) && body.base_version > 0 &&
    Object.keys(body).length > 1 && Object.entries(body).every(([key, value]) => key === 'base_version' ||
      ['session_goal', 'confirmed_decisions', 'latest_version_text', 'open_questions', 'protected_boundaries', 'next_step_text']
        .includes(key) && typeof value === 'string');
  if (action === 'delete-project-handoff' || action === 'trash-task') return Number.isSafeInteger(body?.base_version) &&
    body.base_version > 0 && Object.keys(body).length === 1;
  if (action === 'trash-document') return Number.isSafeInteger(body?.base_version) && body.base_version > 0 &&
    Number.isSafeInteger(body.lifecycle_version) && body.lifecycle_version >= 0 && Object.keys(body).length === 2;
  if (action === 'propose-document-draft' || action === 'confirm-document-draft') {
    const selection = ['version_id','fragment','excerpt_hash','kind'];
    if (!body || typeof body.version_id !== 'string' || !uuidPattern.test(body.version_id) ||
        !Number.isSafeInteger(body.fragment) || body.fragment < 0 ||
        typeof body.excerpt_hash !== 'string' || !/^[a-f0-9]{64}$/.test(body.excerpt_hash) ||
        !['KNOWLEDGE_QA','TASK_EXTRACT'].includes(body.kind)) return false;
    if (action === 'propose-document-draft') return body.consent === true && onlyFields(body,[...selection,'consent']);
    return onlyFields(body,[...selection,'generation_id','token','title','body','confirmed']) &&
      body.confirmed === true && typeof body.generation_id === 'string' && uuidPattern.test(body.generation_id) &&
      typeof body.token === 'string' && /^h1:[a-f0-9]{64}$/.test(body.token) &&
      typeof body.title === 'string' && body.title.trim().length > 0 && body.title.length <= 200 &&
      typeof body.body === 'string' && body.body.trim().length > 0 && body.body.length <= 4000;
  }
  if (action === 'preview-trash-purge') return validPurgeScope(body);
  if (action === 'cancel-trash-purge') return body === undefined ||
    body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0;
  if (action === 'confirm-trash-purge') return typeof body?.preview_id === 'string' &&
    uuidPattern.test(body.preview_id) && validPurgeScope(body.scope) &&
    body.confirmation === (body.scope.mode === 'single' ? 'CONFIRM' : '删除') &&
    (body.risk_confirmation === undefined || body.risk_confirmation === '高风险删除') &&
    Object.keys(body).every(key => ['preview_id', 'scope', 'confirmation', 'risk_confirmation'].includes(key));
  if (action === 'create-specialty' || action === 'edit-specialty') return specialtyKinds.has(body?.kind);
  if (action === 'edit-profile') {
    return typeof body?.name === 'string' && typeof body.timezone === 'string' &&
      Number.isSafeInteger(body.base_version) && body.base_version > 0 && Object.keys(body).length === 3;
  }
  if (['trash-specialty', 'restore-note', 'restore-action', 'restore-specialty'].includes(action)) {
    return Number.isSafeInteger(body?.base_version) && body.base_version > 0 && Object.keys(body).length === 1;
  }
  if (action === 'complete-task') return hasVersion(body) && taskStates.has(body.state) &&
    onlyFields(body,['base_version','state','reason','feedback_note','waiver_reason']) &&
    ['reason','feedback_note','waiver_reason'].every(key => body[key] === undefined || typeof body[key] === 'string');
  if (action === 'set-task-focus') return hasVersion(body) && isDate(body.date) && [1,2,3,null].includes(body.rank) &&
    onlyFields(body,['base_version','date','rank']);
  if (action === 'create-meeting-note' || action === 'edit-meeting-note') return body?.visibility === 'OWNER_ONLY' &&
    (action === 'create-meeting-note' ? uuidPattern.test(body.workspace_id) && !!body.meeting : hasVersion(body));
  if (['edit-learning-item','set-learning-ability','edit-experiment','write-learning-review'].includes(action)) return hasVersion(body);
  if (action === 'create-experiment') return typeof body?.workspace_id === 'string' && uuidPattern.test(body.workspace_id);
  if (action === 'test-wechat-push') return onlyFields(body,[]) && Object.keys(body).length === 0;
  if (action === 'configure-wechat-push') return onlyFields(body,['enabled','channel','target_secret','morning_brief_enabled','morning_brief_hm']) &&
    typeof body.enabled === 'boolean' && ['wecom','pushplus','serverchan'].includes(body.channel) &&
    (body.target_secret === undefined || typeof body.target_secret === 'string' && body.target_secret.length <= 512) &&
    typeof body.morning_brief_enabled === 'boolean' && typeof body.morning_brief_hm === 'string' &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(body.morning_brief_hm);
  if (action === 'acknowledge-reminder') return Number.isSafeInteger(body?.base_version) && body.base_version > 0;
  if (action === 'create-ai-draft') return ['MEETING_SUMMARY','KNOWLEDGE_QA','TASK_EXTRACT'].includes(body?.task_kind) &&
    Array.isArray(body?.source_refs) && body.source_refs.length === 1;
  return true;
}
