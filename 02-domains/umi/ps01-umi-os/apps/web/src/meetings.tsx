import {accountRead,confirmVisibleAccess} from './tab-account';
import {LearningBacklinks} from './learning-links';
import { DeleteDataButton, type DeletedData } from './data-management-delete';
import { deletedRef, isRef, type RefEntry } from './learning-model';
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DateTime, IANAZone } from 'luxon';
import { ApiError, Icon, aiOutboundHeaders, message, rawApi } from './shared';
import { DraftParagraph, generationFailure, readAgain, verifyResult } from './draft-paragraph';
import {coreWrites} from './read-only-view';
import {businessDate} from './action-common';
import './meetings.css';

type Ref = { source_id: string; source_version: string; locator: string; excerpt_hash?: string };
type Zoned = { kind: 'ZONED_DATETIME'; instant: string; local: string; tzid: string };
type TimeValue = Zoned | { kind: 'DATE_ONLY'; date: string; tzid: string }
    | { kind: 'TIME_WINDOW'; start: Zoned; end: Zoned; raw_text: string }
    | { kind: 'UNRESOLVED'; raw_text: string; missing_reason: string };
type Row<T> = { id: string; workspace_id: string; row_version: number; data: T };
type Page<T> = { items: Row<T>[]; next_cursor: string | null };
type Action = { id: string; title: string; state: string };
type Project = { name: string; goal: string; previous_open_actions: Action[] };
type Meeting = {
    title: string; markdown: string; goal: string; participants: string[]; project_id: string | null;
    time: TimeValue; source_refs: RefEntry[]; source_ref: Ref; version_id: string; latest_job_id: string | null;
    previous_open_actions: Action[]; confirmed_tasks: (Action & { source_refs: Ref[] })[];
};
type Hit = { source_kind?: string; title: string; version: number; reference: Ref; excerpt: string | null };
type Direction = 'UNRESOLVED' | 'I_PROMISED' | 'THEY_PROMISED';
type Proposal = {
    id: string; status: 'PENDING' | 'STALE' | 'CONFIRMED' | 'REJECTED'; version: number;
    title: string; owner_label: string; time: TimeValue; direction: Direction; source_text: string; source_text_truncated?: boolean;
    uncertainties: string[]; evidence_refs: Ref[]; proposal_hash: string; confirmation_token: string; task_id?: string;
};
type Coverage = { total_paragraphs: number; proposed_paragraphs: number; omitted_paragraphs: number;
    first_paragraph: number | null; last_paragraph: number | null; selection: 'FIRST_TEN' | 'SINGLE_PARAGRAPH' };
type Job = { mode: string; is_synthetic:boolean; note_id: string; source_version: number; source_current: boolean; summary: string;
    source_refs: Ref[]; proposals: Proposal[]; coverage?: Coverage };
type Task = { id: string; workspace_id: string; title: string; status: string; source_refs: RefEntry[] };
type Fields = Pick<Proposal, 'title' | 'owner_label' | 'time' | 'direction'>;
type Identity = { id: string; timezone: string; ai_draft_mode?: 'qwen' | 'local' };
type Params = { space: string; onDenied: () => void; flat?:boolean; incomingId?:string; startNew?:boolean };
const labels: Record<Direction, string> = { UNRESOLVED: '责任未定', I_PROMISED: '我答应别人', THEY_PROMISED: '别人答应我' };
const states: Record<string, string> = { INBOX: '待整理', READY: '待处理', WAITING: '等待反馈', DOING: '进行中',
    IN_PROGRESS: '进行中', SUBMITTED: '已提交', DONE: '已完成', COMPLETED: '已完成', CANCELLED: '已取消', HOLD: '暂缓' };
const errors: Record<string, string> = {
    STALE_PROPOSAL: '会议原文或草稿已更新，请核对当前版本。',
    PROPOSAL_NOT_PENDING: '这条草稿已有决定，请查看当前状态。',
    CONFIRMATION_MISMATCH: '确认凭据与当前草稿不一致，请重新核对。',
    INVALID_MEETING_TIME: '请核对时间的原话、日期和时区。',
    INVALID_MEETING: '会议资料未通过校验，请核对目标、参与者和时间。',
    INVALID_SOURCE_REFERENCE: '材料引用失效或与原文不符，请移除后重新检索。',
    INVALID_MEETING_DRAFT: '请核对行动标题及责任人。',
    SELF_OWNER_REQUIRED: '使用“我答应别人”时，请明确填写本人作为责任人。',
    HUMAN_VERIFICATION_REQUIRED: '这段原文没有明确的本人承诺。请核查责任方向，或明确写出本人承担的核实行动。',
    OBSERVATION_EVIDENCE_REQUIRED: '原段没有清楚记载对方承诺，请保留待核实或改为核实行动。',
    COUNTERPARTY_REQUIRED: '请填写作出承诺的对方。',
    SOURCE_VERSION_CHANGED: '所选材料已有新版本，请重新检索。',
};
const problem = (e: unknown) => e instanceof Error && errors[e.message] || message(e);
const query = (space: string, more: Record<string, string> = {}) =>
    '?' + new URLSearchParams({ workspace_id: space, ...more });
const notePath = (id: string, space: string, more?: Record<string, string>) =>
    '/api/v1/notes/' + encodeURIComponent(id) + query(space, more);
const denied = (e: unknown) => e instanceof ApiError && [401, 403, 404].includes(e.status);
const foreground = () => document.visibilityState === 'visible' && (coreWrites || document.hasFocus());
const leaseMs = 1500;

