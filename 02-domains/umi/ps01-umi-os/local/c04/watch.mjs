import {receipt} from '../../../../../01-kernel/silent-watchdog/fleet.mjs';
import {diagnose} from '../../../../../01-kernel/silent-watchdog/watchdog.mjs';
import {decodePrivate} from '../c03/controller.mjs';

export const stations=Object.freeze({});
export function localEntry(){ return null; }

const metrics=['expected','attempted','parsed','valid','evidenced','compared','added','http406','repeat_runs','window_runs','api_cost','opportunities','converted'];
const keys=(o,allowed)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>allowed.includes(k));
const nonnegative=n=>Number.isSafeInteger(n)&&n>=0;
const bad=()=>{throw Error('C04_INVALID_FEED');};
const validPolicy=p=>keys(p,['expected','max_age_seconds','api_budget'])&&nonnegative(p.expected)&&p.expected>0&&nonnegative(p.max_age_seconds)&&p.max_age_seconds>0&&nonnegative(p.api_budget);

export function decodeFeed(bytes,id,now=Date.now()){
  const data=decodePrivate(bytes,true);
  if(!Object.hasOwn(stations,id))bad();
  const {source,version,duration_ms=null,policy=null}=data;
  if(source!==undefined&&source!==id||version!==undefined&&version!==1||duration_ms!==null&&!nonnegative(duration_ms)||policy!==null&&!validPolicy(policy))bad();
  const raw=Object.hasOwn(data,'run')?data.run:Object.fromEntries(Object.entries(data).filter(([k])=>!['source','version','duration_ms','policy'].includes(k)));
  if(!keys(raw,[...metrics,'observed_at','failed']))bad();
  return {run:receipt(JSON.stringify(raw),now),policy,durationMs:duration_ms};
}

const probeLifetimeMs=8000;
function freshness(run,policy,now){
  if(!run)return 'missing';
  const age=(now-Date.parse(run.observed_at))/1000;
  if(!Number.isFinite(age)||age<0)return 'invalid';
  if(!policy)return 'unknown';
  return age>policy.max_age_seconds*2?'expired':age>policy.max_age_seconds?'aged':'current';
}
function validFor(run,policy,now,probeBudget=probeLifetimeMs){
  const age=now-Date.parse(run?.observed_at),window=policy?.max_age_seconds*1000;
  if(!run||!policy||age<0||age>2*window||run.failed)return probeBudget;
  return Math.min(probeBudget,(age<=window?window:window*2)-age+1);
}

export function localWatch(_directory,{clock=Date.now}={}){
  return {
    probeEntry:async()=>null,
    async refresh(){},
    report(self,signed,policies){
      const now=clock();
      const selfReport=self.at?{...self,validForMs:validFor(signed.umi,policies.umi,now),freshness:freshness(signed.umi,policies.umi,now),windowSeconds:policies.umi?.max_age_seconds??null}:
        {...self,state:'待核',reachability:'online',feedStatus:'missing',freshness:'missing',reasons:['首次自检完成后自动汇报。']};
      return [selfReport];
    }
  };
}
