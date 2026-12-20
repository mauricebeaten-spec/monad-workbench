import fs from 'node:fs';
import path from 'node:path';
import {dailyWriteAction} from '../contracts/daily-writes.mjs';

// Same per-file byte ceiling as the existing request diagnostics.
const maxBytes = 1048576;
const paths = new Map([
    ['triage-today-input', '/api/v1/daily-today/ai-triage'],
    ['triage-today-voice', '/api/v1/daily-today/ai-voice-triage'],
    ['create-ai-draft', '/api/v1/ai/jobs'],
    ['edit-ai-draft', '/api/v1/ai/proposals/:id'],
    ['confirm-ai-draft', '/api/v1/ai/proposals/:id/confirm'],
    ['propose-document-draft', '/api/v1/workspaces/:space/documents/:id/draft'],
    ['confirm-document-draft', '/api/v1/workspaces/:space/documents/:id/draft/confirm'],
]);
const entries = new Set(['KNOWLEDGE_QA', 'TASK_EXTRACT', 'MEETING_SUMMARY', 'TODAY_AI_TRIAGE', 'TODAY_VOICE_ASR', 'TODAY_VOICE_TRIAGE']);
const details = new WeakMap();
const currentSegment = new Map();
let warned = false;

export function aiRequestPath(method, url) {
    return paths.get(dailyWriteAction(method, (url || '').split('?', 1)[0]));
}

export function noteAiRequest(request, update) {
    details.set(request, {...details.get(request), ...update});
}

export function aiRequestDetails(request) {
    return details.get(request);
}

function openLog(file) {
    const fd = fs.openSync(file,
        fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT |
        fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600);
    try {
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1 ||
            (process.platform === 'linux' && (info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600))) {
            throw Error('AI_REQUEST_LOG_UNAVAILABLE');
        }
        return {fd, size: info.size};
    } catch (error) {
        fs.closeSync(fd);
        throw error;
    }
}

function segment(runtime) {
    if (!currentSegment.has(runtime)) {
        let newest = 0;
        for (const name of fs.readdirSync(runtime)) {
            const numbered = /^ai-requests-([1-9][0-9]{0,8})\.jsonl$/.exec(name);
            if (numbered) newest = Math.max(newest, Number(numbered[1]));
        }
        currentSegment.set(runtime, newest);
    }
    return currentSegment.get(runtime);
}

function openSegment(runtime, number) {
    return openLog(path.join(runtime, number === 0 ? 'ai-requests.jsonl' : 'ai-requests-' + number + '.jsonl'));
}

// The stateless triage route appends metadata to existing files. Establish cold-start
// files before accepting traffic, without replacing an existing quota or audit row.
export function prepareTriageAudit(runtime, qwen) {
    const log = openSegment(runtime, segment(runtime));
    fs.closeSync(log.fd);
    if (!qwen) return;
    fs.closeSync(openLog(path.join(runtime, 'qwen-outbound-events.jsonl')).fd);
    const quota = path.join(runtime, 'qwen-daily-usage.json');
    if (fs.existsSync(quota)) return;
    const lock = fs.openSync(quota + '.lock', 'wx', 0o600);
    try {
        if (fs.existsSync(quota)) return;
        const fd = fs.openSync(quota + '.next', 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify({day:'1970-01-01',used:0}));
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        fs.renameSync(quota + '.next', quota);
    } finally { fs.closeSync(lock); fs.unlinkSync(quota + '.lock'); }
}

export function logAiRequest(runtime, method, url, status, resultCode, metadata = {}) {
    const route = aiRequestPath(method, url);
    if (!route) return;
    try {
        if (typeof runtime !== 'string' || !path.isAbsolute(runtime)) throw Error('AI_REQUEST_LOG_UNAVAILABLE');
        if (fs.realpathSync(runtime) !== runtime && process.platform === 'linux') throw Error('AI_REQUEST_LOG_UNAVAILABLE');
        const time = new Date().toISOString();
        const entry = entries.has(metadata.entry) ? metadata.entry : null;
        const characters = Number.isInteger(metadata.characters) && metadata.characters >= 0 && metadata.characters <= 6000
            ? metadata.characters : 0;
        // resultCode is a public API result code, never error.message or a request field.
        const result_code = typeof resultCode === 'string' && /^[A-Z][A-Z_0-9]{0,63}$/.test(resultCode)
            ? resultCode : 'UNOBSERVED';
        const row = Buffer.from(JSON.stringify({time, path: route, status, result_code, entry, characters}) + '\n');
        const number = segment(runtime);
        let log = openSegment(runtime, number);
        if (log.size + row.length > maxBytes) {
            if (route === '/api/v1/daily-today/ai-triage' || route === '/api/v1/daily-today/ai-voice-triage') {
                // Journal the same metadata at the segment boundary without adding a storage-tree entry.
                fs.closeSync(log.fd);
                console.info(row.toString('utf8').trimEnd());
                return;
            }
            // Keep the completed segment in place for readers of the runtime tree.
            fs.closeSync(log.fd);
            log = openSegment(runtime, number + 1);
            currentSegment.set(runtime, number + 1);
        }
        try {
            if (log.size + row.length > maxBytes || fs.writeSync(log.fd, row) !== row.length) {
                throw Error('AI_REQUEST_LOG_UNAVAILABLE');
            }
        } finally {
            fs.closeSync(log.fd);
        }
    } catch {
        if (!warned) {
            warned = true;
            console.error('AI_REQUEST_LOG_UNAVAILABLE');
        }
    }
}
