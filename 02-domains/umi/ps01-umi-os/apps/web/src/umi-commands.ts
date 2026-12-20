import {useEffect,useMemo,useState} from 'react';
import {validateTask} from '../../../../../../01-kernel/ssot-schemas/shared/contracts';
import {accountRead} from './tab-account';
import {dailyNavigation,type PaletteCommand} from './umi-command-types';
import {dueTime,enterprise,taskRefs,type FleetTask} from './umi-fleet';

type Flags = {personas:boolean; redTeam:boolean; inbox:boolean};
type State = {flags:Flags; tasks:FleetTask[]};
type Station = Extract<PaletteCommand,{kind:'station'}>;
export type CommandChoice=PaletteCommand|{kind:'copy';station:Station};
export type CommandRow={id:string; title:string; meta:string; hint:string; ref?:string; icon?:string; target:CommandChoice};
type Indexed=CommandRow & {words:string[]; code?:string};
const aliases:Record<(typeof dailyNavigation)[number][0],string>={
  '/today':'今天 日程 today','/tasks':'行动 待办 tasks','/waiting':'跟进 承诺 等人 waiting','/projects':'projects',
  '/notes':'笔记 notes','/sync':'同步 微信 早报 reminders',
  '/knowledge':'文档 纪要 knowledge','/umi':'分身 总控 监工 Umi',
};
const fixed:CommandRow[] = [
  {id:'crm',title:'个人人脉',meta:'模块',hint:'私人人脉 个人 个人CRM 联系人',target:{kind:'module',view:'crm'}},
  {id:'mirror',title:'思维镜',meta:'模块',hint:'经济学与战略思维镜',target:{kind:'module',view:'mirror'}},
  {id:'dialogue',title:'对话模拟',meta:'模块',hint:'双语商务 高难对话 英语',target:{kind:'module',view:'dialogue'}},
  {id:'ledger',title:'试错预算',meta:'模块',hint:'十万元 10万 台账 决策日志',target:{kind:'module',view:'ledger'}},
  {id:'steward',title:'私人大管家',meta:'切换分身',hint:'私人助理',target:{kind:'persona',persona:'steward'}},
  {id:'red',title:'商业红队',meta:'切换分身',hint:'风险',target:{kind:'persona',persona:'red'}},
  {id:'negotiator',title:'谈判幕僚',meta:'切换分身',hint:'谈判与英语',target:{kind:'persona',persona:'negotiator'}},
  {id:'coach',title:'复盘助手',meta:'切换分身',hint:'能力与复盘',target:{kind:'persona',persona:'coach'}},
];
const entrances:readonly (readonly [Station['id'],string,string,string,string])[] = [];
export const supportedStations=entrances.map(([id])=>id);
export function checkedAddress(id:Station['id'],value:unknown){
  const entry=entrances.find(([name])=>id===name);
  const v=value as {station?:unknown;key?:unknown;url?:unknown;availability?:unknown};
  if(!entry||v?.station!==id||v.key!==entry[2]||v.url!=='http://'+entry[4]||
      typeof v.availability!=='string'||!['online','auth','offline','unverified'].includes(v.availability))throw Error('ADDRESS');
  return v.url as string;
}

export function commandState(input:unknown):State{
  const v=input as State;
  if(!v?.flags||typeof v.flags!=='object'||Object.keys(v.flags).length!==3||Object.keys(v).length!==2||
      ![v.flags.personas,v.flags.redTeam,v.flags.inbox].every(x=>typeof x==='boolean')||
      !Array.isArray(v.tasks)||(!v.flags.inbox&&v.tasks.length))throw Error('COMMANDS');
  const tasks=v.tasks.map(validateTask);
  if(new Set(tasks.map(t=>t.deep_link)).size!==tasks.length)throw Error('TASKS');
  return {flags:v.flags,tasks};
}

