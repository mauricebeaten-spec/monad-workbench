import type pg from 'pg';
import {AppError,payloadHash} from './security';
import {requireDevice} from './sync';
import {requireSpace} from './records';
import {projectAction} from './actions';
import {projectSpecialty} from './p03';
import {p03Kinds} from '../contracts/p03';
// Online-only command envelope. The route keeps its original validators and
// domain service; this receipt joins that SAME business transaction.
export async function onlineOperation(c:pg.PoolClient,actor:string,req:any,fn:()=>Promise<any>){
 const encoded=req.headers['x-mwb-operation'];if(!encoded)return fn();
 let op:any;try{op=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));}catch{throw new AppError(400,'INVALID_OPERATION');}
 const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
 if(![op.operation_id,op.device_id,op.workspace_id,op.entity_id].every(x=>typeof x==='string'&&uuid.test(x))||op.operation_id!==req.headers['idempotency-key']||op.operation_type!==req.method+':'+req.url.split('?')[0]||op.base_version!==(req.body?.base_version??null))throw new AppError(400,'INVALID_OPERATION');
 const hash=payloadHash({workspace_id:op.workspace_id,entity_type:op.entity_type,entity_id:op.entity_id,operation_type:op.operation_type,base_version:op.base_version,payload:req.body});if(hash!==op.payload_hash)throw new AppError(400,'INVALID_OPERATION');
 await requireDevice(c,op.device_id,req.p04SessionBinding);await requireSpace(c,op.workspace_id);
 if(req.params?.space&&req.params.space!==op.workspace_id||req.params?.id&&req.params.id!==op.entity_id)throw new AppError(400,'INVALID_OPERATION');
 await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['sync-operation:'+actor+':'+op.operation_id]);
 await c.query('SELECT 1 FROM app.workspace_counters WHERE workspace_id=$1 FOR UPDATE',[op.workspace_id]);
 const receipt=(await c.query('SELECT * FROM app.sync_receipts WHERE user_id=$1 AND operation_id=$2',[actor,op.operation_id])).rows[0];
 if(receipt&&(receipt.payload_hash!==hash||receipt.device_id!==op.device_id))throw new AppError(409,'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
 const id=receipt?.entity_id??op.entity_id;
 if((await c.query('SELECT 1 FROM app.purge_tombstones WHERE record_id=$1 AND workspace_id=$2',[id,op.workspace_id])).rowCount)throw new AppError(410,'GONE_PURGED');
 if(receipt||req.params?.id){const current=(await c.query('SELECT id,record_kind FROM app.records WHERE workspace_id=$1 AND id=$2 AND deleted_at IS NULL AND quarantined_at IS NULL',[op.workspace_id,id])).rows[0];if(!current)throw new AppError(404,'NOT_FOUND');if(!receipt&&current.record_kind!==op.entity_type)throw new AppError(400,'INVALID_OPERATION');}
 const response=(entity:string,version:number,status:string)=>({sync_result:{status,entity_id:entity,row_version:version,requested_entity_id:op.entity_id}});
 if(receipt)return response(id,receipt.result_version,'DUPLICATE');
 if(!req.params?.id&&req.body?.kind&&req.body.kind!==op.entity_type)throw new AppError(400,'INVALID_OPERATION');
 let value;try{value=await fn();}catch(error){if(error instanceof AppError&&error.code==='VERSION_CONFLICT'){
  const server=(p03Kinds as readonly string[]).includes(op.entity_type)?await projectSpecialty(c,op.entity_id):await projectAction(c,op.entity_id);
  const mine=req.body.data??req.body,actual=req.body.data?server.data:server;
  throw new AppError(409,'VERSION_CONFLICT',{base_version:op.base_version,server_version:server.row_version,server,conflicting_fields:Object.keys(mine).filter(k=>JSON.stringify(mine[k])!==JSON.stringify((actual as any)[k])),resolution_options:['KEEP_SERVER','REAPPLY_WITH_LATEST_BASE','CANCEL']});
 }throw error;}if(!value?.id||!Number.isSafeInteger(value.row_version))throw new AppError(500,'ONLINE_OPERATION_RESULT_INVALID');
 await c.query('INSERT INTO app.sync_receipts(user_id,device_id,operation_id,workspace_id,entity_id,requested_entity_id,payload_hash,result_version,operation_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[actor,op.device_id,op.operation_id,op.workspace_id,value.id,op.entity_id,hash,value.row_version,op.operation_type]);
 return response(value.id,value.row_version,'APPLIED');
}

export async function onlineBatchItem(c:pg.PoolClient,actor:string,req:any,item:any,op:any,fn:()=>Promise<any>){
 if(!op)return fn();
 if(op.entity_id!==item.id||op.workspace_id!==item.workspace_id||op.entity_type!=='NOTE')throw new AppError(400,'INVALID_OPERATION');
 const sub={method:req.method,url:req.url,p04SessionBinding:req.p04SessionBinding,params:{id:item.id,space:item.workspace_id},body:{base_version:item.base_version,action:req.body.action},headers:{...req.headers,'idempotency-key':op.operation_id,'x-mwb-operation':Buffer.from(JSON.stringify(op)).toString('base64url')}};
 await onlineOperation(c,actor,sub,fn);return projectAction(c,item.id,req.body.action==='trash');
}
