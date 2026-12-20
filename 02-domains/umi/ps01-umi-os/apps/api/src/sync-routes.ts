import type {FastifyInstance} from 'fastify';
import type pg from 'pg';
import {transaction} from '../../../packages/domain/database';
import {AppError} from '../../../packages/domain/security';
import {registerDevice,reportDeviceStatus,requireDevice,revokeDevice,createSnapshot,snapshotPage,pullChanges,pushOperations} from '../../../packages/domain/sync';

export function registerSyncRoutes(app:FastifyInstance,pool:pg.Pool,identity:(req:any)=>Promise<{actor:string;session:string}>,sessionBinding:(id:string)=>string){
 const uuid={type:'string',format:'uuid'};
 const deviceQuery={type:'object',additionalProperties:false,required:['device_id'],properties:{device_id:uuid}};
 app.post('/api/v1/devices',{schema:{body:{type:'object',additionalProperties:false,required:['installation_id','platform','device_label'],properties:{installation_id:uuid,platform:{enum:['WEB','ANDROID']},device_label:{type:'string',minLength:1,maxLength:100},metadata:{type:'object'}}}}},async req=>{const who=await identity(req);return transaction(pool,who.actor,async c=>{const body=req.body as any,d=await registerDevice(c,who.actor,body,who.session);if(body.metadata)await reportDeviceStatus(c,d.id,body.metadata,who.session);return d;});});
 app.get('/api/v1/devices',async req=>{const who=await identity(req);return transaction(pool,who.actor,async c=>(await c.query('SELECT id,platform,device_label,os_name,os_version,browser_or_webview,app_build,notification_permission,last_seen_at,last_sync_at,revoked_at FROM app.devices WHERE user_id=app.actor() ORDER BY created_at')).rows);});
 app.post('/api/v1/devices/:id/status',{schema:{params:{type:'object',required:['id'],properties:{id:uuid}}}},async req=>{const who=await identity(req);return transaction(pool,who.actor,c=>reportDeviceStatus(c,(req.params as any).id,req.body,who.session));});
 app.post('/api/v1/devices/:id/revoke',{schema:{params:{type:'object',required:['id'],properties:{id:uuid}}}},async req=>{const who=await identity(req);return transaction(pool,who.actor,c=>revokeDevice(c,(req.params as any).id,sessionBinding));});
 app.post('/api/v1/sync/snapshots',{schema:{body:{type:'object',additionalProperties:false,required:['device_id','workspace_id'],properties:{device_id:uuid,workspace_id:uuid}}}},async req=>{const who=await identity(req),b=req.body as any;return createSnapshot(pool,who.actor,b.device_id,b.workspace_id,who.session);});
 app.post('/api/v1/sync/snapshots-batch',{schema:{body:{type:'object',additionalProperties:false,required:['device_id','workspace_ids'],properties:{device_id:uuid,workspace_ids:{type:'array',minItems:1,maxItems:5,uniqueItems:true,items:uuid}}}}},async req=>{
  const who=await identity(req),b=req.body as {device_id:string;workspace_ids:string[]},results=[];
  // Each fixed snapshot still has its own REPEATABLE READ transaction and
  // matching cursor. Only HTTP framing is batched; permissions are rechecked
  // when reading its first and subsequent pages.
  for(const space of b.workspace_ids)try{const s=await createSnapshot(pool,who.actor,b.device_id,space,who.session);
   const page=await transaction(pool,who.actor,async c=>{await requireDevice(c,b.device_id,who.session);return snapshotPage(c,b.device_id,s.snapshot_id,undefined,500);});
   results.push({workspace_id:space,...s,...page});
  }catch(error){if(error instanceof AppError&&['NOT_FOUND','FORBIDDEN'].includes(error.code))results.push({workspace_id:space,error:error.code});else throw error;}
  return {results};
 });
 app.get('/api/v1/sync/snapshots/:id',{schema:{params:{type:'object',required:['id'],properties:{id:uuid}},querystring:{...deviceQuery,properties:{...deviceQuery.properties,after:uuid,limit:{type:'string',pattern:'^[1-9][0-9]{0,2}$'}}}}},async req=>{const who=await identity(req),q=req.query as any;return transaction(pool,who.actor,async c=>{await requireDevice(c,q.device_id,who.session);return snapshotPage(c,q.device_id,(req.params as any).id,q.after,q.limit?Number(q.limit):100);});});
 app.get('/api/v1/sync/pull',{schema:{querystring:{type:'object',additionalProperties:false,required:['device_id','workspace_id','cursor'],properties:{device_id:uuid,workspace_id:uuid,cursor:uuid,limit:{type:'string',pattern:'^[1-9][0-9]{0,2}$'}}}}},async req=>{const who=await identity(req),q=req.query as any;return transaction(pool,who.actor,async c=>{await requireDevice(c,q.device_id,who.session);return pullChanges(c,q.device_id,q.workspace_id,q.cursor,q.limit?Number(q.limit):100);});});
 app.post('/api/v1/sync/pull-batch',{schema:{body:{type:'object',additionalProperties:false,required:['device_id','scopes'],properties:{device_id:uuid,scopes:{type:'array',minItems:1,maxItems:5,items:{type:'object',additionalProperties:false,required:['workspace_id','cursor'],properties:{workspace_id:uuid,cursor:uuid}}}}}}},async req=>{
  const who=await identity(req),b=req.body as {device_id:string;scopes:{workspace_id:string;cursor:string}[]},results=[];
  // Each workspace keeps its existing permission/cursor transaction and result.
  // Batching removes HTTP/auth overhead; it does not widen the SQL scope.
  for(const scope of b.scopes)try{results.push({workspace_id:scope.workspace_id,...await transaction(pool,who.actor,async c=>{await requireDevice(c,b.device_id,who.session);return pullChanges(c,b.device_id,scope.workspace_id,scope.cursor,500);})});}catch(error){if(error instanceof AppError&&['NOT_FOUND','FORBIDDEN','RESET_REQUIRED'].includes(error.code))results.push({workspace_id:scope.workspace_id,error:error.code});else throw error;}
  return {results};
 });
 app.post('/api/v1/sync/push',async(req,reply)=>{const who=await identity(req),b=req.body as any;if(!b||typeof b.device_id!=='string')throw new AppError(400,'INVALID_BATCH');const result=await pushOperations(pool,who.actor,b.device_id,b.operations,who.session);if(result.results.length===1&&'http_status' in result.results[0])reply.code(result.results[0].http_status);return result;});
}
