import {constants, closeSync, fstatSync, lstatSync, openSync, readFileSync} from 'node:fs';
import {createHash, timingSafeEqual} from 'node:crypto';
import type pg from 'pg';
import {pgReadOnly} from './pg-admission';

// This OS-owned directory is outside PGDATA, the object store and the backup.
// Only an operator can replace a control file. The API has no writer for it.
const root = '/etc/mwb-recovery';
const hex = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
type FileResult = {kind:'missing'|'invalid'} | {kind:'valid'; data:Record<string, unknown>};
function readControl(name:'target'|'status'|'maintenance'|'approval'|`audit-${string}`): FileResult {
    if (process.platform !== 'linux') return {kind:'missing'};
    let fd: number | undefined;
    try {
        const dir = lstatSync(root);
        if (!dir.isDirectory() || dir.uid !== 0 || (dir.mode & 0o022)) return {kind:'invalid'};
        fd = openSync(root+'/'+name+'.json', constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const file = fstatSync(fd);
        if (!file.isFile() || file.nlink !== 1 || file.uid !== 0 || (file.mode & (name.startsWith('audit-') ? 0o222 : 0o022)) || file.size < 2 || file.size > 4096)
            return {kind:'invalid'};
        const data: unknown = JSON.parse(readFileSync(fd, 'utf8'));
        if (data === null || typeof data !== 'object' || Array.isArray(data)) return {kind:'invalid'};
        return {kind:'valid', data:data as Record<string, unknown>};
    } catch (error) {
        return {kind:(error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'invalid'};
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}
function time(value: unknown) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(value)) return NaN;
    const stamp = Date.parse(value);
    return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,19) === value.slice(0,19) ? stamp : NaN;
}
export function maintenanceSession(cookies: string | undefined, instance: string, restored:boolean) {
    const tokens = (cookies ?? '').split(';').map(part=>part.trim()).filter(part=>part.startsWith('__Host-mwb_maintenance='));
    if (tokens.length !== 1) return false;
    const value = tokens[0].slice('__Host-mwb_maintenance='.length);
    if (!hex.test(value)) return false;
    const record = readControl('maintenance');
    if (record.kind !== 'valid') return false;
    if (restored) {
        const target=readControl('target');
        if (target.kind !== 'valid' || target.data.instance_id !== instance || typeof target.data.restore_id !== 'string'
            || !uuid.test(target.data.restore_id) || record.data.restore_id !== target.data.restore_id) return false;
    } else if (record.data.restore_id !== undefined) return false;
    const {instance_id, expires_at, token_sha256} = record.data;
    return instance_id === instance && time(expires_at) > Date.now() && typeof token_sha256 === 'string' && hex.test(token_sha256)
        && timingSafeEqual(createHash('sha256').update(value).digest(), Buffer.from(token_sha256,'hex'));
}
export function backupFreshness(instance: string) {
    const file = readControl('status');
    return backupAge(file.kind === 'valid' && file.data.instance_id === instance ? file.data.last_backup_at : null, Date.now());
}
export function backupAge(lastBackup:unknown, now:number) {
    const at = time(lastBackup), age = now - at;
    if (!Number.isFinite(age) || age < 0) return {last_backup_at:null, backup_state:'UNKNOWN' as const};
    return {last_backup_at:new Date(at).toISOString(), backup_state:age > 65*60_000 ? 'STALE' as const : 'FRESH' as const};
}
async function markerRelation(pool: pg.Pool) {
    const result = await pgReadOnly(()=>pool.query(`SELECT c.relkind, (
        pg_has_role(current_user,c.relowner,'MEMBER') OR has_schema_privilege(current_user,n.oid,'CREATE')
        OR has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')
    ) AS mutable FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname='mwb_restore_target'`));
    return result.rows[0] as {relkind:string; mutable:boolean} | undefined;
}
export async function isRecoveryTarget(pool: pg.Pool) {
    return readControl('target').kind !== 'missing' || Boolean(await markerRelation(pool));
}
/** Called prior to the worker's first mutation and on every subsequent beat. */
export async function assertWorkerMayConsume(pool: pg.Pool) {
    if (await isRecoveryTarget(pool)) throw Error('RESTORE_DISPATCH_DISABLED');
}
export type RecoveryApproval = {decision:'ALLOW_LOCAL_READS'|'ALLOW_LOCAL_BUSINESS'; approvedAt:number; id:string};
export class RecoveryTarget {
    private constructor(private readonly pool:pg.Pool, private readonly instance:string, private identified:boolean) {}
    static async open(pool:pg.Pool, instance:string) {
        return new RecoveryTarget(pool, instance, await isRecoveryTarget(pool));
    }
    active() {
        // Latch even a damaged marker. Removing OS state cannot reopen this process.
        if (!this.identified && readControl('target').kind !== 'missing') this.identified = true;
        return this.identified;
    }
    async approval(): Promise<RecoveryApproval | null> {
        const target = readControl('target'), approval = readControl('approval');
        if (target.kind !== 'valid' || approval.kind !== 'valid') return null;
        const restore = target.data.restore_id, a = approval.data, stamp = time(a.approved_at);
        if (target.data.instance_id !== this.instance || typeof restore !== 'string' || !uuid.test(restore)
            || a.instance_id !== this.instance || a.restore_id !== restore
            || (a.decision !== 'ALLOW_LOCAL_READS' && a.decision !== 'ALLOW_LOCAL_BUSINESS')
            || typeof a.approval_id !== 'string' || !uuid.test(a.approval_id)
            || typeof a.approved_by !== 'string' || !a.approved_by.trim() || a.approved_by.length > 96
            || typeof a.receipt_sha256 !== 'string' || !hex.test(a.receipt_sha256) || !Number.isFinite(stamp) || stamp > Date.now()) return null;
        const audit = readControl(`audit-${a.approval_id}`);
        if (audit.kind !== 'valid' || ['instance_id','restore_id','receipt_sha256','decision','approved_by','approved_at','approval_id']
            .some(key=>audit.data[key] !== a[key])) return null;
        try {
            const relation = await markerRelation(this.pool);
            if (relation?.relkind !== 'r' || relation.mutable) return null;
            const result = await pgReadOnly(()=>this.pool.query('SELECT singleton,instance_id,restore_id,receipt_sha256,reconciled_at FROM public.mwb_restore_target LIMIT 2'));
            const row = result.rows[0];
            if (result.rowCount !== 1 || row.singleton !== true || row.instance_id !== this.instance || row.restore_id !== restore
                || row.receipt_sha256 !== a.receipt_sha256 || !(row.reconciled_at instanceof Date) || row.reconciled_at.getTime() > stamp) return null;
            return {decision:a.decision, approvedAt:stamp, id:a.approval_id};
        } catch {
            return null;
        }
    }
}
