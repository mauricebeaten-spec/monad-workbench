import assert from 'node:assert/strict';
import test from 'node:test';
import {checkedPage,verifiedSource,displayRange,textPlan,lease,literalMatch,splitMark,type SearchHit} from '../../apps/web/src/document-reader.ts';

const id=(n:number)=>'00000000-1000-4000-8000-'+String(n).padStart(12,'0');
const space=id(1), doc=id(2), version=id(3);
const text='🧪高光前的反光。', excerpt='反光。';
const where={fragment:2,page_basis:'PDF_PHYSICAL',page:3,position:{item:6},start_char:5,end_char:8};
const hit:SearchHit={source_id:doc,version:5,version_id:version,title:'观察.pdf',source_label:'小记',
    field:'BODY',match:'EXACT',ordinal:2,excerpt,location:where};
const pdf={id:version,document_id:doc,workspace_id:space,version_no:5,filename:hit.title,source_label:hit.source_label,
    extracted:{status:'TEXT',page_basis:where.page_basis,fragments:[
        {page:2,location:{item:11},text:'另页'}, {text,page:3,location:{item:6}}]}};
function envelope(data=hit){
    const kind=data.source_kind??'DOCUMENT';
    return {id:data.version_id,workspace_id:space,row_version:data.version,kind,data,
        navigation:{route:'/knowledge',id:data.source_id,version_id:data.version_id,workspace_id:space,kind}};
}
const row=envelope(),page={items:[row],next_cursor:'second'};
const meet:SearchHit={...hit,ordinal:3,source_kind:'MEETING',title:'复盘会',source_label:'会议笔记',
    location:{...where,page:null,page_basis:'MEETING_PARAGRAPH',fragment:3,position:{paragraph:3}}};
const note={id:doc,row_version:5,workspace_id:space,data:{version_id:version,title:meet.title,markdown:'第一条\r\n\r\n'+text}};
const course:SearchHit={...hit,title:'学习记录',source_label:'学习条目',source_kind:'LEARNING',source_field:'section',
    content_origin:'COURSE_SOURCE',location:{...where,page:null,page_basis:'LEARNING_PARAGRAPH',position:{paragraph:2}}};
const para={ordinal:2,content_origin:course.content_origin,field:'section',text};
const record={...note,data:{kind:'LEARNING',version_id:version,title:course.title,paragraphs:[para,{...para,ordinal:4,text:'另段'}]}};

