import { DraftParagraph, type DraftMode } from './draft-paragraph';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { usePrivateRead } from './meetings';
import { ApiError } from './shared';
import { DeleteDataButton } from './data-management-delete';
import {coreWrites} from './read-only-view';
import { LearningLinks, type Access } from './learning-sources';
import { abilities, bases, deletedRef, evidenceLabels, fieldNames, isRef, kinds, origins, pathFor, query, refKey, refLabel, sameRef, taskStates, trialBases, types } from './learning-model';
import type { Detail, Mode, Origin, Paragraph, RefEntry, Reference, Row, Target } from './learning-model';

export type Proposal = { id: string; version: number; status: string; title: string; body: string; evidence_refs: Reference[];
    uncertainties: string[]; proposal_hash: string; confirmation_token?: string; task_id?: string; learning_version?: number };
export type Job = { mode: string; is_synthetic: boolean; source_current: boolean; task_kind: string; source_refs: Reference[]; proposals: Proposal[] };
type Task = { id: string; workspace_id: string; title: string; status: string; source_refs: RefEntry[] };

function RefList({ entries, open, evidence=false }: { entries?: RefEntry[]; open: (ref: Reference) => void; evidence?: boolean }) {
    if (!entries?.length) return null;
    return <ul className="learning-ref-list">{entries.map((r, i) => <li key={isRef(r) ? refKey(r) + i : i}>
        {isRef(r) ? <button type="button" onClick={() => open(r)}>{refLabel(r)} · 查看原段</button> :
            deletedRef(r) ? (evidence ? '证据已删除' : '来源已删除') : '这条引用已失效'}</li>)}</ul>;
}

function Source({ access, source, row, go, close }: { access: Access; source: Reference; row: Row<Detail>;
    go: (t: Target) => void; close: () => void }) {
    const { space, viewport, revision, onDenied } = access;
    const match = /^(learning|experiment|review)\/paragraph\/(\d+)$/.exec(source.locator);
    const prefixes = { learning: 'LEARNING', experiment: 'EXPERIMENT', review: 'REVIEW' } as const;
    const pinned: Target | null = match ? { id: source.source_id, kind: prefixes[match[1] as keyof typeof prefixes], version: Number(source.source_version) } : null;
    const [unavailable, setUnavailable] = useState(false);
    const denied = useCallback((cause?: unknown) => {
        if (cause instanceof ApiError && cause.status === 404) setUnavailable(true); else onDenied();
    }, [onDenied]);
    const snapshot = usePrivateRead<Row<Detail>>(pinned && !unavailable ? pathFor(pinned, space) : null, viewport, revision, denied);
    const own = snapshot.value?.id === source.source_id && snapshot.value.workspace_id === space &&
        String(snapshot.value.row_version) === source.source_version ? snapshot.value : undefined;
    const paragraph = own?.data.paragraphs?.find(p => sameRef(p.reference, source));
    const resolved = row.data.references?.find(r => r.available && sameRef(r.reference, source));
    const text = pinned ? paragraph?.text : resolved?.available ? resolved.text : undefined;
    const [links, showLinks] = useState(false);
    const panel = useRef<HTMLElement>(null);
    useLayoutEffect(() => { if (text !== undefined) panel.current?.focus(); }, [text]);
    return <section className="learning-source" aria-label="来源原文" ref={panel} tabIndex={-1}><h4>{refLabel(source)}</h4>
        {text !== undefined ? <blockquote><span>{text}</span></blockquote> :
            <p role="status">{snapshot.failure || (pinned && !own && !unavailable ? '正在核验来源原文…' : '此版本的原段暂不可读。')}</p>}
        <div className="learning-buttons">{text !== undefined && <button type="button" onClick={() => showLinks(v => !v)}>查看引用此来源的记录</button>}
            <button type="button" onClick={close}>收起来源原文</button></div>
        {links && text !== undefined && <LearningLinks access={access} reference={source} go={go}/>}
    </section>;
}

