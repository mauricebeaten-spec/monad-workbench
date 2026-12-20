// Private child process lifetime only. No payloads retained in the replay window.
const valid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function createOutboundRouter({enabled,allowSender,dispatch,answer}){
  const active=new Map(),recent=new Set();
  let closed=false;
  function remember(id){
    recent.add(id);
    if(recent.size>2048)recent.delete(recent.values().next().value);
  }
  function reply(id,body){
    try{answer({outboundId:id,...body});}catch{} // Ended pipe, no retries.
  }
  function accept({outboundId:id,kind,entry,payload}){
    if(typeof id!=='string'||!valid.test(id))return;
    if(kind==='cancel'){
      const task=active.get(id);
      if(task)task.cancelled=true;
      remember(id);
      return;
    }
    if(active.has(id)||recent.has(id))return;
    if(closed||!enabled(kind)||active.size>=8||!['wechat','completion'].includes(kind)){
      remember(id);
      reply(id,{error:'OUTBOUND_DISABLED'});
      return;
    }
    const task={cancelled:false};
    active.set(id,task);
    const current=()=>!closed&&!task.cancelled&&active.get(id)===task&&enabled(kind);
    return (async()=>{
      try{
        if(kind==='wechat'&&!(await allowSender()))throw Error('SENDER_NOT_ACTIVE');
        if(!current())throw Error('OUTBOUND_DISABLED');
        const data=await dispatch(kind,entry,payload,current);
        if(!current())throw Error('OUTBOUND_DISABLED');
        reply(id,{data});
      }catch{
        reply(id,{error:'OUTBOUND_FAILED'});
      }finally{
        // Retain the slot even after a cancel until upstream work actually ends.
        remember(id);
        active.delete(id);
      }
    })();
  }
  return {accept,close(){closed=true;}};
}
