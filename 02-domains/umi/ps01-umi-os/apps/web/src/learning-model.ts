export type Kind = 'LEARNING' | 'EXPERIMENT' | 'REVIEW';
export type Origin = 'COURSE_SOURCE' | 'PERSONAL_UNDERSTANDING' | 'AI_EXTENSION';
export type Ability = 'SEEN' | 'EXPLAINABLE' | 'PRACTICED' | 'DELIVERABLE' | 'REUSABLE';
export type Basis = 'NOT_MEASURED' | 'ESTIMATED' | 'MEASURED';
export type LearningType = 'COURSE' | 'SKILL' | 'EXERCISE' | 'EXPERIMENT' | 'CASE';
export type EvidenceStatus = 'VERIFIED' | 'UNAVAILABLE' | 'NO_EVIDENCE_REQUIRED' | 'INSUFFICIENT' | 'EVIDENCE_DELETED';
export type Reference = { source_id: string; source_version: string; locator: string; excerpt_hash?: string };
export type Redacted = { available: false; status?: 'SOURCE_DELETED'; label?: string };
export type DeletedTaskReference = { status: 'SOURCE_DELETED'; source_id: string; locator: 'deleted'; label: string };
export type RefEntry = Reference | Redacted | DeletedTaskReference;
export type Resolved = { available: true; reference: Reference; kind: string; field: string; text: string } | Redacted;
export type Target = { kind: Kind; id: string; version?: number };
export type Row<T> = { id: string; workspace_id: string; row_version: number; data: T };
export type Page<T> = { items: Row<T>[]; next_cursor: string | null };
export type Identity = { id: string; timezone: string; ai_draft_mode?: 'qwen' | 'local' };
export type Paragraph = { ordinal: number; field: string; content_origin: Origin; text: string; reference: Reference };
export type Related = { id: string; kind: Kind; title: string; row_version: number };
export type Listed = { title: string; kind: Kind; ability_state?: Ability; outcome_basis?: Basis };
export type Summary = { name: string };
export type History = { from_state: Ability; to_state: Ability; actor: string; at: string; reason: string;
    evidence_refs: RefEntry[]; evidence_status: EvidenceStatus; evidence_deleted?: boolean };
export type Detail = Listed & {
    version_id: string; sensitivity: string; visibility: string; learning_type?: LearningType; latest_job_id?: string | null;
    linked_project_id?: string | null; project_id?: string | null; learning_item_id?: string | null; parent_id?: string;
    parent_ref?: RefEntry | null; project_ref?: RefEntry | null; learning_item_ref?: RefEntry | null;
    scenario?: string; method?: string; hypothesis?: string; outcome?: string;
    sections?: { content_origin: Origin; text: string; link?: string; source_refs?: RefEntry[]; available?: boolean; source_deleted?: boolean;
        provider?: 'FAKE'|'QWEN'; draft_provider?: 'QWEN' }[];
    paragraphs: Paragraph[]; references?: Resolved[]; source_refs?: RefEntry[]; evidence_refs?: RefEntry[];
    ability_history?: History[]; evidence_status?: EvidenceStatus; related_records?: Related[];
    confirmed_tasks?: { id: string; title: string; state: string; source_refs: RefEntry[] }[];
    what_worked?: string; actual_effect?: string; deviation?: string; next_step?: string;
};
export const endpoints: Record<Kind, string> = { LEARNING: 'learning-items', EXPERIMENT: 'experiments', REVIEW: 'reviews' };
export function preferredKnowledgeSpace(spaces: readonly { id: string; type: string }[], tab: 'learning'|'experiments'|'documents'|'meetings', scope = '') {
    const preferredType = tab === 'learning' ? 'STUDY' : tab === 'experiments' ? 'NOTES' : 'WORK';
    return spaces.find(space => space.id === scope)?.id ?? spaces.find(space => space.type === preferredType)?.id ?? spaces[0]?.id ?? '';
}
export const kinds: Record<Kind, string> = { LEARNING: '学习条目', EXPERIMENT: '实验', REVIEW: '复盘' };
export const origins: Record<Origin, string> = { COURSE_SOURCE: '课程来源', PERSONAL_UNDERSTANDING: '个人理解', AI_EXTENSION: 'AI 延伸' };
export const types: Record<LearningType, string> = { COURSE: '课程', SKILL: '技能', EXERCISE: '练习 / 作业', EXPERIMENT: '实验', CASE: '案例' };
export const abilities: Record<Ability, string> = { SEEN: '看过', EXPLAINABLE: '能解释', PRACTICED: '练习过', DELIVERABLE: '能独立交付', REUSABLE: '有复用证据' };
export const bases: Record<Basis, string> = { NOT_MEASURED: '尚未测量', ESTIMATED: '估计', MEASURED: '实测' };
export const trialBases: Record<Basis, string> = { ...bases, ESTIMATED: '本人实测记录', MEASURED: '有证据的实测' };
export const evidenceLabels: Record<EvidenceStatus, string> = { VERIFIED: '证据可核验', UNAVAILABLE: '部分证据已失效', EVIDENCE_DELETED: '证据已删除',
    NO_EVIDENCE_REQUIRED: '本状态可由本人说明', INSUFFICIENT: '现有证据不足' };
