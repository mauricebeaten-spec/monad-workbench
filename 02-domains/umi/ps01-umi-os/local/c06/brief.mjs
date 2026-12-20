import {exportTask} from '../../../../../01-kernel/privacy-gate/gate.mjs';
import {taskRefs, urgency} from '../../apps/web/src/umi-fleet.ts';
import {watchGroup} from '../../apps/web/src/umi-watch-status.ts';
import {modelText} from '../c03/privacy.mjs';

export function briefProjection(state,counts,details){
  const {date,settings,tasks,watches}=state;
  const trusted=settings.flags.inbox?tasks.map(task=>exportTask(task)):[];
  const refs=taskRefs(trusted);
  const due=trusted.map(task=>({
    source_domain:task.source_domain,codename_summary:task.codename_summary,
    ref:refs.get(task.deep_link),days_remaining:urgency(task.due_at,date).days
  })).filter(item=>item.days_remaining<=0).sort((a,b)=>a.days_remaining-b.days_remaining);
  const stations=settings.flags.watchdog?watches.flatMap(w=>{
    const status=watchGroup(w);
    return ['任务失效','质量下降','待核','未连接'].includes(status)?[{name:w.label,status}]:[];
  }):null;
  const titles=details.dueTitles?.slice(0,12).map(v=>{
    try{return modelText(v,{max:160}).slice(0,80);}catch{return '一项私人决策';}
  })??null;
  return {date,personalToday:counts?.date===date?counts.today:null,priorityToday:counts?.date===date?counts.focus:null,
    contactDue:details.contactDue,enterpriseDue:settings.flags.inbox?due.length:null,dueTasks:settings.flags.inbox?due.slice(0,40):null,
    stationsToCheck:stations?.length??null,stations,openReviews:details.dueTitles?.length??null,decisionTitles:titles};
}
