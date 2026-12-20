import { useLayoutEffect, useRef } from 'react';
import { ApiError } from './shared';
import { dataManagementEnabled } from './management-availability';
export { dataManagementEnabled };
export type DataRow<T> = { id: string; workspace_id: string; row_version: number; data: T };
const network: RequestInit = { mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store' };

export async function checkedFetch(path: string, init: RequestInit = {}) {
    if (!dataManagementEnabled()) throw Error('DATA_MODE_RESTRICTED');
    // Same-origin POSTs need a browser-supplied Origin for CSRF validation.
    // Strict-origin sends no page path. Downloads suppress the referrer entirely.
    const response = await fetch(path, { ...init, ...network, referrerPolicy: init.method === 'POST' ? 'strict-origin' : 'no-referrer' });
    if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        if (body?.error === 'DEVICE_REVOKED') window.dispatchEvent(new Event('mwb-device-revoked'));
        throw new ApiError(response.status, { error: typeof body?.error === 'string' ? body.error : 'DATA_REQUEST_REFUSED' });
    }
    return response;
}
export async function dataGet<T>(path: string, actor: string, signal?: AbortSignal): Promise<T> {
    return (await checkedFetch(path, { signal, headers: { 'X-MWB-Expected-Actor': actor } })).json();
}
export async function dataPost<T>(path: string, actor: string, operation: string, body: unknown, signal: AbortSignal,
    extra: Record<string, string> = {}): Promise<T> {
    const { token } = await (await checkedFetch('/api/v1/csrf', { signal })).json();
    if (typeof token !== 'string' || !token) throw Error('DATA_REQUEST_REFUSED');
    return (await checkedFetch(path, { signal, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token,
        'Idempotency-Key': operation, 'X-MWB-Expected-Actor': actor, ...extra }, body: JSON.stringify(body) })).json();
}
export function dataIssue(e: unknown) {
    if (e instanceof ApiError) {
        if (e.message === 'ORIGIN_REJECTED') return '请求来源未通过验证，请从当前工作台重新打开。';
        if (e.message === 'CSRF_REJECTED') return '会话校验已失效，请刷新工作台后重新操作。';
        if (e.message === 'MEETING_ACCOUNT_CHANGED') return '当前账户已切换，请重新选择操作范围。';
        if (e.status === 401) return '登录已失效，请重新登录。';
        if (e.status === 403 || e.status === 404) return '当前账户无权访问，或资料已经删除。';
        if (e.status === 410 || /EXPIRE/.test(e.message)) return '操作已过期，请重新申请。';
        if (e.status === 409) return '资料、版本或权限已经变化，请重新核对范围。';
        if (e.status === 429) return '请求较频繁，请稍后重试。';
    }
    if (e instanceof Error && e.message === 'DATA_MODE_RESTRICTED') return '当前模式未开放数据管理。';
    if (e instanceof TypeError || (e instanceof ApiError && e.status >= 500)) return '暂时无法核实操作结果，请在联网后重试。';
    return '未能核实本次操作，请重新检查。';
}

// Drop credentials, previews and replies when the browser leaves the user. A
// freshly chosen, already-downloaded file can also be verified without a network.
export function useDataSession(clear: () => void) {
    const reset = useRef(clear), ticket = useRef(new AbortController());
    reset.current = clear;
    useLayoutEffect(() => {
        function invalidate() { ticket.current.abort(); ticket.current = new AbortController(); reset.current(); }
        const visibility = () => { if (document.visibilityState !== 'visible') invalidate(); };
        for (const event of ['blur', 'pagehide', 'offline', 'mwb-device-revoked']) window.addEventListener(event, invalidate);
        document.addEventListener('visibilitychange', visibility);
        return () => {
            ticket.current.abort();
            for (const event of ['blur', 'pagehide', 'offline', 'mwb-device-revoked']) window.removeEventListener(event, invalidate);
            document.removeEventListener('visibilitychange', visibility);
        };
    }, []);
    const begin = () => { ticket.current.abort(); ticket.current = new AbortController(); return ticket.current.signal; };
    const current = (signal: AbortSignal, online = true) => !signal.aborted && signal === ticket.current.signal &&
        document.visibilityState === 'visible' && document.hasFocus() && (!online || navigator.onLine);
    return { begin, current };
}
