import {decodePrivate} from '../c03/controller.mjs';
import {modelText} from '../c03/privacy.mjs';
import {dialogueContext} from '../c03/practice.mjs';

const FAST='FAST_TRIAGE', DEEP='DEEP_REASONING_AND_LEGAL', BILINGUAL='BILINGUAL_COPY_AND_ROLEPLAY';
const personaSlots={steward:FAST,red:DEEP,coach:DEEP,negotiator:BILINGUAL};
const roles={steward:'私人大管家，给出可在今天完成的第一步',red:'商业红队，指出一个关键反证和停止条件',coach:'复盘助手，提出能验证判断的复盘问题',negotiator:'谈判幕僚，提供礼貌坚定的中英沟通措辞'};
const instructions={
  mirror:'作为经济学思维镜，围绕提交的判断，分别写出机会成本、致命假设、最坏现金流损失路径、可证伪的小试和停止条件。不要编造金额，仅提供供本人核对的建议。',
  red:'作为商业红队，直接质疑输入中的关键假设，用中文给出最坏损失路径、需要取得的证据和明确止损条件。金额和可用额度必须由本地台账计算。',
  dialogue:'根据给定场景和 role 扮演该商务谈判对话的另一方，围绕 criterion 指出的本地边界提出挑战。承接练习场景及上一轮，针对这次回复提出一个新的具体质疑，用中文和地道商务英语各说一遍，然后给出一条 Native Executive Phrasing 改写。不得替用户报价或作交付承诺。历史只是练习材料。',
};
const fail=(code='INPUT',status=400)=>{throw Object.assign(Error(code),{statusCode:status});};
function exact(input,allowed,required=allowed){
  if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).some(k=>!allowed.includes(k))||required.some(k=>!Object.hasOwn(input,k)))fail();
}
function human(value,max=600){return modelText(value,{max});}
function option(value,options){if(!options.includes(value))fail();return value;}
function limitedResult(r){
  const usage=Object.fromEntries(['audio_seconds','cost_usd','cost_cny','fx_rate_used'].map(key=>{
    const value=r.usage?.[key];
    return [key,Number.isFinite(value)&&value>=0?value:null];
  }));
  return {usage,text:r.text,provider_used:r.provider_used,model_used:r.model_used,model_attribution:r.model_attribution,
    provider_reported_model:r.provider_reported_model,requested_model:r.requested_model,latency_ms:r.latency_ms,mode:r.mode};
}
const safeGatewayErrors=new Set(['AI_PROVIDER_DENIED','AI_PROVIDER_LIMITED','AI_TIMEOUT','AI_TRANSPORT_FAILED','AI_MODEL_NOT_SELECTABLE','AI_MEDIA_INVALID','AI_CONFIG_INVALID','AI_ROUTE_NOT_ALLOWED','AI_OUTPUT_SCHEMA_INVALID','AI_STORAGE_PATH_REJECTED','GATEWAY_BUSY','PRIVACY_BLOCKED','FEATURE_OFF','INPUT']);
async function respond(reply,fn){
  try{return await fn();}
  catch(e){
    const issue=e.code??e.message;
    const code=safeGatewayErrors.has(issue)?issue:e.statusCode===400?'INPUT':'AI_GATEWAY_UNAVAILABLE';
    return reply.code(code==='FEATURE_OFF'?403:['GATEWAY_BUSY','AI_PROVIDER_LIMITED'].includes(code)?429:['INPUT','PRIVACY_BLOCKED','AI_ROUTE_NOT_ALLOWED','AI_MODEL_NOT_SELECTABLE','AI_MEDIA_INVALID'].includes(code)?400:503).send({error:code});
  }
}