function visible(target:CommandChoice,flags:Flags){
  if(target.kind==='persona')return flags.personas&&(target.persona!=='red'||flags.redTeam);
  if(target.kind==='module'){
    if(target.view==='dialogue')return flags.personas;
    if(target.view==='mirror'||target.view==='ledger')return flags.redTeam;
  }
  return true;
}
function normalize(s:string){return s.normalize('NFKC').toLowerCase().replace(/\s+/g,'');}
export function buildCommands(state?:State):Indexed[]{
  const rows:CommandRow[]=[];
  for(const [path,title,icon] of dailyNavigation){
    rows.push({id:path,title,hint:aliases[path],icon,meta:'工作台',target:{kind:'page',path}});
  }
  if(state){
    rows.push(...fixed.filter(r=>visible(r.target,state.flags)));
    for(const [id,label,key,hint] of entrances){
      const station={kind:'station',id,label} as const;
      rows.push({id,title:label,meta:'本机入口 · ['+key+']',hint:hint+' 打开 跳转',target:station});
      rows.push({id:'copy-'+id,title:'复制'+label+' 地址',meta:'复制地址 · ['+key+']',hint:hint+' 地址 剪贴板 copy URL',target:{kind:'copy',station}});
    }
    if(state.flags.inbox){
      const refs=taskRefs(state.tasks);
      for(const t of state.tasks){
        const due=dueTime(t.due_at);
        rows.push({id:t.deep_link,title:t.codename_summary,ref:refs.get(t.deep_link),meta:enterprise(t)+' · '+due+' 到期',
          hint:'外部待办 '+due+' '+due.replaceAll('/','-'),target:{kind:'task',deepLink:t.deep_link}});
      }
    }
  }
  return rows.map(r=>({...r,words:[r.title,r.ref?.slice(0,2)||'',r.meta,...r.hint.split(' ')].map(normalize),code:r.ref?.match(/#([\dA-F]{4})/)?.[1].toLowerCase()}));
}

function ordered(word:string,needle:string){
  if(word.includes(needle))return true;
  let start=0;
  for(const ch of needle){
    const pos=word.indexOf(ch,start);
    if(pos<0)return false;
    start=pos+ch.length;
  }
  return true;
}
function matches(row:Indexed,needle:string){
  // Source prefixes identify exact sources, never subsequences.
  if(/^(wk|ex)-?\d{2}$/.test(needle)){
    const code=needle.replace('-','');
    return row.words.some(w=>w.replace('-','')===code);
  }
  if(row.ref&&(needle==='wk'||needle==='ex'))return row.ref.startsWith(needle.toUpperCase()+' · ');
  if(/\d/.test(needle))return row.words.some(w=>w.includes(needle));
  return row.words.some(w=>ordered(w,needle));
}
export function findCommands(entries:Indexed[],query:string,limit=40):CommandRow[]{
  const text=query.normalize('NFKC').trim().toLowerCase();
  const words=text.split(/\s+/);
  const code=/^(?:(wk|ex|外部提醒|业务协同)\s*(?:·\s*)?)?#([\da-f]{4})(?:\s*·\s*([a-z\d]{3}(?:–[1-9]\d*)?))?$/.exec(text);
  if(text.includes('#')&&!code)return [];
  const source=code?.[1]==='外部提醒'?'EX':code?.[1]==='业务协同'?'WK':code?.[1]?.toUpperCase();
  const result:CommandRow[]=[];
  for(const row of entries){
    if(!text&&row.target.kind==='task')break;
    if(!text&&row.target.kind==='copy')continue;
    if(code){
      if(!row.ref||row.code!==code[2]||(source&&!row.ref.startsWith(source+' · ')))continue;
      if(code[3]&&row.ref.split(' · ')[2]!==code[3].toUpperCase())continue;
    }else if(!words.every(w=>matches(row,w)))continue;
    result.push(row);
    if(result.length===limit)break;
  }
  return result;
}

export function useUmiCommands(enabled:boolean,query:string,deny:()=>void,limit:number){
  const [state,setState]=useState<State>();
  const [failed,setFailed]=useState(false);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    setState(undefined);setFailed(false);
    if(!enabled)return;
    const abort=new AbortController();
    void (async()=>{
      const response=await accountRead('/api/umi/commands',{credentials:'same-origin',redirect:'error',cache:'no-store',
        signal:AbortSignal.any([abort.signal,AbortSignal.timeout(12000)])});
      if([401,403].includes(response.status)){if(!abort.signal.aborted)deny();return;}
      if(!response.ok)throw Error('UNAVAILABLE');
      const next=commandState(await response.json());response.checkAccount();
      if(!abort.signal.aborted)setState(next);
    })().catch(()=>{if(!abort.signal.aborted)setFailed(true);});
    return()=>abort.abort();
  },[enabled,attempt,deny]);
  const index=useMemo(()=>enabled?buildCommands(state):[],[state,enabled]);
  const rows=useMemo(()=>findCommands(index,query,limit+1),[index,query,limit]);
  return {commands:rows.slice(0,limit),extra:rows.length>limit,failed,pending:enabled&&!state&&!failed,
    retry:()=>setAttempt(n=>n+1)};
}
