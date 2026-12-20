import {useLayoutEffect,useRef,useState} from 'react';
import {DateTime} from 'luxon';
import {collectLocalArchive,downloadArchive} from './local-backup-export';
import {message,type User} from './shared';
import './local-backup.css';

export function LocalBackup({user}:{user:User}) {
    const key = 'mwb.local-backup-at.v1/' + user.id;
    const [last,setLast] = useState(() => {
        try {return localStorage.getItem(key) || '';} catch {return '';}
    });
    const [progress,setProgress] = useState(''), [error,setError] = useState('');
    const busy = useRef(false), mounted = useRef(true);
    useLayoutEffect(() => {
        mounted.current = true;
        return () => {mounted.current = false;};
    }, []);
    async function save(format:'md'|'json') {
        if (busy.current) return;
        busy.current = true;
        setError('');
        setProgress('正在准备归档…');
        try {
            const archive = await collectLocalArchive(user, () => mounted.current, setProgress);
            if (!mounted.current) return;
            downloadArchive(archive, format);
            setLast(archive.exported_at);
            try {localStorage.setItem(key, archive.exported_at);}
            catch {setError('已开始下载。浏览器未能记住本次备份时间。');}
        } catch (e) {
            if (mounted.current) setError('导出未完成。' + message(e));
        } finally {
            busy.current = false;
            if (mounted.current) setProgress('');
        }
    }
    const date = last && DateTime.fromISO(last).setZone(user.timezone);
    return <section className="local-backup" aria-label="本地数据备份">
        <h3>本地数据备份</h3>
        <div className="setting-actions">
            <button type="button" className="secondary" disabled={!!progress} onClick={() => void save('md')}>导出 Markdown 可读归档</button>
            <button type="button" className="secondary" disabled={!!progress} onClick={() => void save('json')}>导出 JSON 完整备份</button>
        </div>
        <p className="small muted" role="status">{progress || (date && date.isValid ? '最近本机备份：'+date.toFormat('yyyy-MM-dd HH:mm') : '本机尚无导出记录。')}</p>
        {error && <p className="error" role="alert">{error}</p>}
    </section>;
}
