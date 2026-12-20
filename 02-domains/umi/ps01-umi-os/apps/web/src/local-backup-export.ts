import {DateTime} from 'luxon';
import type {ActionRecord} from '../../../packages/contracts/p02';
import type {DailyTodayOverview} from '../../../packages/contracts/task-waiting';
import {p03Labels, type P03Record} from '../../../packages/contracts/p03';
import {isPinnedNote, noteTitle, stateLabels, taskRepeat, taskRepeatLabel} from '../../../packages/contracts/task-state';
import {boardSpaceName, rawApi, type Note, type Space, type User} from './shared';
import type {Detail, Row} from './learning-model';

type Entry = {id: string; workspace_id: string};
type Meeting = Row<{title: string; markdown: string; goal: string; participants: string[]}>;
type DocumentEntry = Entry & {document_id: string; filename: string; version_no: number; size_bytes: number};
type Reminder = Entry & {enabled: boolean; source: {title: string}; due_at: string | null; completed_at: string | null};
type BackupSpace = {
    workspace: Space;
    projects: (ActionRecord & {current_next_step: string | null})[];
    tasks: ActionRecord[];
    notes: (Note & {pinned: boolean})[];
    specialties: P03Record[];
    learning_items: Row<Detail>[];
    experiments: Row<Detail>[];
    meetings: Meeting[];
    documents: DocumentEntry[];
    reminder_rules: Reminder[];
};
type Archive = {schema_version: 1; exported_at: string; timezone: string; workspaces: BackupSpace[]};
type Read = <T>(url: string) => Promise<T>;
type Page<T> = {items: T[]; next_cursor: string | null; total?: number};
const changed = () => Error('资料或访问权限已变化，请重新导出。');

async function pages<T extends {id: string}>(read: Read, path: string, params: Record<string,string>) {
    const query = new URLSearchParams(params);
    const entries: T[] = [], ids = new Set<string>(), cursors = new Set<string>();
    let total: number | undefined;
    for (;;) {
        const page = await read<Page<T>>(path + '?' + query);
        if (!Array.isArray(page.items) || (total !== undefined && total !== page.total)) throw changed();
        total = page.total;
        for (const item of page.items) {
            if (!item.id || ids.has(item.id)) throw changed();
            ids.add(item.id);
            entries.push(item);
        }
        if (page.next_cursor === null) break;
        if (!page.items.length || !page.next_cursor || cursors.has(page.next_cursor)) throw changed();
        cursors.add(page.next_cursor);
        query.set('cursor', page.next_cursor);
    }
    if (total !== undefined && total !== entries.length) throw changed();
    return entries;
}

async function details<T extends Row<{title: string}>>(read: Read, list: string, space: string) {
    const collection = '/api/v1/' + list;
    const route = list === 'meetings' ? '/api/v1/notes' : collection;
    const rows = await pages<Row<{title: string}>>(read, collection, {workspace_id: space});
    const result: T[] = [];
    for (let index = 0; index < rows.length; index += 3) {
        const batch = await Promise.all(rows.slice(index, index + 3).map(async row => {
            if (row.workspace_id !== space) throw changed();
            const detail = await read<T>(route + '/' + encodeURIComponent(row.id) + '?workspace_id=' + encodeURIComponent(space));
            if (detail.id !== row.id || detail.workspace_id !== space || detail.row_version !== row.row_version) throw changed();
            return detail;
        }));
        result.push(...batch);
    }
    return result;
}

function scopeIdentity(spaces: Space[]) {
    return JSON.stringify(spaces.map(s => [s.id,s.auth_epoch,s.role]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))));
}

