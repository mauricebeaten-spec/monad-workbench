import {isPinnedNote,noteTitle} from '../../../packages/contracts/task-state';
import type {LifecycleNote} from './note-list';
import {instant,isNote} from './notebook-pages';

// Only a generated title may be shortened. A supplied title has no second copy.
export function explicitTitle(title:string,pin:boolean){
 const text=noteTitle(title);
 const next=(pin?'📌 ':'')+text;
 if(!text.trim()||isPinnedNote(text)||/[\uD800-\uDFFF]/u.test(text))throw Error('请核对标题开头的图钉或未完成的字符，原文未改动。');
 if(next.length>240)throw Error(pin?'标题过长，置顶需为标记留出 3 位。请先缩短标题，原文未改动。':'标题过长，请先缩短标题，原文未改动。');
 return next;
}
export function saveReceipt(value:unknown,prior:Pick<LifecycleNote,'id'|'row_version'>|undefined,
 actor:string,space:string,title:string,content:string,visibility:string){
 return isNote(value)&&value.trashed_at==null&&value.workspace_id===space&&value.created_by===actor&&
   (!prior||prior.id===value.id)&&value.row_version===(prior?.row_version??0)+1&&
   value.title===title&&value.content===content&&value.visibility===visibility;
}
export function lifeReceipt(value:unknown,prior:LifecycleNote,restore:boolean){
 return isNote(prior)&&isNote(value)&&value.id===prior.id&&value.workspace_id===prior.workspace_id&&
   value.created_by===prior.created_by&&value.row_version===prior.row_version+1&&
   value.title===prior.title&&value.content===prior.content&&
   (restore?instant(prior.trashed_at)&&value.trashed_at===null&&value.visibility==='OWNER_ONLY':
    prior.trashed_at==null&&instant(value.trashed_at)&&value.visibility===prior.visibility);
}
