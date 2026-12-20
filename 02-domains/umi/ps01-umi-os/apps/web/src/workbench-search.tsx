import {copyLocalText} from './workflow-clipboard';
import {accountRead} from './tab-account';
import {groupFor,type Offered} from './finder-key';
import React,{useCallback,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Icon,Modal,boardSpaceName,type Space} from './shared';
import type {WorkbenchSearchTarget} from './workbench-search-types';
import type {DocumentPlace} from './document-edition';
import type {PaletteCommand} from './umi-command-types';
import {checkedAddress,useUmiCommands,type CommandChoice} from './umi-commands';
import {feedLabels,feeds,resultKey,useFeeds,type Filter} from './workbench-feeds';
export type {WorkbenchSearchTarget} from './workbench-search-types';

type Props={Finder?:typeof import('./on-demand').Finder;scope:string;scopeLabel:string;spaces:Space[];close:()=>void;onOpenResult:(target:WorkbenchSearchTarget)=>void;onCommand?:(command:PaletteCommand)=>void};
const labels={all:'全部',commands:'命令',...feedLabels};
const filters=Object.keys(labels) as Filter[];
const display=(s:string)=>s.replace(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{8}([\da-f]{4})/gi,(_,end:string)=>'#'+end.toUpperCase());
const initialCopy={message:'',manual:''};
// An OS clipboard operation already submitted cannot be cancelled by closing
// the search. Avoid a late fallback copy or simultaneous writes from this tab.
let stationWrite=false;

function literal(s:string){
  return s?new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'iu'):undefined;
}
function marked(s:string,re?:RegExp){
  const hit=re?.exec(s);
  return hit?<>{s.slice(0,hit.index)}<mark>{hit[0]}</mark>{s.slice(hit.index+hit[0].length)}</>:s;
}
// A note can match well after the first line. Keep the matched text intact,
// avoid splitting a UTF-16 pair and mask identifiers before taking a snippet.
function excerpt(raw:string,re?:RegExp){
  const text=display(raw),at=re?.exec(text)?.index??0;
  const before=Array.from(text.slice(Math.max(0,at-32),at)).slice(-12).join('');
  const start=at-before.length;
  const portion=Array.from(text.slice(start,start+264)).slice(0,130).join('');
  return <>{start?'…':''}{marked(portion,re)}{start+portion.length<text.length?'…':''}</>;
}


