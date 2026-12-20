import type {FastifyInstance,FastifyRequest} from 'fastify';
import type pg from 'pg';
import {transaction} from '../../../packages/domain/database';
import {pgReadOnly} from '../../../packages/domain/pg-admission';
import {storedDailyToday,storedTaskWaitingSummary} from '../../../packages/domain/task-waiting';

export function registerTaskWaitingRoutes(app:FastifyInstance,pool:pg.Pool,actor:(req:FastifyRequest)=>Promise<string>){
 // Deliberately not an onlineOperation: an operation envelope cannot turn this
 // query into a sync-receipt write. The original actor/RLS and STOP fences apply.
 app.get('/api/v1/task-waiting-summary',{schema:{querystring:{type:'object',additionalProperties:false,properties:{space:{type:'string',format:'uuid'}}}}},async req=>pgReadOnly(async()=>{
  const id=await actor(req),space=(req.query as {space?:string}).space;
  return transaction(pool,id,c=>storedTaskWaitingSummary(c,space));
 }));
 app.get('/api/v1/daily-today',{schema:{querystring:{type:'object',additionalProperties:false,properties:{space:{type:'string',format:'uuid'}}}}},async req=>pgReadOnly(async()=>{
  const id=await actor(req),space=(req.query as {space?:string}).space;
  return transaction(pool,id,c=>storedDailyToday(c,space));
 }));
}
