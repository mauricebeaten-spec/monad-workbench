import {unpackSpaces} from './session-access';
// Memory only, scoped to the current web document. This precondition is
// never an authentication credential. An unbound (legacy) page stays unbound.
type Binding={actor:string;access:string;reads:AbortController;paused?:boolean};
let binding:Binding|null=null;

export function bindAccount(actor:string|null,access:string){
    const previous=binding;
    if(actor===null)binding=null;
    else if(actor!==previous?.actor||access!==previous.access||previous.paused)binding={actor,access,reads:new AbortController()};
    if(binding!==previous)previous?.reads.abort();
}
export function pauseAccount(){
    if(!binding||binding.paused)return;
    const previous=binding;
    binding={...previous,paused:true,reads:new AbortController()};
    previous.reads.abort();
}
function changed():never{throw Error('账户或空间已切换，请重新核对。');}
const header='X-MWB-Expected-Actor';
export function protectRequest(path:string,method:string,extra:Record<string,string>={},pinProfile=false){
    const current=binding;
    const route=path.split('?')[0];
    const scoped=!!current&&(route.startsWith('/api/v1/')||route.startsWith('/api/umi/')||
        method==='POST'&&route==='/api/auth/sign-out')
        &&route!=='/api/v1/csrf'&&!(method==='GET'&&route==='/api/v1/me'&&!pinProfile);
    const headers={...extra};
    if(scoped){
        const olderCheck=method==='GET'&&route==='/api/v1/workspaces'&&
            extra['X-MWB-Local-Archive']==='1'&&extra[header]===current.actor;
        if(current.paused&&!olderCheck)changed();
        const keys=Object.keys(headers).filter(k=>k.toLowerCase()===header.toLowerCase());
        if(keys.length>1||keys.length&&headers[keys[0]]!==current.actor)changed();
        if(!keys.length)headers[header]=current.actor;
    }
    function guard(){if(scoped&&current!==binding)changed();}
    function checkStatus(status:number){
        guard();
        if(scoped&&status===401&&typeof window!=='undefined')
            window.dispatchEvent(new Event('mwb-account-rejected'));
    }
    return {headers,scoped,guard,checkStatus,reads:scoped?current.reads.signal:undefined};
}

// Reads that also need status codes, ETags or a binary body use the same
// account lifetime as JSON calls. Aborting the signal also cancels the body.
type Options=Pick<RequestInit,'credentials'|'cache'|'redirect'|'mode'|'referrerPolicy'> & {
    signal?:AbortSignal;headers?:Record<string,string>;
};
export async function accountRead(path:string,options:Options){
    if(!/^\/api\/(?:v1|umi)\//.test(path))throw Error('INVALID_LOCAL_READ');
    const account=protectRequest(path,'GET',options.headers,true);
    const signal=account.reads
        ?AbortSignal.any([account.reads,...(options.signal?[options.signal]:[])])
        :options.signal;
    const response=await fetch(path,{...options,method:'GET',mode:'same-origin',redirect:'error',credentials:'same-origin',
        headers:account.headers,signal});
    signal?.throwIfAborted();
    account.checkStatus(response.status);
    return Object.assign(response,{checkAccount:account.guard});
}

type Membership={id:string;auth_epoch:number;role:string};
export function authorizationKey(spaces:readonly Membership[]){
    return JSON.stringify(spaces.map(s=>[s.id,s.auth_epoch,s.role] as const)
      .sort(([a],[b])=>a<b?-1:a>b?1:0));
}

// Group proofs only up to dispatch. A later result must never rely on a
// request sent before that result was available.
let queued:{current:Binding;proof:Promise<void>}|undefined;
export function confirmVisibleAccess():Promise<void>{
    const current=binding;
    if(!current||current.paused)return Promise.reject(Error('ACCESS_CHANGED'));
    if(queued?.current===current)return queued.proof;
    const proof=new Promise<void>(resolve=>setTimeout(resolve,12)).then(async()=>{
        if(queued?.current===current)queued=undefined;
        if(current!==binding)changed();
        const response=await accountRead('/api/v1/workspaces',{
            headers:{'X-MWB-Local-Archive':'1'},cache:'no-store',signal:AbortSignal.timeout(9000)
        });
        if(!response.ok){
            if(response.status===403)window.dispatchEvent(new Event('mwb-account-rejected'));
            throw Error('暂时无法核对空间权限。');
        }
        const body=await response.json();
        response.checkAccount();
        try{
            if(authorizationKey(unpackSpaces(body,current.actor))!==current.access)changed();
        }catch{
            window.dispatchEvent(new Event('mwb-account-rejected'));
            changed();
        }
    });
    queued={current,proof};
    return proof;
}
