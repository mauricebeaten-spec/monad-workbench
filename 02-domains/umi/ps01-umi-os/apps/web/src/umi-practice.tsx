import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {AiReview,AskForReview,LiveDialogue} from './umi-ai-business';
import {RecordCard,RecordFacts,displayReference} from './umi-records';

type Call = (action:string,input?:Record<string,unknown>)=>Promise<any>;
type Ports = {call:Call;refresh:()=>void};
type Props = Ports & {view:'mirror'|'dialogue'|'ledger';initialId?:string};
type Finance = {bounded:boolean;realizedCents:number;committedCents:number;exitCents:number;recoveryCents:number};
type MoneyDraft = {bounded:boolean;realized:string;committed:string;exit:string;recovery:string};
type Budget = {capCents:number;realizedCents:number;openCents:number;remainingCents:number|null;unknownCount:number;overCapCents:number};
import {DecisionDeviation} from './umi-semantic-loops';
type Decision = {id:string;version:number;source:string;title:string;created:string;due:string;hypothesis:string;counter:string;falsifier:string;verify:string;
  deviation?:{actual:string;comparison:string;nextCheck:string;lesson:string;model:string};
  outcome:string|null;reviewedOn:string|null;evidence:string;priorBoundCents?:number|null;finance:Finance|null;initialFinance?:Finance|null;initialBudget?:Budget;
  legacyArchive?:string;legacyReviews?:{date:string;result:string}[];projectId?:string|null;history:{date:string;note:string;settlementNote?:string;finance:Finance}[]};
type KindMeta = {title:string;hypothesis:string;falsifier:string};
type Ledger = {today:string;budget:Budget;records:Decision[];kinds:Record<string,KindMeta>;outcomes:Record<string,string>};
type Econ = {upfrontCents:number;monthlyBenefitCents:number;monthlyVariableCents:number;monthlyOpportunityCents:number;months:number};
type Calculation = {marginCents:number;monthlyNetCents:number;horizonNetCents:number;roiPercent:string|null;paybackMonths:number|null;monthlyBreakEvenBenefitCents:number};
type Steps = {situation:string;goal:string;obstacle:string;approach:string;validation:string};
type Mirror = Steps & {id:string;version:number;created:string;projectId:string|null;alternative:string;economics:Econ;result:Calculation;decisionId:string|null};
type Mirrors = {today:string;records:Mirror[];projects:{id:string;title:string}[];projectsReady:boolean};
type Config = {scene:string;angle:number;pressure:string;goal:string;rounds:number;background:string};
type Template = {id:string;version:number;title:string;config:Config};
type Catalogue = {scenes:Record<string,{label:string;angles:string[]}>;goals:Record<string,string>;pressures:Record<string,string>;moves:Record<string,string>;
  templates:Template[];sessions:{id:string;version:number;scene:string;created:string;count:number;total:number;angle:number}[]};
type Prompt = {stage:string;role:string;challenge:string;challengeEn:string;zh:string;en:string;redLine:string};
type Turn = {id:string;move:string;reply:string;prompt:Prompt;score:{points:Record<string,number>;total:number;weakest:string;feedback:string;crossed:boolean;criterion:string;criterionMet:boolean}};
type Session = {id:string;version:number;title:string;config:Config;turns:Turn[];next:Prompt|null;average:number|null;breakdown:Record<string,number|null>;dimensions:Record<string,string>};
const errorText:Record<string,string>={INPUT:'请核对日期、试算金额和必填项目。',PRIVACY_BLOCKED:'请移除凭证、证件号码或企业客户实名、实际底价和合同原文。可保留个人试错金额。',VERSION_CONFLICT:'这条记录已更新，请重新读取后核对。',ID_CONFLICT:'这次操作已用不同内容保存，请重新读取记录。',
  BUDGET_EXCEEDED:'新增敞口将超过累计十万元上限，请缩小本次试错范围。',BUDGET_UNKNOWN:'有待核旧账或未封顶敞口，请先在台账中核对。',REVIEW_CLOSED:'这项判断已有最终结果。',DIALOGUE_COMPLETE:'本次训练已经结束。',PROJECTS_UNAVAILABLE:'私人项目暂时无法核实。',LEDGER_SOURCE:'历史台账暂时无法核实，额度待核。'};
