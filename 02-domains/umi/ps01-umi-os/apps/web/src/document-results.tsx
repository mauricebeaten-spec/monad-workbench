import React,{useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Icon} from './shared';
import {LearningBacklinks} from './learning-links';
import {display,displayRange,literalMatch,splitMark,textPlan,type Fragment,type Page,type SearchHit,type Source} from './document-reader';

const origins:Record<string,string>={COURSE_SOURCE:'课程要点',PERSONAL_UNDERSTANDING:'个人记录',AI_EXTENSION:'AI 延伸'};
function position(basis:string,f:Pick<Fragment,'ordinal'|'page'|'location'|'content_origin'>){
    if(basis==='PDF_PHYSICAL')return 'PDF 第 '+f.page+' 页 · 文本项 '+f.location?.item;
    if(basis==='OOXML_EXPLICIT_BREAKS')return 'Word 分页标记段 '+f.page+' · 段落 '+f.location?.paragraph;
    const origin=f.content_origin?origins[f.content_origin]:'';
    return (origin?origin+' · ':'')+'第 '+f.ordinal+' 段';
}
function where(hit:SearchHit){
    const at=hit.location;
    const source=hit.source_kind?display(hit.source_label)+' · ':'';
    return source+(at?position(at.page_basis,{ordinal:hit.ordinal,page:at.page??undefined,
        location:at.position,content_origin:hit.content_origin??undefined}):hit.field==='TITLE'?'标题':'来源');
}
function Mark({text,term}:{text:string;term:string}){
    return <>{splitMark(display(text),term).map((part,i)=>i%2?<mark key={i}>{part}</mark>:part)}</>;
}
function Passage({text,start=0,end=text.length,term}:{text:string;start?:number;end?:number;term:string}){
    const [before,excerpt,after]=displayRange(text,start,end);
    return <>{before}<span className="dr-range"><span className="dr-anchor" aria-hidden="true"/>
        <Mark text={excerpt} term={term}/></span>{after}</>;
}
export function focusWithin(el:HTMLElement|null,block:ScrollLogicalPosition='start'){
    if(!el)return;
    el.focus({preventScroll:true});
    el.scrollIntoView({block,behavior:'instant'});
    if(el.classList.contains('dr-pages')||el.classList.contains('dr-fragment')&&block==='start')return;
    const anchor=el.querySelector<HTMLElement>('.dr-range mark')??el.querySelector<HTMLElement>('.dr-anchor')??
        el.querySelector<HTMLElement>('.dr-passage');
    if(anchor){
        const ribbon=el.closest('.ed-reading')?.querySelector('.ed-rail');
        const top=innerHeight>540?Math.max(132,(ribbon?.getBoundingClientRect().bottom??0)+8):66,r=anchor.getBoundingClientRect();
        if(r.top<top||r.top>innerHeight-100)anchor.scrollIntoView({block:'center',behavior:'instant'});
    }
}
function Arrow({back=false}:{back?:boolean}){
    return <span aria-hidden="true" className={back?'dr-back':'dr-next'}><Icon name="arrow" size={16}/></span>;
}

type ListProps={page:Page;query:string;number:number;pending:number|null;open:(index:number)=>void;
    turn:(action:'next'|'prev'|'first')=>void;restore:React.MutableRefObject<number|null>};
