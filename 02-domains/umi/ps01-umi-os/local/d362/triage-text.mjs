// Identical local projection for the consent preview and the Windows host.
// Never import connectors or the membership map into this browser-safe module.
import {modelText,includesPublicIdentifier} from '../c03/privacy.mjs';
import {courseName,transcriptCourse,hasLocalId} from '../../packages/contracts/triage-text.ts';

const fail=()=>{throw Error('TRIAGE_PRIVATE');};
const privateField=/(?:微信号|微讯号|微型号|wxid|wechat(?:id)?[:=]|whatsapp(?:id)?[:=]|lineid[:=]|(?:加我|联系我|我的)(?:微信|qq|vx|wx)(?:号|是|为|[:=])|(?:微信|qq|vx|wx)(?:是|为|[:=]))/iu;
// Treat an unknown suffix immediately naming a party as potentially identifying.
// Ordinary tasks such as “给客户发报价” or “跟进供应商回复” remain usable.
const partner=/(?:客户|供应商|厂商|买家|供货商|收款人|采购方|联系人)(?!(?:$|[、;!?。]|的?(?:打电话|通电话|回电话|开会|约会|答复|答应|对接|见面|沟通|跟进|反馈|需求|回复|回信|样品|询盘|回款|确认|回访|联系|进度|资料|核对|开票|对账|下单|订单|安排|提醒|交货|报价|发货|邮件|会面|会议|报关|物流|付款|收货|发|催|去|来|问|说|谈|看|约|签|寄|和|或|再|明天|今天|后天|周[一二三四五六日天])))|(?:customer|client|supplier|buyer|payee)(?:name|is|called|[:=])/iu;
const trade=/(?:报价|底价|成本|含税价|未税价|到手价|单价|采购价|出厂价|成交价|报价单|合同金额|每(?:件|只|箱|套|个|台|公斤|千克)|(?:supplier)?quote|unitprice|bomcost)(?:大约|大概|差不多|低至|起码|约|不到|不能低于|是|为|[:=]|含税|不含税|未税|每[只件箱套个台]|is|of|at|人民币|美金|美元|港币|港元|欧元|英镑|日元|[¥$€£]|USD|CNY|RMB|HKD|EUR|GBP){0,6}[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億\d]/iu;
const money=/(?:采购|报价|底价|出厂|客户|供应商|供货|成本|合同|未税|含税|单价|批发|进价|每件|每个|物料|BOM).{0,36}(?:[零〇一二两三四五六七八九十百千万亿\d](?:块|毛|分(?:钱|一)|元|美金|美元|美分|人民币|港币|港元|欧元|USD|RMB|CNY)|[¥$€£]\d)/iu;
const label=/(?:核心工作|专业事务|随手记|WORK|GOVERNANCE|STUDY|NOTES)/iu;
const reserved=/\[(?:工作事项|治理事项|学习课程|随记|原称[一二三四五六七八九十]|联系方式已隐去|外部合作方)\]/gu;
function check(text){
  const folded=text.replace(/[\p{White_Space}_·\-，,。:：]/gu,ch=>ch===':'||ch==='：'?':':'');
  // Retain the break before an explicit time of day. Keep the stricter
  // compacted form for identities and amounts, even across punctuation.
  const compact=text.replace(/[\p{White_Space}_·\-]/gu,'');
  const clauses=compact.replace(/[,。](?=(?:上午|下午|今晚)?[零〇一二两三四五六七八九十\d]{1,3}(?:点钟?|:\d\d)(?:半)?(?:开会|见面|打电话|提醒|出发|出门|回电))/gu,';');
  const prices=clauses===compact?folded:clauses.replace(/[,。]/gu,'');
  if(hasLocalId(text)||privateField.test(folded)||partner.test(folded)||money.test(folded)||trade.test(prices))fail();
}
// A place, not a registered business name. Preserve the rest of the original
// sentence. Still run the general checks first, and re-screen after substitution.
const destination=/(^|[\s，。；,;!?]|(?:今天|明天|后天|昨天|周[一二三四五六日天]|早上|晚上|上午|中午|下午|下班前|提醒我|我|要|准备|先|再|记得|回来|马上|直接|然后|点钟?|半))((?:去|回|到|在|从)(?:我们|自己|咱们)?)(公司|工厂)(?![有股集])/gu;
const place=/[⟪⟫]/u;
function clean(value,max){
  if(typeof value!=='string'||value.length>max||!value.trim()||place.test(value))fail();
  modelText(value,{max});
  const plain=value.normalize('NFKC').trim();
  check(plain);
  // The shared scrubber treats commas inside URLs as path characters. A
  // Chinese phrase separator must survive NFKC so the next action isn't lost.
  const separated=value.replace(/([，；！？])(?=[^\s])/gu,(_,c,i,s)=>
    /(?:\w+:\/\/|www\.|\b[\w-]+\.[a-z]{2,}\/)[^\s，；。！？]*$/iu.test(s.slice(0,i))?' '+c:c);
  const guarded=separated.normalize('NFKC').replace(destination,(_,prefix,verb,noun)=>prefix+verb+(noun==='公司'?'⟪甲⟫':'⟪乙⟫'));
  const safe=modelText(guarded,{max:Math.min(8192,Math.max(max,guarded.length))});
  if(safe.includes('[外部合作方]')||includesPublicIdentifier(safe))fail();
  const text=safe.replaceAll('⟪甲⟫','公司').replaceAll('⟪乙⟫','工厂');
  check(text);
  return text;
}
export function triageText(value,voice=false){
  if(typeof value!=='string'||value.normalize('NFKC').match(reserved))fail();
  const restore=new Map();
  const add=(token,name)=>{restore.set(token,name);return token;};
  let text=clean(value,2000);
  if(voice){
    text=transcriptCourse(text);
    // Do not normalize a possible person's name to a company name.
    const heard=new Map();
    text=text.replace(/随手季|随手寄/gu,n=>{
      if(heard.has(n))return heard.get(n);
      if(heard.size>=10)fail();
      const tag='[原称'+'一二三四五六七八九十'[heard.size]+']';
      heard.set(n,tag);
      return add(tag,n);
    });
  }
  for(const [name,token] of [['核心工作','[工作事项]'],['专业事务','[治理事项]'],['随手记','[随记]']]){
    text=text.replaceAll(name,()=>add(token,name));
  }
  text=text.replaceAll('研修营',(_,i,s)=>{
    if(courseName(s.slice(i,i+8)))return add('[学习课程]','研修营');
    return '研修营';
  });
  if(label.test(text)||text.length>4096)fail();
  return {text,read(value){
    if(typeof value!=='string'||value.length>2048)fail();
    if(!value)return '';
    const plain=value.normalize('NFKC');
    if(label.test(plain)||courseName(plain)||clean(plain,2048)!==plain.trim())fail();
    return plain.replace(reserved,token=>{
      if(token==='[联系方式已隐去]'&&text.includes(token))return token;
      return restore.get(token)??fail();
    });
  }};
}
