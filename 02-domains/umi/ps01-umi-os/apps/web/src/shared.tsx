import {protectRequest} from './tab-account';
import React, { useEffect, useRef, useState } from 'react';
import {onlineRecordRequest} from './online-operations';
import {offlineRequest,activeSync,requestSync} from './offline-runtime';
import {nativeAndroid,nativeRequest,nativeLogin} from './native-device';
import {readOnlyView,assertReadOnlyViewRequest,dailyMode,coreWrites,assertDailyModeRequest} from './read-only-view';


import type { components } from '../../../packages/contracts/generated';

export type Space = {
    id: string;
    name: string;
    type: string;
    role: string;
    auth_epoch: number;
};
const spaceStyles: ReadonlyMap<string, readonly [string, string]> = new Map([
    ['WORK', ['核心工作', 'tone-work']],
    ['GOVERNANCE', ['专业事务', 'tone-governance']],
    ['NOTES', ['随手记', 'tone-notes']],
    ['STUDY', ['学习成长', 'tone-study']],
]);

export function boardSpaceName(space?: Pick<Space, 'name' | 'type'>) {
    return space ? spaceStyles.get(space.type)?.[0] ?? space.name : '';
}

export function spaceTone(space?: Pick<Space, 'type'>) {
    return spaceStyles.get(space?.type ?? '')?.[1] ?? 'tone-default';
}

export type Note = components['schemas']['Note'];
export type User = {
    id: string;
    name: string;
    email: string;
    timezone: string;
    timezone_confirmed: boolean;
    row_version: number;
};
let csrf = '';
export const aiOutboundHeaders = {'X-MWB-AI-Outbound-Consent':'selected-paragraph-v1'};
let csrfLoading: Promise<string> | undefined;
let csrfEpoch = 0;
function clearCsrf() {
    csrfEpoch++;
    csrf = '';
    csrfLoading = undefined;
}
async function currentCsrf() {
    if (csrf) return csrf;
    if (!csrfLoading) {
        const epoch = csrfEpoch;
        const pending = (async () => {
            const response = await fetch('/api/v1/csrf', {credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(7000)});
            // A known refusal must not turn into a network error while reading an optional diagnostic.
            if(response.status===401||response.status===403){
                void response.body?.cancel().catch(()=>{});
                throw new ApiError(response.status,{});
            }
            const data = await response.json();
            if (!response.ok || typeof data?.token !== 'string' || !data.token) throw new ApiError(response.status, data??{});
            if (epoch === csrfEpoch) csrf = data.token;
            return data.token as string;
        })();
        csrfLoading = pending;
        try { return await pending; } finally { if (pending === csrfLoading) csrfLoading = undefined; }
    }
    return csrfLoading;
}
async function submitWithCsrf(send: (token:string)=>Promise<Response>, retry = true, immediateDenial = false) {
    const previous = await currentCsrf();
    const response = await send(previous);
    // Guarded writes with a denial handler and captures never retry automatically.
    // Do not wait for a diagnostic body before revoking access.
    if(immediateDenial&&response.status===403){
        if(previous===csrf)clearCsrf();
        return response;
    }
    if (response.status !== 403 || (await response.clone().json().catch(()=>null))?.error !== 'CSRF_REJECTED') return response;
    // The CSRF hook returns before executing the business handler. Keep the original operation key.
    if (previous === csrf) clearCsrf();
    return retry ? send(await currentCsrf()) : response;
}
export async function sendDocumentBytes(url:string,file:File) {
    if(!/^\/api\/v1\/attachments\/[a-f0-9-]{36}\/content$/.test(url))throw new Error('INVALID_UPLOAD_LOCATION');
    assertReadOnlyViewRequest(readOnlyView,url,'PUT');
    if(dailyMode)assertDailyModeRequest(dailyMode,url,'PUT');
    const operation = crypto.randomUUID();
    const account=protectRequest(url,'PUT');
    const deadline=AbortSignal.timeout(120000);
    const signal=account.reads?AbortSignal.any([account.reads,deadline]):deadline;
    const response = await submitWithCsrf(token=>{
        account.guard();
        return fetch(url,{method:'PUT',signal,credentials:'same-origin',redirect:'error',
            headers:{...account.headers,'Content-Type':'application/octet-stream','X-CSRF-Token':token,'Idempotency-Key':operation},body:file});
    });
    account.checkStatus(response.status);
    if(!response.ok){
      const result=await response.json().catch(()=>({}));
      account.guard();throw new ApiError(response.status,result??{});
    }
}
export class ApiError extends Error { constructor(readonly status:number,readonly data:any){super(data.error||data.message||'请求未完成');} }
// prepareSync never registers a sync client in the read-only view, including
// the daily build. Preserve both async account checks without bundling its
// unused operation queues. A contradictory runtime state must stop dispatch.
async function noSyncAdapter(){
 if(activeSync)throw Error('同步状态与当前模式不符，请重新打开工作台。');
 return {handled:false as const,value:undefined};
}
export async function api<T = any>(url: string, method = 'GET', body?: unknown, operationId: string = crypto.randomUUID(),
 requestTimeoutMs?:number,onForbidden?:()=>void): Promise<T> {
 assertReadOnlyViewRequest(readOnlyView,url,method,body);
 if(dailyMode)assertDailyModeRequest(dailyMode,url,method,body);
 // Bind before even an asynchronous cache miss. An account change while the
 // cache is being checked must not send the old operation as the new account.
 const account=protectRequest(url,method);
 const invoke:typeof rawApi=(...args)=>{account.guard();return rawApi(...args);};
 const result=readOnlyView?await noSyncAdapter():await offlineRequest(url,method,body,operationId,invoke);
 account.guard();
 const online=result.handled?result:readOnlyView?await noSyncAdapter():await onlineRecordRequest(url,method,body,operationId,invoke);
 account.guard();
 const value=online.handled?online.value:await rawApi<T>(url,method,body,operationId,{},undefined,requestTimeoutMs,onForbidden);
 account.guard();
 const pathname=url.split('?')[0];
 if(method!=='GET' && /^\/api\/v1\/(?:workspaces\/[^/]+\/(?:records|actions|specialties)|actions|specialties|notes)(?:\/|$)/.test(pathname)
    && !/\/(?:open|preview)$/.test(pathname))requestSync();
 return value;
}
function withinRequestDeadline<T>(request:Promise<T>,signal?:AbortSignal):Promise<T> {
 if(!signal)return request;
 return new Promise((resolve,reject)=>{
   const abort=()=>reject(signal.reason);
   signal.addEventListener('abort',abort,{once:true});
   if(signal.aborted)abort();
   request.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
 });
}
// A diagnostic may identify a revoked sync client. It must not delay a known
// refusal or retain an unbounded response after the caller has stopped.
async function readRefusal(response:Response){
 const reader=response.body?.getReader();
 if(!reader)return;
 const abort=AbortSignal.timeout(900);
 const bytes=new Uint8Array(8192);
 let used=0;
 try{
  while(true){
   const part=await withinRequestDeadline(reader.read(),abort);
   if(part.done)return JSON.parse(new TextDecoder().decode(bytes.subarray(0,used)))?.error;
   if(used+part.value.byteLength>bytes.length)return;
   bytes.set(part.value,used);used+=part.value.length;
  }
 }finally{void reader.cancel().catch(()=>{});}
}

