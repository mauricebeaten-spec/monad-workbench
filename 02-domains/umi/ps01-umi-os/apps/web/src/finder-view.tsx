import React,{useLayoutEffect,useRef,useState} from 'react';
import {accountRead,confirmVisibleAccess} from './tab-account';
import {checkPassages,pagePath,type CheckedSource} from './finder-passages';
import type {Offered} from './finder-key';
import {lease} from './document-reader';
import {Reading} from './document-results';
import {documentPlace,type DocumentPlace} from './document-edition';

type Props={
    group:Offered[];index:number;scope:string;query:string;
    back:()=>void;open:(at:number)=>void;openVersion:(place:DocumentPlace)=>void;
    deny:()=>void;stale:()=>void;extend:(until:number)=>boolean;
};
type Proof={group:Offered[];sources:CheckedSource[];until:number};
const foreground=()=>navigator.onLine&&document.visibilityState==='visible';

// Only hydrate the file a person selected. Recheck the same search page
// after the bytes arrive, then bind all of this page's matches to that file.
export function FinderView({group,index,scope,query,back,open,openVersion,deny,stale,extend}:Props){
    const [proof,setProof]=useState<Proof|null>(null);
    const access=useRef<Proof|null>(null),waiting=useRef<HTMLButtonElement>(null);
    useLayoutEffect(()=>{
        const control=new AbortController();
        // Loading the deferred code can replace a focused fallback button.
        if(document.activeElement===document.body||document.activeElement===document.documentElement){
            waiting.current?.focus({preventScroll:true});
        }
        let renew:number|undefined,expire:number|undefined;
        const live=()=>!control.signal.aborted&&foreground();
        const reset=()=>{
            window.clearTimeout(renew);window.clearTimeout(expire);
            access.current=null;control.abort();
        };
        const fail=(refused=false)=>{
            if(control.signal.aborted)return;
            reset();setProof(null);
            if(refused)deny();else stale();
        };
        async function read(path:string,tag?:string){
            if(!live())throw Error();
            const answer=await accountRead(path,{credentials:'same-origin',mode:'same-origin',cache:'no-store',
                redirect:'error',headers:tag?{'If-None-Match':tag}:{},
                signal:AbortSignal.any([control.signal,AbortSignal.timeout(10000)])});
            if(!live())throw Error();
            if(answer.status===401||answer.status===403){fail(true);throw Error();}
            answer.checkAccount();
            if(tag?(answer.status!==304||answer.headers.get('etag')!==tag):answer.status!==200){
                void answer.body?.cancel().catch(()=>{});
                throw Error();
            }
            return answer;
        }
        async function load(){
            const {space,documentId,versionId}=group[0];
            const url=pagePath(query,scope,group[0]);
            const doc=await read('/api/v1/workspaces/'+space+'/documents/'+documentId+'/versions/'+versionId+'?current_only=true');
            const body:unknown=await doc.json();
            doc.checkAccount();
            const page=await read(url);
            const tag=page.headers.get('etag');
            if(!tag)throw Error();
            const rows:unknown=await page.json();
            page.checkAccount();
            if(!live())throw Error();
            const sources=await checkPassages(group,rows,body);
            if(!sources)throw Error();
            const checked=sources;
            async function prove(current:string){
                const sent=performance.now();
                const response=await read(url,current);
                await confirmVisibleAccess();
                if(!live())throw Error();
                doc.checkAccount();page.checkAccount();response.checkAccount();
                const now=performance.now(),timing=lease(sent,now,true);
                if(timing.expires<=0||access.current&&access.current.until<=now)throw Error();
                const value={group,sources:checked,until:now+timing.expires};
                if(!extend(value.until))throw Error();
                access.current=value;setProof(value);
                window.clearTimeout(expire);
                expire=window.setTimeout(()=>fail(),timing.expires);
                renew=window.setTimeout(()=>void prove(current).catch(()=>fail()),timing.renew);
            }
            await prove(tag);
        }
        setProof(null);
        void load().catch(()=>fail());
        return reset;
    },[group,scope,query,deny,stale,extend]);

    function ready(){
        const value=access.current;
        return !!value&&foreground()&&value.group===group&&performance.now()<value.until;
    }
    if(!proof||proof.group!==group||!ready())return <div className="cmd-opening">
        <button ref={waiting} type="button" onClick={back}>返回结果</button>
        <span role="status">正在核对原文…</span>
    </div>;
    return <div className="knowledge">
        <section className="document-search" aria-label="快读原文"
            onKeyDown={e=>{
                if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||e.nativeEvent.isComposing||
                    e.keyCode===229||!(e.target instanceof Element)||e.target.closest('input,select,textarea,[contenteditable]'))return;
                if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
                e.preventDefault();e.stopPropagation();
                const to=index+(e.key==='ArrowLeft'?-1:1);
                if(to>=0&&to<group.length&&ready())open(to);
            }}>
            <Reading key={group[index].key} space={group[index].space} hit={proof.sources[index].hit}
                source={proof.sources[index]} query={query} index={index} size={group.length} pending={null}
                back={back} focus open={to=>{if(ready())open(to);}} openVersion={()=>{
                    if(ready())openVersion(documentPlace(group[index].space,proof.sources[index]));
                }}/>
        </section>
    </div>;
}
