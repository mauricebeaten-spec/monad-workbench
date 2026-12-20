import {deliveredTask,signature} from './delivery.mjs';
import {receipt} from '../silent-watchdog/fleet.mjs';

// Source-side adapter. Only a successful source-side check reaches the transport.
// The source retains its private UUID → approval-object mapping and authorization.
export async function publish({origin,source,kind,raw,key,stamp=String(Date.now())}) {
  const target=new URL(origin);
  if(origin!==target.origin || target.protocol!=='https:'&&!(target.protocol==='http:'&&target.hostname==='127.0.0.1'))throw Error('INVALID_ORIGIN');
  if(kind==='tasks')deliveredTask(raw,source);
  else if(kind==='runs')receipt(raw);
  else throw Error('INVALID_DELIVERY');
  const bytes=Buffer.from(raw);
  const signed=signature(key,source,kind,stamp,bytes);
  const response=await fetch(new URL('/api/umi/incoming/'+source+'/'+kind,target),
    {method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),credentials:'omit',
      headers:{'Content-Type':'application/json','X-Umi-At':stamp,'X-Umi-Signature':signed},body:bytes});
  if(!response.ok || (await response.json()).accepted!==true)throw Error('UMI_DELIVERY_'+response.status);
}
if(import.meta.main){
  try{
    const parts=[];let size=0;
    for await(const part of process.stdin){size+=part.length;if(size>8192)throw Error('SIZE');parts.push(part);}
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts));
    await publish({origin:process.env.UMI_ORIGIN,source:process.argv[2],kind:process.argv[3],raw,key:process.env.UMI_PUBLISHER_KEY});
    console.log('已签收');
  }catch{console.error('未签收，请在来源工作台核对数据与接入配置。');process.exitCode=1;}
}
