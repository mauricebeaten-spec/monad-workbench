import {useLayoutEffect,useRef} from 'react';
import {deskLoader} from './desk-loader';

const {deferred,retain,useCode,Progress}=deskLoader(()=>import('./desk-sections'));
export {retain as retainSections,useCode as useSections,Progress as SectionsProgress};

export const WeeklyReview=deferred('本周复盘',m=>m.WeeklyReview);
export const Knowledge=deferred('知识与学习',m=>m.Knowledge);
export const KnowledgeContext=deferred('知识导航',m=>m.KnowledgeContext);
export const LearningBacklinks=deferred('学习关联',m=>m.LearningBacklinks);
export const DeletedTaskSources=deferred('任务来源',m=>m.DeletedTaskSources);
export const NoteKnowledgeConversion=deferred('备忘转知识',m=>m.NoteKnowledgeConversion);
export const PersonalPanel=deferred('个人记录',m=>m.PersonalPanel);
export const PracticePanel=deferred('个人实践',m=>m.PracticePanel);
export const RoutingPanel=deferred('模型设置',m=>m.RoutingPanel);
export const UsagePanel=deferred('用量监工',m=>m.UsagePanel);
export const PersonaBrief=deferred('简报',m=>m.PersonaBrief);
export const ContinuityPanel=deferred('应急账本',m=>m.ContinuityPanel);
export const VaultPanel=deferred('本机笔记库',m=>m.VaultPanel);
export const LocalBackup=deferred('本地数据备份',m=>m.LocalBackup);
export const PermissionSettings=deferred('权限设置',m=>m.PermissionSettings);
export const DataManagement=deferred('数据管理',m=>m.DataManagement);
export const CapturePreview=deferred('发送前核对',m=>m.CapturePreview);

// The shell supplies this pane so the command menu can keep its current
// selection while the document tools load with the other secondary views.
export function Finder(props:React.ComponentProps<typeof import('./desk-sections').FinderView>){
    const sections=useCode(true);
    const escape=useRef<HTMLButtonElement>(null);
    useLayoutEffect(()=>{
        if(document.activeElement===document.body||document.activeElement===document.documentElement){
            escape.current?.focus({preventScroll:true});
        }
    },[sections]);
    if(typeof sections==='object')return <sections.FinderView {...props}/>;
    return <div className="cmd-opening">
        <button type="button" ref={escape} onClick={props.back}>返回结果</button>
        <Progress label="文档快读" phase={sections}/>
    </div>;
}
