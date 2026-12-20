import {coreWrites} from './read-only-view';
import {useEffect,useRef,useState} from 'react';
import {api,Modal,message,type Space,type User} from './shared';
import {DataManagement,LocalBackup,PermissionSettings} from './on-demand';
import './data-management.css';
import {dataManagementEnabled} from './management-availability';
import type {PermissionGroup} from './permission-settings';
import './permission-settings.css';
import './local-backup.css';
export function Settings({pendingCapture,user,spaces,close,saved,logout,permissionsChanged}:{pendingCapture:boolean;user:User;spaces:Space[];close:()=>void;saved:(user:User)=>void;logout:()=>Promise<void>;permissionsChanged:(action:'joined'|'left')=>Promise<void>}){
 const [group,setGroup]=useState('个人资料与时区'),[name,setName]=useState(user.name),[timezone,setTimezone]=useState(user.timezone),[version,setVersion]=useState(user.row_version);
 const [error,setError]=useState(''),[success,setSuccess]=useState(''),[busy,setBusy]=useState(false),[leave,setLeave]=useState(false);
 const baseline=useRef(JSON.stringify({name:user.name,timezone:user.timezone})),operation=useRef({signature:'',key:''});
 const permissions:PermissionGroup[]=spaces.some(s=>s.role==='OWNER')?['空间共享','成员设备','权限审计']:['空间共享'];
 const dirty=JSON.stringify({name,timezone})!==baseline.current;
 const closeSafe=()=>{if(busy)return;if(dirty)setLeave(true);else close();};
 useEffect(()=>{if(!dirty)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[dirty]);
 const [discard,setDiscard]=useState(false);
 async function signOut(confirmed=false){
   if(busy)return;
   if(dirty){setLeave(true);return;}
   if(pendingCapture&&!confirmed){setDiscard(true);return;}
   setDiscard(false);
   setBusy(true);setError('');
   try{await logout();}
   catch(e){setError(message(e));}
   finally{setBusy(false);}
 }
 async function saveProfile(){if(busy)return;setBusy(true);setSuccess('');setError('');const payload={name,timezone,base_version:version},signature=JSON.stringify(payload);if(operation.current.signature!==signature)operation.current={signature,key:crypto.randomUUID()};try{const value=await api('/api/v1/me','PATCH',payload,operation.current.key,16000);
   if(!value||value.name!==name||value.timezone!==timezone||value.timezone_confirmed!==true||value.row_version!==version+1)
     throw Error('保存结果待核对，请先保留输入，重新打开工作台后核实。');
   setVersion(value.row_version);baseline.current=JSON.stringify({name,timezone});setSuccess(coreWrites?'个人设置已保存。':'个人资料与时区已保存到本机数据库。');saved({...user,...value});}catch(e){setError(message(e));}finally{setBusy(false);}}
 return <><Modal title="账户与设置" close={closeSafe}>{<div className="settings-groups permission-groups" aria-label="设置分组">{['个人资料与时区','空间与权限',...(coreWrites?['本地数据备份']:[...permissions,...(dataManagementEnabled()?['数据管理']:[])])].map(t=><button key={t} disabled={busy} className={group===t?'selected':''} aria-pressed={group===t} onClick={()=>{setGroup(t);setError('');setSuccess('');}}>{t}</button>)}</div>}<div className="settings-content">
 {group==='数据管理'&&dataManagementEnabled()&&<DataManagement spaces={spaces} actor={user.id}/>}
 {group==='个人资料与时区'&&<><p className="account-email">{user.email==='owner@umi.test'?'本机所有者':user.email}</p><form onSubmit={e=>{e.preventDefault();void saveProfile();}}><label>显示名称<input name="name" disabled={busy} required maxLength={80} value={name} onChange={e=>{setSuccess('');setError('');setName(e.target.value);}}/></label><label>时区<select aria-label="时区" disabled={busy} value={timezone} onChange={e=>{setSuccess('');setError('');setTimezone(e.target.value);}}>{['Asia/Shanghai','UTC','America/New_York','Europe/London'].map(z=><option key={z}>{z}</option>)}</select></label><p>{user.timezone_confirmed?'时区已确认。':'请确认你的实际时区。'}</p><div className="setting-actions"><button type="submit" className="primary" disabled={busy}>{busy?'保存中…':'保存个人设置'}</button><button type="button" className="secondary" onClick={closeSafe}>取消</button></div></form><button className="text-button" disabled={busy} onClick={()=>void signOut()}>退出登录</button><p className="small muted">账户恢复入口仍在登录页；恢复会撤销旧会话。</p></>}
 {group==='空间与权限'&&<><h3>我能访问的工作空间</h3>{spaces.map(s=><div className="settings-space" key={s.id}><span>{s.name}</span><span>{s.role==='OWNER'?'所有者':'成员'}</span></div>)}{!spaces.length&&<p>尚无可访问的空间。</p>}<p className="permission-help">私人笔记仅创建者可读；显式空间共享供当前及以后加入的有效成员阅读。编辑权限仍属于创建者。</p></>}
 {coreWrites&&group==='本地数据备份'&&<LocalBackup key={user.id} user={user}/>}
 {permissions.includes(group as PermissionGroup)&&<PermissionSettings section={group as PermissionGroup} spaces={spaces} actor={user.id} timezone={user.timezone} profileDirty={dirty} setBusy={setBusy} changed={permissionsChanged}/>}
 {success&&!busy&&!dirty&&!error&&<p role="status" className="save-success">{success}</p>}{error&&<p role="alert" className="error">{error}</p>}
 </div></Modal>
 {discard&&<Modal title="退出前核对速记" close={()=>setDiscard(false)}><div className="leave-options">
  <p>本窗口有未完成的速记。退出后会清除原文和待核对的回执，已提交的请求不会撤销。</p>
  <button type="button" className="primary" data-autofocus onClick={()=>setDiscard(false)}>留在当前账户</button>
  <button type="button" className="text-button danger" onClick={()=>void signOut(true)}>清除本窗口速记并退出</button>
 </div></Modal>}
 {leave&&<Modal title="个人设置尚未保存" close={()=>setLeave(false)}><div className="leave-options"><p>显示名称或时区的修改还未保存。</p><button className="primary" onClick={()=>setLeave(false)}>继续编辑设置</button><button className="secondary" onClick={close}>放弃设置修改并关闭</button></div></Modal>}
 </>;
}
