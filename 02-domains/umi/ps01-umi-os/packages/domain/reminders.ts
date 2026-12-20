import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {DateTime} from 'luxon';
import {postWechatMessage,wechatChannels,wechatSecret,type WechatChannel,type WechatMessage} from './local-network';
import type pg from 'pg';
import {AppError,payloadHash} from './security';
import {reminderAnchors} from '../contracts/p04';
import {repeatContextsOnDate} from '../contracts/task-state';
import {taskRepeatJoin,todayTaskSql} from './task-waiting';
import {requireDevice} from './sync';
import {reminderTitleSql} from './reminder-rule-view';

type WechatSettings={
 enabled:boolean;channel:WechatChannel;target_secret?:string;morning_brief_enabled:boolean;morning_brief_hm:string;
};
type WechatState=Required<WechatSettings> & {
 enabled_at:string|null;last_morning_brief_date:string|null;last_sent_at:string|null;last_error:string|null;sent_keys:string[];
};
type ActorRead=<T>(actor:string,fn:(c:pg.PoolClient)=>Promise<T>)=>Promise<T>;
const hm=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const egressErrors=new Set(['WECHAT_TIMEOUT','WECHAT_UNAVAILABLE','WECHAT_RESPONSE_LIMIT','WECHAT_UPSTREAM_REJECTED']);
const stateLimit=32*1024;
const noFollow=fs.constants.O_NOFOLLOW||0;
const unavailable=()=>new AppError(503,'WECHAT_STATE_UNAVAILABLE');
const defaultSettings={enabled:false,channel:'wecom' as WechatChannel,morning_brief_enabled:false,morning_brief_hm:'08:30'};
const utcInstant=(s:unknown)=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s));
const regularPrivate=(stat:fs.Stats)=>stat.isFile()&&stat.nlink===1&&
 (process.platform==='win32'||((stat.mode&0o777)===0o600&&stat.uid===process.getuid!()));
function checkedSettings(value:WechatSettings){
 if(!value||typeof value.enabled!=='boolean'||!wechatChannels.includes(value.channel)||
  typeof value.morning_brief_enabled!=='boolean'||typeof value.morning_brief_hm!=='string'||!hm.test(value.morning_brief_hm)||
  value.target_secret!==undefined&&typeof value.target_secret!=='string')throw new AppError(400,'WECHAT_INVALID_SETTINGS');
}
// The first timestamp in each rule key preserves PostgreSQL's microseconds.
// The floor covers reminders that have aged out of the bounded receipt list.
const deliveryKey=/^(?:[RF]\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z\/[0-9a-f-]{36}|T[0-9a-f-]{36})$/;
function remember(state:WechatState,key:string){
 let floor=state.sent_keys.find(x=>x[0]==='F')??'';
 const keys=state.sent_keys.filter(x=>x[0]!=='F');
 keys.push(key);
 while(keys.length+(floor?1:0)>200){
  const old=keys.shift()!;
  if(old[0]==='R'&&old.slice(1)>floor.slice(1))floor='F'+old.slice(1);
 }
 state.sent_keys=floor?[floor,...keys]:keys;
}
export function parseWechatAccounts(accounts:unknown){
  if(!accounts||typeof accounts!=='object'||Array.isArray(accounts))throw unavailable();
  const rows=new Map<string,WechatState>(Object.entries(accounts));
  for(const [actor,s] of rows){
   checkedSettings(s);
   if(!actor||actor.length>128||s.target_secret!==wechatSecret(s.channel,s.target_secret)||
    (s.enabled_at!==null&&!utcInstant(s.enabled_at))||(s.enabled&&!s.enabled_at)||
    (s.last_sent_at!==null&&!utcInstant(s.last_sent_at))||
    (s.last_morning_brief_date!==null&&!/^\d{4}-\d\d-\d\d$/.test(s.last_morning_brief_date))||
    s.last_error!==null||!Array.isArray(s.sent_keys)||s.sent_keys.length>200||
    !s.sent_keys.every(k=>typeof k==='string'&&deliveryKey.test(k)))throw unavailable();
  }
  return rows;
}
export function readState(file:string):Map<string,WechatState>{
 let fd:number|undefined;
 try{
  if(fs.realpathSync(path.dirname(file))!==path.dirname(file))throw unavailable();
  fd=fs.openSync(file,fs.constants.O_RDONLY|noFollow|(fs.constants.O_NONBLOCK||0)|(fs.constants.O_NOATIME||0));
  const stat=fs.fstatSync(fd);
  if(!regularPrivate(stat)||stat.size>stateLimit||stat.size<2)throw unavailable();
  const bytes=Buffer.alloc(stat.size);
  if(fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length)throw unavailable();
  return parseWechatAccounts(JSON.parse(bytes.toString('utf8')));
 }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return new Map();throw unavailable();}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}
