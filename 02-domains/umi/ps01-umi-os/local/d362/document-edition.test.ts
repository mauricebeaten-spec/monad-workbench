import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {checkedDocuments,checkedVersions,checkedDetail,checkedUpload,documentPlace,locate,matchesVersion,
    type Detail,type DocumentPlace} from '../../apps/web/src/document-edition.ts';
import {textPlan} from '../../apps/web/src/document-reader.ts';
import {passage,checkPassages} from '../../apps/web/src/finder-passages.ts';
import {pageStamp} from '../../apps/web/src/finder-key.ts';

const id=(n:number)=>'00000000-1200-4200-8100-'+String(n).padStart(12,'0');
const space=id(1),doc=id(2),version=id(3);
const current={id:version,document_id:doc,workspace_id:space,filename:'表面观察.pdf',source_label:'周末手记',
    sensitivity:'S2',version_no:4,lifecycle_version:0};
const prior={...current,id:id(4),version_no:2,filename:'另一稿.pdf',source_label:'复核',sensitivity:'S1'};
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const pdf='PDF_PHYSICAL',word='OOXML_EXPLICIT_BREAKS';
const excerpt='反光🪞',lead='🪟先记录',text=lead+excerpt+'位置。';
const detail:Detail={...current,extracted:{status:'TEXT',page_basis:pdf,fragments:[
    {page:1,location:{item:1},text:'首段。'},{page:12,location:{item:17},text}]}};
const mark:DocumentPlace={space,doc,version,number:4,basis:pdf,page:12,position:17,index:1,start:lead.length,
    end:lead.length+excerpt.length,digest:digest(excerpt)};

