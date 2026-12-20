import test from 'node:test';
import assert from 'node:assert/strict';
import {checkedPage,collectPages,checkedNotes,NoteProblem,shortExcerpt} from '../../apps/web/src/notebook-pages';
import {explicitTitle,saveReceipt,lifeReceipt} from '../../apps/web/src/notebook-ops';
const uid=(i:number)=>'00000000-0000-4000-9000-'+String(i).padStart(12,'0');
const owner=uid(1),space=uid(2),other=uid(3),scope={owner,space,spaces:[{id:space},{id:other}],filter:'all'};
const note=(i:number)=>({id:uid(i+10),workspace_id:space,created_by:owner,is_synthetic:true as const,
 title:'合成 '+i,content:'逐字核对',record_kind:'NOTE' as const,visibility:'OWNER_ONLY' as const,sensitivity:'S1' as const,
 row_version:1,created_at:'2026-01-01T00:01:00Z',updated_at:'2026-01-01T00:01:00Z'});
const page=(at:number,total:number,cursor:string|null)=>({items:Array.from({length:total},(_,i)=>note(i+at)),next_cursor:cursor,has_more:!!cursor});
const a=note(0);
for(const [name,value] of Object.entries({
  empty:null,items:{},badShape:{items:'x'},giant:page(0,31,null),repeated:{items:[a,a],next_cursor:null},
  missing:{items:[a],has_more:true},invalid:{items:[a],next_cursor:3},
  conflict:{...page(0,5,null),has_more:true},mismatch:{...page(0,30,'abc'),has_more:false},
  emptyPage:page(0,0,'loop'),badCursor:page(0,30,'a/b'),oversized:page(0,30,'a'.repeat(1601)),
})){
 test('reject page '+name,()=>assert.throws(()=>checkedPage(value,scope),NoteProblem));
}
for(const [name,patch] of Object.entries({
  foreign:{workspace_id:other},unknown:{workspace_id:uid(8)},private:{created_by:other},badKind:{record_kind:'TASK'},
  wrongId:{id:'not-an-id'},badCreator:{created_by:'foreign'},unknownVisibility:{visibility:'OTHER'},
  futureTrash:{trashed_at:'now'},time:{updated_at:'not a date'},title:{title:3},content:{content:null},
  zero:{row_version:0},huge:{row_version:Number.MAX_SAFE_INTEGER+1},fraction:{row_version:1.2},gone:{deleted_at:'now'},
})){
 test('reject record '+name,()=>assert.throws(()=>checkedNotes([{...a,...patch}],scope),NoteProblem));
}
test('shared notes are visible only from an authorized workspace and matching filter',()=>{
 const row={...a,workspace_id:other,visibility:'WORKSPACE_MEMBERS',created_by:other};
 const all={...scope,space:''};
 for(const filter of ['all','shared'])assert.equal(checkedNotes([row],{...all,filter}).length,1);
 for(const filter of ['mine','private'])assert.throws(()=>checkedNotes([row],{...all,filter}),NoteProblem);
 assert.throws(()=>checkedNotes([row],{...scope,filter:'shared'}),NoteProblem);
 assert.throws(()=>checkedNotes([a],{...scope,filter:'shared'}),NoteProblem);
});
test('ordinary traversal and fresh traversal stay separate',async()=>{
 const first=await collectPages(()=>Promise.resolve(page(0,30,'A')),scope,()=>true);
 const tail=await collectPages(()=>Promise.resolve(page(30,3,null)),scope,()=>true,first!);
 assert.equal(first?.items.length,30);assert.equal(tail?.items.length,33);assert.equal(tail?.next_cursor,null);
 const calls:(string|undefined)[]=[];
 const retained=await collectPages(async bookmark=>{calls.push(bookmark);return bookmark?page(30,2,null):page(0,30,'A');},scope,()=>true,undefined,33);
 assert.deepEqual(calls,[undefined,'A']);assert.equal(retained?.items.length,32);
});
for(const [name,step] of [['stuck',page(30,30,'A')],['mixed',page(25,30,'B')],['no progress',page(0,30,'B')]] as const){
 test('refresh refuses '+name,async()=>{
  let count=0;
  await assert.rejects(()=>collectPages(async()=>++count===1?page(0,30,'A'):count<6?step:page(100,1,null),scope,()=>true,undefined,120),NoteProblem);
  assert.equal(count,2);
 });
}
test('old query never schedules another page',async()=>{
 let n=0,active=true;
 const result=await collectPages(async()=>{active=false;n++;return page(0,30,'abc')},scope,()=>active,undefined,120);
 assert.equal(result,null);assert.equal(n,1);
});
test('bounded progress under varying cursors',async()=>{
 let i=0;
 await assert.rejects(()=>collectPages(async()=>page(i++,1,'x'+i),scope,()=>true,undefined,80),NoteProblem);
 assert(i<=3);
});
test('title pin fits only when fully reversible',()=>{
 const title='A'.repeat(235)+'😀';
 assert.equal(explicitTitle(title,true),'📌 '+title);
 assert.equal(explicitTitle('📌 '+title,false),title);
 assert.throws(()=>explicitTitle(title+'尾',true),/标题/);
 assert.throws(()=>explicitTitle('v'.repeat(241),false),/标题/);
 assert.throws(()=>explicitTitle('📌 📌 两张',false),/标题/);
 assert.throws(()=>explicitTitle('abc\ud800',true),/标题/);
 assert.throws(()=>explicitTitle('📌 ',false),/标题/);
 assert.equal(explicitTitle('关 键 字',true),'📌 关 键 字');
});
test('title and note body must be preserved by receipts',()=>{
 const patch={...a,row_version:2},deleted={...patch,trashed_at:a.updated_at};
 assert(saveReceipt(patch,a,owner,space,a.title,a.content,a.visibility));
 assert(saveReceipt(a,undefined,owner,space,a.title,a.content,a.visibility));
 assert(lifeReceipt(deleted,a,false));
 assert(lifeReceipt({...patch,row_version:3,trashed_at:null},deleted,true));
 for(const bad of [{id:uid(900)},{row_version:3},{content:'wrong'},{title:'error'},{record_kind:'TASK'},
  {created_by:other},{workspace_id:other},{visibility:'WORKSPACE_MEMBERS'},{pending_sync:true}]){
  assert(!saveReceipt({...patch,...bad},a,owner,space,a.title,a.content,a.visibility));
  assert(!lifeReceipt({...deleted,...bad},a,false));
 }
 assert(!lifeReceipt(patch,a,false));
 assert(!lifeReceipt({...deleted,trashed_at:'invalid'},a,false));
 assert(!saveReceipt(deleted,a,owner,space,a.title,a.content,a.visibility));
});
test('long previews include late hit and never split surrogate pairs',()=>{
 const memo='标题\n'+('🚀'.repeat(2100))+'终点尾记';
 const shown=shortExcerpt(memo,'标题','终点');
 assert(shown.includes('终点尾记')&&shown.length<280&&!shown.includes('标题'));
 assert.equal(shortExcerpt('标题\n   \n 一行\n 二行','标题','').trim(),'一行 二行');
 for(const term of ['', '终点'])assert(!/[\ud800-\udfff]/u.test(shortExcerpt(memo,'标题',term)));
});
test('requires explicit pagination signal and complete metadata even for a single item',()=>{
 assert.throws(()=>checkedPage({items:[a],next_cursor:null},scope),NoteProblem);
 assert.throws(()=>checkedPage({items:page(0,30,null).items,next_cursor:'abc'},scope),NoteProblem);
 for(const bad of [{created_at:undefined},{created_at:''},{created_at:'2026-02-30T08:30:00Z'},
  {updated_at:'2026-01-01T09:00'},{updated_at:'2026-01-01T25:00:00Z'},{sensitivity:undefined},
  {sensitivity:'S8'},{is_synthetic:null}]){
   assert.throws(()=>checkedNotes([{...a,...bad}],scope),NoteProblem);
   assert(!saveReceipt({...a,...bad},undefined,owner,space,a.title,a.content,a.visibility));
   assert(!lifeReceipt({...a,...bad,trashed_at:a.updated_at,row_version:2},a,false));
 }
 const real={...a,is_synthetic:false,updated_at:'2026-01-01T08:02:11.123456+08:00'};
 assert.equal(checkedNotes([real],scope)[0].id,a.id);
});
