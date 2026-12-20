import {exportTask} from './gate.mjs';

const sources=[
 ['work','复核跟进事项','9f09590e-f187-4a7c-a0b8-04b16174f6af','work-followup.md'],
 ['external','核对预算','49124a7e-76a6-4d39-aeef-422a0e9c4155','external-budget.md']
];
const link=([domain,,id])=>'/internal/'+domain+'/tasks/'+id;
export function testTasks(day){
  return sources.map((s,i)=>exportTask({source_domain:s[0],codename_summary:s[1],
    due_at:day+(i?'T10:00:00Z':'T09:00:00Z'),deep_link:link(s)}));
}
export function localTarget(input){
  const task=exportTask(input);
  const source=sources.find(s=>link(s)===task.deep_link&&s[1]===task.codename_summary);
  if(!source)throw Error('UNREGISTERED_TASK');
  return '04-vault/umi/'+source[3];
}
