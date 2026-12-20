// The console, the local brief and the browser use the same mutually exclusive groups.
type Availability='online'|'offline'|'unready'|'unverified'
export type Watch={
  incidentForMs?:number;availability?:string
  growth?:{domestic:Availability;overseas:Availability}
  id:string;label:string;state:string;at:string|null;reasons:string[];metrics:Record<string,string>
  evidence?:string|null;reachability?:string;feedStatus?:string;probeAt?:string|null;probeMs?:number|null
  validForMs?:number|null;expiredReading?:boolean
  durationMs?:number|null;freshness?:string;windowSeconds?:number|null;probeStale?:boolean;lastOnly?:boolean
}
// Paired labels display service-only messages separately from business reasons.
export function businessReasons(w:Watch){
  return w.reasons
}
// Each station expires independently. Never infer a new result by recomputing its metrics here.
export function ageWatches(rows:Watch[],elapsedMs:number){
  return rows.map(w=>{
    if(w.validForMs==null)return w
    const elapsed=Number.isFinite(elapsedMs)&&elapsedMs>=0?Math.ceil(elapsedMs):Infinity
    const left=(w.validForMs??0)-elapsed
    if(Number.isFinite(w.validForMs)&&left>0)
      return {...w,validForMs:left}
    const stale={...w,growth:undefined,reachability:'unverified',availability:'等待重查',incidentForMs:undefined}
    return {...stale,state:'待核',validForMs:0,expiredReading:true,freshness:'unknown',
      reasons:['本次核查已失去时效，等待下一次更新。']}
  })
}
export const rejectedFeed=(w:Watch)=>['invalid','regressed','conflict'].includes(w.feedStatus??'')
export function growthChecks(_w:Watch):{domestic:Availability;overseas:Availability}|null{
  return null
}
export function watchGroup(w:Watch){
  if(rejectedFeed(w)||w.expiredReading)return '待核'
  if(w.probeStale)return '待核'
  if(w.reachability==='unverified')return '待核'
  if(w.reachability==='offline')return '未连接'
  if(w.lastOnly||w.freshness==='invalid')return '待核'
  switch(w.state){
    case '正常':case '正常运行':case '有效核查后真实无变化':
      if((w.id!=='umi'&&w.reachability!=='online'&&w.reachability!=='auth')||
        !w.at||w.freshness!=='current'||!Number.isFinite(w.validForMs)||!w.validForMs||w.validForMs<0)return '待核'
      return w.state==='有效核查后真实无变化'?'真实无变化':'正常运行'
    case '任务失效':case '质量下降':return w.state
    default:return '待核'
  }
}
export function watchCounts(rows:Watch[]){
  const counts={'任务失效':0,'质量下降':0,'待核':0,'未连接':0,'正常运行':0,'真实无变化':0}
  for(const row of rows)counts[watchGroup(row)]++
  return counts
}
export function watchTitle(w:Watch){
  const group=watchGroup(w)
  if(group!=='待核')return group
  if(w.expiredReading)return '核查已过期'
  if(rejectedFeed(w))return w.feedStatus==='conflict'?'凭据冲突':'快照需核查'
  if(w.probeStale)return '探测已过期'
  if(w.id!=='umi'&&!['online','auth'].includes(w.reachability??''))return '服务待核'
  if(w.lastOnly)return '仅有旧快照'
  if(w.freshness==='invalid')return '时间待核'
  if(!w.at)return '等待回报'
  return w.freshness==='unknown'?'基准待核':'时效待核'
}
export function watchRank(w:Watch){
  switch(watchGroup(w)){
    case '任务失效':return 0
    case '待核':return rejectedFeed(w)||w.probeStale||w.reachability==='unverified'||w.freshness==='invalid'?1:3
    case '质量下降':return 2
    case '未连接':return 4
    default:return 5
  }
}
export function priorityWatch(rows:Watch[]){
  return rows.reduce<Watch|undefined>((pick,w)=>!pick||watchRank(w)<watchRank(pick)?w:pick,undefined)
}
