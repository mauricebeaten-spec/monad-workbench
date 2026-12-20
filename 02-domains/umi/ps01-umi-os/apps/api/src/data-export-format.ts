import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { AppError } from '../../../packages/domain/security.ts';

export type Format = 'JSON' | 'MARKDOWN' | 'CSV' | 'ICS';
export type Sensitivity = 'S0' | 'S1' | 'S2' | 'S3';
export type Scope = { workspace_ids: string[]; formats: Format[]; include_attachments: boolean; confirmed: true };
export type Item = {
    workspace_id: string; id: string; kind: string; version: number; sensitivity: Sensitivity;
    title?: string; content?: string; data?: Record<string, unknown>;
};
export type Entry = { path: string; bytes: Buffer; sensitivity: Sensitivity };
export const archiveLimit = 64 * 1024 * 1024;
export const tooLarge = () => new AppError(413, 'EXPORT_TOO_LARGE');
export const maximumSensitivity = (levels: Sensitivity[]): Sensitivity =>
    levels.reduce((highest, level) => level > highest ? level : highest, 'S0');
const magic = Buffer.from('MWBEXP1\n', 'ascii');
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const csvCell = (value: unknown) => {
    const text = String(value ?? '');
    const safe = /^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(text) || /^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
};
const safeMarkdown = (text: string) => text.replace(/([\\\x60*_{}\[\]()#!|>~])/g, '\\$1').replace(/</g, '&lt;');
function markdownValue(value: unknown, indent = ''): string {
    if (value === null || value === undefined) return '—';
    if (typeof value !== 'object') return safeMarkdown(String(value)).replace(/\r\n?|\n/g, '\n' + indent);
    const entries = Array.isArray(value) ? value.map(x => ['', x] as const) : Object.entries(value);
    return entries.map(([key, item]) => '\n' + indent + '- ' + (key ? safeMarkdown(key) + ' · ' : '') +
        markdownValue(item, indent + '  ')).join('');
}
const icsText = (text: string) => text.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[,;]/g, char => '\\' + char).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
function icsLine(line: string) {
    let result = '', width = 0;
    for (const char of line) {
        const bytes = Buffer.byteLength(char);
        if (width + bytes > 75) { result += '\r\n '; width = 1; }
        result += char; width += bytes;
    }
    return result + '\r\n';
}
const icsInstant = (time: string) => new Date(time).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
function calendar(items: Item[], createdAt: string) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Monad Workbench//Authorized export//ZH', 'CALSCALE:GREGORIAN'];
    for (const item of items) {
        const d = item.data;
        if (item.kind !== 'EVENT_OCCURRENCE' || !d || d.status !== 'SCHEDULED' || d.retired_generation) continue;
        const allDay = d.is_all_day === true;
        const start = typeof d.start_at === 'string' ? d.start_at : null;
        const end = typeof d.end_at === 'string' ? d.end_at : null;
        if (allDay ? !(d.start_date && d.end_date) : !start) continue;
        lines.push('BEGIN:VEVENT', 'UID:' + item.id + '@monad-workbench', 'DTSTAMP:' + icsInstant(createdAt),
            'SEQUENCE:' + item.version, 'SUMMARY:' + icsText(item.title ?? ''));
        if (allDay) lines.push('DTSTART;VALUE=DATE:' + String(d.start_date).replace(/-/g, ''),
            'DTEND;VALUE=DATE:' + String(d.end_date).replace(/-/g, ''));
        else {
            lines.push('DTSTART:' + icsInstant(start!));
            if (end) lines.push('DTEND:' + icsInstant(end));
        }
        if (d.location_text) lines.push('LOCATION:' + icsText(String(d.location_text)));
        if (item.content) lines.push('DESCRIPTION:' + icsText(item.content));
        lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.map(icsLine).join('');
}

// Only service-generated ASCII paths enter the archive. Every member is a regular file.
function header(path: string, size: number, timestamp: number) {
    if (!/^[a-zA-Z0-9/_.-]{1,99}$/.test(path) || path.startsWith('/') || path.split('/').some(p => !p || p==='.' || p==='..'))
        throw new Error('INVALID_EXPORT_MEMBER');
    const block = Buffer.alloc(512);
    const octal = (n: number, position: number, length: number) =>
        block.write(n.toString(8).padStart(length - 1, '0') + '\0', position, length, 'ascii');
    block.write(path, 0, 'ascii'); octal(0o600, 100, 8); octal(0, 108, 8); octal(0, 116, 8);
    octal(size, 124, 12); octal(timestamp, 136, 12);
    block.fill(0x20,148,156); block.write('0',156); block.write('ustar\0',257,6,'ascii'); block.write('00',263);
    block.write(block.reduce((sum, byte) => sum + byte,0).toString(8).padStart(6,'0') + '\0 ',148,8,'ascii');
    return block;
}
export function encryptedArchive(options: {
    id: string; scope: Scope; items: Item[]; originals: Entry[]; skipped: number;
    key: Buffer; salt: Buffer; created_at: string;
}) {
    const {scope, items, originals, key, salt, created_at} = options;
    const sensitivity = maximumSensitivity(items.map(i => i.sensitivity));
    const files = [...originals];
    let used = 1024;
    const account = (length: number) => {
        used += 512 + Math.ceil(length / 512) * 512;
        if (used > archiveLimit) throw tooLarge();
    };
    for (const file of files) account(file.bytes.length);
    const add = (path: string, chunks: Iterable<string>, level: Sensitivity) => {
        const buffers = [];
        let length = 0;
        for (const chunk of chunks) {
            length += Buffer.byteLength(chunk);
            if (length + used > archiveLimit) throw tooLarge();
            buffers.push(Buffer.from(chunk));
        }
        account(length);
        files.push({path, bytes: Buffer.concat(buffers, length), sensitivity: level});
    };
    function* json() {
        yield '{"records":[';
        for (const [i, item] of items.entries()) { if (i) yield ','; yield JSON.stringify(item); }
        yield ']}\n';
    }
    function* markdown() {
        yield '# 工作台资料导出\n\n';
        for (const item of items) {
            yield '## ' + safeMarkdown(item.title ?? '已批准的受控引用') + '\n\n' +
                [item.kind, item.workspace_id, item.id, '版本 ' + item.version, item.sensitivity].join(' · ') + '\n\n';
            if (item.content) yield safeMarkdown(item.content) + '\n\n';
            if (item.data) yield markdownValue(item.data) + '\n\n';
        }
    }
    function* csv() {
        yield 'kind,workspace_id,id,version,sensitivity,title,content,data_json\r\n';
        for (const item of items) yield [item.kind,item.workspace_id,item.id,item.version,item.sensitivity,item.title,
            item.content,item.data ? JSON.stringify(item.data) : ''].map(csvCell).join(',') + '\r\n';
    }
    try {
        if (scope.formats.includes('JSON')) add('records.json',json(),sensitivity);
        if (scope.formats.includes('MARKDOWN')) add('records.md',markdown(),sensitivity);
        if (scope.formats.includes('CSV')) add('records.csv',csv(),sensitivity);
        if (scope.formats.includes('ICS')) {
            const events=items.filter(item => item.kind === 'EVENT_OCCURRENCE' && item.data?.status === 'SCHEDULED' && !item.data?.retired_generation);
            add('calendar.ics',[calendar(events,created_at)],maximumSensitivity(events.map(i=>i.sensitivity)));
        }
        const manifest = { schema:'mwb.export.v1', export_id:options.id, created_at, workspace_ids:scope.workspace_ids,
            formats:scope.formats, include_attachments:scope.include_attachments, sensitivity, items:items.length,
            records:items.map(({workspace_id,id,kind,version,sensitivity})=>({workspace_id,id,kind,version,sensitivity})),
            skipped:Array.from({length:options.skipped},()=>({reason:'SOURCE_CHANGED_OR_UNAVAILABLE'})),
            files:files.map(f=>({path:f.path,sha256:sha(f.bytes),size:f.bytes.length,sensitivity:f.sensitivity})) };
        add('manifest.json',[JSON.stringify(manifest)],sensitivity);
        const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
        cipher.setAAD(magic);
        const ciphertext: Buffer[] = [];
        const timestamp=Math.floor(Date.parse(created_at)/1000), zero=Buffer.alloc(1024);
        for(const file of files) {
            ciphertext.push(cipher.update(header(file.path,file.bytes.length,timestamp)),cipher.update(file.bytes));
            const padding=(512-file.bytes.length%512)%512;
            if(padding) ciphertext.push(cipher.update(zero.subarray(0,padding)));
        }
        ciphertext.push(cipher.update(zero),cipher.final());
        return Buffer.concat([magic,salt,iv,cipher.getAuthTag(),...ciphertext], used+52);
    } finally {
        for(const f of files.slice(originals.length)) f.bytes.fill(0);
    }
}
