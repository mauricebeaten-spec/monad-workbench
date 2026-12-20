import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {DateTime} from 'luxon';
import {noteTitle} from '../../../packages/contracts/task-state';
import {makeDraft, preferredKnowledgeSpace, writeBody} from './learning-model';
import {ApiError, Modal, message, rawApi, type Note, type Space} from './shared';
import {tabFor, type KnowledgeTarget} from './workbench-search-types';

type Kind = 'LEARNING'|'EXPERIMENT'|'MEETING';
type Fields = {space:string; title:string; text:string; hypothesis:string; method:string; outcome:string; goal:string; participants:string; date:string};
type Props = {note:Note; spaces:Space[]; actor:string; timezone?:string; userName?:string; scope?:string; disabled?:boolean; onOpen:(target:KnowledgeTarget)=>void};
type Operation = {kind:Kind; space:string; key:string; url:string; body:Record<string,unknown>};
const labels:Record<Kind,string>={LEARNING:'课程学习笔记',EXPERIMENT:'实验记录',MEETING:'会议纪要'};

function initialFields({note,spaces,timezone,userName,scope}:Props,kind:Kind):Fields{
    const title=noteTitle(note.title).trim(), text=note.content.trim()?note.content:title;
    const parts={hypothesis:[] as string[], method:[] as string[], outcome:[] as string[], goal:[] as string[], participants:[] as string[]};
    const keys:Record<string,keyof typeof parts>={假设:'hypothesis',方法:'method',步骤:'method',结果:'outcome',目标:'goal',参会人:'participants',参与人:'participants',参与者:'participants'};
    let current:keyof typeof parts|undefined;
    for(const line of text.split(/\r\n|\r|\n/u)){
        const match=/^\s*(?:[-*#>]\s*)*(?:实验|会议)?(假设|方法|步骤|结果|目标|参会人|参与人|参与者)\s*[：:]\s*(.*)$/u.exec(line);
        if(match){current=keys[match[1]];parts[current].push(match[2]);}
        else if(current)parts[current].push(line);
    }
    const destination=kind==='LEARNING'?scope:spaces.find(s=>s.type===(kind==='EXPERIMENT'?'NOTES':'WORK'))?.id??scope;
    return {space:preferredKnowledgeSpace(spaces,tabFor(kind),destination),title,text,
        hypothesis:parts.hypothesis.join('\n').trim()||title,method:parts.method.join('\n').trim()||text,
        outcome:parts.outcome.join('\n').trim(),goal:parts.goal.join('\n').trim()||title,
        participants:parts.participants.join('\n').trim()||userName||'',
        date:DateTime.now().setZone(timezone||'Asia/Shanghai').toISODate()||''};
}
function prepare(kind:Kind,fields:Fields,timezone:string):Operation{
    const key=crypto.randomUUID(), space=fields.space, title=fields.title.trim();
    if(!title||Array.from(title).length>240)throw Error('标题需填写 1 至 240 个字。');
    if(kind==='MEETING'){
        const participants=[...new Set(fields.participants.split(/[,，、;；\n]/u).map(p=>p.trim()).filter(Boolean))];
        if(!fields.goal.trim()||Array.from(fields.goal).length>10000)throw Error('请填写 1 至 10000 个字的会议目标。');
        if(participants.length>50||participants.some(p=>Array.from(p).length>160))throw Error('参与者最多 50 位，每个名字最多 160 个字。');
        if(DateTime.fromISO(fields.date,{zone:timezone}).toISODate()!==fields.date)throw Error('请选择有效的会议日期。');
        return {kind,space,key,url:'/api/v1/notes',body:{id:crypto.randomUUID(),workspace_id:space,title,markdown:fields.text,
            sensitivity:'S2',visibility:'OWNER_ONLY',source_refs:[],meeting:{goal:fields.goal.trim(),participants,project_id:null,
                time:{kind:'DATE_ONLY',date:fields.date,tzid:timezone}}}};
    }
    const course=kind==='LEARNING', draft=makeDraft(course?'newLearning':'newExperiment',undefined,true);
    if(course&&(!fields.text.trim()||Array.from(fields.text).length>10000))throw Error('请将课程正文整理为 1 至 10000 个字。');
    if(!course&&(Array.from(fields.hypothesis).length>4000||Array.from(fields.method).length>10000||Array.from(fields.outcome).length>10000))
        throw Error('实验假设最多 4000 个字，方法与结果各最多 10000 个字。');
    const values={...draft.values,title,text:fields.text,hypothesis:fields.hypothesis,method:fields.method,outcome:fields.outcome,
        basis:fields.outcome.trim()?'ESTIMATED' as const:'NOT_MEASURED' as const};
    return {kind,space,key,url:course?'/api/v1/learning-items':'/api/v1/experiments',body:writeBody({...draft,values},space)};
}
export function NoteKnowledgeConversion(props:Props){
    const {note,spaces,actor,timezone='Asia/Shanghai',onOpen,disabled}=props;
    const [opened,setOpened]=useState(false),[kind,setKind]=useState<Kind>('LEARNING'),[fields,setFields]=useState<Fields>(()=>initialFields(props,'LEARNING'));
    const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[retry,setRetry]=useState(false);
    const [saved,setSaved]=useState<KnowledgeTarget|null>(null);
    const destinationButton=useRef<HTMLButtonElement>(null);
    useEffect(()=>{
        if(!saved||opened)return;
        // The shared dialog first returns focus to its trigger when it unmounts.
        const frame=requestAnimationFrame(()=>destinationButton.current?.focus({preventScroll:true}));
        return ()=>cancelAnimationFrame(frame);
    },[saved,opened]);
    const operation=useRef<Operation|null>(null),flight=useRef(false),sequence=useRef(0);
    useLayoutEffect(()=>{
        setOpened(false);setSaved(null);setNotice('');setRetry(false);setBusy(false);operation.current=null;
        return ()=>{sequence.current++;};
    },[actor,note.id,note.row_version]);
    function choose(next:Kind){
        setKind(next);setFields(initialFields(props,next));setNotice('');setSaved(null);setRetry(false);operation.current=null;
    }
    function edit(key:keyof Fields,value:string){setFields(old=>({...old,[key]:value}));setNotice('');}
    function field(label:string,key:keyof Fields,max:number,rows?:number,required=false){
        return <label>{label}{rows?<textarea aria-label={label} rows={rows} value={fields[key]} required={required} maxLength={max} onChange={e=>edit(key,e.target.value)}/>:
            <input aria-label={label} type="text" value={fields[key]} required={required} maxLength={max} onChange={e=>edit(key,e.target.value)}/>}</label>;
    }
    const eligible=note.record_kind==='NOTE'&&note.created_by===actor&&note.sensitivity!=='S3'&&spaces.some(s=>s.id===note.workspace_id);
    async function submit(){
        if(flight.current||disabled||!eligible||saved||!spaces.some(s=>s.id===fields.space))return;
        const ticket=sequence.current;
        const active=()=>ticket===sequence.current;
        flight.current=true;setBusy(true);setNotice('');
        let sent=false;
        try{
            const op=operation.current??prepare(kind,fields,timezone);
            const [user,source]=await Promise.all([
                rawApi<{id:string}>('/api/v1/me'),
                rawApi<Note>('/api/v1/workspaces/'+note.workspace_id+'/records/'+note.id),
            ]);
            if(!active())return;
            if(user.id!==actor||source.id!==note.id||source.workspace_id!==note.workspace_id||source.created_by!==actor||
                source.sensitivity==='S3'||source.row_version!==note.row_version)throw Error('原笔记或访问权限已变化，请重新打开核对。');
            operation.current=op;sent=true;
            const receipt=await rawApi<{id:string;workspace_id:string;row_version:number}>(op.url,'POST',op.body,op.key,{'X-MWB-Expected-Actor':actor});
            if(!active())return;
            if(!receipt.id||receipt.workspace_id!==op.space||!Number.isSafeInteger(receipt.row_version)||
                (op.kind==='MEETING'&&receipt.id!==op.body.id))throw Error('本次保存回执尚待核实。');
            setSaved({surface:'knowledge',workspace_id:op.space,kind:op.kind,id:receipt.id});
            setRetry(false);operation.current=null;setOpened(false);
        }catch(error){
            if(!active())return;
            const uncertain=!!operation.current && (retry||sent&&(!(error instanceof ApiError)||error.status>=500||[408,425,429].includes(error.status)));
            if(!uncertain)operation.current=null;
            setRetry(uncertain);setNotice(uncertain?'保存结果待核实，可重试原操作。':message(error));
        }finally{flight.current=false;if(active())setBusy(false);}
    }
    function start(){if(!retry)choose('LEARNING');setOpened(true);}
    return <><button type="button" className="secondary" disabled={disabled||!eligible} onClick={start}
        title={note.sensitivity==='S3'?'知识记录支持 S2 敏感度。':disabled?'请先保存笔记修改。':undefined}>沉淀到知识库</button>
        {saved&&!opened&&<span className="muted"><span role="status">已保存到「{spaces.find(s=>s.id===saved.workspace_id)?.name}」</span>
            <button ref={destinationButton} type="button" className="text-button" onClick={()=>onOpen(saved)}>打开知识条目</button></span>}
        {opened&&createPortal(<Modal title="沉淀到知识库" close={()=>{if(!flight.current)setOpened(false);}}>
                <form className="note-knowledge-form" autoComplete="off" onKeyDown={e=>e.stopPropagation()}
                    onSubmit={e=>{e.preventDefault();e.stopPropagation();void submit();}}>
                    <fieldset disabled={busy||retry}><label>知识类型<select aria-label="知识类型" value={kind} onChange={e=>choose(e.target.value as Kind)}>
                        {Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
                        <label>目标空间<select aria-label="目标空间" value={fields.space} required onChange={e=>edit('space',e.target.value)}>
                            {spaces.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
                        {field(kind==='LEARNING'?'学习标题':kind==='EXPERIMENT'?'实验标题':'会议标题','title',240,undefined,true)}
                        {kind==='LEARNING'&&field('内容正文','text',10000,4,true)}
                        {kind==='EXPERIMENT'&&<>{field('实验假设','hypothesis',4000,2,true)}{field('实验方法','method',10000,3,true)}
                            {field('实验结果','outcome',10000,3)}</>}
                        {kind==='MEETING'&&<>{field('会议目标','goal',10000,2,true)}{field('参与者','participants',8100)}
                            <label>会议日期<input aria-label="会议日期" type="date" required value={fields.date} onChange={e=>edit('date',e.target.value)}/></label>
                            {field('会议正文','text',200000,4)}</>}
                    </fieldset>{notice&&<p role="alert">{notice}</p>}
                    <button type="submit" className="primary" disabled={busy||disabled||!fields.space}>{busy?'保存中…':retry?'重试原操作':'保存到知识库'}</button>
                </form>
        </Modal>,document.querySelector('.app-shell')??document.body)}</>;
}
