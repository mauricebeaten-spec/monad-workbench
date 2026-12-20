import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {anchor,groupFor,pageStamp} from '../../apps/web/src/finder-key.ts';
import {passage,checkPassages as verify,pagePath,type Passage} from '../../apps/web/src/finder-passages.ts';

const id=(n:number)=>'00000000-2000-4000-8000-'+String(n).padStart(12,'0');
const workspace_id=id(1),doc=id(2),version=id(3);
const text='🪞高光前的反光。',excerpt='反光。';
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
function row(n=2,page=21){
 const data={source_id:doc,version:4,version_id:version,title:'手记.pdf',source_label:'周末工坊',field:'BODY',match:'EXACT',
   ordinal:n,excerpt,location:{fragment:n,page_basis:'PDF_PHYSICAL',page,position:{item:2},start_char:5,end_char:8},
   reference:{source_id:doc,source_version:'4',locator:'pdf/page/'+page+'/item/2/chars/5-8',excerpt_hash:digest(excerpt)}};
 return {id:version,workspace_id,row_version:4,kind:'DOCUMENT',data,excerpt,projection_schema:'document-search.v1',
   navigation:{route:'/knowledge',tab:'documents',kind:'DOCUMENT',workspace_id,id:doc,version_id:version}};
}
const raw=row(), item=passage(workspace_id,raw,0)!;
const second=row(3,22),other=passage(workspace_id,second,1)!;
const source={id:version,document_id:doc,workspace_id,version_no:4,filename:raw.data.title,source_label:raw.data.source_label,
 extracted:{status:'TEXT',page_basis:'PDF_PHYSICAL',fragments:[
   {page:1,location:{item:1},text:'开头'}, {page:21,location:{item:2},text}, {page:22,location:{item:2},text}]}};
