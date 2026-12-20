import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {personalAction} from './c03/personal.mjs';
import {assertFields, modelText, privateAlias, privateText, privacyAdvice} from './c03/privacy.mjs';

// Synthetic, transaction-local stand-in. No app state, vault, network or secrets.
function fixture() {
  const rows = new Map(), docs = new Map(), writes = [];
  const ctx = {
    today:'2026-12-07', uuid:randomUUID,
    list:async kind => [...rows.entries()].filter(([key]) => key.startsWith(kind+'/')).map(([,row]) => structuredClone(row)),
    get:async (kind,id) => structuredClone(rows.get(kind+'/'+id) || null),
    put:async (kind,id,value,{version}) => {
      const key = kind+'/'+id, old = rows.get(key);
      assert.equal(old?.version ?? 0, version);
      const stamp = '2026-12-07T10:33:00.000Z';
      const row = {id, version:version+1, value:structuredClone(value), createdAt:old?.createdAt || stamp, updatedAt:stamp};
      writes.push(kind); rows.set(key,row); return structuredClone(row);
    },
    archive:async (folder,name,body) => {
      const path = folder+'/'+name;
      if (docs.has(path)) assert.equal(docs.get(path), body);
      docs.set(path,body); return path;
    }
  };
  return {call:(action,input) => personalAction(action,input,ctx), rows, docs, writes};
}

const freshContact = () => ({id:randomUUID(), version:0, alias:'书友-01', background:'在社区读书会认识。',
  promise:'下周一起整理读书笔记。', followUp:'2026-12-07', tags:['books','friend']});
const freshCapture = () => ({id:randomUUID(), version:0, source:'voice', category:'learning',
  text:'今晚 18:30 在公园慢跑五公里。', confirmed:true, archive:true});

test('private phrasing composes across activities, units, time, and professional clauses', () => {
  const texts = [
    '明天下午三点去游泳。','周末和朋友在博物馆看展，下次想一起去爬山。','下午和书友聊了最近读的小说。',
    'Please ask which evidence we can verify together.', '周六上午十点半到图书馆还书。','今晚 18:30 在公园慢跑五公里。',
    '和朋友约在周日，打两轮羽毛球。','收拾房间，整理照片。','如果证据不足，暂停投入。','本次试行验证了假设。',
    '另一项学习计划','需要澄清验收标准','希望先小范围验证','先核实事实，再确认下一步','复盘学习计划',
    'We can verify the evidence before we agree on the next step.', 'After the meeting, let us compare our options.',
    'I promise.','We guarantee the outcome.','我们保证。','We need approval before we follow up.',
    '我打算每周三骑行六公里，月底回顾。','走路回家时想到，明天带雨伞。','今天读书并记录反馈。',
    '下班后和跑友约在河边散步半小时。','周五去图书馆借两本科普书，之后把书单发给朋友。',
    '今晚回家后提醒自己把头盔放进背包。','来回步行两个小时，再听听朋友的想法。',
    'At the next session I will explain my reasoning and listen to your priorities.'
  ];
  for (const text of texts) assert.ok(privateText(text), text);
});

test('private Chinese, nicknames, numbers and specialist vocabulary remain usable; protected identifiers and facts are rejected', () => {
  for(const input of ['老张','深圳王总','Alex Chen','明天跟林澈聊品牌和跨境制造供应链','开模投入 3.5 万，试错上限 100000 元。',
    '去医院复诊','今天和 Hope 一起评估 AI 模型。','比较 BOM、毛利、渠道库存周转与数字化制造。']) {
    assert.equal(privateText(input),input.normalize('NFKC'));
  }
  for(const input of ['凭证 sk-'+ 'a'.repeat(24),'合成号码 110101199901010000','银行卡 4111 1111 1111 1111',
    'secret\u0001material','格式\u202e控制','单　价２８元','unit price 12.50','合同条款原件','客户名录','供应商报价 USD 42']) {
    assert.throws(()=>privateText(input),{message:'PRIVACY_BLOCKED'},input);
  }
  for(const name of ['Alex Chen','深圳王总','老张','书友-01']) assert.equal(privateAlias(name),name);
  assert.equal(privateAlias('书友-０１'),'书友-01');
  assert.throws(()=>privateAlias('两行\n称呼'));
  assert.throws(()=>assertFields({extra:'synthetic'},[]),{message:'PRIVACY_BLOCKED'});
});

test('local advice flags a high-risk field while leaving ordinary context in the suggested revision', () => {
  const key='sk-'+'x'.repeat(22), raw='周末去云岭秘境看展。'+key+' 下周聊开模。';
  const advice=privacyAdvice(raw);
  assert.equal(advice.reason,'credential');
  assert.equal(raw.slice(advice.start,advice.end),key);
  assert.match(advice.suggestion,/云岭秘境/); assert.match(advice.suggestion,/聊开模/);
  assert.ok(!advice.suggestion.includes(key)); assert.equal(privateText(advice.suggestion),advice.suggestion);
  assert.equal(privacyAdvice('走到深圳找老张谈创业。'),null);
});

