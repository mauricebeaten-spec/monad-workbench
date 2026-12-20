export type FleetTask = {source_domain:string; codename_summary:string; due_at:string; deep_link:string};
export type TaskFeed = {enabled:boolean; low:boolean; date:string; tasks:FleetTask[]};
export const taskRef = (task:FleetTask) =>
  (task.source_domain==='external'?'EX':'WK')+' · #'+task.deep_link.slice(-4).toUpperCase();
export function taskRefs(tasks:FleetTask[]){
  const labels=new Map<string,string>(),collisions=new Map<string,string[]>();
  for(const task of tasks){
    const base=taskRef(task),link=task.deep_link;
    if(labels.has(link))continue;
    labels.set(link,base);
    const group=collisions.get(base);
    if(group)group.push(link);else collisions.set(base,[link]);
  }
  for(const [base,links] of collisions){
    if(links.length<2)continue;
    const tags=new Map<string,string[]>();
    for(const link of links){
      let hash=2166136261;
      for(const char of link)hash=Math.imul(hash^char.charCodeAt(0),16777619);
      const tag=(hash>>>0).toString(36).toUpperCase().padStart(3,'0').slice(-3);
      const group=tags.get(tag);
      if(group)group.push(link);else tags.set(tag,[link]);
    }
    for(const [tag,sameTag] of tags){
      sameTag.sort().forEach((link,i)=>labels.set(link,base+' · '+tag+(sameTag.length>1?'–'+(i+1):'')));
    }
  }
  return labels;
}
export const taskStation = (task:FleetTask) => task.source_domain==='external'?'external':
  task.codename_summary==='核验批次'?'ops':'work';
export const stationNames = {work:'业务协同来源',ops:'执行核验来源',external:'外部提醒来源'};
export const enterprise = (task:FleetTask) => task.source_domain==='external'?'外部提醒':'业务协同';
const localDay=(s:string)=>new Date(Date.parse(s)+8*3600000).toISOString().slice(0,10);
export function monthDay(s:string){
  const local=localDay(s);
  return Number(local.slice(5,7))+'月'+Number(local.slice(8,10))+'日';
}
const dueStamp=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai',hourCycle:'h23'});
export const dueTime=(s:string)=>dueStamp.format(new Date(s));
export function urgency(due:string, day:string){
  const days=(Date.parse(localDay(due))-Date.parse(day))/86400000;
  if(days<0)return {days,tone:'is-alert',text:'已逾期 '+(-days)+' 天'};
  if(days===0)return {days,tone:'is-alert',text:'今日到期'};
  if(days<=7)return {days,tone:'is-warn',text:'余 '+days+' 天'};
  return {days,tone:days<=30?'is-quiet':'is-unknown',text:monthDay(due)+' · 余 '+days+' 天'};
}
export function taskGroups(tasks:FleetTask[]){
  const sorted=tasks.slice().sort((a,b)=>Date.parse(a.due_at)-Date.parse(b.due_at)||a.deep_link.localeCompare(b.deep_link));
  const byKind=new Map<string,FleetTask[]>();
  const key=(t:FleetTask)=>t.source_domain+'|'+t.codename_summary;
  for(const task of sorted){
    const kind=key(task),group=byKind.get(kind);
    if(group)group.push(task);else byKind.set(kind,[task]);
  }
  const result:{key:string;rows:FleetTask[]}[]=[];
  for(const task of sorted){
    const kind=key(task),group=byKind.get(kind)!;
    if(group.length<=2)result.push({key:task.deep_link,rows:[task]});
    else if(group[0]===task)result.push({key:kind,rows:group});
  }
  return result;
}
