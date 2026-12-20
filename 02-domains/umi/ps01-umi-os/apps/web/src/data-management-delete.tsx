import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, Modal } from './shared';
import { dataGet, dataIssue, dataPost, useDataSession, type DataRow } from './data-management-api';
import './data-management.css';

const names = { DOCUMENT: '文档', MEETING: '会议', LEARNING: '学习条目', EXPERIMENT: '实验', REVIEW: '复盘' };
export type DataTarget = { kind: keyof typeof names; id: string; version: number };
const counts: Record<string, string> = { versions: '历史版本', files: '原件与派生文件', search_passages: '检索片段',
    jobs: '作业', proposals: '草稿提案', affected_versions: '含有引用的版本', preserved_tasks: '保留的已确认任务',
    ability_history_entries: '关联能力历史', redacted_sections: '收起的引用段落', redacted_reasons: '收起的证据说明',
    extracted_text_fragments: '提取正文片段', text_versions: '含提取正文的版本', retired_operations: '失效的原操作',
    preserved_meetings: '保留的关联会议', preserved_learning_items: '保留的关联学习条目', preserved_experiments: '保留的关联实验',
    preserved_reviews: '保留的关联复盘', preserved_ability_transitions: '保留的能力变更', exports: '关联导出作业' };
const retained: Record<string, string> = { CONFIRMED_TASKS: '已确认任务', INDEPENDENT_RECORDS: '独立业务记录', ABILITY_TRANSITIONS: '能力状态变更历史' };
type Preview = { status: 'PREVIEW'; object_kind: DataTarget['kind']; object_id: string; base_version: number;
    impact: Record<string, number>; preserved: string[]; confirmation_token: string; expires_at: string };
type Receipt = { status: 'CLEANUP_PENDING' | 'DELETED' };
const base = '/api/v1/deletions';
const SelectTarget = createContext<{ target: DataTarget | null; open: (t: DataTarget) => void; caption: (s: string) => void } | null>(null);

export function DeleteDataButton({ kind, id, version, title, disabled }: DataTarget & { title: string; disabled?: boolean }) {
    const menu = useContext(SelectTarget);
    const selected = menu?.target?.kind === kind && menu.target.id === id && menu.target.version === version;
    const caption = menu?.caption;
    // The confirmation can show the title only while its originating authorized
    // detail is mounted. The receipt and deletion event carry no source text.
    useLayoutEffect(() => {
        if (!selected || !caption) return;
        caption(title); return () => caption('');
    }, [selected, caption, title]);
    if (!menu) return null;
    return <button type="button" className="data-delete-link" disabled={disabled}
        onClick={() => menu.open({ kind, id, version })}>删除{names[kind]}</button>;
}
export function DataDeletionHost({ space, actor, children }: { space: string; actor: string; children: React.ReactNode }) {
    const [target, setTarget] = useState<DataTarget | null>(null);
    const [caption, setCaption] = useState('');
    const close = useCallback(() => { setTarget(null); setCaption(''); }, []);
    return <SelectTarget.Provider value={{ target, open: setTarget, caption: setCaption }}>{children}
        {target && <Deletion key={target.kind + target.id + target.version} target={target} caption={caption} space={space} actor={actor} close={close}/>}
    </SelectTarget.Provider>;
}
export type DeletedData = DataTarget & { space: string };