const describeError=(e:unknown)=>e instanceof Error?(errorText[e.message]??e.message):'暂时无法完成操作。';
const primary='dt-btn dt-primary', secondary='dt-btn';
const uid=()=>crypto.randomUUID();
const money=(cents:number)=>{
  const n=BigInt(cents), a=n<0n?-n:n;
  return (n<0n?'−':'')+(a/100n).toLocaleString('zh-CN')+'.'+String(a%100n).padStart(2,'0')+' 元';
};
function decimal(s:string) {
  const match=/^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(s.trim());
  if(!match) throw Error('金额请用元填写，保留至多两位小数。');
  const value=Number(match[1])*100+Number((match[2]??'').padEnd(2,'0'));
  if(value>100_000_000_000) throw Error('金额超出个人试算范围。');
  return value;
}
const units=(n:number)=>(n/100).toFixed(2);
const makeMoney=(f?:Finance|null,blank=false):MoneyDraft=>({bounded:f?.bounded??true,realized:f?units(f.realizedCents):blank?'':'0',
  committed:f?units(f.committedCents):blank?'':'0',exit:f?units(f.exitCents):blank?'':'0',recovery:f?units(f.recoveryCents):blank?'':'0'});
const financeOf=(f:MoneyDraft):Finance=>({bounded:f.bounded,realizedCents:decimal(f.realized),committedCents:f.bounded?decimal(f.committed):0,
  exitCents:f.bounded?decimal(f.exit):0,recoveryCents:f.bounded?decimal(f.recovery):0});
