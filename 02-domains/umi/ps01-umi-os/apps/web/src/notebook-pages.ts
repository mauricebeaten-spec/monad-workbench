import type {LifecycleNote} from './note-list';

export type NoteScope={owner:string;space:string;spaces:ReadonlyArray<{id:string}>;filter:string};
export type NotePage={items:LifecycleNote[];next_cursor:string|null};
export type BookPage=NotePage&{seen:Set<string>};
export class NoteProblem extends Error{
 constructor(){super('备忘列表有变化，请重新读取。');}
}
const id=/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
export const recordId=(x:unknown):x is string=>typeof x==='string'&&id.test(x);
export function instant(x:unknown):x is string{
 if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(x)||!Number.isFinite(Date.parse(x)))return false;
 const date=x.slice(0,10);
 return new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date;
}
export function isNote(row:unknown):row is LifecycleNote{
 if(!row||typeof row!=='object')return false;
 const v=row as LifecycleNote&{deleted_at?:string;quarantined_at?:string;pending_sync?:boolean};
 return v.record_kind==='NOTE'&&recordId(v.id)&&recordId(v.workspace_id)&&recordId(v.created_by)
  &&Number.isSafeInteger(v.row_version)&&v.row_version>0&&typeof v.title==='string'&&typeof v.content==='string'
  &&instant(v.created_at)&&instant(v.updated_at)&&typeof v.is_synthetic==='boolean'
  &&['S0','S1','S2','S3'].includes(v.sensitivity)&&(v.visibility==='WORKSPACE_MEMBERS'||v.visibility==='OWNER_ONLY')
  &&v.deleted_at==null&&v.quarantined_at==null&&!v.pending_sync;
}

export function checkedNotes(value:unknown,scope:NoteScope,limit=30){
 if(!Array.isArray(value)||value.length>limit)throw new NoteProblem();
 const rows:LifecycleNote[]=[],ids=new Set<string>();
 for(const item of value){
  if(!isNote(item)||item.trashed_at!=null||ids.has(item.id.toLowerCase())||
    scope.space&&item.workspace_id!==scope.space||!scope.spaces.some(s=>s.id===item.workspace_id))throw new NoteProblem();
  const own=item.created_by===scope.owner,privateNote=item.visibility==='OWNER_ONLY';
  if(privateNote&&!own||scope.filter==='shared'&&own||scope.filter==='mine'&&!own||
    scope.filter==='private'&&!privateNote||!['all','shared','private','mine'].includes(scope.filter))throw new NoteProblem();
  ids.add(item.id.toLowerCase());rows.push(item);
 }
 return rows;
}
export function checkedPage(value:unknown,scope:NoteScope):NotePage{
 if(!value||typeof value!=='object')throw new NoteProblem();
 const p=value as NotePage&{has_more?:boolean};
 const items=checkedNotes(p.items,scope),next=p.next_cursor;
 if(next!==null&&(typeof next!=='string'||!/^[-_A-Za-z0-9]{1,1600}$/.test(next)||items.length!==30)||
    p.has_more!==!!next)throw new NoteProblem();
 return {items,next_cursor:next};
}

// A refresh reconstructs the same depth in memory. Never splice a partial
// snapshot into the current selection or continue after a route change.
export async function collectPages(load:(cursor?:string)=>Promise<unknown>,scope:NoteScope,current:()=>boolean,
 prior?:BookPage,target=0):Promise<BookPage|null>{
 const seen=new Set(prior?.seen),items=prior?.items.slice()??[];
 const ids=new Set(items.map(n=>n.id.toLowerCase()));
 let next=prior?.next_cursor??undefined;
 if(prior&&!next)throw new NoteProblem();
 const budget=prior?1:Math.max(1,Math.ceil(target/30));
 for(let count=0;count<budget;count++){
  if(!current())return null;
  const raw=await load(next);
  if(!current())return null;
  const page=checkedPage(raw,scope);
  if(page.next_cursor&&seen.has(page.next_cursor))throw new NoteProblem();
  for(const note of page.items){
   const key=note.id.toLowerCase();
   if(ids.has(key))throw new NoteProblem();
   ids.add(key);items.push(note);
  }
  if(page.next_cursor)seen.add(page.next_cursor);
  if(!page.next_cursor||items.length>=target)return {items,next_cursor:page.next_cursor,seen};
  next=page.next_cursor;
 }
 throw new NoteProblem();
}

export function shortExcerpt(content:string,title:string,query:string){
 const text=content.split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&line!==title.trim()).join(' ');
 const index=query?literal(query).exec(text)?.index??0:0;
 let from=Math.max(0,index-4),to=from+236;
 if(from&&/[\uDC00-\uDFFF]/.test(text.charAt(from)))from--;
 if(/[\uDC00-\uDFFF]/.test(text.charAt(to)))to--;
 return (from?'…':'')+text.slice(from,to)+(to<text.length?'…':'');
}
export const literal=(value:string)=>new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'iu');
