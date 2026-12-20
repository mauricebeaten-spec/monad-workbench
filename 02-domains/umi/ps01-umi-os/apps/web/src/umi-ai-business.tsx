import {useId,useRef,useState,type ReactNode} from 'react';
import {ActualModelBadge,useRunModel,umiRequest,type AiRunResult} from './umi-ai-controls';
import {AiText} from './umi-ai-text';

const deep='DEEP_REASONING_AND_LEGAL',bilingual='BILINGUAL_COPY_AND_ROLEPLAY';
const message=(e:unknown)=>e instanceof Error?e.message:'本次请求未完成。';
function Disclosure({label,children}:{label:string;children:ReactNode}){
  const [open,setOpen]=useState(false),id=useId();
  return <section><button type="button" className="mwb-cluster-toggle dt-btn" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>{label}</button>
    <div id={id} hidden={!open}>{children}</div></section>;
}
function Result({result}:{result:AiRunResult}){
  return <article className="mwb-brief-card umi-ai-answer"><ActualModelBadge result={result}/><AiText text={result.text}/></article>;
}
export function AiReview({action,input,label}:{action:'red'|'mirror';input:Record<string,string>;label:string}){
  const model=useRunModel(deep);
  const [result,setResult]=useState<AiRunResult>(),[previous,setPrevious]=useState<AiRunResult>(),[pending,setPending]=useState(false),[error,setError]=useState('');
  const signature=JSON.stringify(input),last=useRef(''),busy=useRef(false);
  async function run(){
    if(busy.current)return;
    setError('');setPending(true);busy.current=true;
    try{
      const fresh=await umiRequest<AiRunResult>('ai/run',{action,input:{...input,confirmed:true},override:model.override});
      setPrevious(last.current===signature?result:undefined);last.current=signature;setResult(fresh);
    }catch(e){setError(message(e));}finally{setPending(false);busy.current=false;}
  }
  return <section className="umi-panel-form">
    <div className="umi-actions">{model.selector}<button type="button" className="dt-btn dt-primary" disabled={pending||!model.ready}
      onClick={()=>void run()}>{pending?'正在生成…':result&&last.current===signature?'用所选模型重跑':label}</button></div>
    {error&&<p role="alert">{error}</p>}
    {result&&last.current===signature&&<><Result result={result}/>
      {previous&&<Disclosure label="对照上一次结果"><Result result={previous}/></Disclosure>}</>}
  </section>;
}

type Round=AiRunResult&{reply:string;boundary:{crossed:boolean;points:number;feedback:string;role:string;criterion:string;criterionMet:boolean};prior?:AiRunResult};
export function AskForReview({action}:{action:'red'|'mirror'}){
  const [judgment,setJudgment]=useState('');
  const label=action==='red'?'请红队质询':'检查机会成本';
  return <Disclosure label={action==='red'?'用临时假设做红队质询':'用临时判断照思维镜'}>
    <label className="umi-field">要检验的业务判断<textarea rows={2} maxLength={1000} value={judgment} onChange={e=>setJudgment(e.target.value)} placeholder="如试错上限 10 万元，前期投入 3.5 万元，回款推迟会怎样？"/></label>
    <small>模型可分析投入量级和止损假设。发送前会遮去可识别的合作方全称及联系方式。</small>
    {judgment.trim()&&<AiReview action={action} label={label} input={{judgment}}/>}
  </Disclosure>;
}
export function LiveDialogue(){
  const model=useRunModel(bilingual);
  const [scene,setScene]=useState('买方要求进一步让步，希望双方先约定一场小范围试行。');
  const [draft,setDraft]=useState(''),[rounds,setRounds]=useState<Round[]>([]),[error,setError]=useState(''),[pending,setPending]=useState(false);
  const busy=useRef(false);
  async function run(rerun:boolean){
    const last=rounds.at(-1),reply=rerun?last?.reply:draft.trim();
    if(busy.current||!reply)return;
    const history=rerun?rounds.slice(0,-1):rounds;
    setPending(true);setError('');busy.current=true;
    try{
      const row=await umiRequest<Round>('ai/run',{action:'dialogue',input:{scene,message:reply,confirmed:true,history:history.slice(-4).map(r=>({reply:r.reply,opponent:r.text.slice(0,640)}))},override:model.override});
      const prior=rerun&&last?{...last,prior:undefined}:undefined;
      setRounds([...history,{...row,reply,prior}]);if(!rerun)setDraft('');
    }catch(e){setError(message(e));}finally{setPending(false);busy.current=false;}
  }
  const last=rounds.at(-1),prior=last?.prior;
  return <section className="umi-panel-form" aria-label="实时双语谈判">
    <h3>实时双语谈判</h3>
    <label className="umi-field">自定义对话场景<input maxLength={180} value={scene} disabled={pending||!!last} onChange={e=>setScene(e.target.value)}/></label>
    {last&&<><p>第 {rounds.length} 轮 · 你的回应</p><p>{last.reply}</p>
      <p>{last.boundary.role} · {last.boundary.criterion}（{last.boundary.criterionMet?'已回应':'待回应'}）</p>
      {last.boundary.crossed&&<p role="alert">越权承诺 · 权限边界得分归零。{last.boundary.feedback}</p>}
      {prior&&<dl className="mwb-kv-grid" aria-label="同一轮模型对照">
        <div className="mwb-kv-item"><dt>上一版</dt><dd>{prior.model_used}<br/>{(prior.latency_ms/1000).toFixed(1)} 秒</dd></div>
        <div className="mwb-kv-item"><dt>当前版本</dt><dd>{last.model_used}<br/>{(last.latency_ms/1000).toFixed(1)} 秒</dd></div>
      </dl>}
      <Result result={last}/>
      {prior&&<Disclosure label="上一版对手回应"><Result result={prior}/></Disclosure>}
      {rounds.length>1&&<Disclosure label={'前 '+(rounds.length-1)+' 轮'}>{rounds.slice(0,-1).map((r,i)=><article key={i}><h4>第 {i+1} 轮</h4><p>{r.reply}</p><Result result={r}/>{r.prior&&<Disclosure label={'第 '+(i+1)+' 轮上一版对手回应'}><Result result={r.prior}/></Disclosure>}</article>)}</Disclosure>}</>}
    <label className="umi-field">你的中文或英文回复<textarea rows={2} maxLength={480} value={draft} disabled={pending} onChange={e=>setDraft(e.target.value)} placeholder="请先说明贵方最在意的交付结果。"/></label>
    <small>所选模型只接收本次练习场景和最近几轮对话，可练习报价压价、合同条款、渠道账期或跨文化商务谈判。</small>
    <div className="umi-actions">{model.selector}<button type="button" className="dt-btn dt-primary" disabled={pending||!model.ready||!scene.trim()||!draft.trim()} onClick={()=>void run(false)}>{pending?'对手正在回应…':last?'继续下一轮':'开始谈判'}</button>
      {last&&<><button className="dt-btn" disabled={pending||!model.ready} onClick={()=>void run(true)}>重跑本轮</button><button className="dt-btn" disabled={pending} onClick={()=>{setRounds([]);setDraft('');setError('');}}>重新设定场景</button></>}</div>
    {error&&<p role="alert">{error}</p>}
  </section>;
}

