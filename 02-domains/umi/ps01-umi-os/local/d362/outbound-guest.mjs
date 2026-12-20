import {setWechatDelegate} from '../../packages/domain/local-network.ts';
import {attachDesktop} from '../../packages/domain/desktop-completion.ts';
import {createCompletionChannel} from './outbound-listener.mjs';

export async function startOutbound(respond){
  const host=createCompletionChannel(respond);
  const detach=attachDesktop((entry,payload,signal)=>host.call('completion',entry,payload,signal));
  try{
    setWechatDelegate((channel,secret,message)=>host.call('wechat',null,{channel,secret,message}));
    delete process.env.QWEN_BASE_URL;
    delete process.env.QWEN_API_KEY;
    Object.assign(process.env,{AI_PROVIDER:'qwen',QWEN_MODEL:'qwen3.8-flash',MONAD_D362_BRIDGE:'1'});
    return {receive:host.receive,close(){detach();host.close();}};
  }catch(error){
    detach();host.close();throw error;
  }
}
