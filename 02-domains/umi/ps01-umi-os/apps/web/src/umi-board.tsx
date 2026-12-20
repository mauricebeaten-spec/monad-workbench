import {useEffect,useRef,useState,type ReactNode} from 'react';
import {umiRequest as request} from './umi-request';
import {RoutingPanel,UsagePanel,PersonaBrief} from './umi-ai-panels';
import {ContinuityPanel} from './umi-continuity';
import {VaultPanel} from './umi-vault';
import {PersonalPanel} from './umi-personal';
import {PracticePanel} from './umi-practice';
import type {UmiCommand} from './umi-command-types';
import {Icon} from './shared';
import type {BoardProps,State,View,Point,Person,Nav} from './umi';

const personas:Record<Person,string>={steward:'私人大管家',red:'商业红队',negotiator:'谈判幕僚',coach:'复盘助手'};
function activePersona({persona,flags}:State['settings']):Person{
  return flags.personas && (persona!=='red'||flags.redTeam) && Object.hasOwn(personas,persona) ? persona : 'steward';
}
const modules={personas:'数字分身',watchdog:'静默监工',inbox:'外部同步待办',brief:'早晚简报',redTeam:'商业红队与决策日志'};
const prettyDate=(s:string)=>new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric',weekday:'long',timeZone:'UTC'}).format(new Date(s+'T12:00:00Z'));
function Tool({label,sub,icon,tone='tone-umi',action}:{label:string;sub?:string;icon?:string;tone?:string;action:()=>void}){
  return <button type="button" className={'mwb-row umi-row '+tone} onClick={action}>{icon&&<span className="umi-icon"><Icon name={icon} size={18}/></span>}
    <span className="mwb-row-copy"><strong>{label}</strong>{sub&&<small className="mwb-row-meta">{sub}</small>}</span><Icon name="arrow" size={15}/></button>;
}
function Glass({title,meta,children,className=''}:{title:string;meta?:ReactNode;children:ReactNode;className?:string}){
  return <section className={'dt-glass mwb-card umi-card '+className}><header className="dt-heading"><h2>{title}</h2>{meta}</header><div className="umi-card-body">{children}</div></section>;
}
function Trend({points}:{points:Point[]}){
  return <div className="umi-trend" aria-label="近七天实际记录">{points.map(p=><span key={p.date} className={'umi-bar'+(p.percent===null?' missing':'')}
    title={p.date+' · '+(p.percent===null?(p.total===0?'没有待办和复盘':'尚无观测'):p.percent+'%')}><i style={{height:p.percent===null?'2px':Math.max(2,p.percent*.36)+'px'}}/><small>{Number(p.date.slice(-2))}</small></span>)}</div>;
}
function BriefPanel({s,navigate,refresh,current}:{s:State;refresh:()=>Promise<void>;current:boolean}&Nav){
  const [period,choose]=useState(new Date().getHours()>=18?'evening':'morning'),[notice,msg]=useState(''),[busy,setBusy]=useState(false),b=s.briefs[period];
  useEffect(()=>{void refresh();},[refresh]);
  const archive=async()=>{
    setBusy(true);
    try {const r=await request<{path:string}>('brief/export',{period,preview:b.name});msg('已归档至 '+r.path);}
    catch(e){const error=e as Error&{code?:string};
      if(error.code==='PREVIEW_CHANGED'){await refresh();msg('统计刚有变化，已更新预览。核对后可再次归档。');}
      else msg(error.message);
    }finally{setBusy(false);}
  };
  return <><div className="umi-choice" role="group" aria-label="简报时段">{['morning','evening'].map((k,i)=><button type="button" key={k} disabled={busy} aria-pressed={k===period} onClick={()=>{choose(k);msg('');}}>{i?'晚间':'早间'}</button>)}</div>
    {!current?<p role="status">监工统计正在更新，请稍后核对简报。</p>:b&&<><h3>{b.heading}</h3><pre className="umi-md" aria-label="Markdown 预览">{b.body}</pre><div className="umi-actions"><button className="mwb-btn-primary" disabled={busy} onClick={()=>void archive()}>归档到 Obsidian</button><button className="mwb-btn-secondary" onClick={()=>navigate('/today')}>打开今日</button></div></>}{notice&&<p role="status">{notice}</p>}
    <PersonaBrief key={period+'-'+activePersona(s.settings)} period={period} persona={personas[activePersona(s.settings)]}/></>;
}
function RolePanel({s,refresh,callPrivate}:{s:State;refresh:()=>void;callPrivate:BoardProps['controls']['callPrivate']}){
  const p=s.c03.preferences,[minutes,setMinutes]=useState(p.minutes),[risk,setRisk]=useState(p.risk),[msg,note]=useState(''),[busy,setBusy]=useState(false);
  return <><div className="umi-layer-list">{s.c03.layers.map(l=><section key={l.name}><span className="mwb-pill tone-umi">{l.name}</span><h3>{l.title}</h3>{l.lines.map(v=><p key={v}>{v}</p>)}</section>)}</div>
    <form className="umi-panel-form" onSubmit={async e=>{e.preventDefault();setBusy(true);try{await callPrivate('persona.preferences',{minutes,risk,version:p.version});note('个人偏好已保存。');await refresh();}catch(err){note((err as Error).message);}finally{setBusy(false);}}}>
    <label className="umi-field">单次思考时间<select value={minutes} onChange={e=>setMinutes(+e.target.value)}>{[10,15,30,45,60,90].map(n=><option key={n} value={n}>{n} 分钟</option>)}</select></label>
    <label className="umi-field">风险偏好<select value={risk} onChange={e=>setRisk(e.target.value)}>{['先做小试','平衡投入','先核实再推进'].map(r=><option key={r}>{r}</option>)}</select></label>
    <button className="mwb-btn-secondary" disabled={busy}>保存个人偏好</button>{msg&&<p role="status">{msg}</p>}</form></>;
}
type Launch={view:View;id?:string};
export function UmiBoard({navigate,userName,greeting,command,onCommandHandled,live,watch,controls,permits}:BoardProps){
  const {Drawer,TaskRows,WatchCounts,WatchLead,WatchRows,WatchDetails,titles,dateOf,callPrivate}=controls;
  const {data:s,error,refresh}=live;
  const [panel,open]=useState<Launch|null>(null),[busy,setBusy]=useState(false),[notice,note]=useState('');
  const {rows,current,briefCurrent}=watch;
  const launch=(view:View,id?:string)=>open({view,id});
  const watching=s?.c03&&s.settings.flags.watchdog;
  useEffect(()=>{if(panel?.view==='watch'&&!watching)open(null);},[panel,watching]);
  const setting=async(key:string,value:boolean|string,intent?:UmiCommand)=>{
    setBusy(true);note('');
    try{
      await request('settings',{key,value},()=>{
        if(intent&&!permits(intent))throw Error('切换已中止，请重新选择分身。');
      });
      await refresh();
    }catch(e){note((e as Error).message);}
    finally{setBusy(false);}
  };
  const consumed=useRef<UmiCommand|null>(null);
  useEffect(()=>{
    if(!command||!s?.c03||consumed.current===command)return;
    consumed.current=command;
    const flags=s.settings.flags;
    if(!permits(command)||busy){
      note('此项操作已中止，请重新选择。');
    }else if(command.kind==='persona'&&flags.personas===true&&(command.persona!=='red'||flags.redTeam===true)){
      open(null);void setting('persona',command.persona,command);
    }else if(command.kind==='module'&&(command.view==='crm'||(command.view==='dialogue'?flags.personas:flags.redTeam))){
      launch(command.view);
    }else if(command.kind==='task'&&flags.inbox&&s.tasks.some(t=>t.deep_link===command.deepLink)){
      launch('inbox',command.deepLink);
    }else{note('此入口当前不可用，请核对工作台设置或刷新待办。');}
    onCommandHandled?.(command);
  },[command,s,onCommandHandled,permits,busy]);
  if(!s?.c03)return <section className="daily-board umi-board" aria-label="Umi 总控台"><header className="dt-intro page-heading"><h1>Umi 总控台</h1></header><p role="status">{error??''}{!error&&(live.settled?'个人库未接通，请重新核对。':'正在读取个人工作台…')}</p><button className="mwb-btn-secondary" onClick={refresh}>重新核对</button></section>;
  const h=s.c03,{low,flags}=s.settings,role=activePersona(s.settings),latest=h.trend.at(-1);
  const visible=s.tasks.filter(t=>!low||dateOf(t.due_at)<=s.date),nonurgent=s.tasks.length-visible.length;
  const roleAction:Record<Person,View>={steward:'brief',red:'ledger',negotiator:'dialogue',coach:'mirror'};
  const roleNote:Record<Person,string>={steward:'从今天的安排和已到期的承诺开始。',red:'找出足以推翻判断的证据，核算最坏损失。',negotiator:'设定双方目标，逐轮练习如何回应质疑。',coach:'把一个项目拆成假设、行动和可验证的结果。'};
  return <section className="daily-board umi-board" aria-label="Umi 总控台">
    <div className="dt-beam umi-beam">
      <header className="dt-intro page-heading umi-greeting"><time dateTime={s.date}>{prettyDate(s.date)}</time><h1>{greeting}，<br/>{userName}</h1>
        <p><span className="dt-pulse"/>今日重点 <b>{h.focus??'待核'}</b><span className="dt-divider">/</span><button type="button" className="umi-energy" aria-pressed={low} disabled={busy} onClick={()=>void setting('low',!low)}>{low?'退出低精力模式':'低精力模式'}</button></p></header>
      <button type="button" className="dt-glass dt-stat umi-beam-card" onClick={()=>launch('index')} aria-label="查看待办与复盘指数">
        <h2>待办与复盘指数</h2><div className="dt-stat-content"><strong className="dt-percent">{latest?.percent??'—'}{latest?.percent!=null&&<small>%</small>}</strong><Trend points={h.trend}/></div>
        <span className="umi-caption">{latest?.total?latest.due+' 项到期 / '+latest.total+' 项在册':latest?.total===0?'暂无在册事项':'数据待核'} · 近七日</span></button>
      <button type="button" className="dt-glass dt-stat umi-beam-card" disabled={!flags.watchdog} onClick={()=>launch('watch')} aria-label="查看九项监工指标"><h2>静默监工 <Icon name="arrow" size={14}/></h2>
        {flags.watchdog&&current?<><WatchCounts rows={rows}/><WatchLead rows={rows}/></>:
          <span className="umi-caption">{flags.watchdog?'正在核对':'监工已关闭'}</span>}</button>
    </div>
    {flags.personas&&<div className="umi-rolebar"><nav aria-label="数字角色分身">{(Object.keys(personas) as Person[]).filter(v=>v!=='red'||flags.redTeam).map(v=><button key={v} aria-label={s.personas[v]} aria-pressed={v===role} disabled={busy} onClick={()=>void setting('persona',v)}>{personas[v]}</button>)}</nav><button className="umi-boundary" onClick={()=>launch('roles')}><Icon name="lock" size={15}/>分身边界</button></div>}
    {notice&&<p className="dt-error" role="alert">{notice}</p>}
    <div className="dt-columns umi-columns">
      <div className="umi-col"><Glass title="外部同步待办" meta={<button onClick={()=>launch('inbox')}>查看全部</button>}>
        {flags.inbox&&visible.length?<TaskRows tasks={visible} allTasks={s.tasks} date={s.date} limit={4}/>:<p className="umi-empty">{flags.inbox?(nonurgent?'未来到期的事项已折叠。':'暂无已签收的外部待办。'):'外部同步待办已关闭。'}</p>}
        <Tool label="个人今日" sub={h.personalToday===null?'待核':h.personalToday+' 项待办 · 今日面板'} tone="tone-work" action={()=>navigate('/today')}/></Glass>
        <Glass title="决策复盘" meta={<span className={'mwb-status-pill '+(h.due.length?'is-warn':'is-quiet')}>{h.due.length} 项到期</span>}>
        {flags.redTeam&&h.due.slice(0,3).map(d=><Tool key={d.id} label={d.title} sub={d.due+(d.due<s.date?' · 已逾期':' · 今天复盘')} tone={d.due<s.date?'umi-overdue':'umi-today-due'} action={()=>launch('ledger',d.id)}/>)}
        {!h.due.length&&<p className="umi-empty">{flags.redTeam?'今天没有到期的决策复盘。':'决策日志已关闭。'}</p>}{flags.redTeam&&<Tool label="打开决策日志" icon="folder" sub={h.budget?.remainingCents!=null?'试错余额 '+(h.budget.remainingCents/100).toLocaleString('zh-CN')+' 元':'试错余额待核'} action={()=>launch('ledger')}/>}</Glass></div>
      <div className="umi-col"><Glass title={personas[role]} meta={<span className="mwb-pill tone-umi">当前分身</span>} className="umi-role-card">
        <p className="umi-lead">{role==='steward'&&s.briefs.morning?s.briefs.morning.lines[0]:roleNote[role]}</p>
        {role==='steward'&&s.briefs.morning&&<p className="umi-text">{s.briefs.morning.lines[1]}</p>}
        {(role!=='steward'||flags.brief)&&<button className="mwb-btn-primary umi-primary" onClick={()=>launch(roleAction[role])}>{titles[roleAction[role]]}<Icon name="arrow" size={15}/></button>}</Glass>
        <Glass title="个人知识与人脉"><Tool label="私人人脉" sub={h.contacts+' 位私人联系人 · '+h.contactDue+' 项需联系'} icon="grid" tone="tone-notes" action={()=>launch('crm')}/>
          <Tool label="本机 Obsidian 笔记" sub="查找私人笔记、新建归档" icon="book" action={()=>launch('vault')}/><Tool label="语音与文字捕获" sub="核对原文，存入 Obsidian" icon="note" action={()=>launch('capture')}/></Glass></div>
      <aside className="umi-col umi-context" aria-label="个人工具"><Glass title="思考与演练">
        {flags.personas&&<Tool label="高难对话模拟" sub="四类情境 · 中英回应" action={()=>launch('dialogue')}/>}
        {flags.redTeam&&<Tool label="经济学与战略思维镜" sub="假设、成本与验证" action={()=>launch('mirror')}/>}
        <Tool label="知识与学习" icon="book" action={()=>navigate('/knowledge')}/></Glass>
        {flags.watchdog&&<Glass title="本机健康监工" className="umi-fleet-card">{current?<WatchRows rows={rows} open={id=>launch('watch',id)}/>:<p className="umi-note">正在核对监工状态…</p>}<Tool label="AI 用量监工" action={()=>launch('usage')}/></Glass>}
        <Glass title="工作台"><Tool label="离线应急账本" icon="archive" action={()=>launch('continuity')}/><Tool label="早晚简报" icon="sun" action={()=>launch('brief')}/><Tool label="AI 模型设置" icon="settings" action={()=>launch('routing')}/><Tool label="工作台设置" icon="settings" action={()=>launch('settings')}/></Glass></aside>
    </div>
    {panel&&(panel.view!=='watch'||watching)&&<Drawer key={panel.view} title={titles[panel.view]} close={()=>open(null)}>
      {panel.view==='watch'&&<WatchDetails current={current} rows={rows} initialId={panel.id}/>}
      {panel.view==='brief'&&(flags.brief?<BriefPanel current={!flags.watchdog||briefCurrent} s={s} navigate={navigate} refresh={refresh}/>:<p>早晚简报已关闭。</p>)}
      {panel.view==='inbox'&&<><p>待办由来源工作台签收和审批，点击回链核对处理结果。</p><TaskRows tasks={panel.id?s.tasks.filter(t=>t.deep_link===panel.id):s.tasks} allTasks={s.tasks} date={s.date}/>{(!s.tasks.length||panel.id&&!s.tasks.some(t=>t.deep_link===panel.id))&&<p className="umi-empty">{panel.id?'这条待办已不可用。':'暂无已签收待办。'}</p>}</>}
      {panel.view==='routing'&&<RoutingPanel/>}
      {panel.view==='usage'&&<UsagePanel/>}
      {panel.view==='vault'&&<VaultPanel/>}
      {panel.view==='continuity'&&<ContinuityPanel/>}
      {panel.view==='index'&&<><p>分子为截至当天到期的企业回链与待复盘决策，分母为全部已收回链与仍应复盘的决策。企业事项最终状态请回来源核对。</p><dl className="umi-metrics">{h.trend.map(p=><div key={p.date}><dt>{p.date}</dt><dd>{p.percent!==null?p.due+' / '+p.total+' · '+p.percent+'%':p.total===0?'没有在册事项':'尚无观测'}</dd></div>)}</dl></>}
      {panel.view==='roles'&&<RolePanel s={s} refresh={refresh} callPrivate={callPrivate}/>}
      {panel.view==='settings'&&<div className="umi-panel-form"><button type="button" className="mwb-btn-secondary" onClick={()=>launch('routing')}>AI 模型路由与额度流水</button>{Object.entries(modules).map(([key,label])=><label className="umi-toggle" key={key}><span>{label}</span><input type="checkbox" checked={flags[key]} disabled={busy} onChange={e=>void setting(key,e.target.checked)}/></label>)}</div>}
      {(panel.view==='crm'||panel.view==='capture')&&<PersonalPanel view={panel.view} call={callPrivate} refresh={refresh}/>}
      {(panel.view==='ledger'||panel.view==='dialogue'||panel.view==='mirror')&&<PracticePanel view={panel.view} initialId={panel.id} call={callPrivate} refresh={refresh}/>}
    </Drawer>}
  </section>;
}