export async function collectLocalArchive(user: User, current: () => boolean, progress: (text: string) => void): Promise<Archive> {
    const guard = () => {if (!current()) throw changed();};
    const read: Read = async <T>(url: string) => {
        guard();
        const result = await rawApi<{archive_actor: string | null; value: T}>(url, 'GET', undefined, undefined, {'X-MWB-Local-Archive':'1'}, guard);
        guard();
        if (result.archive_actor !== user.id) throw changed();
        return result.value;
    };
    const who = () => read<Pick<User,'id'>>('/api/v1/me');
    if ((await who()).id !== user.id) throw changed();
    const spaces = await read<Space[]>('/api/v1/workspaces');
    const board = await read<DailyTodayOverview>('/api/v1/daily-today');
    const nextSteps = new Map([...board.active_projects,...board.stagnant_projects].map(p => [p.id,p]));
    const rules = (await pages<Reminder>(read, '/api/v1/reminders/rule-page', {limit:'100'}))
        .filter(item => item.enabled && !item.completed_at);
    if (rules.some(item => !spaces.some(s => s.id === item.workspace_id))) throw changed();
    const workspaces: BackupSpace[] = [];
    for (const [index, workspace] of spaces.entries()) {
        const space = workspace.id, path = '/api/v1/';
        progress('正在读取' + boardSpaceName(workspace) + '（' + (index + 1) + '/' + spaces.length + '）');
        const active = {space, state:'active', sort:'created', limit:'50'};
        const [projects, tasks, notes] = await Promise.all([
            pages<ActionRecord>(read, path+'actions', {...active, kind:'PROJECT'}),
            pages<ActionRecord>(read, path+'actions', {...active, kind:'TASK'}),
            pages<Note>(read, path+'notes', {...active, filter:'all'}),
        ]);
        const specialties = workspace.type === 'GOVERNANCE' ? await pages<P03Record>(read, path+'specialties', {space, state:'active', limit:'50'}) : [];
        const {documents} = await read<{documents: DocumentEntry[]}>(path+'workspaces/'+encodeURIComponent(space)+'/documents');
        for (const rows of [projects, tasks, notes, specialties, documents]) {
            if (!Array.isArray(rows) || rows.some(row => row.workspace_id !== space)) throw changed();
        }
        workspaces.push({
            workspace, projects:projects.map(project => {
                const latest = nextSteps.get(project.id);
                if (!latest && project.data.status === 'ACTIVE') throw changed();
                if (latest && (latest.workspace_id !== space || latest.row_version !== project.row_version)) throw changed();
                return {...project, current_next_step:latest?.current_next_step ?? null};
            }), tasks, notes: notes.map(note => ({...note, pinned:isPinnedNote(note.title), title:noteTitle(note.title)})),
            specialties, documents, learning_items:await details<Row<Detail>>(read,'learning-items',space),
            experiments:await details<Row<Detail>>(read,'experiments',space), meetings:await details<Meeting>(read,'meetings',space),
            reminder_rules:rules.filter(item => item.workspace_id === space),
        });
    }
    const finalScopes = await read<Space[]>('/api/v1/workspaces');
    if (scopeIdentity(spaces) !== scopeIdentity(finalScopes) || (await who()).id !== user.id) throw changed();
    return {schema_version:1, exported_at:new Date().toISOString(), timezone:user.timezone, workspaces};
}

const line = (text: string) => text.replace(/[\r\n]+/g, ' ').trim();
function localTime(iso: string, zone: string) {
    const time = DateTime.fromISO(iso, {zone});
    return time.isValid ? time.toFormat('yyyy-MM-dd HH:mm') : iso;
}