function TaskDetail({ access, id, open }: { access: Access; id: string; open: (r: Reference) => void }) {
    const { space, viewport, revision, onDenied } = access;
    const [unavailable, setUnavailable] = useState('');
    const denied = useCallback((cause?: unknown) => {
        if (cause instanceof ApiError && cause.status === 404) setUnavailable(id); else onDenied();
    }, [id, onDenied]);
    const read = usePrivateRead<Task>(unavailable !== id ? '/api/v1/tasks/' + encodeURIComponent(id) + query(space) : null, viewport, revision, denied);
    const task = read.value?.id === id && read.value.workspace_id === space ? read.value : undefined;
    const panel = useRef<HTMLElement>(null);
    useLayoutEffect(() => { if (task) panel.current?.focus(); }, [task?.id]);
    return <section aria-label="复盘任务详情" ref={panel} tabIndex={-1}>{read.failure && <p role="status">{read.failure}</p>}
        {unavailable === id && <p role="status">该任务当前不可访问。</p>}{task && <>
        <h4>{task.title}</h4><p>{taskStates[task.status] || task.status}</p>
        {task.source_refs.map((r, i) => isRef(r) ? <div key={refKey(r)}>{refLabel(r)}{' '}
            <button type="button" onClick={() => { if (read.live()) open(r); }}>回到来源原文</button></div> :
            <p key={i}>{deletedRef(r) ? '来源已删除' : '任务来源已失效。'}</p>)}
    </>}</section>;
}