function useViewport(onDenied: () => void) {
    const current = useRef({ epoch: 0, accessEpoch: 0, front: foreground(), online: navigator.onLine, mounted: true });
    const [view, setView] = useState(current.current);
    useLayoutEffect(() => {
        const change = (front: boolean, online: boolean, dataRefresh = false) => {
            current.current = { epoch: current.current.epoch + 1, accessEpoch: current.current.accessEpoch + (dataRefresh ? 0 : 1), front, online, mounted: true };
            setView(current.current);
        };
        const suspend = () => change(false, current.current.online);
        const focus = () => {
            if(coreWrites && current.current.mounted && current.current.front===foreground() && current.current.online===navigator.onLine)return;
            change(foreground(), navigator.onLine);
        };
        const offline = () => change(foreground(), false);
        const synced = () => change(current.current.front && foreground(), current.current.online && navigator.onLine, true);
        const revoke = () => { suspend(); onDenied(); };
        focus();
        if(!coreWrites)window.addEventListener('blur', suspend);
        window.addEventListener('pagehide', suspend);
        window.addEventListener('focus', focus);
        window.addEventListener('pageshow', focus);
        window.addEventListener('offline', offline);
        window.addEventListener('online', focus);
        window.addEventListener('mwb-device-revoked', revoke);
        window.addEventListener('mwb-data-synced', synced);
        document.addEventListener('visibilitychange', focus);
        return () => {
            current.current = { ...current.current, mounted: false, epoch: current.current.epoch + 1 };
            if(!coreWrites)window.removeEventListener('blur', suspend);
            window.removeEventListener('pagehide', suspend);
            window.removeEventListener('focus', focus);
            window.removeEventListener('pageshow', focus);
            window.removeEventListener('offline', offline);
            window.removeEventListener('online', focus);
            window.removeEventListener('mwb-device-revoked', revoke);
            window.removeEventListener('mwb-data-synced', synced);
            document.removeEventListener('visibilitychange', focus);
        };
    }, [onDenied]);
    return { view, current };
}
type Viewport = ReturnType<typeof useViewport>;
const visible = (v: Viewport, epoch: number) => {
    const now = v.current.current;
    return now.mounted && now.epoch === epoch && now.front && now.online && foreground() && navigator.onLine;
};
function read(url: string, signal?: AbortSignal, tag?: string) {
    return accountRead(url, { signal, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer', headers: tag ? { 'If-None-Match': tag } : {} });
}
async function readBody<T>(response: Response): Promise<T> {
    if (!response.ok) throw new ApiError(response.status, { error: '当前资料暂时无法核验。' });
    return response.json() as Promise<T>;
}

// A first payload can be in flight during revocation. Require a fresh proof before
// displaying a changed snapshot. An already issued grant can never outlive its deadline.
export function usePrivateRead<T>(url: string | null, viewport: Viewport, revision: number, onDenied: (cause?: unknown) => void,
    proof?: 'bounded' | 'compare', onIndexChange?: () => void) {
    const { view, current } = viewport;
    const key = JSON.stringify([url, view.epoch, revision]);
    const grant = useRef<{ key: string; until: number; value: T } | null>(null);
    const [result, setResult] = useState<typeof grant.current>(null);
    const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
    useLayoutEffect(() => {
        grant.current = null;
        setResult(null);
        setFailure(null);
        if (!url || !visible(viewport, view.epoch)) return;
        const target = url;
        let active = true, sequence = 0, tag = '', signature = '';
        let verified: T | undefined, request: AbortController | undefined;
        let renewal: ReturnType<typeof setTimeout>, expiry: ReturnType<typeof setTimeout>;
        const clear = () => {
            grant.current = null; verified = undefined; tag = ''; signature = '';
            clearTimeout(expiry); setResult(null);
        };
        async function refresh() {
            const turn = ++sequence;
            const started = performance.now();
            request?.abort();
            request = new AbortController();
            const signal = request.signal;
            const valid = () => active && turn === sequence && !signal.aborted && visible(viewport, view.epoch);
            try {
                const initial = proof ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : signal;
                const response = await read(target, initial, tag);
                if (!valid()) return;
                if(coreWrites){
                    const value=await readBody<T>(response);
                    response.checkAccount();
                    if(!valid())return;
                    // Prove the account and memberships after the body arrives.
                    // Keep the existing snapshot, not another copy of the document.
                    async function verify(renewing=false){
                        if(!valid())return;
                        const sent=performance.now();
                        const expired=()=>proof&&renewing&&(!grant.current||performance.now()>=grant.current.until);
                        try{
                            if(expired())throw Error('EXPIRED');
                            // For a version list, membership alone cannot tell us whether the
                            // active edition has changed. Compare the small index, never re-fetch
                            // an entire document on each lease renewal.
                            if (renewing && proof==='compare') {
                                const check=await read(target,AbortSignal.any([signal,AbortSignal.timeout(10000)]));
                                if(!valid())return;
                                const latest=await readBody<T>(check);
                                check.checkAccount();
                                if(!valid())return;
                                if(JSON.stringify(value)!==JSON.stringify(latest)){
                                    clear();
                                    if(onIndexChange)onIndexChange();
                                    else setFailure({key,message:'列表已变化，请重新读取。'});
                                    return;
                                }
                            }
                            await confirmVisibleAccess();
                            if(!valid())return;
                            response.checkAccount();
                            const now=performance.now(),until=(proof?sent:now)+60000;
                            const remaining=until-now;
                            if(expired()||remaining<=0)throw Error('EXPIRED');
                            grant.current={key,until,value};setResult(grant.current);setFailure(null);
                            clearTimeout(expiry);
                            expiry=setTimeout(()=>{
                                if(!valid())return;
                                sequence++;request?.abort();clearTimeout(renewal);clear();
                                setFailure({key,message:'请重新打开以核对资料权限。'});
                            },Math.max(1,remaining));
                            // Preserve the 45 s cadence for normal reads. Start earlier when
                            // needed to fit the 9 s membership proof plus the 10 s index read.
                            const reserve=proof==='compare'?20000:10000;
                            renewal=setTimeout(()=>void verify(true),Math.max(1,Math.min(45000,remaining-reserve)));
                        }catch(e){
                            if(!valid())return;
                            clear();
                            if(renewing&&proof==='compare'&&denied(e)){onDenied(e);return;}
                            setFailure({key,message:'暂时无法核对空间，请重新打开。'});
                        }
                    }
                    await verify();
                    return;
                }
                if (response.status !== 304) {
                    const next = await readBody<T>(response);
                    if (!valid()) return;
                    const nextSignature = JSON.stringify(next), nextTag = response.headers.get('etag') || '';
                    if (verified === undefined || signature !== nextSignature || tag !== nextTag) {
                        clear();
                        const proof = await read(target, initial, nextTag);
                        if (!valid()) return;
                        if (nextTag && proof.status === 304) verified = next;
                        else {
                            const second = await readBody<T>(proof);
                            if (!valid()) return;
                            if (JSON.stringify(second) !== nextSignature) throw Error('内容正在更新，正在重新核验。');
                            verified = second;
                        }
                        tag = nextTag; signature = nextSignature;
                    }
                }
                const until = started + leaseMs;
                if (verified === undefined || performance.now() >= until) throw Error('正在重新核验当前资料。');
                grant.current = { key, until, value: verified };
                setResult(grant.current); setFailure(null);
                clearTimeout(expiry);
                expiry = setTimeout(() => {
                    sequence++; request?.abort(); clearTimeout(renewal); clear();
                    if (active && visible(viewport, view.epoch)) void refresh();
                }, Math.max(1, until - performance.now()));
                renewal = setTimeout(refresh, 750);
            } catch (e) {
                if (!valid()) return;
                clear();
                if (denied(e)) { onDenied(e); return; }
                setFailure({ key, message: e instanceof TypeError ? '读取失败，请重新打开或联网后重试。' : problem(e) });
                if(!coreWrites)renewal = setTimeout(refresh, 750);
            }
        }
        void refresh();
        return () => {
            active = false; sequence++; request?.abort(); clearTimeout(renewal); clearTimeout(expiry);
            grant.current = null;
        };
    }, [key, url, view.epoch, current, onDenied, proof, onIndexChange]);
    const live = () => visible(viewport, view.epoch) && grant.current?.key === key && performance.now() < grant.current.until;
    return { value: result?.key === key && live() ? result.value : undefined, live, failure: failure?.key === key ? failure.message : '' };
}

type TimeInput = {
    kind: TimeValue['kind']; raw: string; date: string; start: string; end: string; zone: string;
    reason: string; ambiguity: '' | 'EARLIER' | 'LATER';
};
function timeInput(zone: string, value?: TimeValue): TimeInput {
    return { kind: value?.kind ?? 'UNRESOLVED', raw: value && 'raw_text' in value ? value.raw_text : '',
        date: value?.kind === 'DATE_ONLY' ? value.date : '',
        start: value?.kind === 'ZONED_DATETIME' ? value.local : value?.kind === 'TIME_WINDOW' ? value.start.local : '',
        end: value?.kind === 'TIME_WINDOW' ? value.end.local : '',
        zone: value?.kind === 'TIME_WINDOW' ? value.start.tzid : value && 'tzid' in value ? value.tzid : zone,
        reason: value?.kind === 'UNRESOLVED' ? value.missing_reason : '尚未明确具体时间', ambiguity: '' };
}
const wallFormat = "yyyy-MM-dd'T'HH:mm:ss";
function zoned(value: DateTime): Zoned {
    if (!value.isValid || !value.zoneName) throw Error('请核对时区和日期。');
    return { kind: 'ZONED_DATETIME', local: value.toFormat(wallFormat), tzid: value.zoneName,
        instant: value.toUTC().toISO({ suppressMilliseconds: true })! };
}
function timeValue(input: TimeInput): TimeValue {
    const raw = input.raw.trim(), tzid = input.zone.trim();
    if (input.kind === 'UNRESOLVED') {
        if (!raw) throw Error('请填写尚待确认的时间原话。');
        return { kind: 'UNRESOLVED', raw_text: raw, missing_reason: input.reason };
    }
    if (!IANAZone.isValidZone(tzid)) throw Error('请填写有效的业务时区。');
    if (input.kind === 'DATE_ONLY') {
        if (!input.date || DateTime.fromISO(input.date, { zone: tzid }).toISODate() !== input.date) throw Error('请选择有效日期。');
        return { kind: 'DATE_ONLY', date: input.date, tzid };
    }
    function wall(text: string) {
        const local = text.length === 16 ? text + ':00' : text;
        const value = DateTime.fromISO(local, { zone: tzid });
        if (!value.isValid || value.toFormat(wallFormat) !== local) throw Error('这个本地时刻不存在，请核对日期和时区。');
        const options = value.getPossibleOffsets().sort((a, b) => a.toMillis() - b.toMillis());
        if (options.length > 1 && !input.ambiguity) throw Error('这个本地时刻重复出现，请选择较早或较晚时刻。');
        return zoned(input.ambiguity === 'LATER' ? options[options.length - 1] : options[0]);
    }
    const start = wall(input.start);
    if (input.kind === 'ZONED_DATETIME') return start;
    const end = wall(input.end);
    if (!raw || Date.parse(end.instant) <= Date.parse(start.instant)) throw Error('请填写区间原话，结束需要晚于开始。');
    return { kind: 'TIME_WINDOW', raw_text: raw, start, end };
}
function timeLabel(value: TimeValue): string {
    if (value.kind === 'UNRESOLVED') return value.raw_text + ' · 待核实（' + value.missing_reason + '）';
    if (value.kind === 'DATE_ONLY') return value.date + ' · ' + value.tzid;
    if (value.kind === 'TIME_WINDOW') return value.raw_text + ' · ' + timeLabel(value.start) + ' 至 ' + timeLabel(value.end);
    return value.local.replace('T', ' ') + ' · ' + value.tzid;
}
function TimeFields({ prefix, value, change }: { prefix: string; value: TimeInput; change: (v: TimeInput) => void }) {
    const patch = (p: Partial<TimeInput>) => change({ ...value, ...p });
    return <fieldset><legend>{prefix}</legend>
        <label>{prefix}类型<select aria-label={prefix + '类型'} value={value.kind} onChange={e => patch({ kind: e.target.value as TimeInput['kind'] })}>
            <option value="UNRESOLVED">保留原话，时间待定</option><option value="DATE_ONLY">仅日期</option>
            <option value="ZONED_DATETIME">具体时刻</option><option value="TIME_WINDOW">有起止的时间段</option>
        </select></label>
        {(value.kind === 'UNRESOLVED' || value.kind === 'TIME_WINDOW') && <label>{prefix}原话<input required maxLength={1000}
            value={value.raw} onChange={e => patch({ raw: e.target.value })}/></label>}
        {value.kind === 'DATE_ONLY' && <label>{prefix}日期<input required type="date" value={value.date} onChange={e => patch({ date: e.target.value })}/></label>}
        {(value.kind === 'ZONED_DATETIME' || value.kind === 'TIME_WINDOW') && <>
            <label>{prefix}开始<input required type="datetime-local" step="1" value={value.start} onChange={e => patch({ start: e.target.value })}/></label>
            {value.kind === 'TIME_WINDOW' && <label>{prefix}结束<input required type="datetime-local" step="1" value={value.end} onChange={e => patch({ end: e.target.value })}/></label>}
        </>}
        {value.kind !== 'UNRESOLVED' && <label>{prefix}时区<input required value={value.zone} onChange={e => patch({ zone: e.target.value })}/></label>}
        {(value.kind === 'ZONED_DATETIME' || value.kind === 'TIME_WINDOW') && <label>重复时刻<select aria-label="重复时刻" value={value.ambiguity}
            onChange={e => patch({ ambiguity: e.target.value as TimeInput['ambiguity'] })}>
            <option value="">有歧义时提示</option><option value="EARLIER">较早时刻</option><option value="LATER">较晚时刻</option>
        </select></label>}
    </fieldset>;
}
function sourceLabel(ref: Ref) {
    const paragraph = /^meeting\/paragraph\/(\d+)$/.exec(ref.locator);
    const pdf = /^pdf\/page\/(\d+)\/item\/(\d+)/.exec(ref.locator);
    const word = /^word\/document\.xml\/paragraph\/(\d+)\/break-group\/(\d+)/.exec(ref.locator);
    const place = paragraph ? '会议原文第 ' + paragraph[1] + ' 段' : pdf ? 'PDF 第 ' + pdf[1] + ' 页 · 文本项 ' + pdf[2]
        : word ? 'DOCX 第 ' + word[1] + ' 段 · 分页 ' + word[2] : ref.locator === 'filename' ? '文档标题'
        : ref.locator === 'source_label' ? '文档来源' : ref.locator;
    return 'v' + ref.source_version + ' · ' + place;
}
const refKey = (ref: Ref) => [ref.source_id, ref.source_version, ref.locator, ref.excerpt_hash].join('|');
function OpenActions({ actions }: { actions?: Action[] }) {
    return <section aria-label="上次未结行动"><h4>上次未结行动</h4>{actions?.length ? <ul>{actions.map(a =>
        <li key={a.id}>{a.title} · {states[a.state] || a.state}</li>)}</ul> : <p>没有可见的上次未结行动。</p>}</section>;
}

type Prep = { title: string; goal: string; participants: string; project: string; time: TimeInput; markdown: string; materials: Ref[] };
function Preparation({ prep, change, projects, hits, input, setInput, find, create, issue, locked, pageMaterials, materialsCursor,
    pageProjects, projectCursor }: {
    prep: Prep; change: (p: Partial<Prep>) => void; projects?: Page<Project>; hits?: Page<Hit>;
    input: string; setInput: (s: string) => void; find: () => void; create: () => void; issue: string; locked: boolean;
    pageMaterials: (cursor: string) => void; materialsCursor: string; pageProjects: (cursor: string) => void; projectCursor: string;
}) {
    const project = projects?.items.find(p => p.id === prep.project);
    const matches = hits?.items.filter(h => (!h.data.source_kind || h.data.source_kind==='DOCUMENT') && h.data.reference);
    const chosen = new Set(prep.materials.map(refKey));
    const options = useRef<HTMLDetailsElement>(null);
    const additionalFields = <>
            <label>会议目标<textarea aria-label="会议目标" required={!coreWrites} maxLength={10000} rows={2} value={prep.goal} onChange={e => change({ goal: e.target.value })}/></label>
            <TimeFields prefix="会议时间" value={prep.time} change={time => change({ time })}/>
            <label>参与者<input value={prep.participants} onChange={e => change({ participants: e.target.value })} placeholder="多个名字用顿号分开"/></label>
            <label>关联项目<select aria-label="关联项目" value={prep.project} onChange={e => change({ project: e.target.value })}>
                <option value="">无关联项目</option>{prep.project && !project && <option value={prep.project}>已选项目</option>}
                {projects?.items.map(p => <option key={p.id} value={p.id}>{p.data.name}</option>)}
            </select></label>
            {project && <><p>项目目标 · {project.data.goal}</p><OpenActions actions={project.data.previous_open_actions}/></>}
            {projects?.next_cursor && <button type="button" onClick={() => pageProjects(projects.next_cursor!)}>下一页项目</button>}
            {projectCursor && <button type="button" onClick={() => pageProjects('')}>返回项目首页</button>}
            <fieldset><legend>会议材料</legend>
                <label>材料检索词<input type="search" maxLength={1000} value={input} onChange={e => setInput(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); find(); } }}/></label>
                <button type="button" className="secondary" disabled={!input.trim()} onClick={find}>查找材料</button>
                {issue && <p role="status">{issue}</p>}
                {matches && <section aria-label="可选材料">{matches.length ? <ul>{matches.map(({ data: item }) =>
                    <li key={refKey(item.reference)}><strong>{item.title}</strong> · {sourceLabel(item.reference)}
                        {item.excerpt && <blockquote>{item.excerpt}</blockquote>}
                        <button type="button" className="secondary" disabled={chosen.has(refKey(item.reference))}
                            onClick={() => change({ materials: [...prep.materials, item.reference] })}>
                            {chosen.has(refKey(item.reference)) ? '已选用' : '选用材料'}</button></li>)}</ul> : <p>没有匹配的文档材料。</p>}</section>}
                {hits?.next_cursor && <button type="button" onClick={() => pageMaterials(hits.next_cursor!)}>下一页材料</button>}
                {materialsCursor && <button type="button" onClick={() => pageMaterials('')}>返回材料首页</button>}
                {prep.materials.length > 0 && <ul aria-label="已选材料">{prep.materials.map(ref => <li key={refKey(ref)}>
                    {matches?.find(m => refKey(m.data.reference) === refKey(ref))?.data.title || '文档材料'} · {sourceLabel(ref)}{' '}
                    <button type="button" onClick={() => change({ materials: prep.materials.filter(v => refKey(v) !== refKey(ref)) })}>移除材料</button>
                </li>)}</ul>}
            </fieldset>
    </>;
    const recordLabel=coreWrites?'会议记录':'手工记录';
    const recordField=<label>{recordLabel}<textarea aria-label={recordLabel} rows={5} maxLength={200000}
        value={prep.markdown} onChange={e => change({ markdown: e.target.value })}/></label>;
    return <form aria-label={coreWrites?'新建会议纪要':'会前准备'} autoComplete="off"
        onInvalidCapture={e=>{if(options.current?.contains(e.target as Node))options.current.open=true;}}
        onSubmit={e => { e.preventDefault(); create(); }}>
        <h3>{coreWrites?'新建会议纪要':'会前准备'}</h3><fieldset disabled={locked}>
            <label>会议标题<input required maxLength={240} value={prep.title} onChange={e => change({ title: e.target.value })}/></label>
            {coreWrites?<>{recordField}<details className="meeting-options" ref={options}>
                <summary>更多选项（时间、参与人、关联项目与材料）</summary><div>{additionalFields}</div>
            </details></>:<>{additionalFields}{recordField}</>}
            <button type="submit" className="primary">{coreWrites?'保存会议纪要':'创建会议笔记'}</button>
        </fieldset>
    </form>;
}

