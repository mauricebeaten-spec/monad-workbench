import React, { useState } from 'react';
import { usePrivateRead, useViewport } from './meetings';
import { deletedRef, isRef, kinds, query, refKey, refLabel, sameRef, taskStates } from './learning-model';
import type { Kind, Page, RefEntry, Reference, Target } from './learning-model';

export type Access = { space: string; viewport: ReturnType<typeof useViewport>; revision: number; onDenied: () => void };
type Hit = { title: string; source_kind?: string; source_id: string; reference?: Reference; excerpt: string | null };
type TaskPage = { items: { id: string; workspace_id: string; record_kind: string; title: string; row_version: number;
    data: { state?: string } }[]; next_cursor: string | null };
type Links = { title: string; kind: Kind; reference: Reference };

export function Pager({ cursor, next, change }: { cursor: string; next?: string | null; change: (s: string) => void }) {
    if (!cursor && !next) return null;
    return <div className="learning-buttons">{cursor && <button type="button" onClick={() => change('')}>返回首页</button>}
        {next && <button type="button" onClick={() => change(next)}>下一页</button>}</div>;
}

// Keep only the pinned reference in the draft. Titles and excerpts are exclusively
// rendered from the live authorization lease, including after a search or task picker closes.
export function EvidencePicker({ access, title, selected, change, onSource }: {
    access: Access; title: string; selected?: RefEntry[]; change?: (items: RefEntry[]) => void; onSource?: (ref: Reference) => void;
}) {
    const { space, viewport, revision, onDenied } = access;
    const [input, setInput] = useState(''), [request, search] = useState(''), [cursor, setCursor] = useState('');
    const [tasksOpen, showTasks] = useState(false), [taskInput, setTaskInput] = useState(''), [taskQuery, findTask] = useState(''), [taskCursor, pageTasks] = useState('');
    const [expanded, setExpanded] = useState(false);
    const docs = usePrivateRead<Page<Hit>>(expanded && request ? '/api/v1/search' + query(space,
        { q: request, ...(cursor ? { cursor } : {}) }) : null, viewport, revision, onDenied);
    const taskParams = new URLSearchParams({ space, kind: 'TASK', state: 'active', limit: '25',
        ...(taskQuery ? { q: taskQuery } : {}), ...(taskCursor ? { cursor: taskCursor } : {}) });
    const tasks = usePrivateRead<TaskPage>(expanded && tasksOpen ? '/api/v1/actions?' + taskParams : null, viewport, revision, onDenied);
    const hits = docs.value?.items.every(r => r.workspace_id === space) ? docs.value : undefined;
    const taskPage = tasks.value?.items.every(t => t.workspace_id === space && t.record_kind === 'TASK') ? tasks.value : undefined;
    function pick(ref: Reference) {
        if (onSource) { onSource(ref); return; }
        if (change && selected && !selected.some(r => isRef(r) && sameRef(r, ref))) change([...selected, ref]);
    }
    const contains = (ref: Reference) => selected?.some(r => isRef(r) && sameRef(r, ref)) || false;
    function submitSearch() { setCursor(''); search(input.trim()); }
    function submitTasks() { pageTasks(''); findTask(taskInput.trim()); }
    const searching = title === '证据' || !!onSource;
    const searchLabel = searching ? '证据检索词' : '材料检索词';
    const addLabel = onSource ? '查看这项来源的学习引用' : searching ? '添加证据' : '添加材料';
    return <fieldset className="learning-picker">
        <legend>{title}</legend>
        {selected && selected.length > 0 && <ul aria-label={'已选' + title}>{selected.map((entry, i) =>
            <li key={isRef(entry) ? refKey(entry) : i}>{isRef(entry) ? refLabel(entry) : deletedRef(entry) ?
                (title.includes('证据') ? '证据已删除' : '来源已删除') : '引用已失效'}{' '}
                <button type="button" aria-label={'移除第 ' + (i + 1) + ' 条' + title}
                    onClick={() => change?.(selected.filter((_, index) => index !== i))}>移除</button></li>)}</ul>}
        {!expanded && <button type="button" className="secondary" aria-expanded={false} onClick={() => setExpanded(true)}>
            {onSource ? '寻找来源' : '选择' + title}</button>}
        {expanded && <div className="learning-picker-content">
            <label>{searchLabel}<input type="search" aria-label={searchLabel} maxLength={1000} value={input}
                onChange={e => { setInput(e.target.value); search(''); setCursor(''); }}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submitSearch(); } }}/></label>
            <div className="learning-buttons"><button type="button" disabled={!input.trim()} onClick={submitSearch}>{searching ? '检索证据' : '检索材料'}</button>
                <button type="button" aria-expanded={tasksOpen} onClick={() => showTasks(v => !v)}>{tasksOpen ? '收起任务' : '选择任务证据'}</button></div>
            {docs.failure && <p role="status">{docs.failure}</p>}
            {hits && <div aria-label="可选原文">{hits.items.length === 0 && <p>没有匹配的原文。</p>}
                <ul>{hits.items.filter(h => h.data.reference).map(({ data }, i) => {
                    const r = data.reference!;
                    return <li key={refKey(r) + i}><strong>{data.title}</strong> · {refLabel(r)}
                        {data.excerpt && <blockquote>{data.excerpt}</blockquote>}
                        <button type="button" disabled={contains(r)} onClick={() => { if (docs.live()) pick(r); }}>{contains(r) ? '已添加' : addLabel}</button></li>;
                })}</ul><Pager cursor={cursor} next={hits.next_cursor} change={setCursor}/></div>}
            {tasksOpen && <div className="learning-tasks" aria-label="可选任务">
                <label>任务关键词<input type="search" aria-label="任务关键词" value={taskInput} maxLength={240}
                    onChange={e => setTaskInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submitTasks(); } }}/></label>
                <button type="button" onClick={submitTasks}>筛选任务</button>
                {tasks.failure && <p role="status">{tasks.failure}</p>}
                {taskPage && <>{!taskPage.items.length && <p>当前空间没有匹配任务。</p>}
                    <ul>{taskPage.items.map(t => {
                        const ref: Reference = { source_id: t.id, source_version: String(t.row_version), locator: 'task/title' };
                        return <li key={t.id}><strong>{t.title}</strong> · {taskStates[t.data.state || ''] || '待核对'} · v{t.row_version}{' '}
                            <button type="button" disabled={contains(ref)} onClick={() => { if (tasks.live()) pick(ref); }}>{contains(ref) ? '已添加' : addLabel}</button></li>;
                    })}</ul><Pager cursor={taskCursor} next={taskPage.next_cursor} change={pageTasks}/></>}
            </div>}
            <button type="button" onClick={() => setExpanded(false)}>收起选择器</button>
        </div>}
    </fieldset>;
}

export function LearningLinks({ access, reference, go }: { access: Access; reference: Reference; go: (target: Target) => void }) {
    const { space, viewport, revision, onDenied } = access;
    const [cursor, page] = useState('');
    const result = usePrivateRead<Page<Links>>('/api/v1/learning-links' + query(space,
        { source_id: reference.source_id, ...(cursor ? { cursor } : {}) }), viewport, revision, onDenied);
    const rows = result.value?.items.every(r => r.workspace_id === space) ? result.value : undefined;
    return <section aria-label="引用此来源的记录"><h4>引用此来源的记录</h4>
        {result.failure && <p role="status">{result.failure}</p>}
        {rows && <>{rows.items.length === 0 ? <p>当前没有可见的学习引用。</p> :
            <ul>{rows.items.map((r, i) => <li key={r.id + i}><button type="button" onClick={() => {
                if (result.live()) go({ id: r.id, kind: r.data.kind });
            }}>{r.data.title}</button>{' '}{kinds[r.data.kind]}{r.data.reference && ' · ' + refLabel(r.data.reference)}</li>)}</ul>}
            <Pager cursor={cursor} next={rows.next_cursor} change={page}/></>}
    </section>;
}