export function Results({page,query,number,pending,open,turn,restore}:ListProps){
    const root=useRef<HTMLDivElement>(null),name=useId(),term=literalMatch(query);
    const docs=new Set(page.items.map(({data})=>data.source_id));
    useLayoutEffect(()=>{
        const index=restore.current;
        if(index===null)return;
        restore.current=null;
        if(index===-1){
            if(document.activeElement===document.body)focusWithin(root.current);
        }
        else focusWithin(root.current?.querySelectorAll<HTMLButtonElement>('.dr-hit')[index]??null,'center');
    },[page,restore]);
    const controls=(slot:string)=>(number>1||page.next_cursor)&&<nav className="dr-paging" aria-label={'检索翻页 · '+slot}>
        {number>2&&<button className="dr-link" type="button" onClick={()=>turn('first')}>返回首页</button>}
        {number>1&&<button className="dr-nav" type="button" onClick={()=>turn('prev')}><Arrow back/>上一页</button>}
        {page.next_cursor&&<button className="dr-nav" type="button" onClick={()=>turn('next')}>下一页<Arrow/></button>}
    </nav>;
    return <div className="dr-list" ref={root} tabIndex={-1} role="region" aria-label="检索结果">
        <div className="dr-summary"><span role="status">{page.items.length?
            <>第 {number} 页<span className="dr-dot">·</span>{docs.size} 份资料，{page.items.length} 处</>:'此空间没有匹配的资料。'}</span>
            {controls('页首')}</div>
        {page.items.length>0&&<><ol>{page.items.map(({data:hit},i)=>{
            const desc=name+'-'+i,active=pending===i;
            return <li key={hit.version_id+'/'+hit.ordinal}>
                <button type="button" className="dr-hit" aria-label={'查看对应原文，第 '+(i+1)+' 处'} aria-describedby={desc} aria-busy={active}
                    onClick={()=>open(i)}>
                    <span aria-hidden="true" className="dr-no">{String(i+1).padStart(2,'0')}</span>
                    <span className="dr-copy" id={desc}>
                        <span className="dr-meta"><span>{where(hit)}</span><span>v{hit.version}</span>
                            {hit.match==='SEGMENTED'&&<span>分词匹配</span>}</span>
                        <strong><Mark text={hit.title} term={term}/></strong>
                        {hit.field!=='TITLE'&&<span className="dr-preview">
                            <Mark text={hit.excerpt??hit.source_label} term={term}/></span>}
                        {active&&<span role="status" className="dr-opening">正在核对版本与原文…</span>}
                    </span><Arrow/>
                </button>
            </li>;
        })}</ol>
        <div className="dr-summary"><span>摘录来自标注版本，请以原件为准。</span>{controls('页尾')}</div></>}
    </div>;
}

function EditionPosition({basis,row,here,flow}:{basis:string;row:Fragment;here:boolean;flow:string}){
    const pdf=basis==='PDF_PHYSICAL';
    return <span className="dr-meta">
        <span>{here&&'命中 · '}{pdf?'PDF 第 '+row.page+' 页':'Word 段落 '+row.location?.paragraph}</span>
        <span>{pdf?'文本项 '+row.location?.item:'分页标记段 '+row.page}{flow}</span>
    </span>;
}
type Destination={group:number;row?:number};
function Jump({source,groups,current,go}:{source:Source;groups:ReturnType<typeof textPlan>['groups'];
    current:number;go:(to:Destination)=>void}){
    const [expanded,toggle]=useState(false),[value,edit]=useState(''),[unit,choose]=useState('place'),[message,say]=useState('');
    const id=useId(),button=useRef<HTMLButtonElement>(null),input=useRef<HTMLInputElement>(null);
    const pdf=source.basis==='PDF_PHYSICAL',word=source.basis==='OOXML_EXPLICIT_BREAKS';
    const label=pdf?'页码':'段号';
    useLayoutEffect(()=>{if(expanded)focusWithin(input.current,'center');},[expanded]);
    function close(){
        toggle(false);edit('');say('');
    }
    function cancel(){
        close();focusWithin(button.current,'nearest');
    }
    function submit(e:React.FormEvent){
        e.preventDefault();
        if(!/^[1-9][0-9]{0,8}$/.test(value)){say('请输入正整数。');return;}
        const n=Number(value);
        const row=unit==='group'?undefined:source.fragments.findIndex(f=>
            (pdf?f.page:word?f.location?.paragraph:f.ordinal)===n);
        const group=row===undefined?n-1:groups.findIndex(g=>g.some(r=>r.index===row));
        if(group<0||group>=groups.length){say('这个位置没有可见文本。');return;}
        close();go({group,row});
    }
    return <>
        <button ref={button} type="button" className="dr-link dr-jump-count" aria-label={'跳转到'+label+'或文本组'}
            aria-expanded={expanded} aria-controls={id} aria-description={'第 '+(current+1)+' 组，共 '+groups.length+' 组'} onClick={()=>expanded?cancel():toggle(true)}>
            {current+1} / {groups.length}<Arrow/>
        </button>
        <form className="dr-jump" id={id} hidden={!expanded} onSubmit={submit} autoComplete="off" onKeyDown={e=>{
            if(e.key==='Escape'&&!e.nativeEvent.isComposing&&e.keyCode!==229&&!e.defaultPrevented){
                e.preventDefault();e.stopPropagation();cancel();
            }
        }}>
            <select value={unit} aria-label="按什么跳转" onChange={e=>{choose(e.target.value);say('');}}>
                <option value="place">{pdf?'PDF 页':word?'Word 段':'段号'}</option>
                <option value="group">文本组</option>
            </select>
            <input ref={input} type="text" inputMode="numeric" enterKeyHint="go" maxLength={9}
                value={value} aria-label="跳转位置" onChange={e=>{edit(e.target.value);say('');}}/>
            <button type="submit" className="dr-link">跳转</button>
            <button type="button" aria-label="取消跳转" className="dr-link" onClick={cancel}><Icon name="close" size={16}/></button>
            {message&&<span role="status">{message}</span>}
        </form>
    </>;
}

