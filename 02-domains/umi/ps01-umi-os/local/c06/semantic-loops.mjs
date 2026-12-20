import {createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {day} from '../c02/content.mjs';
import {decodePrivate} from '../c03/controller.mjs';
import {assertFields,modelText,privateText} from '../c03/privacy.mjs';
import {problem} from '../c03/database.mjs';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const text=(maxLength,minLength=0)=>({type:'string',minLength,maxLength});
const draftsSchema={type:'object',required:['tasks'],properties:{tasks:{type:'array',minItems:1,maxItems:5,items:{type:'object',required:['title','party','days_from_today','priority'],properties:{
  title:text(180,1),party:text(80),days_from_today:{type:'integer',minimum:-1,maximum:3650},
  priority:{type:'integer',minimum:0,maximum:3}
}}}}};
const reviewSchema={type:'object',required:['comparison','lesson','nextCheck'],properties:{comparison:text(1100,1),lesson:text(900,1),nextCheck:text(700,1)}};
const bad=()=>{throw problem('INPUT');};
function base(request,required,optional=[]){
  const data=decodePrivate(request.body,true,32768);
  assertFields(data,required,optional);
  if(data.confirmed!==true)bad();
  if(data.override)assertFields(data.override,['provider','model']);
  return data;
}
function badge(r){
  const {provider_used,model_used,requested_model,provider_reported_model,model_attribution,latency_ms,mode}=r;
  return {provider_used,model_used,requested_model,provider_reported_model,model_attribution,latency_ms,mode};
}
function taskDate(today,offset){
  if(offset===-1)return '';
  const d=new Date(today+'T00:00:00Z');
  d.setUTCDate(d.getUTCDate()+offset);
  return d.toISOString().slice(0,10);
}
function checkedDecision(data,today){
  if(!data)throw problem('RECORD_NOT_FOUND',404);
  if(data.due>today)throw problem('REVIEW_NOT_DUE',409);
  return data;
}
export async function writePersonalTask(req,space,operation,row){
  const origin='http://localhost:4349';
  const body={kind:'TASK',visibility:'OWNER_ONLY',title:row.title,content:'',
    data:{state:'READY',priority:row.priority,collaborators_text:row.party,
      ...(row.due?{due_kind:'DATE_ONLY',due_date:row.due,due_timezone:'Asia/Shanghai'}:{})}};
  const resp=await fetch(origin+'/api/v1/workspaces/'+space+'/actions',{method:'POST',redirect:'error',
    signal:AbortSignal.timeout(15000),headers:{origin,cookie:req.headers.cookie,'content-type':'application/json',
    'x-csrf-token':req.headers['x-csrf-token'],'idempotency-key':operation},body:JSON.stringify(body)});
  if(!resp.ok)throw problem(resp.status===409?'VERSION_CONFLICT':'TASK_WRITE_FAILED',resp.status);
  const saved=await resp.json();
  if(!uuid.test(saved.id))throw problem('TASK_WRITE_FAILED',503);
  return {saved:true};
}
export function registerLoops(owner,{defaultWorkspace,decision,saveReview,enabled,writeTask=writePersonalTask,
  run=async input=>(await import('../../../../../01-kernel/ai-gateway/gateway.mjs')).runAI(input)}){
  const signingKey=randomBytes(32);
  const sign=payload=>createHmac('sha256',signingKey).update(JSON.stringify(payload)).digest('hex');
  const request=(slot,override,system,input,schema)=>run({desk:'umi',classification:'redacted',slot,override,system,input:JSON.stringify(input),schema});
  owner.post('/api/umi/ai/task-drafts',{bodyLimit:32768},async req=>{
    const {source,override}=base(req,['source','confirmed'],['override']);
    const today=day(),spoken=modelText(source,{max:6000});
    const r=await request('FAST_TRIAGE',override,'把这段口述拆成一至五项可执行待办。只提取明确或合理可推定的事项，标题使用动宾短语。party 仅填写口述明确的承诺方或相关人，不明留空。根据所给上海日期解释星期；days_from_today 是距离今天的整天数，未提截止日填 -1。priority 为 0 普通、1 低、2 中、3 高。只生成草稿。',{today,spoken},draftsSchema);
    const tasks=r.json.tasks.map(t=>({id:randomUUID(),title:privateText(t.title,{max:180}),party:privateText(t.party,{max:80,optional:true}),
      due:taskDate(today,t.days_from_today),priority:t.priority}));
    return {...badge(r),tasks};
  });
  owner.post('/api/umi/ai/confirm-task',async req=>{
    const {id,title,party,due,priority}=base(req,['id','title','party','due','priority','confirmed']);
    if(!uuid.test(id)||!Number.isInteger(priority)||priority<0||priority>3||
      typeof due!=='string'||due!==''&&(!/^\d{4}-\d{2}-\d{2}$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due))bad();
    const row={title:privateText(title,{max:180}),party:privateText(party,{max:80,optional:true}),due,priority};
    const space=await defaultWorkspace(req);
    if(!uuid.test(space))throw problem('PROJECTS_UNAVAILABLE',503);
    return writeTask(req,space,id,row);
  });
  owner.post('/api/umi/ai/decision-deviation',async req=>{
    if(!enabled())throw problem('FEATURE_OFF',403);
    const {id,actual,override}=base(req,['id','actual','confirmed'],['override']);
    if(!uuid.test(id))bad();
    const d=checkedDecision(await decision(req,id),day());
    const observed=privateText(actual,{max:1600});
    const r=await request('DEEP_REASONING_AND_LEGAL',override,'对照锁定的原始假设、反证止损线与已观察到的经营结果。分别写出预期与实际的偏差、能从证据支持的教训及下次验证动作。不修改账本，不将待核推测当事实。',
      {hypothesis:modelText(d.hypothesis,{max:1200}),stop:modelText(d.falsifier,{max:1200}),actual:modelText(observed,{max:1600})},reviewSchema);
    const result={id,version:d.version,actual:observed,model:r.model_used,
      comparison:privateText(r.json.comparison,{max:1100}),lesson:privateText(r.json.lesson,{max:900}),nextCheck:privateText(r.json.nextCheck,{max:700})};
    return {...badge(r),review:result,receipt:sign(result)};
  });
  owner.post('/api/umi/ai/confirm-deviation',async req=>{
    if(!enabled())throw problem('FEATURE_OFF',403);
    const {review,receipt}=base(req,['review','receipt','confirmed']);
    if(!review||typeof receipt!=='string'||!/^[a-f0-9]{64}$/.test(receipt)||
      !timingSafeEqual(Buffer.from(sign(review),'hex'),Buffer.from(receipt,'hex')))throw problem('PREVIEW_STALE',409);
    return saveReview(req,review);
  });
}
