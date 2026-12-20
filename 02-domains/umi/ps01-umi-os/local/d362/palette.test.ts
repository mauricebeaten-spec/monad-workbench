import test from 'node:test';
import assert from 'node:assert/strict';
import {commandState,buildCommands,findCommands,checkedAddress,supportedStations} from '../../apps/web/src/umi-commands';
import {localEntry} from '../c04/watch.mjs';
import {dailyNavigation} from '../../apps/web/src/umi-command-types';

const task=(x:string,d='work')=>({source_domain:d,codename_summary:d==='work'?'核验批次':'复核合同',
    due_at:'2026-12-20T02:00:00Z',deep_link:'/internal/'+d+'/tasks/00000000-0010-4100-8910-'+x.padStart(12,'0')});
const sample={flags:{personas:true,inbox:true,redTeam:true},tasks:[task('12ab'),task('ffff12ab'),task('12ab','external'),task('ffee')]};
const state=commandState(sample);
const index=buildCommands(state);
const find=(query:string)=>findCommands(index,query);
function pagePath(query:string){
  const target=find(query)[0]?.target;
  assert(target?.kind==='page');
  return target.path;
}
test('dedicated owner view excludes unvalidated labels, extra fields and duplicate links',()=>{
  for (const bad of [null,[],{}, {settings:sample,flags:sample.flags,tasks:[]},
    {...sample,flags:null},{...sample,flags:{...sample.flags,redTeam:'false'}},
    {...sample,flags:{...sample.flags,inbox:false}}, {...sample,tasks:[task('12ab'),task('12ab')]},
    {...sample,tasks:[{...task('12ab'),due_at:'invalid'}]},
    {...sample,tasks:[{...task('12ab'),source_domain:'external'}]},
    {...sample,tasks:[{...task('12ab'),codename_summary:'模拟越界文本'}]},
    {...sample,tasks:[{...task('12ab'),extra:'unexpected'}]}])assert.throws(()=>commandState(bad));
});
test('literal short codes never match partial values or another field',()=>{
  for(const q of ['#','#1','#12','#12a','＃１２','12#','##12ab','#12ab0','#0xff','#12ab/','#00aa','#12 ab'])assert.deepEqual(find(q),[]);
  const items=find('#12AB');
  assert.equal(items.length,3);
  assert.equal(find('＃１２Ａｂ').length,3);
  assert.equal(find('业务协同 #12ab').length,2);
  assert.equal(find('WK · #12ab').length,2);
  assert.equal(find('外部提醒 #12ab').length,1);
  assert.equal(find('WK #12ab #FFEE').length,0);
  for(const r of items)assert.deepEqual(find(r.ref!),[r]);
  assert.equal(new Set(items.map(x=>x.id)).size,3);
  assert.equal(find('WK#12AB').length,2);
  assert.equal(find('#ffee')[0].target.kind,'task');
});
test('all visible personal modules are keyboard destinations, and disabled spaces or external stations remain hidden',()=>{
  const pages=()=>findCommands(buildCommands(), '').map(x=>x.target).filter(t=>t.kind==='page');
  assert.deepEqual(pages().map(x=>x.path),dailyNavigation.map(x=>x[0]));
  assert.equal(pagePath('项目'),'/projects');
  assert.equal(pagePath('备忘'),'/notes');
  assert.equal(pagePath('等'),'/waiting');
  assert.equal(pagePath('提醒'),'/sync');
  assert.equal(pagePath('Today'),'/today');
  assert.equal(find('个人')[0].title,'个人人脉');
  const initial=findCommands(index,'');
  assert(!initial.some(x=>x.target.kind==='task'||x.target.kind==='copy'||x.target.kind==='station'));
  assert.equal(find('复盘')[0].title,'复盘助手');
  assert.equal(find('思维镜')[0].title,'思维镜');
});
test('flags remain a strict gate including red-team personas',()=>{
  const choices=(personas:boolean,redTeam:boolean)=>findCommands(buildCommands(commandState({flags:{personas,redTeam,inbox:false},tasks:[]})),'');
  assert(!choices(false,false).some(v=>['red','coach','ledger','mirror','dialogue'].includes(v.id)));
  assert(choices(true,false).some(v=>v.id==='dialogue'));
  assert(!choices(true,false).some(v=>v.id==='red'));
  assert(choices(false,true).some(v=>v.id==='mirror'));
  assert(!choices(false,true).some(v=>v.id==='red'));
  assert(choices(true,true).some(v=>v.id==='red'));
});
test('standalone personal workbench exposes zero sibling workstation entrances',()=>{
  assert.equal(supportedStations.length,0);
  assert.equal(localEntry('work'),null);
  assert.throws(()=>checkedAddress('work',{station:'work',key:'2',url:'http://127.0.0.1:3144/',availability:'online'}));
});
test('a large matching inbox is capped and an exact code can still address a later task',()=>{
  const tasks=Array.from({length:10000},(_,i)=>task(i.toString(16)));
  const list=buildCommands(commandState({...sample,tasks}));
  assert.equal(findCommands(list,'核验',40).length,40);
  assert.equal(findCommands(list,'核验',80).length,80);
  const target=findCommands(list,'#270F',40);
  assert.equal(target.length,1);
  assert(target[0].target.kind==='task');
  assert.equal(target[0].target.deepLink,tasks.at(-1)!.deep_link);
});

test('a manual scope or pasted collision suffix cannot be matched across domains or truncated',()=>{
  const tasks=[task('12ab'),task('412ab'),task('a312ab','external'),task('12ab','external')];
  const all=buildCommands(commandState({...sample,tasks}));
  const results=(q:string)=>findCommands(all,q);
  assert.equal(results('#12AB').length,4);
  const wkSample=results('#12AB').find(r=>r.ref?.startsWith('WK · #12AB · '));
  const exSample=results('#12AB').find(r=>r.ref?.startsWith('EX · #12AB · '));
  assert.ok(wkSample);
  assert.ok(exSample);
  const wkSuffix=wkSample!.ref!.split(' · ')[2];
  const exSuffix=exSample!.ref!.split(' · ')[2];
  for(const ns of ['WK','EX']){
    for(const word of [ns+' #12AB',ns+' · #12AB',ns+'#12ab',ns+'·#12ab']){
      const rows=results(word);
      assert.equal(rows.length,2);
      assert(rows.every(r=>r.ref?.startsWith(ns+' · ')));
    }
  }
  for(const row of results('#12ab')){
    assert.deepEqual(results(row.ref!),[row]);
    assert.deepEqual(results(row.ref!.replaceAll(' ','')),[row]);
  }
  for(const invalid of ['WK · #12AB · 12','WK · #12AB · V','WK · #12AB · '+wkSuffix+' ·','WK · #12AB ·',
      'EX · #12AB · '+wkSuffix,'WK · #12AB · '+exSuffix,'WK · #12 AB','EX #12AB #12AB'])assert.deepEqual(results(invalid),[]);
  assert.deepEqual(results('  '),results(''));
  assert.deepEqual(results('WK'+' '.repeat(16000)+'#z'),[]);
});

test('search shows due times in Shanghai even on another locale and across midnight',()=>{
  const late={...task('df32'),due_at:'2026-12-20T22:50:00Z'};
  const idx=buildCommands(commandState({...sample,tasks:[late]}));
  for(const word of ['2026/12/21','2026-12-21','06:50','到期']){
    const target=findCommands(idx,word)[0].target;
    assert(target.kind==='task');
    assert.equal(target.deepLink,late.deep_link);
  }
  assert.deepEqual(findCommands(idx,'2026/12/20'),[]);
});
