import {DateTime} from 'luxon';
import type {TodayCandidate} from '../../../packages/contracts/task-waiting';

// A leading, explicit date on a local task. This is a review aid, never a reminder.
// Do not infer an upcoming year, shift a date on reopening, or rewrite the title.
const week='一二三四五六日';
const relative:Record<string,number>={今天:0,今日:0,明天:1,明日:1,后天:2,大后天:3};
const prefix=/^(大后天|后天|今天|今日|明天|明日|(?:下|本)?(?:周|星期)[一二三四五六日天]|[0-9]{4}-[0-9]{2}-[0-9]{2}|(?:[0-9]{4}年)?[0-9]{1,2}月[0-9]{1,2}[日号])/u;
const externalClock=/(?:^|[^a-z])[ap]\.?m\.?(?![a-z])|时区|时间|時區|時間|美[东西]|纽约|伦敦|东京|悉尼|巴黎|[东西][零一二三四五六七八九十0-9]{1,2}区|(?:UTC|GMT)|\b(?:(?:[ECMPA]|A[CEW]|NZ|AK|H|I|K|J|B|N)[SD]T|CEST|EEST|WEST|WET|MSK|ICT|WIB|CT|CET|PT|EET|HKT|PHT|SGT|ET|AET|MT|AST|ART|GST|BRT|WAT|CAT|EAT|SAST|MYT|PKT|IDT)\b|\b(?:[a-z][.\s·]+){1,4}[a-z]\b|\b(?:africa|america|antarctica|arctic|asia|atlantic|australia|europe|indian|pacific|etc)\/[a-z]|\b(?:pacific|mountain|central|eastern|standard|daylight|local) time\b/iu;
// Check the remainder separately so parentheses and full-width punctuation
// cannot hide a signed offset. A bare offset is not an account-local clock.
const offset=/(?:[+\u2212\u2010-\u2015-]\s*[0-9]{1,2}(?:\s*:?\s*[0-9]{2})?(?![0-9])|(?:^|[^a-z])z(?![a-z]))/iu;
const dateWord=/今天|今日|明天|明日|后天|昨[天日]|[今明][晚早]|[本下上次]个?[月年周]|次[天日]|周[一二三四五六日天末]|星期|农历|阴历/u;
const repeats=/每|连续|天天|日日|周周|月月|年年|隔[0-9零两一二三四五六七八九十百半]*个?[天日周月年时]|定期|重复/u;
const secondCue=/改到|改为|改成|取消|[0-9零两一二三四五六七八九十][点时年月日号]|[0-9][:/\-][0-9]|上午|下午|凌晨|早上|晚上|中午|夜里/u;
const rangeStart=/^(?:[0-9:~～—–/+-]|至|或|[到和与及、，,][0-9零两一二三四五六七八九十]|前后|以前|以后|之前|之后|左右)/u;
const digits='零一二三四五六七八九';

function dayAt(word:string,base:DateTime) {
 if(Object.hasOwn(relative,word))return base.plus({days:relative[word]});
 if(/周|星期/u.test(word)){
  const day=week.indexOf(word.at(-1)!.replace('天','日'))+1;
  const step=day-base.weekday;
  return base.plus({days:step+(word[0]==='下'||word[0]!=='本'&&step<0?7:0)});
 }
 const parts=word.split(/[年月日号-]/u).filter(Boolean).map(Number);
 const [y,m,d]=parts.length===3?parts:[base.year,...parts];
 return DateTime.utc(y,m,d);
}