export const taskStates: Record<string, string> = { DONE: '已完成', INBOX: '待整理', READY: '待处理',
    IN_PROGRESS: '进行中', WAITING: '等待反馈', SUBMITTED: '已提交', CANCELLED: '已取消' };
export const fieldNames: Record<string, string> = { title: '标题', hypothesis: '实验假设', method: '实验方法', outcome: '实验结果',
    what_worked: '做了什么', actual_effect: '实际效果', deviation: '偏差原因', next_step: '下一步', scenario: '使用场景' };
export const isRef = (entry: RefEntry): entry is Reference => 'source_version' in entry;
export const deletedRef = (entry: RefEntry) => 'status' in entry && entry.status === 'SOURCE_DELETED';
export const refKey = (ref: Reference) => [ref.source_id, ref.source_version, ref.locator].join('|');
export function refLabel(ref: Reference) {
    const match = /^(learning|experiment|review|meeting)\/paragraph\/(\d+)$/.exec(ref.locator);
    const prefix: Record<string, string> = { learning: '学习', experiment: '实验', review: '复盘', meeting: '会议' };
    let label = match ? prefix[match[1]] + (match[2] === '0' ? '标题' : '原文第 ' + match[2] + ' 段') : '';
    if (!label) {
        const pdf = /^pdf\/page\/(\d+)\/item\/(\d+)/.exec(ref.locator);
        const word = /^word\/document\.xml\/paragraph\/(\d+)/.exec(ref.locator);
        const positions: Record<string, string> = { filename: '文档标题', source_label: '文档来源', 'task/title': '任务标题',
            'task/content': '任务正文', 'project/title': '项目标题', 'project/content': '项目正文' };
        label = pdf ? 'PDF 第 ' + pdf[1] + ' 页 · 文本项 ' + pdf[2] : word ? 'DOCX 第 ' + word[1] + ' 段' : positions[ref.locator] || ref.locator;
    }
    return label + ' · v' + ref.source_version;
}
export const query = (space: string, extra: Record<string, string> = {}) =>
    '?' + new URLSearchParams({ workspace_id: space, ...extra });
export function pathFor(t: Target, space: string) {
    return '/api/v1/' + endpoints[t.kind] + '/' + encodeURIComponent(t.id) +
        query(space, t.version ? { version: String(t.version) } : {});
}
export function isTarget(value: unknown): value is Target {
    if (!value || typeof value !== 'object') return false;
    const t = value as Partial<Target>;
    return (t.kind === 'LEARNING' || t.kind === 'EXPERIMENT' || t.kind === 'REVIEW') &&
        typeof t.id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(t.id) &&
        (t.version === undefined || (Number.isSafeInteger(t.version) && t.version > 0));
}
export const sameRef = (left: Reference, right: Reference) => refKey(left) === refKey(right) &&
    (!left.excerpt_hash || !right.excerpt_hash || left.excerpt_hash === right.excerpt_hash);
