import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { DateTime } from 'luxon';
import { ApiError, Icon, aiOutboundHeaders, message, rawApi } from './shared';
import {coreWrites} from './read-only-view';
import { read, readBody, usePrivateRead, useViewport, visible } from './meetings';
import { LearningForm } from './learning-forms';
import { RecordView, type Job, type Proposal } from './learning-detail';
import { generationFailure, readAgain, verifyResult } from './draft-paragraph';
import { EvidencePicker, LearningLinks, Pager, type Access } from './learning-sources';
import { abilities, bases, endpoints, isTarget, kinds, makeDraft, pathFor, query, refKey, sameRef, trialBases, writeBody } from './learning-model';
import type { Detail, Draft, Identity, Kind, Listed, Mode, Page, Reference, Row, Target, Values } from './learning-model';
import type { DeletedData } from './data-management-delete';
import type { KnowledgeTarget } from './workbench-search-types';
import './learning.css';

type Props = { space: string; onDenied: () => void; fixedTab?: 'LEARNING'|'EXPERIMENT'; startNew?: boolean;
    initial?: KnowledgeTarget|null; navigate?: (target:KnowledgeTarget)=>void };
type Incoming = { target: Target; serial: number };
type Operation = { kind: Mode | 'generate' | 'editProposal' | 'confirm'; url: string; method: 'POST' | 'PATCH'; source?: Target;
    key: string; actor: string; space: string; json: string; outbound?:boolean };
type Receipt = { id?: string; workspace_id?: string; row_version?: number; job_id?: string; is_synthetic?: boolean;
    data?: { status?: string; task_id?: string; learning_id?: string } };
const saved: Record<Operation['kind'], string> = {
    newLearning: '已保存学习条目。', editLearning: '学习修改已保存。', newExperiment: '已保存实验。', editExperiment: '实验修改已保存。',
    ability: '能力变更与证据已写入历史。', newReview: '已保存复盘。', generate: '草稿已生成，等待本人确认。',
    editProposal:'已保存草稿修改，请核对新版本。', confirm: '已确认这条草稿。',
};
const errors: Record<string, string> = {
    INSUFFICIENT_ABILITY_EVIDENCE: '现有证据不足以支持这个能力状态。请核对证据类型、完成状态和项目或场景。',
    INVALID_ABILITY_TRANSITION: '请按相邻阶段逐步升级，并在下调时写明理由。',
    MEASUREMENT_EVIDENCE_REQUIRED: '实测结果需要可核验的依据。请添加证据后再保存。',
    INVALID_SOURCE_REFERENCE: '所选引用已失效或与原段不符，请重新选择。',
    LEARNING_BODY_TOO_LARGE: '本次提交超过 24,000 字节。请缩短内容或分段保存。',
    SOURCE_CHANGED: '内容正在更新，请重新核对当前版本。',
    SOURCE_VERSION_CHANGED: '来源版本已有变化，请重新核对原段。',
    INVALID_EXPERIMENT_OUTCOME: '请核对结果依据。尚未测量时应留空，实测或估计需要填写结果。',
    STALE_PROPOSAL: '原文或草稿已发生变化，请重新生成并核对。',
    CONFIRMATION_MISMATCH: '确认凭据与草稿不一致，请重新核对。',
    PROPOSAL_NOT_PENDING: '这条草稿已有决定，请查看当前状态。',
};
const describe = (e: unknown) => e instanceof Error && errors[e.message] || message(e);
const refTarget = (t: Target) => t.kind + '/' + t.id;
const dirty = (d: Draft) => JSON.stringify(d.initial) !== JSON.stringify(d.values);

export function Learning({ space, onDenied, fixedTab, initial, navigate, startNew }: Props) {
    const [expanded, setExpanded] = useState(true), [incoming, setIncoming] = useState<Incoming | null>(null);
    const serial = useRef(0);
    useLayoutEffect(()=>{
        if(initial?.workspace_id===space&&isTarget(initial))
            setIncoming({target:{id:initial.id,kind:initial.kind},serial:++serial.current});
    },[initial,space]);
    useLayoutEffect(() => {
        const open = (event: Event) => {
            const data = (event as CustomEvent).detail;
            if (data?.space !== space || !isTarget(data)) return;
            setIncoming({ target: { id: data.id, kind: data.kind, version: data.version }, serial: ++serial.current });
            setExpanded(true);
        };
        window.addEventListener('mwb-open-learning', open);
        return () => window.removeEventListener('mwb-open-learning', open);
    }, [space]);
    const close = useCallback(() => { setExpanded(false); setIncoming(null); }, []);
    return <section className="learning-workspace" aria-label="学习与实验">
        {!fixedTab&&<header className="learning-heading"><h2><Icon name="book"/>学习与实验</h2>
            {!expanded && <button type="button" className="secondary" aria-expanded={false} onClick={() => setExpanded(true)}>展开学习与实验</button>}</header>}
        {expanded && <Workspace key={space} space={space} onDenied={onDenied} fixedTab={fixedTab} navigate={navigate} incoming={incoming} close={close} startNew={startNew}/>}
    </section>;
}

