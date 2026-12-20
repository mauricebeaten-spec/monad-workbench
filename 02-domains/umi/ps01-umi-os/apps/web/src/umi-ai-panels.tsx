import {useState} from 'react';
import {AiText} from './umi-ai-text';
import {ActualModelBadge, choiceKey, describeError, modeLabel, providerLabels, routeChoices, slotLabels, umiRequest, useRouting, useRunModel} from './umi-ai-controls';
import type {AiRunResult, ModelChoice, Routing, Usage} from './umi-ai-controls';

const dollars = new Intl.NumberFormat('zh-CN', {style: 'currency', currency: 'USD', maximumFractionDigits: 6, minimumFractionDigits: 2});
const yuan = new Intl.NumberFormat('zh-CN', {style: 'currency', currency: 'CNY', maximumFractionDigits: 6, minimumFractionDigits: 2});
const money = (value: number | null | undefined, format = dollars) => typeof value === 'number' && Number.isFinite(value) ? format.format(value) : '待核';

function UsageBreakdown({usage, mode, title='服务商分池用量'}: {usage: Usage; mode: string; title?: string}) {
  return <section className="umi-ai-section" aria-label={title}>
    <div className="umi-inspection"><h3>{title}</h3><small>{modeLabel(mode)}</small></div>
    <dl className="mwb-kv-grid">
      <div><dt>已记录调用</dt><dd>{usage.calls} 次</dd></div>
      <div><dt>已知费用估算</dt><dd>{money(usage.known_cost_usd)} · {money(usage.known_cost_cny, yuan)}</dd></div>
    </dl>
    {usage.unknown_cost_calls > 0 && <p className="mwb-brief-card">{usage.unknown_cost_calls} 次调用缺少计价依据，尚未计入估算。</p>}
    <dl className="umi-metrics">{Object.entries(usage.by_provider).map(([id, entry]) => <div key={id}>
      <dt>{providerLabels[id] ?? id}{id === 'bailian' && <small>仅应急</small>}</dt>
      <dd>{entry.calls} 次 · {money(entry.known_cost_usd)}{entry.unknown_cost_calls > 0 && <small> · {entry.unknown_cost_calls} 次成本待核</small>}</dd>
    </div>)}</dl>
    {usage.recent && <details><summary>最近调用 · {usage.recent.length} 笔</summary>
      <ol className="umi-ai-history">{usage.recent.map((item, index) => <li key={index}>
        <strong>{item.model} · {{pending: '待核实', succeeded: '已完成', failed: '失败'}[item.status]}</strong>
        <small><time dateTime={item.at}>{new Date(item.at).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai'})}</time> · {slotLabels[item.slot] ?? item.slot} · {modeLabel(item.mode)}</small>
        <span>{money(item.cost_usd)} · {money(item.cost_cny, yuan)}{item.latency_ms != null && ' · ' + (item.latency_ms / 1000).toFixed(1) + ' 秒'}</span>
      </li>)}</ol>
    </details>}
  </section>;
}
const noCalls = {calls:0, known_cost_usd:0, known_cost_cny:0, unknown_cost_calls:0, input_tokens:0, output_tokens:0};
const emptyPool = {...noCalls, by_provider: {openai:noCalls, gemini:noCalls, bailian:noCalls}};
export function UsagePanel({desk, label}: {desk?: string; label?: string}) {
  const {data, error, loading, refresh} = useRouting();
  const pool = desk ? (data?.usage.by_desk ? data.usage.by_desk[desk] ?? emptyPool : undefined) : data?.usage;
  return <>{data && pool && <UsageBreakdown usage={pool} mode={data.mode} title={label ? label+' · 分池用量' : undefined}/>}
    {data && !pool && <p role="status">当前网关尚未提供分工作台统计。</p>}
    {(error || loading) && <p role="status">{error || '正在核对本机用量…'}</p>}
    <div className="umi-actions"><button type="button" className="mwb-btn-secondary" disabled={loading} onClick={() => void refresh()}>刷新用量</button></div>
  </>;
}
function RouteEditor({data, slot, refresh}: {data: Routing; slot: string; refresh: () => Promise<void>}) {
  const route = data.slots[slot];
  const [choice, setChoice] = useState<ModelChoice>({provider: route.provider, model: route.model});
  const [catalog, setCatalog] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const providers = Object.entries(data.providers).filter(([id, value]) => (value.enabled || id === route.provider) && !value.emergency_only);
  const options = (provider: string) => {
    const curated = routeChoices(route).filter(value => value.provider === provider).map(value => value.model);
    const listed = [...(catalog[provider] ?? []), ...(data.providers[provider]?.models ?? [])]
      .filter(model => slot === 'AUDIO_TRANSCRIBE' ? /transcrib|speech.to.text/i.test(model) : !/transcrib|speech.to.text/i.test(model));
    return Array.from(new Set([...curated, ...listed]));
  };
  const saved = choiceKey(choice) === choiceKey(route);
  async function loadCatalog() {
    setBusy(true); setMessage(''); setError('');
    try {
      const result = await umiRequest<{provider: string; models: string[]; mode: string}>('ai/models', {provider: choice.provider});
      setCatalog(previous => ({...previous, [result.provider]: result.models}));
      setMessage(modeLabel(result.mode) + ' · 已读取 ' + result.models.length + ' 个模型。');
    } catch (reason) {setError(describeError(reason));}
    finally {setBusy(false);}
  }
  async function save() {
    setBusy(true); setMessage(''); setError('');
    try {
      await umiRequest('ai/routing', {slot, ...choice});
      await refresh();
      setMessage('已保存本槽位默认模型。');
    } catch (reason) {setError(describeError(reason));}
    finally {setBusy(false);}
  }
  const rate = route.pricing;
  return <section className="umi-ai-section">
    <dl className="mwb-kv-grid">
      <div><dt>当前默认模型</dt><dd>{route.model}</dd></div>
      <div><dt>默认模型价格 / 百万词元</dt><dd>输入 {money(rate.input)} · 输出 {money(rate.output)}</dd></div>
    </dl>
    <label className="mwb-field">服务商<select disabled={busy} value={choice.provider} onChange={event => {
      const provider = event.target.value;
      setChoice({provider, model: options(provider)[0] ?? ''}); setMessage(''); setError('');
    }}>{providers.map(([id]) => <option key={id} value={id}>{providerLabels[id] ?? id}</option>)}</select></label>
    <label className="mwb-field">槽位默认模型<select aria-label="槽位默认模型" value={choice.model} disabled={busy} onChange={event => {setChoice({...choice, model: event.target.value}); setMessage(''); setError('');}}>
      {!choice.model && <option value="">请选择模型</option>}
      {options(choice.provider).map(model => <option key={model} value={model}>{model}</option>)}
    </select></label>
    <button type="button" className="mwb-btn-secondary" disabled={busy || !choice.provider} onClick={() => void loadCatalog()}>测试连接并拉取最新模型</button>
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
    <div className="mwb-decision-bar umi-actions"><button type="button" className="mwb-btn-primary" disabled={saved || busy || !choice.model} onClick={() => void save()}>保存默认模型</button></div>
  </section>;
}
export function RoutingPanel() {
  const {data, error, loading, refresh} = useRouting();
  const [tab, setTab] = useState<'routes' | 'usage'>('routes');
  const [selected, setSelected] = useState('FAST_TRIAGE');
  if (!data) return <><p role="status">{error || '正在读取模型路由…'}</p>{!loading && <button type="button" className="mwb-btn-secondary" onClick={() => void refresh()}>重新读取模型</button>}</>;
  const slot = Object.hasOwn(data.slots, selected) ? selected : Object.keys(data.slots)[0];
  return <><section className="mwb-brief-card umi-privacy-audit"><h3>最高保密与零训练主权状态卡</h3>
    {data.privacy_audit ? <dl className="mwb-kv-grid">{data.privacy_audit.checks.map(check=>
      <div key={check.id}><dt>{check.label} · {({enforced:'已启用',observed:'已核对',unverified:'待核验',warning:'需检查'} as Record<string,string>)[check.status]??'未知'}</dt><dd>{check.detail}</dd></div>)}</dl>
      : <p role="status">网关尚未返回自检记录。</p>}</section>
    <div className="umi-choice" role="group" aria-label="模型设置分组">
    <button type="button" aria-pressed={tab === 'routes'} onClick={() => setTab('routes')}>槽位模型</button>
    <button type="button" aria-pressed={tab === 'usage'} onClick={() => setTab('usage')}>额度流水</button>
  </div>{tab === 'usage' ? <><UsageBreakdown usage={data.usage} mode={data.mode}/><button type="button" className="mwb-btn-secondary" disabled={loading} onClick={() => void refresh()}>刷新用量</button></> : <>
    <label className="mwb-field">业务槽位<select value={slot ?? ''} onChange={event => setSelected(event.target.value)}>{Object.keys(data.slots).map(key => <option key={key} value={key}>{slotLabels[key] ?? key}</option>)}</select></label>
    {slot && <RouteEditor key={slot} data={data} slot={slot} refresh={refresh}/>}
  </>}</>;
}

const personaSlot: Record<string, string> = {
  '私人大管家': 'FAST_TRIAGE', '商业红队': 'DEEP_REASONING_AND_LEGAL', '谈判幕僚': 'BILINGUAL_COPY_AND_ROLEPLAY', '复盘助手': 'DEEP_REASONING_AND_LEGAL',
};
function BriefArchive({title, body}: {title: string; body: string}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState('');
  const [error, setError] = useState('');
  async function save() {
    if (busy || !confirming) return;
    setBusy(true); setError('');
    try {
      const archived = await umiRequest<{path: string}>('vault/archive', {kind:'brief', title, body, confirmed:true});
      setReceipt(archived.path);
    } catch (reason) {setError(describeError(reason));}
    finally {setBusy(false);}
  }
  if (receipt) return <p role="status">已归档至 {receipt}</p>;
  return <><div className="umi-actions">{confirming ? <>
    <button type="button" className="mwb-btn-primary" disabled={busy} onClick={() => void save()}>{busy ? '正在归档…' : '确认归档这份简报'}</button>
    <button type="button" className="mwb-btn-secondary" disabled={busy} onClick={() => {setConfirming(false);setError('');}}>取消</button>
  </> : <button type="button" className="mwb-btn-secondary" onClick={() => setConfirming(true)}>归档这份简报</button>}</div>
    {error && <p role="alert">{error}</p>}</>;
}
export function PersonaBrief({period, persona}: {period: string; persona: string}) {
  const {selector, ready, override} = useRunModel(personaSlot[persona]);
  const [results, setResults] = useState<(AiRunResult & {id: string})[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function generate() {
    if (busy || !ready) return;
    setBusy(true); setError('');
    try {
      const reply = await umiRequest<AiRunResult>('ai/run', {action: 'brief', input: {period}, ...(override && {override})});
      const item = {...reply,id:crypto.randomUUID()};
      setResults(previous => [item, ...previous.slice(0, 1)]);
    } catch (reason) {setError(describeError(reason));}
    finally {setBusy(false);}
  }
  const title = persona + ' · ' + (period === 'evening' ? '晚间' : '早间') + '简报';
  return <section className="umi-ai-section" aria-label="分身简报">
    <h3>{title}</h3>
    {results.map((reply, index) => <article className="mwb-brief-card" key={reply.id}>
      <h4>{index === 0 ? '本次简报' : '上次简报'}</h4><ActualModelBadge result={reply}/><AiText text={reply.text}/>
      <BriefArchive title={title} body={reply.text}/>
    </article>)}
    {error && <p role="alert">{error}</p>}
    <div className="mwb-decision-bar umi-actions">{selector}<button type="button" className="mwb-btn-primary" disabled={busy || !ready} onClick={() => void generate()}>{busy ? '正在生成…' : results.length ? '重新生成简报' : '生成分身简报'}</button></div>
  </section>;
}