export async function rawApi<T = any>(url: string, method = 'GET', body?: unknown, operationId: string = crypto.randomUUID(),extraHeaders:Record<string,string>={},
 beforeSend?:()=>void,requestTimeoutMs?:number,onForbidden?:()=>void): Promise<T> {
 assertReadOnlyViewRequest(readOnlyView,url,method,body);
 if(dailyMode)assertDailyModeRequest(dailyMode,url,method,body);
 const signal=requestTimeoutMs===undefined?undefined:AbortSignal.timeout(requestTimeoutMs);
 const sessionAtStart = activeSync;
 const account=protectRequest(url,method,extraHeaders);
 const noteRevoked = (status:number, error?:string) => {
     account.checkStatus(status);
     if (sessionAtStart && sessionAtStart === activeSync && !url.startsWith('/api/auth/') &&
         (error === 'DEVICE_REVOKED' || status === 401 && error === 'UNAUTHENTICATED'))
         window.dispatchEvent(new Event('mwb-device-revoked'));
 };
 // Record reads can deliberately mask revoked membership as 404. Call the
 // request's revocation handler on headers, even if the JSON never finishes.
 const missingRecord=(status:number)=>coreWrites&&status===404&&!!onForbidden&&
  /^\/api\/v1\/workspaces\/[^/?]+\/records\/[^/?]+(?:\?|$)/.test(url);
 if(nativeAndroid()){
    const dispatch=()=>{if(signal?.aborted)throw signal.reason;account.guard();beforeSend?.();};
    const result=await withinRequestDeadline(nativeRequest(url,method,body,operationId,account.headers,requestTimeoutMs,dispatch),signal);
    account.guard();
    if(result.status===403||missingRecord(result.status))onForbidden?.();
    if(result.status>=400){noteRevoked(result.status,result.data?.error);throw new ApiError(result.status,result.data);}
    return result.data;
 }
 try{
 const send = (token?:string) => { signal?.throwIfAborted();account.guard();beforeSend?.(); return fetch(url, {method, credentials:'same-origin',signal,
     ...(beforeSend||account.scoped ? {redirect:'error'} : {}),
     headers:{...account.headers,...(body === undefined ? {} : {'Content-Type':'application/json'}),
         ...(token ? {'X-CSRF-Token':token,'Idempotency-Key':operationId} : {})},
     ...(body === undefined ? {} : {body:JSON.stringify(body)})}); };
 const capture=coreWrites&&method==='POST'&&!!extraHeaders['X-MWB-Capture'];
 const r = await withinRequestDeadline(method === 'GET' || method === 'HEAD' ? send() : submitWithCsrf(send,!beforeSend,capture||!!beforeSend&&!!onForbidden),signal);
 if (r.ok && ['/api/auth/sign-in/email','/api/auth/sign-out','/api/v1/recovery'].includes(url.split('?')[0])) clearCsrf();
 // A known refusal takes precedence over a stalled or malformed error body.
 if((r.status===401&&account.scoped)||(capture&&(r.status===401||r.status===403))){
    void r.body?.cancel().catch(()=>{});
    account.checkStatus(r.status);
    throw new ApiError(r.status,{});
 }
 // A search may already have moved to its next query. Invalidate its
 // visible rows on headers, while preserving the existing device error handling.
 if(missingRecord(r.status)){
     void r.body?.cancel().catch(()=>{});
     account.guard();onForbidden?.();
     throw new ApiError(r.status,{});
 }
 if(r.status===403&&onForbidden){
     account.guard();
     if(beforeSend){
       if(sessionAtStart&&sessionAtStart===activeSync)
         void readRefusal(r).then(code=>noteRevoked(r.status,code)).catch(()=>{});
       else void r.body?.cancel().catch(()=>{});
     }
     onForbidden();
     if(beforeSend)throw new ApiError(r.status,{});
 }
 const denial=coreWrites&&url==='/api/v1/me'&&method==='GET'&&(r.status===401||r.status===403);
 const responseBody=!r.ok?r.json().catch(()=>null):r.json();
 const value=denial?await withinRequestDeadline(responseBody,AbortSignal.any(
   [AbortSignal.timeout(900),...(signal?[signal]:[])]
 )).catch(()=>null):await withinRequestDeadline(responseBody,signal);
 account.guard();if (!r.ok){
    if(!value||typeof value!=='object'){noteRevoked(r.status);throw new ApiError(r.status,{});}
    noteRevoked(r.status,value.error);
    throw new ApiError(r.status,value);
 }
 if(coreWrites&&method!=='GET'&&method!=='HEAD'&&/^\/api\/v1\/(?:reminders(?:\/|$)|workspaces\/[^/]+\/records(?:\/|$))/.test(url))
   window.dispatchEvent(new Event('mwb-reminders-changed'));
 return value;
 }catch(error){if(error instanceof TypeError&&activeSync){activeSync.transportUnavailable=true;activeSync.online=false;window.dispatchEvent(new Event('mwb-sync-state'));}throw error;} }
