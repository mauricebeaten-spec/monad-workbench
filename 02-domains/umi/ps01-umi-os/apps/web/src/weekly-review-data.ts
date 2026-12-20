import {DateTime} from 'luxon';
import {noteTitle} from '../../../packages/contracts/task-state';
import type {ActionPage,ActionRecord} from '../../../packages/contracts/p02';
import type {DailyTodayOverview} from '../../../packages/contracts/task-waiting';
import type {LifecycleNote} from './note-list';
import {ApiError,rawApi,type Space} from './shared';

type NotePage={items:LifecycleNote[];next_cursor:string|null};
export type WaitingItem={id:string;workspace_id:string;title:string;row_version:number;counterparty_label?:string};
type Scope={scope:string;spaces:Space[];user:{id:string;timezone:string};verify:(force:boolean)=>Promise<boolean>|null;sameActor:()=>boolean;zoneNow:()=>string};
type Page=ActionPage|NotePage;
export type List='done'|'notes'|'waiting';
export type ReviewData={
    overview:DailyTodayOverview;
    done:ActionRecord[];notes:LifecycleNote[];waiting:WaitingItem[];
    waitingTotal:number|null;
    next:Record<List,string|null>;visited:Record<List,string[]>;
};
export class ReviewMismatch extends Error {}

export function lostAccess(e:unknown){
    return e instanceof ApiError&&[401,403,404].includes(e.status)||
        e instanceof Error&&['UNAUTHENTICATED','DEVICE_REVOKED'].includes(e.message);
}
export async function verifyReview(context:Scope){
    const valid=context.sameActor;
    if(!valid()||!await context.verify(true)||!valid()||context.zoneNow()!==context.user.timezone)
        throw new ReviewMismatch('当前账户或空间暂时无法核验，请刷新复盘。');
}
export function requireCurrentDay(data:ReviewData,timezone:string){
    if(timezone!==data.overview.timezone||data.overview.date!==DateTime.now().setZone(timezone).toISODate())
        throw new ReviewMismatch('日期已变化，请刷新复盘。草稿会保留。');
}
function allowed(context:Scope,item:{workspace_id:string}){
    return (!context.scope||context.scope===item.workspace_id)&&context.spaces.some(s=>s.id===item.workspace_id);
}
const get=<T,>(url:string,actor:string)=>rawApi<T>(url,'GET',undefined,undefined,{'X-Mwb-Expected-Actor':actor},undefined,12000);
function page(list:List,{scope,user}:Scope,cursor?:string){
    const query=new URLSearchParams(list==='notes'?'sort=updated&filter=all&state=active&limit=20':
        list==='done'?'kind=TASK&status=DONE&sort=updated&limit=30':'kind=TASK&task_bucket=waiting&limit=30');
    if(scope)query.set('space',scope);
    if(cursor)query.set('cursor',cursor);
    return get<Page>((list==='notes'?'/api/v1/notes?':'/api/v1/actions?')+query,user.id);
}

function merge(context:Scope,source:ReviewData,list:List,chunk:Page):ReviewData{
    const cursor=chunk.next_cursor||null;
    if(cursor&&(typeof cursor!=='string'||source.visited[list].includes(cursor)))
        throw new ReviewMismatch('明细页码已变化，请刷新复盘。');
    const data={...source,next:{...source.next,[list]:cursor},
        visited:cursor?{...source.visited,[list]:[...source.visited[list],cursor]}:source.visited};
    const {timezone,date}=source.overview;
    const start=DateTime.fromISO(date,{zone:timezone}).minus({days:6}).toISODate()!;
    const inWeek=(stamp:string)=>{
        const day=DateTime.fromISO(stamp,{zone:timezone}).toISODate();
        return !!day&&day>=start&&day<=date;
    };
    if(!chunk.items.every(row=>allowed(context,row)))throw new ReviewMismatch('明细不属于当前空间，请刷新复盘。');
    if(list==='notes'){
        const rows=new Map(source.notes.map(n=>[n.id,n]));
        for(const n of (chunk as NotePage).items)if(!n.trashed_at&&inWeek(n.updated_at))rows.set(n.id,n);
        data.notes=[...rows.values()];
    }else if(list==='done'){
        const rows=new Map(source.done.map(t=>[t.id,t]));
        for(const t of (chunk as ActionPage).items){
            if(!t.trashed_at&&t.record_kind==='TASK'&&t.data.state==='DONE'&&inWeek(t.updated_at))rows.set(t.id,t);
        }
        data.done=[...rows.values()];
    }else{
        // The waiting endpoint pages by offset. Union commitments supplied by
        // the overview, but never treat an offset gap as a complete list.
        const {total,items}=chunk as ActionPage;
        const changed=()=>new ReviewMismatch('等待与承诺列表已变化，请刷新复盘。');
        if(!Number.isSafeInteger(total)||total<0||source.waitingTotal!==null&&total!==source.waitingTotal)throw changed();
        const rows=new Map(source.waiting.map(t=>[t.id,t]));
        for(const t of items){
            const {state,is_commitment,counterparty_label}=t.data;
            if(t.trashed_at||t.record_kind!=='TASK'||state==='DONE'||state==='CANCELLED'||
                !(is_commitment||state==='WAITING'||state==='SUBMITTED'))throw changed();
            const old=rows.get(t.id);
            if(old&&(old.row_version!==t.row_version||old.workspace_id!==t.workspace_id))throw changed();
            rows.set(t.id,{id:t.id,title:t.title,workspace_id:t.workspace_id,row_version:t.row_version,counterparty_label});
        }
        if(rows.size>total||!cursor&&rows.size!==total)throw changed();
        data.waitingTotal=total;
        data.waiting=[...rows.values()];
    }
    return data;
}