function Columns({ row, open, render }: { row: Row<Detail>; open: (r: Reference) => void;
    render:(paragraph:Paragraph)=>React.ReactNode }) {
    const d = row.data;
    return <div className="learning-columns" aria-label="三类内容来源">{(Object.keys(origins) as Origin[]).map(origin => {
        const sections = d.sections?.filter(s => s.content_origin === origin) || [];
        const paragraphs = d.paragraphs.filter(p => p.field === 'section' && p.content_origin === origin);
        let nextParagraph = 0;
        const includesQwen = origin === 'AI_EXTENSION' && sections.some(s => s.draft_provider === 'QWEN');
        return <section key={origin} className={'learning-column origin-' + origin} aria-label={origins[origin]}>
            <h4>{origins[origin]}</h4>{origin === 'AI_EXTENSION' && !includesQwen && <small>经本人确认的本地演示延伸</small>}
            {sections.length === 0 ? <p className="learning-muted">暂无记录</p> : sections.map((s, i) =>
                s.source_deleted || s.available === false ? <p key={i} role="status">{s.source_deleted ? '来源已删除' : '证据当前不可访问'}</p> :
                <div key={i}>{includesQwen && <small>{s.draft_provider === 'QWEN' ?
                    (s.provider==='QWEN'?'经本人确认的BASE-01（OpenAI / Gemini）延伸':'经本人确认的BASE-01（OpenAI / Gemini）模拟延伸') : '经本人确认的本地演示延伸'}</small>}
                    {origin === 'AI_EXTENSION' ? s.text && <p className="learning-prose">{s.text}</p> :
                        s.text.split(/\r\n|\r|\n/u).filter(line=>line.trim()).map((line,index) => {
                            const paragraph=paragraphs[nextParagraph];
                            if(paragraph?.text===line) {nextParagraph++; return render(paragraph);}
                            return <p key={index} className="learning-prose">{line}</p>;
                        })}{s.link && <p className="learning-link-text">手工链接 · {s.link}</p>}
                    {!!s.source_refs?.length && <details><summary>本段依据（{s.source_refs.length}）</summary><RefList entries={s.source_refs} open={open}/></details>}</div>)}
            {paragraphs.length > 0 && <details><summary>定位原段（{paragraphs.length}）</summary><RefList entries={paragraphs.map(p => p.reference)} open={open}/></details>}
        </section>;
    })}</div>;
}
function AbilityHistory({ row, open }: { row: Row<Detail>; open: (r: Reference) => void }) {
    const d = row.data;
    return <section aria-label="能力证据历史"><h4>能力证据历史</h4>{!d.ability_history?.length ? <p>已从“看过”开始，尚无人工变更记录。</p> :
        <ol>{d.ability_history.map((h, i) => <li key={i}><strong>{abilities[h.from_state]} → {abilities[h.to_state]}</strong>
            <small>操作人 {h.actor} · <time>{h.at}</time></small>
            {h.evidence_deleted ? <p>证据已删除</p> : <><p className="learning-prose">{h.reason}</p>
                {h.evidence_status && <p>{evidenceLabels[h.evidence_status]}</p>}<RefList entries={h.evidence_refs} open={open} evidence/></>}</li>)}</ol>}</section>;
}
export function RecordView({ row, target, access, edit, go, locked, editing, job, generate, confirm, editProposal,
    mode, selected, choose, generating, draftNotice, dismissed, discard }: {
    row: Row<Detail>; target: Target; access: Access; edit: (m: Mode) => void; go: (t: Target) => void; locked: boolean; editing: boolean;
    job?: Job; generate: (ref: Reference,asTask?:boolean) => void; confirm: (p: Proposal) => void;
    editProposal:(p:Proposal,fields:{title:string;body:string})=>void;
    mode:DraftMode; selected:string; choose:(key:string)=>void; generating:boolean; draftNotice:string;
    dismissed:string[]; discard:(id:string)=>void;
}) {
    const d = row.data;
    const [history, setHistory] = useState(''), [source, inspect] = useState<Reference | null>(null), [taskId, showTask] = useState('');
    const [proposalEdit,changeProposalEdit]=useState<{id:string;version:number;title:string;body:string}|null>(null);
    const learning = d.kind === 'LEARNING', experiment = d.kind === 'EXPERIMENT', review = d.kind === 'REVIEW';
    const refs = d.paragraphs.filter(p => (learning && p.field === 'section' && p.content_origin !== 'AI_EXTENSION') || (review && p.field === 'next_step'));
    const jobsValid = job?.source_refs?.every(ref => ref.source_id === row.id && ref.source_version === String(row.row_version)) && job.source_current;
    const current = !target.version, allowWrite = current && !locked && !editing;
    const linkedLearning = d.learning_item_ref, parent = d.parent_ref, project = d.project_ref;
    const parentKind = parent && isRef(parent) && /^(learning|experiment)\/paragraph\//.exec(parent.locator)?.[1];
    const projectInfo = project && isRef(project) ? d.references?.find(r => r.available && sameRef(r.reference, project)) : undefined;
    const pickedHistory = /^\d+$/.test(history) && Number.isSafeInteger(Number(history)) && Number(history) >= 1;
    function openSource(r: Reference) { inspect(r); }
    const jobParagraph = refs.find(p=>job?.source_refs.some(ref=>sameRef(p.reference, ref)));
    const proposals = (job?.proposals || []).filter(p=>!dismissed.includes(p.id));
    const proposalCards = current && !editing && proposals.map(p => {
                const valid = !!jobsValid && p.status === 'PENDING' && !!p.confirmation_token;
                const form=proposalEdit?.id===p.id&&proposalEdit.version===p.version?proposalEdit:null;
                return <div key={p.id} className="learning-proposal" aria-label={job?.mode==='QWEN'?'BASE-01（OpenAI / Gemini）草稿':'本地演示草稿'}>
                    <strong>{job?.mode === 'QWEN' ? (job.is_synthetic?'BASE-01（OpenAI / Gemini）模拟':'BASE-01（OpenAI / Gemini）') : '本地演示生成'} · {p.status === 'CONFIRMED' ? '已确认' : valid ? '待本人确认' : '草稿已失效'}</strong>
                    {valid && <><h5>{p.title}</h5><p className="learning-prose">{p.body}</p>
                        <h5>依据</h5><RefList entries={p.evidence_refs} open={openSource}/>
                        <h5>不确定项</h5><ul>{p.uncertainties.map((u, i) => <li key={i}>{u}</li>)}</ul>
                        {form?<fieldset disabled={!allowWrite}><legend>修改草稿</legend>
                            <label>草稿标题<input maxLength={240} value={form.title} onChange={e=>changeProposalEdit({...form,title:e.target.value})}/></label>
                            <label>草稿正文<textarea rows={4} maxLength={4000} value={form.body} onChange={e=>changeProposalEdit({...form,body:e.target.value})}/></label>
                            <button type="button" disabled={!form.title.trim()||!form.body.trim()} onClick={()=>editProposal(p,{title:form.title,body:form.body})}>保存草稿修改</button>
                            <button type="button" onClick={()=>changeProposalEdit(null)}>取消编辑草稿</button>
                        </fieldset>:<><button type="button" disabled={!allowWrite} onClick={()=>changeProposalEdit({id:p.id,version:p.version,title:p.title,body:p.body})}>编辑草稿</button>
                            <button type="button" className="primary" disabled={!allowWrite} onClick={() => confirm(p)}>{job?.task_kind==='KNOWLEDGE_QA' ? '确认追加延伸' : '确认创建任务'}</button>
                            <button type="button" disabled={!allowWrite} onClick={()=>discard(p.id)}>放弃草稿</button></>}</>}
                    {p.status === 'CONFIRMED' && p.task_id && !d.confirmed_tasks?.some(t => t.id === p.task_id) &&
                        <button type="button" onClick={() => showTask(p.task_id!)}>查看已确认任务</button>}
                    {p.status === 'CONFIRMED' && p.learning_version && <p>延伸已写入 v{p.learning_version}。</p>}
                </div>;
    });
    function renderParagraph(p:Paragraph) {
        const key=refKey(p.reference), chosen=selected===key, hasJob=jobParagraph?.ordinal===p.ordinal;
        if(!current || editing) return <p key={key} className="learning-prose">{p.text}</p>;
        if(coreWrites)return <div className="draft-paragraph" key={key}>
            <button className="draft-source" type="button" aria-pressed={chosen} disabled={locked} onClick={()=>choose(key)}>{p.text}</button>
            {chosen&&<div className="draft-controls">
                <small>{mode==='qwen'?'仅向BASE-01（OpenAI / Gemini）发送当前选中的段落。':'使用本地演示生成草稿。'}</small>
                {learning&&<button type="button" disabled={locked||generating} onClick={()=>generate(p.reference)}>AI 生成知识延伸</button>}
                <button type="button" disabled={locked||generating} onClick={()=>generate(p.reference,true)}>AI 生成行动建议</button>
                {generating&&<p role="status">正在生成草稿…</p>}{draftNotice&&<p role="status">{draftNotice}</p>}
            </div>}{hasJob&&proposalCards}</div>;
        return <DraftParagraph key={key} text={p.text} selected={chosen} mode={mode} locked={locked} generating={chosen && generating}
            notice={chosen || hasJob ? draftNotice : ''} choose={()=>choose(key)} generate={()=>generate(p.reference)}
            readyDraft={hasJob && !!jobsValid && proposals.some(item=>item.status==='PENDING')}>
            {hasJob && proposalCards}
        </DraftParagraph>;
    }
    return <article className="learning-record" aria-label={kinds[d.kind] + '详情'}>
        <header><small>{kinds[d.kind]} · {current ? '当前版本' : '历史版本'} v{row.row_version} · 仅本人可见</small>
            <h3 tabIndex={-1}>{d.title}</h3></header>
        {selected && draftNotice && !refs.some(p=>refKey(p.reference)===selected) && <p role="status">{draftNotice}</p>}
        {!coreWrites&&current && !editing && <DeleteDataButton kind={d.kind} id={row.id} version={row.row_version} title={d.title} disabled={!allowWrite}/>}
        {learning && <><p className="learning-facts">{d.learning_type && types[d.learning_type]} · 能力状态 <strong>{d.ability_state && abilities[d.ability_state]}</strong>
            {d.evidence_status && ' · ' + evidenceLabels[d.evidence_status]}</p><Columns row={row} open={openSource} render={renderParagraph}/></>}
        {experiment && <><dl className="learning-values"><dt>实验假设</dt><dd>{d.hypothesis}</dd><dt>实验方法</dt><dd>{d.method}</dd>
            <dt>结果依据</dt><dd>{d.outcome_basis && (coreWrites ? trialBases : bases)[d.outcome_basis]}</dd>
            {d.outcome_basis !== 'NOT_MEASURED' && <><dt>实验结果</dt><dd>{d.outcome}</dd></>}</dl>
            {linkedLearning && (isRef(linkedLearning) ? <div className="learning-buttons">
                <button type="button" onClick={() => go({ kind: 'LEARNING', id: linkedLearning.source_id })}>查看关联学习条目</button>
                <button type="button" onClick={() => go({ kind: 'LEARNING', id: linkedLearning.source_id, version: Number(linkedLearning.source_version) })}>
                    查看关联时的学习版本</button></div> : <p>{deletedRef(linkedLearning) ? '来源已删除' : '关联学习条目已失效。'}</p>)}</>}
        {review && <><dl className="learning-values">{(['what_worked', 'actual_effect', 'deviation', 'next_step'] as const).map(k =>
            <React.Fragment key={k}><dt>{fieldNames[k]}</dt><dd>{k==='next_step' && refs.length ? refs.map(renderParagraph) : d[k]}</dd></React.Fragment>)}</dl>
            {parent && (isRef(parent) && parentKind ? <button type="button" onClick={() => go({ kind: parentKind === 'learning' ? 'LEARNING' : 'EXPERIMENT',
                id: parent.source_id, version: Number(parent.source_version) })}>回到复盘关联记录</button> : <p>{deletedRef(parent) ? '来源已删除' : '复盘关联记录已失效。'}</p>)}</>}
        {d.scenario && <p>使用场景 · {d.scenario}</p>}
        {project && (isRef(project) ? <p>关联项目 · {projectInfo?.available ? projectInfo.text : refLabel(project)}{' '}
            <button type="button" onClick={() => openSource(project)}>查看关联项目原文</button></p> : <p>关联项目已失效。</p>)}
        {!!d.source_refs?.length && <section aria-label="已关联来源"><h4>来源材料</h4><RefList entries={d.source_refs} open={openSource}/></section>}
        {!!d.evidence_refs?.length && <section aria-label="已关联证据"><h4>证据</h4><RefList entries={d.evidence_refs} open={openSource} evidence/></section>}
        {learning && <AbilityHistory row={row} open={openSource}/>}
        {current && !editing && (learning || experiment) && <div className="learning-buttons">
            <button type="button" className="secondary" disabled={!allowWrite} onClick={() => edit(learning ? 'editLearning' : 'editExperiment')}>{learning ? '编辑学习条目' : '编辑实验'}</button>
            {learning && <button type="button" disabled={!allowWrite} onClick={() => edit('ability')}>调整能力状态</button>}
            <button type="button" disabled={!allowWrite} onClick={() => edit('newReview')}>写复盘</button></div>}
        {!!d.related_records?.length && <section aria-label="关联记录"><h4>关联记录</h4><ul>{d.related_records.map(r =>
            <li key={r.id}><button type="button" onClick={() => go({ id: r.id, kind: r.kind })}>{r.title}</button>{' '}{kinds[r.kind]} · v{r.row_version}</li>)}</ul></section>}
        {!jobParagraph && proposalCards}
        {!!d.confirmed_tasks?.length && <section aria-label="复盘已确认任务"><h4>已确认任务</h4><ul>{d.confirmed_tasks.map(t =>
            <li key={t.id}>{t.title} · {taskStates[t.state] || t.state}{' '}
                <button type="button" onClick={() => showTask(t.id)}>查看已确认任务</button></li>)}</ul></section>}
        {taskId && <TaskDetail access={access} id={taskId} open={openSource}/>}
        {source && <Source key={refKey(source)} access={access} source={source} row={row} go={go} close={() => inspect(null)}/>}
        {!review && !editing && <details className="learning-history-disclosure"><summary>查看历史版本记录</summary><div className="learning-version"><label>历史版本号<input type="number" aria-label="历史版本号" min="1"
            step="1" value={history} onChange={e => setHistory(e.target.value)}/></label>
            <button type="button" disabled={locked || !pickedHistory || (current && Number(history) > row.row_version)} onClick={() =>
                go({ kind: d.kind, id: row.id, version: Number(history) })}>查看历史版本</button></div></details>}
        {!current && <button type="button" onClick={() => go({ kind: d.kind, id: row.id })}>返回当前版本</button>}
    </article>;
}
