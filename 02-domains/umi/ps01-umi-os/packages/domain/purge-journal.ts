import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,readdirSync,openSync,writeSync,fsyncSync,closeSync,existsSync} from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import type {Config} from './config';
export type JournalEvent={kind:'INTENT'|'RESULT';operation:string;record:string;space:string;actor:string;status?:string};
export type Entry=JournalEvent&{seq:number;previous:string;hash:string};
export type JournalHead={id:string;seq:number;hash:string};
export interface JournalAccess{
 read():{head:JournalHead;entries:Entry[];compact?:boolean}|Promise<{head:JournalHead;entries:Entry[];compact?:boolean}>;
 append(event:JournalEvent):number|Promise<number>;
 readonly compact?:boolean;
 appendCompact?(event:JournalEvent):Promise<void>;
}
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
export function journalEntry(event:JournalEvent,head:JournalHead){
 const payload={...event,seq:head.seq+1,previous:head.hash};return {...payload,hash:digest(JSON.stringify(payload))};
}
export function validateJournal(genesis:string,witnesses:string[],events:string[]){
 let head=JSON.parse(genesis) as JournalHead;
 for(const witness of witnesses){const next=JSON.parse(witness);if(next.seq!==head.seq+1||next.id!==head.id)throw Error();head=next;}
 const entries:Entry[]=events.map(s=>JSON.parse(s));let previous='GENESIS';
 for(const [i,e] of entries.entries()){const {hash,...payload}=e;if(e.seq!==i+1||e.previous!==previous||hash!==digest(JSON.stringify(payload)))throw Error();previous=hash;}
 if(head.seq!==entries.length||head.hash!==previous||!/^[a-f0-9-]{36}$/.test(head.id))throw Error();
 return {head,entries};
}
export class PurgeJournal{
 readonly directory:string;
 private appendHead:{id:string;seq:number;hash:string}|null=null;
 constructor(cfg:Pick<Config,'instanceId'>,root='.local/purge-journal'){this.directory=path.resolve(root,cfg.instanceId);}
 initialize(){
  if(existsSync(this.directory))throw new Error('PURGE_JOURNAL_ALREADY_EXISTS');
  mkdirSync(this.directory,{recursive:true});const id=randomUUID();
  this.durable('events.jsonl','',true);this.durable('head.json',JSON.stringify({id,seq:0,hash:'GENESIS'}),true);
  return id;
 }
 private durable(name:string,value:string,exclusive=false){const f=openSync(path.join(this.directory,name),exclusive?'wx':'w',0o600);try{writeSync(f,value);fsyncSync(f);}finally{closeSync(f);}}
 read(){
  try{
   const genesis=readFileSync(path.join(this.directory,'head.json'),'utf8'),witnesses:string[]=[];
   if(existsSync(path.join(this.directory,'heads')))for(const file of readdirSync(path.join(this.directory,'heads')).filter(n=>/^\d{12}\.json$/.test(n)).sort())witnesses.push(readFileSync(path.join(this.directory,'heads',file),'utf8'));
   const raw=readFileSync(path.join(this.directory,'events.jsonl'),'utf8');if(raw&&!raw.endsWith('\n'))throw new Error();
   const {head,entries}=validateJournal(genesis,witnesses,raw?raw.trimEnd().split('\n'):[]);
   this.appendHead=head;return {head,entries};
  }catch{throw new Error('PURGE_JOURNAL_MISSING_OR_STALE');}
 }
 append(event:JournalEvent){
  // Caller holds the DB journal lock and calls read/guard after acquiring it.
  // Within that lock only this writer advances the validated head.
  const head=this.appendHead??this.read().head,entry=journalEntry(event,head);
  const f=openSync(path.join(this.directory,'events.jsonl'),'a',0o600);try{writeSync(f,JSON.stringify(entry)+'\n');fsyncSync(f);}finally{closeSync(f);}
  // Immutable witness files avoid Windows replacement/antivirus sharing races.
  // A missing witness after a crash is detectable and fails closed.
  mkdirSync(path.join(this.directory,'heads'),{recursive:true});
  this.durable('heads/'+String(entry.seq).padStart(12,'0')+'.json',JSON.stringify({id:head.id,seq:entry.seq,hash:entry.hash}),true);
  this.appendHead={id:head.id,seq:entry.seq,hash:entry.hash};
  return entry.seq;
 }
}
export function unresolved(entries:Entry[]){
 // JSON tuples preserve both string boundaries, including embedded delimiters.
 const key=(e:Entry)=>JSON.stringify([e.operation,e.record]);
 const results=new Set(entries.filter(e=>e.kind==='RESULT').map(key));
 return entries.filter(e=>e.kind==='INTENT'&&!results.has(key(e)));
}
export async function reconcileCommittedJournal(pool:pg.Pool,journal:JournalAccess){
 const c=await pool.connect();try{
  await c.query("SELECT pg_advisory_lock(hashtextextended('mwb-purge-journal',0))");
  const snapshot=await journal.read(),anchor=(await c.query('SELECT * FROM public.mwb_purge_anchor WHERE singleton')).rows[0];
  if(!anchor||anchor.journal_id!==snapshot.head.id||anchor.journal_seq>snapshot.head.seq)throw new Error('PURGE_JOURNAL_ANCHOR_MISMATCH');
  for(const e of unresolved(snapshot.entries)){
   await c.query('BEGIN');await c.query("SELECT set_config('mwb.actor',$1,true)",[e.actor]);
   const r=await c.query('SELECT status FROM app.purge_results WHERE preview_id=$1 AND record_id=$2',[e.operation,e.record]);await c.query('COMMIT');
   if(!r.rowCount)throw new Error('UNRESOLVED_INTENT_REQUIRES_LIVE_DATABASE_PROOF');
   const seq=await journal.append({kind:'RESULT',operation:e.operation,record:e.record,space:e.space,actor:e.actor,status:r.rows[0].status});await c.query('UPDATE public.mwb_purge_anchor SET journal_seq=$1',[seq]);
  }
 }finally{try{await c.query('ROLLBACK');await c.query("SELECT pg_advisory_unlock(hashtextextended('mwb-purge-journal',0))");}finally{c.release();}}
}
// Called before listening. A restored database with old content is never opened.
export async function purgeStartupGuard(pool:pg.Pool,journal:JournalAccess){
 const {head,entries,compact}=await journal.read();
 const anchor=(await pool.query('SELECT * FROM public.mwb_purge_anchor WHERE singleton')).rows[0];
 if(!anchor||anchor.journal_id!==head.id||anchor.journal_seq>head.seq)throw new Error('PURGE_JOURNAL_ANCHOR_MISMATCH');
 if(unresolved(entries).length)throw new Error('PURGE_JOURNAL_PENDING');
 if(compact){
  const proof=await pool.query('SELECT app.purge_compact_history_verified() ok');
  if(proof.rows[0]?.ok!==true)throw new Error('PURGE_RESTORE_REPLAY_REQUIRED');
 }
 const deleted=entries.filter(e=>e.kind==='RESULT'&&e.status==='DELETED');
 for(let offset=0;offset<deleted.length;offset+=256){
  // Recheck every historical fact through the original predicate on each call.
  // Batching only reduces round trips; NULL still fails closed, not ignored.
  const batch=deleted.slice(offset,offset+256);
  const ok=await pool.query('SELECT bool_and(coalesce(app.purge_restore_applied(item.record_id,item.operation_id),false)) ok FROM unnest($1::uuid[],$2::uuid[]) AS item(record_id,operation_id)',[batch.map(e=>e.record),batch.map(e=>e.operation)]);
  if(ok.rows[0]?.ok!==true)throw new Error('PURGE_RESTORE_REPLAY_REQUIRED');
 }
}
