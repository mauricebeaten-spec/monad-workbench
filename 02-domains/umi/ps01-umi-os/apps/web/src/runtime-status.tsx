import {useEffect, useId, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {coreWrites} from './read-only-view';

const workerExplanation = '后台服务未就绪：本地定时处理、同步变更消费和提醒排队暂不可用。页面保存不代表同步或提醒成功。';

function WorkerStatus() {
    const [headerActions, setHeaderActions] = useState<HTMLElement | null>(null);
    const [pinned, setPinned] = useState(false);
    const [preview, setPreview] = useState(false);
    const wrapper = useRef<HTMLSpanElement>(null);
    const explanationId = useId();
    const expanded = pinned || preview;

    useEffect(() => {
        setHeaderActions(document.querySelector<HTMLElement>('header.topbar .top-actions'));
    }, []);

    useEffect(() => {
        if (!expanded) return;
        const dismiss = () => {
            setPinned(false);
            setPreview(false);
        };
        const onPointerDown = (event: PointerEvent) => {
            if (event.target instanceof Node && !wrapper.current?.contains(event.target)) dismiss();
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') dismiss();
        };
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [expanded]);

    if (!headerActions) return null;
    return createPortal(
        <span ref={wrapper} style={{position: 'relative', display: 'inline-flex', flexShrink: 0}}
            onPointerEnter={event => {
                if (event.pointerType === 'mouse' && !pinned) setPreview(true);
            }}
            onPointerLeave={() => setPreview(false)}>
            <button type="button" className="icon-button" aria-label="后台服务说明"
                aria-controls={explanationId} aria-expanded={expanded} style={{color: '#68676e'}}
                onClick={() => {
                    setPreview(false);
                    setPinned(value => !value);
                }}>
                <span aria-hidden="true" style={{display: 'grid', placeItems: 'center', width: 16, height: 16,
                    border: '1.5px solid currentColor', borderRadius: '50%', font: '700 11px/1 system-ui'}}>
                    i
                </span>
            </button>
            <p id={explanationId} hidden={!expanded}
                style={{position: 'absolute', top: '100%', right: 0, zIndex: 1, margin: 0, padding: 12,
                    width: 'min(20rem, calc(100vw - 24px))', maxWidth: 'none', background: '#fff', color: '#414047',
                    border: '1px solid #e5e3e8', borderRadius: 8, boxShadow: '0 8px 20px #25232b14',
                    fontSize: 13, lineHeight: 1.65, textAlign: 'left'}}>
                {workerExplanation}
            </p>
        </span>,
        headerActions,
    );
}

export function RuntimeStatus() {
    const [state, setState] = useState('');
    useEffect(() => {
        let disposed = false;
        const check = async () => {
            try {
                const response = await fetch('/api/runtime-status', {cache: 'no-store'});
                const value = await response.json();
                if (!disposed) setState(response.ok ? value.state : 'SECURITY_BLOCKED');
            } catch {
                if (!disposed) setState('UNREACHABLE');
            }
        };
        void check();
        const timer = setInterval(() => void check(), 15000);
        return () => {
            disposed = true;
            clearInterval(timer);
        };
    }, []);

    if (!state || state === 'FULLY_READY') return null;
    if (state === 'DEGRADED_WORKER_UNAVAILABLE') return coreWrites ? null : <WorkerStatus />;
    return <div role="alert" className="error-banner">
        {state === 'SECURITY_BLOCKED' ? '启动安全检查未通过，请查看本机启动日志；不要继续操作。' : '服务状态暂时无法确认，请检查工作台连接。'}
    </div>;
}
