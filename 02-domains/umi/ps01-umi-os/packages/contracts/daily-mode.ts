/** Bounded desktop trial policy; never grants SQL, storage or production authority. */
import {dailyWriteAction,allowsDailyWrite} from './daily-writes.mjs';
export function dailyLaunchSetting(profile:string,approval:string|undefined,value:string|undefined,readOnly:string|undefined):boolean{
 if(value===undefined)return false;
 if(value!=='1')throw Error('DAILY_MODE_FLAG_INVALID');
 if(profile!=='e2e'||approval!=='app48')throw Error('DAILY_MODE_TEST_PROFILE_REQUIRED');
 if(readOnly!==undefined)throw Error('DAILY_MODE_READONLY_CONFLICT');
 return true;
}
export function assertDailyModeInstance(enabled:boolean,c:{databaseUrl:string;host:string;port:number;webPort:number}){
 if(!enabled)return;
 const u=new URL(c.databaseUrl);
 if(u.hostname!=='127.0.0.1'||u.port!=='55455'||u.pathname!=='/mwb_e2e'||u.search||u.hash||c.host!=='127.0.0.1'||c.port!==4348||c.webPort!==60443)throw Error('DAILY_MODE_EXISTING_INSTANCE_REQUIRED');
}
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const postPaths=[new RegExp(`^/api/v1/devices/${uuid}/(?:status|reminders/(?:reconcile|receipt))$`,'i'),new RegExp(`^/api/v1/reminders/${uuid}/(?:ack|complete)$`,'i'),new RegExp(`^/api/v1/workspaces/${uuid}/records(?:/${uuid}/open)?$`,'i')];
const patchPaths=[new RegExp(`^/api/v1/reminders/${uuid}$`,'i'),new RegExp(`^/api/v1/workspaces/${uuid}/records/${uuid}$`,'i')];
export function assertDailyModeRoute(enabled:boolean,url:string,method:string,_legacyUpgrade=false,coreWrites=false){
 if(!enabled)return;
 if(!url.startsWith('/api/'))throw Error('DAILY_MODE_QUERY_BLOCKED');
 const u=new URL(url,'http://127.0.0.1'),p=u.pathname,verb=method.toUpperCase();
 if(!p.startsWith('/api/'))throw Error('DAILY_MODE_QUERY_BLOCKED');
 if(['GET','HEAD','OPTIONS'].includes(verb)){
  if(['/api/v1/action-today','/api/v1/action-conflicts'].includes(p)||p==='/api/v1/actions'&&u.searchParams.get('kind')==='EVENT_OCCURRENCE')throw Error('DAILY_MODE_QUERY_BLOCKED');
  return;
 }
 if(coreWrites){
  if(dailyWriteAction(method,url))return;
  throw Error('RELEASE_READ_ONLY');
 }
 if(verb==='POST'&&(['/api/auth/sign-in/email','/api/auth/sign-out','/api/v1/devices','/api/v1/reminders','/api/v1/sync/snapshots','/api/v1/sync/snapshots-batch','/api/v1/sync/pull-batch','/api/v1/sync/push'].includes(p)||postPaths.some(x=>x.test(p))))return;
 if(verb==='PATCH'&&patchPaths.some(x=>x.test(p)))return;
 throw Error('DAILY_MODE_WRITE_BLOCKED');
}
export function assertDailyModePayload(enabled:boolean,url:string,method:string,body:unknown,coreWrites=false){
 if(enabled&&coreWrites&&!['GET','HEAD','OPTIONS'].includes(method)){
  if(!allowsDailyWrite(dailyWriteAction(method,url),body))throw Error('RELEASE_READ_ONLY');
  return;
 }
 if(!enabled||method.toUpperCase()!=='POST'||new URL(url,'http://127.0.0.1').pathname!=='/api/v1/sync/push')return;
 const operations=body&&typeof body==='object'&&!Array.isArray(body)?(body as Record<string,unknown>).operations:undefined;
 if(!Array.isArray(operations)||operations.length<1||operations.length>50||operations.some(op=>!op||typeof op!=='object'||!['NOTE','CAPTURE'].includes(op.entity_type)||!['CREATE','UPDATE'].includes(op.operation_type)))throw Error('DAILY_MODE_SYNC_SCOPE_BLOCKED');
}
export function assertDailyModeRequest(enabled:boolean,url:string,method:string,body?:unknown,personalUpgradeEnabled=false){assertDailyModeRoute(enabled,url,method,personalUpgradeEnabled);assertDailyModePayload(enabled,url,method,body);}