export async function readReview(context:Scope):Promise<ReviewData>{
    const {scope,user}=context;
    await verifyReview(context);
    const [overview,done,waiting,notes]=await Promise.all([
        get<DailyTodayOverview>('/api/v1/daily-today'+(scope?'?space='+encodeURIComponent(scope):''),user.id),
        page('done',context),page('waiting',context),page('notes',context),
    ]);
    if((overview.scope??'')!==scope||overview.timezone!==user.timezone||
        overview.date!==DateTime.now().setZone(user.timezone).toISODate()||
        ![...overview.active_projects,...overview.overdue_tasks,...overview.open_commitments].every(row=>allowed(context,row)))
        throw new ReviewMismatch('复盘日期或空间与当前账户不一致，请刷新核对。');
    const counts=[overview.review_counts?.done_last_7,overview.review_counts?.notes_last_7];
    if(counts.some(n=>!Number.isSafeInteger(n)||n<0))throw new ReviewMismatch('概览计数不完整，请刷新复盘。');
    const start:ReviewData={overview,done:[],notes:[],waitingTotal:null,
        waiting:overview.open_commitments.filter(t=>t.is_commitment&&t.state!=='DONE'&&t.state!=='CANCELLED'),
        next:{done:null,waiting:null,notes:null},visited:{done:[],waiting:[],notes:[]}};
    const completed=merge(context,start,'done',done);
    const active=merge(context,completed,'waiting',waiting);
    return merge(context,active,'notes',notes);
}

export async function readMore(context:Scope,source:ReviewData,list:List){
    const cursor=source.next[list];
    if(!cursor)return source;
    await verifyReview(context);
    const result=await page(list,context,cursor);
    requireCurrentDay(source,context.zoneNow());
    return merge(context,source,list,result);
}

// Overview counts and lists are separate reads. Pins can put older notes
// before a recent note. Never infer a zero total from an empty first page.
export function progress(data:ReviewData,list:List){
    const n=data[list].length,hasNext=!!data.next[list];
    const total=list==='waiting'?data.waitingTotal??n:list==='notes'?data.overview.review_counts.notes_last_7:data.overview.review_counts.done_last_7;
    const unit=list==='notes'?'条':'项';
    if(n===total)return {more:false,text:''};
    const more=n<total&&hasNext;
    return {more,text:more?'已列出 '+n+' / '+total+' '+unit+'。':
        '概览 '+total+' '+unit+'，当前明细 '+n+' '+unit+'。请刷新核对。'};
}
export function weekSummary(data:ReviewData,range:string){
    const {overview,done,waiting,notes}=data;
    function section(heading:string,items:string[],list?:List){
        const hint=list?progress(data,list).text:'';
        const lines=items.map(text=>'• '+text);
        if(hint)lines.push(hint);
        return '\n'+heading+'\n'+(lines.length?lines.join('\n'):'暂无');
    }
    return ['近七日复盘 · '+range,
        '按期率 '+overview.metrics.on_time_rate+'% · 活跃项目 '+overview.active_projects.length+' 个',
        '按更新时间统计 · 已完成任务 '+overview.review_counts.done_last_7+' 项 · 备忘 '+overview.review_counts.notes_last_7+' 条',
        section('已完成任务',done.map(r=>r.title),'done'),
        section('项目续接',overview.active_projects.map(p=>p.title+(p.summary?' · '+p.summary:''))),
        section('待清逾期',overview.overdue_tasks.map(t=>t.title)),
        section('等待跟进',waiting.map(t=>t.title),'waiting'),
        section('更新的备忘',notes.map(n=>noteTitle(n.title)),'notes')].join('\n');
}
