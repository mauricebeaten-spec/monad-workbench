import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {diagnose} from './watchdog.mjs';
const headings={
  'WK-01':/^# 模块 1 开发卡（v2\.0）｜.*\bWK-01\b/,
  'EX-01':/^# 模块 2 开发卡（v2\.0）｜.*\bEX-01\b/
};
function complete(text,marker){
  if(!headings[marker].test(text.split('\n')[0]))return false;
  const parts=text.split(/^## /m).slice(1);
  const headers=[/^1\. 严格文件读写边界/,/^2\. 阶段 A\b/,/^3\. 阶段 B\b/];
  return parts.length===3 && parts.every((p,i)=>{
    const [title,...lines]=p.split('\n');
    return headers[i].test(title) && lines.join('').replace(/[^\p{L}\p{N}]/gu,'').length>=12;
  });
}

// Kernel sees bytes; the personal view gets only metrics. Never render document text.
export function cardMonitor(targets,resolve){
  const policy={expected:targets.length,max_age_seconds:25,api_budget:0};
  let previous=new Map(), receipt, repeats=0,window=0;
  function check(){
    const next=new Map();
    let parsed=0,compared=0,added=0;
    const observed_at=new Date().toISOString();
    for(const [target,marker] of targets){
      try{
        const file=resolve(target);
        const st=fs.statSync(file);
        if(!st.isFile()||!st.size||st.size>256000)continue;
        const bytes=fs.readFileSync(file);
        const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).normalize('NFC')
          .split(/\r?\n/).map(line=>line.trim().replace(/[ \t]+/g,' ')).filter(Boolean).join('\n');
        if(!text.startsWith('# ')||!/^## /m.test(text))continue;
        parsed++;
        if(!complete(text,marker))continue;
        const sha=createHash('sha256').update(text).digest('hex');
        next.set(target,sha);
        if(previous.has(target)){
          compared++;
          if(previous.get(target)!==sha)added++;
        }
      }catch{/* inaccessible, broken UTF-8 or refused path counts as a gap */}
    }
    repeats=receipt && observed_at<=receipt.observed_at ? repeats+1 : 0;
    receipt={observed_at,expected:targets.length,attempted:targets.length,parsed,valid:next.size,
      evidenced:next.size,compared,added,http406:0,repeat_runs:repeats,window_runs:++window,
      api_cost:0,opportunities:0,converted:0};
    previous=next;
  }
  return {check,read(failed){
    return {at:receipt?.observed_at, ...diagnose(failed?{failed:true}:receipt,policy)};
  }};
}
