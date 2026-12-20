import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {createVault,notesRoot} from './c06/vault.mjs';
import {registerVault} from './c06/vault-routes.mjs';
import {files} from './c02/storage.mjs';

const base=path.resolve(fileURLToPath(new URL('../../../../06-runtime/cache/umi/vault-tests',import.meta.url)));
function setup(t){
  fs.mkdirSync(base,{recursive:true});
  const area=fs.mkdtempSync(path.join(base,'case-')),root=path.join(area,'vault');
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync.native(area)),base);
    fs.rmSync(area,{recursive:true,force:true});
  });
  const store=files({stateDir:path.join(area,'state'),vaultDir:root},true);
  const routes=new Map();
  registerVault({post:(url,handler)=>routes.set(url,handler)},store);
  const post=(op,data)=>routes.get('/api/umi/vault/'+op)({body:Buffer.from(JSON.stringify(data))});
  return {area,root,store,post};
}
function signature(file){
  const st=fs.statSync(file,{bigint:true});
  return [st.ino,st.mtimeNs,createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
}

test('目录和归档类型固定，QA 无法选真实库或任意位置',t=>{
  const {root,store}=setup(t);
  assert.throws(()=>createVault(root),/UNSAFE/);
  assert.throws(()=>createVault(notesRoot,true),/UNSAFE/);
  assert.throws(()=>createVault(path.dirname(root),true),/UNSAFE/);
  for(const segment of ['alias.','alias ','name:stream','COM1','..']){
    assert.throws(()=>createVault(path.dirname(root)+'\\'+segment+'\\vault',true),/UNSAFE/);
  }
  for(const name of ['../x.md','CON.md','sample.md:ads','x\\nested.md','/abs.md','note.md.','file.txt']){
    assert.throws(()=>store.archive('capture',name,'test'),/INPUT/);
  }
  assert.throws(()=>store.archive('../','ok.md','test'),/INPUT/);
  assert.deepEqual(fs.readdirSync(root),[]);
});

test('实时检索标题与片段，仅返回本地显示字段并标记企业目录',async t=>{
  const {root,post}=setup(t);
  const folder=path.join(root,'01 企业受限','学习'),hidden=path.join(root,'.obsidian');
  fs.mkdirSync(folder,{recursive:true});fs.mkdirSync(hidden);
  const note=path.join(folder,'source.md'),personal=path.join(root,'personal.md');
  fs.writeFileSync(note,'# 合成题目\n\n早晨讨论了合成计划 B。');
  fs.writeFileSync(personal,'# 私人随笔\n\n练习清单已完结。');
  fs.writeFileSync(path.join(hidden,'hidden.md'),'合成计划');
  const before=signature(note),r=await post('search',{query:'合成计划'});
  const ref=r.results[0].ref;
  assert.match(ref,/^[a-f0-9]{64}$/);
  assert.deepEqual(r,{results:[{ref,title:'合成题目',snippet:'# 合成题目 早晨讨论了合成计划 B。',
    restricted:true,label:'企业受限 · 禁用于公开外发'}],truncated:false});
  const full=await post('read',{ref});
  assert.equal(full.body,fs.readFileSync(note,'utf8'));
  assert.equal(full.restricted,true);
  assert.equal(new URL(full.uri).searchParams.get('file'),'01 企业受限/学习/source.md');
  await assert.rejects(post('read',{ref:'../source.md'}),/INPUT/);
  assert.deepEqual(signature(note),before);
  assert.equal((await post('search',{query:'personal'})).results[0].restricted,false);
  assert.equal((await post('search',{query:''})).results.length,2);
  fs.writeFileSync(personal,'# 随笔\n\n刚写了一个新词。');
  assert.match((await post('search',{query:'新词'})).results[0].snippet,/刚写/);
  assert.equal((await post('search',{query:'练习清单'})).results.length,0);
});

test('确定后归档、重试、同名冲突和手工修改保护覆盖五种出口',async t=>{
  const {root,store,post}=setup(t);
  const original=path.join(root,'已有笔记.md');fs.writeFileSync(original,'合成原稿');
  const stamp=signature(original);
  const draft={title:'听写（合成）',body:'今天完成了阅读。\n明天整理笔记。',confirmed:true};
  for(const input of [{...draft,confirmed:false},{...draft,path:'../outside.md'},{...draft,body:''}]){
    await assert.rejects(post('archive',input),/INPUT/);
  }
  await assert.rejects(post('archive',{...draft,body:'客户名称：合成样例'}),/PRIVACY_BLOCKED/);
  const saved=await post('archive',draft);
  assert.match(saved.path,/^Umi-归档\/00-captures\/C06_capture_[a-f0-9]{32}\.md$/);
  for(const [kind,folder] of [['brief','01-weekly-reviews']]){
    const entry=await post('archive',{...draft,kind});
    assert.ok(entry.path.startsWith('Umi-归档/'+folder+'/C06_'+kind+'_'));
  }
  await assert.rejects(post('archive',{...draft,kind:'../other'}),/INPUT/);
  await assert.rejects(post('archive',{...draft,kind:'unknown'}),/INPUT/);
  const out=path.join(root,saved.path),first=signature(out);
  assert.deepEqual(await post('archive',draft),saved);
  assert.deepEqual(signature(out),first);
  assert.match(fs.readFileSync(out,'utf8'),/    今天完成了阅读。\n    明天整理笔记。/);
  fs.appendFileSync(out,'\n手工补记\n');
  const manual=signature(out);
  await assert.rejects(post('archive',draft),/VAULT_CONFLICT/);
  assert.deepEqual(signature(out),manual);
  for(const kind of ['capture','crm','decision','brief']){
    const rel=store.archive(kind,'SQ6_synthetic.md','合成 '+kind);
    assert.ok(rel.startsWith('Umi-归档/'));
    assert.equal(fs.readFileSync(path.join(root,rel),'utf8'),'合成 '+kind);
  }
  assert.deepEqual(store.vault.decisionNames(),['SQ6_synthetic.md']);
  assert.equal(store.vault.decisionBody('SQ6_synthetic.md'),'合成 decision');
  assert.deepEqual(signature(original),stamp);
  assert.deepEqual(fs.readdirSync(root).sort(),['Umi-归档','已有笔记.md'].sort());
});

test('目录联接及多链接文件无法使搜索或归档越过物理边界',async t=>{
  const {root,area,store,post}=setup(t);
  const outside=path.join(area,'outside'),marker=path.join(outside,'sample.md');
  fs.mkdirSync(outside);fs.writeFileSync(marker,'outside-only-content');
  const stamp=signature(marker),junction=path.join(root,'Umi-归档');
  fs.symlinkSync(outside,junction,'junction');
  try{
    assert.throws(()=>store.archive('capture','sample.md','变更'),/UNSAFE|UNAVAILABLE/);
    assert.deepEqual((await post('search',{query:'outside-only'})).results,[]);
    assert.deepEqual(fs.readdirSync(outside),['sample.md']);
  }finally{fs.unlinkSync(junction);}
  store.archive('capture','anchor.md','示例');
  const link=path.join(root,'Umi-归档','00-captures','sample.md');
  fs.linkSync(marker,link);
  assert.throws(()=>store.archive('capture','sample.md','outside-only-content'),/UNSAFE|UNAVAILABLE/);
  assert.deepEqual((await post('search',{query:'outside-only'})).results,[]);
  assert.deepEqual(signature(marker),stamp);
});

test('同名并发仅发布完整内容，相同请求幂等，不同正文保留首份',async t=>{
  const {root}=setup(t);
  const name='race.md', file=path.join(root,'Umi-归档','00-captures',name);
  const texts=['甲'.repeat(12000),'乙'.repeat(12000)];
  const module=new URL('./c06/vault.mjs',import.meta.url).href;
  function launch(body){
    return new Promise((resolve,reject)=>{
      const worker=new Worker(
        "const {workerData:d,parentPort}=require('node:worker_threads');"+
        "import(d.module).then(({createVault})=>{try{parentPort.postMessage(createVault(d.root,true).archive('capture',d.name,d.body));}catch(e){parentPort.postMessage(e.message);}})",
        {eval:true,workerData:{module,root,name,body}});
      worker.once('message',resolve);worker.once('error',reject);
    });
  }
  const requests=[texts[0],texts[1],texts[0],texts[1]],seen=[];
  const watch=setInterval(()=>{
    try{seen.push(fs.readFileSync(file,'utf8'));}catch(err){if(err.code!=='ENOENT')seen.push(err.code);}
  },10);
  let results;
  try{results=await Promise.all(requests.map(launch));}finally{clearInterval(watch);}
  const winner=fs.readFileSync(file,'utf8');
  assert.ok(texts.includes(winner));
  assert.ok(seen.every(content=>content===winner),'readers observed only complete published bytes');
  assert.deepEqual(results,requests.map(body=>body===winner?'Umi-归档/00-captures/race.md':'VAULT_CONFLICT'));
  assert.deepEqual(fs.readdirSync(path.dirname(file)),[name]);
});

test('QA 根的祖先联接会被拒绝，决策列表跳过同名目录与硬链接',async t=>{
  const {root,area,store}=setup(t);
  const other=path.join(area,'outside');
  fs.mkdirSync(other);fs.mkdirSync(path.join(other,'vault'));
  const alias=path.join(area,'alias');
  fs.symlinkSync(other,alias,'junction');
  try{
    const guarded=createVault(path.join(alias,'vault'),true);
    assert.throws(()=>guarded.prepareFixture(),/UNSAFE/);
    await assert.rejects(guarded.search(''),/UNSAFE/);
    assert.throws(()=>guarded.archive('decision','SQ6_d.md','合成'),/UNSAFE/);
    assert.deepEqual(fs.readdirSync(path.join(other,'vault')),[]);
  }finally{fs.unlinkSync(alias);}
  const rel=store.archive('decision','SQ6_allowed.md','合成决策');
  const dir=path.dirname(path.join(root,rel));
  assert.throws(()=>store.vault.decisionBody('../SQ6_allowed.md'),/INPUT/);
  fs.mkdirSync(path.join(dir,'SQ6_dir.md'));
  const text=path.join(other,'sample.md');fs.writeFileSync(text,'合成外部正文');
  fs.linkSync(text,path.join(dir,'SQ6_link.md'));
  assert.deepEqual(store.vault.decisionNames(),['SQ6_allowed.md']);
  assert.throws(()=>store.vault.decisionBody('SQ6_link.md'),/UNSAFE/);
});

test('中文及英文企业标识、正文受限标记及超限笔记均标记为企业受限',async t=>{
  const {root,store}=setup(t);
  for(const dir of ['企业受限','私密受限','private-restricted','任意 !EXAMPLE! %PATH% & (目录)']){
    fs.mkdirSync(path.join(root,dir));
    fs.writeFileSync(path.join(root,dir,'note.md'),'# 合成笔记\n合成短语');
  }
  fs.writeFileSync(path.join(root,'label.md'),'合成短语 · 企业受限');
  fs.writeFileSync(path.join(root,'big.md'),'合成短语'+' '.repeat(4*1024*1024));
  const {results,truncated}=await store.vault.search('合成短语');
  assert.equal(truncated,true);assert.equal(results.length,6);
  assert.equal(results.filter(note=>note.restricted).length,5);
  assert.equal(results.filter(note=>!note.restricted).length,1);
});
