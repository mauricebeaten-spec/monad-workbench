import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ledgerCsv} from './c063/continuity.mjs';

test('spreadsheet opens the complete ledger as UTF-8 and treats formula-like notes as text',()=>{
  const csv=ledgerCsv([{source_domain:'work',codename_summary:'复核提案',due_at:'2026-12-10',deep_link:'/internal/work/tasks/12345678-aaaa-4abc-8def-000000000001'}],
    [{title:' =1+1',content:'中文，含"引号"\n下一行',data:{state:'WAITING',due_date:'2026-12-11'}}],
    {records:[{title:'试验',due:'2026-12-12',hypothesis:'假设',falsifier:'止损',finance:{realizedCents:123}}],
      budget:{capCents:10000000,remainingCents:9999877,openCents:0,realizedCents:123,unknownCount:0}});
  assert.deepEqual([...Buffer.from(csv).subarray(0,3)],[239,187,191]);
  assert.match(csv,/"个人待办","' =1\+1","个人工作台","WAITING","2026-12-11"/);
  assert.ok(csv.includes('含""引号""\n下一行'));assert.ok(csv.endsWith('\r\n'));
  for(const token of ['外部待办','决策日志','试错额度','100000.00','99998.77','1.23'])assert.ok(csv.includes(token));
});
