import {protectRequest} from './tab-account';
const errors:Record<string,string>={UNAUTHENTICATED:'登录已过期，请重新打开本机工作台。',OWNER_ONLY:'仅限本人使用。',CSRF:'页面身份已变化，请刷新后再试。',
  PRIVACY_BLOCKED:'请检查是否包含凭证、证件号码或企业受限资料。',VERSION_CONFLICT:'另一窗口已修改此记录，请重开后核对。',ID_CONFLICT:'此编号已保存了不同内容。',
  BUDGET_EXCEEDED:'本次投入超出十万元累计试错余额。',BUDGET_UNKNOWN:'还有敞口或实际损失待核，先去台账对账。',FEATURE_OFF:'此模块已关闭。',PROJECTS_UNAVAILABLE:'私人项目暂时无法核实。',
  VAULT_CONFLICT:'Obsidian 同名文件已被修改，原文已保留。',ALIAS_IN_USE:'该私人称呼已使用。',REVIEW_CLOSED:'这项决策已完成复盘。',DIALOGUE_COMPLETE:'本次演练已结束。',
  PREVIEW_CHANGED:'数据已变化，请重新预览。',PREVIEW_STALE:'内容有变化，请再次核对预览。',RECORD_NOT_FOUND:'记录不存在或不可访问。',LEDGER_SOURCE:'历史账目暂时无法核实。',
  AI_UNAVAILABLE:'模型网关暂不可用，请稍后重试。',AI_GATEWAY_UNAVAILABLE:'模型网关暂不可用，请稍后重试。',
  MODEL_UNAVAILABLE:'当前模型暂不可用，可切换模型或稍后重试。',MODEL_NOT_ALLOWED:'所选模型不在当前可用目录，请重新拉取模型。',
  SLOT_MODEL_MISMATCH:'此模型不支持当前槽位，请重新选择。',INVALID_OVERRIDE:'本次模型选择无效，请重新选择。',
  UPSTREAM_UNAVAILABLE:'模型服务暂不可用，请稍后重试。',MODELS_UNAVAILABLE:'当前无法拉取服务商目录，请稍后重试。',
  GATEWAY_BUSY:'当前生成请求较多，请稍后重试。',
  AI_PROVIDER_DENIED:'服务商拒绝了请求，请核对账号授权或切换模型。',AI_PROVIDER_LIMITED:'服务商额度或速率已达上限，请稍后重试或切换服务商。',
  MODEL_UNSUPPORTED:'此模型不支持当前业务槽位，请重新选择。',AUDIO_UNSUPPORTED:'无法识别此音频，请使用受支持的格式。',
  VAULT_UNAVAILABLE:'暂时无法访问本机笔记库。',REJECTED:'请核对填写的选项、日期和数值。',INPUT:'请核对填写的字段。',SERVICE_UNAVAILABLE:'暂时无法读取工作台，请稍后重试。'};
export async function umiRequest<T>(path:string,body?:unknown,beforeSend?:()=>void):Promise<T>{
  const account=protectRequest('/api/umi/'+path,body===undefined?'GET':'POST');
  const headers=account.headers;
  if(body!==undefined){
    const r=await fetch('/api/v1/csrf',{credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(7000)});
    account.checkStatus(r.status);
    if(!r.ok)throw Error(errors.UNAUTHENTICATED);
    const token=(await r.json().catch(()=>({}))).token;if(typeof token!=='string'||!token)throw Error(errors.CSRF);
    headers['X-CSRF-Token']=token;headers['Content-Type']='application/json';
  }
  account.guard();beforeSend?.();
  const r=await fetch('/api/umi/'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',redirect:'error',cache:'no-store',
    headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(path.startsWith('desktop/')?195000:['ai/run','ai/models','ai/transcribe'].includes(path)?125000:16000)});
  account.checkStatus(r.status);
  if(!r.ok){
    const code=(await r.json().catch(()=>({})))?.error;
    account.guard();
    const fallback=r.status===413?'提交内容过大，请缩短正文或音频后重试。'
      :r.status===415?'音频格式不受支持。'
      :r.status>=500&&path.startsWith('ai/')?'模型服务暂不可用。可稍后重试或更换模型。'
      :'请求未完成，请核对输入后重试。';
    throw Object.assign(Error(typeof code==='string'&&Object.hasOwn(errors,code)?errors[code]:fallback),{code});
  }
  let result:T;
  try{result=await r.json();}catch{throw Error('工作台返回了无法识别的响应，请重新核对服务状态。');}
  account.guard();
  return result;
}
