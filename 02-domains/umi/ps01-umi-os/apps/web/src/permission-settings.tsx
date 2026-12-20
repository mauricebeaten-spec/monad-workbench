import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, Modal, type Space } from './shared';
import { activeSync } from './offline-runtime';
import type { PendingOperation } from './offline-store';
import { dailyMode, readOnlyView } from './read-only-view';
import './permission-settings.css';

export type PermissionGroup = '空间共享' | '成员设备' | '权限审计';
type Review = { object_id: string; object_kind: string; original_responsible_user_id: string; fallback_owner_id: string; status: string };
type Member = { user_id: string; role: string; status: string; display_name: string; email_hint: string; auth_epoch: number; responsibility_reviews?: Review[] };
type Device = { id: string; user_id: string; platform: string; status: string; base_version: number; offline_cleanup: string | null };
type Audit = { id: string; created_at: string; actor_id: string; target_user_id: string | null; target_device_id: string | null; action: string };
type Confirmation = { kind: 'member'; member: Member } | { kind: 'device'; device: Device } | { kind: 'leave' };
type Failure = { state: 'forbidden' | 'conflict' | 'offline' | 'error'; text: string };
type Props = {
    section: PermissionGroup; spaces: Space[]; actor: string; timezone: string; profileDirty: boolean;
    setBusy: (value: boolean) => void; changed: (action: 'joined' | 'left') => Promise<void>;
};
const auditActions: Record<string, string> = {
    INVITE_CREATED: '已生成邀请', INVITE_ACCEPTED: '已加入空间', MEMBERSHIP_REVOKED: '已移除成员',
    MEMBERSHIP_LEFT: '成员已退出', DEVICE_REVOKED: '已撤销设备',
};
const responsibilityKinds:Record<string,string> = { EVENT_OCCURRENCE:'日程', FINANCE_ITEM:'财务事项' };
const tabIds: Record<PermissionGroup, string> = { 空间共享: 'space-sharing', 成员设备: 'member-devices', 权限审计: 'permission-audit' };
const tail = (id: string) => '尾码 ' + id.slice(-6);
const platformName = (platform: string) => platform === 'ANDROID' ? 'Android' : platform === 'WEB' ? '浏览器' : '设备';
const connected = () => navigator.onLine && !activeSync?.transportUnavailable;
const offlineText = '当前离线。重新联网并核验权限后，才能读取或更改授权。';
function issue(error: unknown): Failure {
    if (!connected() || error instanceof TypeError) return { state: 'offline', text: offlineText };
    if (error instanceof ApiError) {
        if (error.message === 'INVITE_INVALID') return { state: 'error', text: '邀请无效、已使用或已过期。请核对协作空间及邀请码。' };
        if (error.message === 'CSRF_REJECTED' || error.message === 'ORIGIN_REJECTED') return { state: 'error', text: '会话校验已失效，请重新打开当前工作台。' };
        if ([401, 403, 404].includes(error.status)) return { state: 'forbidden', text: '当前账户无权访问，或相应授权已经失效。' };
        if (error.status === 409) return { state: 'conflict', text: '权限或版本已经变化。请重新读取并核对最新状态，再确认操作。' };
    }
    return { state: 'error', text: '未能核实服务器状态。请检查连接后重试。' };
}

function usePermissionSync(actor: string, space?: string) {
    const [sync, setSync] = useState({ online: connected(), pending: 0, conflicts: 0 });
    useEffect(() => {
        let generation = 0;
        function update() {
            const ticket = ++generation, online = connected(), client = activeSync;
            setSync(old => ({ ...old, online }));
            if (!client?.store || client.actor !== actor || client.revoked || !space) {
                setSync({ online, pending: 0, conflicts: 0 }); return;
            }
            void client.store.all<PendingOperation>('outbox_operations').then(all => {
                if (ticket !== generation || client.revoked) return;
                const relevant = all.filter(row => row.operation.workspace_id === space);
                setSync({ online, pending: relevant.filter(row => ['PENDING', 'SENDING'].includes(row.state)).length,
                    conflicts: relevant.filter(row => row.state === 'CONFLICT').length });
            }).catch(() => { if (ticket === generation) setSync({ online: connected(), pending: 0, conflicts: 0 }); });
        }
        for (const event of ['online', 'offline', 'mwb-sync-state']) window.addEventListener(event, update);
        update();
        return () => { generation++; for (const event of ['online', 'offline', 'mwb-sync-state']) window.removeEventListener(event, update); };
    }, [actor, space]);
    return sync;
}