function Workspace({ space, onDenied, incoming, close, fixedTab, navigate, startNew }: Props & { incoming: Incoming | null; close: () => void }) {
    const viewport = useViewport(onDenied);
    const [revision, bump] = useState(0), [tab, setTab] = useState<'LEARNING' | 'EXPERIMENT'>(fixedTab??'LEARNING'), [cursor, page] = useState('');
    const [target, select] = useState<Target | null>(null), [draft, setDraft] = useState<Draft | null>(() =>
        startNew ? makeDraft(fixedTab === 'EXPERIMENT' ? 'newExperiment' : 'newLearning', undefined, coreWrites) : null);
    const [conflict, setConflict] = useState(false), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
    const [pending, setPending] = useState<Operation | null>(null), pendingRef = useRef<Operation | null>(null), flight = useRef(false);
    const [jobs, setJobs] = useState<Record<string, { id: string; version: string }>>({});
    const [selectedParagraph, selectParagraph] = useState('');
    const [draftNotice, setDraftNotice] = useState('');
    const [dismissedDrafts, setDismissedDrafts] = useState<string[]>([]);
    const [browse, setBrowse] = useState(false), [origin, setOrigin] = useState<Reference | null>(null);
    const [unavailableJob, setUnavailableJob] = useState('');
    const [offlineText, setOfflineText] = useState<{ epoch: number; prefix: string; text: string; basis: Values['basis'] } | null>(null);
    const actor = useRef(''), last = useRef<{ target: Target; version: number; outcome: string; basis: Values['basis'] } | null>(null), handled = useRef(0);
    const content = useRef<HTMLDivElement>(null), focusRequested = useRef<'form' | 'record' | null>(null);
    const identity = usePrivateRead<Identity>('/api/v1/me', viewport, 0, onDenied);
    const listUrl = '/api/v1/' + endpoints[tab] + query(space, cursor ? { cursor } : {});
    const listRead = usePrivateRead<Page<Listed>>(listUrl, viewport, revision, onDenied);
    const me = identity.value, list = listRead.value;
    const allowed = !!me && (!actor.current || me.id === actor.current) && !!list && list.items.every(r => r.workspace_id === space);
    const access: Access = { space, viewport, revision, onDenied };
    const removedRecord = useCallback(() => {
        reset(); select(null); changePending(null); page(''); bump(n => n + 1); setNotice('该条资料已删除或不可访问。');
    }, []);
    const missing = useCallback((cause?: unknown) => {
        if (cause instanceof ApiError && cause.status === 404) removedRecord(); else onDenied();
    }, [removedRecord, onDenied]);
    useLayoutEffect(() => {
        const removed = (e: Event) => { const item = (e as CustomEvent<DeletedData>).detail;
            if (item.space === space && item.kind === target?.kind && item.id === target?.id) removedRecord(); };
        window.addEventListener('mwb-data-deleted', removed);
        return () => window.removeEventListener('mwb-data-deleted', removed);
    }, [space, target?.id, target?.kind, removedRecord]);
    const details = usePrivateRead<Row<Detail>>(allowed && target ? pathFor(target, space) : null, viewport, revision, missing);
    const record = details.value;
    const row = target && record?.id === target.id && record.workspace_id === space && record.data.kind === target.kind &&
        (!target.version || record.row_version === target.version) ? record : undefined;
    const localJob = target ? jobs[refTarget(target)] : undefined;
    const jobId = row && target && !target.version ?
        (localJob?.version === String(row.row_version) ? localJob.id : row.data.latest_job_id) : undefined;
    const denyJob = useCallback((cause?: unknown) => {
        if (cause instanceof ApiError && cause.status === 404 && jobId) setUnavailableJob(jobId); else onDenied();
    }, [jobId, onDenied]);
    const jobRead = usePrivateRead<Row<Job>>(allowed && row && jobId && jobId !== unavailableJob ?
        '/api/v1/ai/jobs/' + encodeURIComponent(jobId) : null, viewport, revision, denyJob);
    const j = jobRead.value;
    const job = j && j.id === jobId && j.workspace_id === space &&
        (j.data.mode==='FAKE'&&j.data.is_synthetic===true || j.data.mode==='QWEN'&&typeof j.data.is_synthetic==='boolean') && row &&
        ((row.data.kind === 'REVIEW' && j.data.task_kind === 'TASK_EXTRACT') || (row.data.kind === 'LEARNING' && ['TASK_EXTRACT','KNOWLEDGE_QA'].includes(j.data.task_kind))) &&
        j.data.source_refs.length && j.data.source_refs.every(ref => ref.source_id === row.id) ? j.data : undefined;
    const locked = !!pending || busy;
    const offline = viewport.view.front && !viewport.view.online;
    useLayoutEffect(() => {
        if (me && actor.current && me.id !== actor.current) { onDenied(); return; }
        if (allowed && me) actor.current = me.id;
        if (allowed && target && !target.version && row) last.current = { target, version: row.row_version,
            outcome: row.data.outcome || '', basis: row.data.outcome_basis || 'NOT_MEASURED' };
    }, [me, allowed, target, row, onDenied]);
    useLayoutEffect(() => {
        if (!allowed || !focusRequested.current) return;
        const selector = focusRequested.current === 'form' ? 'form h3' : '.learning-record h3';
        const heading = content.current?.querySelector<HTMLElement>(selector);
        if (heading) { focusRequested.current = null; heading.focus(); }
    }, [allowed, draft, row]);

    function changePending(op: Operation | null) { pendingRef.current = op; setPending(op); }
    function canLeave() {
        if (pendingRef.current || flight.current) { setNotice('原操作仍待核实，请先重试。'); return false; }
        return !draft || !dirty(draft) || window.confirm('放弃本页尚未保存的编辑？');
    }
    function reset() {
        setDraft(null); setConflict(false); setOrigin(null); setBrowse(false); setOfflineText(null); setUnavailableJob(''); setNotice(''); last.current = null;
        selectParagraph(''); setDraftNotice('');
    }
    function go(next: Target) {
        if (!isTarget(next) || !canLeave()) return;
        if(fixedTab&&navigate&&next.kind!=='REVIEW'&&next.kind!==fixedTab&&!next.version){
            navigate({surface:'knowledge',workspace_id:space,id:next.id,kind:next.kind});return;
        }
        focusRequested.current = 'record'; reset(); select(next); page('');
        if (next.kind !== 'REVIEW') setTab(next.kind);
    }
    useLayoutEffect(() => {
        if (!incoming || handled.current === incoming.serial) return;
        handled.current = incoming.serial; go(incoming.target);
    }, [incoming]);
    function switchList(next: 'LEARNING' | 'EXPERIMENT', nextCursor = '') {
        if (!canLeave()) return;
        reset(); select(null); page(nextCursor); setTab(next);
    }
    function edit(mode: Mode) {
        if (!allowed || !identity.live() || !listRead.live() || !canLeave()) return;
        const source = mode === 'newLearning' ? undefined : mode === 'newExperiment'
            ? (row?.data.kind === 'LEARNING' && !target?.version ? row : undefined) : row;
        if (mode !== 'newLearning' && mode !== 'newExperiment' && (!source || !details.live() || target?.version)) return;
        if (source && !details.live()) return;
        setConflict(false); setBrowse(false); setOrigin(null); setOfflineText(null); setNotice('');
        if (!source) { select(null); last.current = null; }
        focusRequested.current = 'form'; setDraft(makeDraft(mode, source, coreWrites));
    }
    function patch(fields: Partial<Values>) { setDraft(d => d ? { ...d, values: { ...d.values, ...fields } } : null); }
    function cancel() { if (canLeave()) { setDraft(null); setConflict(false); setOfflineText(null); setNotice(''); } }
    function rebase() {
        if (!draft || !details.live() || !row || row.id !== draft.target?.id || row.row_version === draft.base) return;
        const current = makeDraft(draft.mode, row, coreWrites);
        const changes = Object.fromEntries((Object.keys(draft.values) as (keyof Values)[])
            .filter(key => JSON.stringify(draft.values[key]) !== JSON.stringify(draft.initial[key])).map(key => [key, draft.values[key]]));
        if (draft.mode === 'ability') changes.ability = draft.values.ability;
        setDraft({ ...current, values: { ...current.values, ...changes } }); setConflict(false);
        setNotice('已采用当前版本作为比较基准，请核对保留的编辑后保存。');
    }

    async function execute(op: Operation) {
        if (flight.current || pendingRef.current !== op || op.space !== space) return;
        const generating = op.kind === 'generate';
        const selected = generating ? (JSON.parse(op.json) as {source_refs:Reference[]}).source_refs[0] : undefined;
        const epoch = viewport.current.current.epoch;
        const current = () => visible(viewport, epoch) && pendingRef.current === op;
        if (!current()) {
            if (generating) { changePending(null); setDraftNotice(readAgain); }
            return;
        }
        async function prove(source?: Target) {
            const route = source ? pathFor({ kind: source.kind, id: source.id }, space) : '/api/v1/learning-items' + query(space);
            const signal = generating ? AbortSignal.timeout(2100) : undefined;
            const check = source ? read(route,signal).then(readBody<Row<Detail>>).then(r =>
                r.id === source.id && r.workspace_id === space && (!selected || String(r.row_version) === selected.source_version &&
                    r.data.paragraphs.some(p => sameRef(p.reference, selected)))) :
                read(route).then(readBody<Page<Listed>>).then(r => r.items.every(i => i.workspace_id === space));
            const [user, inScope] = await Promise.all([read('/api/v1/me',signal).then(readBody<Identity>), check]);
            if (!current()) return false;
            if (user.id !== op.actor || actor.current !== op.actor) { onDenied(); return false; }
            if (!inScope || (generating && (user.ai_draft_mode==='qwen')!==!!op.outbound)) {
                if (!generating) onDenied();
                return false;
            }
            return true;
        }
        flight.current = true; setBusy(true); setNotice('');
        let submitting = false, sent = false;
        try {
            if (!await prove(op.source)) { if (generating) setDraftNotice(readAgain); return; }
            submitting = true;
            const reply = await rawApi<Receipt>(op.url, op.method, JSON.parse(op.json), op.key,
                { 'X-MWB-Expected-Actor': op.actor,...(op.outbound?aiOutboundHeaders:{}) },
                generating ? () => { if (!current()) throw Error('AI_READ_RECHECK'); sent = true; } : undefined);
            submitting = false;
            if (!current()) { if (generating) setDraftNotice(verifyResult); return; }
            let result = op.source;
            if (op.kind === 'generate') {
                if (typeof reply.is_synthetic!=='boolean' || !reply.job_id || !op.source) throw Error('草稿回执无法核验。');
            } else if (op.kind === 'editProposal') {
                if(reply.workspace_id!==space||reply.data?.status!=='PENDING'||!Number.isSafeInteger(reply.row_version))throw Error('草稿修订回执无法核验。');
            } else if (op.kind === 'confirm') {
                if (!op.source || reply.workspace_id !== space || reply.data?.status !== 'CONFIRMED') throw Error('确认回执无法核验。');
            } else {
                const kind: Kind = op.kind === 'newReview' ? 'REVIEW' : op.kind === 'newExperiment' || op.kind === 'editExperiment' ? 'EXPERIMENT' : 'LEARNING';
                if (!reply.id || reply.workspace_id !== space || !Number.isSafeInteger(reply.row_version) ||
                    ((op.kind === 'ability' || op.kind === 'editLearning' || op.kind === 'editExperiment') && reply.id !== op.source?.id)) throw Error('记录回执无法核验。');
                result = { kind, id: reply.id };
            }
            // A new material or a slowly delivered receipt may already have invalidated
            // the list lease. Reauthorize the actual record and actor before settling.
            if (!await prove(result)) { if (generating) setDraftNotice(verifyResult); return; }
            changePending(null);
            if (op.kind === 'generate' && op.source) {
                setJobs(old => ({ ...old, [refTarget(op.source!)]: { id: reply.job_id!, version: selected!.source_version } }));
                setUnavailableJob('');
                setDraftNotice('');
            }
            else if (op.kind !== 'confirm' && op.kind!=='editProposal' && result) {
                focusRequested.current = 'record'; reset(); select(result); page('');
                if (result.kind !== 'REVIEW') setTab(result.kind);
            }
            if (!generating) setNotice(saved[op.kind]);
            bump(v => v + 1);
        } catch (e) {
            if (generating) {
                setDraftNotice(generationFailure(e,sent,current()));
                return;
            }
            if (!current()) return;
            if (submitting && e instanceof ApiError && e.status === 404) {
                try {
                    // A removed citation or draft can yield a 404 while the
                    // underlying learning record remains private and readable.
                    if (!await prove(op.source)) return;
                    changePending(null); setNotice('关联来源或草稿当前不可访问，请核对当前记录。'); bump(v => v + 1); return;
                } catch (proofError) {
                    if (!current()) return;
                    if (!(proofError instanceof ApiError) || ![401, 403, 404].includes(proofError.status)) {
                        setNotice('暂时无法核实访问和操作结果。联网后可重试原操作。'); return;
                    }
                }
            }
            if (e instanceof ApiError && [401, 403, 404].includes(e.status)) { onDenied(); return; }
            if (e instanceof ApiError && e.status < 500 && ![408, 425, 429].includes(e.status)) {
                changePending(null);
                if (e.status === 409 && e.message === 'VERSION_CONFLICT') setConflict(true);
                setNotice(describe(e)); bump(v => v + 1);
            } else setNotice('尚未核实操作结果。重试会沿用原操作键、内容和版本。');
        } finally {
            if(generating&&pendingRef.current===op)changePending(null);
            flight.current = false;
            if (viewport.current.current.mounted) setBusy(false);
        }
    }
    function stage(kind: Operation['kind'], url: string, method: Operation['method'], body: unknown, source?: Target,outbound=false) {
        if (pendingRef.current || flight.current || !actor.current) return false;
        const view = viewport.current.current;
        const disconnected = !coreWrites && view.front && !view.online && kind !== 'generate' && kind !== 'confirm' && kind!=='editProposal';
        // Generation revalidates the exact version with a fresh read in execute.
        if (kind !== 'generate' && !disconnected && (!identity.live() || !listRead.live() || (source && !details.live()))) return false;
        const op: Operation = { kind, url, method, json: JSON.stringify(body), source, key: crypto.randomUUID(), actor: actor.current, space,outbound };
        changePending(op);
        if (disconnected) setNotice('已暂存原操作。联网后可重试。'); else void execute(op);
        return true;
    }
    function save(d = draft) {
        if (!d || conflict) return;
        try {
            const body = writeBody(d, space), name = d.mode;
            const url = name === 'newReview' ? '/api/v1/reviews' : name === 'newLearning' ? '/api/v1/learning-items' :
                name === 'newExperiment' ? '/api/v1/experiments' : d.target ? '/api/v1/' + endpoints[d.target.kind] + '/' + encodeURIComponent(d.target.id) +
                    (name === 'ability' ? '/ability' : '') : '';
            if (!url) return;
            stage(name, url, name === 'editExperiment' || name === 'editLearning' ? 'PATCH' : 'POST', body, d.target);
        } catch (e) { setNotice(describe(e)); }
    }
    function generate(ref: Reference,asTask=false) {
        if (pendingRef.current || flight.current) return;
        setDraftNotice('');
        if (!target || target.version !== undefined || !me || !row || selectedParagraph !== refKey(ref) ||
            !row.data.paragraphs.some(p => sameRef(p.reference, ref))) { setDraftNotice(readAgain); return; }
        const learning = target.kind === 'LEARNING'&&!asTask, zone = me.timezone || 'Asia/Shanghai', now = DateTime.now().setZone(zone).startOf('second');
        if (!now.isValid) { setDraftNotice('业务时区暂时无法核验。'); return; }
        const started = stage('generate', '/api/v1/ai/jobs', 'POST', { workspace_id: space, task_kind: learning ? 'KNOWLEDGE_QA' : 'TASK_EXTRACT',
            instruction: learning ? '根据这段手工学习记录拟一条延伸，保留依据与不确定项。' : '根据这一学习或复盘原段拟一条待确认的行动，保留依据与不确定项。',
            source_refs: [ref], reference_clock: { kind: 'ZONED_DATETIME', instant: now.toUTC().toISO({ suppressMilliseconds: true }),
                local: now.toFormat("yyyy-MM-dd'T'HH:mm:ss"), tzid: zone } }, target, me.ai_draft_mode === 'qwen');
        if (!started) setDraftNotice(readAgain);
    }
    function editProposal(p:Proposal,fields:{title:string;body:string}){
        if(!target||target.version||!job?.source_current||!jobRead.live()||!details.live()||
            !job.proposals.some(x=>x.id===p.id&&x.status==='PENDING'&&x.version===p.version)) {
            setDraftNotice(readAgain); return;
        }
        if (!stage('editProposal','/api/v1/ai/proposals/'+encodeURIComponent(p.id),'PATCH',
            {base_version:p.version,decision:'EDIT',fields},target)) setDraftNotice(readAgain);
    }
    function confirm(p: Proposal) {
        if (!target || target.version || !row || !job || !jobRead.live() || !job.source_current || !p.confirmation_token || p.status !== 'PENDING' ||
            !job.proposals.some(other => other.id === p.id && other.proposal_hash === p.proposal_hash) ||
            !job.source_refs.every(ref => ref.source_id === row.id && ref.source_version === String(row.row_version))) {
            setDraftNotice(readAgain); return;
        }
        if (!stage('confirm', '/api/v1/ai/proposals/' + encodeURIComponent(p.id) + '/confirm', 'POST', { expected_proposal_version: p.version,
            proposal_hash: p.proposal_hash, confirmation_token: p.confirmation_token, accepted_action_indices: [0] }, target)) setDraftNotice(readAgain);
    }

    const offlineHead = offline && last.current && target && !target.version && last.current.target.id === target.id &&
        (target.kind === 'LEARNING' || target.kind === 'EXPERIMENT') ? last.current : null;
    const local = offlineText?.epoch === viewport.view.epoch ? offlineText : null;
    const offlineBasis = local?.basis || ((draft?.values.basis || offlineHead?.basis) === 'MEASURED' ? 'MEASURED' : 'ESTIMATED');
    const offlineLabel = target?.kind === 'EXPERIMENT' ? '离线实验结果' :
        draft?.values.origin === 'COURSE_SOURCE' ? '离线续写课程摘要' : '离线追加个人理解';
    function offlineEdit(text: string, basis: Values['basis']) {
        if (!offlineHead || draft && draft.mode !== 'editLearning' && draft.mode !== 'editExperiment' || locked || conflict) return;
        const learning = offlineHead.target.kind === 'LEARNING';
        const prefix = local?.prefix ?? (learning ? draft?.values.text || '' : draft?.values.outcome ?? offlineHead.outcome);
        const combined = text ? prefix + (prefix && !/[\r\n]$/.test(prefix) ? '\n' : '') + text : prefix;
        setOfflineText({ epoch: viewport.view.epoch, prefix, text, basis });
        // Never echo a saved server field while disconnected. The only visible
        // editor holds text typed in this offline interval.
        setDraft(old => {
            const d = old || { ...makeDraft(offlineHead.target.kind === 'LEARNING' ? 'editLearning' : 'editExperiment'),
                target: offlineHead.target, base: offlineHead.version };
            if (d.mode === 'editLearning') return { ...d, values: { ...d.values, text: combined } };
            return { ...d, values: { ...d.values, outcome: combined, basis } };
        });
    }
    const failure = [identity, listRead, details, jobRead].map(r => r.failure).find(Boolean);
    return <div className="learning-content" ref={content}>
        <div className="learning-buttons">{allowed && !draft && <>
            {fixedTab!=='EXPERIMENT'&&<button type="button" className="primary" disabled={locked} onClick={() => edit('newLearning')}>新建学习条目</button>}
            {fixedTab!=='LEARNING'&&<button type="button" className={fixedTab?'primary':'secondary'} disabled={locked} onClick={() => edit('newExperiment')}>新建实验</button>}</>}
            {!fixedTab&&<button type="button" onClick={() => { if (canLeave()) close(); }}>收起学习与实验</button>}</div>
        {((allowed || offline) && notice) && <p role="status" className="learning-notice">{notice}</p>}
        {failure && viewport.view.front && viewport.view.online && <p role="alert">{failure}</p>}
        {pending && viewport.view.front && <section className="learning-pending" aria-label="学习待核实操作">
            <p role="status">{busy ? '正在核实原操作…' : '待同步 · 本页保留原操作和版本。'}</p>
            <button type="button" disabled={busy || !allowed || (!!pending.source && !row)} onClick={() => void execute(pending)}>重试原操作</button></section>}
        {!allowed && <p role="status">{offline ? '离线中。服务端原文已收起，待同步内容保留在本页。' :
            viewport.view.front ? '正在核验学习资料访问权限…' : '学习资料已收起。'}</p>}
        {!coreWrites && offline && !locked && !conflict && <>
            {offlineHead && (!draft || draft.mode === 'editLearning' || draft.mode === 'editExperiment') && <section aria-label="离线学习编辑">
                <label>{offlineLabel}<textarea rows={3} autoComplete="off" aria-label={offlineLabel} maxLength={10000} value={local?.text || ''}
                    onChange={e => offlineEdit(e.target.value, offlineBasis)}/></label>
                {target?.kind === 'EXPERIMENT' && <label>离线结果依据<select aria-label="离线结果依据" value={offlineBasis}
                    onChange={e => offlineEdit(local?.text || '', e.target.value as Values['basis'])}><option value="ESTIMATED">估计</option><option value="MEASURED">实测</option></select></label>}
            </section>}
            {draft && <button type="button" disabled={!dirty(draft)} onClick={() => save()}>暂存当前草稿</button>}
        </>}
        {allowed && <>
            {draft && (!draft.target || row) && <>{conflict && <section className="learning-conflict" aria-label="版本冲突"><h4>版本冲突</h4>
                <p>草稿基于 v{draft.base}，当前为 v{row?.row_version}。下方保留本页编辑与当前原文。</p>
                <button type="button" disabled={locked || !row || row.row_version === draft.base} onClick={rebase}>核对并采用当前版本</button></section>}
                <LearningForm draft={draft} patch={patch} access={access} save={() => save()} cancel={cancel} locked={locked} conflict={conflict}/></>}
            {target && row && <RecordView key={refTarget(target) + '/' + (target.version || 'current')} row={row} target={target} access={access}
                edit={edit} go={go} locked={locked} editing={!!draft} job={job} generate={generate} confirm={confirm} editProposal={editProposal}
                mode={me?.ai_draft_mode || 'local'} selected={selectedParagraph} choose={key=>{selectParagraph(key);setDraftNotice('');}}
                generating={pending?.kind==='generate' || !!localJob && localJob.id===jobId && !job && !jobRead.failure && jobId!==unavailableJob}
                draftNotice={draftNotice || (localJob?.id===jobId && (jobRead.failure || (jobId && jobId===unavailableJob)) ? verifyResult : '')}
                dismissed={dismissedDrafts} discard={id=>setDismissedDrafts(ids=>[...ids,id])}/>}
            {jobId && jobId === unavailableJob && <p role="status">此前的草稿当前不可访问。{' '}
                <button type="button" disabled={locked} onClick={() => setUnavailableJob('')}>重新核验草稿</button></p>}
            {!draft && <><nav aria-label="学习与实验列表" className="learning-buttons">
                {!fixedTab&&<><button type="button" aria-pressed={tab === 'LEARNING'} disabled={locked} onClick={() => switchList('LEARNING')}>学习条目</button>
                <button type="button" aria-pressed={tab === 'EXPERIMENT'} disabled={locked} onClick={() => switchList('EXPERIMENT')}>实验记录</button></>}
                <button type="button" aria-expanded={browse} disabled={locked} onClick={() => { setBrowse(!browse); setOrigin(null); }}>从来源查学习引用</button></nav>
                {browse && <section aria-label="从来源查学习引用"><EvidencePicker title="选择来源" access={access} onSource={setOrigin}/>
                    {origin && <LearningLinks key={refKey(origin)} access={access} reference={origin} go={go}/>}</section>}
                <section aria-label={kinds[tab] + '列表'}>{!list?.items.length ? <p>这个空间还没有可见的{kinds[tab]}。</p> :
                    <ul className="learning-list">{list.items.map(r => <li key={r.id}><button type="button" disabled={locked}
                        aria-current={r.id === target?.id ? 'page' : undefined} onClick={() => go({ kind: tab, id: r.id })}>{r.data.title}</button>
                        <small>v{r.row_version}{r.data.ability_state ? ' · ' + abilities[r.data.ability_state] : r.data.outcome_basis ? ' · ' + (coreWrites ? trialBases : bases)[r.data.outcome_basis] : ''}</small></li>)}</ul>}
                    <Pager cursor={cursor} next={list?.next_cursor} change={c => switchList(tab, c)}/></section>
            </>}
        </>}
    </div>;
}