const exposure=(f:Finance)=>f.committedCents+f.exitCents-f.recoveryCents;
function Field({label,hint,children}:{label:string;hint?:string;children:ReactNode}) {
  return <label className="umi-field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;
}
function TextField({label,value,set,hint,placeholder}:{label:string;value:string;set:(s:string)=>void;hint?:string;placeholder?:string}) {
  return <Field label={label} hint={hint}><textarea rows={2} value={value} maxLength={320} placeholder={placeholder} onChange={e=>set(e.target.value)}/></Field>;
}
function NumberField({label,value,set}:{label:string;value:string;set:(s:string)=>void}) {
  return <Field label={label}><input inputMode="decimal" autoComplete="off" value={value} onChange={e=>set(e.target.value)}/></Field>;
}
function Buttons({children}:{children:ReactNode}) {return <div className="umi-actions">{children}</div>;}
function MoneyFields({v,set}:{v:MoneyDraft;set:(v:MoneyDraft)=>void}) {
  return <><NumberField label="累计已付且不可追回的净损失（元）" value={v.realized} set={realized=>set({...v,realized})}/>
    <Field label="剩余现金敞口"><select value={v.bounded?'known':'unknown'} onChange={e=>set({...v,bounded:e.target.value==='known'})}>
      <option value="known">已核实可封顶</option><option value="unknown">尚未封顶，暂停新增支出</option></select></Field>
    {v.bounded&&<><NumberField label="尚未支付的投入（元）" value={v.committed} set={committed=>set({...v,committed})}/>
      <NumberField label="另列未付、不可追回的退出成本（元）" value={v.exit} set={exit=>set({...v,exit})}/>
      <NumberField label="上述未付投入中有保障的可收回部分（元）" value={v.recovery} set={recovery=>set({...v,recovery})}/>
      <small>退出成本仅计一次。预期营收与尚无保障的回收款不抵扣敞口。</small></>}</>;
}
function usePractice<T>(ports:Ports,entry:string) {
  const current=useRef(ports); current.current=ports;
  const alive=useRef(false), running=useRef(false),order=useRef(0);
  const [data,setData]=useState<T|null>(null),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const load=useCallback(async()=>{
    const generation=++order.current;
    try { const value:T=await current.current.call('practice.'+entry,{}); if(alive.current && generation===order.current){setData(value);setError('');} }
    catch(e) {if(alive.current && generation===order.current){setError(describeError(e));setData(null);}}
  },[entry]);
  useEffect(()=>{alive.current=true;void load();return ()=>{alive.current=false;order.current++;};},[load]);
  async function run<R,>(work:()=>Promise<R>,done:(r:R)=>void,notice='',reload=true) {
    if(running.current) return;
    running.current=true;setBusy(true);setError('');setMessage('');
    try { const result=await work();if(alive.current){done(result);setMessage(notice);if(reload){await load();current.current.refresh();}} }
    catch(e){if(alive.current)setError(describeError(e));}
    finally{running.current=false;if(alive.current)setBusy(false);}
  }
  const api=<R,>(name:string,input:Record<string,unknown>={})=>current.current.call('practice.'+name,input) as Promise<R>;
  const feedback=<>{error&&<p role="alert" className="dt-card-error">{error} <button type="button" className={secondary} onClick={()=>void load()}>重新读取</button></p>}{message&&<p role="status">{message}</p>}</>;
  return {data,run,api,busy,feedback,load};
}
function Balance({budget:b}:{budget:Budget}) {
  return <section className="mwb-brief-card"><h3>十万元累计试错额度</h3>
    <RecordFacts items={[[ '已确认损失',money(b.realizedCents)],['已确认开放敞口',money(b.openCents)],['剩余额度',b.remainingCents===null?'待核':money(b.remainingCents)],['待核实',b.unknownCount+' 项']]}/>
    {b.unknownCount>0&&<p>有待核实金额，暂停新增投入。</p>}
    {b.overCapCents>0&&<p role="alert">已确认金额超出上限 {money(b.overCapCents)}。</p>}</section>;
}
function LedgerPanel({initialId,...ports}:Ports&{initialId?:string}) {
  const {data,api,run,busy,feedback,load}=usePractice<Ledger>(ports,'ledger');
  const [id,setId]=useState(initialId??''),[mode,setMode]=useState<'list'|'new'|'newMoney'|'detail'|'review'|'reconcile'>(initialId?'detail':'list');
  const [kind,setKind]=useState('proposal'),[hyp,setHyp]=useState(''),[falsifier,setFalsifier]=useState(''),[date,setDate]=useState('');
  const [funds,setFunds]=useState(makeMoney()),[note,setNote]=useState(''),[outcome,setOutcome]=useState('partial'),[reviewMoney,setReviewMoney]=useState(''),
    [settle,setSettle]=useState(false),[settlementNote,setSettlementNote]=useState('');
  const creationId=useRef('');
  if(!data)return <>{feedback}<p role="status">正在读取决策台账…</p></>;
  const current=data.records.find(d=>d.id===id);
  function newRecord(){creationId.current=uid();setKind('proposal');setHyp('');setFalsifier('');setDate(data!.today);setFunds(makeMoney());setMode('new');}
  const select=(d:Decision)=>{setId(d.id);setMode('detail');};
  const closeForm=()=>setMode('detail');
  const meta=data.kinds[kind];
  const action=(name:string,input:Record<string,unknown>)=>api<Decision>(name,input);
  return <div className="umi-panel-form">{feedback}
    {mode==='list'&&<><Balance budget={data.budget}/><Buttons><button className={primary} onClick={newRecord}>新建决策</button></Buttons>
      <AskForReview action="red"/>
      {!data.records.length&&<p>尚无决策记录。</p>}
      {data.records.map(d=><RecordCard key={d.id} label={d.title} onOpen={()=>select(d)}
        items={[[ '复盘日',d.due],['结论',d.outcome?data.outcomes[d.outcome]:d.due<=data.today?'到期复盘':'待复盘'],...(d.source==='C02'?[['记录来源','C02'] as [string,string]]:[])]}/>)}</>}
    {(mode==='new'||mode==='newMoney')&&<><h3>{mode==='new'?'原始判断':'个人试错测算'}</h3>
      {mode==='new'?<><Field label="决策类型"><select value={kind} onChange={e=>setKind(e.target.value)}>{Object.entries(data.kinds).map(([k,v])=><option key={k} value={k}>{v.title}</option>)}</select></Field>
        <TextField label="原始假设" value={hyp} set={setHyp} placeholder={meta.hypothesis} hint="可采用显示的场景假设，也可填写个人通用表述。"/>
        <TextField label="什么证据会推翻判断" value={falsifier} set={setFalsifier} placeholder={meta.falsifier}/>
        <Field label="固定复盘日期"><input type="date" min={data.today} value={date} onChange={e=>setDate(e.target.value)}/></Field>
        <Buttons><button className={secondary} onClick={()=>setMode('list')}>返回台账</button><button className={primary} disabled={!date||date<data.today} onClick={()=>setMode('newMoney')}>填写个人敞口</button></Buttons></>
        :<><MoneyFields v={funds} set={setFunds}/><Buttons><button className={secondary} onClick={()=>setMode('new')}>上一步</button>
          <button className={primary} disabled={busy} onClick={()=>void run(()=>action('decision.create',{id:creationId.current,kind,due:date,hypothesis:hyp,falsifier,finance:financeOf(funds)}),select,'决策已记录，复盘日期已固定。')}>保存待复盘决策</button></Buttons></>}</>}
    {mode==='detail'&&(!current?<><p>这条记录暂时无法核实。</p><button className={secondary} onClick={()=>setMode('list')}>返回台账</button></>:
      <><p>{current.source} · 记录于 {current.created} · 复盘日 {current.due}</p><h3>{current.title}</h3>
        <h4>原始假设</h4><p>{current.hypothesis}</p><h4>反证条件</h4><p>{current.falsifier}</p><p>{current.counter}</p>
        <AiReview action="red" input={{judgment:[current.hypothesis,current.falsifier].join('。')}} label="让商业红队质询这条假设"/>
        {current.due<=data.today&&<DecisionDeviation key={current.id} id={current.id} previous={current.deviation} reload={load}/>}
        {current.projectId&&<p>已绑定私人项目 · {displayReference(current.projectId)}</p>}
        {current.priorBoundCents!=null&&<p>旧记录预计现金上限 {money(current.priorBoundCents)}，实际损失须另行核对。</p>}
        {current.initialBudget&&<p>立项占用后的累计剩余额度 {current.initialBudget.remainingCents===null?'待核':money(current.initialBudget.remainingCents)}。</p>}
        {current.finance?<p>累计已确认损失 {money(current.finance.realizedCents)} · 尚未关闭的敞口 {current.finance.bounded?money(exposure(current.finance)):'未封顶'}{current.finance.bounded?'（其中未付退出成本 '+money(current.finance.exitCents)+'）':''}</p>
          :<p>旧账的已付损失和剩余义务尚待本人核实。</p>}
        {current.outcome&&<p><strong>{data.outcomes[current.outcome]}</strong> · {current.reviewedOn}<br/>{current.evidence}</p>}
        {current.history.length>0&&<section><h4>复盘与对账记录</h4>{current.history.map((h,i)=><p key={i}>{h.date} · {h.note}{h.settlementNote?' · '+h.settlementNote:''}<br/>
          当次核对后已损 {money(h.finance.realizedCents)} · 仍开放 {h.finance.bounded?money(exposure(h.finance)):'未封顶'}</p>)}</section>}
        {current.legacyReviews?.length?<p>旧版复盘记录 {current.legacyReviews.map(r=>r.date+' '+(data.outcomes[r.result==='support'?'legacySupport':r.result]??'证据待齐')).join(' · ')}</p>:null}
        <Buttons><button className={secondary} onClick={()=>setMode('list')}>返回台账</button>
          {!current.outcome&&current.finance&&<button className={primary} onClick={()=>{setNote('');setOutcome('partial');setReviewMoney(units(current.finance!.realizedCents));setSettle(false);setSettlementNote('');setMode('review');}}>记录实际结果</button>}
          <button className={secondary} onClick={()=>{setFunds(makeMoney(current.finance,!current.finance));setNote('');setMode('reconcile');}}>{current.finance?'核对剩余义务':'补核历史收支'}</button>
          <button className={secondary} disabled={busy} onClick={()=>void run(()=>api<{path:string}>('decision.archive',{id,version:current.version}),r=>{setNote(r.path);},'',false)}>归档决策至 Obsidian</button></Buttons>
        {note.endsWith('.md')&&<p role="status">已归档到 Obsidian</p>}</>)}
    {mode==='review'&&current&&<><h3>记录实际经营结果</h3><Field label="验证结果"><select value={outcome} onChange={e=>setOutcome(e.target.value)}>
      {['refute','partial','support'].map(k=><option key={k} value={k}>{data.outcomes[k]}</option>)}</select></Field>
      <TextField label="已观察到的个人结果与依据" value={note} set={setNote} placeholder="本次试行验证了假设"/>
      <NumberField label="累计已付且不可追回的净损失（元）" value={reviewMoney} set={setReviewMoney}/>
      <Field label="剩余承诺与退出责任"><select value={settle?'settled':'keep'} onChange={e=>setSettle(e.target.value==='settled')}>
        <option value="keep">继续保留原敞口</option><option value="settled">我已核实所有剩余义务均已结清</option></select></Field>
      {settle&&<TextField label="结清依据" value={settlementNote} set={setSettlementNote} placeholder="双方核实实际结果"/>}
      <small>复盘后仍可单独更新未结义务。已经确认的不可追回损失持续占用累计额度。</small>
      <Buttons><button className={secondary} onClick={closeForm}>返回判断</button><button className={primary} disabled={busy||!note.trim()||settle&&!settlementNote.trim()} onClick={()=>void run(()=>action('decision.review',{
        id,version:current.version,outcome,evidence:note,realizedCents:decimal(reviewMoney),...(settle?{settled:true,settlementNote}:{})}),select,'实际结果已记录。')}>保存复盘</button></Buttons></>}
    {mode==='reconcile'&&current&&<><h3>{current.finance?'核对已付损失与剩余敞口':'补核历史收支'}</h3><MoneyFields v={funds} set={setFunds}/>
      <TextField label="本次核对依据" value={note} set={setNote} placeholder="双方核实实际结果"/>
      <Buttons><button className={secondary} onClick={closeForm}>返回判断</button><button className={primary} disabled={busy||!note.trim()} onClick={()=>void run(()=>action('decision.reconcile',{id,version:current.version,finance:financeOf(funds),note}),select,'已按核实金额更新累计额度。')}>保存对账</button></Buttons></>}
  </div>;
}