export function PermissionSettings(props: Props) {
    const choices = props.spaces.filter(s => props.section === '空间共享' || s.role === 'OWNER');
    const [selected, select] = useState('');
    const currentSpace = choices.find(s => s.id === selected) ?? choices[0];
    return <>
        {choices.length > 1 && <label>工作空间<select value={currentSpace.id} onChange={e => select(e.target.value)}>
            {choices.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label>}
        <PermissionPanel key={[props.actor, props.section, currentSpace?.id, currentSpace?.role, currentSpace?.auth_epoch].join('/')} {...props} space={currentSpace}/>
    </>;
}

function PermissionPanel({ section, space, actor, timezone, profileDirty, setBusy, changed }: Props & { space?: Space }) {
    const owner = space?.role === 'OWNER', root = space && '/api/v1/workspaces/' + encodeURIComponent(space.id);
    const path = owner && root ? root + (section === '空间共享' ? '/members' : section === '成员设备' ? '/member-devices' : '/permission-audit') : '';
    const sync = usePermissionSync(actor, space?.id);
    const [members, setMembers] = useState<Member[]>([]), [devices, setDevices] = useState<Device[]>([]), [audit, setAudit] = useState<Audit[]>([]);
    const [loaded, setLoaded] = useState(false), [failure, setFailure] = useState<Failure | null>(null);
    const [refresh, setRefresh] = useState(0), [mutating, setMutating] = useState(false), [success, setSuccess] = useState('');
    const [confirm, setConfirm] = useState<Confirmation | null>(null), [invite, setInvite] = useState<{ token: string; expires: number } | null>(null);
    const pending = useRef(false), mounted = useRef(false), request = useRef(0);
    const operation = useRef<{ action: string; key: string } | null>(null);
    const form = useRef<HTMLFormElement>(null);
    const readOnly = dailyMode || readOnlyView;
    function clearRows() { setLoaded(false); setMembers([]); setDevices([]); setAudit([]); }
    function reload() { setFailure(null); setSuccess(''); setConfirm(null); setInvite(null); clearRows(); setRefresh(n => n + 1); }
    useEffect(() => {
        mounted.current = true;
        const hide = () => { request.current++; setConfirm(null); setInvite(null); form.current?.reset(); clearRows(); };
        const show = () => setRefresh(n => n + 1);
        const visibility = () => { if (document.hidden) hide(); else show(); };
        window.addEventListener('pagehide', hide); window.addEventListener('offline', hide);
        window.addEventListener('focus', show); window.addEventListener('pageshow', show); document.addEventListener('visibilitychange', visibility);
        return () => {
            mounted.current = false; request.current++;
            window.removeEventListener('pagehide', hide); window.removeEventListener('offline', hide);
            window.removeEventListener('focus', show); window.removeEventListener('pageshow', show); document.removeEventListener('visibilitychange', visibility);
        };
    }, []);
    useEffect(() => {
        const ticket = ++request.current;
        clearRows(); setFailure(null);
        if (!path || !sync.online || document.hidden) return;
        const read = async () => {
            if (section === '空间共享') { const rows = await api<Member[]>(path); if (ticket === request.current) setMembers(rows); }
            else if (section === '成员设备') { const rows = await api<Device[]>(path); if (ticket === request.current) setDevices(rows); }
            else { const rows = await api<Audit[]>(path); if (ticket === request.current) setAudit(rows); }
            if (ticket === request.current) setLoaded(true);
        };
        void read().catch(e => { if (ticket === request.current) setFailure(issue(e)); });
        return () => { request.current++; };
    }, [path, section, sync.online, refresh]);
    useEffect(() => {
        if (!invite) return;
        const timer = setTimeout(() => setInvite(null), Math.max(0, invite.expires - Date.now()));
        return () => clearTimeout(timer);
    }, [invite]);

    async function perform(action: string, submit: (key: string) => Promise<void>) {
        if (pending.current || !connected() || readOnly) return;
        pending.current = true; setBusy(true); setMutating(true); setFailure(null); setSuccess(''); setInvite(null);
        if (operation.current?.action !== action) operation.current = { action, key: crypto.randomUUID() };
        try { await submit(operation.current.key); operation.current = null; }
        catch (e) {
            if (!mounted.current) return;
            const reason = issue(e); setFailure(reason); setConfirm(null); clearRows();
            if (e instanceof ApiError && e.status < 500) operation.current = null;
        } finally {
            pending.current = false;
            if (mounted.current) { setMutating(false); setBusy(false); }
        }
    }
    async function issueInvite(key: string) {
        const result = await api<{ token?: string; expires_in?: number }>(root + '/invites', 'POST', {}, key);
        if (!mounted.current || !connected() || document.hidden) return;
        if (result.token && result.expires_in) setInvite({ token: result.token, expires: Date.now() + result.expires_in * 1000 });
        else setSuccess('邀请已生成过。若邀请码已收起，请重新生成。');
    }
    function accept(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (profileDirty) { setFailure({ state: 'error', text: '请先保存个人设置，再接受邀请。' }); return; }
        const data = new FormData(e.currentTarget);
        void perform('accept', async key => {
            await api('/api/v1/invites/accept', 'POST', { token: data.get('token'), workspace_id: data.get('space') }, key);
            form.current?.reset();
            if (mounted.current) { setSuccess('已加入协作空间。'); await changed('joined'); }
        });
    }
    function submitConfirmation() {
        if (!confirm || !space || !root) return;
        if (confirm.kind === 'leave' && profileDirty) { setConfirm(null); setFailure({ state: 'error', text: '请先保存个人设置，再退出协作空间。' }); return; }
        const target = confirm.kind === 'member' ? '/members/' + encodeURIComponent(confirm.member.user_id) + '/revoke'
            : confirm.kind === 'device' ? '/member-devices/' + encodeURIComponent(confirm.device.id) + '/revoke' : '/members/self/leave';
        const version = confirm.kind === 'member' ? confirm.member.auth_epoch : confirm.kind === 'device' ? confirm.device.base_version : space.auth_epoch;
        void perform(target + '/' + version, async key => {
            await api(root + target, 'POST', { base_version: version }, key);
            if (!mounted.current) return;
            setConfirm(null);
            if (confirm.kind === 'leave') { await changed('left'); return; }
            setSuccess(confirm.kind === 'device' ? '服务器已撤销此设备。设备重新联网时清理本地资料。' : '已撤销该成员的空间访问。请核对需要重新安排的责任事项。');
            setRefresh(n => n + 1);
        });
    }
    const active = members.filter(m => m.role !== 'OWNER' && m.status === 'ACTIVE');
    const former = members.filter(m => m.role !== 'OWNER' && m.status === 'REVOKED');
    const dataCount = section === '成员设备' ? devices.length : section === '权限审计' ? audit.length : active.length;
    const state = !sync.online ? 'offline' : failure?.state ?? (mutating ? 'pending' : path && !loaded ? 'loading' : !space || path && !dataCount ? 'empty' : 'ready');
    const canChange = sync.online && !mutating && !readOnly && failure?.state !== 'forbidden';
    const showList = loaded && sync.online && !failure;
    const reviews = members.flatMap(m => m.responsibility_reviews ?? []);
    const memberRow = (m: Member) => <article className="member-row" key={m.user_id} data-testid="space-member">
        <div><strong>{m.display_name || '未命名成员'}</strong><p>{m.email_hint} · {tail(m.user_id)}</p>
            <span>{m.status === 'ACTIVE' ? '有效成员' : '已撤销'}</span>
        </div>
        {m.status === 'ACTIVE' && <button className="secondary" disabled={!canChange} onClick={() => setConfirm({ kind: 'member', member: m })}
            aria-label={`撤销 ${m.display_name || '未命名成员'} ${m.user_id.slice(-6)} 的访问`}>撤销访问</button>}
    </article>;
    return <section className="permission-panel" data-testid={tabIds[section]} data-permission-state={state}>
        {space && <p className="permission-space">{space.name} · {owner ? '所有者' : '空间成员'}</p>}
        <h3>{section === '空间共享' ? owner ? '有效空间成员' : '我的空间共享' : section === '成员设备' ? '空间成员的授权设备' : '权限变更记录'}</h3>
        {section !== '权限审计' && <p className="small muted">离线设备无法即时擦除。重新联网时先核验权限，再清理已撤销的本地数据。</p>}
        {readOnly && <p className="small muted">当前模式仅供查看授权状态。</p>}
        {!sync.online ? <p role="status">{offlineText}</p> : failure ? <div className="permission-notice" role="alert">
            <p>{failure.text}</p><button className="secondary" disabled={mutating} onClick={reload}>重新读取</button></div>
            : path && !loaded ? <p role="status">正在读取{section === '空间共享' ? '成员' : section === '成员设备' ? '设备' : '审计记录'}…</p> : null}
        {sync.pending > 0 && <p role="status" data-permission-state="pending">此设备有 {sync.pending} 项空间修改待同步。</p>}
        {sync.conflicts > 0 && <p role="status" data-permission-state="conflict">此设备有 {sync.conflicts} 项空间修改存在同步冲突，请在「同步与提醒」中核对。</p>}
        {mutating && <p role="status" data-permission-state="pending">正在等待服务器确认…</p>}
        {success && <p role="status" className="save-success">{success}</p>}
        {section === '空间共享' && <>
            <p className="small muted">私人日程的忙闲仅本人可见。当前版本提供空间显式共享事项，不单独授予私人忙闲。</p>
            {owner && showList && <>{active.map(memberRow)}{!active.length && <p>目前没有其他有效成员。</p>}
                {reviews.length > 0 && <section aria-label="待核对责任"><h4>待核对责任 · {reviews.length}</h4><ul>{reviews.map(v =>
                    <li key={v.object_id}>{responsibilityKinds[v.object_kind] || '事项'} {tail(v.object_id)} · 原责任人 {tail(v.original_responsible_user_id)} · 由{v.fallback_owner_id === actor ? '本人' : '所有者（' + tail(v.fallback_owner_id) + '）'}核对</li>)}</ul></section>}
                <details className="revoked-members"><summary>已撤销历史（{former.length}）</summary>{former.map(memberRow)}</details>
                <button className="secondary" disabled={!canChange} onClick={() => void perform('issue', issueInvite)}>生成一次性本地邀请</button>
                {invite && <div className="invite-result"><p>邀请码仅显示一次，30 分钟内有效。</p><code>{invite.token}</code>
                    <p>协作空间 ID</p><code>{space?.id}</code><button className="text-button" onClick={() => setInvite(null)}>收起邀请码</button></div>}
            </>}
            {!owner && (space ? <><p>你可以查看此空间明确共享给你的事项。</p>
                <button className="secondary" disabled={!canChange} onClick={() => setConfirm({ kind: 'leave' })}>退出协作空间</button></> : <p>当前尚未加入协作空间。</p>)}
            <details className="accept-invite"><summary>接受本地空间邀请</summary><form ref={form} onSubmit={accept}
                onChange={() => { if (!pending.current) operation.current = null; }}>
                <label>邀请令牌<input name="token" type="password" autoComplete="off" required maxLength={100}/></label>
                <label>协作空间 ID<input name="space" autoComplete="off" required/></label>
                <button className="secondary" disabled={!canChange}>接受邀请</button>
            </form></details>
        </>}
        {section === '成员设备' && showList && (devices.length ? devices.map(d => <article className="member-row" key={d.id} data-testid="member-device">
            <div><strong>{platformName(d.platform)} · {tail(d.id)}</strong><p>成员 {tail(d.user_id)}</p>
                <span>{d.status === 'REVOKED' ? (d.offline_cleanup === 'ON_RECONNECT' ? '已撤销，设备将在重连时清理' : '已撤销') : '已授权'}</span></div>
            {d.status === 'ACTIVE' && <button className="secondary" disabled={!canChange} onClick={() => setConfirm({ kind: 'device', device: d })}>撤销设备</button>}
        </article>) : <p>当前没有可管理的成员设备。</p>)}
        {section === '权限审计' && showList && (audit.length ? <ol className="permission-audit-list">
            {audit.map(row => <li key={row.id} data-testid="audit-event"><div><strong>{auditActions[row.action] || '权限已变更'}</strong>
                <time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString('zh-CN', { timeZone: timezone, hour12: false })}</time></div>
                <p>操作人 {row.actor_id === actor ? '本人' : tail(row.actor_id)}
                    {row.target_user_id && ' · 成员 ' + tail(row.target_user_id)}{row.target_device_id && ' · 设备 ' + tail(row.target_device_id)}</p>
            </li>)}</ol> : <p>此协作空间尚无权限变更记录。</p>)}
        {confirm && <Modal title={confirm.kind === 'member' ? '确认撤销空间访问' : confirm.kind === 'device' ? '确认撤销设备' : '确认退出协作空间'}
            close={() => { if (!pending.current) setConfirm(null); }}><div className="leave-options">
            <p>{confirm.kind === 'member' ? `将撤销 ${confirm.member.display_name}（${tail(confirm.member.user_id)}）对「${space?.name}」的访问。`
                : confirm.kind === 'device' ? `将撤销成员 ${tail(confirm.device.user_id)} 的${platformName(confirm.device.platform)}（${tail(confirm.device.id)}）。`
                : `你将退出「${space?.name}」。此账户的旧会话将结束，尚未提交的空间修改将随撤权清理。`}</p>
            <p>离线设备无法即时擦除。设备重新联网时将清理本地授权资料。</p>
            {confirm.kind !== 'device' && <p>已有责任事项保留原责任人，由所有者核对后重新安排。</p>}
            <button className="secondary" onClick={() => setConfirm(null)} disabled={mutating}>取消</button>
            <button className="primary" onClick={submitConfirmation} disabled={!canChange}>{confirm.kind === 'member' ? '确认撤销访问' : confirm.kind === 'device' ? '确认撤销设备' : '确认退出'}</button>
        </div></Modal>}
    </section>;
}
