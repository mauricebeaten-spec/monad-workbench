import type {Space,User} from './shared';

type Access={user:User;spaces?:Space[]};
type Item=Record<string,unknown>;
const object=(v:unknown):v is Item=>!!v&&typeof v==='object'&&!Array.isArray(v);
const invalid=():never=>{throw Error('ACCESS_INVALID');};
const positive=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const spaceKinds=new Set(['NOTES','WORK','GOVERNANCE','STUDY']);

function profile(v:unknown):User{
    if(!object(v)||typeof v.id!=='string'||!/^[\x21-\x2b\x2d-\x7e]+$/.test(v.id)||
       typeof v.name!=='string'||typeof v.email!=='string'||typeof v.timezone!=='string'||
       typeof v.timezone_confirmed!=='boolean'||!positive(v.row_version))return invalid();
    try{new Intl.DateTimeFormat('zh-CN',{timeZone:v.timezone});}catch{return invalid();}
    return v as User;
}
function spaces(value:unknown):Space[]{
    if(!Array.isArray(value)||value.length>spaceKinds.size)return invalid();
    const ids=new Set<string>(),types=new Set<string>();
    for(const item of value){
        if(!object(item)||typeof item.id!=='string'||!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.id)||
            typeof item.name!=='string'||typeof item.type!=='string'||!spaceKinds.has(item.type)||
            item.role!=='OWNER'&&item.role!=='MEMBER'||!positive(item.auth_epoch))return invalid();
        ids.add(item.id.toLowerCase());
        types.add(item.type);
    }
    if(ids.size!==value.length||types.size!==value.length)return invalid();
    return value as Space[];
}

export function unpackIdentity(value:unknown):Access{
    if(!object(value))return invalid();
    if(value.access==='profile-spaces-v1')return {user:profile(value.profile),spaces:spaces(value.spaces)};
    if('profile' in value||'access' in value||'spaces' in value)return invalid();
    return {user:profile(value)};
}
// A daily server predating the joined read already supports principal-tagged
// exports. Use only the space listing, without writing or downloading a file.
export function unpackSpaces(value:unknown,actor:string){
    if(!object(value)||typeof value.archive_actor!=='string')return invalid();
    if(value.archive_actor!==actor)throw Error('ACCESS_CHANGED');
    return spaces(value.value);
}
export function readDeadline<T>(read:Promise<T>,ms:number):Promise<T>{
    return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('ACCESS_TIMEOUT')),ms);
        read.then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});
    });
}
export type AccessProblem='service'|'limit'|'changed'|'timeout'|'connection'|'offline'|'storage'|'access';
export function accessProblem(e:unknown):AccessProblem{
    if(object(e)&&e.status===429)return 'limit';
    if(object(e)&&(e.status===401||e.status===403))return 'access';
    if(e instanceof Error){
        if(e.message==='ACCESS_CHANGED')return 'changed';
        if(e.name==='TimeoutError'||e.message==='ACCESS_TIMEOUT')return 'timeout';
        if(e.message==='ACCESS_STORAGE')return 'storage';
        if(e instanceof TypeError)return 'connection';
    }
    return 'service';
}