export function archiveMarkdown(archive: Archive) {
    const lines = ['# 个人工作台归档', '', '导出时间　' + localTime(archive.exported_at, archive.timezone) + '（' + archive.timezone + '）', ''];
    function section(heading: string, count: number) {
        lines.push('### ' + heading + '（' + count + '）', '');
        if (!count) lines.push('暂无记录。', '');
    }
    function paragraph(value?: string | null) { if (value?.trim()) lines.push(value, ''); }
    function entry(title: string) { lines.push('#### ' + line(title), ''); }
    for (const s of archive.workspaces) {
        const name = boardSpaceName(s.workspace);
        lines.push('## ' + line(name === s.workspace.name ? name : name + ' · ' + s.workspace.name), '');
        section('项目与下一步', s.projects.length);
        for (const project of s.projects) {
            entry(project.title);
            paragraph(project.content);
            if (project.data.goal) paragraph('目标　' + project.data.goal);
            if (project.data.blocker) paragraph('待解决　' + project.data.blocker);
            if (project.current_next_step) paragraph('下一步　' + project.current_next_step);
            else if (project.data.status !== 'ACTIVE' && project.data.next_step_text) paragraph('项目登记的下一步　'+project.data.next_step_text);
        }
        const active = s.tasks.filter(t => t.data.state !== 'DONE' && t.data.state !== 'CANCELLED');
        const finished = s.tasks.filter(t => t.data.state === 'DONE' || t.data.state === 'CANCELLED');
        const groups: [string,ActionRecord[]][] = [['未完待办、等待与例行',active]];
        if (finished.length) groups.push(['已完成与已取消',finished]);
        for (const [label,tasks] of groups) {
            section(label,tasks.length);
            for (const t of tasks) {
                entry(t.title);
                const d = t.data;
                const due = d.due_at ? localTime(d.due_at,d.due_timezone || archive.timezone) : d.due_date;
                const follow = d.follow_up_at ? localTime(d.follow_up_at,d.follow_up_timezone || archive.timezone) : d.follow_up_date;
                const labels = [d.state && stateLabels[d.state], taskRepeatLabel(taskRepeat(d.device_context)),
                    due && '截止 ' + due, follow && '跟进 ' + follow, d.counterparty_label && (d.commitment_direction === 'I_PROMISED' ? '我答应 ' : '等待 ') + d.counterparty_label,
                    t.project?.title && '项目 ' + t.project.title];
                paragraph(labels.filter(Boolean).join(' · '));
                paragraph(t.content);
            }
        }
        for (const pinned of [true,false]) {
            const notes = s.notes.filter(n => n.pinned === pinned);
            section(pinned ? '置顶备忘' : '普通备忘', notes.length);
            for (const note of notes) {entry(note.title); paragraph(note.content);}
        }
        section('课程与学习笔记', s.learning_items.length);
        for (const item of s.learning_items) {
            entry(item.data.title);
            if (item.data.scenario) paragraph('应用场景　' + item.data.scenario);
            for (const part of item.data.sections || []) {if (part.available !== false) {paragraph(part.text); paragraph(part.link);}}
        }
        section('AI 实验记录', s.experiments.length);
        for (const {data} of s.experiments) {
            entry(data.title);
            for (const [label,value] of [['假设',data.hypothesis],['方法',data.method],['结果',data.outcome]]) {
                if (value) paragraph(label + '　' + value);
            }
            for (const part of data.sections || []) if (part.available !== false) paragraph(part.text);
        }
        section('会议纪要',s.meetings.length);
        for (const {data} of s.meetings) {entry(data.title);if (data.goal) paragraph('会议目标　'+data.goal);paragraph(data.markdown);}
        section('文档清单',s.documents.length);
        for (const d of s.documents) lines.push('- ' + line(d.filename) + ' · v' + d.version_no + ' · ' + d.size_bytes + ' 字节');
        if (s.documents.length) lines.push('');
        if (s.workspace.type === 'GOVERNANCE' && s.specialties.length) {
            section('专业事项',s.specialties.length);
            for (const item of s.specialties) {
                entry((p03Labels[item.record_kind] || item.record_kind) + ' · ' + item.title);
                paragraph(item.content);
            }
        }
        section('已启用的提醒',s.reminder_rules.length);
        for (const r of s.reminder_rules) lines.push('- ' + line(r.source.title) + (r.due_at ? ' · '+localTime(r.due_at,archive.timezone) : ''));
        if (s.reminder_rules.length) lines.push('');
    }
    return lines.join('\n').trimEnd() + '\n';
}

export function downloadArchive(archive: Archive, format: 'md' | 'json') {
    const markdown = format === 'md';
    const content = markdown ? archiveMarkdown(archive) : JSON.stringify(archive, null, 2) + '\n';
    const url = URL.createObjectURL(new Blob([content], {type:(markdown?'text/markdown':'application/json')+';charset=utf-8'}));
    const anchor = document.createElement('a');
    try {
        anchor.href = url;
        anchor.download = 'monad-workbench-' + DateTime.fromISO(archive.exported_at,{zone:archive.timezone}).toISODate() + '.' + format;
        document.body.appendChild(anchor);
        anchor.click();
    } finally {
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
}