test('bind the entire page to workspace, record, kind and version',()=>{
    assert.equal(checkedPage(space,page)?.items.length,1);
    for(const fake of [null,{},envelope({...hit,source_id:'../outside'}), {...row,id:id(10)}, {...row,row_version:6},{...row,kind:'MEETING'},
        {...row,workspace_id:id(7)}, {...row,data:{...hit,source_id:'../outside'}},
        ...['id','version_id','workspace_id','kind','route'].map(k=>({...row,navigation:{...row.navigation,[k]:'bad'}}))]){
        assert.equal(checkedPage(space,{items:[fake],next_cursor:null}),null);
    }
});
test('reject nonsensical pages, repeated passages, ambiguous positions and malformed cursors',()=>{
    const rows=Array.from({length:21},(_,i)=>envelope({...hit,version_id:id(i+77)}));
    assert.equal(checkedPage(space,{items:rows.slice(0,20),next_cursor:null})?.items.length,20);
    for(const value of [null,[],{items:null}, {...page,items:rows}, {...page,items:[row,row]},
       {...page,next_cursor:2},{...page,next_cursor:'x'.repeat(241)}, {...page,next_cursor:''}]){
        assert.equal(checkedPage(space,value),null);
    }
    for(const data of [{...hit,ordinal:0},{...hit,location:null},{...hit,excerpt:null},{...hit,location:{...where,fragment:3}},
        {...hit,location:{...where,start_char:-1}},{...hit,location:{...where,end_char:7}}])
        assert.equal(checkedPage(space,{...page,items:[{...row,data}]}),null);
});
test('the PDF must match page, item, excerpt and Unicode offsets',()=>{
    const found=verifiedSource(space,hit,pdf);
    assert.equal(found?.index,1); assert.equal(found?.fragments[1].text,text);
    for(const change of [{page:4},{fragment:3},{position:{item:7}},{page_basis:'OOXML_EXPLICIT_BREAKS'},
        {start_char:6,end_char:9},{start_char:4,end_char:7}]){
        assert.equal(verifiedSource(space,{...hit,location:{...where,...change}},pdf),null);
    }
    assert.equal(verifiedSource(space,{...hit,excerpt:'高光。'},pdf),null);
});
test('a permitted document cannot stand in for a different source or current version',()=>{
    for(const change of [{workspace_id:id(9)},{document_id:id(9)},{id:id(9)},{version_no:4},
        {filename:'另一篇'}, {source_label:'已变'},{extracted:{...pdf.extracted,fragments:[]}}]){
        assert.equal(verifiedSource(space,hit,{...pdf,...change}),null);
    }
});
test('Word uses explicit breaks and actual paragraph identities',()=>{
    const loc={...where,page_basis:'OOXML_EXPLICIT_BREAKS',position:{paragraph:16}};
    const file={...pdf,extracted:{...pdf.extracted,page_basis:loc.page_basis,
        fragments:[{page:1,location:{paragraph:15},text:'前面'},{page:3,location:{paragraph:16},text}]}};
    assert.equal(verifiedSource(space,{...hit,location:loc},file)?.index,1);
    assert.equal(verifiedSource(space,{...hit,location:{...loc,position:{paragraph:2}}},file),null);
});
test('meeting lines include blank lines and count CRLF only once',()=>{
    assert.equal(verifiedSource(space,meet,note)?.index,2);
    assert.equal(verifiedSource(space,meet,{...note,data:{...note.data,markdown:'第一条\n'+text}}),null);
    assert.equal(verifiedSource(space,meet,{...note,row_version:4}),null);
});
test('a hidden paragraph cannot be substituted by its neighbour, even with identical text',()=>{
    assert.equal(verifiedSource(space,course,record)?.index,0);
    for(const paragraphs of [[{...para,ordinal:1},{...para,ordinal:3}], [para,para],
        [{...para,content_origin:'AI_EXTENSION'}], [{...para,field:'summary'}], [{...para,ordinal:4},para]]){
        assert.equal(verifiedSource(space,course,{...record,data:{...record.data,paragraphs}}),null);
    }
});
test('experiment and review use the same binding without accepting the wrong record kind',()=>{
    for(const kind of ['EXPERIMENT','REVIEW'] as const){
        const other={...course,source_kind:kind};
        assert.equal(verifiedSource(space,other,{...record,data:{...record.data,kind}})?.index,0);
        assert.equal(verifiedSource(space,other,record),null);
    }
});
test('title and source hits do not invent a text layer',()=>{
    const blank={...pdf,extracted:{...pdf.extracted,status:'NO_TEXT_LAYER',fragments:[]}};
    for(const field of ['TITLE','SOURCE'] as const){
        const find={...hit,field,ordinal:field==='TITLE'?0:-1,location:null,excerpt:null};
        assert.ok(checkedPage(space,{...page,items:[envelope(find)]}));
        assert.equal(verifiedSource(space,find,blank)?.index,-1);
        assert.equal(verifiedSource(space,find,blank)?.fragments.length,0);
    }
    assert.equal(verifiedSource(space,hit,blank),null);
});
test('highlight only literal matches respecting exact quotes, ASCII fold, emoji and escaping',()=>{
    for(const [q,expected] of [['“  A+b  ”','A+b'],['"反光"','反光'],['.[' ,'.['],['💡','💡']]){
        const v=literalMatch(q);
        assert.equal(v,expected);
        const parts=splitMark('a+b.[]反光💡 A+B',v);
        assert.equal(parts.join(''),'a+b.[]反光💡 A+B');
        assert.equal(parts[1].toLowerCase(),expected.toLowerCase());
    }
    assert.deepEqual(splitMark('散开便不标','散标'),['散开便不标']);
    assert.deepEqual(splitMark('正文',''),['正文']);
    assert.equal(splitMark('光'.repeat(20000),'光').length<=25,true);
});

