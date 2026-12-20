import fs from 'node:fs';

export type SignInStage =
    'request_received' | 'route_enter' | 'admission_begin' | 'account_lookup' |
    'better_auth' | 'auth_body' | 'result_validate' | 'audit_write' |
    'cookie_extract' | 'admission_close' | 'reply_build' | 'response_sent';

const allowedCodes = new Set([
    'INTERNAL_ERROR', 'INTERNAL_SERVER_ERROR', 'LOGIN_RESULT_INVALID', 'UNAUTHENTICATED',
    'INVALID_EMAIL_OR_PASSWORD', 'FAILED_TO_CREATE_SESSION', 'INVALID_PASSWORD', 'INVALID_EMAIL',
    'USER_NOT_FOUND', 'ACCOUNT_NOT_FOUND', 'EMAIL_NOT_VERIFIED', 'SESSION_TOKEN_QUERY_REJECTED',
    'CSRF_REJECTED', 'ORIGIN_REJECTED', 'RATE_LIMITED', 'INVALID_REQUEST',
    'STORAGE_ENTRY_LIMIT', 'STORAGE_DEPTH_LIMIT', 'STORAGE_IO_ERROR', 'STORAGE_OWNER_OR_MODE',
    'STORAGE_CAPACITY_INSUFFICIENT', 'TOTAL_STORAGE_BUDGET', 'PG_PHYSICAL_CAPACITY_BOUNDARY_NOT_ESTABLISHED',
    'PG_WRITE_RECOVERY_REQUIRED', 'PG_CAPACITY_LOCK_TIMEOUT', 'PG_ADMISSION_QUEUE_TIMEOUT',
    'PG_ADMISSION_REQUIRED', 'PG_ADMISSION_TARGET_REFUSED', 'PG_CONNECTION_WITHOUT_ADMISSION',
    'PG_LEASE_OUTCOME_UNKNOWN', 'PG_LEASE_OBSERVATION_BOUND', 'PG_LEASE_CLIENT_BUSY',
    'PG_FENCE_OPERATION', 'PG_FENCE_ID_CHANGED', 'PG_INPUT_CLOSE_UNKNOWN', 'PG_ROLLBACK_UNCONFIRMED',
    'PG_SESSION_LOST_BEFORE_ROLLBACK', 'COMMIT_OUTCOME_UNKNOWN', 'PG_HELPER_EXIT',
    'PG_HELPER_PROTOCOL', 'READ_ONLY_CONTEXT_CANNOT_WRITE', 'STORAGE_COVERAGE_GAP',
    'PG_ADMISSION_NOT_CONFIRMED', 'PG_ADMISSION_OUTCOME_UNKNOWN', 'PG_ADMISSION_PROCESS_EXITED',
    'PG_ADMISSION_LOST', 'PG_ADMISSION_QUEUE_FULL', 'PG_ADMISSION_REFUSED', 'PG_ADMISSION_STOPPING',
    'PG_CAPACITY_NOT_CONFIRMED', 'PG_BRIDGE_STEP_FAILED', 'PG_CLOSE_UNCONFIRMED',
    'PG_NATIVE_PROTOCOL_UNKNOWN', 'PG_LEASE_EXIT_UNCONFIRMED', 'PG_WRITER_BUSY',
    'PG_EXPLICIT_TRANSACTION_REQUIRED', 'PG_CLIENT_CONTEXT_OR_CONCURRENCY', 'PG_WRITE_ADMISSION_REQUIRED',
    'PG_DURABILITY_REFUSED', 'PG_CONTROL_TOOL_REFUSED', 'PG_SYSTEM_ID_CHANGED',
    'STORAGE_ROOT_CHANGED', 'STORAGE_OBJECT_ESCAPE', 'STORAGE_RUNTIME_UID', 'STORAGE_MANIFEST_CONTRACT',
    'STORAGE_FILE_LIMIT', 'STORAGE_FILE_PROTECTION', 'CAPACITY_LOCK_CHANGED',
    'ERR_INVALID_URL', 'ERR_INVALID_ARG_TYPE', 'ERR_STREAM_DESTROYED', 'ECONNRESET',
    'ECONNREFUSED', 'EPIPE', 'EACCES', 'ENOENT', 'EAGAIN', 'ENOSPC', 'ETIMEDOUT',
    '25006', '23505', '23503', '23502', '23514', '42501', '42P01', '42703', '42883',
    '08003', '08006', '57P01', '57014', '40001', '40P01', '53300', 'XX000'
]);
const allowedNames = new Set([
    'Error', 'TypeError', 'SyntaxError', 'RangeError', 'APIError', 'AppError',
    'DrizzleQueryError', 'DatabaseError', 'AggregateError', 'AbortError'
]);
export const knownCode = (value: unknown) => typeof value === 'string' && allowedCodes.has(value) ? value : null;

