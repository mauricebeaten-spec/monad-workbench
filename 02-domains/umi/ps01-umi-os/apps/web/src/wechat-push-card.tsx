import {useEffect,useRef,useState} from 'react';
import {api} from './shared';
import './wechat-push-card.css';

const endpoint='/api/v1/reminders/wechat-push';
const channels={
 wecom:{name:'企业微信群机器人',field:'机器人 Webhook',help:'在企业微信群的机器人设置中复制 Webhook 地址。'},
 pushplus:{name:'PushPlus',field:'PushPlus Token',help:'绑定接收微信后，在 PushPlus 个人中心复制 Token。'},
 serverchan:{name:'Server酱',field:'Server酱 SendKey',help:'在 Server酱绑定接收渠道后复制 SendKey。'},
};
type Channel=keyof typeof channels;
type Status={configured:boolean;enabled:boolean;channel:Channel;masked_target:string|null;morning_brief_enabled:boolean;
 morning_brief_hm:string;last_sent_at:string|null;last_error:string|null};
const notices:Record<string,string>={
 WECHAT_INVALID_TARGET:'请检查所选渠道的凭据格式。',WECHAT_TARGET_REQUIRED:'请先为当前渠道保存接收凭据。',
 WECHAT_UPSTREAM_REJECTED:'服务商未接受消息，请检查接收渠道和凭据。',WECHAT_RESPONSE_LIMIT:'服务商返回的数据过大，请稍后再试。',
 WECHAT_TIMEOUT:'服务商响应超时，接收结果待确认。',WECHAT_UNAVAILABLE:'推送服务暂时不可用，请稍后再试。',
 WECHAT_STATE_UNAVAILABLE:'推送设置暂时无法读取或保存。',WECHAT_STATE_FULL:'推送设置的存储空间已满。',
 WECHAT_INVALID_SETTINGS:'请检查渠道和晨报时间。',WECHAT_TIMEZONE_INVALID:'请先检查账户时区。'
};
function explain(error:unknown){return error instanceof Error?(notices[error.message]??'操作未完成，请检查连接后重试。'):'操作未完成，请重试。';}
export function WechatPushCard({timezone}:{timezone:string}){
 const [saved,setSaved]=useState<Status|null>(null),[channel,setChannel]=useState<Channel>('wecom'),[secret,setSecret]=useState('');
 const [enabled,setEnabled]=useState(false),[brief,setBrief]=useState(false),[hm,setHm]=useState('08:30');
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[problem,setProblem]=useState(''),[notice,setNotice]=useState('');
 const mounted=useRef(false);
 function apply(value:Status){
  setSaved(value);setChannel(value.channel);setEnabled(value.enabled);setBrief(value.morning_brief_enabled);setHm(value.morning_brief_hm);setSecret('');
 }
 async function read(){
  setLoading(true);setProblem('');
  try{const value=await api<Status>(endpoint);if(mounted.current)apply(value);}
  catch(e){if(mounted.current)setProblem(explain(e));}
  finally{if(mounted.current)setLoading(false);}
 }
 useEffect(()=>{mounted.current=true;void read();return()=>{mounted.current=false;};},[]);
 const retained=saved?.configured&&channel===saved.channel;
 const edited=!saved||channel!==saved.channel||secret.trim()!==''||enabled!==saved.enabled||brief!==saved.morning_brief_enabled||hm!==saved.morning_brief_hm;
 async function submit(test:boolean){
  if(busy||!saved)return;
  setBusy(true);setNotice('');setProblem('');
  try{
   if(test){await api(endpoint+'/test','POST',{});const value=await api<Status>(endpoint);if(mounted.current){apply(value);setNotice('测试消息已交给服务商，请在微信中查看。');}}
   else{const value=await api<Status>(endpoint,'POST',{enabled,channel,target_secret:secret.trim(),morning_brief_enabled:brief,morning_brief_hm:hm});
    if(mounted.current){apply(value);setNotice('推送设置已保存。');}}
  }catch(e){if(mounted.current)setProblem(explain(e));}
  finally{if(mounted.current)setBusy(false);}
 }
 return <section className="wechat-push-card" aria-labelledby="wechat-push-title">
  <div className="wechat-card-head"><h2 id="wechat-push-title">微信提醒推送（安卓手机直达）</h2>{saved&&<span>{!saved.configured?'未配置':saved.enabled?'已开启':'已暂停'}</span>}</div>
   <p>服务器运行时，关闭工作台后仍可接收提醒。推送包含空间和提醒时间。S0、S1、S2 事项显示原始标题，S3 事项显示“有一项敏感事项需要处理”。每日早报的重点标题遵循相同规则。测试消息包含北京时间和今日未完成数。</p>
  {loading?<p role="status">正在读取推送设置…</p>:saved&&<form onSubmit={e=>{e.preventDefault();void submit(false);}}>
   <fieldset disabled={busy}><legend className="sr-only">微信接收设置</legend>
    <label className="wechat-check"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/>启用微信推送</label>
    <div className="wechat-fields">
     <label>接收渠道<select value={channel} onChange={e=>{setChannel(e.target.value as Channel);setSecret('');}}>
      {(Object.entries(channels) as [Channel,typeof channels[Channel]][]).map(([id,c])=><option key={id} value={id}>{c.name}</option>)}
     </select></label>
     <label>{channels[channel].field}<input type="password" autoComplete="new-password" spellCheck={false} maxLength={512}
      required={!retained} placeholder={retained?saved.masked_target+' · 留空保留':'输入接收凭据'} value={secret} onChange={e=>setSecret(e.target.value)}/></label>
    </div>
    <p className="muted">{channels[channel].help}</p>
    <div className="wechat-brief"><label className="wechat-check"><input type="checkbox" checked={brief} onChange={e=>setBrief(e.target.checked)}/>每日早报</label>
     {brief&&<label>发送时间<input type="time" required value={hm} onChange={e=>setHm(e.target.value)}/></label>}</div>
    <p className="muted">晨报按账户时区 {timezone} 发送，包含今日待办数、重点标题、逾期或待跟进数和活跃项目数。</p>
    <div className="wechat-actions"><button className="primary" type="submit" disabled={!edited}>保存设置</button>
     <button type="button" className="secondary" disabled={!saved.configured||edited} onClick={()=>void submit(true)}>发送测试消息</button></div>
   </fieldset>
   {saved.last_sent_at&&<small>最近发送 {new Date(saved.last_sent_at).toLocaleString('zh-CN',{timeZone:timezone})}</small>}
   {saved.last_error&&!problem&&<p role="status">{notices[saved.last_error]??'上次推送未完成。'}</p>}
  </form>}
  {problem&&<p role="alert" className="error">{problem} {!saved&&!loading&&<button type="button" onClick={()=>void read()}>重新读取</button>}</p>}
  {notice&&<p role="status">{notice}</p>}
 </section>;
}
