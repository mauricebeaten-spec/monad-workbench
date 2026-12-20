import {randomBytes} from 'node:crypto';
import {hasLocalId,realDay,validPreview} from '../contracts/triage-text.ts';
import type {TriageContext} from '../contracts/task-waiting.ts';

// These are local storage types. Neither them nor the user's membership list
// travel with a draft. All unscoped requests use the same generic vocabulary.
const categories = new Map([
    ['WORK','SALES'],['GOVERNANCE','LEGAL'],['STUDY','COURSE'],['NOTES','INBOX']
]);
export const triageEnvelope = 'monad.triage.v1';
export const routeChoices = (focused:boolean) => focused?['HERE']:[...categories.values()];
export const triageFields = ['kind','route','title','content','due_date','time_hm','counterparty_label','goal','next_step_text'] as const;

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const ticketPattern=/^req_[a-p]{16}$/u;
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function invalid():never { throw Error('INVALID_TRIAGE'); }
function day(date:unknown,weekday:unknown) {
    if(!realDay(date)||(new Date(date+'T00:00:00Z').getUTCDay()||7)!==weekday)invalid();
}

export function snapshotSpaces(ctx:TriageContext):TriageContext {
    const {spaces,scope,date,weekday}=ctx;
    day(date,weekday);
    if(!Array.isArray(spaces)||spaces.length<1||spaces.length>categories.size)invalid();
    const ids=new Set<string>(),types=new Set<string>();
    const safe=spaces.map(({id,type})=>{
        if(typeof id!=='string'||!uuid.test(id)||!categories.has(type)||ids.has(id)||types.has(type))invalid();
        ids.add(id);types.add(type);
        return {id,type};
    });
    if(scope!==undefined&&!ids.has(scope))invalid();
    return {date,weekday,spaces:safe,...(scope?{scope}:{})};
}

// Also checked at the Windows boundary, independent of the originating process.
export function parseTodayEnvelope(content:unknown) {
    if(typeof content!=='string'||content.length>14000)invalid();
    let v:unknown;
    try{v=JSON.parse(content);}catch{invalid();}
    if(!record(v)||Object.keys(v).length!==(v.preview===undefined?5:6)||v.preview!==undefined&&!validPreview(v.preview)||typeof v.focused!=='boolean'||
       typeof v.ticket!=='string'||!ticketPattern.test(v.ticket)||typeof v.text!=='string'||
       !v.text.trim()||v.text.length>2000||hasLocalId(v.text))invalid();
    day(v.date,v.weekday);
    const out={ticket:v.ticket,focused:v.focused,date:v.date,weekday:v.weekday,text:v.text,...(v.preview!==undefined?{preview:v.preview}:{})};
    if(JSON.stringify(out)!==content)invalid();
    return out;
}

export function projectToday(context:TriageContext,text:string,preview?:string) {
    const {spaces,scope,date,weekday}=snapshotSpaces(context);
    const destinations=new Map<string,string>();
    for(const {id,type} of spaces){
        if(!scope)destinations.set(categories.get(type)!,id);
        else if(scope===id)destinations.set('HERE',id);
    }
    // Bind the result to this invocation. This random reference isn't a credential.
    const ticket='req_'+randomBytes(8).toString('hex').replace(/./gu,n=>String.fromCharCode(97+parseInt(n,16)));
    const content=JSON.stringify({ticket,focused:!!scope,date,weekday,text,preview});
    parseTodayEnvelope(content);
    return {content,restore(value:unknown){
        if(!record(value)||Object.keys(value).length!==2||value.ticket!==ticket||
           !Array.isArray(value.items)||value.items.length<1||value.items.length>8)invalid();
        return {items:value.items.map((item:unknown)=>{
            if(!record(item)||Object.keys(item).length!==triageFields.length)invalid();
            const route=item.route;
            const target=typeof route==='string'&&destinations.get(route);
            if(!target)invalid();
            const restored:Record<string,string>={workspace_id:target};
            for(const name of triageFields){
                const field=item[name];
                if(typeof field!=='string'||hasLocalId(field)||(name==='title'&&!field.trim()))invalid();
                if(name!=='route'&&field!=='')restored[name]=field;
            }
            return restored;
        })};
    }};
}
