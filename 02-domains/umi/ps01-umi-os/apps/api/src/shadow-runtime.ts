import type {Pool} from 'pg';
import type {Config} from '../../../packages/domain/config';

export const workerState = {beats:0,at:0,error:false};
export async function verifyIsolation(pool:Pool){
  const {rows:[role]}=await pool.query("SELECT rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid) OR EXISTS (SELECT 1 FROM pg_database WHERE datallowconn AND datname<>current_database() AND has_database_privilege(current_user,oid,'CONNECT')) unsafe FROM pg_roles r WHERE rolname=current_user");
  if(role?.unsafe!==false)throw Error('SHADOW_ROLE_DRIFT');
}
export async function verifyInstance(pool:Pool,cfg:Config,worker=false){
  await verifyIsolation(pool);
  const {rows}=await pool.query('SELECT current_database() db, current_user usr,instance_id,purpose FROM public.mwb_instance');
  const t=rows[0];
  if(rows.length!==1||t.db!=='umi_shadow'||t.usr!==(worker?'mwb_worker':'mwb_app')||
    t.instance_id!==cfg.instanceId||t.purpose!==cfg.purpose)throw Error('WRONG_INSTANCE');
}
export async function schemaReadiness(pool:Pool,role:'api'|'worker'){
  const names=role==='worker'?['app.worker_health','app.reminder_occurrences','app.local_outbox_jobs']:
    ['authn.user','authn.session','app.devices','app.sync_receipts','app.reminder_rules'];
  for(const name of names){
    const {rows:[r]}=await pool.query("SELECT to_regclass($1) IS NOT NULL present,has_table_privilege($1,'SELECT') readable",[name]);
    if(!r.present||role==='api'&&!r.readable)throw Error('SCHEMA_NOT_READY');
  }
}
