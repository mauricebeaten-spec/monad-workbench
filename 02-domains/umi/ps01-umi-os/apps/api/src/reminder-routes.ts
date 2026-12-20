import type {FastifyInstance} from 'fastify';
import type pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import {transaction} from '../../../packages/domain/database';
import {pgReadOnly,store} from '../../../packages/domain/pg-admission';
import {AppError} from '../../../packages/domain/security';
import {WechatPush,saveReminder,reconcileReminders,listReminders,acknowledgeDueRule,acknowledgeReminder,deviceDesired,deviceReceipt} from '../../../packages/domain/reminders';
import {captureOptIn} from './capture-response';
import {captureRule} from './capture-rule';
import {requireDevice} from '../../../packages/domain/sync';
import {completeReminder,reminderDetail,reminderPage} from '../../../packages/domain/reminder-rule-view';
type WechatFixture={port:number;now:()=>Date;ready:(push:WechatPush)=>void};
export function registerReminderRoutes(app:FastifyInstance,pool:pg.Pool,identity:(req:any)=>Promise<{actor:string;session:string}>,
 fixture?:WechatFixture,mayDeliver:()=>boolean=()=>true){
 if(fixture&&(process.env.MWB_WECHAT_LOOPBACK_FIXTURE!=='synthetic'||process.env.MWB_PROFILE!=='e2e'||process.env.MWB_P04_TEST_APPROVAL!=='app48'||process.env.MWB_SERVICE_ID))
  throw Error('WECHAT_MOCK_REFUSED');
 if(process.env.MWB_DAILY_CORE_WRITES==='1'){
  const allowed=()=>mayDeliver()&&!(process.env.MWB_RELEASE_MAINTENANCE&&fs.existsSync(process.env.MWB_RELEASE_MAINTENANCE));
  const push=new WechatPush(path.join(store,'runtime'),(actor,fn)=>pgReadOnly(()=>transaction(pool,actor,fn)),fixture?.now,fixture?.port,allowed);
  fixture?.ready(push);
  app.addHook('onReady',async()=>push.start());
  app.addHook('onClose',async()=>push.stop());
  const querystring={type:'object',additionalProperties:false,properties:{}};
  const who=async(req:unknown)=>pgReadOnly(()=>identity(req));
  app.get('/api/v1/reminders/wechat-push',{schema:{querystring}},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');return push.get((await who(req)).actor);
  });
  app.post('/api/v1/reminders/wechat-push',{schema:{querystring,body:{type:'object',additionalProperties:false,
   required:['enabled','channel','morning_brief_enabled','morning_brief_hm'],
   properties:{enabled:{type:'boolean'},channel:{enum:['wecom','pushplus','serverchan']},target_secret:{type:'string',maxLength:512},
   morning_brief_enabled:{type:'boolean'},morning_brief_hm:{type:'string',pattern:'^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'}}}}},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');return push.configure((await who(req)).actor,req.body as Parameters<typeof push.configure>[1]);
  });
  app.post('/api/v1/reminders/wechat-push/test',{schema:{querystring,body:{type:'object',additionalProperties:false,properties:{}}}},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');
   const key=req.headers['idempotency-key'];
   if(key!==undefined&&typeof key!=='string')throw new AppError(400,'IDEMPOTENCY_KEY_REQUIRED');
   return push.test((await who(req)).actor,key);
  });
 }
 const run=async(req:any,fn:(c:pg.PoolClient,actor:string)=>Promise<unknown>)=>{const who=await identity(req);return transaction(pool,who.actor,async c=>{if(req.body?.device_id)await requireDevice(c,req.body.device_id,who.session);return fn(c,who.actor);});};
 app.get('/api/v1/reminders/sources',{schema:{querystring:{type:'object',additionalProperties:false,properties:{q:{type:'string',maxLength:200},after:{type:'string',format:'uuid'}}}}},async req=>run(req,async c=>{
  const q=req.query as any;const rows=(await c.query(`SELECT r.id,r.workspace_id,r.record_kind,r.title,r.sensitivity FROM app.records r
   WHERE r.deleted_at IS NULL AND r.trashed_at IS NULL AND r.quarantined_at IS NULL AND r.title ILIKE '%'||$1||'%' AND ($2::uuid IS NULL OR r.id>$2)
   AND (r.record_kind<>'EVENT_OCCURRENCE' OR EXISTS(SELECT 1 FROM app.event_occurrences e JOIN app.records p ON p.id=e.series_id AND p.workspace_id=e.workspace_id WHERE e.id=r.id AND NOT e.retired_generation AND p.trashed_at IS NULL AND p.deleted_at IS NULL))
   ORDER BY r.id LIMIT 51`,[q.q??'',q.after??null])).rows;
  return {items:rows.slice(0,50),next_page:rows.length>50?rows[49].id:null};
 }));
 app.post('/api/v1/reminders',async req=>run(req,async(c,actor)=>{
  const daily=process.env.MWB_DAILY_CORE_WRITES==='1',key=String(req.headers['idempotency-key']??'');
  const source=daily?req.headers['x-mwb-source-task-key']?.toString():undefined;
  const result=await saveReminder(c,actor,key,req.body,undefined,source);
  if(!daily||!source||!captureOptIn(req.headers))return result;
  return captureRule(c,key,source,result);
 }));
 app.get('/api/v1/reminders/rule-page',async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  return pgReadOnly(()=>run(req,c=>reminderPage(c,req.query as Parameters<typeof reminderPage>[1])));
 });
 app.get('/api/v1/reminders/:id',async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  return pgReadOnly(()=>run(req,c=>reminderDetail(c,(req.params as {id:string}).id)));
 });
 app.post('/api/v1/reminders/:id/complete',{schema:{body:{type:'object',additionalProperties:false,required:['base_version'],properties:{base_version:{type:'integer',minimum:1}}}}},async req=>
  run(req,(c,actor)=>completeReminder(c,actor,(req.params as {id:string}).id,String(req.headers['idempotency-key']??''),(req.body as {base_version:number}).base_version)));
 app.patch('/api/v1/reminders/:id',async(req)=>run(req,(c,actor)=>saveReminder(c,actor,String(req.headers['idempotency-key']??''),req.body,(req.params as any).id)));
 // Login/sidebar reads never import intents or tick reminder state. Explicit
 // device reconciliation below keeps its original admitted write contract.
 app.get('/api/v1/reminders',async(req)=>pgReadOnly(()=>run(req,async c=>({items:await listReminders(c),windows_scope:'OPEN_WORKBENCH_ONLY',web_push_live:'NOT_ENABLED'}))));
 app.post('/api/v1/reminders/:id/ack',async req=>run(req,c=>{
  const {id}=req.params as {id:string};
  const body=req.body as {target?:'rule';due_at:string;base_version:number}|undefined;
  if(body?.target==='rule')return acknowledgeDueRule(c,id,body.base_version,body.due_at);
  return acknowledgeReminder(c,id,body?.base_version);
 }));
 app.post('/api/v1/devices/:id/reminders/reconcile',async(req)=>{const who=await identity(req);return transaction(pool,who.actor,async c=>{const id=(req.params as any).id;await requireDevice(c,id,who.session);await reconcileReminders(c);return deviceDesired(c,id);});});
 app.post('/api/v1/devices/:id/reminders/receipt',async(req)=>{const who=await identity(req);return transaction(pool,who.actor,async c=>{await requireDevice(c,(req.params as any).id,who.session);return deviceReceipt(c,(req.params as any).id,req.body);});});
 app.get('/api/v1/reminders/rules',async(req)=>run(req,async c=>(await c.query(`SELECT rule.* FROM app.reminder_rules rule JOIN app.records r ON r.id=rule.source_id AND r.workspace_id=rule.workspace_id WHERE rule.user_id=app.actor() AND r.trashed_at IS NULL AND r.deleted_at IS NULL ORDER BY rule.created_at DESC LIMIT 200`)).rows));
 app.get('/api/v1/devices/:id/reminders/status',async(req)=>{const who=await identity(req);return transaction(pool,who.actor,async c=>{await requireDevice(c,(req.params as any).id);return (await c.query('SELECT occurrence_id,desired_schedule_version,installed_schedule_version,last_install_ack_at,coverage_through,stale,state,cancel_confirmed_at FROM app.reminder_deliveries WHERE device_id=$1 ORDER BY created_at DESC LIMIT 200',[(req.params as any).id])).rows;});});
}
