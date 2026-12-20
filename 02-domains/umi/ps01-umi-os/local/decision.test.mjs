import test from 'node:test';
import assert from 'node:assert/strict';
import {estimateLoss,decision,followup,day,scenarios,verified} from './decision.mjs';

const trial={kind:'trial',minutes:30,exposure:'none',review_day:'2026-12-09'};
test('incremental worst case including separate exit, using cents, guaranteed recovery only',()=>{
  assert.equal(estimateLoss(155,42,15),'1.82');
  assert.equal(estimateLoss(0,0,0),'0.00');
  for(const args of [[-1,0,0],[1,0,2],[1.4,0,0],[2,2],[2,NaN,1],['1',0,0]])
    assert.throws(()=>estimateLoss(...args));
});
test('locked facts, explicit assumptions and disproof; no invented budget, terms or execution',()=>{
  for(const kind of Object.keys(scenarios)){
    const result=decision({...trial,kind},'2026-12-07');
    for(const term of ['反例','止损','最大损失','0.00','30 分钟','待核','2026-12-09','假设'])assert.ok(result.body.includes(term));
    assert.equal(result.name,decision({...trial,kind},'2026-12-07').name);
    assert.ok(followup(result.name,'pending','2026-12-07').body.includes('[['+result.name.slice(0,-3)+']]'));
  }
  for(const bad of [{kind:'../x'},{kind:'__proto__'},{kind:['trial']},{minutes:0},{price:1},{review_day:'2026-02-30'},{review_day:'2026-12-05'},{exposure:1}])
    assert.throws(()=>decision({...trial,...bad},'2026-12-07'));
  assert.throws(()=>followup('../x.md','stop','2026-12-07'));
  assert.equal(day(Date.parse('2026-12-06T16:00:00Z')),'2026-12-07');
});
test('renaming a record cannot change the due date or decision kind',()=>{
  const {name,body}=decision(trial,'2026-12-07');
  assert.equal(verified(name,body).due,'2026-12-09');
  assert.throws(()=>verified(name.replace('_trial_','_quote_'),body));
  assert.throws(()=>verified(name.replace('2026-','2027-'),body));
});
