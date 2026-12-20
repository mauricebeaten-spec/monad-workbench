import {DateTime} from 'luxon';
import {AppError} from './security';
import {choice,realDate,text,zone} from './actions';
import {normalizeActionTime} from './action-time';
import {contractStates,paymentStates,receiptStates,sharingStates} from '../contracts/p03-professional';

export function decimalMoney(value:unknown):string|null {
 if(value===null||value===undefined||value==='')return null;
 if(typeof value!=='string'||! /^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,6})?$/.test(value))throw new AppError(400,'DECIMAL_STRING_REQUIRED');
 return value;
}
export function requiredText(value:unknown,code='REQUIRED_FIELD',max=10000){const result=text(value,max).trim();if(!result)throw new AppError(400,code);return result;}
export function explicitBoolean(value:unknown){if(typeof value!=='boolean')throw new AppError(400,'EXPLICIT_BOOLEAN_REQUIRED');return value;}
export function professionalDate(value:unknown){return value===undefined||value===null||value===''?null:realDate(value);}
export function professionalInstant(value:unknown){if(typeof value!=='string'||!/(?:Z|[+-]\d{2}:\d{2})$/.test(value)||!DateTime.fromISO(value,{setZone:true}).isValid)throw new AppError(400,'EXPLICIT_INSTANT_REQUIRED');return DateTime.fromISO(value,{setZone:true}).toUTC().toISO();}
export function confirmedDeadline(d:Record<string,unknown>){
 const timezone=zone(d.timezone||'Asia/Shanghai'),confirmed_date=professionalDate(d.confirmed_date),confirmed_local=d.confirmed_local?text(d.confirmed_local,40):null;
 if(Number(!!confirmed_date)+Number(!!confirmed_local)!==1)throw new AppError(400,'ONE_DEADLINE_PRECISION_REQUIRED');
 const confirmed_datetime=confirmed_local?(normalizeActionTime({kind:'DATE_TIME',local:confirmed_local,timezone}) as any).at:null;
 return {confirmed_date,confirmed_datetime,confirmed_local,timezone,source_page_or_clause:requiredText(d.source_page_or_clause,'LEGAL_SOURCE_REQUIRED'),trigger_condition:requiredText(d.trigger_condition,'LEGAL_TRIGGER_REQUIRED'),calculation_method:requiredText(d.calculation_method,'LEGAL_METHOD_REQUIRED'),confirmation_note:requiredText(d.confirmation_note,'CONFIRMATION_NOTE_REQUIRED')};
}
export function contractTransition(old:string,next:unknown,confirmation:unknown){
 const state=choice(next,contractStates,'DRAFT');
 const graph:Record<string,string[]>={DRAFT:['UNDER_REVIEW','VOID'],UNDER_REVIEW:['DRAFT','PENDING_SIGNATURE','VOID'],PENDING_SIGNATURE:['UNDER_REVIEW','SIGNED','VOID'],SIGNED:['SUPERSEDED','VOID'],SUPERSEDED:['VOID'],VOID:[]};
 if(!graph[old]?.includes(state))throw new AppError(409,'INVALID_CONTRACT_TRANSITION');
 if((old==='SIGNED'||state==='SIGNED')&&confirmation!==true)throw new AppError(400,'EXPLICIT_SIGNED_CONFIRMATION_REQUIRED');return state;
}
export function financeTransition(kind:string,old:string,next:unknown){
 const general=['OPEN','IN_PROGRESS','SUBMITTED','DONE','CANCELLED'] as const;
 const state=choice(next,kind==='PAYMENT'?paymentStates:kind==='RECEIPT'?receiptStates:general,kind==='PAYMENT'?'REQUEST_PREPARED':kind==='RECEIPT'?'EXPECTED':'OPEN');
 const graph:Record<string,string[]>=kind==='PAYMENT'?{REQUEST_PREPARED:['SUBMITTED_FOR_APPROVAL','CANCELLED'],SUBMITTED_FOR_APPROVAL:['APPROVED','REJECTED','CANCELLED'],APPROVED:['BANK_PAID','CANCELLED'],BANK_PAID:['COUNTERPARTY_CONFIRMED'],COUNTERPARTY_CONFIRMED:[],REJECTED:['REQUEST_PREPARED','CANCELLED'],CANCELLED:[]}:kind==='RECEIPT'?{EXPECTED:['RECEIVED','CANCELLED'],RECEIVED:['CONFIRMED_RECONCILED'],CONFIRMED_RECONCILED:[],CANCELLED:[]}:{OPEN:['IN_PROGRESS','SUBMITTED','DONE','CANCELLED'],IN_PROGRESS:['SUBMITTED','DONE','CANCELLED'],SUBMITTED:['IN_PROGRESS','DONE','CANCELLED'],DONE:[],CANCELLED:[]};
 if(!graph[old]?.includes(state))throw new AppError(409,'INVALID_FINANCE_TRANSITION');return state;
}
export function sharingTransition(old:string,next:unknown){const state=choice(next,sharingStates,'INTERNAL'),graph:Record<string,string[]>={INTERNAL:['APPROVED_FOR_SHARING'],APPROVED_FOR_SHARING:['SHARED','REVOKED'],SHARED:['REVOKED'],REVOKED:['APPROVED_FOR_SHARING']};if(!graph[old]?.includes(state))throw new AppError(409,'INVALID_SHARING_TRANSITION');return state;}
export function bossGroup(state:string){return state==='INBOX'?'待明确':state==='WAITING'?'等待':state==='SUBMITTED'?'已提交待反馈':state==='DONE'?'已完成':state==='CANCELLED'?'已取消':'推进中';}
export function bossReportGroup(state:string,needsDecision:boolean){const result=[state==='DONE'?'已完成':state==='WAITING'?'阻塞/等待':state==='CANCELLED'?'已取消':'推进中'];if(needsDecision&&!['DONE','CANCELLED'].includes(state))result.push('需要老板决策');return result;}