const page={items:[raw,second],next_cursor:null};
async function checkPassages(group:Passage[],fresh:unknown,doc:unknown){
 const snapshot=await pageStamp(fresh&&typeof fresh==='object'&&'items' in fresh?fresh as typeof page:page);
 return verify(group.map(p=>({...p,snapshot})),fresh,doc);
}
test('an unchanged selected file cannot revive a removed sibling, changed cursor or reordered page',async()=>{
 const snap=await pageStamp(page);
 const bound={...item,snapshot:snap};
 assert(await verify([bound],page,source));
 assert.equal(await verify([bound],{...page,items:[raw]},source),null);
 assert.equal(await verify([bound],{...page,next_cursor:'later'},source),null);
 assert.equal(await verify([bound],{...page,items:[second,raw]},source),null);
 assert.equal(await verify([bound,{...other,snapshot:''}],page,source),null);
 assert.equal(await verify([{...bound,snapshot:''}],page,source),null);
});
test('retain distinct PDF items without exposing content in a key',()=>{
 assert.match(item.position,/21/);
 assert.match(item.position,/2/);
 assert.notEqual(other.key,item.key);
 for(const piece of [raw.data.title,raw.data.source_label,excerpt])assert(!item.key.includes(piece));
 assert.equal(passage(workspace_id,structuredClone(raw),0)!.key,item.key);
});
test('bound group is the same workspace, file, version and page of search results',()=>{
 const peers=[{...item,space:id(5)},{...item,documentId:id(8)},{...item,versionId:id(7)},
    passage(workspace_id,row(5,24),2,'next')!,item,other];
 const group=groupFor(other,peers);
 assert.deepEqual(group,[item,other]);
});
test('reject missing or inconsistent references, positions, envelope or locator',()=>{
 for(const edit of [
  (r:any)=>r.id=id(9),(r:any)=>r.row_version++,(r:any)=>r.data.source_kind='LEARNING',(r:any)=>r.excerpt='错',
  (r:any)=>r.navigation.tab='learning',(r:any)=>r.navigation.kind='MEETING',(r:any)=>r.navigation.id=id(4),
  (r:any)=>r.navigation.workspace_id=id(2),(r:any)=>r.data.location.page=0,(r:any)=>r.data.location.fragment++,
  (r:any)=>r.data.location.start_char=4,(r:any)=>r.data.location.end_char=9,(r:any)=>r.data.location.position.item++,
  (r:any)=>r.projection_schema='unknown',(r:any)=>r.data.reference.source_id=id(99),(r:any)=>r.data.reference.source_version='5',
  (r:any)=>r.data.reference.locator+=' ',(r:any)=>r.data.reference.excerpt_hash='aaaaaaaa',(r:any)=>delete r.data.reference,
  (r:any)=>r.data.reference=[],(r:any)=>r.data.location.page_basis='SCREENSHOT',(r:any)=>r.data.field='TITLE',
  (r:any)=>r.data.ordinal=1.5,(r:any)=>r.data.location.page=Number.MAX_SAFE_INTEGER+1]){
  const r=structuredClone(raw);edit(r);
  assert.equal(anchor(workspace_id,r,0),null,edit.toString());
  assert.equal(passage(workspace_id,r,0),null,edit.toString());
 }
 for(const index of [-1,20,.5,NaN])assert.equal(passage(workspace_id,raw,index),null);
 assert.equal(passage(id(9),raw,0),null);
 assert.equal(passage(workspace_id,null,0),null);
});
test('proof query preserves the initial filter, cursor and UTF-8 search',()=>{
 assert.equal(pagePath('a +b&光','',item),'/api/v1/search?q=a+%2Bb%26%E5%85%89');
 const target=passage(workspace_id,raw,0,'p+q/=')!;
 assert.equal(pagePath('x',workspace_id,target),'/api/v1/search?q=x&workspace_id='+workspace_id+'&cursor=p%2Bq%2F%3D');
 assert.throws(()=>pagePath('x',id(9),target));
 assert.throws(()=>pagePath('',workspace_id,item));
});
test('two hits share the authenticated original and keep Unicode offsets',async()=>{
 const result=await checkPassages([item,other],page,source);
 assert(result);
 assert.deepEqual(result.map(r=>r.index),[1,2]);
 assert.deepEqual(result[0].span,{start:6,end:9});
 assert.strictEqual(result[0].fragments,result[1].fragments);
});
test('fresh rows can be mixed by space, but cannot move or silently change',async()=>{
 const items=[{...second,workspace_id:id(4)},raw];
 assert(await checkPassages([passage(workspace_id,raw,1)!],{items,next_cursor:null},source));
 for(const changed of [[second,raw],[raw],[raw,{...second,data:{...second.data,match:'SEGMENTED'}}],
   [raw,{...second,excerpt:'变动'}],[raw,{...second,workspace_id:id(4)}],[raw,{...second,data:{...second.data,title:'别的.pdf'}}]]){
  const seal=await pageStamp(page);
  assert.equal(await verify([item,other].map(p=>({...p,snapshot:seal})),{items:changed,next_cursor:null},source),null);
 }
 assert.equal(await checkPassages([item],{items:Array(21).fill(raw),next_cursor:null},source),null);
 assert.equal(await checkPassages([item],null,source),null);
 assert.equal(await checkPassages([],page,source),null);
 assert.equal(await checkPassages([item,item],page,source),null);
});
test('matching digest strings alone do not prove a passage',async()=>{
 const fake=structuredClone(raw);fake.data.reference.excerpt_hash='f'.repeat(64);
 assert.equal(await checkPassages([passage(workspace_id,fake,0)!],{items:[fake],next_cursor:null},source),null);
});
test('deny stale source details, changed text and wrong page',async()=>{
 for(const edit of [
  (s:any)=>s.workspace_id=id(4),(s:any)=>s.version_no++,(s:any)=>s.id=id(4),(s:any)=>s.document_id=id(9),
  (s:any)=>s.source_label='变了',(s:any)=>s.extracted.fragments[1].text='🪞高光前的别处。',
  (s:any)=>s.extracted.fragments[1].location.item++,(s:any)=>s.extracted.fragments[1].page++,
  (s:any)=>s.extracted.fragments.splice(0,1)]){
  const doc=structuredClone(source);edit(doc);
  assert.equal(await checkPassages([item],page,doc),null);
 }
});
test('Word locations use paragraph number, not rendered PDF page',async()=>{
 const r:any=row(),original:any=structuredClone(source);
 r.data.location={...r.data.location,page_basis:'OOXML_EXPLICIT_BREAKS',page:1,position:{paragraph:57}};
 r.data.reference.locator='word/document.xml/paragraph/57/break-group/1/chars/5-8';
 original.extracted={page_basis:'OOXML_EXPLICIT_BREAKS',status:'TEXT',fragments:[
  {page:1,location:{paragraph:56},text:'引文'},{page:1,location:{paragraph:57},text}]};
 const spot=passage(workspace_id,r,0)!;
 assert.match(spot.position,/57/);assert(!spot.position.includes('页'));
 assert(await checkPassages([spot],{items:[r],next_cursor:null},original));
 r.data.location.position.paragraph=12;
 assert.equal(passage(workspace_id,r,0),null);
});

test('compact anchor holds only navigation and position, no document or query text',async()=>{
 const spot=anchor(workspace_id,raw,0)!;
 for(const text of [raw.data.title,raw.data.excerpt,raw.data.source_label,raw.data.reference.excerpt_hash])assert(!JSON.stringify(spot).includes(text));
 const ok={...spot,snapshot:await pageStamp(page)};
 const checked=await verify([ok],page,source);
 assert(checked);
 assert.equal(checked[0].hit.excerpt,raw.data.excerpt);
 for(const edit of [{space:id(7)},{versionId:id(4)},{documentId:id(5)},{ordinal:8},{position:'错误'},{slot:1},{key:'别处'}]){
  assert.equal(await verify([{...ok,...edit}],page,source),null);
 }
});
test('the compact label cannot authorize a malformed locator',async()=>{
 const fake=structuredClone(raw);
 fake.data.reference.locator='pdf/page/70/item/2/chars/5-8';
 const bad={items:[fake],next_cursor:null};
 assert.equal(anchor(workspace_id,fake,0),null);
 const pos=anchor(workspace_id,raw,0)!;
 assert.equal(await verify([{...pos,snapshot:await pageStamp(bad)}],bad,source),null);
});