export function TextPages({source,term='',edition}:{source:Source;term?:string;edition?:React.ReactNode}){
    const {fragments,index,basis,span}=source;
    const {groups,home}=useMemo(()=>textPlan(source),[source]);
    const count=groups.length;
    const [group,setGroup]=useState<number|null>(edition?home:null),area=useId();
    const panel=useRef<HTMLDivElement>(null),button=useRef<HTMLButtonElement>(null);
    const [jumpTick,setJumpTick]=useState(0);
    const target=useRef<'top'|'hit'|'close'|Destination|null>(null);
    function place(to:Destination){
        if(to.row===undefined){focusWithin(panel.current);return;}
        focusWithin(panel.current?.querySelector<HTMLElement>('[data-row="'+to.row+'"]')??panel.current);
    }
    function jump(to:Destination){
        if(to.group===group){target.current=to;setJumpTick(t=>t+1);return;}
        target.current=to;
        setGroup(to.group);
    }
    useLayoutEffect(()=>{
        const action=target.current;target.current=null;
        if(!action)return;
        if(typeof action==='object')place(action);
        else if(action==='close')focusWithin(button.current,'nearest');
        else if(action==='hit')focusWithin(panel.current?.querySelector<HTMLElement>('[aria-current]')??panel.current,'center');
        else focusWithin(panel.current);
    },[group,jumpTick]);
    function move(next:number|null,hit=false){
        if(next===group){
            if(hit)focusWithin(panel.current?.querySelector<HTMLElement>('[aria-current]')??panel.current,'center');
            return;
        }
        target.current=next===null?'close':hit?'hit':'top';
        setGroup(next);
    }
    if(!fragments.length)return <p className="dr-empty">此版本没有可查看的提取文本。</p>;
    const controls=(slot:string)=>group!==null&&(!edition||index>=0||count>1)&&<nav className="dr-paging" aria-label={'原文翻页 · '+slot}>
        {count>1&&<>
            <button type="button" className="dr-link" disabled={!group} onClick={()=>move(group-1)}><Arrow back/>{edition?<span>上组</span>:'上组'}</button>
            <Jump key={group} source={source} groups={groups} current={group} go={jump}/>
            <button type="button" className="dr-link" disabled={group===count-1} onClick={()=>move(group+1)}>{edition?<span>下组</span>:'下组'}<Arrow/></button>
        </>}
        {index>=0&&<button type="button" className="dr-link" onClick={()=>move(home,true)}>定位命中</button>}
        {edition&&index<0&&count>1&&<button type="button" className="dr-link" disabled={!group} onClick={()=>move(0)}>回开头</button>}
        {!edition&&slot==='末尾'&&<button type="button" className="dr-link" onClick={()=>move(null)}>收起文本</button>}
    </nav>;
    return <div className="dr-text">
        {!edition&&<button type="button" ref={button} className="dr-link dr-expand" aria-expanded={group!==null}
            aria-controls={area} onClick={()=>move(group===null?home:null,group===null&&index>=0)}>
            <Icon name="book" size={16}/>{group===null?'查看可见文本':'收起文本'}<span>{fragments.length} 段</span>
        </button>}
        <div id={area} hidden={group===null} className="dr-pages" ref={panel} tabIndex={-1}>
            {group!==null&&<>{edition?<div className="ed-rail">{edition}{controls('开头')}</div>:controls('开头')}
            {groups[group].map(({index:i,start,end})=>{
                const here=i===index&&(!span?start===0:span.start>=start&&span.end<=end);
                const f=fragments[i],text=f.text.slice(start,end);
                const flow=start>0?' · 续段':end<f.text.length?' · 未完':'';
                return <div className="dr-fragment" key={i+'/'+start} data-row={i} data-start={start} aria-current={here?'location':undefined} tabIndex={-1}>
                    {edition?<EditionPosition basis={basis} row={f} here={here} flow={flow}/>:
                        <span className="dr-meta">{here?'命中 · ':''}{position(basis,f)}{flow}</span>}
                    <p>{here&&span?<Passage text={text} start={span.start-start} end={span.end-start} term={term}/>:display(text)}</p>
                </div>;
            })}
            {controls('末尾')}</>}
        </div>
    </div>;
}

