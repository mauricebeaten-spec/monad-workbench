import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash,randomUUID} from 'node:crypto';
import type pg from 'pg';
import {admittedJournalCall,readOnlyJournalSnapshot,requirePgAdmission,rollbackIfCertain,withPgAdmission} from './pg-admission';
import {journalEntry,validateJournal,type JournalAccess,type JournalEvent,type JournalHead} from './purge-journal';

const sessions=new AsyncLocalStorage<pg.PoolClient>();
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');

// One admitted real connection retains the P01 session lock. Logical borrowers
// preserve its original separate transactions; no second capacity mechanism.
export async function withRecoverySession<T>(pool:pg.Pool,fn:(pool:pg.Pool)=>Promise<T>):Promise<T>{
 return withPgAdmission(async()=>{
  if(sessions.getStore())throw Error('RECOVERY_SESSION_NESTED');
  const actual=await pool.connect(),lease=requirePgAdmission();
  let busy=false,transactionOwner:object|undefined,closed=false;
  const borrowers=new Set<object>();
  const facade={} as pg.Pool;
  facade.connect=(async()=>{
   lease.assertWritable();if(closed)throw Error('RECOVERY_SESSION_CLOSED');
   const token={},c={} as pg.PoolClient;borrowers.add(token);
   c.query=(async(...args:any[])=>{
    lease.assertWritable();
    if(closed||!borrowers.has(token)||busy||(transactionOwner&&transactionOwner!==token))throw Error('RECOVERY_SESSION_CONCURRENCY');
    busy=true;
    const text=typeof args[0]==='string'?args[0]:args[0]?.text;
    const control=typeof text==='string'?text.trim().toUpperCase():'';
    try{
     if(control==='BEGIN'){if(transactionOwner)throw Error('RECOVERY_NESTED_TRANSACTION');transactionOwner=token;return await actual.query('BEGIN');}
     if(control==='ROLLBACK'&&!transactionOwner)return {command:'IDLE_CLEANUP',rows:[],rowCount:0};
     if(control==='COMMIT'||control==='ROLLBACK'){
      if(transactionOwner!==token)throw Error('RECOVERY_TRANSACTION_OWNER');
      try{return await actual.query(control);}finally{transactionOwner=undefined;}
     }
     if(transactionOwner)return await (actual.query as any)(...args);
     // Previously autocommit P01 lock/anchor statements now have explicit,
     // individually admitted transactions without changing their ordering.
     try{await actual.query('BEGIN');const r=await (actual.query as any)(...args);await actual.query('COMMIT');return r;}
     catch(e){await rollbackIfCertain(actual);throw e;}
    }finally{busy=false;}
   }) as any;
   c.release=(()=>{if(transactionOwner===token||busy)lease.fence('RECOVERY_SESSION_UNCONFIRMED');borrowers.delete(token);}) as any;
   return c;
  }) as any;
  facade.query=(async(...args:any[])=>{const c=await facade.connect();try{return await (c.query as any)(...args);}finally{c.release();}}) as any;
  try{return await sessions.run(actual,()=>fn(facade));}
  finally{closed=true;if(transactionOwner||busy||borrowers.size)lease.fence('RECOVERY_SESSION_UNCONFIRMED');actual.release(true);}
 });
}

export class ProtectedPurgeJournal implements JournalAccess{
 private head:JournalHead|undefined;
 private compactActive=false;
 private readonly prefix:string;
 get compact(){return this.compactActive;}
 constructor(readonly instance:string){
  if(instance!=='f7fa9e7e-2b73-464a-981e-985c6aa4c3ed')throw Error('JOURNAL_INSTANCE_REFUSED');
  this.prefix='p01-'+instance.replaceAll('-','');
 }
 private call(mode:string,input:Record<string,string>={}){
  const c=sessions.getStore();if(!c)throw Error('JOURNAL_SESSION_REQUIRED');
  return admittedJournalCall(c,{mode,instance:this.instance,...input});
 }
 async initialize(){
  // Only explicit provisioning calls this, never startup error recovery.
  const head={id:randomUUID(),seq:0,hash:'GENESIS'};
  await this.call('journal-init',{genesis:JSON.stringify(head)});return head.id;
 }
 async read(){return this.snapshot(await this.call('journal-load') as Record<string,string>);}
 async readOnly(){return this.snapshot(await readOnlyJournalSnapshot(this.instance));}
 private snapshot(files:Record<string,string>){
  try{
   const {['compact-v1']:marker,...legacy}=files;
   if(marker!==undefined&&marker!=='1')throw Error();
   const genesis=legacy[this.prefix+'.genesis'];if(!genesis||Object.keys(legacy).length%2!==1)throw Error();
   const count=(Object.keys(legacy).length-1)/2,events:string[]=[],heads:string[]=[];
   for(let n=1;n<=count;n++){const stem=this.prefix+'-'+String(n).padStart(12,'0');events.push(legacy[stem+'.event']);heads.push(legacy[stem+'.head']);}
   const snapshot=validateJournal(genesis,heads,events);
   this.head=snapshot.head;this.compactActive=marker==='1';return {...snapshot,compact:this.compactActive};
  }catch{throw Error('PURGE_JOURNAL_MISSING_OR_STALE');}
 }
 async append(event:JournalEvent){
  // Refresh under the same lease; native compare-and-publish also checks head.
  const {head}=await this.read(),entry=journalEntry(event,head),next={id:head.id,seq:entry.seq,hash:entry.hash};
  const result=await this.call('journal-append',{expected:hash(JSON.stringify(head)),entry:JSON.stringify(entry),witness:JSON.stringify(next)});
  if(process.platform==='linux'&&(result as {seq?:number})?.seq!==next.seq)throw Error('JOURNAL_APPEND_READBACK');
  this.head=next;return entry.seq;
 }
 async appendCompact(event:JournalEvent){
  if(!this.compactActive)throw Error('JOURNAL_COMPACT_MARKER');
  const {kind,operation,record,status}=event;
  const result=await this.call('journal-compact-append',{kind,operation,record,...(status?{status}:{})}) as {pair?:number};
  if(!Number.isInteger(result?.pair))throw Error('JOURNAL_COMPACT_READBACK');
 }
}
