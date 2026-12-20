import React, { useEffect, useRef, useState } from 'react';
import { ApiError, type Space } from './shared';
import { checkedFetch, dataGet, dataIssue, dataPost, useDataSession, type DataRow } from './data-management-api';
import { keyHeaders, openArchive, type VerifiedArchive } from './data-management-crypto';
import './data-management.css';

const formats = { JSON: 'JSON · 结构化记录', MARKDOWN: 'Markdown · 可读正文', CSV: 'CSV · 表格', ICS: 'ICS · 日程' };
type Format = keyof typeof formats;
type ExportStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'BLOCKED' | 'FAILED';
const states: Record<ExportStatus, string> = { QUEUED: '等待处理', RUNNING: '正在生成', COMPLETED: '包已生成', BLOCKED: '处理受阻', FAILED: '生成失败' };
type Job = { status: ExportStatus; items: number; skipped: number; sensitivity: string; expires_at: string };
const root = '/api/v1/exports';
function toggle<T>(values: T[], value: T) { return values.includes(value) ? values.filter(v => v !== value) : [...values, value]; }
function save(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noreferrer'; a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false });

function ExportJob({ id, actor }: { id: string; actor: string }) {
    const [job, setJob] = useState<Job | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    const [revision, refresh] = useState(0), [downloaded, setDownloaded] = useState(false);
    const session = useDataSession(() => { setJob(null); setBusy(false); setError(''); });
    const path = root + '/' + encodeURIComponent(id);
    useEffect(() => {
        let active = true, controller: AbortController, timer: ReturnType<typeof setTimeout>;
        function stop() { controller?.abort(); clearTimeout(timer); }
        async function inspect() {
            stop();
            if (!active || !document.hasFocus() || document.visibilityState !== 'visible' || !navigator.onLine) return;
            controller = new AbortController();
            const signal = controller.signal;
            try {
                const result = await dataGet<DataRow<Job>>(path, actor, signal);
                if (!active || signal.aborted) return;
                const { status, items, skipped, sensitivity, expires_at } = result.data;
                if (result.id !== id || !Object.hasOwn(states, status)) throw Error('INVALID_JOB_RECEIPT');
                // A signed download URL, if present in this response, never enters UI state.
                setJob({ status, items, skipped, sensitivity, expires_at }); setError('');
                if (status === 'QUEUED' || status === 'RUNNING') timer = setTimeout(inspect, 800);
                else if (status === 'COMPLETED') {
                    const remaining = Date.parse(expires_at) - Date.now();
                    if (remaining > 0) timer = setTimeout(inspect, remaining + 1);
                }
            } catch (e) { if (active && !signal.aborted) { setJob(null); setError(dataIssue(e)); } }
        }
        const visibility = () => { if (document.visibilityState === 'visible') void inspect(); else stop(); };
        for (const event of ['focus', 'online', 'pageshow']) window.addEventListener(event, inspect);
        for (const event of ['blur', 'offline', 'pagehide']) window.addEventListener(event, stop);
        document.addEventListener('visibilitychange', visibility);
        void inspect();
        return () => {
            active = false; stop();
            for (const event of ['focus', 'online', 'pageshow']) window.removeEventListener(event, inspect);
            for (const event of ['blur', 'offline', 'pagehide']) window.removeEventListener(event, stop);
            document.removeEventListener('visibilitychange', visibility);
        };
    }, [path, actor, id, revision]);
    async function download() {
        if (busy) return;
        const signal = session.begin(); setBusy(true); setError(''); setDownloaded(false);
        try {
            const row = await dataGet<DataRow<Job & { download_url?: string }>>(path, actor, signal);
            if (!session.current(signal)) return;
            if (row.id !== id || row.data.status !== 'COMPLETED' || !row.data.download_url || Date.parse(row.data.expires_at) <= Date.now())
                throw new ApiError(410, { error: 'EXPORT_EXPIRED' });
            const url = new URL(row.data.download_url, location.origin);
            if (url.origin !== location.origin || url.pathname !== path + '/download' || url.username || url.password || url.hash) throw Error('INVALID_DOWNLOAD');
            const response = await checkedFetch(url.pathname + url.search, { signal, headers: { 'X-MWB-Expected-Actor': actor } });
            const blob = await response.blob();
            if (!session.current(signal)) return;
            save(blob, 'workbench-export.mwbexp'); setDownloaded(true);
        } catch (e) { if (session.current(signal)) { setError(dataIssue(e)); setJob(null); } }
        finally { if (session.current(signal)) setBusy(false); }
    }
    const expired = !!job && Date.parse(job.expires_at) <= Date.now();
    return <section aria-label="导出进度" className="data-result"><h4>导出进度</h4>
        {job && <><p role="status">{expired ? '导出包已过期' : states[job.status]}</p>
            {job.status === 'COMPLETED' && <><p>收录 {job.items} 项，跳过 {job.skipped} 项。最高敏感度 {job.sensitivity}。</p>
                <p>包有效至 <time dateTime={job.expires_at}>{time(job.expires_at)}</time>。</p>
                <button type="button" className="primary" disabled={busy || expired} onClick={() => void download()}>下载加密包</button></>}
            {(job.status === 'FAILED' || job.status === 'BLOCKED') && <p>请核对范围、权限和口令后重新提交导出。</p>}</>}
        {!job && !error && <p role="status">正在核对导出状态…</p>}
        {error && <><p role="alert">{error}</p><button type="button" onClick={() => refresh(n => n + 1)}>重新核对状态</button></>}
        {downloaded && <p role="status">已将加密包交给浏览器下载。</p>}
    </section>;
}

function ExportForm({ spaces, actor }: { spaces: Space[]; actor: string }) {
    const [workspaces, setWorkspaces] = useState<string[]>([]), [chosen, setChosen] = useState<Format[]>(['JSON']);
    const [originals, setOriginals] = useState(false), [confirmed, setConfirmed] = useState(false);
    const [job, setJob] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
    const input = useRef<HTMLInputElement>(null);
    const attempt = useRef<{ scope: string; operation: string; salt: Uint8Array<ArrayBuffer> } | null>(null);
    const session = useDataSession(() => {
        if (input.current) input.current.value = '';
        setConfirmed(false); setBusy(false); setError('');
    });
    function changed() { setConfirmed(false); setError(''); attempt.current = null; }
    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (!confirmed || !chosen.length || !workspaces.length || busy || !input.current?.value) return;
        const body = { workspace_ids: workspaces, formats: chosen, include_attachments: originals, confirmed: true };
        const scope = JSON.stringify(body);
        if (attempt.current?.scope !== scope) attempt.current = { scope, operation: crypto.randomUUID(), salt: crypto.getRandomValues(new Uint8Array(16)) };
        const op = attempt.current, signal = session.begin();
        if (!session.current(signal)) { setError('请联网后提交导出。'); return; }
        const deriving = keyHeaders(input.current.value, op.salt); input.current.value = '';
        setBusy(true); setError('');
        try {
            const headers = await deriving;
            if (!session.current(signal)) return;
            const result = await dataPost<{ job_id: string; status: ExportStatus }>(root, actor, op.operation, body, signal, headers);
            if (!session.current(signal)) return;
            if (!result.job_id || !Object.hasOwn(states, result.status)) throw Error('INVALID_JOB_RECEIPT');
            attempt.current = null; setJob(result.job_id); setConfirmed(false);
        } catch (e) {
            if (!session.current(signal)) return;
            if (e instanceof ApiError && e.status < 500 && ![408, 425, 429].includes(e.status)) attempt.current = null;
            setError(dataIssue(e));
        } finally { if (session.current(signal)) setBusy(false); }
    }
    return <section aria-label="加密导出"><h3>加密导出</h3>
        <form aria-label="创建加密导出" onSubmit={submit}>
            <fieldset disabled={busy}><legend>导出空间</legend>
                {spaces.map(s => <label className="data-check" key={s.id}><input type="checkbox" value={s.id} checked={workspaces.includes(s.id)}
                    onChange={() => { changed(); setWorkspaces(toggle(workspaces, s.id)); }}/>{s.name}</label>)}</fieldset>
            <fieldset disabled={busy}><legend>文件格式</legend>
                {(Object.keys(formats) as Format[]).map(f => <label className="data-check" key={f}><input type="checkbox" value={f}
                    checked={chosen.includes(f)} onChange={() => { changed(); setChosen(toggle(chosen, f)); }}/>{formats[f]}</label>)}</fieldset>
            <label className="data-check"><input type="checkbox" disabled={busy} checked={originals}
                onChange={e => { changed(); setOriginals(e.target.checked); }}/>包含有权下载的文档原件</label>
            <p>S2 仅收录本人可见资料。S3 默认跳过。已批准的受控引用会隐藏标题和正文。</p>
            <label>导出口令<input ref={input} type="password" required autoComplete="off" spellCheck={false} disabled={busy}/></label>
            <small>打开下载包需要同一口令。请自行保管。</small>
            <label className="data-check"><input type="checkbox" checked={confirmed} disabled={busy}
                onChange={e => setConfirmed(e.target.checked)}/>我已核对空间、格式和原件范围</label>
            <button type="submit" className="primary" disabled={busy || !confirmed || !workspaces.length || !chosen.length}>
                {busy ? '正在提交…' : '确认创建加密导出'}</button>
        </form>
        {error && <p role="alert">{error}</p>}
        {job && <ExportJob key={job} id={job} actor={actor}/>}
    </section>;
}