// All writers hold the same transaction-scoped advisory lock in the application's
// existing database. PostgreSQL releases it when an API process dies. Only the
// owner may reclaim a .lock/.next left by an interrupted previous publication.
function stateBytes(rows:Map<string,WechatState>){
 const contents=Buffer.from(JSON.stringify(Object.fromEntries(rows)));
 if(contents.length>stateLimit)throw new AppError(409,'WECHAT_STATE_FULL');
 return contents;
}
function writeState(file:string,rows:Map<string,WechatState>){
 const contents=stateBytes(rows);
 const dir=path.dirname(file),lock=file+'.lock',next=file+'.next';
 function clearPrivate(name:string){
  try{if(!regularPrivate(fs.lstatSync(name)))throw unavailable();fs.unlinkSync(name);}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 }
 let locked=false,pending=false;
 try{
  if(fs.realpathSync(dir)!==dir||!fs.lstatSync(dir).isDirectory())throw unavailable();
  clearPrivate(lock);clearPrivate(next);
  fs.closeSync(fs.openSync(lock,'wx',0o600));locked=true;
  const fd=fs.openSync(next,'wx',0o600);pending=true;
  try{fs.writeFileSync(fd,contents);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(next,file);pending=false;
  if(process.platform==='linux'){
   const parent=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|noFollow);
   try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
  }
 }catch{throw unavailable();}
 finally{
  try{if(pending)clearPrivate(next);if(locked)clearPrivate(lock);}catch{throw unavailable();}
 }
}
const currentTimezone=async(c:pg.PoolClient)=>{
 const row=(await c.query(`SELECT COALESCE((SELECT timezone FROM authn.preferences WHERE user_id=app.actor()),'Asia/Shanghai') AS timezone
  WHERE cardinality(app.readable_workspace_ids())>0`)).rows[0];
 return row?.timezone as string|undefined;
};
const visibleRecord=`r.deleted_at IS NULL AND r.trashed_at IS NULL AND r.quarantined_at IS NULL AND app.member(r.workspace_id)`;
async function dueWechat(c:pg.PoolClient,s:WechatState,now:Date){
 const floor=s.sent_keys.find(x=>x[0]==='F');
 return (await c.query(`WITH due AS (
  SELECT 'R'||to_char(v.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')||'/'||j.id::text AS receipt,
   v.due_at,${reminderTitleSql(process.env.MWB_DAILY_CORE_WRITES==='1')} AS title,w.name AS space
  FROM app.reminder_rules j JOIN app.records r ON (r.workspace_id,r.id)=(j.workspace_id,j.source_id)
  JOIN app.workspaces w ON w.id=r.workspace_id
  CROSS JOIN LATERAL (SELECT app.reminder_anchor_time(j.source_id,j.anchor,j.absolute_at)-make_interval(mins=>j.offset_minutes) AS due_at) v
  WHERE j.user_id=app.actor() AND j.enabled AND j.completed_at IS NULL AND `+visibleRecord+`
   AND v.due_at>=$1::timestamptz AND v.due_at<=$2::timestamptz
   AND NOT EXISTS(SELECT FROM app.tasks t WHERE (t.workspace_id,t.id)=(r.workspace_id,r.id) AND t.state IN('DONE','CANCELLED'))
   AND NOT EXISTS(SELECT FROM app.reminder_occurrences o WHERE o.user_id=app.actor() AND o.rule_id=j.id
     AND o.status='ACKNOWLEDGED' AND o.schedule_version=j.schedule_version AND o.source_row_version=r.row_version
     AND j.resolved_rule_version=j.row_version AND o.due_at=v.due_at))
  SELECT receipt,due_at,title,space FROM due
  WHERE receipt COLLATE "C">$3 COLLATE "C" AND NOT (receipt=ANY($4::text[]))
  ORDER BY receipt COLLATE "C" LIMIT 1`,[s.enabled_at,now.toISOString(),floor?'R'+floor.slice(1):'',s.sent_keys])).rows[0];
}
async function wechatToday(c:pg.PoolClient,day:DateTime,now:Date){
 const date=day.toISODate()!;
 const {rows:[row]}=await c.query(`WITH tasks AS (
  SELECT t.id,t.workspace_id,t.state,t.planned_start_at,t.commitment_direction,t.follow_up_kind,t.follow_up_date,t.follow_up_at,
   d.due_date,d.due_at,t.reminder_at,repeat_base,repeat_until,
   (SELECT f.rank FROM app.task_focus f WHERE (f.workspace_id,f.task_id)=(t.workspace_id,t.id)
     AND f.user_id=app.actor() AND f.focus_date=$1::date) AS today_focus_rank,${reminderTitleSql(process.env.MWB_DAILY_CORE_WRITES==='1')} AS title FROM app.tasks t
  JOIN app.records r ON (r.workspace_id,r.id)=(t.workspace_id,t.id)
  LEFT JOIN app.deadlines d ON (d.workspace_id,d.task_id)=(t.workspace_id,t.id)
  ${taskRepeatJoin}
  WHERE t.state NOT IN('DONE','CANCELLED') AND `+visibleRecord+`)
  SELECT count(*) FILTER(WHERE ${todayTaskSql.eligible} AND NOT (${todayTaskSql.past}) AND
     (${todayTaskSql.date} OR ${todayTaskSql.routine} OR times.today_time IS NOT NULL))::int AS today,
    count(*) FILTER(WHERE CASE WHEN state IN('WAITING','SUBMITTED') THEN true
      ELSE (CASE WHEN repeat_until IS NOT NULL THEN ${todayTaskSql.past} ELSE due_date<clock.day OR due_at<clock.instant END) OR (commitment_direction='THEY_PROMISED' AND ((follow_up_kind='DATE_ONLY' AND follow_up_date<=$1::date)
        OR (follow_up_kind='DATE_TIME' AND follow_up_at<=clock.instant))) END)::int AS waiting,
    ARRAY(SELECT x.title FROM app.task_focus f JOIN tasks x ON (x.workspace_id,x.id)=(f.workspace_id,f.task_id)
      WHERE x.state<>'WAITING' AND f.user_id=app.actor() AND f.focus_date=$1::date ORDER BY f.rank LIMIT 3) AS focus,
    (SELECT count(*)::int FROM app.projects p JOIN app.records r ON (r.workspace_id,r.id)=(p.workspace_id,p.id)
      WHERE p.status='ACTIVE' AND `+visibleRecord+`) AS projects FROM tasks
    CROSS JOIN (SELECT $1::date AS day,$2::text AS zone,$3::timestamptz AS instant,$4::text[] AS rules) clock
    CROSS JOIN LATERAL (${todayTaskSql.time}) times`,[date,day.zoneName,now.toISOString(),repeatContextsOnDate(date)]);
 return row as {today:number;waiting:number;projects:number;focus:string[]};
}
function briefDate(local:DateTime,s:WechatState){
 const [hour,minute]=s.morning_brief_hm.split(':').map(Number);
 const date=local.toISODate();
 const elapsed=local.toMillis()-local.set({hour,minute,second:0,millisecond:0}).toMillis();
 return s.morning_brief_enabled&&date&&(!s.last_morning_brief_date||date>s.last_morning_brief_date)&&elapsed>=0&&elapsed<2*60*60*1000?date:null;
}
function oneLine(text:string,limit=120){return [...text.replace(/[\r\n\t\x00-\x1f\x7f]+/gu,' ').trim()].slice(0,limit).join('');}

