import React, { useState } from 'react';
import { usePrivateRead } from './meetings';
import { EvidencePicker, Pager, type Access } from './learning-sources';
import { abilities, bases, isRef, origins, query, trialBases, types } from './learning-model';
import { coreWrites } from './read-only-view';
import type { Ability, Basis, Draft, LearningType, Listed, Mode, Page, Summary, Values } from './learning-model';

const captions: Record<Mode, [string, string]> = {
    newLearning: ['新建学习条目', '保存学习条目'], editLearning: ['编辑学习条目', '保存学习修改'],
    ability: ['调整能力状态', '保存能力变更'], newExperiment: ['新建实验', '保存实验'],
    editExperiment: ['编辑实验', '保存实验修改'], newReview: ['写复盘', '保存复盘'],
};
const requirements: Record<Ability, string> = {
    SEEN: '记录看过的材料。下调状态时请写明理由。',
    EXPLAINABLE: '请用自己的话说明理解。这个状态可以由本人说明。',
    PRACTICED: '需要可核验的练习、实测实验、任务或文档版本。',
    DELIVERABLE: '需要本人已完成的任务或本人发布的文档版本。',
    REUSABLE: '需要来自两个不同项目或场景的独立证据。同一原件只计一次。',
};
type TextProps = { label: string; value: string; change: (text: string) => void; rows?: number; max?: number; required?: boolean; url?: boolean };
function Field({ label, value, change, rows, max, required, url }: TextProps) {
    return <label>{label}{rows ? <textarea aria-label={label} rows={rows} maxLength={max} required={required}
        value={value} onChange={e => change(e.target.value)}/> : <input type="text" inputMode={url ? 'url' : 'text'} aria-label={label}
        autoComplete="off" maxLength={max} required={required} value={value} onChange={e => change(e.target.value)}/>}</label>;
}
function ProjectChoice({ access, value, change }: { access: Access; value: string; change: (id: string) => void }) {
    const { space, viewport, revision, onDenied } = access;
    const [cursor, page] = useState('');
    const projects = usePrivateRead<Page<Summary>>('/api/v1/projects' + query(space, cursor ? { cursor } : {}), viewport, revision, onDenied);
    const confirmed = projects.value?.items.every(r => r.workspace_id === space) ? projects.value : undefined;
    return <div><label>关联项目<select aria-label="关联项目" value={value} onChange={e => change(e.target.value)}>
        <option value="">暂不关联项目</option>
        {value && !confirmed?.items.some(r => r.id === value) && <option value={value}>已选项目</option>}
        {confirmed?.items.map(r => <option key={r.id} value={r.id}>{r.data.name}</option>)}</select></label>
        {projects.failure && <p role="status">{projects.failure}</p>}<Pager cursor={cursor} next={confirmed?.next_cursor} change={page}/></div>;
}
function LearningChoice({ access, value, change }: { access: Access; value: string; change: (id: string) => void }) {
    const { space, viewport, revision, onDenied } = access;
    const [cursor, page] = useState('');
    const items = usePrivateRead<Page<Listed>>('/api/v1/learning-items' + query(space, cursor ? { cursor } : {}), viewport, revision, onDenied);
    const confirmed = items.value?.items.every(r => r.workspace_id === space) ? items.value : undefined;
    return <div><label>关联学习条目<select aria-label="关联学习条目" value={value} onChange={e => change(e.target.value)}>
        <option value="">暂不关联学习条目</option>
        {value && !confirmed?.items.some(r => r.id === value) && <option value={value}>已选学习条目</option>}
        {confirmed?.items.map(r => <option key={r.id} value={r.id}>{r.data.title}</option>)}</select></label>
        {items.failure && <p role="status">{items.failure}</p>}<Pager cursor={cursor} next={confirmed?.next_cursor} change={page}/></div>;
}
export function LearningForm({ draft, patch, access, save, cancel, locked, conflict }: {
    draft: Draft; patch: (update: Partial<Values>) => void; access: Access; save: () => void; cancel: () => void; locked: boolean; conflict: boolean;
}) {
    const v = draft.values, mode = draft.mode;
    const learning = mode === 'newLearning' || mode === 'editLearning';
    const experiment = mode === 'newExperiment' || mode === 'editExperiment';
    const simplified = coreWrites && (learning || experiment);
    const [more, setMore] = useState(false);
    function text(label: string, key: 'title' | 'text' | 'link' | 'scenario' | 'reason' | 'hypothesis' | 'method' | 'outcome' |
        'worked' | 'effect' | 'deviation' | 'next', extra: Pick<TextProps, 'rows' | 'max' | 'required' | 'url'> = {}) {
        return <Field label={label} value={v[key]} change={s => patch({ [key]: s })} {...extra}/>;
    }
    const options = <>
            {learning && <>
                {mode === 'newLearning' && <label>学习类型<select aria-label="学习类型" value={v.learningType}
                    onChange={e => patch({ learningType: e.target.value as LearningType })}>{Object.entries(types).map(([id, label]) =>
                        <option key={id} value={id}>{label}</option>)}</select></label>}
                <label>内容来源<select aria-label="内容来源" value={v.origin} onChange={e => patch({ origin: e.target.value as Values['origin'] })}>
                    <option value="COURSE_SOURCE">{origins.COURSE_SOURCE} · 手工摘要</option>
                    <option value="PERSONAL_UNDERSTANDING">{origins.PERSONAL_UNDERSTANDING}</option></select></label>
                {v.origin === 'COURSE_SOURCE' && <>{text('课程链接', 'link', { max: 2000, url: true })}
                    <small>可选，链接仅作文字保存。请手工填写有权记录的摘要。</small></>}
                {mode === 'editLearning' && <EvidencePicker access={access} title="本段材料" selected={v.sectionRefs} change={sectionRefs => patch({ sectionRefs })}/>}
            </>}
            {experiment && <>
                <label>结果依据<select aria-label="结果依据" value={v.basis} onChange={e => patch({ basis: e.target.value as Basis })}>
                    {Object.entries(simplified ? trialBases : bases).map(([id, label]) => <option value={id} key={id}
                        disabled={simplified && (id === 'MEASURED' && !v.evidence.some(isRef) ||
                            id === 'NOT_MEASURED' && !!v.outcome.trim())}>{label}</option>)}</select></label>
                {simplified ? <small>附上可核验的证据后，可选择“有证据的实测”。</small> : v.basis === 'NOT_MEASURED' ? <p className="learning-muted">尚未测量，结果留空。</p> :
                    <>{text('实验结果', 'outcome', { rows: 3, max: 10000, required: true })}
                        <small>{v.basis === 'MEASURED' ? '请附上可回查的实测证据。' : '估计结果会保留“估计”标识。'}</small></>}
                <LearningChoice access={access} value={v.learning} change={learning => patch({ learning })}/>
            </>}
            {(learning || experiment) && <>
                {text('使用场景', 'scenario', { max: 240 })}
                <ProjectChoice access={access} value={v.project} change={project => patch({ project })}/>
                <EvidencePicker access={access} title="来源材料" selected={v.refs} change={refs => patch({ refs })}/>
            </>}
            {experiment && <EvidencePicker access={access} title="证据" selected={v.evidence}
                change={evidence => patch({ evidence, ...(simplified && v.basis === 'MEASURED' && !evidence.some(isRef)
                    ? { basis: v.outcome.trim() ? 'ESTIMATED' : 'NOT_MEASURED' } : {}) })}/>}
        </>;
    return <form aria-label={captions[mode][0]} autoComplete="off" onSubmit={e => { e.preventDefault(); save(); }}>
        <h3 tabIndex={-1}>{captions[mode][0]}</h3>
        <fieldset className="learning-fields" disabled={locked}>
            {learning && <>
                {text('学习标题', 'title', { max: 240, required: true })}
                {text(mode === 'newLearning' ? '内容正文' : '追加内容', 'text', { rows: 4, max: 10000 })}
            </>}
            {experiment && <>
                {text('实验标题', 'title', { max: 240, required: mode === 'editExperiment' })}
                {text('实验假设', 'hypothesis', { max: 4000, required: true, rows: 2 })}
                {text('实验方法', 'method', { max: 10000, required: true, rows: 3 })}
                {simplified && <Field label="实验结果" value={v.outcome} rows={3} max={10000}
                    change={outcome => patch({ outcome, basis: !outcome.trim() ? 'NOT_MEASURED' : v.basis === 'MEASURED' ? 'MEASURED' : 'ESTIMATED' })}/>}
            </>}
            {simplified ? <details className="knowledge-options" onToggle={e => setMore(e.currentTarget.open)}>
                <summary>更多选项</summary>{more && <div>{options}</div>}</details> : options}
            {mode === 'ability' && <>
                <label>目标能力状态<select aria-label="目标能力状态" value={v.ability} onChange={e => patch({ ability: e.target.value as Ability })}>
                    {Object.entries(abilities).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
                <p>{requirements[v.ability]}</p>{text('变更理由', 'reason', { required: true, rows: 3, max: 2000 })}
            </>}
            {mode === 'newReview' && <>
                {text('做了什么', 'worked', { rows: 3, max: 4000, required: true })}
                {text('实际效果', 'effect', { rows: 3, max: 4000, required: true })}
                {text('偏差原因', 'deviation', { rows: 2, max: 4000, required: true })}
                {text('下一步', 'next', { rows: 2, max: 4000, required: true })}
            </>}
            {(mode === 'newReview' || mode === 'ability') &&
                <EvidencePicker access={access} title="证据" selected={v.evidence} change={evidence => patch({ evidence })}/>}
            <div className="learning-buttons"><button className="primary" type="submit" disabled={locked || conflict}>{captions[mode][1]}</button>
                <button type="button" disabled={locked} onClick={cancel}>取消编辑</button></div>
        </fieldset>
    </form>;
}
