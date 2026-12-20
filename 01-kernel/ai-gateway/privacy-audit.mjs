import {prepare,buildRequest} from './provider.mjs';
import {defaults} from './protocol.mjs';

function rejected(request, expected) {
  try { prepare(request,'live'); return false; } catch(error) { return error.code === expected; }
}
export function privacyAudit(rows, mode) {
  const probe = {slot:'FAST_TRIAGE',classification:'synthetic',input:'test'};
  const pixel = {mime:'image/png',data:'eA=='};
  const openaiStore = [probe,{...probe,slot:'VISION_OCR_AND_INSPECTION',image:pixel}].every(req=>{
    const request = buildRequest({provider:'openai',model:'gpt-6-luna'},req.slot,prepare(req,'live'));
    return JSON.parse(request.body).store === false && Object.keys(request.headers).every(k=>k==='content-type');
  });
  const privacy = ['4111 1111 1111 1111','11010519491231002X','api_key=test-example-key'].every(input=>
    rejected({...probe,input},'AI_PRIVACY_BLOCKED'));
  const local = rejected({...probe,local_only:true},'AI_LOCAL_ONLY') &&
    ['IMAGE_GENERATION','CAD_3D'].every(slot=>{try { defaults(slot); return false; } catch { return true; }});
  const calls = new Map(rows.filter(r=>r.mode===mode && r.provider==='bailian').map(r=>[r.request_id,r]));
  const primary = [...calls.values()].filter(r=>r.requested_provider==='bailian').length;
  const unknown = [...calls.values()].filter(r=>!r.requested_provider).length;
  const enforced = value=>value ? 'enforced' : 'warning';
  return {scope:'gateway',mode,checked_at:new Date().toISOString(),checks:[
    {id:'openai_store',status:enforced(openaiStore),label:'OpenAI 文本与视觉',detail:'文本和视觉请求强制 store: false，出站请求头按白名单生成。转写接口无此字段。账号级留存另行核验。'},
    {id:'privacy_gate',status:enforced(privacy),label:'发送前敏感信息拦截',detail:'扫描文本、指令与结构化字段中的证件号、银行卡号及常见密钥格式。真实图像与录音须先人工确认可发。'},
    {id:'local_media',status:enforced(local),label:'成人个护生图与 3D CAD',detail:'本网关没有生图或 CAD 出站槽位，拒绝本机限定素材。图像识别仅接收已确认可发的图像或合成样本。'},
    {id:'bailian_primary',status:primary || unknown ? 'warning' : 'observed',label:'百炼主力调用',
      detail:'当前模式账本中主力 '+primary+' 次，百炼总计 '+calls.size+' 次，缺少原始路由记录 '+unknown+' 次。'},
    {id:'provider_accounts',status:'unverified',label:'官方账号数据控制',detail:'请在 OpenAI Data Controls 核对 Sharing: Disabled 与组织级 Zero Data Retention，在 Gemini 核对 Paid Billing Tier 及适用的数据条款。网关未取得后台核验凭证。'}
  ]};
}
