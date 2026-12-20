import {useMemo} from 'react';
import {triageText} from '../../../local/d362/triage-text.mjs';
import {CaptureConfirm} from './capture-confirm';

type Props={date:string;paused:boolean;text:string;scope:string;close:()=>void;confirm:(displayed:string)=>void};
const labels=/(\[(?:联系方式已隐去|工作事项|治理事项|学习课程|随记)\])/gu;

export function CapturePreview({text,scope,close,confirm,paused,date}:Props){
 const visible=useMemo(()=>{
  try{return triageText(text).text;}
  catch{return null;}
 },[text]);
 if(!visible)return <CaptureConfirm privacy title="请先修改这段文字" close={close} secondary="返回修改">
   <p>本机检查未通过，没有发给模型。原文还在输入框里。</p>
   <p>请检查客户姓名、联系方式、报价和内部编号。企业明细请留在业务台。</p>
 </CaptureConfirm>;
 const pieces=visible.split(labels);
 return <CaptureConfirm privacy title="发给 OpenAI 或 Gemini？" close={close} secondary="返回修改"
   paused={paused} description="BASE-01 会发送处理后的正文、日期和随机编号。请确认没有遗漏的敏感信息。"
   submit="发送并分拣" confirm={()=>confirm(visible)}>
   <div className="cap-preview-label">
    <span>发送前预览 · <time dateTime={date}>{date.replaceAll('-','/')}</time></span>
    {pieces.length>1&&<span className="cap-preview-summary">已替换 {(pieces.length-1)/2} 处</span>}
   </div>
   <p className="cap-sample" role="region" aria-label="待发送正文" tabIndex={0} dir="auto">{pieces.map((part,i)=>i%2?<mark key={i}>{part}</mark>:part)}</p>
   <p className="cap-preview-local"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
     <rect x="2.8" y="6.6" width="10.4" height="7.6" rx="1.6"/><path d="M5 6.6V4.8a3 3 0 0 1 6 0v1.8M8 9.2v2.3"/>
   </svg><span>本机归类 · {scope}，核对结果后再保存</span></p>
 </CaptureConfirm>;
}
