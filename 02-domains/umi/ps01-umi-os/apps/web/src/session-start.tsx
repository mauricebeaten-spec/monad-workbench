import {useEffect,useRef,useState} from 'react';
import type {AccessProblem} from './session-access';
import './session-start.css';

const messages:Record<AccessProblem|'ticket',readonly [string,string]>={
    service:['工作台还没准备好','请稍候再试。你也可以查看本机启动脚本的输出状态。'],
    limit:['请稍后再连接','本机服务正在处理较多请求。等一分钟再试。'],
    changed:['账户已经切换','两次读取的账户不同，已停止打开。请确认当前使用的账户，再重新核对。'],
    timeout:['等待响应超时','未能及时读到账户和空间。请确认本机工作台服务已就绪。'],
    connection:['未能连上工作台','请确认本机工作台已启动。服务就绪后，可以在这里重新连接。'],
    offline:['本机连接暂时中断','工作台服务暂时不可用。请先检查本机服务状态，再重新连接。'],
    storage:['无法读取本机缓存','请检查浏览器的站点存储权限。保留已有缓存，恢复访问后再试。'],
    access:['暂时无法核对权限','当前账户的访问权限可能已变化。请核对本机账户，再重新连接。'],
    ticket:['请重新打开工作台','本次入口凭据未能确认登录状态。请通过本机启动脚本重新打开「Monad Workbench」。']
};

export function SessionStart({problem,retry}:{problem?:AccessProblem|'ticket';retry?:()=>void}){
    const [slow,setSlow]=useState(false);
    const title=useRef<HTMLHeadingElement>(null);
    useEffect(()=>{
        if(problem){title.current?.focus({preventScroll:true});return;}
        const clock=setTimeout(()=>setSlow(true),14000);
        return ()=>clearTimeout(clock);
    },[problem]);
    const ready=problem||slow;
    const [heading,description]=problem?messages[problem]:slow?
        ['还在等待本机响应','如果长时间停留在这里，可以重新打开页面。']:
        ['正在打开工作台','正在核对账户和可用空间。'];
    return <main className="mwb-entry" aria-labelledby="mwb-entry-title" data-waiting={!ready||undefined}>
        <section>
            <div className="mwb-entry-brand" lang="en"><b aria-hidden="true">m.</b>Monad Workbench</div>
            <div role={ready?'alert':'status'} aria-atomic="true">
                <h1 id="mwb-entry-title" ref={title} tabIndex={-1}>{heading}</h1>
                <p>{description}</p>
            </div>
            {problem&&retry?<button type="button" onClick={retry}>
                {problem==='changed'||problem==='access'?'重新核对':'重新连接'}
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3 10h14m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </button>:!problem&&slow?<button type="button" onClick={()=>location.reload()}>重新打开页面</button>:null}
            {!ready&&<div className="mwb-entry-line" aria-hidden="true"/>}
        </section>
    </main>;
}