export function WorkbenchSearch({Finder,scope,scopeLabel,spaces,close,onOpenResult,onCommand}:Props){
  const field=useRef<HTMLInputElement>(null);
  const [input,setInput]=useState(''),[writing,setWriting]=useState(false),[filter,setFilter]=useState<Filter>('all');
  const [active,select]=useState<string>(),[attempt,retry]=useState(0),[cap,expand]=useState(40);
  const [denied,setDenied]=useState(false),[expired,setExpired]=useState(false);
  const [preview,show]=useState<{group:Offered[];index:number}|null>(null);
  const returning=useRef(false),panel=useRef<HTMLDivElement>(null),until=useRef(0);
  const cancelled=useRef(false),copy=useRef(0),copyLock=useRef(false),composing=useRef(false);
  const [copied,feedback]=useState(initialCopy);
  const resetCopy=useCallback(()=>{
    ++copy.current;copyLock.current=false;
    feedback(initialCopy);
  },[]);
  const deny=useCallback(()=>{
    if(cancelled.current)return;
    cancelled.current=true;
    returning.current=true;show(null);setExpired(false);
    resetCopy();setInput('');select(undefined);setDenied(true);
  },[resetCopy]);
  useLayoutEffect(()=>{
    cancelled.current=false;
    return ()=>{cancelled.current=true;++copy.current;};
  },[]);

  const stale=useCallback(()=>{
    if(cancelled.current)return;
    // React may defer the unmount until after a deletion or sync event.
    // Block a click or late proof in this same turn as well.
    until.current=0;
    returning.current=true;show(null);resetCopy();select(undefined);setExpired(true);
  },[resetCopy]);
  const reading=!!preview;
  const usable=useCallback(()=>!cancelled.current&&navigator.onLine&&document.visibilityState==='visible'&&
    performance.now()<until.current,[]);
  const extend=useCallback((end:number)=>{
    if(!usable()||end<=performance.now())return false;
    until.current=end;return true;
  },[usable]);
  const back=useCallback(()=>{
    if(!usable()){stale();return;}
    until.current=0;returning.current=true;show(null);
  },[usable,stale]);
  useLayoutEffect(()=>{
    if(!reading)return;
    const hidden=()=>{if(document.visibilityState!=='visible')stale();};
    // Never rely on a timer winning against an already queued input event.
    // The dialog header, inner jump form and page controls share the guard.
    const dialog=panel.current?.closest('dialog');
    const intervene=(e:Event)=>{
      if(!usable()){
        e.preventDefault();e.stopImmediatePropagation();stale();return;
      }
      if(!(e instanceof KeyboardEvent))return;
      if(e.isComposing||e.keyCode===229){
        if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();}
        return;
      }
      if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==='k'){
        e.preventDefault();e.stopImmediatePropagation();back();
      }
    };
    const guarded=['click','keydown','submit','beforeinput','input','change','pointerdown'];
    for(const type of guarded)dialog?.addEventListener(type,intervene,true);
    const events=['pagehide','offline','mwb-data-synced','mwb-data-deleted'];
    for(const type of events)window.addEventListener(type,stale);
    document.addEventListener('visibilitychange',hidden);
    window.addEventListener('mwb-device-revoked',deny);
    if(!panel.current?.contains(document.activeElement))panel.current?.focus({preventScroll:true});
    if(!navigator.onLine||document.visibilityState!=='visible')stale();
    return ()=>{
      for(const type of guarded)dialog?.removeEventListener(type,intervene,true);
      for(const type of events)window.removeEventListener(type,stale);
      document.removeEventListener('visibilitychange',hidden);
      window.removeEventListener('mwb-device-revoked',deny);
    };
  },[reading,deny,stale,usable,back]);

  const ids=spaces.map(s=>s.id).sort().join('|');
  const sources=useMemo(()=>new Set(ids?ids.split('|'):[]),[ids]);
  const valid=sources.size>0&&(!scope||sources.has(scope));
  const allowed=valid&&!denied;
  const query=allowed&&!writing&&!expired?input.trim():'';
  const term=useMemo(()=>literal(query),[query]);
  const catalog=useUmiCommands(!!onCommand&&allowed&&!expired,query,deny,cap);
  const showCommands=!!onCommand&&allowed&&!expired&&!writing&&(filter==='all'||filter==='commands');
  const commands=showCommands?catalog.commands:[];
  const values=useFeeds(query,filter,scope,sources,deny,attempt);
  const {waiting,results,failed,issue}=values;

  function reset(){
    resetCopy();select(undefined);expand(40);setExpired(false);
  }
  function focus(){field.current?.focus({preventScroll:true});}
  function update(s:string){
    if(s.trim()!==input.trim()||expired)reset();
    setInput(s);
  }
  function change(f:Filter){
    if(f!==filter){reset();setFilter(f);}
    focus();
  }
  function again(){
    reset();retry(i=>i+1);focus();
    if(showCommands&&catalog.failed)catalog.retry();
  }

  async function choose(command:CommandChoice){
    if(cancelled.current||!allowed)return;
    if(command.kind!=='copy'){onCommand?.(command);return;}
    if(copyLock.current)return;
    if(stationWrite){feedback({message:'上一次复制仍在处理中，稍后请重新点击。',manual:''});return;}
    const token=++copy.current;
    copyLock.current=true;
    const {id,label}=command.station;
    feedback({message:'正在读取入口地址…',manual:''});
    let url='';
    try{
      const result=await accountRead('/api/umi/stations/'+id,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(7000)});
      if([401,403].includes(result.status)){deny();return;}
      if(!result.ok)throw Error();
      const address=await result.json();result.checkAccount();
      if(token!==copy.current)return;
      url=checkedAddress(id,address);
      if(stationWrite)throw Error();
      stationWrite=true;
      try{await copyLocalText(url,'manual');}
      finally{stationWrite=false;}
      if(token===copy.current)feedback({message:'已复制'+label+'地址。',manual:''});
    }catch{
      if(token===copy.current)feedback({message:url?'请选择地址后复制。':'暂时无法核对入口地址，请重试。',manual:url});
    }finally{if(token===copy.current)copyLock.current=false;}
  }

  type Entry={preview?:Offered;version?:(place?:DocumentPlace)=>void;key:string;title:string;meta:string;excerpt?:React.ReactNode;icon:string;ref?:string;pinned?:boolean;run:()=>void};
  const entries:Entry[]=commands.map(c=>({key:'cmd|'+c.id,title:c.title,meta:c.meta,ref:c.ref,
    icon:c.icon??(c.target.kind==='task'?'clock':c.target.kind==='copy'?'note':'grid'),run:()=>void choose(c.target)}));
  const seen=new Set<string>();
  const pages=feeds.filter(f=>results[f]?.cursor);
  const cached=feeds.some(f=>results[f]?.cache);
  let clipped=false;
  if(allowed&&query)for(const f of feeds){
    let shown=0;
    for(const r of results[f]?.rows??[]){
      const key=resultKey(r,!!Finder);
      if(seen.has(key))continue;
      if(results[f]?.cache&&shown>=cap){clipped=true;break;}
      ++shown;
      seen.add(key);
      const space=spaces.find(s=>s.id===r.target.workspace_id);
      const summary=r.excerpt&&r.excerpt!==r.title?excerpt(r.excerpt,term):'';
      const version=(place?:DocumentPlace)=>{
        const t=r.target;
        if(!cancelled.current)onOpenResult(place&&t.surface==='knowledge'&&t.kind==='DOCUMENT'?{...t,place}:t);
      };
      const spot=Finder?r.preview:undefined;
      entries.push({key,preview:spot,version,title:display(r.title)||'无标题',meta:display(boardSpaceName(space))+' · '+r.label,excerpt:summary,pinned:r.pinned,
        icon:f==='search'?'book':f==='notes'?'note':f==='specialties'?'calendar':r.label==='等待'?'clock':'check',
        run:()=>{
          if(!spot){version();return;}
          if(cancelled.current)return;
          if(!navigator.onLine||document.visibilityState!=='visible'){stale();return;}
          const group=groupFor(spot,entries.flatMap(e=>e.preview?[e.preview]:[]));
          until.current=performance.now()+60000;
          select(key);show({group,index:group.indexOf(spot)});
        }});
    }
  }
  const total=entries.length;
  // Keep a destination, not its previous row number, as slower sources arrive.
  const selected=active===undefined?(total?0:-1):entries.findIndex(e=>e.key===active);
  const current=entries[selected]?.key;
  const validPreview=preview&&Finder&&allowed&&entries[selected]?.preview===preview.group[preview.index];
  function move(index:number){
    if(!preview?.group[index]||cancelled.current)return;
    select(preview.group[index].key);show({...preview,index});
  }
  const optionId=(i:number)=>'workbench-search-'+i;
  useLayoutEffect(()=>{
    if(preview){
      if(!validPreview)stale();
      return;
    }
    if(returning.current){returning.current=false;focus();}
    if(active===undefined&&current)select(current);
    if(current)document.getElementById(optionId(selected))?.scrollIntoView({block:'nearest'});
  },[active,current,selected,total,preview,validPreview,stale,denied,expired]);
  const composingKey=(e:React.KeyboardEvent)=>composing.current||e.nativeEvent.isComposing||e.keyCode===229;
  function keydown(e:React.KeyboardEvent<HTMLInputElement>){
    if(composingKey(e)||!allowed||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
    if(e.key==='Enter'){
      e.preventDefault();if(!e.repeat)entries[selected]?.run();
    }else if(total&&(e.key==='ArrowDown'||e.key==='ArrowUp')){
      e.preventDefault();
      const down=e.key==='ArrowDown';
      select(entries[selected<0?(down?0:total-1):(selected+(down?1:-1)+total)%total].key);
    }
  }
  const loading=showCommands&&catalog.pending;
  const problem=showCommands&&catalog.failed;
  const hasMore=clipped||(showCommands&&catalog.extra);
  const trouble=!!(problem||failed.length||issue);
  const status=expired?'快读已收起。':denied?'访问权限已变化，请重新打开搜索。':!valid?'暂无可搜索的空间。':writing?'正在输入…':
    waiting.length?'正在查找'+(waiting.length===4?'':waiting.map(f=>feedLabels[f]).join('、'))+'…':
    values.more?'正在加载更多'+feedLabels[values.more]+'…':
    !query&&!showCommands?'输入标题或正文关键词。':loading?'正在核对命令…':
    !query?'输入关键词，或直接选择入口':total?(hasMore||pages.length||trouble?'已显示 ':'找到 ')+total+' 条'+(cached?' · 含离线缓存':''):
    trouble?'部分结果待核':pages.length?'本页暂无匹配，可继续加载。':cached?'缓存中没有匹配结果。':'没有匹配的结果。';
  const warning=[expired?'原文或访问权限需要重新核对，请重试。':'',issue,failed.length?failed.map(f=>feedLabels[f]).join('、')+'暂不可用。':'',problem?'分身、入口和跨台待办暂不可用。':''].join('');

  return <Modal title={preview?'文档快读 · '+display(boardSpaceName(spaces.find(s=>s.id===preview.group[preview.index].space))):'搜索工作台'} close={preview?back:close} className={preview?'mwb-cmdk cmd-reading':'mwb-cmdk'}>
    {preview&&validPreview&&Finder?<div ref={panel} className="cmd-page" tabIndex={-1} onKeyDown={e=>{
      if(composingKey(e)||e.defaultPrevented)return;
      if(e.key==='Escape'){
        e.preventDefault();e.stopPropagation();back();
      }
    }}>
      <Finder group={preview.group} index={preview.index} query={query} scope={scope}
        back={back} open={move} openVersion={place=>{if(usable())entries[selected]?.version?.(place);else stale();}} deny={deny} stale={stale} extend={extend}/>
    </div>:<div className="search-body" onKeyDown={e=>{
      if(e.key!=='Escape')return;
      e.preventDefault();
      if(!composingKey(e))close();
    }}>
      <div className="cmd-field">
        <Icon name="search" size={20}/>
        <input ref={field} role="combobox" className="mwb-cmdk-input" data-autofocus aria-label="搜索工作台"
          autoComplete="off" spellCheck={false} aria-autocomplete="list" aria-expanded={!!total}
          aria-controls="workbench-search-results" aria-activedescendant={selected>=0?optionId(selected):undefined}
          maxLength={100} value={input} onChange={e=>update(e.target.value)} onKeyDown={keydown}
          readOnly={!allowed} placeholder={onCommand?'搜索任务、笔记、入口或 #短码':'搜索任务、笔记或资料'}
          onCompositionStart={()=>{composing.current=true;reset();setWriting(true);}}
          onCompositionEnd={e=>{composing.current=false;update(e.currentTarget.value);setWriting(false);}}/>
        {input&&allowed&&<button type="button" aria-label="清空搜索" onClick={()=>{update('');focus();}}>清空</button>}
      </div>
      {allowed&&<div className="cmd-filters" role="group" aria-label="筛选搜索范围">
        {filters.filter(k=>k!=='commands'||onCommand).map(k=><button key={k} type="button" aria-label={labels[k]}
          aria-pressed={filter===k} onClick={()=>change(k)}>{k==='specialties'?'事务':labels[k]}</button>)}
      </div>}
      <div className="cmd-info">
        <span>{scopeLabel}</span>
        <span aria-atomic="true" role={denied?'alert':'status'}>{status}</span>
      </div>
      {allowed&&warning&&<div className="cmd-warning" role="alert"><span>{warning}</span>
        <button type="button" disabled={!!values.more} onClick={again}>重试</button></div>}
      {allowed&&copied.message&&<div className="cmd-feedback" role="status">{copied.message}
        {copied.manual&&<input aria-label="本机入口地址" readOnly value={copied.manual} onFocus={e=>e.target.select()}/>}</div>}
      <div role="listbox" id="workbench-search-results" aria-label="搜索结果" className="search-results mwb-cmdk-list" hidden={!total}>
        {entries.map((r,i)=><button key={r.key} type="button" role="option" tabIndex={-1}
          className="mwb-cmdk-item" data-short={!r.ref&&!r.excerpt||undefined} aria-selected={selected===i} id={optionId(i)}
          onPointerMove={e=>{if(e.pointerType==='mouse'&&(e.movementX||e.movementY))select(r.key);}}
          onMouseDown={e=>e.preventDefault()} onClick={()=>{select(r.key);r.run();}}>
          <Icon name={r.icon} size={17}/>
          <span className="cmd-text">{r.preview&&<span className="cmd-place">{r.preview.position}</span>}<strong>{marked(r.title,term)}</strong>{r.ref&&<span className="mwb-ref-code">{r.ref}</span>}
            {r.excerpt&&<small>{r.excerpt}</small>}
          </span>
          <span className="cmd-meta">{r.pinned&&<Icon name="pin" size={13}/>}{r.meta}</span>
        </button>)}
      </div>
      {allowed&&(pages.length>0||hasMore)&&<div className="cmd-pager">
        {hasMore&&<button type="button" onClick={()=>{expand(n=>n+80);focus();}}>显示更多</button>}
        {pages.map(f=><button key={f} type="button" aria-label={'更多'+feedLabels[f]+'结果'} disabled={!!values.more} onClick={()=>{focus();void values.loadMore(f);}}>更多{feedLabels[f]}</button>)}
      </div>}
      {allowed&&<div className="cmd-keys" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> {entries[selected]?.preview?'快读':commands[selected]?.target.kind==='copy'?'复制':'打开'}</span>
        <span><kbd>Esc</kbd> 关闭</span></div>}
    </div>}
  </Modal>;
}
