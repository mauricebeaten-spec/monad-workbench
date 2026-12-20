import type {FastifyInstance} from 'fastify';
import type pg from 'pg';
import {DateTime} from 'luxon';
import {onlineOperation} from '../../../packages/domain/online-operation';
import {transaction} from '../../../packages/domain/database';
import {AppError} from '../../../packages/domain/security';
import {actionBase,listProjectHandoffs,archiveCapture,appendHandoff,businessZone,changeHandoff,processCapture,projectAction,saveSimpleAction,setTaskFocus,transitionTask,validateActionInput} from '../../../packages/domain/actions';
import {waitingViews} from '../../../packages/contracts/p02';
import {actionToday,listActions,validateWaitingView,type ActionQuery} from '../../../packages/domain/action-queries';
import {saveEvent,ensureEventWindow,changeSeries,conflictQuery} from '../../../packages/domain/action-events';
import {changeLifecycle} from '../../../packages/domain/note-lifecycle';
import {p03Base} from '../../../packages/domain/p03-common';
import {projectSpecialty} from '../../../packages/domain/p03';
const uuid={type:'string',format:'uuid'},version={type:'integer',minimum:1},params={type:'object',required:['id'],properties:{id:uuid}};
const handoffParams={type:'object',additionalProperties:false,required:['id','handoff'],properties:{id:uuid,handoff:uuid}};
const handoffText={type:'string',maxLength:10000};
const handoffEdit={type:'object',additionalProperties:false,required:['base_version'],minProperties:2,
 properties:{base_version:version,session_goal:handoffText,confirmed_decisions:handoffText,latest_version_text:handoffText,
             open_questions:handoffText,protected_boundaries:handoffText,next_step_text:handoffText}};
