import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {ActionRecord} from '../../../packages/contracts/p02';
import {isPinnedNote,noteTitle} from '../../../packages/contracts/task-state';
import {p03Kinds,type P03Record} from '../../../packages/contracts/p03';
import {kindLabels} from './action-common';
import type {LifecycleNote} from './note-list';
import {api,ApiError} from './shared';
import {anchor,pageStamp,textDigest,type Offered} from './finder-key';
import type {KnowledgeKind,WorkbenchSearchTarget} from './workbench-search-types';

export const feedLabels={actions:'行动',notes:'笔记',specialties:'专业事务',search:'知识'};
export type Feed=keyof typeof feedLabels;
export const feeds=Object.keys(feedLabels) as Feed[];
export type Filter=Feed|'all'|'commands';
type RecordResult={preview?:Offered;pinned?:boolean;target:WorkbenchSearchTarget;label:string;title:string;excerpt:string};
type Batch={rows:RecordResult[];cursor:string|null;cache:boolean;visited:ReadonlySet<string>};
type Results=Partial<Record<Feed,Batch>>;
type Hit={workspace_id:string;kind:KnowledgeKind;excerpt:string;navigation:{id:string;version_id:string;workspace_id:string;kind:KnowledgeKind};data:{title:string;field?:string;reference?:{excerpt_hash?:string}}};
const knowledgeLabels:Record<KnowledgeKind,string>={DOCUMENT:'文档',MEETING:'会议纪要',LEARNING:'学习笔记',EXPERIMENT:'实验',REVIEW:'复盘'};
const specialties=new Set<string>(p03Kinds);
const uuid=(s:unknown)=>typeof s==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s);
const invalid=():never=>{throw Error('INVALID_SEARCH_PAGE');};
export function resultKey(r:RecordResult,withPreview=true){
  if(withPreview&&r.preview)return r.preview.key;
  const t=r.target;
  return [t.surface,t.workspace_id,t.id].join('|');
}
function record(feed:Feed,item:unknown,slot:number,cursor?:string,cache=false,stamp=''):RecordResult|null{
  if(!item||typeof item!=='object')return invalid();
  if(feed==='search'){
    const h=item as Hit,n=h.navigation;
    if(!n||!Object.hasOwn(knowledgeLabels,h.kind)||n.kind!==h.kind||n.workspace_id!==h.workspace_id||
      !uuid(n.id)||!uuid(n.version_id)||typeof h.data?.title!=='string'||typeof h.excerpt!=='string')return invalid();
    // Keep the short navigation target unchanged. Only a live, fully
    // positioned document match can offer a preview in this palette.
    let preview:Offered|undefined;
    if(h.kind==='DOCUMENT'&&!cache){
      if(h.data.field==='BODY'){
        if(!stamp)return invalid();
        preview={...(anchor(h.workspace_id,item,slot,cursor)??invalid()),snapshot:stamp};
      }else if('projection_schema' in item&&h.data.field!=='TITLE'&&h.data.field!=='SOURCE')return invalid();
    }
    return {preview,label:knowledgeLabels[h.kind],title:h.data.title,excerpt:h.excerpt,
      target:{surface:'knowledge',workspace_id:h.workspace_id,id:n.id,kind:h.kind,version_id:n.version_id}};
  }
  const r=item as ActionRecord|P03Record;
  const {workspace_id,id,record_kind:kind,content,title}=r;
  if(r.trashed_at)return null;
  if(!uuid(id)||typeof title!=='string'||typeof content!=='string')return invalid();
  if(feed==='notes'){
    if(kind!==undefined&&kind!=='NOTE')return invalid();
    return {title:noteTitle(title),pinned:isPinnedNote(title),excerpt:content,label:'备忘',
      target:{surface:'note',workspace_id,id,note:item as LifecycleNote}};
  }
  if(feed==='specialties'){
    if(!specialties.has(kind))return invalid();
    return {title,excerpt:content,label:kindLabels[kind],target:{surface:'specialty',workspace_id,id,kind}};
  }
  if(kind==='NOTE'||specialties.has(kind)||!Object.hasOwn(kindLabels,kind))return null;
  const data=(r as ActionRecord).data;
  const waiting=kind==='TASK'&&(data?.state==='WAITING'||data?.commitment_direction==='THEY_PROMISED');
  return {title,excerpt:content||(typeof data?.next_step_text==='string'?data.next_step_text:''),label:waiting?'等待':kindLabels[kind],
    target:{surface:'action',workspace_id,id,kind:waiting?'WAITING':kind}};
}