export function readableRefs(entries: RefEntry[]) {
    if (!entries.every(isRef)) throw Error('有引用已失效。请先核对并移除失效引用，再更换这组材料。');
    return entries;
}
export type Mode = 'newLearning' | 'editLearning' | 'ability' | 'newExperiment' | 'editExperiment' | 'newReview';
export type Values = {
    title: string; learningType: LearningType; origin: Exclude<Origin, 'AI_EXTENSION'>; text: string; link: string;
    project: string; learning: string; scenario: string; refs: RefEntry[]; sectionRefs: RefEntry[]; evidence: RefEntry[];
    ability: Ability; reason: string; hypothesis: string; method: string; basis: Basis; outcome: string;
    worked: string; effect: string; deviation: string; next: string;
};
export type Draft = { mode: Mode; target?: Target; base: number; initial: Values; values: Values };
export function makeDraft(mode: Mode, row?: Row<Detail>, trial = false): Draft {
    const data = row?.data;
    const editing = mode === 'editLearning' || mode === 'editExperiment';
    const order = Object.keys(abilities) as Ability[];
    const values: Values = { title: editing ? data?.title || '' : '', learningType: data?.learning_type || 'COURSE',
        origin: mode === 'newLearning' && !trial ? 'COURSE_SOURCE' : 'PERSONAL_UNDERSTANDING', text: '', link: '',
        project: editing || mode === 'newExperiment' ? data?.linked_project_id || data?.project_id || '' : '',
        learning: mode === 'newExperiment' && data?.kind === 'LEARNING' ? row!.id : (editing ? data?.learning_item_id || '' : ''),
        scenario: editing ? data?.scenario || '' : '', refs: editing ? data?.source_refs || [] : [], sectionRefs: [],
        evidence: mode === 'editExperiment' ? data?.evidence_refs || [] : [],
        ability: order[Math.min(order.length - 1, order.indexOf(data?.ability_state || 'SEEN') + 1)],
        reason: mode === 'ability' && trial ? '本人已梳理掌握' : '',
        hypothesis: editing ? data?.hypothesis || '' : '', method: editing ? data?.method || '' : '',
        basis: editing ? data?.outcome_basis || 'NOT_MEASURED' : 'NOT_MEASURED', outcome: editing ? data?.outcome || '' : '',
        worked: '', effect: '', deviation: '', next: '' };
    return { mode, target: row ? { kind: row.data.kind, id: row.id } : undefined, base: row?.row_version || 0, initial: values, values };
}
export function writeBody(draft: Draft, space: string): Record<string, unknown> {
    const v = draft.values, initial = draft.initial;
    const changed = (key: keyof Values) => JSON.stringify(v[key]) !== JSON.stringify(initial[key]);
    const strip = (s: string) => s.trim();
    const section = { content_origin: v.origin, text: v.text,
        ...(v.origin === 'COURSE_SOURCE' && strip(v.link) ? { link: strip(v.link) } : {}) };
    if (draft.mode === 'newLearning' && !strip(v.title)) throw Error('请填写学习标题。');
    if ((draft.mode === 'newLearning' || draft.mode === 'editLearning') && v.text && !strip(v.text) && !section.link)
        throw Error('录入的内容只有空白，请补全正文或清空此栏。');
    if (draft.mode === 'newLearning') return { workspace_id: space, title: strip(v.title), learning_type: v.learningType, ability_state: 'SEEN',
        ...section, ...(v.project ? { linked_project_id: v.project } : {}), ...(strip(v.scenario) ? { scenario: strip(v.scenario) } : {}),
        source_refs: readableRefs(v.refs) };
    if (draft.mode === 'ability' && !strip(v.reason)) throw Error('请说明能力变更理由。');
    if (draft.mode === 'ability') return { base_version: draft.base, ability_state: v.ability, reason: v.reason, evidence_refs: readableRefs(v.evidence) };
    if (draft.mode === 'newReview' && [v.worked, v.effect, v.deviation, v.next].some(s => !strip(s))) throw Error('请填完复盘的四项记录。');
    if (draft.mode === 'newReview') return { workspace_id: space, parent_id: draft.target?.id, base_version: draft.base,
        what_worked: v.worked, actual_effect: v.effect, deviation: v.deviation, next_step: v.next, evidence_refs: readableRefs(v.evidence) };
    const body: Record<string, unknown> = {};
    if (draft.mode === 'editLearning') {
        if (changed('title')) body.title = strip(v.title);
        if (changed('project')) body.linked_project_id = v.project || null;
        if (changed('scenario')) body.scenario = strip(v.scenario);
        if (changed('refs')) body.source_refs = readableRefs(v.refs);
        if (strip(v.text) || section.link) body.section = { ...section, source_refs: readableRefs(v.sectionRefs) };
        else if (v.sectionRefs.length) throw Error('请先录入与本段来源对应的正文或课程链接。');
    } else {
        const fresh = draft.mode === 'newExperiment';
        if (fresh && (!strip(v.hypothesis) || !strip(v.method))) throw Error('请填写实验假设和方法。');
        if (v.basis !== 'NOT_MEASURED' && (fresh || changed('basis') || changed('outcome')) && !strip(v.outcome))
            throw Error('请填写实验结果。');
        if (v.basis === 'MEASURED' && (fresh || changed('basis') || changed('evidence')) && !v.evidence.some(isRef))
            throw Error('请先添加可核验的实测证据。');
        if ((fresh && strip(v.title)) || (!fresh && changed('title'))) body.title = strip(v.title);
        if ((fresh && v.project) || (!fresh && changed('project'))) body.project_id = v.project || null;
        if ((fresh && v.learning) || (!fresh && changed('learning'))) body.learning_item_id = v.learning || null;
        if ((fresh && strip(v.scenario)) || (!fresh && changed('scenario'))) body.scenario = strip(v.scenario);
        if (fresh || changed('hypothesis')) body.hypothesis = v.hypothesis;
        if (fresh || changed('method')) body.method = v.method;
        if (fresh || changed('basis')) body.outcome_basis = v.basis;
        if ((fresh && v.basis !== 'NOT_MEASURED') || (!fresh && (changed('outcome') || changed('basis'))))
            body.outcome = v.basis === 'NOT_MEASURED' ? '' : v.outcome;
        if (fresh || changed('refs')) body.source_refs = readableRefs(v.refs);
        if (fresh || changed('evidence')) body.evidence_refs = readableRefs(v.evidence);
        if (fresh) return { ...body, workspace_id: space };
    }
    if (!Object.keys(body).length) throw Error('请先修改内容或追加一段记录。');
    return { ...body, base_version: draft.base };
}