const actionBody={type:'object',additionalProperties:false,required:['kind','content','visibility','data'],properties:{kind:{type:'string',enum:['CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT','NOTE']},title:{type:'string',maxLength:240},content:{type:'string',maxLength:10000},visibility:{type:'string',enum:['OWNER_ONLY','WORKSPACE_MEMBERS']},data:{type:'object'},base_version:version}};
export function registerActionRoutes(app:FastifyInstance,pool:pg.Pool,actor:(req:any)=>Promise<string>,operation:(req:any)=>string,readList?:<T>(run:()=>Promise<T>)=>Promise<T>,dailyCoreWrites=false,documentsEnabled=false){
 const tx=async(req:any,fn:(c:pg.PoolClient,id:string)=>Promise<unknown>)=>{const id=await actor(req);return transaction(pool,id,c=>onlineOperation(c,id,req,()=>fn(c,id)));};
 app.get('/api/v1/actions',{schema:{querystring:{type:'object',additionalProperties:false,properties:{kind:{type:'string',enum:['CAPTURE','TASK','EVENT_SERIES','EVENT_OCCURRENCE','PROJECT','NOTE']},space:uuid,q:{type:'string',maxLength:100},state:{type:'string',enum:['active','trash']},status:{type:'string',maxLength:30},direction:{type:'string',enum:['I_PROMISED','THEY_PROMISED']},project_id:uuid,waiting_view:{type:'string',enum:waitingViews},task_bucket:{type:'string',enum:['today','unscheduled','waiting']},task_kind:{type:'string',enum:['STANDARD','BOSS_ASSIGNMENT']},sort:{type:'string',enum:['updated','due','next','created','title']},cursor:{type:'string',maxLength:1600},limit:{type:'string',pattern:'^(?:[1-9]|[1-4][0-9]|50)$'},from:{type:'string',format:'date'},until:{type:'string',format:'date'},due_date:{type:'string',format:'date'}}}}},async req => {
   const query = req.query as ActionQuery;
   const id = await actor(req);
   if(query.waiting_view!==undefined){
     validateWaitingView(query);
     if(Object.hasOwn(req.headers,'x-mwb-operation'))throw new AppError(400,'INVALID_REQUEST');
     // A waiting snapshot never expands events, takes a write lease or records an operation.
     if(!readList)throw new AppError(503,'READ_ONLY_UNAVAILABLE');
     return readList(()=>transaction(pool,id,client=>listActions(client,query,documentsEnabled)));
   }
   const needsEventWindow = () => query.kind === 'EVENT_OCCURRENCE' && !!query.from && !!query.until && query.state !== 'trash';
   const originalTransaction = () => transaction(pool,id,client => onlineOperation(client,id,req,async () => {
     if (needsEventWindow()) await ensureEventWindow(client,id,query.from!,query.until!,query.space);
     return listActions(client,query,documentsEnabled);
   }));
   if (!readList) return originalTransaction();
   try {
     const page = await readList(async () => {
       if (!query || Object.hasOwn(req.headers,'x-mwb-operation') || needsEventWindow()) return null;
       return transaction(pool,id,client => listActions(client,query,documentsEnabled));
     });
     if (page !== null) return page;
   } catch (error) {
     const cause = error as Error & {code?: string};
     if (cause?.code !== '25006' && cause?.message !== 'READ_ONLY_CONTEXT_CANNOT_WRITE' &&
         cause?.message !== 'PG_WRITE_ADMISSION_REQUIRED') throw error;
   }
   // The read transaction has ended before the original branch can take a write lease.
   return originalTransaction();
 });
 app.get('/api/v1/actions/:id',{schema:{params,querystring:{type:'object',additionalProperties:false,properties:{state:{type:'string',enum:['active','trash']}}}}},async req=>tx(req,async c=>{const id=(req.params as any).id,trash=(req.query as any).state==='trash';try{return await projectAction(c,id,trash);}catch(error){if(!(error instanceof AppError)||error.status!==404)throw error;await p03Base(c,id,{trash});return projectSpecialty(c,id,trash);}}));
 app.post('/api/v1/workspaces/:space/actions',{schema:{params:{type:'object',required:['space'],properties:{space:uuid}},body:actionBody}},async req=>tx(req,async(c,id)=>{const input=validateActionInput(req.body),space=(req.params as any).space,key=operation(req);return input.kind==='EVENT_SERIES'?saveEvent(c,id,space,key,input):saveSimpleAction(c,id,space,key,input);}));
 app.patch('/api/v1/actions/:id',{schema:{params,body:{...actionBody,required:[...actionBody.required,'base_version']}}},async req=>tx(req,async(c,actorId)=>{const id=(req.params as any).id,old=await actionBase(c,id,{owner:true}),input=validateActionInput(req.body,true);if(dailyCoreWrites&&old.record_kind!=='TASK'&&old.record_kind!=='PROJECT')throw new AppError(403,'RELEASE_READ_ONLY');if(old.record_kind!==input.kind)throw new AppError(400,'INVALID_ACTION_KIND');return input.kind==='EVENT_SERIES'?saveEvent(c,actorId,old.workspace_id,operation(req),input,id):saveSimpleAction(c,actorId,old.workspace_id,operation(req),input,id);}));
 app.post('/api/v1/actions/:id/transition',{schema:{params,body:{type:'object',additionalProperties:false,required:['base_version','state'],properties:{base_version:version,state:{type:'string',enum:['INBOX','READY','IN_PROGRESS','WAITING','SUBMITTED','DONE','CANCELLED']},reason:{type:'string',maxLength:1000},feedback_note:{type:'string',maxLength:10000},waiver_reason:{type:'string',maxLength:1000}}}}},async req=>tx(req,(c,id)=>transitionTask(c,id,(req.params as any).id,operation(req),req.body as any,dailyCoreWrites)));
 app.post('/api/v1/actions/:id/process',{schema:{params,body:{type:'object',additionalProperties:false,required:['base_version','input'],properties:{base_version:version,input:actionBody}}}},async req=>tx(req,(c,id)=>processCapture(c,id,(req.params as any).id,operation(req),req.body as any,saveEvent)));
 app.post('/api/v1/actions/:id/archive',{schema:{params,body:{type:'object',additionalProperties:false,required:['base_version'],properties:{base_version:version}}}},async req=>tx(req,(c,id)=>archiveCapture(c,id,(req.params as any).id,operation(req),(req.body as any).base_version)));
 app.post('/api/v1/actions/:id/focus',{schema:{params,body:{type:'object',additionalProperties:false,required:['base_version','date','rank'],properties:{base_version:version,date:{type:'string',format:'date'},rank:{anyOf:[{type:'integer',minimum:1,maximum:3},{type:'null'}]}}}}},async req=>tx(req,(c,id)=>setTaskFocus(c,id,(req.params as any).id,operation(req),req.body as any)));
 for(const action of ['trash','restore'] as const)app.post('/api/v1/actions/:id/'+action,{schema:{params,body:{type:'object',additionalProperties:false,required:['base_version'],properties:{base_version:version}}}},async req=>tx(req,async(c,id)=>{const r=await actionBase(c,(req.params as any).id,{anyState:true,owner:true});if(dailyCoreWrites&&action==='trash'&&r.record_kind!=='TASK'&&r.record_kind!=='PROJECT')throw new AppError(403,'RELEASE_READ_ONLY');await changeLifecycle(c,id,r.workspace_id,r.id,action,(req.body as any).base_version,operation(req));return projectAction(c,r.id,action==='trash');}));
 app.get('/api/v1/actions/:id/sharing',{schema:{params}},async req=>tx(req,async(c)=>{let r;try{r=await actionBase(c,(req.params as any).id,{owner:true});}catch(error){if(!(error instanceof AppError)||error.status!==404)throw error;r=await p03Base(c,(req.params as any).id,{owner:true});}const count=(await c.query('SELECT app.action_shared_member_count($1,$2) n',[r.workspace_id,r.id])).rows[0].n;if(count===null)throw new AppError(404,'NOT_FOUND');return {id:r.id,workspace_id:r.workspace_id,shared_member_count:count};}));
 app.post('/api/v1/actions/:id/series-change',{schema:{params,body:{type:'object',additionalProperties:false,required:['base_version','scope','action'],properties:{base_version:version,scope:{type:'string',enum:['THIS','FUTURE','ALL']},action:{type:'string',enum:['edit','trash']},input:actionBody}}}},async req=>tx(req,(c,id)=>changeSeries(c,id,(req.params as any).id,operation(req),req.body as any)));
 app.get('/api/v1/actions/:id/handoffs',{schema:{params,querystring:{type:'object',additionalProperties:false,properties:{cursor:{type:'string',maxLength:1600},limit:{type:'string',pattern:'^(?:[1-9]|[12][0-9]|30)$'},state:{type:'string',enum:['active','trash']}}}}},async req=>tx(req,c=>listProjectHandoffs(c,(req.params as any).id,req.query as any)));
 app.post('/api/v1/actions/:id/handoffs',{schema:{params,body:{type:'object',additionalProperties:false,required:['base_version','source_refs'],properties:{base_version:version,session_goal:{type:'string',maxLength:10000},confirmed_decisions:{type:'string',maxLength:10000},latest_version_text:{type:'string',maxLength:10000},open_questions:{type:'string',maxLength:10000},protected_boundaries:{type:'string',maxLength:10000},next_step_text:{type:'string',maxLength:10000},create_task:{type:'boolean'},
    task_date:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},task_timezone:{type:'string',minLength:1,maxLength:100},
    source_refs:{type:'array',maxItems:20,uniqueItems:true,items:uuid}}}}},async req=>tx(req,(c,id)=>appendHandoff(c,id,(req.params as any).id,operation(req),req.body)));
 app.patch('/api/v1/actions/:id/handoffs/:handoff',{schema:{params:handoffParams,body:handoffEdit}},
  async req=>tx(req,(c,actorId)=>{const {id,handoff}=req.params as {id:string;handoff:string};return changeHandoff(c,actorId,id,handoff,operation(req),'edit',req.body as any);}));
 app.delete('/api/v1/actions/:id/handoffs/:handoff',{schema:{params:handoffParams,
  body:{type:'object',additionalProperties:false,required:['base_version'],properties:{base_version:version}}}},
  async req=>tx(req,(c,actorId)=>{const {id,handoff}=req.params as {id:string;handoff:string};return changeHandoff(c,actorId,id,handoff,operation(req),'delete',req.body as {base_version:number});}));
 app.get('/api/v1/action-today',{schema:{querystring:{type:'object',additionalProperties:false,properties:{space:uuid}}}},async req=>tx(req,async(c,id)=>{const tz=await businessZone(c),now=DateTime.now().setZone(tz),q=req.query as any;await ensureEventWindow(c,id,now.toISODate()!,now.plus({days:90}).toISODate()!);return actionToday(c,q.space);}));
 app.get('/api/v1/action-conflicts',{schema:{querystring:{type:'object',additionalProperties:false,required:['from','until'],properties:{from:{type:'string',format:'date'},until:{type:'string',format:'date'},space:uuid}}}},async req=>tx(req,async(c)=>{const q=req.query as any;return conflictQuery(c,q.from,q.until,q.space);}));
}