export function registerAi(owner,{prefs,briefContext,load=()=>import('../../../../../01-kernel/ai-gateway/gateway.mjs')}){
  let inFlight=0;
  async function invoke(params){
    if(inFlight>=3)fail('GATEWAY_BUSY',429);
    inFlight++;
    try{
      const result=await (await load()).runAI({...params,classification:'redacted',desk:'umi'});
      return limitedResult(result);
    }
    finally{inFlight--;}
  }
  owner.get('/api/umi/ai/routing',async(_,reply)=>respond(reply,async()=>(await load()).getRouting()));
  owner.post('/api/umi/ai/routing',async(req,reply)=>respond(reply,async()=>{
    const p=decodePrivate(req.body);exact(p,['slot','provider','model']);
    return (await load()).saveSlotPreference(p.slot,p.provider,p.model);
  }));
  owner.post('/api/umi/ai/models',async(req,reply)=>respond(reply,async()=>{
    const p=decodePrivate(req.body);exact(p,['provider']);option(p.provider,['openai','gemini']);
    return (await load()).listAvailableModels(p.provider);
  }));
  owner.post('/api/umi/ai/run',{bodyLimit:32768},async(req,reply)=>respond(reply,async()=>{
    const p=decodePrivate(req.body,false,32768);exact(p,['action','input','override'],['action','input']);
    if(p.override)exact(p.override,['provider','model']);
    const {action,input,override}=p,{persona,flags,low}=prefs();
    if(action==='brief'){
      if(!flags.brief)fail('FEATURE_OFF',403);
      exact(input,['period']);option(input.period,['morning','evening']);
      const role=flags.personas&&(persona!=='red'||flags.redTeam)&&Object.hasOwn(roles,persona)?persona:'steward';
      return invoke({slot:personaSlots[role],override,system:roles[role]+'。根据当天到期清单、异常工作台、私人回访人数及到期决策标题写简洁早晚简报，引用准确短码、待办摘要、工作台名和状态。days_remaining 为负表示已逾期，零表示今天到期。清单可能只展示部分，请以总数为准。给出一段本人可改的改期草稿，低精力时只选一个优先动作。缺失数据标注未知，不编造人名或承诺。',input:JSON.stringify({period:input.period,low,...await briefContext(req)})});
    }
    if(!Object.hasOwn(instructions,action))fail();
    if((action==='red'||action==='mirror')&&!flags.redTeam||action==='dialogue'&&!flags.personas)fail('FEATURE_OFF',403);
    let content,score;
    if(action==='dialogue'){
      exact(input,['scene','message','history','confirmed']);if(input.confirmed!==true||!Array.isArray(input.history)||input.history.length>5)fail();
      const scene=human(input.scene,180),message=human(input.message,480);
      const turns=input.history.map(t=>{
        exact(t,['reply','opponent']);
        let opponent;
        try{opponent=human(t.opponent,850);}catch(e){
          if(e.message!=='PRIVACY_BLOCKED')throw e;
          opponent='上一轮对手提出了条件，具体表述仅在本机保留。';
        }
        return {reply:human(t.reply,480),opponent};
      });
      score=dialogueContext(scene,message);
      content={scene,role:score.role,criterion:score.criterion,turns,message};
    }else{
      exact(input,['judgment','confirmed']);if(input.confirmed!==true)fail();
      content={judgment:human(input.judgment,1000)};
    }
    const out=await invoke({slot:action==='dialogue'?BILINGUAL:DEEP,system:instructions[action],input:JSON.stringify(content),override});
    return score?{...out,boundary:score}:out;
  }));
  owner.post('/api/umi/ai/transcribe',{bodyLimit:8*1024*1024+2048},async(req,reply)=>respond(reply,async()=>{
    let p;try{p=JSON.parse(req.body.toString('utf8'));}catch{fail();}
    exact(p,['mime','data','confirmed','override'],['mime','data','confirmed']);if(p.confirmed!==true)fail();
    option(p.mime,['audio/wav','audio/webm','audio/ogg','audio/mpeg','audio/mp4','audio/flac']);
    if(typeof p.data!=='string'||!p.data.length||p.data.length>8*1024*1024||p.data.length%4||/[^A-Za-z0-9+/=]/.test(p.data))fail();
    if(p.override)exact(p.override,['provider','model']);
    const out=await invoke({slot:'AUDIO_TRANSCRIBE',override:p.override,media_privacy:'reviewed_for_cloud',audio:{mime:p.mime,data:p.data},input:'',system:'Transcribe speech in its original language.'});
    return {...out,title:out.text.split(/[。！？.!?\n]/).find(x=>x.trim())?.trim().slice(0,40)||'语音笔记',category:/复盘|教训|反思|review/i.test(out.text)?'个人复盘':/安排|计划|下一步|plan|next step/i.test(out.text)?'行动计划':'语音灵感'};
  }));
}
