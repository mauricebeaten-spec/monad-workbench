import {createHash} from 'node:crypto';
import {problem,transaction} from './database.mjs';
import {personalAction} from './personal.mjs';
import {practiceAction,decisionForReview,archiveDeviation} from './practice.mjs';
import {privateText} from './privacy.mjs';
import {day,personas} from '../c02/content.mjs';

const roleMethods={
  steward:['早晚简报','先处理到期承诺，再核对来源待办。'],
  red:['商业红队反方','先提出足以推翻判断的反例，再核算不可追回支出与止损线。'],
  negotiator:['双语演练','先澄清分歧，练习有条件的回应，核对双方边界。'],
  coach:['经济学与目标拆解五步法','用机会成本、边际贡献与验证门槛拆解个人项目。']
};
const preferenceId='00000000-0000-4000-8000-000000000003';
const defaultPreferences={minutes:30,risk:'先做小试'};
const fromDate=s=>new Date(s+'T12:00:00.000Z').getTime();
const slot=date=>{
  const id=createHash('sha256').update('umi-home:'+date).digest('hex');
  return id.slice(0,8)+'-'+id.slice(8,12)+'-5'+id.slice(13,16)+'-8'+id.slice(17,20)+'-'+id.slice(20,32);
};

// Action inputs can have nested lists. Check member names before projecting into a module's schema.
export function decodePrivate(bytes,unsignedIntegers=false,maxBytes=8192) {
  if(!Buffer.isBuffer(bytes)||bytes.length>maxBytes)throw problem('INPUT');
  try{
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    const obj=JSON.parse(raw,unsignedIntegers?(_,v,context)=>{
      if(typeof v==='number'&&(!Number.isSafeInteger(v)||!/^(0|[1-9]\d*)$/.test(context.source)))throw Error();
      return v;
    }:undefined);
    if(!obj||Array.isArray(obj)||typeof obj!=='object')throw Error();
    const stack=[];
    for(const m of raw.matchAll(/"(?:[^"\\]|\\[\s\S])*"\s*:?|[\[\]{}]/g)){
      const t=m[0];
      if(t==='{'||t==='[')stack.push(new Set());
      else if(t==='}'||t===']')stack.pop();
      else if(t.endsWith(':')){
        const key=JSON.parse(t.slice(0,-1)),keys=stack.at(-1);
        if(!keys||keys.has(key)||['__proto__','prototype','constructor'].includes(key))throw Error();
        keys.add(key);
      }
    }
    return obj;
  }catch{throw problem('INPUT');}
}

function layers(role,p,counts,context,pref) {
  return [
    {name:'事实知识',title:'已核实的今天',lines:[counts?'今日 '+counts.today+' 项，重点 '+counts.focus+' 项。':'个人工作台尚无可信统计。',
      context.due===null?'企业回链未启用。':'今天及以前到期的企业回链 '+context.due+' 条，是否完成须回来源核对。']},
    {name:'规则偏好',title:'个人时间与风险',lines:['单次思考 '+pref.minutes+' 分钟。','风险偏好为「'+pref.risk+'」。',p.low?'低精力模式已开，到期与异常优先。':'使用常规提醒。']},
    {name:'决策方法',title:roleMethods[role][0],lines:[roleMethods[role][1],'涉及决策时，反方质疑和反证条件始终保留。']},
    {name:'执行权限',title:'人工确认边界',lines:['可在本机记录、演练和预览。','发送、正式报价、改期和资金承诺须本人确认；企业审批回原系统。','四字段回链只读，分身不能授予自己额外权限。']}];
}

async function lastWeek(ctx,point) {
  const id=slot(ctx.today),existing=await ctx.get('observation',id);
  if(point&&(!existing||['date','due','total'].some(k=>existing.value[k]!==point[k]))){
    await ctx.put('observation',id,point,{version:existing?.version??0});
  }
  const result=[];
  for(let back=6;back>=0;back--){
    const date=day(fromDate(ctx.today)-back*86400000),r=back===0?point:(await ctx.get('observation',slot(date)))?.value;
    result.push({date,due:r?.due??null,total:r?.total??null,percent:r?.total?Math.round(100*r.due/r.total):null});
  }
  return result;
}