function safeErrors(error: unknown) {
    const result = [];
    const seen = new Set<unknown>();
    for (let value = error; value && typeof value === 'object' && result.length < 3 && !seen.has(value);
        value = Object.getOwnPropertyDescriptor(value, 'cause')?.value) {
        seen.add(value);
        const item = value as {name?: unknown; code?: unknown; message?: unknown; body?: {code?: unknown}; stack?: unknown};
        const name = typeof item.name === 'string' && allowedNames.has(item.name) ? item.name : 'UNKNOWN';
        const code = knownCode(item.code) ?? knownCode(item.body?.code) ?? knownCode(item.message);
        const stack = typeof item.stack === 'string' ? item.stack.split('\n').slice(1, 10) : [];
        const area = stack.some(line => /^\s+at .*?\bcreateSession\b/.test(line)) ? 'session_create'
            : stack.some(line => /^\s+at .*?\b(?:verifyPassword|hashPassword)\b/.test(line)) ? 'password_verify' : null;
        const signature = item.message === 'response.headers.getSetCookie is not a function' ? 'GET_SET_COOKIE_UNAVAILABLE' : null;
        result.push({name, code, area, signature});
    }
    return result;
}

export type SignInCapture = {
    mark(stage: SignInStage): void;
    response(stage: 'auth_body' | 'response_sent', status: number, rawErrorBody?: string): void;
    error(source: 'fastify' | 'better_auth' | 'route', error: unknown): void;
};

export function createSignInDiagnostic(fdText: string | undefined, arm: string | undefined) {
    let claimed = false;
    const fd = fdText && /^\d{1,4}$/.test(fdText) ? Number(fdText) : -1;
    return (requestId: string): SignInCapture | undefined => {
        if (claimed || fd < 3 || !arm || !/^[a-zA-Z0-9_-]{1,80}$/.test(requestId)) return;
        try {
            const flag=fs.lstatSync(arm);
            if (!flag.isFile() || flag.size<13 || flag.size>15 || (flag.mode & 0o077)!==0) return;
            const expires=fs.readFileSync(arm,'utf8').trim();
            if (!/^\d{13}$/.test(expires) || Number(expires)<=Date.now()) return;
            const target = fs.fstatSync(fd);
            if (!target.isFile() || target.size !== 0 || (target.mode & 0o077) !== 0) return;
        } catch { return; }
        claimed = true;
        let stage: SignInStage = 'request_received';
        let sequence = 0;
        let bytes = 0;
        const append = (event: string, fields: object = {}) => {
            if (sequence >= 24 || bytes >= 16384) return;
            try {
                const line = JSON.stringify({event, at: new Date().toISOString(), request_id: requestId,
                    method: 'POST', route: '/api/auth/sign-in/email', sequence: sequence + 1, stage, ...fields}) + '\n';
                const length = Buffer.byteLength(line);
                if (bytes + length > 16384) return;
                sequence++;
                bytes += length;
                fs.writeSync(fd, line);
            } catch { /* An unavailable diagnostic sink never affects sign-in. */ }
        };
        return {
            mark(next) { stage = next; append('stage'); },
            response(next, status, rawErrorBody) {
                stage = next;
                let code = null;
                try {
                    if (status >= 400 && rawErrorBody && rawErrorBody.length <= 2048) {
                        const parsed = JSON.parse(rawErrorBody);
                        code = knownCode(parsed?.code) ?? knownCode(parsed?.error);
                    }
                } catch { /* The application still owns the original response. */ }
                append('response', {status, code});
            },
            error(source, error) {
                try { append('error', {source, errors: safeErrors(error)}); }
                catch { /* Accessors or stacks must never interfere with the request. */ }
            }
        };
    };
}