type ReadingProps={openVersion?:()=>void;space:string;hit:SearchHit;source:Source;query:string;index:number;size:number;
    back:()=>void;open:(index:number)=>void;pending:number|null;focus:boolean};
export function Reading({space,hit,source,query,index,size,back,open,pending,focus,openVersion}:ReadingProps){
    const reader=useRef<HTMLElement>(null),term=literalMatch(query),{fragments,index:at}=source;
    useLayoutEffect(()=>{if(focus)focusWithin(reader.current);},[focus]);
    const current=fragments[at];
    function neighbor(delta:number){
        const row=fragments[at+delta];
        if(!current||!row||!row.text.trim()||row.content_origin!==current.content_origin||row.field!==current.field||
            current.ordinal!==undefined&&row.ordinal!==current.ordinal+delta)return null;
        const chars=Array.from(delta<0?row.text.slice(-242):row.text.slice(0,242));
        const text=chars.length<=86?row.text:delta<0?'…'+chars.slice(-82).join(''):chars.slice(0,82).join('')+'…';
        return <p className="dr-neighbor">{display(text)}</p>;
    }
    const long=current&&current.text.length>240;
    return <article ref={reader} className="dr-reading" aria-label="检索命中的文档原文" tabIndex={-1}
        onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing&&e.keyCode!==229&&!e.defaultPrevented){
            e.preventDefault();e.stopPropagation();back();
        }}}>
        <div className="dr-controls">
            <button type="button" className="dr-link" aria-keyshortcuts="Escape" onClick={back}><Arrow back/>返回结果</button>
            <nav className="dr-paging" aria-label={openVersion?'本页此文档的匹配位置':'本页匹配位置'}>
                <button type="button" className="dr-nav" aria-label="上一处" disabled={index===0} onClick={()=>open(index-1)}><Arrow back/></button>
                <span className="dr-count" role="status">{pending!==null?'核对中':(index+1)+' / '+size}</span>
                <button type="button" className="dr-nav" aria-label="下一处" disabled={index===size-1} onClick={()=>open(index+1)}><Arrow/></button>
            </nav>
        </div>
        <div className="dr-paper">
            <div className="dr-meta"><span>{where(hit)}</span><span>v{hit.version}</span>
                {hit.match==='SEGMENTED'&&<span>分词匹配</span>}</div>
            <h3><Mark text={hit.title} term={term}/></h3>
            {hit.field==='SOURCE'&&<p className="dr-passage"><Mark text={hit.source_label} term={term}/></p>}
            {current&&<div className="dr-extract">
                {!long&&neighbor(-1)}
                <p className="dr-passage">{long&&hit.excerpt?<Passage text={hit.excerpt} term={term}/>:
                    <Passage text={current.text} start={source.span?.start} end={source.span?.end} term={term}/>}</p>
                {!long&&neighbor(1)}
                {long&&<span className="dr-meta">长段摘录，展开可见文本核对上下文。</span>}
            </div>}
            {hit.field==='TITLE'&&!hit.source_kind&&<p className="dr-neighbor">{display(hit.source_label)}</p>}
            <TextPages source={source} term={term}/>
            {openVersion?<button className="dr-link cmd-version" type="button" onClick={openVersion}>查看文档与版本<Arrow/></button>:
                <LearningBacklinks space={space} source={hit.source_id} version={hit.version}/>}
        </div>
    </article>;
}