test('order, gaps and the zero revision of a newly uploaded item are valid',()=>{
    assert.deepEqual(checkedDocuments(space,[current]),[current]);
    assert.deepEqual(checkedVersions(space,current,[current,prior]),[current,prior]);
    assert.equal(checkedDetail(space,current,detail),detail);
    const earlier={...detail,...prior};
    assert.equal(checkedDetail(space,prior,earlier),earlier);
    assert.equal(matchesVersion(mark,earlier),false);
});
test('a list cannot mix workspaces, malformed or ambiguous records',()=>{
    for(const patch of [{workspace_id:id(6)},{document_id:doc+'?x'},{id:''},{filename:null},{version_no:0},
        {version_no:1.1},{lifecycle_version:-1},{lifecycle_version:'0'}]){
        assert.equal(checkedDocuments(space,[{...current,...patch}] as any),null);
    }
    for(const bad of [null,{},[null],[current,current],[current,{...current,id:id(9)}],[current,{...current,document_id:id(8)}]]){
        assert.equal(checkedDocuments(space,bad as any),null);
    }
});
test('no mixing of version metadata across requests',()=>{
    for(const patch of [{workspace_id:id(7)},{document_id:id(8)},{filename:'换过文件名'},{source_label:'其他来源'},
        {version_no:5},{version_no:'4'},{sensitivity:'S3'},{sensitivity:null},{id:id(8)}]){
        assert.equal(checkedVersions(space,current,[{...current,...patch} as any]),null);
        assert.equal(checkedDetail(space,current,{...detail,...patch} as any),null);
    }
    for(const bad of [[],null,[{...current,filename:null}],[current,null],[current,current],[prior,current],[prior],
        [current,{...prior,workspace_id:id(7)}],[current,{...prior,document_id:id(9)}],[current,{...prior,id:version}]]){
        assert.equal(checkedVersions(space,current,bad as any),null);
    }
    assert.equal(checkedDetail(space,current,null as any),null);
});
test('unsupported text bodies, impossible coordinates and excess fragments are held back',()=>{
    const a=detail.extracted.fragments[0],body=detail.extracted;
    for(const change of [{page_basis:'TEXT'},{fragments:[]},{fragments:{}},{fragments:[null]},
        {fragments:[{...a,page:0}]},{fragments:[{...a,location:{item:-4}}]},{fragments:[{...a,text:1}]},
        {fragments:[a,a]},{fragments:[...body.fragments,a]},{fragments:[{...a,text:'x'.repeat(750001)}]},
        {fragments:Array.from({length:12001},(_,i)=>({...a,page:i+1}))},{status:'NO_TEXT_LAYER'},{status:'OCR'}]){
        assert.equal(checkedDetail(space,current,{...detail,extracted:{...body,...change}} as any),null);
    }
    const blank={...detail,extracted:{...body,fragments:[],status:'NO_TEXT_LAYER'}};
    assert.equal(checkedDetail(space,current,blank),blank);
});
test('the live finder proof produces a small location, without a raw query, title, source or body',async()=>{
    const start=[...lead].length,end=start+[...excerpt].length;
    const data={source_id:doc,version:4,version_id:version,title:current.filename,source_label:current.source_label,
        field:'BODY',match:'EXACT',ordinal:2,excerpt,location:{fragment:2,page_basis:pdf,
            page:12,position:{item:17},start_char:start,end_char:end},
        reference:{source_id:doc,source_version:'4',locator:'pdf/page/12/item/17/chars/'+start+'-'+end,excerpt_hash:mark.digest}};
    const hit={workspace_id:space,id:version,row_version:4,kind:'DOCUMENT',projection_schema:'document-search.v1',data,excerpt,
        navigation:{route:'/knowledge',tab:'documents',id:doc,workspace_id:space,version_id:version,kind:'DOCUMENT'}};
    const page={items:[hit],next_cursor:null};
    const item=passage(space,hit,0)!;
    const found=await checkPassages([{...item,snapshot:await pageStamp(page)}],page,detail);
    assert.ok(found);
    const place=documentPlace(space,found[0]);
    assert.deepEqual(place,mark);
    for(const raw of [current.filename,current.source_label,'反光',lead,'位置。','chars/'])assert(!JSON.stringify(place).includes(raw));
    const verified=await locate(detail,place);
    assert.equal(verified?.index,1);
    assert.deepEqual(verified?.span,{start:mark.start,end:mark.end});
});
test('a changed span, doc, grant scope or physical coordinate cannot reuse a position',async()=>{
    for(const patch of [{space:id(11)},{doc:id(12)},{version:id(13)},{number:5},{basis:word},{page:13},
        {position:2},{index:-1},{index:0},{index:2},{index:Infinity},{start:2},{start:mark.start+.1},{start:-1},
        {end:text.length+1},{end:NaN},{end:mark.start},{digest:null},{digest:'0'.repeat(64)}]){
        assert.equal(await locate(detail,{...mark,...patch} as any),null);
    }
    const other=structuredClone(detail);
    other.extracted.fragments[1].text=text.replace('反','换');
    assert.equal(await locate(other,mark),null);
});
test('do not split astral characters or accept malformed UTF-16 via replacement character aliases',async()=>{
    for(const [start,end] of [[1,mark.end],[mark.start,mark.end-1],[0,1]]){
        const edited={...mark,start,end,digest:digest(text.slice(start,end))};
        assert.equal(await locate(detail,edited),null);
    }
    for(const value of ['\uD83E','A\uDCA0','x'.repeat(321)]){
        const copy=structuredClone(detail);
        copy.extracted.fragments[1].text=value;
        assert.equal(await locate(copy,{...mark,start:0,end:value.length,digest:digest(value)}),null);
    }
});
test('Word uses paragraph numbers with gaps, also when a paragraph crosses a page break',async()=>{
    const file={...current,filename:'手记.docx'};
    const fragments=[{page:2,location:{paragraph:15},text:'小节。'},{page:3,location:{paragraph:15},text},
        {page:3,location:{paragraph:73},text:'尾声。'}];
    const source={...file,extracted:{status:'TEXT',page_basis:word,fragments}};
    assert.equal(checkedDetail(space,file,source),source);
    const good=await locate(source,{...mark,basis:word,page:3,position:15});
    assert.equal(good?.index,1);
    assert.equal(await locate(source,{...mark,basis:word,page:2,position:15}),null);
    assert.equal(await locate(source,{...mark,basis:word,page:3,position:2}),null);
    const changed=structuredClone(source);changed.extracted.fragments[1].location.paragraph=6;
    assert.equal(checkedDetail(space,file,changed),null);
});
test('12,000 parts remain reachable. A hit crossing a layout cut stays in a single group',async()=>{
    const pieces=Array.from({length:12000},(_,i)=>({page:Math.floor(i/50)+1,location:{item:i%50+1},text:'片段'+i}));
    const start=1023,index=11999,final=pieces[index];
    final.text='甲'.repeat(start)+excerpt+'乙'.repeat(1600);
    const data={...detail,extracted:{...detail.extracted,fragments:pieces}};
    assert.equal(checkedDetail(space,current,data),data);
    const found=await locate(data,{...mark,page:final.page,position:final.location.item,index,start,end:start+excerpt.length});
    assert.ok(found);
    const {groups,home}=textPlan(found);
    const target=groups[home].find(row=>row.index===index&&row.start<=start&&row.end>=start+excerpt.length);
    assert.ok(target);
    assert(groups.every(group=>group.length<=20&&group.reduce((n,t)=>n+t.end-t.start,0)<=2048));
    assert.equal(groups.flat().map(row=>pieces[row.index].text.slice(row.start,row.end)).join(''),pieces.map(p=>p.text).join(''));
});

test('an attachment ticket belongs to the exact workspace, document and upload',()=>{
    const upload=id(9),url='/api/v1/attachments/'+upload+'/content';
    const data={document_id:doc,upload_id:upload,method:'PUT',upload_url:url};
    const ticket={workspace_id:space,id:upload,row_version:1,projection_schema:'attachment-upload.v1',data};
    const expected={documentId:doc,versionId:upload,url};
    assert.deepEqual(checkedUpload(space,undefined,[],ticket),expected);
    assert.deepEqual(checkedUpload(space,doc,[current],ticket),expected);
    assert.equal(checkedUpload(space,doc,[],ticket),null);
    assert.equal(checkedUpload(space,undefined,[current],ticket),null);
    assert.equal(checkedUpload(space,id(7),[current],ticket),null);
    assert.equal(checkedUpload(space,doc,[{...current,id:upload}],ticket),null);
    for(const patch of [{id:version},{id:upload+'?'},{workspace_id:id(4)},{row_version:2},{data:null},
        {projection_schema:'document-search.v1'}])assert.equal(checkedUpload(space,doc,[current],{...ticket,...patch}),null);
    for(const patch of [{upload_id:id(3)},{method:'POST'},{document_id:id(4)},{document_id:upload},
        {upload_url:url+'?x'},{upload_url:url.replace(upload,version)},{upload_url:'https://today.invalid'+url}]){
        assert.equal(checkedUpload(space,doc,[current],{...ticket,data:{...data,...patch}}),null);
    }
});
