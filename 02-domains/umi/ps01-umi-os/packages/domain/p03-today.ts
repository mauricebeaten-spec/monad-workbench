import type pg from 'pg';
import {professionalToday} from './p03-professional';
import {requireSpace} from './records';
export async function p03Today(c:pg.PoolClient,space?:string){
 if(space)await requireSpace(c,space);
 const professional=await professionalToday(c,space);
 const risks=[...professional.legal_confirmed.map(r=>({id:r.id,kind:'CONFIRMED_LEGAL',title:r.title,message:'已确认法律期限接近或已到期',action_id:r.id})),...professional.finance.filter(r=>r.data.verification_status==='DISPUTED'||r.data.workflow_status==='BANK_PAID'&&r.data.verification_status!=='VERIFIED').map(r=>({id:r.id,kind:'FINANCE_CHECK',title:r.title,message:'财务状态或金额需要人工核对；不代表已完成收付款',action_id:r.id}))];
 return {...professional,risks};
}