test('range and groups handle long repeated text, UTF-16 boundaries and gaps',()=>{
    const long='先'.repeat(8191)+'🧭反光。'+'\r\n'.repeat(18000);
    const selected=verifiedSource(space,{...hit,location:{...where,start_char:8192,end_char:8195}},
        {...pdf,extracted:{...pdf.extracted,fragments:[pdf.extracted.fragments[0],{...pdf.extracted.fragments[1],text:long}]}});
    assert.ok(selected);
    assert.deepEqual(selected.span,{start:8193,end:8196});
    const {groups,home}=textPlan(selected);
    assert(groups.length>2);
    const parts=groups.flat().filter(f=>f.index===1).map(f=>long.slice(f.start,f.end));
    assert.equal(parts.join(''),long);
    assert(groups[home].some(r=>r.start<=8193&&r.end>=8196));
    assert(parts.every(p=>p.isWellFormed()&&!p.endsWith('\r')));
    const edge=textPlan({...selected,span:{start:8188,end:8196}});
    assert.equal(edge.groups[edge.home].filter(r=>r.index===1&&r.start<=8188&&r.end>=8196).length,1);
});
test('bound both the number of paragraphs and text size, including empty lines',()=>{
    const fragments=Array.from({length:5000},(_,i)=>({text:i%50===0?'字'.repeat(9500):i%2===0?'':'正文'}));
    const plan=textPlan({fragments,index:4999,basis:'MEETING_PARAGRAPH',span:{start:0,end:1}});
    assert.equal(plan.home,plan.groups.length-1);
    for(const g of plan.groups){
        assert(g.length<=20);
        assert(g.reduce((n,f)=>n+f.end-f.start,0)<=2048);
    }
    const visible=plan.groups.flat();
    assert.equal(visible.filter(r=>r.index===0).length,10);
    assert.equal(visible.filter(r=>r.index===2).length,1);
    assert.equal(visible.filter(r=>r.index===4999).length,1);
    assert.deepEqual(textPlan({index:-1,basis:'PDF_PHYSICAL',fragments:[]}),{groups:[],home:0});
});

test('moving an edge past CRLF may cross the beginning of the located range',()=>{
    const line='灯'.repeat(8191)+'\r\n反光'+'下'.repeat(13000);
    const span={start:8192,end:8195};
    const {home,groups}=textPlan({fragments:[{text:line}],index:0,span,basis:'PDF_PHYSICAL'});
    const runs=groups.flat();
    assert.equal(runs.filter(r=>r.start<=span.start&&r.end>=span.end).length,1);
    assert(groups[home].some(r=>r.start<=span.start&&r.end>=span.end));
    assert.deepEqual(runs.map(r=>line.slice(r.start,r.end)).join(''),line);
});
test('no displayed slice splits an internal reference',()=>{
    const parts='前'.repeat(8186)+id(9090)+'末'.repeat(22000);
    const {groups}=textPlan({fragments:[{text:parts}],index:-1,basis:'PDF_PHYSICAL'});
    assert.equal(groups.flat().filter(r=>parts.slice(r.start,r.end).includes(id(9090))).length,1);
});

test('an excerpt boundary through a reference cannot reconstruct the raw identifier',()=>{
    const code=id(9090),text='灯'+code+'目标';
    for(let from=1;from<=36;++from){
        for(let to=from+1;to<38;++to){
            const parts=displayRange(text,from,to);
            assert.equal(parts.join(''),'灯#9090目标');
            assert.equal(parts[1],'#9090');
        }
    }
});
test('slow authorization can renew before its own hard expiry without an extended grant',()=>{
    for(const latency of [400,550,680]){
        const first=lease(latency,latency*2,false);
        assert(first.renew+latency<first.expires);
        assert.equal(latency+first.expires,1500);
        assert.equal(latency+first.renew,750);
    }
    assert.equal(lease(1000,2500,false).expires,0);
    assert.deepEqual(lease(5000,5100,true),{expires:59900,renew:44900});
});