export function personalController(pool,cfg,store,readUpstream){
  async function projects(cookie) {
    const fail=()=>{throw problem('PROJECTS_UNAVAILABLE',503);};
    const spaces=await readUpstream(cfg,'/api/v1/workspaces',cookie).catch(fail);
    if(spaces.status!==200||!Array.isArray(spaces.value))return fail();
    const result=[];
    for(const space of spaces.value.filter(s=>['WORK','GOVERNANCE','NOTES','STUDY'].includes(s.type)&&/^[0-9a-f-]{36}$/.test(s.id))){
      let cursor='';const seen=new Set();
      do{
        const route='/api/v1/actions?kind=PROJECT&space='+space.id+'&limit=50'+(cursor?'&cursor='+cursor:'');
        const page=await readUpstream(cfg,route,cookie).catch(fail);
        if(page.status!==200||!Array.isArray(page.value?.items))return fail();
        for(const p of page.value.items){
          if(p.record_kind!=='PROJECT'||p.visibility!=='OWNER_ONLY'||p.workspace_id!==space.id||p.created_by!==cfg.ownerId)continue;
          let title='私人项目 '+p.id.slice(0,8);
          try{title=privateText(p.title,{max:64});}catch{/* Omit sensitive imported titles. */}
          result.push({id:p.id,title});
        }
        cursor=page.value.has_more?page.value.next_cursor:'';
        if(page.value.has_more&&(!/^[A-Za-z0-9_-]{1,1600}$/.test(cursor)||seen.has(cursor)))return fail();
        seen.add(cursor);
      }while(cursor);
    }
    return result;
  }
  const run=(cookie,fn)=>transaction(pool,cfg.ownerId,store,{today:day(),legacyDecisions:()=>store.decisions(),projects:()=>projects(cookie)},fn);
  return {
    async ready(){await pool.query('SELECT version FROM umi_personal.records LIMIT 0');},
    decisionForReview:(cookie,id)=>run(cookie,ctx=>decisionForReview(ctx,id)),
    exportLedger:cookie=>run(cookie,ctx=>practiceAction('practice.ledger',{},ctx)),
    saveDeviation:(cookie,review)=>run(cookie,ctx=>archiveDeviation(ctx,review)),
    async brief(cookie,flags){
      return run(cookie,async ctx=>{
        const contacts=await ctx.list('contact');
        const due=flags.redTeam?(await practiceAction('practice.summary',{},ctx)).due:null;
        return {contactDue:contacts.filter(r=>r.value.followUp && r.value.followUp<=ctx.today).length,
          dueTitles:due?.map(record=>record.title)??null};
      });
    },
    async home(cookie,state,counts){
      return run(cookie,async ctx=>{
        const p=state.settings,role=p.flags.personas?p.persona:'steward';
        const preference=await ctx.get('preference',preferenceId);
        const pref=preference?.value??defaultPreferences;
        const summary=p.flags.redTeam?await practiceAction('practice.summary',{},ctx):null;
        const open=summary?.decisions.filter(d=>!d.reviewedOn)??[];
        const due=summary?.due.length??null;
        const point=p.flags.inbox&&summary?{date:ctx.today,due:state.context.due+due,total:state.tasks.length+open.length}:null;
        const contacts=await ctx.list('contact');
        return {focus:counts?.focus??null,personalToday:counts?.today??null,preferences:{...pref,version:preference?.version??0},role:personas[role],
          layers:layers(role,p,counts,state.context,pref),budget:summary?.budget??null,due:summary?.due??[],trend:await lastWeek(ctx,point),
          contacts:contacts.length,contactDue:contacts.filter(r=>r.value.followUp&&r.value.followUp<=ctx.today).length};
      });
    },
    async action(action,input,cookie,flags){
      const family=action.split('.')[0];
      const dialogue=action.startsWith('practice.dialogue.');
      if(family==='practice'&&!dialogue&&!flags.redTeam)throw problem('FEATURE_OFF',403);
      if((dialogue||family==='persona')&&!flags.personas)throw problem('FEATURE_OFF',403);
      return run(cookie,async ctx=>{
        if(action==='persona.preferences'){
          if(Object.keys(input).sort().join(',')!=='minutes,risk,version'||![10,15,30,45,60,90].includes(input.minutes)||
             !['先做小试','平衡投入','先核实再推进'].includes(input.risk)||!Number.isSafeInteger(input.version)||input.version<0)throw problem('INPUT');
          const r=await ctx.put('preference',preferenceId,{minutes:input.minutes,risk:input.risk},{version:input.version});
          return {version:r.version};
        }
        if(['crm','capture'].includes(family))return (await personalAction(action,input,ctx))??Promise.reject(problem('NOT_FOUND',404));
        if(family==='practice')return (await practiceAction(action,input,ctx))??Promise.reject(problem('NOT_FOUND',404));
        throw problem('NOT_FOUND',404);
      });
    }
  };
}
