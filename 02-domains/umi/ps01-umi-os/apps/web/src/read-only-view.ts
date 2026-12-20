/** An explicit TEST_ONLY startup choice; never a server authorization grant. */
export function readOnlyLaunchSetting(profile:string,approval:string|undefined,value:string|undefined):boolean{
 if(value===undefined)return false;
 if(value!=='1')throw Error('READ_ONLY_VIEW_FLAG_INVALID');
 if(profile!=='e2e'||approval!=='app48')throw Error('READ_ONLY_VIEW_TEST_PROFILE_REQUIRED');
 return true;
}
import {allowsDailyWrite,dailyWriteAction} from '../../../packages/contracts/daily-writes.mjs';
export const coreWrites=typeof import.meta.env!=='undefined'&&import.meta.env.MWB_DAILY_CORE_WRITES===true;
export const readOnlyView=typeof import.meta.env!=='undefined'&&import.meta.env.MWB_READ_ONLY_VIEW===true;
export const dailyMode=typeof import.meta.env!=='undefined'&&import.meta.env.MWB_DAILY_MODE===true;
export {dailyLaunchSetting,assertDailyModeRequest} from '../../../packages/contracts/daily-mode.ts';

/** Client-side refusal before native, fetch or offline mutation dispatch. */
export function assertReadOnlyViewRequest(enabled:boolean,url:string,method:string,body?:unknown){
 if(!enabled)return;
 if(!url.startsWith('/api/'))throw Error('READ_ONLY_VIEW_QUERY_BLOCKED');
 const parsed=new URL(url,'http://127.0.0.1'),verb=method.toUpperCase();
 if(!parsed.pathname.startsWith('/api/'))throw Error('READ_ONLY_VIEW_QUERY_BLOCKED');
 if(coreWrites&&!['GET','HEAD','OPTIONS'].includes(verb)){
  if(allowsDailyWrite(dailyWriteAction(method,url),body))return;
  throw Error('RELEASE_READ_ONLY');
 }
 if(verb==='POST'&&['/api/auth/sign-in/email','/api/auth/sign-out'].includes(parsed.pathname))return;
 if(!['GET','HEAD','OPTIONS'].includes(verb))throw Error('READ_ONLY_VIEW_WRITE_BLOCKED');
 if(['/api/v1/action-today','/api/v1/action-conflicts'].includes(parsed.pathname)
  ||parsed.pathname==='/api/v1/actions'&&parsed.searchParams.get('kind')==='EVENT_OCCURRENCE')throw Error('READ_ONLY_VIEW_QUERY_BLOCKED');
}
