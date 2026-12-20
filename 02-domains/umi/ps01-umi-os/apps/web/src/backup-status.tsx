import {useEffect,useState} from 'react';
import './backup-status.css';

type Traffic = 'NORMAL'|'CLOSED'|'LOCAL_READS_ONLY'|'LOCAL_BUSINESS';
type Snapshot = {last_backup_at:string|null; backup_state:'FRESH'|'STALE'|'UNKNOWN'; restore_mode:boolean; traffic:Traffic};
type View = {kind:'loading'|'unavailable'|'forbidden'} | {kind:'ready'; value:Snapshot};
function snapshot(value:unknown): Snapshot | null {
    if (!value || typeof value !== 'object') return null;
    const row=value as Partial<Snapshot>;
    if (row.backup_state !== 'UNKNOWN' && row.backup_state !== 'FRESH' && row.backup_state !== 'STALE') return null;
    if (row.backup_state === 'UNKNOWN' ? row.last_backup_at !== null : typeof row.last_backup_at !== 'string' || !Number.isFinite(Date.parse(row.last_backup_at))) return null;
    if (typeof row.restore_mode !== 'boolean' || !['NORMAL','CLOSED','LOCAL_READS_ONLY','LOCAL_BUSINESS'].includes(row.traffic ?? '')
        || row.restore_mode !== (row.traffic !== 'NORMAL')) return null;
    return row as Snapshot;
}
const format = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const trafficText: Record<Traffic,string> = {
    NORMAL:'正常实例', CLOSED:'恢复模式 · 业务流量未开放', LOCAL_READS_ONLY:'恢复实例 · 已批准本机只读访问', LOCAL_BUSINESS:'恢复实例 · 已批准本机业务访问',
};
export function BackupStatus() {
    const [view,setView]=useState<View>({kind:'loading'});
    useEffect(()=>{
        let disposed=false, sequence=0, current:AbortController | undefined;
        async function refresh() {
            const tick=++sequence;
            current?.abort();
            const control=new AbortController();
            current=control;
            const timeout=window.setTimeout(()=>control.abort(),10_000);
            function show(next:View) { if (!disposed && sequence===tick) setView(next); }
            try {
                const res=await fetch('/api/v1/maintenance/backup-status',{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:control.signal});
                if (res.status===401 || res.status===403) return show({kind:'forbidden'});
                if (!res.ok) return show({kind:'unavailable'});
                const value=snapshot(await res.json());
                show(value ? {kind:'ready',value} : {kind:'unavailable'});
            } catch { show({kind:'unavailable'}); }
            finally { window.clearTimeout(timeout); }
        }
        function visible() {
            if (document.hidden) { ++sequence;current?.abort();setView({kind:'loading'}); }
            else void refresh();
        }
        void refresh();
        const poll=window.setInterval(()=>{if(!document.hidden)void refresh();},60_000);
        document.addEventListener('visibilitychange',visible);
        return ()=>{disposed=true;current?.abort();window.clearInterval(poll);document.removeEventListener('visibilitychange',visible);};
    },[]);
    return <main className="backup-status" aria-labelledby="backup-heading">
        <h1 id="backup-heading">备份与恢复状态</h1>
        <section aria-live="polite" aria-atomic="true">
            {view.kind==='loading' && <p role="status">正在读取维护状态…</p>}
            {view.kind==='forbidden' && <p role="alert">无权查看维护状态。请使用本机维护会话。</p>}
            {view.kind==='unavailable' && <p role="status">暂时无法确认备份与恢复状态。</p>}
            {view.kind==='ready' && <dl>
                <div><dt>最近一次备份</dt><dd>{view.value.last_backup_at
                    ? <time dateTime={view.value.last_backup_at}>{format.format(new Date(view.value.last_backup_at))}（北京时间）</time>
                    : '时间未知'}</dd></div>
                <div><dt>备份时效</dt><dd>{view.value.backup_state==='STALE' ? '已过期 · 距最近备份超过 65 分钟' : view.value.backup_state==='FRESH' ? '65 分钟内已有备份' : '未知'}</dd></div>
                <div><dt>恢复模式与流量</dt><dd>{trafficText[view.value.traffic]}</dd></div>
            </dl>}
        </section>
    </main>;
}