function OpenPackage() {
    const input = useRef<HTMLInputElement>(null), pass = useRef<HTMLInputElement>(null), opened = useRef<VerifiedArchive | null>(null);
    const [archive, setArchive] = useState<VerifiedArchive | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    function close() { opened.current?.close(); opened.current = null; setArchive(null); }
    const session = useDataSession(() => {
        if (pass.current) pass.current.value = '';
        if (input.current) input.current.value = '';
        close(); setBusy(false); setError('');
    });
    useEffect(() => () => { opened.current?.close(); }, []);
    async function unlock(e: React.FormEvent) {
        e.preventDefault();
        const file = input.current?.files?.[0];
        if (!file || !pass.current?.value || busy) return;
        const signal = session.begin();
        const result = openArchive(file, pass.current.value); pass.current.value = '';
        close(); setBusy(true); setError('');
        try {
            const verified = await result;
            if (!session.current(signal, false)) { verified.close(); return; }
            opened.current = verified; setArchive(verified);
        } catch { if (session.current(signal, false)) setError('解密或清单校验失败。请检查口令和下载包是否完整。'); }
        finally { if (session.current(signal, false)) setBusy(false); }
    }
    return <section aria-label="本机核验下载包"><h3>本机核验下载包</h3>
        <form aria-label="本机解密" onSubmit={unlock}>
            <label>加密包文件<input ref={input} type="file" accept=".mwbexp" required disabled={busy} onChange={() => { close(); setError(''); }}/></label>
            <label>解密口令<input ref={pass} type="password" required autoComplete="off" spellCheck={false} disabled={busy}/></label>
            <button className="secondary" type="submit" disabled={busy}>{busy ? '正在核验每份文件…' : '解密并核验清单'}</button>
        </form>
        {error && <p role="alert">{error}</p>}
        {archive && <section className="data-result" aria-label="已核验文件清单"><h4>已核验文件清单</h4>
            <p role="status">认证及 SHA-256 校验通过。共 {archive.files.length} 份文件，收录 {archive.items} 项，跳过 {archive.skipped} 项。</p>
            <button type="button" onClick={() => { const blob = opened.current?.file('manifest.json'); if (blob) save(blob, 'manifest.json'); }}>另存校验清单</button>
            <ul>{archive.files.map(f => <li key={f.path}><strong>{f.path}</strong><small>{f.size_bytes} 字节 · {f.sensitivity}</small>
                <details><summary>查看 SHA-256</summary><code>{f.sha256}</code></details>
                <button type="button" aria-label={'另存 ' + f.path} onClick={() => { const blob = opened.current?.file(f.path);
                    if (blob) save(blob, f.path.split('/').at(-1)!); }}>另存文件</button></li>)}</ul>
            <button type="button" onClick={close}>收起并清除已解密内容</button>
        </section>}
    </section>;
}

export function DataManagement({ spaces, actor }: { spaces: Space[]; actor: string }) {
    return <div className="data-management"><ExportForm spaces={spaces} actor={actor}/><OpenPackage/></div>;
}
