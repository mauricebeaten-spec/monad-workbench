import type {FastifyInstance,FastifyReply} from 'fastify';
import {assertDailyModeRoute,assertDailyModePayload} from '../../../packages/contracts/daily-mode';
/** Refuse out-of-card HTTP work before existing authentication/business writes. */
export function registerDailyModeGate(app:FastifyInstance,enabled:boolean,personalUpgradeEnabled=false,coreWrites=false){
 if(!enabled)return;
 const reject=(reply:FastifyReply,error:unknown)=>{if(error instanceof Error&&(/^DAILY_MODE_/.test(error.message)||error.message==='RELEASE_READ_ONLY'))return reply.code(403).send({error:error.message});throw error;};
 app.addHook('onRequest',async(req,reply)=>{try{if(coreWrites&&req.headers['x-mwb-operation']!==undefined)throw Error('RELEASE_READ_ONLY');assertDailyModeRoute(true,req.url,req.method,personalUpgradeEnabled,coreWrites);}catch(e){return reject(reply,e)}});
 app.addHook('preValidation',async(req,reply)=>{try{assertDailyModePayload(true,req.url,req.method,req.body,coreWrites);}catch(e){return reject(reply,e)}});
}