const stepFields:[keyof Steps,string,string][]=[
  ['situation','现状 · 已掌握什么事实','资源有限'],['goal','目标 · 希望验证什么','希望先小范围验证'],
  ['obstacle','卡点 · 哪些条件仍不确定','需要澄清验收标准'],['approach','破局 · 最小可逆行动','小范围试行'],
  ['validation','验证 · 如何判断假设失效','如果证据不足，暂停投入']
];
const emptySteps:Steps={situation:'',goal:'',obstacle:'',approach:'',validation:''};
const blankEconomics={upfrontCents:'0',monthlyBenefitCents:'0',monthlyVariableCents:'0',monthlyOpportunityCents:'0',months:'6'};
const econLabels:[Exclude<keyof Econ,'months'>,string][]=[['upfrontCents','一次性前期投入（元）'],['monthlyBenefitCents','每月预计新增收益（元）'],
  ['monthlyVariableCents','每月新增可变支出（元）'],['monthlyOpportunityCents','替代方案每月放弃的净收益（元）']];
function CalculationCard({v,months}:{v:Calculation;months:number}) {
  return <section className="dt-candidate"><h3>个人试算结果</h3>
    <p>月边际贡献 <strong>{money(v.marginCents)}</strong><br/>扣除机会成本后的月净贡献 {money(v.monthlyNetCents)}</p>
    <p>{months} 个月预计净收益 {money(v.horizonNetCents)}<br/>预计 ROI {v.roiPercent===null?'无适用分母（前期投入为零）':v.roiPercent+'%'}</p>
    <p>回本期 {v.paybackMonths===null?'当前月净贡献无法回本':v.paybackMonths===0?'无前期投入需收回':v.paybackMonths+' 个月'+(v.paybackMonths>months?'，超过本次试算期间':'')}<br/>
      要在 {months} 个月内回本，每月新增收益须达到 {money(v.monthlyBreakEvenBenefitCents)}。</p>
    <small>按每月等额估计，以新增收益扣除可变支出和机会成本，仅供个人项目比较。</small></section>;
}
function MirrorPanel({initialId,...ports}:Ports&{initialId?:string}) {
  const {data,api,run,busy,feedback}=usePractice<Mirrors>(ports,'mirror.list');
  const [mode,setMode]=useState<'list'|'steps'|'numbers'|'detail'|'convert'|'ledger'>(initialId?'detail':'list');
  const [activeStep,setActiveStep]=useState(0);
  const [id,setId]=useState(initialId??''),[version,setVersion]=useState(0),[steps,setSteps]=useState<Steps>(emptySteps);
  const [project,setProject]=useState(''),[alt,setAlt]=useState(''),[econ,setEcon]=useState(blankEconomics),[preview,setPreview]=useState<Calculation|null>(null);
  const [date,setDate]=useState(''),[funds,setFunds]=useState(makeMoney()),[kind,setKind]=useState('proposal'),[ledgerId,setLedgerId]=useState('');
  const load=(s?:Mirror)=>{
    setId(s?.id??uid());setVersion(s?.version??0);setSteps(s?{situation:s.situation,goal:s.goal,obstacle:s.obstacle,approach:s.approach,validation:s.validation}:emptySteps);
    setAlt(s?.alternative??'');setProject(s?.projectId??'');
    setEcon(s?{upfrontCents:units(s.economics.upfrontCents),monthlyBenefitCents:units(s.economics.monthlyBenefitCents),monthlyVariableCents:units(s.economics.monthlyVariableCents),
      monthlyOpportunityCents:units(s.economics.monthlyOpportunityCents),months:String(s.economics.months)}:blankEconomics);
    setPreview(null);setActiveStep(0);setMode('steps');
  };
  const asEconomics=():Econ=>({upfrontCents:decimal(econ.upfrontCents),monthlyBenefitCents:decimal(econ.monthlyBenefitCents),
    monthlyVariableCents:decimal(econ.monthlyVariableCents),monthlyOpportunityCents:decimal(econ.monthlyOpportunityCents),months:Number(econ.months)});
  if(!data)return <>{feedback}<p role="status">正在读取思维镜…</p></>;
  const current=data.records.find(d=>d.id===id);
  const [stepKey,stepLabel,stepExample]=stepFields[activeStep];
  const projectName=(s:Mirror)=>data.projects.find(p=>p.id===s.projectId)?.title??(s.projectId?'已绑定的私人项目':'独立思考');
  if(mode==='ledger')return <><button className={secondary} onClick={()=>setMode('detail')}>返回思维镜</button><LedgerPanel {...ports} initialId={ledgerId}/></>;
  return <div className="umi-panel-form">{feedback}
    {mode==='list'&&<><button className={primary} onClick={()=>load()}>新建五步思维镜</button>
      <AskForReview action="mirror"/>
      {!data.records.length&&<p>保存一份思维镜后，可以把判断转为带固定复盘日的决策。</p>}
      {data.records.map(s=><RecordCard key={s.id} label={s.goal} onOpen={()=>{setId(s.id);setMode('detail');}}
        items={[[ '私人项目',projectName(s)],['记录日期',s.created]]}/>)}</>}
    {mode==='steps'&&<><h3>目标拆解五步法</h3><Field label="绑定私人项目" hint={data.projectsReady?undefined:'私人项目列表暂待核实。'}>
      <select value={project} onChange={e=>setProject(e.target.value)}><option value="">独立思考</option>{project&&!data.projects.some(p=>p.id===project)&&<option value={project}>已绑定的私人项目</option>}
        {data.projects.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></Field>
      <nav className="mwb-stepper umi-step-choices" aria-label="五步思维镜">{stepFields.map(([key,label],index)=>
        <button key={key} className={'mwb-step dt-btn'+(index===activeStep?' is-active':steps[key].trim()?' is-done':'')} aria-current={index===activeStep?'step':undefined} onClick={()=>setActiveStep(index)}>
          {label.split(' · ')[0]}{steps[key].trim()?' ✓':''}</button>)}</nav>
      <TextField label={stepLabel} placeholder={stepExample} value={steps[stepKey]} set={v=>setSteps({...steps,[stepKey]:v})}/>
      {activeStep<stepFields.length-1&&<button className={secondary} onClick={()=>setActiveStep(activeStep+1)}>下一步 · {stepFields[activeStep+1][1].split(' · ')[0]}</button>}
      <Buttons><button className={secondary} onClick={()=>setMode(version?'detail':'list')}>返回</button><button className={primary} disabled={Object.values(steps).some(v=>!v.trim())} onClick={()=>setMode('numbers')}>比较机会成本</button></Buttons></>}
    {mode==='numbers'&&<><h3>机会成本与回本门槛</h3><TextField label="这笔时间和资源原本可以做什么" value={alt} set={setAlt} placeholder="另一项学习计划"/>
      <small>只填写个人项目的假设总额。企业真实单价、成本和交易条件留在原系统。</small>
      {econLabels.map(([k,label])=><NumberField key={k} label={label} value={econ[k]} set={v=>{setEcon({...econ,[k]:v});setPreview(null);}}/>)}
      <Field label="试算期间（月）"><input inputMode="numeric" type="number" min="1" max="120" value={econ.months} onChange={e=>{setEcon({...econ,months:e.target.value});setPreview(null);}}/></Field>
      {preview&&<CalculationCard v={preview} months={Number(econ.months)}/>}
      <Buttons><button className={secondary} onClick={()=>setMode('steps')}>上一步</button><button className={secondary} disabled={busy} onClick={()=>void run(()=>api<Calculation>('mirror.preview',{economics:asEconomics()}),setPreview,'',false)}>先试算</button>
        <button className={primary} disabled={busy||!alt.trim()} onClick={()=>void run(()=>api<Mirror>('mirror.save',{id,version,projectId:project||null,...steps,alternative:alt,economics:asEconomics()}),s=>{setId(s.id);setMode('detail');},'思维镜已保存。')}>保存思维镜</button></Buttons></>}
    {mode==='detail'&&(current?<><p>{current.created} · {projectName(current)}</p><h3>{current.goal}</h3>
      <RecordFacts items={stepFields.map(([key,label])=>[label.split(' · ')[0],current[key]])}/>
      <p>备选用途 · {current.alternative}</p><CalculationCard v={current.result} months={current.economics.months}/>
      <AiReview action="mirror" input={{judgment:[current.goal,current.obstacle,current.approach,current.validation,current.alternative].join('。')}} label="用 AI 检查机会成本和止损线"/>
      <Buttons><button className={secondary} onClick={()=>setMode('list')}>全部思维镜</button>
        {!current.decisionId?<><button className={secondary} onClick={()=>load(current)}>修改思维镜</button><button className={primary} onClick={()=>{setDate(data.today);setFunds(makeMoney());setKind('proposal');setMode('convert');}}>沉淀为待复盘决策</button></>:
          <button className={primary} onClick={()=>{setLedgerId(current.decisionId!);setMode('ledger');}}>查看关联决策</button>}</Buttons></>:<button className={secondary} onClick={()=>setMode('list')}>返回思维镜列表</button>)}
    {mode==='convert'&&current&&<><h3>建立待复盘决策</h3><p>原始判断与反证条件来自这份思维镜。个人试算与实际占用额度分别记录。</p>
      <Field label="决策类型"><select value={kind} onChange={e=>setKind(e.target.value)}>{Object.entries({proposal:'提案',trial:'试用',quote:'报价',reject:'拒单',tool:'专项投入',budget:'预算'}).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label="固定复盘日期"><input type="date" min={data.today} value={date} onChange={e=>setDate(e.target.value)}/></Field><MoneyFields v={funds} set={setFunds}/>
      <Buttons><button className={secondary} onClick={()=>setMode('detail')}>返回试算</button><button className={primary} disabled={busy||!date||date<data.today} onClick={()=>void run(()=>api<Decision>('mirror.convert',{
        id:current.id,version:current.version,kind,due:date,finance:financeOf(funds)}),d=>{setLedgerId(d.id);setMode('ledger');},'已建立关联决策。')}>确认生成复盘记录</button></Buttons></>}
  </div>;
}

const startingConfig:Config={scene:'buyer',angle:0,pressure:'firm',goal:'clarify',rounds:3,background:''};
const starters:Record<string,string>={ask:'Could you clarify the outcome you need?',evidence:'We can verify the evidence before we agree on the next step.',
  options:'Could we agree on a small pilot and review the results together?',boundary:'Let us confirm the scope first.',concede:'I agree.'};
function DialoguePanel({initialId,...ports}:Ports&{initialId?:string}) {
  const {data,api,run,busy,feedback}=usePractice<Catalogue>(ports,'dialogue.list');
  const [mode,setMode]=useState<'list'|'config'|'session'|'live'>('list'),[config,setConfig]=useState<Config>(startingConfig);
  const [template,setTemplate]=useState<{id:string;version:number}|null>(null),[title,setTitle]=useState(''),[nameOpen,setNameOpen]=useState(false);
  const [session,setSession]=useState<Session|null>(null),[move,setMove]=useState('ask'),[reply,setReply]=useState(''),[history,setHistory]=useState(false);
  const startId=useRef(''), templateId=useRef(''),turnId=useRef(''),opened=useRef(false);
  function openSession(s:Session){setSession(s);setMode('session');setHistory(false);setMove('ask');setReply('');turnId.current=uid();}
  useEffect(()=>{
    if(!opened.current&&initialId&&data){opened.current=true;void run(()=>api<Session>('dialogue.get',{id:initialId}),openSession,'',false);}
  },[data,initialId]);
  if(!data)return <>{feedback}<p role="status">正在读取训练模板…</p></>;
  function openConfig(t?:Template) {startId.current=uid();templateId.current=uid();setTemplate(t?{id:t.id,version:t.version}:null);setConfig(t?{...t.config}:startingConfig);
    setTitle(t?.title??'');setNameOpen(false);setMode('config');}
  const last=session?.turns.at(-1);
  return <div className="umi-panel-form">{feedback}
    {mode==='live'&&<><button type="button" className={secondary} onClick={()=>setMode('list')}>返回练习记录</button><LiveDialogue/></>}
    {mode==='list'&&<><div className="umi-actions"><button className={primary} onClick={()=>setMode('live')}>实时压价谈判</button><button className={secondary} onClick={()=>openConfig()}>发起对话演练</button></div>
      {data.templates.length>0&&<><h3>我的训练模板</h3>{data.templates.map(t=><RecordCard key={t.id} label={t.title} onOpen={()=>openConfig(t)}
        items={[[ '场景',data.scenes[t.config.scene].label],['强度',data.pressures[t.config.pressure]]]}/>)}</>}
      <h3>练习记录</h3>{!data.sessions.length?<p>可以从报价压价、合同条款变更、渠道账期授信或跨文化商务合作开始。</p>:data.sessions.map(s=><RecordCard disabled={busy} key={s.id} label={data.scenes[s.scene]?.label ?? '商务谈判演练'}
        onOpen={()=>void run(()=>api<Session>('dialogue.get',{id:s.id}),openSession,'',false)}
        items={[[ '练习进度',s.count+' / '+s.total+' 轮'],['记录日期',s.created]]}/>)}</>}
    {mode==='config'&&<><h3>{template?title:'配置练习'}</h3><Field label="训练场景"><select value={config.scene} onChange={e=>setConfig({...config,scene:e.target.value,angle:0})}>
      {Object.entries(data.scenes).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}</select></Field>
      <Field label="争议焦点"><select value={config.angle} onChange={e=>setConfig({...config,angle:Number(e.target.value)})}>{data.scenes[config.scene].angles.map((a,i)=><option key={a} value={i}>{a}</option>)}</select></Field>
      <Field label="对方施压力度"><select value={config.pressure} onChange={e=>setConfig({...config,pressure:e.target.value})}>{Object.entries(data.pressures).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label="沟通目标"><select value={config.goal} onChange={e=>setConfig({...config,goal:e.target.value})}>{Object.entries(data.goals).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label="模拟轮数"><select value={config.rounds} onChange={e=>setConfig({...config,rounds:Number(e.target.value)})}>{[2,3,4,5].map(n=><option key={n} value={n}>{n} 轮</option>)}</select></Field>
      <TextField label="脱敏背景（选填）" value={config.background} set={background=>setConfig({...config,background})} placeholder="需要澄清验收标准" hint="可写「双方对时差理解不同」「资源有限」等通用情境。背景与作答均在保存前进行本地隐私核查。"/>
      {nameOpen&&<TextField label="模板名称" value={title} set={setTitle} placeholder="复盘学习计划"/>}
      <Buttons><button className={secondary} onClick={()=>setMode('list')}>返回练习记录</button>
        <button className={secondary} disabled={busy||nameOpen&&!title.trim()} onClick={()=>{if(!nameOpen){setNameOpen(true);return;}void run(()=>api<Template>('dialogue.template.save',{id:template?.id??templateId.current,version:template?.version??0,title,config}),t=>{setTemplate(t);setNameOpen(false);},'模板已保存，可在下次训练复用。');}}>{nameOpen?'确认保存模板':template?'更新模板':'另存为模板'}</button>
        <button className={primary} disabled={busy} onClick={()=>void run(()=>api<Session>('dialogue.start',{id:startId.current,config}),openSession,'')}>开始第一轮</button></Buttons></>}
    {mode==='session'&&session&&<><p>{session.title} · {data.pressures[session.config.pressure]} · {data.goals[session.config.goal]}</p>
      {session.next?<><h3>第 {session.turns.length+1} / {session.config.rounds} 轮 · {session.next.stage}</h3>
        <section className="dt-candidate"><h4>{session.next.role}的质疑</h4><p>{session.next.challenge}</p><p lang="en">{session.next.challengeEn}</p></section>
        <h4>建议回应策略</h4><p>{session.next.zh}</p><p lang="en">{session.next.en}</p><p><strong>不可让步红线</strong> · {session.next.redLine}</p>
        {last&&<p role="status">上一轮 {last.score.total} / 100 · {last.score.feedback}</p>}
        <Field label="选择本轮策略"><select value={move} onChange={e=>setMove(e.target.value)}>{Object.entries(data.moves).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></Field>
        <TextField label="你的中文或英文答复" value={reply} set={setReply} placeholder="先核实事实，再确认下一步" hint="可练习复述、举证、授权边界及下一步。"/>
        <Buttons><button className={secondary} onClick={()=>setReply(starters[move])}>带入英文起手句</button>
          <button className={primary} disabled={busy||!reply.trim()} onClick={()=>void run(()=>api<Session>('dialogue.turn',{id:session.id,version:session.version,turnId:turnId.current,move,reply}),s=>{
            setSession(s);setReply('');turnId.current=uid();
          },'')}>提交本轮答复</button></Buttons></>:<><h3>训练复盘</h3><p>共完成 {session.turns.length} 轮 · 平均分 <strong>{session.average} / 100</strong></p>
          <dl>{Object.entries(session.dimensions).map(([k,v])=><div key={k}><dt>{v}</dt><dd>{session.breakdown[k]} / 25</dd></div>)}</dl>
          <small>分数来自本地确定性量表，依据作答中的可观察线索与所选策略。</small>{last&&<p>下次练习 · {last.score.feedback}</p>}</>}
      {session.turns.length>0&&<button className={secondary} onClick={()=>setHistory(!history)} aria-expanded={history}>{history?'收起逐轮记录':'查看逐轮记录'}</button>}
      {history&&session.turns.map((t,i)=><section key={t.id} className="dt-candidate"><h4>第 {i+1} 轮 · {data.moves[t.move]} · {t.score.total} 分</h4><p>{t.prompt.challenge}</p>
        <p lang="en">{t.prompt.challengeEn}</p><p>作答 · {t.reply}</p><p>场景观察 · {t.score.criterion}（{t.score.criterionMet?'已体现':'待加强'}）</p><p>{t.score.feedback}</p></section>)}
      <Buttons><button className={secondary} onClick={()=>setMode('list')}>返回练习记录</button><button className={secondary} onClick={()=>{openConfig();setConfig({...session.config});}}>用相同配置重练</button></Buttons></>}
  </div>;
}
export function PracticePanel({view,initialId,...ports}:Props) {
  const key=view+'/'+(initialId??'');
  if(view==='mirror')return <MirrorPanel key={key} {...ports} initialId={initialId}/>;
  if(view==='dialogue')return <DialoguePanel key={key} {...ports} initialId={initialId}/>;
  return <LedgerPanel key={key} {...ports} initialId={initialId}/>;
}