function Deletion({ target, caption, space, actor, close }: { target: DataTarget; caption: string; space: string; actor: string; close: () => void }) {
    const [preview, setPreview] = useState<DataRow<Preview> | null>(null), [receipt, setReceipt] = useState<Receipt | null>(null);
    const [confirmed, consent] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
    const [expired, setExpired] = useState(false), [uncertain, setUncertain] = useState(false);
    const previewKey = useRef(crypto.randomUUID()), confirmKey = useRef(crypto.randomUUID()), operationId = useRef('');
    const applied = useRef(false), flight = useRef<AbortSignal | null>(null);
    const session = useDataSession(() => { close(); });
    function apply(row: DataRow<Receipt>) {
        if (row.id !== operationId.current || row.workspace_id !== space ||
            !['DELETED', 'CLEANUP_PENDING'].includes(row.data.status)) throw Error('INVALID_DELETE_RECEIPT');
        setReceipt({ status: row.data.status }); setUncertain(false);
        if (row.data.status === 'DELETED') setPreview(null);
        if (!applied.current) {
            applied.current = true;
            window.dispatchEvent(new CustomEvent<DeletedData>('mwb-data-deleted', { detail: { ...target, space } }));
            window.dispatchEvent(new Event('mwb-data-synced'));
        }
    }
    async function inspect() {
        if (flight.current && !flight.current.aborted) return;
        const signal = session.begin();
        if (!session.current(signal)) { setError('请联网后预览删除影响。'); return; }
        flight.current = signal; setBusy(true); consent(false); setError(''); setExpired(false);
        try {
            const row = await dataPost<DataRow<Preview>>(base + '/preview', actor, previewKey.current,
                { workspace_id: space, object_kind: target.kind, object_id: target.id, base_version: target.version }, signal);
            if (!session.current(signal)) return;
            const d = row.data;
            if (row.workspace_id !== space || !row.id || d.status !== 'PREVIEW' || d.object_kind !== target.kind || d.object_id !== target.id ||
                d.base_version !== target.version || !d.confirmation_token || !Number.isFinite(Date.parse(d.expires_at)) ||
                !d.impact || !Array.isArray(d.preserved) || !Object.values(d.impact).every(n => Number.isSafeInteger(n) && n >= 0))
                throw Error('INVALID_DELETE_PREVIEW');
            operationId.current = row.id; setPreview(row); setExpired(Date.now() >= Date.parse(d.expires_at));
        } catch (e) { if (session.current(signal)) setError(dataIssue(e)); }
        finally { if (flight.current === signal) flight.current = null; if (session.current(signal)) setBusy(false); }
    }
    useEffect(() => { void inspect(); }, []);
    useEffect(() => {
        if (!preview || receipt || uncertain) return;
        const timer = setTimeout(() => { setExpired(true); consent(false); }, Math.max(0, Date.parse(preview.data.expires_at) - Date.now()));
        return () => clearTimeout(timer);
    }, [preview, receipt, uncertain]);
    async function confirm() {
        if (flight.current || !preview || ((!confirmed || !caption) && !uncertain && !receipt)) return;
        if (!receipt && !uncertain && Date.now() >= Date.parse(preview.data.expires_at)) { setExpired(true); consent(false); return; }
        const signal = session.begin();
        if (!session.current(signal)) return;
        flight.current = signal; setBusy(true); setError('');
        try {
            const row = await dataPost<DataRow<Receipt>>(base + '/' + preview.id + '/confirm', actor, confirmKey.current,
                { base_version: preview.data.base_version, confirmation_token: preview.data.confirmation_token, confirmed: true }, signal);
            if (session.current(signal)) apply(row);
        } catch (e) {
            if (!session.current(signal)) return;
            setError(dataIssue(e));
            if (e instanceof ApiError && e.status < 500 && ![408, 425, 429].includes(e.status)) {
                consent(false); setPreview(null); setUncertain(false);
            } else setUncertain(true);
        } finally { if (flight.current === signal) flight.current = null; if (session.current(signal)) setBusy(false); }
    }
    async function status() {
        if (flight.current || !operationId.current) return;
        const signal = session.begin(); flight.current = signal; setBusy(true); setError('');
        try {
            const row = await dataGet<DataRow<Preview | Receipt>>(base + '/' + operationId.current, actor, signal);
            if (!session.current(signal)) return;
            if (row.id !== operationId.current || row.workspace_id !== space) throw Error('INVALID_DELETE_RECEIPT');
            if (row.data.status === 'PREVIEW') { setUncertain(false); consent(false); }
            else apply({ ...row, data: row.data });
        } catch (e) { if (session.current(signal)) setError(dataIssue(e)); }
        finally { if (flight.current === signal) flight.current = null; if (session.current(signal)) setBusy(false); }
    }
    const d = preview?.data;
    return <Modal title="删除资料" close={() => { if (!busy) close(); }}><div className="data-deletion">
        {receipt ? <><h3>删除记录</h3><p role="status">{receipt.status === 'DELETED' ? '资料已删除，服务器已核实列出的文件清理完成。'
            : '原文访问已关闭，服务器仍待核实文件清理。'}</p>
            {receipt.status === 'CLEANUP_PENDING' && <><button type="button" disabled={busy} onClick={() => void status()}>核对清理状态</button>
                {d && <button type="button" disabled={busy} onClick={() => void confirm()}>重试原删除</button>}</>}</> :
            <><h3>删除影响预览</h3><p><strong>{caption || '当前资料详情已收起'}</strong><br/>{names[target.kind]} · 提交时版本 v{target.version}</p>
                {d && <><dl className="data-counts" aria-label="删除影响数量">{Object.entries(d.impact).map(([key, value]) =>
                    <React.Fragment key={key}><dt>{counts[key] || key}</dt><dd>{value}</dd></React.Fragment>)}</dl>
                    <p>保留 {d.preserved.map(k => retained[k] || k).join('、') || '无'}。</p>
                    <p>离线设备在重新联网并同步后清除旧副本。未到期备份依保留期轮换，恢复时先应用删除记录。已下载的副本由持有人管理。</p>
                    <p>确认后无法撤销。本预览有效至 <time dateTime={d.expires_at}>{new Date(d.expires_at).toLocaleTimeString('zh-CN', { hour12: false })}</time>。</p>
                    {uncertain ? <><p role="status">正在等待原确认的可核实结果。</p>
                        <button type="button" className="secondary" disabled={busy} onClick={() => void status()}>核对删除状态</button>
                        <button type="button" className="secondary" disabled={busy} onClick={() => void confirm()}>重试原删除</button></> :
                        expired ? <><p role="alert">预览已过期，需重新核对影响。</p><button type="button" onClick={() => {
                            setPreview(null); previewKey.current = crypto.randomUUID(); confirmKey.current = crypto.randomUUID(); void inspect();
                        }}>重新预览</button></> : <><label className="data-check"><input type="checkbox" checked={confirmed} disabled={busy}
                            onChange={e => consent(e.target.checked)}/>我已核对影响，确认永久删除这份资料</label>
                            <button type="button" className="data-danger" disabled={!confirmed || !caption || busy} onClick={() => void confirm()}>确认永久删除</button></>}</>}
                {!d && busy && <p role="status">正在核对当前权限和删除范围…</p>}
                {!d && error && !operationId.current && <button type="button" disabled={busy} onClick={() => void inspect()}>重试预览</button>}</>}
        {error && <p role="alert">{error}</p>}
        <button type="button" className="secondary" disabled={busy} onClick={close}>{receipt ? '关闭删除记录' : '返回资料'}</button>
    </div></Modal>;
}
