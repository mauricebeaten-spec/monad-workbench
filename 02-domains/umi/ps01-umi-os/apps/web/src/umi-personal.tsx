import {useCallback, useEffect, useRef, useState} from 'react';
import {RecordCard,displayReference} from './umi-records';
import {AiVoice} from './umi-ai-business';
import {TaskExtractor} from './umi-semantic-loops';
import {recordVoice, voiceMessage} from './today-voice';
// @ts-expect-error The same small, dependency-free ESM validator guards the Node endpoint.
import {privateAlias, privateText, privacyAdvice} from '../../../local/c03/privacy.mjs';

type Options = Record<string, string>;
type Call = (action:string, input?:Record<string, unknown>) => Promise<any>;
type PanelProps = {call:Call; refresh:() => void | Promise<void>};
type Pointer = {id:string; version:number};
type Contact = Pointer & {alias:string; background:string; promise:string; followUp:string; tags:string[]; reminder?:string};
type Capture = Pointer & {source:'text'|'voice'; category:string; text:string; day:string};
const point = ({id, version}:Pointer) => ({id, version});

function errorMessage(error:unknown) {
  const e = error as {code?:string; message?:string};
  const code = String(e?.code || e?.message || '');
  const messages:Options = {
    PRIVACY_BLOCKED:'请检查凭证、证件号码和企业受限资料。',
    VERSION_CONFLICT:'另一处已经更新这条记录。请重新打开最新版本后再编辑。',
    ALIAS_IN_USE:'这个称呼已有联系卡。可打开原卡，或补充能区分两人的称呼。',
    PREVIEW_STALE:'草稿内容有变化，请重新预览后再审定。',
    NOT_FOUND:'这条记录已经找不到，请刷新列表。',
    CONFIRM_REQUIRED:'请先核对并确认内容。', INPUT:'请检查称呼、日期和必填项。'
  };
  const key = Object.keys(messages).find(item => code.includes(item));
  return key ? messages[key] : '本地工作台未完成这次操作，请稍后重试。';
}

function useShelf<T>(action:string, {call, refresh}:PanelProps) {
  const [data, setData] = useState<T | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(false), lock = useRef(false);
  const currentCall = useRef(call);
  currentCall.current = call;
  const reload = useCallback(async () => {
    const result = await currentCall.current(action, {});
    if (active.current) setData(result);
  }, [action]);
  useEffect(() => {
    active.current = true;
    void reload().catch(e => { if (active.current) setNotice(errorMessage(e)); });
    return () => { active.current = false; };
  }, [reload]);
  async function run(work:() => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setNotice('');
    try { await work(); }
    catch (e) { if (active.current) setNotice(errorMessage(e)); }
    finally { lock.current = false; if (active.current) setBusy(false); }
  }
  async function updated(message:string) {
    const results = await Promise.allSettled([reload(), Promise.resolve().then(refresh)]);
    if (active.current) setNotice(message + (results.some(r => r.status === 'rejected') ? ' 列表暂未刷新，请重新打开。' : ''));
  }
  return {data, busy, notice, setNotice, reload, run, updated};
}