type ProposalEdit = { id: string; version: number; title: string; owner: string; direction: Direction; time: TimeInput; originalTime: TimeValue };
function ProposalCard({ item, number, edit, change, save, reject, confirm, openSource, locked, zone }: {
    item: Proposal; number: number; edit: ProposalEdit | null; change: (edit: ProposalEdit | null) => void;
    save: (item: Proposal) => void; reject: (item: Proposal) => void; confirm: (item: Proposal) => void;
    openSource: (ref: Ref) => void; locked: boolean; zone: string;
}) {
    const active = edit?.id === item.id ? edit : null;
    const status = { PENDING: '待人工决定', STALE: '原文已更新，草稿已过期', CONFIRMED: '已确认', REJECTED: '已驳回' }[item.status];
    const editable = item.status === 'PENDING', changed = active && item.version !== active.version;
    const patch = (data: Partial<ProposalEdit>) => { if (active) change({ ...active, ...data }); };
    return <section className="meeting-proposal" aria-label={'行动草稿 ' + number}>
        <header><h4>{item.status === 'STALE' ? '已过期的行动草稿' : item.title}</h4><span>{status} · v{item.version}</span></header>
        {item.status !== 'STALE' && <>
            <p>{labels[item.direction]} · 责任人 {item.owner_label || '待核实'}</p><p>行动时间 · {timeLabel(item.time)}</p>
            {!!item.uncertainties?.length && <p>待核实 · {item.uncertainties.join('、')}</p>}
            {item.source_text && <blockquote>{item.source_text}{item.source_text_truncated && '…'}</blockquote>}
            {item.source_text_truncated && <small>此处只显示段首，完整原文可从下方证据打开。</small>}
            {item.evidence_refs?.map(ref => <button key={refKey(ref)} type="button" className="text-button" onClick={() => openSource(ref)}>
                查看草稿证据 · {sourceLabel(ref)}</button>)}
        </>}
        {active && <form aria-label="编辑行动草稿" autoComplete="off" onSubmit={e => { e.preventDefault(); save(item); }}>
            {(!editable || changed) && <p role="alert">草稿已有新版本。本页编辑保留，请核对当前草稿。</p>}
            <fieldset disabled={locked || !editable || !!changed}>
                <label>行动标题<input required maxLength={240} value={active.title} onChange={e => patch({ title: e.target.value })}/></label>
                <label>责任人<input maxLength={160} value={active.owner} onChange={e => patch({ owner: e.target.value })}/></label>
                <label>责任方向<select aria-label="责任方向" value={active.direction} onChange={e => patch({ direction: e.target.value as Direction })}>
                    {Object.entries(labels).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
                </select></label>
                <TimeFields prefix="行动时间" value={active.time} change={time => patch({ time })}/>
                <button type="submit" className="primary">保存草稿修改</button>
            </fieldset><button type="button" disabled={locked} onClick={() => change(null)}>取消编辑草稿</button>
        </form>}
        {editable && !active && <div className="meeting-buttons">
            <button type="button" disabled={locked || !!edit} onClick={() => change({ id: item.id, version: item.version, title: item.title,
                owner: item.owner_label || '', direction: item.direction, time: timeInput(zone, item.time), originalTime: item.time })}>编辑草稿</button>
            <button type="button" disabled={locked || !!edit} onClick={() => reject(item)}>驳回草稿</button>
            <button type="button" className="primary" disabled={locked || !!edit} onClick={() => confirm(item)}>确认并创建任务</button>
        </div>}
        {editable && item.direction === 'UNRESOLVED' && <p className="muted">责任未定。确认后只创建核实任务。</p>}
    </section>;
}

type Manual = { id: string; base: number; original: string; text: string };
type Kind = 'create' | 'save' | 'job' | 'edit' | 'reject' | 'confirm';
type Operation = { key: string; actor: string; space: string; kind: Kind; noteId: string; url: string; method: 'POST' | 'PATCH'; json: string; outbound?:boolean };
const done: Record<Kind, string> = { create: '已创建会议笔记。', save: '手工记录已保存。', job: '已生成草稿，请逐条核对。',
    edit: '已保存草稿修改，请核对新版本。', reject: '已驳回这条草稿。', confirm: '已确认这条草稿并创建任务。' };

export function Meetings({ space, onDenied, flat, incomingId, startNew }: Params) {
    const [open, setOpen] = useState(!!flat);
    const close = useCallback(() => setOpen(false), []);
    return <section className="meetings" aria-label="会议工作台">
        {!flat&&<header className="meeting-heading"><h2><Icon name="note"/>会议工作台</h2>
            {!open && <button type="button" className="secondary" aria-expanded={false} onClick={() => setOpen(true)}>打开会议工作台</button>}</header>}
        {open && <Workspace key={space} space={space} onDenied={onDenied} close={close} flat={flat} incomingId={incomingId} startNew={startNew}/>}
    </section>;
}

function Workspace({ space, onDenied, close, flat, incomingId, startNew }: Params & { close: () => void }) {
    const vp = useViewport(onDenied);
    const [revision, refresh] = useState(0), [noteId, select] = useState(''), [jobId, setJobId] = useState('');
    useLayoutEffect(()=>{if(incomingId)openNote(incomingId);},[incomingId]);
    const [paragraph, setParagraph] = useState({ versionId: '', number: 0 });
    const [draftNotice, setDraftNotice] = useState('');
    const [hashing, setHashing] = useState(false), selectionRunning = useRef(false);
    const [seenJobs, setSeenJobs] = useState<{ id: string; versionId: string; label: string }[]>([]);
    const [unavailableJob, setUnavailableJob] = useState('');
    const [meetingCursor, pageMeetings] = useState(''), [projectCursor, pageProjects] = useState(''), [materialsCursor, pageMaterials] = useState('');
    const [taskId, setTaskId] = useState(''), [source, setSource] = useState<Ref | null>(null);
    const [prep, setPrep] = useState<Prep | null>(null), [searchInput, setSearchInput] = useState(''), [search, setSearch] = useState('');
    const [draft, setDraft] = useState<Manual | null>(null), [conflict, setConflict] = useState(false);
    const [merge, setMerge] = useState<{ base: number; original: string; text: string } | null>(null);
    const [edit, setEdit] = useState<ProposalEdit | null>(null), [notice, setNotice] = useState('');
    const [pending, setPending] = useState<Operation | null>(null), [busy, setBusy] = useState(false);
    const pendingRef = useRef<Operation | null>(null), flight = useRef(false);
    const actor = useRef(''), last = useRef<Manual | null>(null);
    const taskPanel = useRef<HTMLElement>(null), sourcePanel = useRef<HTMLElement>(null);
    const [offlineInput, setOfflineInput] = useState<{ epoch: number; prefix: string; text: string } | null>(null);

    const identity = usePrivateRead<Identity>('/api/v1/me', vp, 0, onDenied);
    const listUrl = '/api/v1/meetings' + query(space, meetingCursor ? { cursor: meetingCursor } : {});
    const meetings = usePrivateRead<Page<{ title: string }>>(listUrl, vp, revision, onDenied);
    const user = identity.value, list = meetings.value;
    const allowed = !!user && !!list && (!actor.current || user.id === actor.current) && list.items.every(r => r.workspace_id === space);
    const projects = usePrivateRead<Page<Project>>(allowed && (prep || noteId) ?
        '/api/v1/projects' + query(space, projectCursor ? { cursor: projectCursor } : {}) : null, vp, revision, onDenied);
    const removedMeeting = useCallback(() => {
        resetEditor(); select(''); changePending(null); pageMeetings(''); refresh(n => n + 1); setNotice('该会议已删除或不可访问。');
    }, []);
    const missingMeeting = useCallback((cause?: unknown) => {
        if (cause instanceof ApiError && cause.status === 404) removedMeeting(); else onDenied();
    }, [onDenied, removedMeeting]);
    useLayoutEffect(() => {
        const removed = (e: Event) => { const item = (e as CustomEvent<DeletedData>).detail;
            if (item.space === space && item.kind === 'MEETING' && item.id === noteId) removedMeeting(); };
        window.addEventListener('mwb-data-deleted', removed);
        return () => window.removeEventListener('mwb-data-deleted', removed);
    }, [space, noteId, removedMeeting]);
    const detail = usePrivateRead<Row<Meeting>>(allowed && noteId ? notePath(noteId, space) : null, vp, revision, missingMeeting);
    const note = detail.value?.workspace_id === space && detail.value.id === noteId ? detail.value : undefined;
    const markdown = note?.data.markdown;
    const lines = useMemo(() => markdown === undefined ? [] : markdown.split(/\r\n|\r|\n/), [markdown]);
    const selectedNumber = paragraph.versionId === note?.data.version_id ? paragraph.number : 0;
    const selectedLine = lines[selectedNumber - 1];
    const wantedJob = note && (jobId || note.data.latest_job_id);
    const missingJob = useCallback((cause?: unknown) => {
        if (cause instanceof ApiError && cause.status === 404) setUnavailableJob(wantedJob || ''); else onDenied();
    }, [wantedJob, onDenied]);
    const jobRead = usePrivateRead<Row<Job>>(wantedJob && wantedJob !== unavailableJob ? '/api/v1/ai/jobs/' + encodeURIComponent(wantedJob) : null, vp, revision, missingJob);
    const job = jobRead.value?.workspace_id === space && jobRead.value.id === wantedJob && jobRead.value.data.note_id === noteId &&
        ['FAKE','QWEN'].includes(jobRead.value.data.mode) ? jobRead.value.data : undefined;
    const missingTask = useCallback((cause?: unknown) => {
        if (cause instanceof ApiError && cause.status === 404) setTaskId(''); else onDenied();
    }, [onDenied]);
    const missingOriginal = useCallback((cause?: unknown) => {
        if (cause instanceof ApiError && cause.status === 404) setSource(null); else onDenied();
    }, [onDenied]);
    const taskRead = usePrivateRead<Task>(allowed && note && taskId ? '/api/v1/tasks/' + encodeURIComponent(taskId) + query(space) : null, vp, revision, missingTask);
    const task = taskRead.value?.workspace_id === space && taskRead.value.id === taskId ? taskRead.value : undefined;
    const original = usePrivateRead<Row<Meeting>>(allowed && note && source?.source_id === noteId ?
        notePath(source.source_id, space, { version: source.source_version }) : null, vp, revision, missingOriginal);
    const sourceVersion = original.value?.workspace_id === space && original.value.id === noteId &&
        String(original.value.row_version) === source?.source_version ? original.value : undefined;
    const lineIndex = /^meeting\/paragraph\/([1-9]\d*)$/.exec(source?.locator || '');
    const quoted = sourceVersion && lineIndex ? sourceVersion.data.markdown.split(/\r\n|\r|\n/)[Number(lineIndex[1]) - 1] : undefined;
    const materials = usePrivateRead<Page<Hit>>(allowed && prep && search ?
        '/api/v1/search' + query(space, { q: search, ...(materialsCursor ? { cursor: materialsCursor } : {}) }) : null, vp, revision, onDenied);
    const scopedProjects = projects.value?.items.every(p => p.workspace_id === space) ? projects.value : undefined;
    const scopedHits = materials.value?.items.every(p => p.workspace_id === space) ? materials.value : undefined;
    const failures = [identity, meetings, projects, detail, jobRead, taskRead, original].map(r => r.failure).find(Boolean);
    const zone = user?.timezone || 'Asia/Shanghai';
    const versionId = note?.data.version_id, coverage = job?.coverage;
    useLayoutEffect(() => {
        if (!versionId || !wantedJob || !job?.source_current || !coverage) return;
        const label = coverage.selection === 'SINGLE_PARAGRAPH' ? '第 ' + coverage.first_paragraph + ' 段草稿' : '整篇笔记草稿';
        setSeenJobs(old => old.some(v => v.id === wantedJob) ? old :
            [...old.filter(v => v.versionId === versionId), { id: wantedJob, versionId, label }]);
    }, [versionId, wantedJob, job?.source_current, coverage]);
    const taskShown = task?.id || '', sourceShown = quoted !== undefined && source ? refKey(source) : '';
    useLayoutEffect(() => { if (taskShown) taskPanel.current?.focus(); }, [taskShown]);
    useLayoutEffect(() => { if (sourceShown) sourcePanel.current?.focus(); }, [sourceShown]);
    useLayoutEffect(() => {
        if (user && actor.current && actor.current !== user.id) { onDenied(); return; }
        if (allowed && user) actor.current = user.id;
        if (allowed && note) last.current = { id: note.id, base: note.row_version, original: note.data.markdown, text: note.data.markdown };
    }, [user, allowed, note, onDenied]);

    function changePending(next: Operation | null) { pendingRef.current = next; setPending(next); }
    function resetEditor() {
        setPrep(null); setDraft(null); setEdit(null); setConflict(false); setMerge(null); setSource(null);
        setTaskId(''); setJobId(''); setUnavailableJob(''); setSeenJobs([]); setParagraph({ versionId: '', number: 0 }); setDraftNotice(''); setOfflineInput(null);
        setSearch(''); setSearchInput(''); pageMaterials(''); pageProjects(''); last.current = null;
    }
    function canLeave() {
        if (flight.current || pendingRef.current) { setNotice('原操作仍待核实，请先重试。'); return false; }
        return !(draft || prep || edit) || window.confirm('放弃本页尚未保存的编辑并离开？');
    }
    function openNote(id: string) { if (canLeave()) { resetEditor(); select(id); setNotice(''); } }
    function prepare() {
        if (!canLeave()) return;
        resetEditor(); select(''); setNotice('');
        const time=timeInput(zone,coreWrites?{kind:'DATE_ONLY',date:businessDate(zone),tzid:zone}:undefined);
        setPrep({ title: '', goal: '', time, markdown: '', project: '', participants: '', materials: [] });
    }
    const requestedNew = useRef(startNew);
    useLayoutEffect(() => {
        if (requestedNew.current && allowed) { requestedNew.current = false; prepare(); }
    }, [allowed]);
    function writeDraft(text: string) {
        const base = draft || last.current;
        if (base && base.id === noteId) setDraft({ ...base, text });
    }
    function offlineAppend(text: string) {
        const base = draft || last.current;
        if (!base || base.id !== noteId || !vp.current.current.front || vp.current.current.online || pendingRef.current) return;
        const epoch = vp.current.current.epoch;
        const prefix = offlineInput?.epoch === epoch ? offlineInput.prefix : base.text;
        setOfflineInput({ epoch, prefix, text });
        setDraft({ ...base, text: text ? prefix + (prefix && !/[\r\n]$/.test(prefix) ? '\n' : '') + text : prefix });
    }
    function openSource(ref: Ref) {
        if (ref.source_id === noteId && /^meeting\/paragraph\/[1-9]\d*$/.test(ref.locator)) setSource(ref);
    }

    async function execute(op: Operation) {
        if (flight.current || pendingRef.current !== op || op.space !== space) return;
        const generating = op.kind === 'job';
        const selected = generating ? (JSON.parse(op.json) as {source_refs:Ref[]}).source_refs[0] : undefined;
        const accessEpoch = vp.current.current.accessEpoch;
        const current = () => vp.current.current.accessEpoch === accessEpoch && visible(vp, vp.current.current.epoch) && pendingRef.current === op;
        if (!current()) {
            if (generating) { changePending(null); setDraftNotice(readAgain); }
            return;
        }
        const proveAccess = async (beforeCreate: boolean) => {
            // An independent sync can invalidate reads while the server is committing
            // a write. Verify again in the new read epoch without replaying the write.
            while (current()) {
                const epoch = vp.current.current.epoch;
                const signal = generating ? AbortSignal.timeout(2100) : undefined;
                const scopeProof = beforeCreate ? read(listUrl).then(readBody<Page<{ title: string }>>)
                    .then(page => page.items.every(row => row.workspace_id === op.space)) :
                    read(notePath(op.noteId, space),signal).then(readBody<Row<Meeting>>)
                        .then(row => row.workspace_id === op.space && row.id === op.noteId && (!selected ||
                            String(row.row_version) === selected.source_version));
                const [who, inScope] = await Promise.all([read('/api/v1/me',signal).then(readBody<Identity>), scopeProof]);
                if (!current()) return false;
                if (who.id !== op.actor || actor.current !== op.actor) { onDenied(); return false; }
                if (!inScope || (generating && (who.ai_draft_mode==='qwen')!==!!op.outbound)) {
                    if (!generating) onDenied();
                    return false;
                }
                if (epoch === vp.current.current.epoch) return true;
                if (generating) return false;
            }
            return false;
        };
        flight.current = true; setBusy(true); setNotice('');
        let sent = false;
        try {
            if (!await proveAccess(op.kind === 'create')) { if (generating) setDraftNotice(readAgain); return; }
            const reply = await rawApi<{ id?: string; workspace_id?: string; row_version?: number; job_id?: string; is_synthetic?: boolean }>(
                op.url, op.method, JSON.parse(op.json), op.key, { 'X-MWB-Expected-Actor': op.actor, ...(op.outbound ? aiOutboundHeaders : {}) },
                generating ? () => { if (!current()) throw Error('AI_READ_RECHECK'); sent = true; } : undefined);
            // Saving can invalidate the cached meeting list before this response arrives.
            // Recheck access to the actual note before settling the immutable pending operation.
            if (!current() || !await proveAccess(false)) { if (generating) setDraftNotice(verifyResult); return; }
            if (op.kind === 'job' && (typeof reply.is_synthetic !== 'boolean' || !reply.job_id)) throw Error('无法核验草稿回执。');
            const wroteNote = op.kind === 'create' || op.kind === 'save';
            if (wroteNote && (reply.id !== op.noteId || reply.workspace_id !== space || !Number.isSafeInteger(reply.row_version)))
                throw Error('保存回执与当前会议不符，请重试原操作。');
            changePending(null);
            if (op.kind === 'create') { resetEditor(); pageMeetings(''); select(op.noteId); }
            if (op.kind === 'save') { setDraft(null); setConflict(false); setMerge(null); setOfflineInput(null); setSource(null); setJobId(''); }
            if (wroteNote) {
                const text = (JSON.parse(op.json) as { markdown: string }).markdown;
                last.current = { id: op.noteId, base: reply.row_version!, original: text, text };
            }
            if (generating) { setJobId(reply.job_id!); setUnavailableJob(''); setEdit(null); setDraftNotice(''); }
            if (op.kind === 'edit') setEdit(null);
            if (!generating) setNotice(done[op.kind]);
            refresh(n => n + 1);
        } catch (e) {
            if (generating) {
                setDraftNotice(generationFailure(e,sent,current()));
                return;
            }
            if (!current()) return;
            if (denied(e)) { onDenied(); return; }
            if (e instanceof ApiError && e.status < 500 && ![408, 425, 429].includes(e.status)) {
                changePending(null);
                if (op.kind === 'save' && e.message === 'VERSION_CONFLICT') {
                    const payload = JSON.parse(op.json) as { base_version: number; markdown: string };
                    setDraft({ id: op.noteId, base: payload.base_version, original: merge?.original ?? draft?.original ?? '', text: payload.markdown });
                    setConflict(true); setMerge(null);
                }
                setNotice(problem(e)); refresh(n => n + 1);
            } else setNotice('操作结果尚未核实。重试会沿用原操作和原版本。');
        } finally {
            if(generating&&pendingRef.current===op)changePending(null);
            flight.current = false;
            if (vp.current.current.mounted) setBusy(false);
        }
    }
    function stage(kind: Kind, id: string, url: string, method: Operation['method'], body: unknown, outbound=false) {
        if (pendingRef.current || flight.current || !actor.current) return false;
        const offlineSave = kind === 'save' && !vp.current.current.online && vp.current.current.front && last.current?.id === id;
        if (kind !== 'job' && !offlineSave && (!identity.live() || !meetings.live() || (kind !== 'create' && !detail.live()))) return false;
        const op: Operation = { key: crypto.randomUUID(), actor: actor.current, space, kind, noteId: id, url, method, json: JSON.stringify(body),outbound };
        changePending(op);
        if (offlineSave) setNotice('已在本页暂存原操作，联网后可重试。');
        else void execute(op);
        return true;
    }
    function create() {
        if (!prep || !allowed) return;
        try {
            const title = prep.title.trim();
            if (coreWrites && !title) throw Error('请填写会议标题。');
            let goal = prep.goal.trim();
            if (coreWrites && !goal) {
                const firstLine=prep.markdown.split(/\r\n?|\n/u).find(line=>line.trim())?.trim();
                goal=Array.from(firstLine||title).slice(0,240).join('');
            }
            if (!title || !goal) throw Error('请填写会议标题和目标。');
            const id = crypto.randomUUID(), time = timeValue(prep.time);
            const participants = [...new Set(prep.participants.split(/[,，、;；\n]/u).map(s => s.trim()).filter(Boolean))];
            if (participants.length > 50 || participants.some(p => Array.from(p).length > 160)) throw Error('最多填写 50 位参与者，每个名字最多 160 个字。');
            if (prep.materials.length > 50) throw Error('每份会议最多选用 50 条材料引用。');
            stage('create', id, '/api/v1/notes', 'POST', { id, workspace_id: space, title, markdown: prep.markdown,
                sensitivity: 'S2', visibility: 'OWNER_ONLY', source_refs: prep.materials,
                meeting: { goal, time, participants, project_id: prep.project || null } });
        } catch (e) { setNotice(problem(e)); }
    }
    function saveManual() {
        if (!draft || (conflict && !merge)) return;
        const base = merge || draft;
        if (Array.from(base.text).length > 200000) { setNotice('整份手工记录最多 200000 个字，请缩短后再保存。'); return; }
        stage('save', draft.id, '/api/v1/notes/' + draft.id, 'PATCH', { base_version: base.base, markdown: base.text,
            ...(coreWrites?{visibility:'OWNER_ONLY'}:{}) });
    }
    async function generateParagraph() {
        if (selectionRunning.current || pendingRef.current) return;
        setDraftNotice('');
        if (!note || !user || !selectedLine?.trim() || draft || edit) { setDraftNotice(readAgain); return; }
        const epoch = vp.current.current.epoch;
        selectionRunning.current = true;
        setHashing(true);
        try {
            // Bind this click to the exact stored line, including whitespace.
            const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(selectedLine));
            if (!visible(vp, epoch) || last.current?.id !== note.id || last.current.base !== note.row_version) {
                setDraftNotice(readAgain); return;
            }
            const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
            const reference = {source_id: note.id, source_version: String(note.row_version),
                locator: 'meeting/paragraph/' + selectedNumber, excerpt_hash: hash};
            if (!stage('job', noteId, '/api/v1/ai/jobs', 'POST', { workspace_id: space, task_kind: 'MEETING_SUMMARY',
                instruction: '根据这一会议原段拟纪要和行动草稿，标明责任、时间和疑问。', source_refs: [reference],
                reference_clock: zoned(DateTime.now().setZone(zone).startOf('second')) }, user.ai_draft_mode==='qwen')) setDraftNotice(readAgain);
        } catch { setDraftNotice(readAgain); }
        finally { selectionRunning.current = false; setHashing(false); }
    }
    function decide(p: Proposal, choice: 'edit' | 'reject' | 'confirm') {
        if (!jobRead.live() || p.status !== 'PENDING' || !detail.live()) { setDraftNotice(readAgain); return; }
        const path = '/api/v1/ai/proposals/' + p.id;
        try {
            if (choice === 'confirm') stage(choice, noteId, path + '/confirm', 'POST', { proposal_hash: p.proposal_hash,
                expected_proposal_version: p.version, confirmation_token: p.confirmation_token, accepted_action_indices: [0] });
            else if (choice === 'reject') stage(choice, noteId, path, 'PATCH', { base_version: p.version, decision: 'REJECT' });
            else if (edit?.id === p.id && edit.version === p.version) {
                const fields: Partial<Fields> = {};
                if (edit.title.trim() !== p.title) fields.title = edit.title.trim();
                if (edit.owner.trim() !== (p.owner_label || '')) fields.owner_label = edit.owner.trim();
                if (edit.direction !== p.direction) fields.direction = edit.direction;
                if (JSON.stringify(edit.time) !== JSON.stringify(timeInput(zone, edit.originalTime))) fields.time = timeValue(edit.time);
                if (!Object.keys(fields).length) { setNotice('请先修改需要更正的字段。'); return; }
                stage(choice, noteId, path, 'PATCH', { base_version: edit.version, decision: 'EDIT', fields });
            }
        } catch (e) { setNotice(problem(e)); }
    }

    const locked = busy || !!pending;
    const offline = vp.view.front && !vp.view.online;
    const offlineNote = !coreWrites && offline && last.current?.id === noteId && !!actor.current && !conflict;
    const project = scopedProjects?.items.find(p => p.id === note?.data.project_id);
    const jobMatchesVersion = !!note && !!job && job.source_current && job.source_version === note.row_version && job.source_refs.every(ref =>
        ref.source_id === note.id && ref.source_version === String(note.row_version));
    const versionJobs = seenJobs.filter(v => v.versionId === versionId);
    const canRetry = !!pending && allowed && !busy && (pending.kind === 'create' || !!note);
    const shownNotice = allowed || offline ? notice : '';
    const draftPanel = job && jobMatchesVersion && <section aria-label="会议纪要草稿"><h3>会议纪要草稿</h3>
                    <p>{job.mode === 'QWEN' ? (job.is_synthetic?'BASE-01（OpenAI / Gemini）模拟':'BASE-01（OpenAI / Gemini）') : '本地演示生成'} · 待人工核对</p><p className="meeting-quote">{job.summary}</p>
                    {coverage && <section aria-label="草稿覆盖范围">
                        <h4>草稿覆盖范围</h4>
                        <p>共 {coverage.total_paragraphs} 个非空段落，本次已提案 {coverage.proposed_paragraphs} 段，剩余 {coverage.omitted_paragraphs} 段未收入本次。</p>
                        {coverage.first_paragraph !== null && <p>{coverage.selection === 'SINGLE_PARAGRAPH' ? '所选原段 ' + coverage.first_paragraph :
                            '本次首段 ' + coverage.first_paragraph + '，末段 ' + coverage.last_paragraph}</p>}
                    </section>}
                    {job.source_refs.map(ref => <button key={refKey(ref)} type="button" className="text-button"
                        onClick={() => openSource(ref)}>查看纪要出处 · {sourceLabel(ref)}</button>)}
                    {job.proposals.length ? job.proposals.map((p, index) => <ProposalCard key={p.id} item={p} number={index + 1}
                        edit={edit} change={setEdit} zone={zone} locked={locked || !!draft} save={v => decide(v, 'edit')}
                        reject={v => decide(v, 'reject')} confirm={v => decide(v, 'confirm')} openSource={openSource}/>) : <p>没有可提取的行动草稿。</p>}
                </section>;
    const draftLine = coverage?.selection === 'SINGLE_PARAGRAPH' ? coverage.first_paragraph : null;
    const generating = hashing || pending?.kind === 'job' ||
        !!jobId && wantedJob===jobId && !job && !jobRead.failure && jobId!==unavailableJob;
    const paragraphNotice = draftNotice || (jobId && (jobRead.failure || jobId===unavailableJob) ? verifyResult : '');
    return <div className="meeting-content">
        <div className="meeting-buttons">
            {allowed && !prep && <button type="button" className="primary" disabled={locked} onClick={prepare}>{flat?'新建会议纪要':'准备会议'}</button>}
            {!flat&&<button type="button" aria-expanded={true} onClick={() => { if (canLeave()) close(); }}>收起会议工作台</button>}
        </div>
        {shownNotice && <p role="status" className="meeting-notice">{shownNotice}</p>}
        {failures && <p role="alert">{failures}</p>}
        {pending && vp.view.front && <div className="meeting-pending" aria-label="待核实操作">
            <p role="status">{busy ? '正在核实原操作…' : '待同步 · 原操作和版本已在本页保留。'}</p>
            <button type="button" className="secondary" disabled={!canRetry} onClick={() => void execute(pending)}>重试原操作</button>
        </div>}
        {!allowed && <p role="status">{offline ? '离线中。已收起服务端原文，待同步编辑只保留在本页。'
            : vp.view.front ? '正在核验会议访问权限…' : '会议资料已收起。'}</p>}
        {offlineNote && !pending && <section aria-label="离线手记">
            <label>离线追加记录<textarea aria-label="离线追加记录" rows={4} maxLength={200000} autoComplete="off"
                value={offlineInput?.epoch === vp.view.epoch ? offlineInput.text : ''} onChange={e => offlineAppend(e.target.value)}/></label>
            <button type="button" className="primary" disabled={!draft} onClick={saveManual}>保存手工记录</button>
        </section>}
        {allowed && list && <>
            <nav aria-label="我的会议">{list.items.length ? <ul className="meeting-list">{list.items.map(m =>
                <li key={m.id}><button type="button" className="text-button" aria-current={m.id === noteId ? 'page' : undefined}
                    disabled={locked} onClick={() => { if (m.id !== noteId) openNote(m.id); }}>{m.data.title}</button><small>v{m.row_version}</small></li>)}</ul>
                : !prep && <p>{meetingCursor ? '这一页没有更多会议。' : '还没有私有会议笔记。'}</p>}
                {list.next_cursor && <button type="button" disabled={locked} onClick={() => pageMeetings(list.next_cursor!)}>下一页会议</button>}
                {meetingCursor && <button type="button" disabled={locked} onClick={() => pageMeetings('')}>返回会议首页</button>}</nav>
            {prep && <Preparation prep={prep} change={p => setPrep(old => old && ({ ...old, ...p }))} projects={scopedProjects}
                hits={scopedHits} input={searchInput} setInput={s => { setSearchInput(s); setSearch(''); pageMaterials(''); }}
                find={() => { setSearch(searchInput.trim()); pageMaterials(''); }} issue={materials.failure} create={create} locked={locked}
                pageMaterials={pageMaterials} materialsCursor={materialsCursor} pageProjects={pageProjects} projectCursor={projectCursor}/>}
            {noteId && !note && <p role="status">正在核验会议笔记…</p>}
            {note && <article aria-label="会议笔记详情">
                <LearningBacklinks space={space} source={note.id} version={note.row_version}/>
                <header><h3>{note.data.title}</h3><p>{!coreWrites&&'仅自己可见 · S2 · '}v{note.row_version}</p></header>
                {!selectedNumber && !draftLine && paragraphNotice && <p role="status">{paragraphNotice}</p>}
                {!coreWrites&&<DeleteDataButton kind="MEETING" id={note.id} version={note.row_version} title={note.data.title} disabled={locked || !!draft || !!edit}/>}
                <dl className="meeting-detail">
                    <dt>会议目标</dt><dd>{note.data.goal}</dd><dt>会议时间</dt><dd>{timeLabel(note.data.time)}</dd>
                    <dt>参与者</dt><dd>{note.data.participants.join('、') || '尚未填写'}</dd>
                    <dt>关联项目</dt><dd>{note.data.project_id ? project?.data.name || (scopedProjects ? '本页没有可显示的关联项目' : '正在核验项目…') : '无关联项目'}
                        {note.data.project_id && !project && scopedProjects?.next_cursor && <button type="button" onClick={() => pageProjects(scopedProjects.next_cursor!)}>下一页项目</button>}
                        {note.data.project_id && projectCursor && !project && <button type="button" onClick={() => pageProjects('')}>返回项目首页</button>}</dd>
                </dl>
                {note.data.source_refs.length > 0 && <section aria-label="关联材料"><h4>关联材料</h4>
                    <ul>{note.data.source_refs.map((ref, i) => isRef(ref) ? <li key={refKey(ref)}>{sourceLabel(ref)}</li> :
                        <li key={i}>{deletedRef(ref) ? '来源已删除' : '来源当前不可访问'}</li>)}</ul></section>}
                <OpenActions actions={note.data.previous_open_actions}/>
                <label>手工记录<textarea aria-label="手工记录" rows={8} maxLength={200000} autoComplete="off" readOnly={locked || conflict || !!edit}
                    value={draft?.id === note.id ? draft.text : note.data.markdown} onChange={e => writeDraft(e.target.value)}/></label>
                    {!conflict && <button type="button" className="primary" disabled={locked || !draft} onClick={saveManual}>保存手工记录</button>}
                {conflict && draft && <section className="meeting-conflict" aria-label="会议笔记版本冲突">
                    <h4>核对版本冲突</h4><p>你的编辑基于 v{draft.base}，已保留在上方。</p>
                    <details><summary>查看编辑前的原文</summary><pre>{draft.original}</pre></details>
                    <h5>服务端最新正文 · v{note.row_version}</h5><pre>{note.data.markdown}</pre>
                    {!merge && <button type="button" className="secondary" disabled={locked} onClick={() => {
                        setMerge({ base: note.row_version, original: note.data.markdown, text: draft.text }); setNotice('');
                    }}>核对并采用最新版本</button>}
                    {merge && <><label>合并后的手工记录<textarea aria-label="合并后的手工记录" rows={6} maxLength={200000} autoComplete="off" readOnly={locked}
                        value={merge.text} onChange={e => setMerge({ ...merge, text: e.target.value })}/></label>
                        <p>将把合并结果作为 v{merge.base} 的下一次修改。</p>
                        <button type="button" className="primary" disabled={locked} onClick={saveManual}>保存合并结果</button></>}
                </section>}
                <section aria-label="可选会议原段">
                    {lines.map((line,index)=>line.trim() && <DraftParagraph key={note.data.version_id+'/'+index} text={line}
                        selected={selectedNumber===index+1 && !draft && !edit} mode={user?.ai_draft_mode || 'local'}
                        locked={locked || hashing || !!draft || !!edit} generating={generating && selectedNumber===index+1}
                        notice={selectedNumber===index+1 || draftLine===index+1 ? paragraphNotice : ''}
                        readyDraft={draftLine===index+1 && jobMatchesVersion && job?.proposals.some(p=>p.status==='PENDING')}
                        choose={()=>{setParagraph({versionId:note.data.version_id,number:index+1});setDraftNotice('');}} generate={()=>void generateParagraph()}>
                        {draftLine===index+1 && draftPanel}
                    </DraftParagraph>)}
                    {!draftLine && draftPanel}
                </section>
                {job && !jobMatchesVersion && <p role="status">纪要所用的原文版本已更新，请重新生成草稿。</p>}
                {edit && ((job && !jobMatchesVersion) || !wantedJob) &&
                    <button type="button" disabled={locked} onClick={() => setEdit(null)}>放弃过期的草稿编辑</button>}
                {versionJobs.length > 1 && <label>切换会议草稿<select aria-label="切换会议草稿" disabled={locked || !!edit} value={wantedJob || ''}
                    onChange={e => { setJobId(e.target.value); setSource(null); }}>
                    {versionJobs.map((v, i) => <option key={v.id} value={v.id}>{i + 1} · {v.label}</option>)}
                </select></label>}
                {note.data.confirmed_tasks?.length > 0 && <section aria-label="会议已确认任务"><h3>已确认任务</h3>
                    <ul>{note.data.confirmed_tasks.map(t => <li key={t.id}>{t.title} · {states[t.state] || t.state}{' '}
                        <button type="button" className="secondary" onClick={() => { setSource(null); setTaskId(t.id); }}>查看已确认任务</button></li>)}</ul>
                </section>}
                {task && <section ref={taskPanel} tabIndex={-1} className="meeting-task" aria-label="已确认任务详情"><h4>{task.title}</h4>
                    <p>任务状态 · {states[task.status] || task.status}</p><LearningBacklinks space={space} source={task.id}/>
                    {task.source_refs.some(deletedRef) && <p>来源已删除</p>}
                    {task.source_refs.filter(isRef).filter(ref => ref.source_id === noteId && /^meeting\/paragraph\/[1-9]\d*$/.test(ref.locator)).map(ref =>
                        <p key={refKey(ref)}>{sourceLabel(ref)}{' '}<button type="button" className="secondary" onClick={() => openSource(ref)}>回到来源原文</button></p>)}
                </section>}
                {source && quoted !== undefined && <section ref={sourcePanel} tabIndex={-1} className="meeting-original" aria-label="会议来源原文">
                    <h4>{sourceVersion?.data.title} · {sourceLabel(source)}</h4><blockquote><span>{quoted}</span></blockquote>
                    <button type="button" onClick={() => setSource(null)}>收起来源原文</button></section>}
            </article>}
        </>}
    </div>;
}

export { useViewport, visible, read, readBody };
