import React,{useCallback,useImperativeHandle,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {display,type Source} from './document-reader';
import {locate,checkedVersions,type Detail,type DocumentPlace,type Version} from './document-edition';
import {accountRead,confirmVisibleAccess} from './tab-account';
import {TextPages,focusWithin} from './document-results';
import {Icon} from './shared';

// A slow read must not steal focus after the person has moved on.
export function useReadingIntent(){
    const intended=useRef(''),origin=useRef<WeakRef<Element>|null>(null);
    const cancel=useCallback(()=>{intended.current='';},[]);
    useLayoutEffect(()=>{
        const events=['pointerdown','keydown','wheel','touchstart','beforeinput','input','change','pagehide','offline','visibilitychange'];
        for(const name of events)window.addEventListener(name,cancel,true);
        return ()=>{for(const name of events)window.removeEventListener(name,cancel,true);};
    },[cancel]);
    const start=useCallback((version:string)=>{
        intended.current=version;
        const remember=()=>{if(intended.current===version)origin.current=document.activeElement?new WeakRef(document.activeElement):null;};
        remember();
        // The closing command dialog restores its own trigger in a microtask.
        // Capture that baseline before the next input event or network response.
        queueMicrotask(()=>queueMicrotask(remember));
    },[]);
    const claim=useCallback((version:string)=>{
        if(!version||intended.current!==version)return false;
        intended.current='';
        return navigator.onLine&&document.visibilityState==='visible'&&!document.querySelector('dialog[open]')&&
            (!document.activeElement||document.activeElement===document.body||document.activeElement===origin.current?.deref());
    },[]);
    return {start,claim,cancel};
}

// A document with thousands of fragments already has a large native paragraph selector.
// Leave the original form untouched. Once opened, keep it mounted when folded.
export function EditionTools({long,children}:{long:boolean;children:React.ReactNode}){
    const [opened,mount]=useState(false);
    if(!long)return <>{children}</>;
    return <details className="ed-extra" onToggle={e=>{if(e.currentTarget.open)mount(true);}}>
        <summary>选择原段与草稿</summary>
        {opened&&children}
    </details>;
}

type Props={
    resumeRef:React.Ref<()=>boolean>;denied:()=>void;
    start:(version:string)=>void;stale:()=>void;versions:Version[];
    detail:Detail;current:boolean;place?:DocumentPlace;back:()=>void;
    claim:(version:string)=>boolean;live:()=>boolean;children:React.ReactNode;
};
export function EditionReader({detail,current,place,back,claim,live,children,resumeRef,denied,start,stale,versions}:Props){
    const [attempt,retry]=useState(0);
    const [proof,finish]=useState<{detail:Detail;place:DocumentPlace;source:Source|null;temporary:boolean}|null>(null);
    const root=useRef<HTMLElement>(null),tools=useRef<HTMLElement>(null);
    const permit=useRef(live),firstPlace=useRef(place);
    useLayoutEffect(()=>{
        permit.current=live;
        const node=root.current;
        if(!node)return;
        // Delayed timers cannot renew a grant or authorize a queued interaction.
        const guard=(event:Event)=>{
            if(permit.current())return;
            event.preventDefault();event.stopImmediatePropagation();
            stale();
        };
        const actions=['click','keydown','submit','beforeinput','input','change','pointerdown','beforetoggle','toggle','copy','cut'];
        for(const name of actions)node.addEventListener(name,guard,true);
        return ()=>{for(const name of actions)node.removeEventListener(name,guard,true);};
    });
    useLayoutEffect(()=>{
        if(!place){finish(null);return;}
        const abort=new AbortController();
        const accept=(source:Source|null,temporary=false)=>{
            if(abort.signal.aborted)return;
            if(!permit.current()){stale();return;}
            finish({detail,place,source,temporary});
        };
        function withdraw(action:()=>void){
            if(!abort.signal.aborted){abort.abort();action();}
            return null;
        }
        // A new hit in the same open version should not discard a selected
        // paragraph. Verify the current index before reusing its immutable body.
        async function verify(mark:DocumentPlace){
            if(mark!==firstPlace.current){
                const path='/api/v1/workspaces/'+detail.workspace_id+'/documents/'+detail.document_id+'/versions';
                const response=await accountRead(path,{cache:'no-store',referrerPolicy:'no-referrer',
                    signal:AbortSignal.any([abort.signal,AbortSignal.timeout(10000)])});
                if(response.status===401||response.status===403)return withdraw(denied);
                if(response.status===404||response.status===410)return withdraw(stale);
                if(response.status!==200)throw Error('INDEX_UNAVAILABLE');
                const rows=await response.json();
                response.checkAccount();
                const latest=checkedVersions(detail.workspace_id,detail,rows?.versions);
                if(!latest||JSON.stringify(latest)!==JSON.stringify(versions))return withdraw(stale);
                await confirmVisibleAccess();
                response.checkAccount();
            }
            return locate(detail,mark);
        }
        void verify(place).then(accept,e=>{
            if(e instanceof SyntaxError)withdraw(stale);
            else accept(null,true);
        });
        return ()=>abort.abort();
    },[detail,place,denied,stale,versions,attempt]);

    const body=detail.extracted,filename=display(detail.filename);
    const waiting=place&&(!proof||proof.detail!==detail||proof.place!==place);
    const paused=!!(place&&!waiting&&proof?.temporary);
    const first=useMemo(()=>({fragments:body.fragments,basis:body.page_basis,index:-1}),[body]);
    const source=place?(waiting?null:proof?.source):first;
    const blank=!body.fragments.length;
    useLayoutEffect(()=>{
        if(waiting||!live()||!claim(detail.id))return;
        const block=root.current;
        const here=block?.querySelector<HTMLElement>('.dr-fragment[aria-current]');
        focusWithin(here??block?.querySelector<HTMLElement>('.dr-pages')??block,here?'center':'start');
    },[claim,detail,waiting,live]);

    // Preserve a visible paragraph across a trip to version actions. Only the
    // row, slice start and viewport offset survive the click, never an old DOM node.
    const last=useRef<{index:number;start:number;y:number}|null>(null);
    function remember(){
        const rows=Array.from(root.current?.querySelectorAll<HTMLElement>('.dr-fragment')??[]);
        const y=innerHeight/2;
        last.current=null;
        let distance=Infinity;
        for(const el of rows){
            const box=el.getBoundingClientRect();
            if(box.bottom<80||box.top>innerHeight-72)continue;
            const delta=Math.max(0,box.top-y,y-box.bottom);
            if(delta<distance){
                distance=delta;last.current={index:Number(el.dataset.row),start:Number(el.dataset.start),y:box.top};
            }
        }
    }
    function retryPosition(){
        start(detail.id);finish(null);retry(n=>n+1);
    }
    function resume(){
        if(!live())return false;
        if(paused){retryPosition();return true;}
        if(waiting){start(detail.id);return true;}
        const block=root.current;
        if(!source||!block)return false;
        const row=last.current;
        const node=row&&block.querySelector<HTMLElement>('[data-row="'+row.index+'"][data-start="'+row.start+'"]');
        if(row&&node){
            node.focus({preventScroll:true});
            const margin=innerHeight>540?182:70,box=node.getBoundingClientRect();
            const top=Math.max(margin-Math.max(0,box.height-50),Math.min(innerHeight-120,row.y));
            window.scrollBy({top:box.top-top,behavior:'instant'});
        }else{
            const hit=block.querySelector<HTMLElement>('.dr-fragment[aria-current]');
            focusWithin(hit??block.querySelector<HTMLElement>('.dr-pages')??block,hit?'center':'start');
        }
        return true;
    }
    useImperativeHandle(resumeRef,()=>resume);
    const loading=<p role="status">正在核对文档位置…</p>;
    if(waiting&&firstPlace.current===place)return loading;
    if(!waiting&&!paused&&!source)return <section ref={root} tabIndex={-1} className="ed-problem">
        <p role="alert">这处原文与快读不一致。请重新检索，或从版本列表打开。</p>
        <button type="button" onClick={back}>返回版本列表</button>
    </section>;
    const band=<div className="ed-band">
        <button type="button" className="dr-link ed-return" onClick={()=>{remember();back();}}>
            <span className="dr-back"><Icon name="arrow" size={16}/></span>版本列表
        </button>
        <div className="ed-caption"><strong title={filename}>{filename}</strong>
            <span>v{detail.version_no} · {current?'当前版':'历史版'}{!blank&&' · '+body.fragments.length.toLocaleString('zh-CN')+' 段'}</span>
        </div>
        <button type="button" className="dr-link" onClick={()=>{remember();focusWithin(tools.current);}}>本版操作</button>
    </div>;

    return <article className="ed-sheet" ref={root} tabIndex={-1}>
        {waiting?loading:paused?<div className="ed-problem">
            <p role="alert">暂时无法核对版本。已收起正文，可重试核对。</p>
            <button type="button" onClick={retryPosition}>重试核对</button>
            <button type="button" onClick={back}>返回版本列表</button>
        </div>:<section className="ed-reading" aria-label={filename+' · v'+detail.version_no+' 提取文本'}>
            {blank?<>{band}<p className="dr-empty">未提取到文字层。此版本保留原件，未启用 OCR。</p></>:
                <TextPages source={source!} edition={band}/>}
        </section>}
        <section hidden={!!waiting||paused} className="ed-tools" ref={tools} tabIndex={-1} aria-label="本版操作">
            <div className="ed-context">
                <h3>{filename} · v{detail.version_no}</h3>
                <p>来源 · {display(detail.source_label)}　提取内容请核对原件。</p>
            </div>
            <button type="button" className="ed-resume" onClick={resume}>返回阅读</button>
            {children}
        </section>
    </article>;
}
