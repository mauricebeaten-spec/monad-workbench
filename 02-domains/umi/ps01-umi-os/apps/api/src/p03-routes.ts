import type {FastifyInstance} from 'fastify';
import type pg from 'pg';
import {onlineOperation} from '../../../packages/domain/online-operation';
import {transaction} from '../../../packages/domain/database';
import {p03Kinds} from '../../../packages/contracts/p03';
import {p03Base,validateP03Input} from '../../../packages/domain/p03-common';
import {commandSpecialty,listSpecialties,projectSpecialty,saveSpecialty,specialtyLifecycle} from '../../../packages/domain/p03';
import {AppError} from '../../../packages/domain/security';
import {professionalBossReport,professionalHistory} from '../../../packages/domain/p03-professional';
import {p03Today} from '../../../packages/domain/p03-today';
import {financeKinds} from '../../../packages/contracts/p03-professional';
const uuid={type:'string',format:'uuid'},version={type:'integer',minimum:1},params={type:'object',required:['id'],properties:{id:uuid}};
const input={type:'object',additionalProperties:false,required:['kind','title','content','visibility','data'],properties:{kind:{type:'string',enum:p03Kinds},title:{type:'string',maxLength:240},content:{type:'string',maxLength:10000},visibility:{type:'string',enum:['OWNER_ONLY','WORKSPACE_MEMBERS']},sensitivity:{type:'string',enum:['S2','S3']},base_version:version,data:{type:'object'}}};
const requestInput=(updating=false)=>({...input,required:updating?[...input.required,'base_version']:input.required});
export function registerP03Routes(app:FastifyInstance,pool:pg.Pool,actor:(req:any)=>Promise<string>,operation:(req:any)=>string,_dailyCoreWrites=false){
 const tx=async(req:any,fn:(c:pg.PoolClient,id:string)=>Promise<unknown>)=>{const id=await actor(req);return transaction(pool,id,c=>onlineOperation(c,id,req,()=>fn(c,id)));};
 app.get('/api/v1/specialties',{schema:{querystring:{type:'object',additionalProperties:false,properties:{space:uuid,kind:{type:'string',enum:p03Kinds},q:{type:'string',maxLength:100},state:{type:'string',enum:['active','trash']},cursor:{type:'string',maxLength:1600},limit:{type:'string',pattern:'^(?:[1-9]|[1-4][0-9]|50)$'},project_id:uuid,contract_version_id:uuid,finance_kind:{type:'string',enum:financeKinds}}}}},req=>tx(req,c=>listSpecialties(c,req.query as Parameters<typeof listSpecialties>[1])));
 app.get('/api/v1/specialties/:id',{schema:{params,querystring:{type:'object',additionalProperties:false,properties:{state:{type:'string',enum:['active','trash']}}}}},req=>tx(req,c=>projectSpecialty(c,(req.params as any).id,(req.query as any).state==='trash')));
 app.post('/api/v1/workspaces/:space/specialties',{schema:{params:{type:'object',required:['space'],properties:{space:uuid}},body:requestInput()}},req=>tx(req,async(c,actorId)=>{
  const {space}=req.params as {space:string};
  const parsed=validateP03Input(req.body);
  return saveSpecialty(c,actorId,space,operation(req),parsed);
 }));
 app.patch('/api/v1/specialties/:id',{schema:{params,body:requestInput(true)}},req=>tx(req,async(c,actorId)=>{
  const {id}=req.params as {id:string},old=await p03Base(c,id,{owner:true});
  const parsed=validateP03Input(req.body,true);
  if(old.record_kind!==parsed.kind)throw new AppError(400,'INVALID_KIND');
  return saveSpecialty(c,actorId,old.workspace_id,operation(req),parsed,id);
 }));
 app.post('/api/v1/specialties/:id/commands/:command',{schema:{params:{type:'object',required:['id','command'],properties:{id:uuid,command:{type:'string',pattern:'^[a-z][a-z-]{1,50}$'}}},body:{type:'object'}}},req=>tx(req,async(c,actorId)=>{
  const {id,command}=req.params as {id:string;command:string};
  return commandSpecialty(c,actorId,id,operation(req),command,req.body);
 }));
 for(const action of ['trash','restore'] as const)app.post('/api/v1/specialties/:id/'+action,{schema:{params,body:{type:'object',additionalProperties:false,required:['base_version'],properties:{base_version:version}}}},req=>tx(req,async(c,actorId)=>{
  const {id}=req.params as {id:string};
  return specialtyLifecycle(c,actorId,id,operation(req),action,(req.body as {base_version:number}).base_version);
 }));
 app.get('/api/v1/boss-report',{schema:{querystring:{type:'object',additionalProperties:false,required:['space'],properties:{space:uuid,q:{type:'string',maxLength:100},cursor:{type:'string',maxLength:1600},limit:{type:'string',pattern:'^(?:[1-9]|[12][0-9]|30)$'}}}}},req=>tx(req,c=>professionalBossReport(c,(req.query as any).space,req.query as any)));
 app.get('/api/v1/specialties/:id/history',{schema:{params,querystring:{type:'object',additionalProperties:false,properties:{kind:{type:'string',enum:['confirmations','states']},cursor:{type:'string',maxLength:1600},limit:{type:'string',pattern:'^(?:[1-9]|[12][0-9]|30)$'}}}}},req=>tx(req,c=>professionalHistory(c,(req.params as any).id,req.query as any)));
 app.get('/api/v1/p03-today',{schema:{querystring:{type:'object',additionalProperties:false,properties:{space:uuid}}}},req=>tx(req,c=>p03Today(c,(req.query as any).space)));
}
