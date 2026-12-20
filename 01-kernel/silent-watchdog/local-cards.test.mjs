import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {cardMonitor} from './local-cards.mjs';

const card=(id,n)=>'# 模块 '+n+' 开发卡（v2.0）｜测试（'+id+'）\n## 1. 严格文件读写边界\n保持业务数据不跨域，测试仅使用合成材料。\n## 2. 阶段 A\n执行本机验证并检查源端没有被修改。\n## 3. 阶段 B\n检查证据并把所有待核部分告知负责人。\n';
test('real comparisons, formatting-only updates, mismatched identity and empty sections',t=>{
  const files=[card('WK-01',1),card('EX-01',2)];
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,7)});
  t.mock.method(fs,'statSync',i=>({size:files[i].length,isFile:()=>true}));
  t.mock.method(fs,'readFileSync',i=>Buffer.from(files[i]));
  const watch=cardMonitor([['a','WK-01'],['b','EX-01']],s=>s==='a'?0:1);
  const next=()=>{t.mock.timers.tick(10000);watch.check();return watch.read(false).state;};
  assert.equal(next(),'质量下降');
  files[0]=files[0].replaceAll('\n','  \r\n');
  assert.equal(next(),'有效核查后真实无变化');
  files[0]+='有证据的更新。';
  assert.equal(next(),'正常运行');
  files[0]=card('WK-010',1);
  assert.equal(next(),'质量下降');
  files[1]='# EX-01\n## ';
  assert.equal(next(),'任务失效');assert.equal(next(),'任务失效');
  files[0]=card('WK-01',1).split('## 3.')[0]+'## 3. 阶段 B\n---';
  assert.equal(next(),'任务失效');
});