function Picker({label, value, options, change}:{label:string; value:string; options:Options; change:(value:string) => void}) {
  return <label className="umi-field">{label}<select value={value} onChange={e => change(e.target.value)}>
    {Object.entries(options).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
  </select></label>;
}

function Markdown({body}:{body:string}) {
  return <section aria-label="Markdown 预览"><h3>Markdown 预览</h3>
    <pre className="umi-markdown" style={{whiteSpace:'pre-wrap', overflowWrap:'anywhere'}}>{displayReference(body)}</pre>
  </section>;
}

function Status({text}:{text:string}) {
  return text ? <p role="status" className="umi-panel-status">{text}</p> : null;
}

const reasonNames:Options = {identity:'证件或银行卡号', credential:'疑似明文凭证', control:'控制字符',
  enterprise:'企业受限资料', length:'超长文字', empty:'空白内容'};
type Advice = {start:number; end:number; reason:string; suggestion:string};
function PrivacyHint({value, max = 240, rewrite}:{value:string; max?:number; rewrite:(v:string) => void}) {
  const [advice, setAdvice] = useState<Advice | null>(null);
  useEffect(() => {
    setAdvice(null);
    const timer = window.setTimeout(() => setAdvice(value.trim() ? privacyAdvice(value, {max}) : null), 300);
    return () => window.clearTimeout(timer);
  }, [value, max]);
  if (!advice) return null;
  return <aside className="umi-panel-status" aria-label="本机脱敏检查">
    <p>规范化文字第 {advice.start+1} 至 {Math.max(advice.start+1,advice.end)} 字含{reasonNames[advice.reason] || '未识别内容'}。原文留在输入框，可直接修改。</p>
    {advice.suggestion && <><p>可选改写 · {advice.suggestion}</p>
      <button type="button" className="dt-btn" onClick={() => rewrite(advice.suggestion)}>采用这段改写</button></>}
  </aside>;
}

const emptyContact = ():Contact => ({id:crypto.randomUUID(), version:0, alias:'', background:'', promise:'', followUp:'', tags:[]});
const reminderNames:Options = {overdue:'已过提醒日', today:'今天联系', scheduled:'下次联系', none:'未设提醒'};

function CrmPanel(props:PanelProps) {
  const shelf = useShelf<{items:Contact[]; tags:Options}>('crm.list', props);
  const [editing, setEditing] = useState<Contact | null>(null);
  const [preview, setPreview] = useState('');
  const [dirty, setDirty] = useState(false);
  function open(item:Contact) { setEditing({...item, tags:[...item.tags]}); setPreview(''); setDirty(false); shelf.setNotice(''); }
  function field(patch:Partial<Contact>) {
    setEditing(current => current && {...current, ...patch}); setDirty(true); setPreview('');
  }
  async function submit() {
    if (!editing) return;
    const {alias, background, promise, followUp, tags} = editing;
    const result = await props.call('crm.save', {...point(editing), alias:privateAlias(alias),
      background:privateText(background), promise:privateText(promise, {optional:true}), followUp, tags});
    setEditing(result.item); setDirty(false);
    await shelf.updated('私人联系卡已保存。');
  }
  return <div className="umi-panel-form">
    <Status text={shelf.notice}/>
    {!editing && <>
      <button type="button" className="dt-btn" onClick={() => open(emptyContact())}>新增私人联系人</button>
      {!shelf.data && !shelf.notice && <p role="status">正在读取联系人…</p>}
      {shelf.data?.items.length === 0 && <p>还没有联系人。可先记下一位书友和下次联系日期。</p>}
      {shelf.data?.items.map(item => <RecordCard key={item.id} label={item.alias} onOpen={()=>open(item)}
        items={[['认识背景',item.background],['私人承诺',item.promise],['下次联系',item.followUp],['提醒',reminderNames[item.reminder || 'none']]]}/>)}
    </>}
    {editing && <form className="umi-panel-form" onSubmit={e => {e.preventDefault(); void shelf.run(submit);}}>
      <button type="button" className="dt-btn" disabled={shelf.busy} onClick={() => {setEditing(null); setPreview(''); shelf.setNotice('');}}>返回联系人列表</button>
      <label className="umi-field">私人称呼<input value={editing.alias} onChange={e => field({alias:e.target.value})} required maxLength={64}
        placeholder="如老张、深圳王总或 Alex Chen" autoComplete="off"/></label>
      <p className="umi-field-hint">按你平时的叫法填写，原有的编号称呼也可以继续使用。</p>
      <label className="umi-field">认识背景<textarea value={editing.background} onChange={e => field({background:e.target.value})}
        required maxLength={240} rows={2} placeholder="在社区读书会认识。"/></label>
      <PrivacyHint value={editing.background} rewrite={background => field({background})}/>
      <label className="umi-field">私人承诺<textarea value={editing.promise} onChange={e => field({promise:e.target.value})}
        maxLength={240} rows={2} placeholder="下周一起整理读书笔记。"/></label>
      <PrivacyHint value={editing.promise} rewrite={promise => field({promise})}/>
      <label className="umi-field">下次联系日期<input type="date" value={editing.followUp} onChange={e => field({followUp:e.target.value})}/></label>
      <div role="group" aria-label="脱敏标签"><span>脱敏标签</span><div className="umi-actions">
        {Object.entries(shelf.data?.tags || {}).map(([key, label]) => <button key={key} type="button" className="dt-btn"
          aria-pressed={editing.tags.includes(key)} onClick={() => field({tags:editing.tags.includes(key) ? editing.tags.filter(k => k !== key) : [...editing.tags, key]})}>{label}</button>)}
      </div></div>
      <div className="umi-actions"><button className="dt-btn" type="submit" disabled={shelf.busy}>保存联系人</button>
        {editing.version > 0 && !dirty && <>
          <button type="button" className="dt-btn" disabled={shelf.busy} onClick={() => void shelf.run(async () => {
            setPreview((await props.call('crm.preview', point(editing))).body);
          })}>预览人脉卡</button>
          <button type="button" className="dt-btn" disabled={shelf.busy} onClick={() => void shelf.run(async () => {
            const result = await props.call('crm.archive', point(editing)); setPreview(result.body); shelf.setNotice('人脉卡已归档到 Obsidian');
          })}>导出到 Obsidian</button>
        </>}
      </div>
    </form>}
    {preview && <Markdown body={preview}/>}
  </div>;
}

type LocalResult = {isFinal:boolean; 0:{transcript:string}};
type LocalSpeech = {
  lang:string; continuous:boolean; interimResults:boolean; processLocally:boolean;
  onresult:((event:{resultIndex:number; results:ArrayLike<LocalResult>}) => void) | null;
  onend:(() => void) | null; onerror:(() => void) | null;
  start:() => void; stop:() => void; abort:() => void;
};
type LocalSpeechClass = {new():LocalSpeech; available?:(options:{langs:string[]; processLocally:true}) => Promise<string>};
function speechApi() {
  const w = window as typeof window & {SpeechRecognition?:LocalSpeechClass; webkitSpeechRecognition?:LocalSpeechClass};
  return w.SpeechRecognition || w.webkitSpeechRecognition;
}

function VoiceCapture({transcript, used}:{transcript:(text:string) => void; used:() => void}) {
  const [mode, setMode] = useState<'idle'|'opening'|'recording'|'finishing'|'dictating'>('idle');
  const [canDictate, setCanDictate] = useState(false), [clipSeconds, setClipSeconds] = useState(0), [notice, setNotice] = useState('');
  const [playing, setPlaying] = useState(false);
  const recorder = useRef<ReturnType<typeof recordVoice> | null>(null), speech = useRef<LocalSpeech | null>(null);
  const clip = useRef<ArrayBuffer | null>(null), playback = useRef<AudioContext | null>(null), alive = useRef(false);
  function stopPlayback() {
    const player = playback.current; playback.current = null;
    if (player && player.state !== 'closed') void player.close().catch(() => {});
    if (alive.current) setPlaying(false);
  }
  function discardClip() {
    stopPlayback(); clip.current = null;
    if (alive.current) setClipSeconds(0);
  }
  async function playClip() {
    if (!clip.current || playing) return;
    const Audio = window.AudioContext || (window as typeof window & {webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
    if (!Audio) return;
    const player = new Audio();
    playback.current = player; setPlaying(true);
    try {
      await player.resume();
      if (playback.current !== player || !clip.current) return;
      const data = await player.decodeAudioData(clip.current.slice(0));
      if (playback.current !== player) return;
      const node = player.createBufferSource(); node.buffer = data; node.connect(player.destination);
      node.onended = () => {if (playback.current === player) stopPlayback();}; node.start();
    } catch {if (playback.current === player) {stopPlayback(); setNotice('设备无法播放本次录音，可以重新录音或手动输入。');}}
  }
  function stopInput() {
    stopPlayback();
    const r = recorder.current; recorder.current = null; r?.dispose();
    const s = speech.current; speech.current = null;
    if (s) {s.onend = null; s.onerror = null; s.onresult = null; try {s.abort();} catch {/* already stopped */}}
    if (alive.current) setMode('idle');
  }
  useEffect(() => {
    alive.current = true;
    const api = speechApi();
    if (api?.available) void api.available({langs:['zh-CN'], processLocally:true}).then(status => {
      if (alive.current && status === 'available') setCanDictate('processLocally' in new api());
    }).catch(() => {});
    const hide = () => {if (document.hidden) stopInput();};
    document.addEventListener('visibilitychange', hide); window.addEventListener('pagehide', stopInput);
    return () => {
      alive.current = false; document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', stopInput);
      stopInput(); discardClip();
    };
  }, []);
  async function finish() {
    const r = recorder.current; if (!r) return;
    setMode('finishing');
    try {
      const take = await r.finish();
      if (r !== recorder.current || !alive.current) return;
      const bytes = Uint8Array.from(atob(take.audio), char => char.charCodeAt(0));
      discardClip(); clip.current = bytes.buffer;
      setClipSeconds(Math.max(1,Math.round(take.seconds))); used(); setNotice('录音已留在此抽屉。请回听并在下方写出要保留的文字。');
    } catch (e) {if (r === recorder.current && alive.current) setNotice(voiceMessage(e));}
    finally {if (r === recorder.current) {recorder.current = null; if (alive.current) setMode('idle');}}
  }
  function begin() {
    if (recorder.current || speech.current) return;
    stopPlayback(); setNotice(''); setMode('opening');
    try {
      const r = recordVoice({deviceId:'', onDefault:() => {}, onLevel:() => {}, onLimit:() => void finish(),
        onInterrupted:() => {stopInput(); setNotice('麦克风已中断，可重新录音或改用文字。');}});
      recorder.current = r;
      void r.ready.then(() => {if (alive.current && recorder.current === r) setMode('recording');}).catch(e => {
        if (recorder.current === r && alive.current) {stopInput(); setNotice(voiceMessage(e));}
      });
    } catch (e) {stopInput(); setNotice((e as Error)?.message === 'VOICE_UNSUPPORTED' ? '当前设备无法使用浏览器录音，请直接输入文字。' : voiceMessage(e));}
  }
  function dictate() {
    const api = speechApi();
    if (!api?.available || !canDictate || recorder.current || speech.current) return;
    setNotice('');
    try {
      const s = new api();
      if (!('processLocally' in s)) throw Error();
      s.processLocally = true;
      if (s.processLocally !== true) throw Error();
      s.lang = 'zh-CN'; s.continuous = false; s.interimResults = false;
      s.onresult = event => {
        if (speech.current !== s || !alive.current) return;
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal && event.results[i][0]?.transcript.trim()) transcript(event.results[i][0].transcript.trim());
        }
      };
      s.onerror = () => {if (speech.current === s) {stopInput(); setNotice('本机听写未完成，可录音回听并手动输入。');}};
      s.onend = () => {if (speech.current === s) {speech.current = null; if (alive.current) setMode('idle');}};
      speech.current = s; s.start(); setMode('dictating');
    } catch {stopInput(); setNotice('本机听写不可用，可录音回听并手动输入。');}
  }
  return <section className="umi-panel-form" aria-label="本机录音">
    <div className="umi-actions">
      {mode === 'idle' && <button type="button" className="dt-btn" onClick={begin}>在设备上录音</button>}
      {mode === 'opening' && <button type="button" className="dt-btn" onClick={stopInput}>取消启用麦克风</button>}
      {mode === 'recording' && <button type="button" className="dt-btn" onClick={() => void finish()}>结束录音并回听</button>}
      {mode === 'finishing' && <span role="status">正在准备回听…</span>}
      {canDictate && mode === 'idle' && <button type="button" className="dt-btn" onClick={dictate}>使用本机中文听写</button>}
      {mode === 'dictating' && <button type="button" className="dt-btn" onClick={() => speech.current?.stop()}>结束听写</button>}
    </div>
    <p className="umi-field-hint">{canDictate ? '此浏览器报告已安装本机中文语言包，可先听写再校订。' : '此浏览器尚未确认可用的本机中文听写。可在设备上录音，再回听整理。'} 每段最长 45 秒。</p>
    {clipSeconds > 0 && <div className="umi-actions"><button type="button" className="dt-btn" disabled={mode !== 'idle'}
      onClick={() => playing ? stopPlayback() : void playClip()}>{playing ? '停止回听' : '回听设备录音'} · {clipSeconds} 秒</button>
      <button type="button" className="dt-btn" onClick={discardClip}>清除这段录音</button></div>}
    <Status text={notice}/>
    <AiVoice recording={()=>clip.current} transcript={transcript}/>
  </section>;
}

function CapturePanel(props:PanelProps) {
  const shelf = useShelf<{items:Capture[]; categories:Options}>('capture.list', props);
  const [draft, setDraft] = useState<Pointer>(() => ({id:crypto.randomUUID(), version:0}));
  const [category, setCategory] = useState('idea'), [text, setText] = useState('');
  const [source, setSource] = useState<'text'|'voice'>('text'), [voiceOpen, setVoiceOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false), [preview, setPreview] = useState('');
  function changed() {setConfirmed(false); setPreview(''); shelf.setNotice('');}
  function startNew() {
    setDraft({id:crypto.randomUUID(), version:0}); setCategory('idea'); setText(''); setSource('text'); setVoiceOpen(false); changed();
  }
  function captureFields() {return {source, category, text:privateText(text, {max:6000})};}
  async function archive() {
    const result = await props.call('capture.save', {...draft, ...captureFields(), confirmed, archive:true});
    setDraft(point(result.item)); setPreview(result.body); setVoiceOpen(false);
    await shelf.updated('已归档到 Obsidian');
  }
  return <div className="umi-panel-form">
    <Status text={shelf.notice}/>
    <div className="umi-actions">
      <button type="button" className="dt-btn" aria-expanded={voiceOpen} onClick={() => setVoiceOpen(open => !open)}>{voiceOpen ? '收起录音' : '语音捕获'}</button>
      {(draft.version > 0 || text) && <button type="button" className="dt-btn" onClick={startNew}>新建捕获</button>}
    </div>
    {voiceOpen && <VoiceCapture used={() => {setSource('voice'); changed();}} transcript={snippet => {
      setSource('voice'); setText(current => (current ? current+' ' : '')+snippet); changed();
    }}/>}
    <Picker label="捕获分类" value={category} options={shelf.data?.categories || {idea:'灵感'}}
      change={value => {setCategory(value); changed();}}/>
    <label className="umi-field">{source === 'voice' ? '校订后的语音文字' : '要保留的文字'}
      <textarea rows={4} maxLength={6000} value={text} placeholder="今天读完一本书，想整理读书笔记。"
        onChange={e => {setText(e.target.value); changed();}}/>
    </label>
    <PrivacyHint value={text} max={6000} rewrite={v => {setText(v); changed();}}/>
    <TaskExtractor source={text}/>
    <p className="umi-field-hint">保留私人活动和思考，如「先做小范围试行，再记录反馈」。可以记录私人称呼、行业观察和试错设想。</p>
    <label className="umi-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/> 我已核对这段文字并确认归档</label>
    <div className="umi-actions">
      <button type="button" className="dt-btn" disabled={shelf.busy || !text.trim()} onClick={() => void shelf.run(async () => {
        setPreview((await props.call('capture.preview', captureFields())).body);
      })}>预览捕获卡</button>
      <button type="button" className="dt-btn" disabled={shelf.busy || !confirmed || !text.trim()} onClick={() => void shelf.run(archive)}>确认并归档到 Obsidian</button>
    </div>
    {preview && <Markdown body={preview}/>}
    {Boolean(shelf.data?.items.length) && <section><h3>已保存的捕获</h3>
      {shelf.data?.items.map(item => <article key={item.id} className="dt-note tone-notes">
        <time>{item.day}</time> · {shelf.data?.categories[item.category]} · {item.source === 'voice' ? '语音' : '文字'}
        <p>{item.text}</p><button type="button" className="dt-btn" disabled={shelf.busy} onClick={() => void shelf.run(async () => {
          const result = await props.call('capture.archive', point(item)); setPreview(result.body); shelf.setNotice('已归档到 Obsidian');
        })}>导出这条捕获</button>
      </article>)}
    </section>}
  </div>;
}

export function PersonalPanel(props:PanelProps & {view:'crm'|'capture'}) {
  if (props.view === 'crm') return <CrmPanel {...props}/>;
  return <CapturePanel {...props}/>;
}

export {PrivacyHint as PrivateTextHint};
