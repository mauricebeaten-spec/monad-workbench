// Private guest-to-host pipe. Never bind an extra socket or persist a bearer.
import {randomUUID} from 'node:crypto';

export function createCompletionChannel(respond){
  const pending=new Map();
  let closed=false;

  function call(kind,entry,payload,signal){
    if(closed)throw Error('BRIDGE_CLOSED');
    signal?.throwIfAborted();
    if(pending.size>=8)throw Error('BRIDGE_BUSY');
    const outboundId=randomUUID(),request=Promise.withResolvers();
    function remove(){
      if(!pending.delete(outboundId))return false;
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      return true;
    }
    function cancel(reason){
      if(!remove())return;
      // Best effort before dispatch. An action already handed off cannot be recalled.
      try{respond({outboundId,kind:'cancel'});}catch{}
      request.reject(Error(reason));
    }
    const abort=()=>cancel('BRIDGE_ABORTED');
    const timer=setTimeout(()=>cancel('BRIDGE_TIMEOUT'),130000);
    pending.set(outboundId,{cancel,deliver(message){
      if(!remove())return;
      const {data}=message;
      if(Object.hasOwn(message,'error')||!data||typeof data!=='object'||
         (kind==='wechat'?data.sent!==true:!Array.isArray(data.choices)||data.choices.length!==1)){
        request.reject(Error('BRIDGE_UNAVAILABLE'));
      }else request.resolve(data);
    }});
    signal?.addEventListener('abort',abort,{once:true});
    try{respond({outboundId,kind,entry,payload});}
    catch{
      // Synchronous failure must not reach the caller's onSend callback.
      remove();
      void request.promise.catch(()=>{});
      throw Error('BRIDGE_UNAVAILABLE');
    }
    return request.promise;
  }
  return {
    call,
    receive(message){pending.get(message?.outboundId)?.deliver(message);},
    close(){
      closed=true;
      for(const {cancel} of pending.values())cancel('BRIDGE_CLOSED');
    }
  };
}
