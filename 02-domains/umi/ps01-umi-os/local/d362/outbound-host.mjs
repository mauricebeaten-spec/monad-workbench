import {todayMessage} from './triage-model.mjs';
import {modelText} from '../c03/privacy.mjs';
import {postWechatMessage,wechatSecret} from '../../packages/domain/local-network.ts';

const slots=new Map([
  ['TODAY_AI_TRIAGE','FAST_TRIAGE'],['TODAY_VOICE_TRIAGE','FAST_TRIAGE'],
  ['TASK_EXTRACT','FAST_TRIAGE'],['KNOWLEDGE_QA','DEEP_REASONING_AND_LEGAL'],
  ['MEETING_SUMMARY','DEEP_REASONING_AND_LEGAL'],['TODAY_VOICE_ASR','AUDIO_TRANSCRIBE'],
]);
const text={type:'string'};
const list=items=>({type:'array',items});
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const reject=()=>{throw Error('BRIDGE_INPUT_REJECTED');};
export async function dispatchOutbound(kind,entry,payload,current){
  if(!current())reject();
  if(kind==='wechat'){
    const {channel,secret,message}=payload;
    if(typeof message?.title!=='string'||typeof message.text!=='string')reject();
    if(!current())reject();
    await postWechatMessage(channel,wechatSecret(channel,secret),{title:message.title,text:message.text});
    return {sent:true};
  }
  if(kind!=='completion'||!slots.has(entry)||!Array.isArray(payload?.messages))reject();
  const slot=slots.get(entry),messages=payload.messages;
  const request={slot,desk:'umi',store:false,classification:'redacted',allow_emergency_fallback:false,
    max_output_tokens:Math.min(2048,Math.max(32,payload.max_tokens??1024))};
  const user=messages.at(-1);
  let draft;
  if(user?.role!=='user')reject();
  if(slot==='AUDIO_TRANSCRIBE'){
    const part=user.content[0]?.input_audio;
    if(part?.format!=='wav'||!part.data.startsWith('data:audio/wav;base64,'))reject();
    request.audio={mime:'audio/wav',data:part.data.slice('data:audio/wav;base64,'.length)};
    request.media_privacy='reviewed_for_cloud';
  }else if(entry==='TODAY_AI_TRIAGE'||entry==='TODAY_VOICE_TRIAGE'){
    draft=todayMessage(entry,payload);
    Object.assign(request,draft.request);
  }else{
    if(messages.length!==2||messages[0].role!=='system'||typeof messages[0].content!=='string')reject();
    request.system=messages[0].content+'\n只返回符合上述结构的 JSON，不加 Markdown。';
    request.input=modelText(user.content,{max:8192});
    if(entry==='KNOWLEDGE_QA'||entry==='TASK_EXTRACT')request.schema=object({title:text,body:text});
    if(entry==='MEETING_SUMMARY')request.schema=object({summary:text,titles:list(text)});
  }
  const {runAI}=await import('../../../../../01-kernel/ai-gateway/gateway.mjs');
  if(!current())reject();
  const result=await runAI(request);
  if(!current())reject();
  if(result.mode!=='live'||!['openai','gemini'].includes(result.provider_used)||typeof result.text!=='string')reject();
  const content=draft?draft.restore(result.text):result.text;
  return {choices:[{message:{role:'assistant',content}}],usage:result.usage};
}
