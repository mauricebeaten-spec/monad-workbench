export function problem(code, status = 400) {
  return Object.assign(new Error(code), {code, status});
}

export function assertFields(input, required = [], optional = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw problem('INPUT');
  if (Object.keys(input).some(key => !required.includes(key) && !optional.includes(key))) {
    throw problem('PRIVACY_BLOCKED', 422);
  }
  if (required.some(key => !Object.hasOwn(input, key))) throw problem('INPUT');
}

export function choice(value, allowed) {
  if (typeof value !== 'string' ||
      !(Array.isArray(allowed) ? allowed.includes(value) : Object.hasOwn(allowed, value))) {
    throw problem('INPUT');
  }
  return value;
}

function denied(reason, start = 0, end = 0) {
  return Object.assign(problem('PRIVACY_BLOCKED', 422), {reason, start, end});
}

const credentials = /(?:sk-(?:[a-z]+-)*[a-z\d_-]{20,}|AIza[a-z\d_-]{25,}|(?:gh[pousr]_|github_pat_)[a-z\d_]{20,}|-----BEGIN [\w ]*PRIVATE KEY-----|(?:API[ _-]?key|access[ _-]?token|password|密码|密钥)\s*[:=：]\s*\S+)/iu;
const identification = /(?<!\d)\d{17}[\dXx](?!\d)|(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/u;
const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}\p{Cs}]/u;
const restrictedNote = /企业受限|(?:客户|供应商)名录|禁用于公开外发|enterprise[\s_-]*restricted|合同(?:条款)?(?:原件|原文|文本)|合同条款\s*[:=：]|contract[ _-]?terms\s*[:=]/iu;
const moneyUnit = '(?:人民币|美金|美元|港币|港元|欧元|英镑|日元|块钱|元|USD|RMB|CNY|EUR|GBP|JPY|HKD|dollars?|[¥$€£])';
const digits = '(?:\\d{1,18}(?:,\\d{3}){0,5}(?:\\.\\d{1,12})?[万千亿]?)';
const hanNumber = '[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億点]{1,40}';
const number = '(?:'+digits+'|'+hanNumber+')';
const moneyAmount = '(?:'+moneyUnit+'\\s*'+number+'(?:\\s*'+moneyUnit+')?|'+number+'\\s*'+moneyUnit+')';
const perUnit = '(?:每\\s*(?:件|台|套|个|箱|只|公斤|千克)|per\\s+(?:unit|piece|item))';
const tradeField = new RegExp('(?:采购单价|供应商报价|成本明细|BOM\\s*成本|合同金额|底价|单价|报价|unit\\s*price|supplier\\s*quote|BOM\\s*cost|contract\\s*value)'+
  '(?:\\s*(?:约为|大约|约|为|是|[:=：]|is\\b|was\\b|of\\b|'+perUnit+')){0,4}\\s*(?:'+moneyAmount+'|'+digits+'|'+hanNumber+'[万千百亿](?=[\\s。，；、]|$))','iu');
const unitQuote = new RegExp(perUnit+'\\s*(?:为|是|[:=：])?\\s*'+moneyAmount+'|'+moneyAmount+'\\s*(?:/\\s*(?:件|台|套|个|箱|unit\\b|pc\\b)|per\\s+(?:unit|piece|item)\\b)','iu');
const enterpriseIdentity = /(?:客户|供应商)(?:名录|实名|全称|姓名|名称)\s*(?:[:=：]|为|是|\s+\S)|(?:客户|供应商|买家)(?:名叫|[:：])\s*\S|(?:client|customer|supplier)[ _-]?(?:name|roster)\s*[:=]|(?:客户|供应商|买家|customer|supplier|buyer).{0,50}(?:有限公司|集团公司|\b(?:Inc|Ltd|LLC|GmbH|BV|SL)\b)/iu;
const rules = [['control',control],['credential',credentials],['identity',identification],['enterprise',restrictedNote],['enterprise',tradeField],['enterprise',unitQuote]];

function screen(text) {
  for (const [reason, pattern] of rules) {
    const hit = pattern.exec(text);
    if (hit) throw denied(reason, hit.index, hit.index + hit[0].length);
    if(reason==='enterprise' && pattern.test(text.replace(/[\t \u3000_-]/gu,''))) throw denied(reason,0,text.length);
  }
}

export function privateText(value, {max = 240, optional = false} = {}) {
  if (typeof value !== 'string' || !Number.isSafeInteger(max) || max < 1 || max > 8192 || value.length > max * 2) throw denied('length');
  const normalized = value.normalize('NFKC');
  screen(normalized);
  if(enterpriseIdentity.test(normalized)) throw denied('enterprise',0,normalized.length);
  const text = normalized.replace(/\r\n?/g, '\n').trim();
  if (!text && !optional) throw denied('empty');
  if (text.length > max) throw denied('length', 0, text.length);
  return text;
}

export function privateAlias(value) {
  const name = privateText(value, {max:64});
  if (/[\r\n\t]/u.test(name)) throw denied('control', 0, name.length);
  return name;
}

