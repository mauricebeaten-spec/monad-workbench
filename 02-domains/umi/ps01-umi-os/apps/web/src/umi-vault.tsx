import {useId,useState} from 'react';
import {CopyText} from './umi-copy';
import type {FormEvent} from 'react';
import {umiRequest} from './umi-request';

type SearchResult = {ref:string; title: string; snippet: string; restricted: boolean; label: string};
type SearchPage = {results: SearchResult[]; truncated: boolean; nextOffset?:number|null};

function NoteReader({item}:{item:SearchResult}) {
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [note,setNote]=useState<{body:string;restricted:boolean;uri:string}>();
  const restricted=item.restricted || note?.restricted;
  const id=useId();
  async function toggle(){
    if(open){setOpen(false);setNote(undefined);return;}
    setBusy(true);setError('');
    try {setNote(await umiRequest('vault/read',{ref:item.ref}));setOpen(true);}
    catch {setError('笔记可能已移动或暂时无法读取，请重新搜索。');}
    finally {setBusy(false);}
  }
  return <article className="mwb-brief-card umi-reader">
    <button type="button" className="umi-reader-toggle" disabled={busy} aria-expanded={open} aria-controls={id} onClick={()=>void toggle()}>
      <strong>{item.title}</strong><small>{busy?'读取中…':open?'收起全文':'阅读全文'}</small>
    </button>
    {restricted && <span className="mwb-status-pill is-warn">企业受限 · 禁用于公开外发</span>}
    {!open && <p>{item.snippet}</p>}
    {error && <p role="alert">{error}</p>}
    <div id={id} hidden={!open}>{note && <>
      <pre className="umi-note-original" tabIndex={0} aria-label="Markdown 全文">{note.body}</pre>
      <div className="umi-actions"><CopyText text={restricted?'企业受限 · 禁用于公开外发\n\n'+note.body:note.body} label={restricted?'复制全文（附受限标记）':'复制全文'}/>
        <a className="dt-btn" href={note.uri}>在 Obsidian 中打开</a></div>
    </>}</div>
  </article>;
}

function NoteSearch() {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<SearchPage>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function search(event?: FormEvent,more=false) {
    event?.preventDefault();
    if (busy) return;
    setBusy(true); setMessage(''); if(!more)setPage(undefined);
    try {
      const next=await umiRequest<SearchPage>('vault/search',{query:query.trim(),offset:more?page?.nextOffset:0});
      setPage(more&&page?{...next,results:[...page.results,...next.results.filter(n=>!page.results.some(v=>v.ref===n.ref))]}:next);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '无法检索本机笔记。');
    } finally {setBusy(false);}
  }
  return <>
    <form onSubmit={search}>
      <label>搜索标题与正文<input type="search" maxLength={120} value={query} disabled={busy} onChange={event => {setQuery(event.target.value); setPage(undefined); setMessage('');}}/></label>
      <div className="umi-actions"><button className="mwb-btn-primary" disabled={busy}>{busy ? '正在搜索…' : '搜索本机笔记'}</button></div>
    </form>
    {message && <p role="alert">{message}</p>}
    {page && <section className="umi-vault-results" aria-label="本机笔记搜索结果">
      <p role="status">{page.results.length ? '找到 ' + page.results.length + ' 篇笔记' : '没有匹配的笔记。'}{page.truncated && ' · 仅显示部分结果，可缩小搜索范围。'}</p>
      {page.results.map(item => <NoteReader key={item.ref} item={item}/>)}
      {page.nextOffset!=null&&<button disabled={busy} onClick={()=>void search(undefined,true)}>加载更多笔记</button>}
    </section>}
  </>;
}

function NewNote() {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [path, setPath] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !title.trim() || !body.trim()) return;
    setMessage('');
    if (!preview) {setPreview(true); return;}
    setBusy(true);
    try {
      const receipt = await umiRequest<{path: string}>('vault/archive', {title: title.trim(), body, confirmed: true});
      setPath(receipt.path); setTitle(''); setBody(''); setPreview(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '归档未完成。');
    } finally {setBusy(false);}
  }
  if (path) return <><p className="mwb-brief-card" role="status">已归档至 {path}</p><div className="umi-actions"><button type="button" className="mwb-btn-secondary" onClick={() => setPath('')}>再写一篇</button></div></>;
  return <form onSubmit={submit}>
    {preview ? <section className="mwb-brief-card"><h3>{title}</h3><pre>{body}</pre></section> : <>
      <label>笔记标题<input required maxLength={100} value={title} onChange={event => setTitle(event.target.value)}/></label>
      <label>归档正文<textarea required maxLength={6000} rows={6} value={body} onChange={event => setBody(event.target.value)}/></label>
    </>}
    <p className="umi-note">保存位置　本地笔记库 / Umi-归档</p>
    {message && <p role="alert">{message}</p>}
    <div className="mwb-decision-bar umi-actions">
      {preview && <button type="button" className="mwb-btn-secondary" disabled={busy} onClick={() => {setPreview(false); setMessage('');}}>返回编辑</button>}
      <button className="mwb-btn-primary" disabled={busy || !title.trim() || !body.trim()}>{busy ? '正在归档…' : preview ? '确认写入 Umi-归档' : '预览归档'}</button>
    </div>
  </form>;
}

export function VaultPanel() {
  const [tab, setTab] = useState<'search' | 'archive'>('search');
  return <><div className="umi-choice" role="group" aria-label="笔记操作">
    <button type="button" aria-pressed={tab === 'search'} onClick={() => setTab('search')}>搜索笔记</button>
    <button type="button" aria-pressed={tab === 'archive'} onClick={() => setTab('archive')}>新建归档</button>
  </div><div hidden={tab !== 'search'}><NoteSearch/></div><div hidden={tab !== 'archive'}><NewNote/></div></>;
}