type Transcript=AiRunResult&{title:string;category:string;usage?:{audio_seconds:number|null;cost_usd:number|null;cost_cny:number|null;fx_rate_used:number|null}};
export function AiVoice({recording,transcript}:{recording:()=>ArrayBuffer|null;transcript:(value:string)=>void}){
  const model=useRunModel('AUDIO_TRANSCRIBE'),input=useRef<HTMLInputElement>(null),busy=useRef(false);
  const [source,setSource]=useState<File|undefined>(),[result,setResult]=useState<Transcript>(),[notice,setNotice]=useState(''),[pending,setPending]=useState(false),[reviewed,setReviewed]=useState(false),[inserted,setInserted]=useState(false);
  async function transcribe(file:File){
    if(busy.current||!reviewed)return;
    if(!file.size||file.size>6*1024*1024){setNotice('请选择 6 MB 以内的音频。');return;}
    setNotice('');setPending(true);busy.current=true;setSource(file);setResult(undefined);
    try{
      const type=file.type.split(';')[0],mime=({'audio/x-wav':'audio/wav','audio/x-m4a':'audio/mp4','video/mp4':'audio/mp4','video/webm':'audio/webm'} as Record<string,string>)[type]??type;
      const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(Error('无法读取音频'));reader.readAsDataURL(file);});
      const row=await umiRequest<Transcript>('ai/transcribe',{mime,data,confirmed:true,override:model.override});setResult(row);setInserted(false);
    }catch(e){setNotice(message(e));}finally{setPending(false);busy.current=false;}
  }
  return <section className="umi-panel-form" aria-label="模型听写">
    <h3>中英语音听写</h3><small>录音先留在设备。选取音频或点「转写这段录音」后，音频才会发往所选模型。</small>
    <label className="umi-check"><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/> 已确认音频可交给所选模型，不含证件、密钥或受限业务资料</label>
    <div className="umi-actions">{model.selector}
      <input hidden type="file" accept="audio/*,.wav,.m4a,.webm,.mp3,.ogg,.flac" ref={input} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void transcribe(f);}}/>
      <button className="dt-btn" disabled={pending||!reviewed||!model.ready} onClick={()=>input.current?.click()}>选择音频并转写</button>
      <button className="dt-btn" disabled={pending||!reviewed||!model.ready||!recording()} onClick={()=>{const b=recording();if(b)void transcribe(new File([b],'recording.wav',{type:'audio/wav'}));}}>转写这段录音</button>
      {source&&<button className="dt-btn" disabled={pending||!reviewed||!model.ready} onClick={()=>void transcribe(source)}>用所选模型重听</button>}</div>
    {pending&&<p role="status">正在处理…</p>}{result&&<><ActualModelBadge result={result}/><p>建议分类 · {result.category}</p>
      <p>{result.text}</p>
      {result.usage?.cost_usd!=null&&result.usage.cost_cny!=null&&<p className="mwb-brief-card">听写计费 · {result.usage.audio_seconds} 秒 · ${Number(result.usage.cost_usd.toPrecision(9))} · ¥{Number(result.usage.cost_cny.toPrecision(9))}（汇率 {result.usage.fx_rate_used}）</p>}
      <button className="dt-btn dt-primary" disabled={pending||inserted} onClick={()=>{transcript(result.text);setInserted(true);}}>{inserted?'已填入下方捕获正文':'填入下方捕获正文'}</button></>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