function numberOf(raw:string){
 if(/^[0-9]{1,2}$/.test(raw))return Number(raw);
 if(raw==='两')return 2;
 if(raw.length===1&&digits.includes(raw))return digits.indexOf(raw);
 const perTen=/^([一二三四五]?)十([一二三四五六七八九]?)$/u.exec(raw);
 if(perTen)return (perTen[1]?digits.indexOf(perTen[1]):1)*10+digits.indexOf(perTen[2]);
 return NaN;
}
function hourAt(part:string,h:number,short:boolean){
 if(!Number.isInteger(h)||h<0||h>23)return;
 if(!part)return !short||h===0||h>=13?h:undefined;
 if(part==='凌晨')return h<=5?h:undefined;
 if(part==='早上'||part==='上午')return h>=5&&h<=11?h:undefined;
 if(part==='中午')return h===11||h===12?h:h===1?13:undefined;
 if(part==='下午')return h>=1&&h<=6?h+12:undefined;
 return h>=6&&h<=11?h+12:undefined;
}

function when(title:string,base:DateTime){
 const text=title.replace(/^[•\-]\s+/u,'').replace(/[０-９：]/gu,c=>String.fromCharCode(c.charCodeAt(0)-65248))
  .replace(/^([今明])([早晚])/u,(_,d:string,p:string)=>d+'天'+p+'上');
 const date=prefix.exec(text)?.[1];
 if(!date)return;
 let rest=text.slice(date.length).trimStart();
 const part=/^(早上|凌晨|上午|中午|下午|晚上)/u.exec(rest)?.[1]||'';
 rest=rest.slice(part.length).trimStart();
 const clock=/^([0-9]{1,2}):([0-9]{2})/u.exec(rest);
 const hour=clock||/^([0-9零一二三四五六七八九十两]{1,3})点(?:(半)|([0-9零一二三四五六七八九十]{1,3})分)?/u.exec(rest);
 let time_hm:string|undefined;
 if(hour){
  const h=hourAt(part,numberOf(hour[1]),!clock);
  const m=clock?Number(clock[2]):hour[2]?30:hour[3]?numberOf(hour[3]):0;
  if(h===undefined||!Number.isInteger(m)||m<0||m>59)return;
  time_hm=String(h).padStart(2,'0')+':'+String(m).padStart(2,'0');
  rest=rest.slice(hour[0].length).trimStart();
  if(/^(?:[0-9零一二三四五六七八九十两点半刻分秒:+±前后过差多整]|Z\b|之前|之后|左右)/iu.test(rest))return;
 }else if(part)return;
 // Spacing inside a competing cue must not make it invisible.
 const canonical=rest.normalize('NFKC');
 const compact=rest.replace(/\s+/gu,'');
 if(/(?:星期|周)/u.test(date)&&/^(?:[、/，,和与及或到至～~—–-])*[一二三四五六日天]/u.test(compact))return;
 // Ranges, another date/time, repeats and external time zones need a human.
 if(!/\p{L}/u.test(rest)||rangeStart.test(compact)||dateWord.test(compact)||repeats.test(compact)||
    secondCue.test(compact)||externalClock.test(canonical)||offset.test(canonical))return;
 const anchor=dayAt(date,base);
 if(!anchor.isValid||anchor<base||anchor.year>9999)return;
 return {due_date:anchor.toISODate(),...(time_hm?{time_hm}:{})};
}

export function plannedLines(text:string,space:string,day:string){
 if(!text||text.length>2000||!space||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day))return;
 const titles=text.split(/\r\n?|\n/u).map(s=>s.trim()).filter(Boolean);
 if(!titles.length||titles.length>8||new Set(titles).size!==titles.length||
  titles.some(s=>s.length>240||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)))return;
 const base=DateTime.fromISO(day,{zone:'utc'});
 if(!base.isValid||base.year<1)return;
 let matched=0;
 const rows=titles.map((title):TodayCandidate=>{
  const plan=when(title,base);
  if(plan)matched++;
  return {title,workspace_id:space,kind:'TASK',...plan};
 });
 return matched?{rows,matched}:undefined;
}

export function dateStamp(value:string,day:string){
 const date=DateTime.fromISO(value,{zone:'utc'});
 if(!date.isValid||date.toISODate()!==value)return value;
 const short=value.slice(0,4)===day.slice(0,4)?value.slice(5):value;
 return short.replaceAll('-','/')+' 周'+week[date.weekday-1];
}
