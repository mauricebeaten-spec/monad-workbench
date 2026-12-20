import {accountRead} from './tab-account';
import React,{useLayoutEffect,useRef,useState} from 'react';
import {coreWrites} from './read-only-view';
import {Icon} from './shared';
import {checkedPage,collections,lease,literalMatch,verifiedSource,type Page,type Source} from './document-reader';
import {Reading,Results} from './document-results';
export type {SearchHit} from './document-reader';

type Request={q:string;cursor?:string;previous?:string[]};
type Selected={index:number;source:Source;focus:boolean};

function urlFor(space:string,request:Request){
    const params=new URLSearchParams({workspace_id:space,q:request.q});
    if(request.cursor)params.set('cursor',request.cursor);
    return '/api/v1/search?'+params;
}
const lookup=(url:string,signal:AbortSignal,etag?:string)=>accountRead(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),credentials:'same-origin',
    mode:'same-origin',redirect:'error',cache:'no-store',headers:etag?{'If-None-Match':etag}:{}});

export function DocumentSearch({space,revision,onDenied}:{space:string,revision:number,onDenied:()=>void}){
    const [input,setInput]=useState(''),[request,submit]=useState<Request|null>(null);
    const [page,setPage]=useState<Page|null>(null),[notice,setNotice]=useState('');
    const [reading,select]=useState<Selected|null>(null),[pending,setPending]=useState<number|null>(null);
    const current=useRef(''),until=useRef(0),opening=useRef<AbortController|null>(null);
    const restore=useRef<number|null>(null),panel=useRef<HTMLElement>(null);
    const feedback=useRef<HTMLParagraphElement>(null);
    useLayoutEffect(()=>{
        if(notice&&feedback.current&&document.activeElement===document.body){
            const box=feedback.current.getBoundingClientRect();
            if(box.bottom<65||box.top>innerHeight-68)feedback.current.scrollIntoView({block:'center',behavior:'instant'});
        }
    },[notice]);
    function stopReading(){
        opening.current?.abort();opening.current=null;setPending(null);select(null);
    }
    function clear(){
        current.current='';until.current=0;stopReading();setPage(null);
    }
    useLayoutEffect(()=>{
        clear();
        if(!request)return;
        setNotice(navigator.onLine?'正在检索…':'联网后继续检索。');
        const url=urlFor(space,request);
        let active=true,sequence=0,tag='',staged:Page|null=null,retries=0;
        let io:AbortController|undefined,renew:ReturnType<typeof setTimeout>,expires:ReturnType<typeof setTimeout>;
        function reset(){
            sequence++;io?.abort();clearTimeout(renew);clearTimeout(expires);tag='';staged=null;clear();
        }
        function retry(){
            reset();
            if(retries++<2){
                setNotice('正在重新核验访问权限…');
                renew=setTimeout(refresh,150);
            }else setNotice('核验超时，请稍后重新检索。');
        }
        function visible(){return active && document.visibilityState==='visible' && (coreWrites||document.hasFocus()) && navigator.onLine;}
        async function refresh(){
            if(!visible())return;
            const turn=++sequence;let proofSent=performance.now();
            io?.abort();io=new AbortController();const signal=io.signal;
            const valid=()=>visible() && turn===sequence && !signal.aborted;
            try{
                const response=await lookup(url,signal,tag||undefined);
                if(!valid())return;
                if(response.status===401||response.status===403){reset();onDenied();return;}
                if(response.status===409 && request?.cursor){reset();submit({q:request.q});return;}
                if(response.status!==304){
                    clear();tag='';
                    if(!response.ok)throw Error('查询未通过，请重新检索。');
                    const next=response.headers.get('etag'),data:unknown=await response.json();
                    response.checkAccount();
                    if(!valid())return;
                    if(!next)throw Error('检索结果无法核验。');
                    // A response may have been in transit during a revocation or a version change.
                    proofSent=performance.now();
                    const proof=await lookup(url,signal,next);
                    if(!valid())return;
                    if(proof.status===401||proof.status===403){reset();onDenied();return;}
                    if(proof.status!==304||proof.headers.get('etag')!==next){
                        reset();
                        if(coreWrites)setNotice('检索结果已变化，请重新检索。');
                        else if(retries++<2)renew=setTimeout(refresh,150);
                        else setNotice('检索结果持续变化，请稍后重试。');
                        return;
                    }
                    response.checkAccount();proof.checkAccount();
                    tag=next;staged=checkedPage(space,data);
                    if(!staged||staged.next_cursor&&(staged.next_cursor===request?.cursor||request?.previous?.includes(staged.next_cursor))){
                        reset();setNotice('检索结果无法核对，请重新检索。');return;
                    }
                }
                response.checkAccount();
                if(!tag||!staged||response.headers.get('etag')!==tag){
                    reset();setNotice('检索状态已变化，请重新检索。');return;
                }
                const now=performance.now(),timing=lease(proofSent,now,coreWrites);
                if(timing.expires<=0){retry();return;}
                // A new body can still fail its first renewal. Count consecutive
                // expirations until a live, conditional refresh actually succeeds.
                if(response.status===304)retries=0;
                clearTimeout(expires);
                until.current=now+timing.expires;current.current=tag;
                setPage(staged);setNotice('');
                expires=setTimeout(retry,timing.expires);
                renew=setTimeout(refresh,timing.renew);
            }catch{
                if(!valid())return;
                reset();setNotice('暂时无法核验访问权限，摘录已收起。');
            }
        }
        const suspend=()=>{reset();setNotice(navigator.onLine?'':'联网后继续检索。');};
        const deleted=(e:Event)=>{
            if((e as CustomEvent).detail?.space===space){
                reset();submit(null);setNotice('资料已变动，请重新检索。');
            }
        };
        const resume=()=>{reset();retries=0;if(visible())void refresh();};
        const visibility=()=>{if(document.visibilityState==='hidden')suspend();else resume();};
        const revoke=()=>{suspend();onDenied();};
        if(!coreWrites){window.addEventListener('blur',suspend);window.addEventListener('focus',resume);}
        window.addEventListener('pagehide',suspend);
        window.addEventListener('offline',suspend);window.addEventListener('mwb-device-revoked',revoke);
        window.addEventListener('online',resume);window.addEventListener('pageshow',resume);
        window.addEventListener('mwb-data-synced',resume);document.addEventListener('visibilitychange',visibility);
        window.addEventListener('mwb-data-deleted',deleted);
        void refresh();
        return ()=>{active=false;reset();window.removeEventListener('mwb-data-deleted',deleted);
            window.removeEventListener('blur',suspend);window.removeEventListener('pagehide',suspend);
            window.removeEventListener('offline',suspend);window.removeEventListener('mwb-device-revoked',revoke);
            window.removeEventListener('focus',resume);window.removeEventListener('online',resume);window.removeEventListener('pageshow',resume);
            window.removeEventListener('mwb-data-synced',resume);document.removeEventListener('visibilitychange',visibility);};
    },[space,request,revision,onDenied]);

    async function open(index:number){
        const tag=current.current,hit=page?.items[index]?.data;
        if(!tag||!request||!hit||pending===index||performance.now()>=until.current)return;
        opening.current?.abort();
        const controller=new AbortController(),trigger=document.activeElement;
        opening.current=controller;setPending(index);
        const stillCurrent=()=>!controller.signal.aborted&&opening.current===controller&&current.current===tag&&performance.now()<until.current&&
            navigator.onLine&&document.visibilityState==='visible'&&(coreWrites||document.hasFocus());
        function invalid(){
            clear();submit(null);setNotice('这处原文未能核对，请重新检索。');
        }
        try{
            const meeting=hit.source_kind==='MEETING';
            const collection=hit.source_kind && hit.source_kind!=='MEETING'?collections[hit.source_kind]:undefined;
            const url=(meeting||collection)?'/api/v1/'+(collection??'notes')+'/'+hit.source_id+'?'+new URLSearchParams({workspace_id:space,version:String(hit.version),current_only:'true'}):
                '/api/v1/workspaces/'+space+'/documents/'+hit.source_id+'/versions/'+hit.version_id+'?current_only=true';
            const response=await lookup(url,controller.signal);
            if(!stillCurrent())return;
            if(response.status===401||response.status===403){clear();submit(null);onDenied();return;}
            if(!response.ok){invalid();return;}
            const original:unknown=await response.json();
            if(!stillCurrent())return;
            response.checkAccount();
            const proof=await lookup(urlFor(space,request),controller.signal,tag);
            if(!stillCurrent())return;
            if(proof.status===401||proof.status===403){clear();submit(null);onDenied();return;}
            if(proof.status!==304||proof.headers.get('etag')!==tag){invalid();return;}
            response.checkAccount();proof.checkAccount();
            const source=verifiedSource(space,hit,original);
            if(!stillCurrent())return;
            if(!source){invalid();return;}
            opening.current=null;setPending(null);
            const element=document.activeElement;
            if(element!==trigger&&element!==document.body)return;
            select({index,source,focus:element===document.body||!!panel.current?.contains(element)});
        }catch{if(stillCurrent())invalid();}
    }
    function change(next:Request|null,turning=false){
        restore.current=turning?-1:null;
        clear();setNotice('');submit(next);
    }
    function turn(action:'next'|'prev'|'first'){
        if(!request||!page)return;
        const {q,cursor,previous=[]}=request;
        if(action==='next'&&page.next_cursor)change({q,cursor:page.next_cursor,previous:[...previous,cursor??'']},true);
        if(action==='prev'&&previous.length)change({q,cursor:previous.at(-1),previous:previous.slice(0,-1)},true);
        if(action==='first')change({q},true);
    }
    const ready=!!literalMatch(input);
    return <section ref={panel} className="document-search" aria-label="空间文档检索">
        <form className="dr-search" role="search" aria-label="检索空间文档" autoComplete="off"
            onSubmit={e=>{e.preventDefault();if(ready)change({q:input.trim()});}}>
            <label><Icon name="search" size={18}/><input type="search" aria-label="检索词" value={input} maxLength={1000}
                spellCheck={false} enterKeyHint="search" autoComplete="off"
                onChange={e=>{setInput(e.target.value);change(null);}} placeholder="查资料，原句用引号"/></label>
            <button type="submit" className="primary" disabled={!ready}>检索</button>
        </form>
        {notice?<p className="dr-note" role="status" ref={feedback}>{notice}</p>:!page&&
            <p className="dr-note">当前空间的文档、课程笔记、实验、复盘和会议纪要</p>}
        {page&&request&&(reading?
            <Reading key={reading.index} space={space} source={reading.source} hit={page.items[reading.index].data}
                query={request.q} index={reading.index} size={page.items.length} pending={pending} open={open} focus={reading.focus}
                back={()=>{restore.current=reading.index;stopReading();}}/>:
            <Results page={page} query={request.q} number={(request.previous?.length??0)+1}
                pending={pending} open={open} turn={turn} restore={restore}/>)}
    </section>;
}
