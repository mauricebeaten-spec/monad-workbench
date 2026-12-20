import fs from 'node:fs';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {archivePath,folders} from '../c06/vault.mjs';

const role='umi_personal_app', owner='umi_personal_owner', database='umi_personal';
const sql=fs.readFileSync(new URL('./schema.sql',import.meta.url),'utf8');
const kinds=new Set(['contact','capture','mirror','dialogue','decision','reconciled','preference','observation']);
export {folders};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function problem(code,status=400){return Object.assign(new Error(code),{statusCode:status,code});}

// Only called after the local launcher verified its private PG17 data directory and instance identity.
const localPorts=new Set([15459,15460,15461,15462,15463,15464,15465,15466,55459,55460]);
export async function provisionPersonal(admin,credential,port) {
  if(!/^[a-f0-9]{64}$/.test(credential)||!localPorts.has(port))throw Error('C03_LOCAL_CONFIG');
  await admin('postgres',async c=>{
    const {rows:[{sid}]}=await c.query('SELECT system_identifier::text sid FROM pg_control_system()');
    const tag='umi-c03-local-'+sid;
    const roles=await c.query(`SELECT rolname,rolcanlogin,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,rolinherit,
      shobj_description(oid,'pg_authid') marker FROM pg_roles WHERE rolname=ANY($1::text[])`,[[role,owner]]);
    const existing=await c.query('SELECT pg_get_userbyid(datdba) AS owner,datallowconn,shobj_description(oid,\'pg_database\') AS marker FROM pg_database WHERE datname=$1',[database]);
    if(roles.rows.some(r=>r.marker!==tag||r.rolcanlogin!==(r.rolname===role)||r.rolsuper||r.rolcreatedb||r.rolcreaterole||r.rolreplication||r.rolbypassrls||r.rolinherit) ||
       existing.rows.some(r=>r.owner!==owner||roles.rowCount!==2||r.marker!==tag&&(r.marker!==null||r.datallowconn)))throw Error('C03_FOREIGN_DATABASE');
    if(roles.rowCount===0){
      await c.query('BEGIN');
      try{
        await c.query('CREATE ROLE umi_personal_owner NOLOGIN NOINHERIT');
        await c.query("CREATE ROLE umi_personal_app LOGIN NOINHERIT PASSWORD '"+credential+"'");
        await c.query("COMMENT ON ROLE umi_personal_owner IS '"+tag+"'");
        await c.query("COMMENT ON ROLE umi_personal_app IS '"+tag+"'");
        await c.query('COMMIT');
      }catch(e){await c.query('ROLLBACK');throw e;}
    }else if(roles.rowCount!==2)throw Error('C03_INCOMPLETE_ROLE');
    if(!existing.rowCount)await c.query('CREATE DATABASE umi_personal OWNER umi_personal_owner ALLOW_CONNECTIONS false');
    if(!existing.rows[0]?.datallowconn){
      await c.query('BEGIN');
      try{
        await c.query('REVOKE ALL ON DATABASE umi_personal FROM PUBLIC');
        await c.query('GRANT CONNECT ON DATABASE umi_personal TO umi_personal_app');
        await c.query("COMMENT ON DATABASE umi_personal IS '"+tag+"'");
        await c.query('ALTER DATABASE umi_personal ALLOW_CONNECTIONS true');
        await c.query('COMMIT');
      }catch(e){await c.query('ROLLBACK');throw e;}
    }
  });
  await admin(database,async c=>{await c.query(sql);});
  return 'postgresql://'+role+':'+credential+'@127.0.0.1:'+port+'/'+database;
}

