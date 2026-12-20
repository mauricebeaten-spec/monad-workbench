// In-memory edits belong to one grant and one selected scope. Nothing from
// this object is serialised or copied to the quick capture input.
export type HandoffDraft={version:number;text:string;task:boolean;day?:string;zone?:string};
export type PreviewDraft={date:string;space:string;title:string;time:string};
const blank=()=>({
 previewDraft:null as PreviewDraft|null,previewError:'',working:'',
 handoffs:new Map<string,HandoffDraft>(),splits:new Map<string,string>()
});
type State=ReturnType<typeof blank>;

export class TodayEdits {
 private snapshot=blank();
 private retired=false;
 private listeners=new Set<()=>void>();
 constructor(private notify:()=>void){}
 get=()=>this.snapshot;
 listen=(listener:()=>void)=>{this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};};
 dirty(){
  const {previewDraft,working,handoffs,splits}=this.snapshot;
  if(working||previewDraft?.title||previewDraft?.time)return true;
  for(const d of handoffs.values())if(d.text||d.task)return true;
  for(const t of splits.values())if(t)return true;
  return false;
 }
 update(part:Partial<State>){
  if(this.retired)return;
  this.snapshot={...this.snapshot,...part};
  this.notify();
  this.listeners.forEach(fn=>fn());
 }
 handoff(id:string,next?:HandoffDraft){
  const handoffs=new Map(this.snapshot.handoffs);
  if(next)handoffs.set(id,next);else handoffs.delete(id);
  this.update({handoffs});
 }
 split(id:string,title?:string){
  const splits=new Map(this.snapshot.splits);
  if(title!==undefined)splits.set(id,title);else splits.delete(id);
  this.update({splits});
 }
 retire(){this.retired=true;this.snapshot=blank();this.listeners.clear();}
}

type PendingWrite={key:string;day:string;zone:string;active:boolean;confirmed:boolean;slot:string;scopes:Set<string>};
export class OtherDay extends Error {
 constructor(readonly day:string,readonly zone:string,readonly key:string){
  super('上次提交日期为 '+day+'（'+zone+'）。请先核对原任务。');
 }
}
export class CheckBoard extends Error {}

// Only the digest, dates and in-memory retry token are shared across scopes.
// A receipt in a second scope must not unpin another scope's unresolved key.
export class TodayWrites {
 private index=new Map<string,PendingWrite>();
 private retired=false;
 retire(){this.retired=true;this.index.clear();}
 // Releasing a cancelled editor never retires a sibling's pending retry.
 // An unknown result retains its token so entering the same text is still safe.
 release(scope:string,slot:string){
   for(const [id,op] of this.index){
    if(op.slot!==slot)continue;
    op.scopes.delete(scope);
    if(op.confirmed&&!op.active&&!op.scopes.size)this.index.delete(id);
   }
 }
 async run(signature:string,scope:string,day:string,zone:string,send:(key:string)=>Promise<void>,retryKey?:string,slot=''){
   const existing=this.index.get(signature);
   if(this.retired||retryKey&&existing?.key!==retryKey)throw new CheckBoard('上次请求已结束，请核对原任务。');
   const op=existing??{key:crypto.randomUUID(),day,zone,active:false,confirmed:false,slot,scopes:new Set<string>()};
   this.index.set(signature,op);
   op.scopes.add(scope);
   if(op.active)throw new CheckBoard('另一个视图正在保存相同内容，请稍后核对。');
   if(op.day!==day||op.zone!==zone)throw new OtherDay(op.day,op.zone,op.key);
   op.active=true;
   try{
     await send(op.key);
     op.confirmed=true;
     op.scopes.delete(scope);
     if(!op.scopes.size)this.index.delete(signature);
   }finally{op.active=false;}
 }
}
