import {watchGroup,type Watch} from './umi-watch-status';

export const desks:Record<string,{name:string;short:string;pool:string;scope:string}>={
  umi:{name:'个人工作台',short:'本机',pool:'umi',scope:'本机个人服务、数据库与主接口自检'},
  work:{name:'业务协同通道',short:'协同',pool:'work',scope:'外部业务协同回执与待办摘要'},
  ops:{name:'执行核验通道',short:'核验',pool:'ops',scope:'执行核验回执与状态快照'},
  external:{name:'外部提醒通道',short:'外部',pool:'external',scope:'外部事项回传通道'},
};
export const labels={'正常运行':'正常','真实无变化':'无变化','质量下降':'下降','任务失效':'失效','待核':'待核','未连接':'未连接'};
export const tones={'正常运行':'is-ok','真实无变化':'is-ok','质量下降':'is-warn','任务失效':'is-alert','待核':'is-warn','未连接':'is-quiet'};
export const launchName=(w:Watch)=>name(w);
export const tone=(w:Watch)=>tones[watchGroup(w)];
export const name=(w:Watch)=>desks[w.id]?.name??w.label;