const labels: Record<string, string> = { PENDING_OPERATIONS_REQUIRE_DECISION:'有未同步内容，已保留且尚未退出。请先在同步与提醒中完成同步或处理冲突。', DEVICE_REVOKED:'此设备已撤销，请重新登录。', PROTECTED_BUSY_TIME_UNRESOLVED:'受保护约定的时间存在歧义，暂时无法完成冲突核对。', END_TIME_REQUIRED:'请明确日程结束日期或结束时间。', INVALID_EVENT_SPAN:'结束必须晚于开始，且时段不能超过允许的最长范围。', TIME_AMBIGUOUS:'此时区在夏令时回拨时有两个相同时刻，请明确选择较早或较晚的一次。', TIME_NONEXISTENT:'此时区的这个时刻不存在，请修改时间。', AMBIGUOUS_LOCAL_TIME:'此时区在夏令时回拨时有两个相同时刻，请在重复时刻处理中明确选择。', NONEXISTENT_LOCAL_TIME:'此时区因夏令时跳转不存在这个时刻，请修改时间。', INVALID_TIMEZONE:'请输入有效的业务时区，例如 Asia/Shanghai。', USE_STATE_TRANSITION:'任务状态需要通过下方状态变更操作确认。', INVALID_TASK_TRANSITION:'当前状态不允许这样变更，请核对最新状态。', REOPEN_REASON_REQUIRED:'重新打开或恢复任务时，请填写变更说明。', FEEDBACK_REQUIREMENT_PROTECTED:'此交办的反馈要求已生效。如需免除，请在完成操作填写明确原因。', FEEDBACK_OR_EXPLICIT_WAIVER_REQUIRED:'此交办需要先提交并记录反馈，或明确填写免除反馈的原因。', TODAY_FOCUS_SLOT_USED:'这个今日重点位置已有任务，请先移除原任务或选择其它位置。', CLOSED_TASK_FOCUS:'已完成或取消的任务不能加入今日重点。', COUNTERPARTY_REQUIRED:'别人答应我时，需要填写对方。', PROJECT_UNAVAILABLE:'关联项目已删除或不可访问，请重新选择。', LOCAL_TIME_REQUIRED:'请明确本地时间和业务时区。', CONTENT_REQUIRED:'请填写正文或标题。', INVALID_REQUEST:'填写内容未通过校验，请核对字段后重试。',  PURGE_EMPTY:'当前范围没有可彻底删除的笔记。', PURGE_PREVIEW_EXPIRED:'预览已过期，请重新核对。', PURGE_PREVIEW_CANCELLED:'本次预览已取消。', PURGE_SCOPE_CHANGED:'范围或筛选已改变，请重新预览。', PURGE_PREVIEW_UNAVAILABLE:'预览已执行或不可用。', PURGE_CONFIRMATION_REQUIRED:'请先完成明确确认。', IDEMPOTENCY_CONFLICT:'操作与原确认不一致，请重新核对。', INTERNAL_ERROR: '服务暂时不可用，文本仍在当前页面。请重试。', NOT_FOUND: '内容不存在，或你无权访问。', VERSION_CONFLICT: '此内容已有更新。你的编辑已保留，请核对最新版本。', INVALID_EMAIL_OR_PASSWORD: '邮箱或密码不正确。', UNAUTHENTICATED: '登录已过期，请重新登录。', RATE_LIMITED: '尝试较频繁，请稍后重试。' };
labels.RELEASE_READ_ONLY='此操作只读。日常可修改备忘、任务和提醒。';
labels.READ_ONLY_VIEW_WRITE_BLOCKED='此模式仅供查看，不注册设备、投递提醒或提交修改。';
labels.READ_ONLY_VIEW_QUERY_BLOCKED='此只读验收不生成日历或计算冲突。';
labels.DAILY_MODE_WRITE_BLOCKED='本次日常模式仅开放设备、同步、提醒和备忘；此修改尚未开放。';
labels.DAILY_MODE_SYNC_SCOPE_BLOCKED='本次仅开放备忘同步；其他排队操作已保留，未提交。';
labels.DAILY_MODE_QUERY_BLOCKED='本次日常模式不生成日历或计算冲突。';
const aiLabels:Record<string,string>={
    AI_SOURCE_EXTERNAL_DENIED:'BASE-01（OpenAI / Gemini）需要本人确认。请选中原段，再点击同意发送。',
    AI_SELECTION_REQUIRED:'请选择一个原段。本次许可仅覆盖选中的单段。',
    AI_KEY_REQUIRED:'BASE-01（OpenAI / Gemini）连接尚未配置。',
    AI_DAILY_LIMIT:'今天的BASE-01（OpenAI / Gemini）调用额度已用完。',
    AI_TIMEOUT:'BASE-01（OpenAI / Gemini）在 30 秒内未响应。请核对原段后再决定是否重新发送。',
};
export const message = (e: unknown) => e instanceof Error ? (aiLabels[e.message] || labels[e.message] || e.message) : '暂时无法完成，请重试。';
// Share static SVG paths. The size and SVG element still belong to each instance.
const paths: Record<string, React.ReactNode> = { sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></>, inbox: <><path d="M4 4h16l2 12v4H2v-4L4 4Z"/><path d="M2 15h6l2 3h4l2-3h6"/></>, calendar: <><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4M8 14h3m3 0h2m-8 3h3"/></>, clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>, folder: <path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11H3V7Z"/>, book: <><path d="M12 5c-3-3-7-2-10-1v15c3-1 7-2 10 1 3-3 7-2 10-1V4c-3-1-7-2-10 1v15"/></>, pin: <><path d="m15 3 6 6-3 1-3 5 1 2-2 1-8-8 1-2 2 1 5-3Z"/><path d="m10 14-6 6"/></>, search: <><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/></>, plus: <path d="M12 5v14M5 12h14"/>, close: <path d="m6 6 12 12M6 18 18 6"/>, arrow: <path d="m9 5 7 7-7 7"/>, settings: <><circle cx="12" cy="12" r="3"/><path d="m9 3 6 0 1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3Z"/></>, note: <><path d="M5 3h10l4 4v14H5V3Z"/><path d="M14 3v5h5M8 12h8m-8 4h5"/></>, lock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/></>, check: <path d="m5 12 4 4L19 6"/>, grid: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>, menu: <path d="M4 6h16M4 12h16M4 18h16"/> };
export function Icon({ name, size = 19 }: {
    name: string;
    size?: number;
}) { return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.note}</svg>; }
export function Modal({ title, close, children, className, handoff }: {
    handoff?: boolean;
    title: string;
    close: () => void;
    children: React.ReactNode;
    className?: string;
}) { const previous = useRef(document.activeElement as HTMLElement), ref = useRef<HTMLDialogElement>(null); useEffect(() => { ref.current?.showModal(); (ref.current?.querySelector<HTMLElement>('[data-autofocus]')??ref.current?.querySelector<HTMLElement>('input,textarea'))?.focus(); return () => { queueMicrotask(() => {
    if (ref.current?.isConnected) return;
    // A transient loading dialog may have just handed focus to an editor.
    const focused = document.activeElement;
    if (handoff && focused instanceof HTMLElement && focused !== document.body &&
        focused !== document.documentElement && focused.isConnected) return;
    if (previous.current?.isConnected) { previous.current.focus({preventScroll:true}); return; }
    // An outer modal may already have restored its trigger while both dialogs unmount.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active !== document.documentElement && active.isConnected) return;
    document.querySelector<HTMLElement>('.quick-trigger,.page-heading .primary')?.focus({preventScroll:true});
}); }; }, []); return <dialog className={className} aria-label={title} ref={ref} onCancel={e => { e.preventDefault(); close(); }}><header><h2>{title}</h2><button aria-label="关闭" onClick={close} className="icon-button"><Icon name="close"/></button></header>{children}</dialog>; }
export function Login({ onLogin }: {
    onLogin: () => void;
}) { const [error, setError] = useState(''), [busy, setBusy] = useState(false), [recovery, setRecovery] = useState(false); if(nativeAndroid())return <main className="login"><section className="login-card"><h1>Monad Workbench</h1><p>通过系统浏览器登录隔离测试账户。凭据只保存在 Android Keystore 保护的存储中。</p><button className="primary" onClick={()=>void nativeLogin().catch(e=>setError(message(e)))}>使用系统浏览器登录</button>{error&&<p role="alert">{error}</p>}</section></main>; return <main className="login"><div className="login-brand"><div className="brand-mark">m.</div><span>Monad <small>WORKBENCH</small></span></div><section className="login-card"><div className="eyebrow">给生活与工作，留一点秩序</div><h1>{recovery ? '恢复账户' : '欢迎回来。'}</h1><p className="muted">在获准的空间里，安心记录与工作。</p><form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(''); const f = new FormData(e.currentTarget); try {
    if (recovery) {
        await api('/api/v1/recovery', 'POST', { code: f.get('code'), password: f.get('password') });
        setRecovery(false);
        setError('密码已更新，请重新登录。');
    }
    else {
        await api('/api/auth/sign-in/email', 'POST', { email: f.get('email'), password: f.get('password') });
        onLogin();
    }
}
catch (e) {
    setError(message(e));
}
finally {
    setBusy(false);
} }}>{recovery ? <label>一次性恢复码<input name="code" required autoComplete="off"/></label> : <label>邮箱<input name="email" type="email" placeholder="you@example.test" required autoComplete="username"/></label>}<label>{recovery ? '新密码' : '密码'}<input name="password" type="password" required minLength={14} autoComplete={recovery ? 'new-password' : 'current-password'}/></label>{error && <p role="alert" className="error">{error}</p>}<button className="primary wide" disabled={busy}>{busy ? '正在处理…' : recovery ? '更新密码' : '进入工作台'}<Icon name="arrow"/></button></form><button className="text-button" onClick={() => { setRecovery(!recovery); setError(''); }}>{recovery ? '返回登录' : '使用恢复码'}</button><div className="login-foot"><Icon name="lock" size={15}/>仅本机 · 合成资料环境</div></section><p className="login-help">首次使用请按本地运行手册完成所有者引导。<br />公开注册和邀请外发均未开启。</p><div className="login-decoration" aria-hidden="true"><span /><span /><span /></div></main>; }