type Page={items:unknown[];next_cursor:string|null;offline_cache_only?:boolean};
type Search={q:string;scope:string;spaces:Set<string>;deny:()=>void};
async function read(feed:Feed,search:Search,cursor?:string):Promise<Batch>{
  const {q,scope,spaces,deny}=search;
  const params=new URLSearchParams({q});
  if(scope)params.set(feed==='search'?'workspace_id':'space',scope);
  if(feed!=='search')params.set('limit','20');
  if(cursor)params.set('cursor',cursor);
  // The shared API also supports device cache reads. Bound the entire operation
  // even if a cache is stuck, while still honouring a subsequently observed denial.
  const request=api<Page>('/api/v1/'+feed+'?'+params,'GET',undefined,undefined,9000,deny).catch(e=>{
    if(e instanceof ApiError&&[401,403].includes(e.status)||e instanceof Error&&e.message==='DEVICE_REVOKED')deny();
    throw e;
  });
  let timer:number|undefined;
  const deadline=new Promise<never>((_,fail)=>{timer=window.setTimeout(()=>fail(Error('TIMEOUT')),10500);});
  const page=await Promise.race([request,deadline]).finally(()=>clearTimeout(timer));
  const next=page?.next_cursor;
  const cache=page?.offline_cache_only;
  if(!Array.isArray(page?.items)||(cache!==undefined&&typeof cache!=='boolean'))return invalid();
  // Cached results form one local batch. They cannot continue a live cursor.
  if(cache?(cursor||next!==null):page.items.length>20)return invalid();
  if(next!==null&&(typeof next!=='string'||!next||next.length>1600||next===cursor))return invalid();
  const needsStamp=feed==='search'&&!cache&&page.items.some(i=>
    (i as {kind?:unknown})?.kind==='DOCUMENT'&&(i as Hit).data?.field==='BODY');
  const stamp=needsStamp?await pageStamp(page):'';
  const rows:RecordResult[]=[],seen=new Set<string>();
  for(const [slot,item] of page.items.entries()){
    const space=(item as {workspace_id?:string})?.workspace_id;
    if(!space||!spaces.has(space)||(scope&&space!==scope))continue;
    const row=record(feed,item,slot,cursor,cache,stamp);
    if(row?.preview){
      if(seen.has(row.preview.key))return invalid();
      seen.add(row.preview.key);
    }
    if(row)rows.push(row);
  }
  if(stamp){
    const ok=await Promise.all(rows.map(async row=>!row.preview||
      (await textDigest(row.excerpt))===(page.items[row.preview.slot] as Hit).data.reference?.excerpt_hash));
    if(!ok.every(Boolean))return invalid();
  }
  return {rows,cursor:next,cache:cache===true,visited:new Set<string>()};
}

type Snapshot={results:Results;failed:Feed[];waiting:Feed[];more?:Feed;issue?:string};
const empty:Snapshot={results:{},failed:[],waiting:[]};
function changed(e:unknown){
  return e instanceof ApiError&&(e.status===409||e.status===400&&e.data?.error==='INVALID_CURSOR');
}
const stale={...empty,issue:'列表有变化，请重新查找。'};

export function useFeeds(q:string,filter:Filter,scope:string,spaces:Set<string>,deny:()=>void,attempt:number){
  // A layout effect alone cannot clear the old rows before another effect
  // records the new keyboard selection. Only render this request's snapshot.
  const identity=useMemo(()=>({}),[q,scope,spaces,filter,deny,attempt]);
  const [snapshot,publish]=useState<Snapshot&{identity?:object}>(empty);
  const state=snapshot.identity===identity?snapshot:empty;
  const setState=(value:Snapshot)=>publish({...value,identity});
  const revision=useRef(0),locked=useRef(false);
  useLayoutEffect(()=>{
    const token=++revision.current;
    locked.current=false;
    if(!q||filter==='commands'){setState(empty);return;}
    const wanted=filter==='all'?feeds:[filter];
    setState({...empty,waiting:wanted});
    const timer=setTimeout(()=>{
      const results:Results={},failed:Feed[]=[];
      let expired=false,unknown=false;
      void Promise.all(wanted.map(async f=>{
        try{results[f]=await read(f,{q,scope,spaces,deny});}
        catch(e){
          if(changed(e))expired=true;
          else if(!(e instanceof ApiError)&&!(e instanceof Error&&['INVALID_SEARCH_PAGE','需要联网完成'].includes(e.message)))unknown=true;
          failed.push(f);
        }
        if(token===revision.current)publish(s=>s.identity===identity?{...s,waiting:s.waiting.filter(n=>n!==f)}:s);
      })).then(()=>{
        if(token!==revision.current)return;
        // Publish records together. No partial batch after an unverified response.
        if(expired)setState(stale);
        else if(unknown)setState({...empty,failed,issue:'未能核对全部响应，请重试或缩小范围。'});
        else setState({...empty,results,failed});
      });
    },180);
    return ()=>{clearTimeout(timer);++revision.current;};
  },[q,scope,spaces,filter,deny,identity]);

  async function more(f:Feed){
    const page=state.results[f];
    if(!page?.cursor||locked.current)return;
    locked.current=true;
    const token=revision.current;
    setState({...state,more:f,issue:''});
    try{
      const next=await read(f,{q,scope,spaces,deny},page.cursor);
      if(token===revision.current){
        if(next.cursor&&page.visited.has(next.cursor))return invalid();
        const batch={...next,rows:page.rows.concat(next.rows),visited:new Set(page.visited).add(page.cursor)};
        setState({...state,results:{...state.results,[f]:batch},issue:''});
      }
    }catch(e){
      if(token===revision.current)setState(changed(e)?stale:
        e instanceof ApiError?{...state,issue:'未能加载下一页，请重试。'}:
        {...empty,issue:'未能核对下一页，请重新查找。'});
    }finally{
      if(token===revision.current)locked.current=false;
    }
  }
  return {...state,loadMore:more};
}