test('企业的每件单价和中文金额受保护，普通试错金额、B2B用语和重量单位可用',()=>{
  for(const quote of ['报价为每件15美金','本次整机报价人民币二万五千元','每台为 USD 15.50',
    '每套二十五美元','本次底价约为人民币贰万伍仟元','贸易单价是每件 €12.50','成本折合 12 美金/件']) {
    for(const project of [privateText,modelText]) {
      assert.throws(()=>project(quote),{code:'PRIVACY_BLOCKED'},quote);
    }
  }
  for(const observation of ['B2B 仓库按每件15克和每箱20套记录重量与数量。','单位成本与报价流程可在开发早期讨论。',
    'Our trial budget is $100000.','100000 元试错上限、产品开发与库存周转。']) {
    assert.equal(privateText(observation),observation);
    assert.equal(modelText(observation),observation);
  }
  const english='Our trial budget is $100000. We contacted Acme & Co., Ltd. for feedback.';
  assert.equal(modelText(english),'Our trial budget is $100000. We contacted [外部合作方] for feedback.');
  assert.equal(modelText('与上海和光科技有限公司探讨商业合作'),'与[外部合作方]探讨商业合作');
  assert.equal(modelText('和光科技有限公司提供反馈'),'[外部合作方]提供反馈');
  assert.equal(modelText('We contacted Studio 54 Ltd. for feedback.'),'We contacted [外部合作方] for feedback.');
});

test('private contact supports reminders, optimistic edits, repeat-safe exports, and a private display name', async () => {
  const f = fixture(), input = {...freshContact(),alias:'深圳王总',background:'跨境制造与渠道合作'};
  const {item} = await f.call('crm.save',input);
  assert.equal(item.reminder,'today'); assert.equal(item.version,1);
  assert.equal((await f.call('crm.save',input)).item.version,1);
  await assert.rejects(f.call('crm.save',{...input,id:randomUUID()}),{message:'ALIAS_IN_USE'});
  const next = {...input,version:1,promise:'周末和朋友在博物馆看展。',followUp:'2026-12-06'};
  const {item:edited} = await f.call('crm.save',next);
  assert.equal(edited.reminder,'overdue'); assert.equal(edited.version,2);
  assert.equal((await f.call('crm.save',next)).item.version,2);
  await assert.rejects(f.call('crm.save',{...next,version:1,promise:'下周见面。'}),{message:'VERSION_CONFLICT'});
  await assert.rejects(f.call('crm.preview',{id:item.id,version:1}),{message:'VERSION_CONFLICT'});
  const selected = {id:item.id,version:2};
  const preview = await f.call('crm.preview',selected);
  assert.equal(f.docs.size,0); assert.match(preview.body,/^---\ntype: personal-contact/);
  assert.match(preview.body,/follow_up: 2026-12-06/);
  const archived = await f.call('crm.archive',selected);
  assert.equal(archived.body,preview.body); assert.match(archived.path,/^crm\/C03_contact_/);
  await f.call('crm.archive',selected); assert.equal(f.docs.size,1);
  assert.equal((await f.call('crm.list')).items[0].promise,next.promise);
});

test('unconfirmed text, raw audio, binary properties, improper notes and illegal service actions cannot reach stores', async () => {
  const f = fixture(), capture = freshCapture(), contact = freshContact();
  for (const input of [{...capture,confirmed:false},{...capture,source:'recording'},{...capture,rawAudio:'redacted-synthetic'},
    {...capture,text:'sk-'+ 'x'.repeat(21)},{...capture,text:'合同金额 80 元'},{...capture,id:'../../other'},
    {...capture,metadata:{client:'synthetic'}},{...capture,category:'<html>'}]) await assert.rejects(f.call('capture.save',input));
  for (const input of [{...contact,background:'客户名称：合成测试'},{...contact,followUp:'2026-02-30'},
    {...contact,email:'friend@example.invalid'},{...contact,tags:['books','private-company-name']},
    {...contact,promise:'周一结清报价 23 元'}]) await assert.rejects(f.call('crm.save',input));
  assert.equal(await f.call('unknown.action',{}),undefined); assert.equal(f.rows.size,0); assert.equal(f.docs.size,0);
});

test('a local voice transcript can be previewed, confirmed, archived and reopened with idempotent contents', async () => {
  const f = fixture(), input = freshCapture();
  const preview = await f.call('capture.preview',{source:input.source,text:input.text,category:input.category});
  assert.match(preview.body,/review: pending/); assert.equal(f.rows.size,0); assert.equal(f.docs.size,0);
  const result = await f.call('capture.save',input);
  assert.match(result.body,/source: voice/); assert.match(result.body,/review: owner-confirmed/); assert.ok(result.body.includes(input.text));
  assert.deepEqual(Object.keys(f.rows.get('capture/'+input.id).value).sort(),['category','confirmed','source','text']);
  const again = await f.call('capture.save',{...input,version:1});
  assert.equal(again.path,result.path); assert.equal(f.docs.size,1); assert.equal(f.writes.length,1);
  assert.equal((await f.call('capture.list')).items[0].id,input.id);
  assert.equal((await f.call('capture.archive',{id:input.id,version:1})).body,result.body);
});