// The import and delivery paths serialize on the same PG advisory lock.
export async function importWechatState(db:pg.Client,accounts:unknown,sourceOwner:string,owner:string,file:string,localOwner=false){
 const source=parseWechatAccounts(accounts), imported=source.get(sourceOwner);
 if(!imported)return {configured:false,changed:false};
 await db.query('BEGIN');
 try {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('mwb-wechat-push-state',0))");
  const rows=readState(file),old=rows.get(owner);
  const next={...imported,sent_keys:[] as string[]};
  // Once this desktop owns delivery, its enabled flag is a local control.
  if(old&&localOwner)next.enabled=old.enabled;
  const history=[...(old?.sent_keys??[]),...imported.sent_keys];
  const floor=history.filter(k=>k.startsWith('F')).sort().at(-1);
  if(floor)next.sent_keys.push(floor);
  for(const k of new Set(history.filter(k=>!k.startsWith('F'))))remember(next,k);
  if(old){
   for(const field of ['last_sent_at','last_morning_brief_date'] as const)
    if(old[field]&&(!next[field]||old[field]!>next[field]!))next[field]=old[field];
  }
  const changed=JSON.stringify(next)!==JSON.stringify(old);
  if(changed){rows.set(owner,next);writeState(file,rows);}
  const checked=readState(file).get(owner);
  if(JSON.stringify(checked)!==JSON.stringify(next))throw unavailable();
  await db.query('COMMIT');
  return {configured:true,changed,enabled:next.enabled,channel:next.channel,morningBrief:next.morning_brief_enabled,mode:'0600'};
 }catch(e){await db.query('ROLLBACK');throw e;}
}
export class WechatPush {
 private readonly file:string;
 private active=false;
 private ticking?:Promise<void>;
 private timer?:ReturnType<typeof setInterval>;
 private readonly errors=new Map<string,string>();
 constructor(runtime:string,private readonly read:ActorRead,private readonly clock:()=>Date=()=>new Date(),private readonly testPort?:number,
  private readonly mayDeliver:()=>boolean=()=>true){
  this.file=path.join(path.resolve(runtime),'wechat-push-state.json');
 }
 private updateActive(rows:Map<string,WechatState>){this.active=[...rows.values()].some(s=>s.enabled);}
 private view(actor:string,s?:WechatState){
  const settings=s??defaultSettings;
  return {configured:!!s,enabled:settings.enabled,channel:settings.channel,masked_target:s?'••••'+s.target_secret.slice(-4):null,
   morning_brief_enabled:settings.morning_brief_enabled,morning_brief_hm:settings.morning_brief_hm,
   last_sent_at:s?.last_sent_at??null,last_error:this.errors.get(actor)??null};
 }
 get(actor:string){const rows=readState(this.file);this.updateActive(rows);return this.view(actor,rows.get(actor));}
 private async lock(c:pg.PoolClient,wait:boolean){
  const row=(await c.query(wait?
   "SELECT pg_advisory_xact_lock(hashtextextended('mwb-wechat-push-state',0))":
   "SELECT pg_try_advisory_xact_lock(hashtextextended('mwb-wechat-push-state',0)) AS locked")).rows[0];
  return wait||row.locked===true;
 }
 async configure(actor:string,input:WechatSettings){
  checkedSettings(input);
  if(input.target_secret?.trim()){
   try{wechatSecret(input.channel,input.target_secret);}catch{throw new AppError(400,'WECHAT_INVALID_TARGET');}
  }
  return this.read(actor,async c=>{
   await this.lock(c,true);
   const rows=readState(this.file),previous=rows.get(actor),fresh=input.target_secret?.trim();
   const key=fresh?wechatSecret(input.channel,fresh):previous?.channel===input.channel?previous.target_secret:undefined;
   if(!key)throw new AppError(400,'WECHAT_TARGET_REQUIRED');
   const reset=input.enabled&&(!previous?.enabled||previous.channel!==input.channel||key!==previous.target_secret);
   const state:WechatState={enabled:input.enabled,channel:input.channel,target_secret:key,morning_brief_enabled:input.morning_brief_enabled,
    morning_brief_hm:input.morning_brief_hm,enabled_at:reset?this.clock().toISOString():previous?.enabled_at??null,
    last_morning_brief_date:previous?.last_morning_brief_date??null,last_sent_at:previous?.last_sent_at??null,last_error:null,
    sent_keys:previous?.sent_keys??[]};
   if(JSON.stringify(previous)!==JSON.stringify(state)){rows.set(actor,state);writeState(this.file,rows);}
   this.errors.delete(actor);this.updateActive(rows);return this.view(actor,state);
  });
 }
 private async send(actor:string,s:WechatState,msg:WechatMessage){
  if(!this.mayDeliver())throw new AppError(503,'WECHAT_UNAVAILABLE');
  try{await postWechatMessage(s.channel,s.target_secret,msg,this.testPort);}
  catch(e){
   const code=e instanceof Error&&egressErrors.has(e.message)?e.message:'WECHAT_UNAVAILABLE';
   this.errors.set(actor,code);throw new AppError(502,code);
  }
  this.errors.delete(actor);
 }
 async test(actor:string,operation?:string){
  if(operation!==undefined&&!uuid.test(operation))throw new AppError(400,'IDEMPOTENCY_KEY_REQUIRED');
  // An absent setting has no target to test and requires no business query.
  if(!readState(this.file).has(actor))throw new AppError(409,'WECHAT_TARGET_REQUIRED');
  return this.read(actor,async c=>{
   await this.lock(c,true);
   const rows=readState(this.file),s=rows.get(actor);
   if(!s)throw new AppError(409,'WECHAT_TARGET_REQUIRED');
   const key=operation?'T'+operation.toLowerCase():null;
   if(key&&s.sent_keys.includes(key))return {sent:true};
   const zone=await currentTimezone(c);
   if(!zone)throw new AppError(403,'FORBIDDEN');
   const now=this.clock(),local=DateTime.fromJSDate(now,{zone});
   if(!local.isValid)throw new AppError(409,'WECHAT_TIMEZONE_INVALID');
   const counts=await wechatToday(c,local,now);
   s.last_sent_at=now.toISOString();if(key)remember(s,key);stateBytes(rows);
   await this.send(actor,s,{title:'✅ 微信推送测试成功',text:'北京时间：'+local.setZone('Asia/Shanghai').toFormat('yyyy-MM-dd HH:mm')+'\n今日未完成：'+counts.today+' 项'});
   writeState(this.file,rows);
   return {sent:true};
  });
 }
 private async next(actor:string){
  return this.read(actor,async c=>{
   if(!await this.lock(c,false))return false;
   const rows=readState(this.file),s=rows.get(actor);
   if(!s?.enabled)return false;
   const zone=await currentTimezone(c);
   if(!zone)return false;
   const now=this.clock(),local=DateTime.fromJSDate(now,{zone});
   if(!local.isValid)throw new AppError(409,'WECHAT_TIMEZONE_INVALID');
   if(s.enabled_at&&now.getTime()<Date.parse(s.enabled_at))return false;
   const date=briefDate(local,s);
   let msg:WechatMessage;
   if(date){
    const {today,waiting,projects,focus}=await wechatToday(c,local,now);
    const titles=focus.map(title=>'★'+oneLine(title)).join('、');
    msg={title:'☀️ 今日早报（'+date+'）',text:'今日待办 '+today+' 项'+(titles?'（重点：'+titles+'）':'')+
      '\n逾期或待跟进 '+waiting+' 项\n活跃项目 '+projects+' 个'};
    s.last_morning_brief_date=date;
   }else{
    const due=await dueWechat(c,s,now);
    if(!due)return false;
    const at=DateTime.fromJSDate(new Date(due.due_at),{zone}).toFormat('yyyy-MM-dd HH:mm');
    msg={title:'⏰ 提醒：'+oneLine(due.title,240),text:'空间：'+oneLine(due.space,80)+'\n时间：'+at};
    remember(s,due.receipt);
   }
   s.last_sent_at=now.toISOString();stateBytes(rows);
   await this.send(actor,s,msg);writeState(this.file,rows);return true;
  });
 }
 tick():Promise<void>{
  if(this.ticking)return this.ticking;
  // A peer may save the first configuration during a rolling API restart.
  // An absent file costs only a metadata check and never opens a DB session.
  if((!this.active&&!fs.existsSync(this.file))||!this.mayDeliver())return Promise.resolve();
  this.ticking=(async()=>{
   const rows=readState(this.file);this.updateActive(rows);
   for(const [actor,s] of rows){
    if(!s.enabled)continue;
    try{for(let sent=0;sent<10&&await this.next(actor);sent++){/* each delivery gets a fresh permission and state read */}}
    catch(e){if(!(e instanceof AppError&&egressErrors.has(e.code)))this.errors.set(actor,'WECHAT_UNAVAILABLE');}
   }
  })().finally(()=>{this.ticking=undefined;});
  return this.ticking;
 }
 start(){
  if(this.timer)return;
  try{this.updateActive(readState(this.file));}catch{this.active=false;}
  this.timer=setInterval(()=>{void this.tick().catch(()=>{});},30_000);
  this.timer.unref();
 }
 async stop(){clearInterval(this.timer);this.timer=undefined;await this.ticking;}
}
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export async function saveReminder(c:pg.PoolClient,actor:string,key:string,input:any,id?:string,sourceTaskKey?:string){
 if(!uuid.test(key)||!input||!uuid.test(input.source_id)||!uuid.test(input.workspace_id)||!(reminderAnchors as readonly string[]).includes(input.anchor)||!Number.isSafeInteger(input.offset_minutes??0)||Math.abs(input.offset_minutes??0)>525600)throw new AppError(400,'INVALID_REMINDER');
 if(id&&!uuid.test(id)||input.importance!==undefined&&!['NORMAL','IMPORTANT'].includes(input.importance))throw new AppError(400,'INVALID_REMINDER');
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor+':reminder:'+key]);
 const timezone=(await c.query('SELECT timezone FROM authn.preferences WHERE user_id=$1',[actor])).rows[0]?.timezone??'UTC';
 const absolute=input.anchor==='ABSOLUTE'?input.absolute_at:null;
 if(input.anchor==='ABSOLUTE'&&(typeof absolute!=='string'||!/(?:Z|[+-]\d\d:\d\d)$/.test(absolute)||!Number.isFinite(Date.parse(absolute))))throw new AppError(400,'EXPLICIT_REMINDER_TIME_REQUIRED');
 const source=(await c.query('SELECT id,sensitivity FROM app.records WHERE id=$1 AND workspace_id=$2 AND trashed_at IS NULL AND deleted_at IS NULL AND quarantined_at IS NULL',[input.source_id,input.workspace_id])).rows[0];if(!source)throw new AppError(404,'NOT_FOUND');
 if(sourceTaskKey!==undefined&&(!uuid.test(sourceTaskKey)||id||input.anchor!=='ABSOLUTE'||input.offset_minutes!==0||
    input.enabled!==true||input.importance!=='NORMAL'))throw new AppError(400,'INVALID_REMINDER');
 const hash=payloadHash({id:id??null,input,...(sourceTaskKey?{sourceTaskKey}:{})}),old=(await c.query('SELECT * FROM app.reminder_operations WHERE user_id=$1 AND operation_id=$2',[actor,key])).rows[0];
 if(old){if(old.payload_hash!==hash)throw new AppError(409,'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');return {id:old.result_id,row_version:old.result_version};}
 const anchor=(await c.query('SELECT app.reminder_anchor_time($1,$2,$3) value',[source.id,input.anchor,absolute])).rows[0].value;
 if(input.enabled!==false&&!anchor)throw new AppError(409,'REMINDER_ANCHOR_REQUIRES_EXPLICIT_TIME');
 let ruleId=id??randomUUID(),version=1;
 if(sourceTaskKey){
   // Migration 044 materializes the task's own reminder in the first transaction.
   // Bind the second idempotency receipt to that exact rule, including after a lost reply.
   const rule=(await c.query(`SELECT j.id,j.row_version,j.timezone FROM app.operations o
     JOIN app.records r ON r.id=$3 AND r.workspace_id=o.workspace_id AND r.created_by=o.actor
     JOIN app.tasks t ON t.id=r.id AND t.workspace_id=r.workspace_id
     JOIN app.reminder_rules j ON j.user_id=o.actor AND j.source_id=t.id AND j.workspace_id=r.workspace_id
     WHERE o.actor=$1 AND o.operation_id=$2 AND o.workspace_id=$4 AND o.response->>'id'=r.id::text
       AND j.legacy_intent AND j.anchor='ABSOLUTE' AND j.absolute_at=$5 AND t.reminder_at=j.absolute_at
       AND j.offset_minutes=0 AND j.importance='NORMAL' AND j.enabled AND j.completed_at IS NULL
     FOR UPDATE OF j`,[actor,sourceTaskKey,source.id,input.workspace_id,absolute])).rows[0];
   if(!rule)throw new AppError(409,'VERSION_CONFLICT');
   ruleId=rule.id;version=rule.row_version;
   if(rule.timezone!==timezone)version=(await c.query('UPDATE app.reminder_rules SET timezone=$2,row_version=row_version+1,updated_at=now() WHERE id=$1 RETURNING row_version',[ruleId,timezone])).rows[0].row_version;
 }else if(id){if(!Number.isInteger(input.base_version))throw new AppError(400,'BASE_VERSION_REQUIRED');const result=await c.query('UPDATE app.reminder_rules SET anchor=$3,absolute_at=$4,offset_minutes=$5,enabled=$6,importance=COALESCE($9,importance),row_version=row_version+1,updated_at=now() WHERE id=$1 AND completed_at IS NULL AND row_version=$2 AND source_id=$7 AND workspace_id=$8 RETURNING row_version',[id,input.base_version,input.anchor,absolute,input.offset_minutes??0,input.enabled!==false,input.source_id,input.workspace_id,input.importance??null]);if(!result.rowCount)throw new AppError(409,'VERSION_CONFLICT');version=result.rows[0].row_version;}
 else await c.query('INSERT INTO app.reminder_rules(id,user_id,workspace_id,source_id,anchor,absolute_at,offset_minutes,enabled,timezone,importance) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[ruleId,actor,input.workspace_id,input.source_id,input.anchor,absolute,input.offset_minutes??0,input.enabled!==false,timezone,input.importance??'NORMAL']);
 await c.query('INSERT INTO app.reminder_operations(user_id,operation_id,payload_hash,result_id,result_version) VALUES($1,$2,$3,$4,$5)',[actor,key,hash,ruleId,version]);
 await c.query("INSERT INTO authn.audit_events(actor,action,object_id) VALUES($1,'REMINDER_RULE_SAVED',$2)",[actor,ruleId]);
 return {id:ruleId,row_version:version};
}
export async function reconcileReminders(c:pg.PoolClient){
 // Existing explicit intents are imported once, with the current real actor's
 // RLS and creator checks. This never guesses a date or creates a Task/Event.
 await c.query(`INSERT INTO app.reminder_rules(id,user_id,workspace_id,source_id,anchor,absolute_at,legacy_intent)
 SELECT gen_random_uuid(),app.actor(),r.workspace_id,r.id,'ABSOLUTE',v.reminder_at,true
 FROM app.records r JOIN (SELECT id,reminder_at FROM app.tasks UNION ALL SELECT id,reminder_at FROM app.event_series) v ON v.id=r.id
 WHERE r.created_by=app.actor() AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND v.reminder_at IS NOT NULL
 ON CONFLICT(user_id,source_id) WHERE legacy_intent DO NOTHING`);
 return (await c.query('SELECT app.reminder_worker_tick() result')).rows[0].result;
}
export async function listReminders(c:pg.PoolClient){
 return (await c.query(`SELECT o.id,o.rule_id,o.source_id,o.workspace_id,o.schedule_version,o.due_at,o.status,o.acknowledged_at,
 ${reminderTitleSql(process.env.MWB_DAILY_CORE_WRITES==='1')} AS title,r.sensitivity,w.name AS space_name
 FROM app.reminder_occurrences o JOIN app.records r ON r.id=o.source_id AND r.workspace_id=o.workspace_id
 JOIN app.workspaces w ON w.id=r.workspace_id AND app.member(w.id)
 JOIN app.reminder_rules rule ON rule.id=o.rule_id AND rule.completed_at IS NULL
 WHERE o.user_id=app.actor() AND o.status IN('QUEUED','ACKNOWLEDGED') AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
 AND (o.status='ACKNOWLEDGED' OR NOT EXISTS(SELECT FROM app.tasks t
   WHERE (t.workspace_id,t.id)=(r.workspace_id,r.id) AND t.state IN('DONE','CANCELLED')))
 ORDER BY o.due_at DESC,o.id LIMIT 100`)).rows;
}
// Resolve only the clicked rule. The worker takes the same rule lock before it
// compares these three generation fields. A fresh statement after the lock
// observes a competing worker or a second tab that just committed.
export async function acknowledgeDueRule(c:pg.PoolClient,id:string,base:number,dueAt:string){
 if(!uuid.test(id)||!Number.isSafeInteger(base)||base<1||typeof dueAt!=='string'||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(dueAt)||!Number.isFinite(Date.parse(dueAt)))
  throw new AppError(400,'INVALID_REMINDER');
 const locked=await c.query('SELECT id FROM app.reminder_rules WHERE id=$1 AND user_id=app.actor() AND app.member(workspace_id) FOR UPDATE',[id]);
 if(!locked.rowCount)throw new AppError(404,'NOT_FOUND');
 const rule=(await c.query(`SELECT j.workspace_id,j.source_id,r.row_version AS source_version,j.schedule_version,
    j.enabled AND j.completed_at IS NULL AND j.row_version=$3 AND t.due_at=$2::timestamptz
      AND t.due_at<=CURRENT_TIMESTAMP AS current_due,
    j.resolved_at IS DISTINCT FROM t.due_at OR j.source_version IS DISTINCT FROM r.row_version
      OR j.resolved_rule_version IS DISTINCT FROM j.row_version AS changed
   FROM app.reminder_rules j JOIN app.records r ON r.id=j.source_id AND r.workspace_id=j.workspace_id
   CROSS JOIN LATERAL (SELECT app.reminder_anchor_time(r.id,j.anchor,j.absolute_at)-make_interval(mins=>j.offset_minutes) AS due_at) t
   WHERE j.id=$1 AND j.user_id=app.actor() AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
   FOR SHARE OF r`,[id,dueAt,base])).rows[0];
 if(!rule)throw new AppError(404,'NOT_FOUND');
 if(!rule.current_due)throw new AppError(409,'REMINDER_SUPERSEDED');
 let version:number=rule.schedule_version;
 if(rule.changed){
  await c.query("UPDATE app.reminder_occurrences SET status='SUPERSEDED' WHERE rule_id=$1 AND user_id=app.actor() AND status IN ('DESIRED','QUEUED')",[id]);
  await c.query(`UPDATE app.reminder_deliveries d SET stale=true WHERE user_id=app.actor() AND cancel_confirmed_at IS NULL
   AND EXISTS(SELECT FROM app.reminder_occurrences o WHERE o.id=d.occurrence_id AND o.rule_id=$1 AND o.user_id=app.actor())`,[id]);
  version=(await c.query(`UPDATE app.reminder_rules SET schedule_version=schedule_version+1,resolved_at=$2,
   source_version=$3,resolved_rule_version=row_version,updated_at=clock_timestamp() WHERE id=$1 RETURNING schedule_version`,
   [id,dueAt,rule.source_version])).rows[0].schedule_version;
 }
 await c.query(`INSERT INTO app.reminder_occurrences(id,user_id,workspace_id,rule_id,source_id,schedule_version,due_at,status,source_row_version)
   VALUES(gen_random_uuid(),app.actor(),$1,$2,$3,$4,$5,'DESIRED',$6) ON CONFLICT(rule_id,schedule_version) DO NOTHING`,
   [rule.workspace_id,id,rule.source_id,version,dueAt,rule.source_version]);
 const occurrence=(await c.query(`SELECT id FROM app.reminder_occurrences WHERE rule_id=$1 AND schedule_version=$2
   AND due_at=$3 AND source_row_version=$4 AND source_id=$5 AND user_id=app.actor()`,[id,version,dueAt,rule.source_version,rule.source_id])).rows[0];
 if(!occurrence)throw new AppError(409,'REMINDER_SUPERSEDED');
 return acknowledgeReminder(c,occurrence.id,version);
}
export async function acknowledgeReminder(c:pg.PoolClient,id:string,baseVersion?:number){
 if(baseVersion!==undefined&&(!Number.isSafeInteger(baseVersion)||baseVersion<1))throw new AppError(400,'INVALID_VERSION');
 const row=(await c.query(`SELECT o.id,o.status,o.schedule_version FROM app.reminder_occurrences o
  WHERE o.id=$1 AND o.user_id=app.actor() AND o.status IN('DESIRED','QUEUED','ACKNOWLEDGED')
  AND EXISTS(SELECT 1 FROM app.records r WHERE r.id=o.source_id AND r.workspace_id=o.workspace_id AND r.trashed_at IS NULL AND r.deleted_at IS NULL)
  FOR UPDATE OF o`,[id])).rows[0];
 if(!row)throw new AppError(404,'NOT_FOUND');
 if(baseVersion!==undefined&&row.schedule_version!==baseVersion)throw new AppError(409,'VERSION_CONFLICT');
 if(row.status!=='ACKNOWLEDGED'){
  await c.query("UPDATE app.reminder_occurrences SET status='ACKNOWLEDGED',acknowledged_at=COALESCE(acknowledged_at,now()) WHERE id=$1",[id]);
  row.status='ACKNOWLEDGED';
 }
 await c.query('INSERT INTO app.reminder_acknowledgements(user_id,occurrence_id,schedule_version) VALUES(app.actor(),$1,$2) ON CONFLICT DO NOTHING',[id,row.schedule_version]);
 return row;
}
export async function deviceDesired(c:pg.PoolClient,device:string){
 const d=await requireDevice(c,device);const rows=(await c.query(`SELECT o.*,r.sensitivity,r.title,rule.importance FROM app.reminder_occurrences o
 JOIN app.records r ON r.id=o.source_id AND r.workspace_id=o.workspace_id
 JOIN app.reminder_rules rule ON rule.id=o.rule_id AND rule.enabled
 WHERE o.user_id=app.actor() AND o.source_row_version=r.row_version AND rule.resolved_rule_version=rule.row_version
 AND o.due_at=app.reminder_anchor_time(r.id,rule.anchor,rule.absolute_at)-make_interval(mins=>rule.offset_minutes)
 AND o.status IN('DESIRED','QUEUED') AND o.due_at>now() AND o.due_at<=now()+interval '7 days'
 AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL ORDER BY o.due_at,o.id LIMIT 201`)).rows;
 const desired=[];
 for(const row of rows.slice(0,200)){
  const issued=await c.query(`INSERT INTO app.reminder_deliveries(id,user_id,device_id,occurrence_id,desired_schedule_version,state) VALUES($1,app.actor(),$2,$3,$4,'SUBMITTED') ON CONFLICT(device_id,occurrence_id) DO NOTHING RETURNING id`,[randomUUID(),device,row.id,row.schedule_version]);
  if(issued.rowCount)await c.query("INSERT INTO app.reminder_delivery_attempts(id,user_id,device_id,occurrence_id,state,schedule_version,result) VALUES($1,app.actor(),$2,$3,'SUBMITTED',$4,'OFFERED_TO_DEVICE')",[randomUUID(),device,row.id,row.schedule_version]);
  desired.push({occurrence_id:row.id,schedule_version:row.schedule_version,due_at:row.due_at,title:row.sensitivity==='S3'||row.sensitivity==='S2'&&!d.trusted_s2_titles?'有一项敏感事项需要处理':row.title,sensitivity:row.sensitivity,importance:row.importance});
 }
 const cancellation=(await c.query(`SELECT delivery.id,delivery.occurrence_id,delivery.native_id FROM app.reminder_deliveries delivery
 WHERE delivery.device_id=$1 AND delivery.cancel_confirmed_at IS NULL AND NOT EXISTS(
 SELECT 1 FROM app.reminder_occurrences o JOIN app.records r ON r.id=o.source_id AND r.workspace_id=o.workspace_id
 JOIN app.reminder_rules rule ON rule.id=o.rule_id AND rule.enabled
 WHERE o.id=delivery.occurrence_id AND o.status IN('DESIRED','QUEUED') AND o.due_at>now() AND o.due_at<=now()+interval '7 days'
 AND o.source_row_version=r.row_version AND rule.resolved_rule_version=rule.row_version
 AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL
 AND o.due_at=app.reminder_anchor_time(r.id,rule.anchor,rule.absolute_at)-make_interval(mins=>rule.offset_minutes))`,[device])).rows;
 // Bounded installation window is explicit: never claim full coverage or
 // cancel a still-valid installation merely because the page is full.
 return {desired,cancel:cancellation,capacity_exceeded:rows.length>200,coverage_complete:rows.length<=200,coverage_through:rows.length>200?null:new Date(Date.now()+7*86400000).toISOString()};
}
export async function deviceReceipt(c:pg.PoolClient,device:string,input:any){
 const d=await requireDevice(c,device);if(d.platform!=='ANDROID')throw new AppError(409,'NATIVE_DEVICE_REQUIRED');
 if(!input||!uuid.test(input.occurrence_id)||!['INSTALLED','CANCELLED','FAILED','UNKNOWN'].includes(input.result))throw new AppError(400,'INVALID_DEVICE_RECEIPT');
 const row=(await c.query('SELECT * FROM app.reminder_deliveries WHERE device_id=$1 AND occurrence_id=$2 FOR UPDATE',[device,input.occurrence_id])).rows[0];if(!row)throw new AppError(404,'NOT_FOUND');
 if(input.result==='INSTALLED'){
  if(input.permission!=='granted'||input.schedule_succeeded!==true||input.pending_verified!==true||!Number.isSafeInteger(input.native_id)||input.native_id<1||input.native_id>2147483647||!Number.isFinite(Date.parse(input.coverage_through))||Date.parse(input.coverage_through)>Date.now()+8*86400000||input.schedule_version!==row.desired_schedule_version)throw new AppError(409,'NATIVE_INSTALL_NOT_VERIFIED');
  const current=(await c.query(`SELECT o.id,o.due_at FROM app.reminder_occurrences o JOIN app.records r ON r.id=o.source_id AND r.workspace_id=o.workspace_id JOIN app.reminder_rules rule ON rule.id=o.rule_id AND rule.enabled WHERE o.id=$1 AND o.status IN('DESIRED','QUEUED') AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL AND o.schedule_version=$2 AND o.source_row_version=r.row_version AND rule.resolved_rule_version=rule.row_version AND o.due_at=app.reminder_anchor_time(r.id,rule.anchor,rule.absolute_at)-make_interval(mins=>rule.offset_minutes) AND o.due_at>now()`,[input.occurrence_id,input.schedule_version])).rows[0];
  if(!current)throw new AppError(409,'REMINDER_SUPERSEDED');
  if(Date.parse(input.coverage_through)<new Date(current.due_at).getTime())throw new AppError(409,'NATIVE_INSTALL_NOT_VERIFIED');
  if(row.state==='DEVICE_REPORTED'&&!row.stale&&row.installed_schedule_version===input.schedule_version&&row.native_id===input.native_id&&!row.cancel_confirmed_at)return {accepted:true,duplicate:true};
  await c.query(`UPDATE app.reminder_deliveries SET state='DEVICE_REPORTED',installed_schedule_version=$2,native_id=$3,last_install_ack_at=now(),coverage_through=$4,stale=false WHERE id=$1`,[row.id,input.schedule_version,input.native_id,input.coverage_through]);
 }else if(input.result==='CANCELLED'){
  const current=await c.query("SELECT o.id FROM app.reminder_occurrences o JOIN app.records r ON r.id=o.source_id AND r.workspace_id=o.workspace_id JOIN app.reminder_rules rule ON rule.id=o.rule_id AND rule.enabled WHERE o.id=$1 AND o.status IN('DESIRED','QUEUED') AND o.due_at>now() AND r.trashed_at IS NULL AND r.deleted_at IS NULL AND r.quarantined_at IS NULL AND o.source_row_version=r.row_version AND rule.resolved_rule_version=rule.row_version AND o.due_at=app.reminder_anchor_time(r.id,rule.anchor,rule.absolute_at)-make_interval(mins=>rule.offset_minutes)",[input.occurrence_id]);
  if(current.rowCount)throw new AppError(409,'REMINDER_STILL_DESIRED');
  if(input.cancel_succeeded!==true||input.pending_absent!==true)throw new AppError(409,'NATIVE_CANCEL_NOT_VERIFIED');
  if(row.cancel_confirmed_at)return {accepted:true,duplicate:true};
  await c.query("UPDATE app.reminder_deliveries SET cancel_confirmed_at=now(),stale=false,state='DEVICE_REPORTED',coverage_through=NULL WHERE id=$1",[row.id]);
 }else await c.query("UPDATE app.reminder_deliveries SET state=$2,stale=true,error_code='DEVICE_RECONCILIATION_REQUIRED' WHERE id=$1",[row.id,input.result]);
 await c.query('INSERT INTO app.reminder_delivery_attempts(id,user_id,device_id,occurrence_id,state,schedule_version,result) VALUES($1,app.actor(),$2,$3,$4,$5,$6)',[randomUUID(),device,input.occurrence_id,['FAILED','UNKNOWN'].includes(input.result)?input.result:'DEVICE_REPORTED',input.schedule_version??null,input.result]);
 if(input.result==='INSTALLED')await c.query("UPDATE app.devices SET notification_permission='granted' WHERE id=$1",[device]);
 return {accepted:true};
}