// Free prose remains useful on the model side. Only this outbound projection
// substitutes contacts and external company names; private records keep their text.
const email = /[a-z\d.!#$%&'*+/=?^_{}|~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+/gi;
const phone = /(?<![\d.])(?:1[3-9]\d(?:[ -]?\d){8}|0\d{2,3}[ -]?\d{7,8}|\(?\d{2,4}\)?[ -]\d{3,4}[ -]\d{3,4}|\d{10})(?![\d.])/g;
const internationalPhone = /(?<!\d)\+\d(?:[\s().-]*\d){7,14}(?!\d)/g;
const url = /(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s，。；、<>]+|(?:\b[a-z\d-]+\.)+[a-z]{2,24}\b(?:\/[^\s，。；、<>]*)?/gi;
const latinSuffix = String.raw`(?:co\.?\s*,?\s*ltd\.?|pte\.?\s*ltd\.?|incorporated|corporation|inc|ltd|llc|llp|gmbh|b\.?\s*v|s\.?\s*l|corp|plc)\.?(?![a-z])`;
// Periods separating sentences and bare figures cannot be part of a name.
// Allow internal dots in initials and ampersands in a legal trading name.
const companyWord = "(?:(?=[\\p{L}\\d'’().-]*\\p{L})[\\p{L}\\d][\\p{L}\\d'’()-]*(?:\\.[\\p{L}\\d][\\p{L}\\d'’()-]*)*|&)";
// A legal suffix must follow at least one of these separators in fullCompany.
// Without it, avoid retrying a long Unicode word from every character.
const hasLatinEnding = new RegExp('[ \\t,]'+latinSuffix,'iu');
const fullCompany = new RegExp(companyWord+'[ \\t,]+(?:(?:'+companyWord+'|\\d+)[ \\t,]+){0,23}'+latinSuffix,'giu');
const hanCompany = /(?<![\p{Script=Han}A-Za-z\d（）()·&])[\p{Script=Han}A-Za-z\d（）()·&]+(?:有限责任公司|股份有限公司|有限公司|集团公司|股份公司|公司|集团|工厂)/gu;
const companySuffix = new RegExp(String.raw`(?<![a-z])${latinSuffix}|有限责任公司|股份有限公司|有限公司`, 'iu');

export function includesPublicIdentifier(text) {
  return companySuffix.test(text) || [email,phone,internationalPhone,url].some(pattern => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

function maskHanCompany(match) {
  // 和 and 与 can occur inside the registered name. Only keep a leading
  // introductory phrase; searching for the last 和 leaked part of the identity.
  const prefix = /^(?:我们(?:正(?:在)?)?|我)?(?:采购自|供应商为|对方是|致电|联系|咨询|来自|通过|与|跟|向|找|由|给)/u.exec(match);
  return (prefix?.[0] ?? '') + '[外部合作方]';
}
function maskLatinCompany(match) {
  const prefix = /^(.*?\b(?:we|I|they|our team)\s+(?:contacted|consulted|met\s+with|spoke\s+(?:with|to)|(?:are|were)\s+working\s+with)\s+)/iu.exec(match);
  return (prefix?.[0] ?? '') + '[外部合作方]';
}

export function modelText(value, options = {}) {
  const {max=240}=options;
  if(typeof value!=='string' || value.length>max) throw denied('length');
  const normalized=value.normalize('NFKC');
  // Validate credentials and long identification numbers before a company match
  // can consume them. International dialing prefixes belong to contact text.
  const withoutDial=normalized.replace(internationalPhone,'[联系方式已隐去]');
  screen(withoutDial);
  const contacts=withoutDial.replace(email,'[联系方式已隐去]').replace(phone,'[联系方式已隐去]').replace(url,'[联系方式已隐去]')
    .replace(hanCompany,maskHanCompany);
  const masked=hasLatinEnding.test(contacts)?contacts.replace(fullCompany,maskLatinCompany):contacts;
  const safeLabels=masked.replace(/(?:客户|供应商|买家)(?:实名|全称|姓名|名称)?\s*(?:为|是|[:=：])?\s*\[外部合作方\]/gu,'[外部合作方]');
  if(companySuffix.test(safeLabels)) throw denied('enterprise',0,safeLabels.length);
  return privateText(safeLabels,{...options,max:Math.min(8192,Math.max(max,safeLabels.length))});
}

// Render accepted prose literally in Markdown. Preserve the representation of
// historic plain-text notes so repeat exports hit their original filenames.
export function literalMarkdown(text) {
  return /[\n<>{}\[\]|\x60\\*#_~]|(?:^|\s)[@>-]/u.test(text)
    ? '\n' + text.split('\n').map(line=>'    '+line).join('\n') + '\n' : text;
}

export function privacyAdvice(value, options = {}) {
  try { privateText(value, options); return null; }
  catch (issue) {
    const {start = 0, end = 0, reason = 'length'} = issue;
    const advice = {start,end,reason,suggestion:''};
    if (end > start && !['length','empty'].includes(reason) && typeof value === 'string') {
      const text = value.normalize('NFKC');
      const draft = text.slice(0,start) + '〔已隐去〕' + text.slice(end);
      try { advice.suggestion = privateText(draft, options); } catch { /* Edit remaining flagged material in-place. */ }
    }
    return advice;
  }
}