export async function openPersonal(url,inboxUrl) {
  const addr=new URL(url),inbox=new URL(inboxUrl);
  if(addr.protocol!=='postgresql:'||addr.username!==role||addr.hostname!=='127.0.0.1'||addr.port!==inbox.port||addr.pathname!=='/'+database||!addr.password||addr.search||addr.hash)throw Error('C03_DATABASE_CONFIG');
  const pool=new pg.Pool({connectionString:url,max:3,connectionTimeoutMillis:3500,statement_timeout:8000});
  pool.on('error',()=>console.error('C03_PERSONAL_CONNECTION'));
  try{
    const {rows:[r]}=await pool.query(`SELECT current_database()=$1 AND current_user=$2 AND current_setting('server_version_num')::int/10000=17
      AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit)
      AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid)
      AND NOT EXISTS(SELECT FROM pg_database WHERE datallowconn AND datname<>current_database() AND has_database_privilege(current_user,oid,'CONNECT'))
      AND NOT has_database_privilege(current_user,current_database(),'CREATE,TEMPORARY')
      AND NOT has_table_privilege('umi_personal.records','DELETE,TRUNCATE') AND NOT has_column_privilege('umi_personal.records','owner_id','UPDATE')
      AND NOT has_table_privilege('umi_personal.exports','UPDATE,DELETE,TRUNCATE') AND row_security_active('umi_personal.records')
      AND row_security_active('umi_personal.exports') AS ok FROM pg_roles r WHERE rolname=current_user`,[database,role]);
    if(!r?.ok)throw Error('C03_PERSONAL_ROLE');
    return pool;
  }catch(e){await pool.end();throw e;}
}

const columns='id,version,created_at AS "createdAt",updated_at AS "updatedAt",value';
export async function transaction(pool,ownerId,store,extra,work) {
  const c=await pool.connect(),archives=new Map();
  const bound=(kind,id)=>{if(!kinds.has(kind)||id!==undefined&&!uuid.test(id))throw problem('INPUT');};
  try{
    await c.query('BEGIN');
    await c.query("SELECT set_config('umi.owner_id',$1,true),pg_advisory_xact_lock(hashtextextended($1,603))",[ownerId]);
    const ctx={...extra,uuid:randomUUID,
      async list(kind){bound(kind);return (await c.query('SELECT '+columns+' FROM umi_personal.records WHERE owner_id=$1 AND kind=$2 ORDER BY created_at,id',[ownerId,kind])).rows;},
      async get(kind,id){bound(kind,id);return (await c.query('SELECT '+columns+' FROM umi_personal.records WHERE owner_id=$1 AND kind=$2 AND id=$3',[ownerId,kind,id])).rows[0]??null;},
      async put(kind,id,value,{version=0}={}){
        bound(kind,id);
        if(!Number.isSafeInteger(version)||version<0||!value||Array.isArray(value)||typeof value!=='object')throw problem('INPUT');
        const args=[ownerId,kind,id,JSON.stringify(value)];
        const q=version===0?
          'INSERT INTO umi_personal.records(owner_id,kind,id,value,version) VALUES($1,$2,$3,$4,1) ON CONFLICT DO NOTHING':
          'UPDATE umi_personal.records SET value=$4,version=version+1,updated_at=clock_timestamp() WHERE owner_id=$1 AND kind=$2 AND id=$3 AND version=$5';
        if(version)args.push(version);
        const saved=await c.query(q+' RETURNING '+columns,args);
        if(!saved.rowCount)throw problem('VERSION_CONFLICT',409);
        return saved.rows[0];
      },
      async archive(folder,name,body){
        if(!Object.hasOwn(folders,folder)||!/^([A-Za-z0-9_-]{1,150})\.md$/.test(name)||typeof body!=='string'||!body.startsWith('---\n'))throw problem('INPUT');
        const params=[ownerId,folder,name,body];
        await c.query('INSERT INTO umi_personal.exports(owner_id,folder,name,body) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',params);
        const row=await c.query('SELECT body FROM umi_personal.exports WHERE owner_id=$1 AND folder=$2 AND name=$3',params.slice(0,3));
        if(row.rows[0]?.body!==body)throw problem('VAULT_CONFLICT',409);
        const file=archivePath(folder,name);
        archives.set(file,{folder,name,body});
        return file;
      }};
    const result=await work(ctx);
    await c.query('COMMIT');
    for(const {folder,name,body} of archives.values())store.archive(folder,name,body);
    return result;
  }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
