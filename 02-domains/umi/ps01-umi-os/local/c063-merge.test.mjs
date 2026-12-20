import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {randomBytes,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {legacyTables,digest,parseLegacyJSON} from './d362/legacy-contract.mjs';
import {mergeLegacy,lookupLegacy} from './d362/legacy-merge.mjs';

const base=path.resolve(import.meta.dirname,'..');
const monad=path.resolve(import.meta.dirname,'../../../..');
const bin=process.env.C063_TEST_PGBIN??path.join(monad,'06-runtime/cache/umi/pgsql/bin');
const exe=name=>path.join(bin,name+(process.platform==='win32'?'.exe':''));
const require=createRequire(import.meta.url);

test('PG17 preserves full history and projections across an idempotent owner-mapped merge', async t=>{
  const cache=path.join(monad,'06-runtime/cache');
  const root=await fs.mkdtemp(path.join(cache,'umi-c063-merge-'));
  const data=path.join(root,'pgdata'), objects=path.join(root,'objects');
  const user='umi_c063_fixture', password=randomBytes(32).toString('hex');
  const listener=net.createServer(); await new Promise(ok=>listener.listen(0,'127.0.0.1',ok));
  const port=listener.address().port; await new Promise(ok=>listener.close(ok));
  const pgEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
  Object.assign(pgEnv,{PGPASSWORD:password,PGHOST:'127.0.0.1',PGPORT:String(port),PGUSER:user,PGDATABASE:'postgres'});
  const run=(name,args)=>execFileSync(exe(name),args,{cwd:root,env:pgEnv,windowsHide:true,stdio:name==='pg_ctl'?'ignore':['ignore','pipe','pipe'],timeout:60000});
  const pg=require(require.resolve('pg',{paths:[base,path.join(cache,'umi-foundation')]}));
  await fs.mkdir(objects); const pwfile=path.join(root,'once');
  await fs.writeFile(pwfile,password+'\n',{mode:0o600,flag:'wx'});
  try { run('initdb',['-D',data,'-U',user,'-E','UTF8','--locale=C','--auth=scram-sha-256','--pwfile='+pwfile]); }
  finally { await fs.unlink(pwfile); }
  await fs.appendFile(path.join(data,'postgresql.conf'),"\nlisten_addresses='127.0.0.1'\nshared_buffers='16MB'\nport="+port+'\n');
  run('pg_ctl',['-D',data,'-l',path.join(root,'fixture.log'),'-w','start']);
  const db=new pg.Client({host:'127.0.0.1',port,user,password,database:'postgres'});
  t.after(async()=>{try{await db.end();}finally{run('pg_ctl',['-D',data,'-m','fast','-w','stop']);}});
  await db.connect();
  await db.query('CREATE ROLE mwb_migrator; CREATE ROLE mwb_app; CREATE ROLE mwb_worker; GRANT CREATE ON DATABASE postgres TO mwb_migrator; GRANT CREATE ON SCHEMA public TO mwb_migrator');
  await db.query('BEGIN');
  await db.query('SET LOCAL ROLE mwb_migrator');
  await db.query('CREATE TABLE public.mwb_migrations(name text PRIMARY KEY,sha256 text NOT NULL, applied_at timestamptz DEFAULT now())');
  const migrations=path.join(base,'db/migrations');
  for(const f of (await fs.readdir(migrations)).filter(s=>/^\d{3}_.+\.sql$/.test(s)).sort()){
    const bytes=await fs.readFile(path.join(migrations,f));
    await db.query(/^065_/.test(f)?'RESET ROLE':'SET LOCAL ROLE mwb_migrator');
    await db.query(bytes.toString());
    await db.query('INSERT INTO public.mwb_migrations(name,sha256) VALUES ($1,$2)',[f,digest(bytes)]);
  }
  await db.query('COMMIT');
  const owner=randomUUID(), remote=randomUUID(), space=randomUUID(), foreign=randomUUID(), id=randomUUID(), event=randomUUID(), upload=randomUUID(), doc=randomUUID();
  await db.query('INSERT INTO authn."user"(id,name,email) VALUES($1,$2,$3)',[owner,'Fixture','owner@fixture.invalid']);
  await db.query("INSERT INTO app.workspaces(id,type,name,owner_id) VALUES ($1,'NOTES','Local',$2)",[space,owner]);
  await db.query("INSERT INTO app.memberships(workspace_id,user_id,role) VALUES ($1,$2,'OWNER')",[space,owner]);
  await db.query("INSERT INTO app.workspace_counters(workspace_id,next_seq) VALUES ($1,9007199254740995)",[space]);
  const ts='2026-04-01T12:00:00+00:00';
  // Derive complete SQL row shapes/defaults in the actual schema via a rolled-back fixture transaction.
  await db.query('BEGIN');
  await db.query("SELECT set_config('mwb.actor',$1,true)",[owner]);
  await db.query("INSERT INTO authn.preferences(user_id) VALUES ($1)",[owner]);
  await db.query("INSERT INTO app.records(id,workspace_id,created_by,title,content,record_kind) VALUES ($1,$2,$3,'Task fixture','Body fixture','TASK')",[id,space,owner]);
  await db.query("INSERT INTO app.tasks(id,workspace_id,reminder_at) VALUES ($1,$2,'2027-01-01T12:00:00Z')",[id,space]);
  await db.query("INSERT INTO app.deadlines(id,workspace_id,task_id,due_kind,due_date,due_timezone) VALUES ($1,$2,$3,'DATE_ONLY','2026-05-02','UTC')",[randomUUID(),space,id]);
  await db.query("INSERT INTO app.record_versions(workspace_id,record_id,row_version,title,content,actor) VALUES ($1,$2,1,'Task fixture','Body fixture',$3)",[space,id,owner]);
  await db.query("INSERT INTO app.change_log(workspace_id,seq,record_id,row_version,visibility) VALUES ($1,1,$2,1,'OWNER_ONLY')",[space,id]);
  await db.query("INSERT INTO app.outbox(id,workspace_id,record_id,event,row_version) VALUES ($1,$2,$3,'SAVED',1)",[event,space,id]);
  const pdf=Buffer.from('%PDF-fixture'), sha=digest(pdf);
  await db.query('INSERT INTO app.document_files(id,workspace_id,owner_id,latest) VALUES($1,$2,$3,1)',[doc,space,owner]);
  await db.query("INSERT INTO app.document_uploads(id,workspace_id,owner_id,document_id,base_version,init_key,request_hash,filename,mime,size_bytes,sha256,sensitivity,source_label,completed) VALUES ($1,$2,$3,$4,0,$5,'fixture','sample.pdf','application/pdf',$6,$7,'S1','sample',true)",[upload,space,owner,doc,randomUUID(),pdf.length,sha]);
  const extracted='{"status":"NO_TEXT_LAYER","page_basis":"PDF_PHYSICAL","fragments":[],"fixture":9007199254740999,"decimal":12345.0000000000000001}';
  await db.query("INSERT INTO app.document_versions(id,workspace_id,document_id,owner_id,version_no,extracted) VALUES($1,$2,$3,$4,1,$5)",[upload,space,doc,owner,extracted]);
  const tables={};
  for (const table of legacyTables) {
    const {rows}=await db.query('SELECT to_jsonb(r)::text AS row FROM '+table+' r');
    tables[table]=rows.map(x=>parseLegacyJSON(x.row.replaceAll(owner,remote).replaceAll(space,foreign)));
  }
  await db.query('ROLLBACK');
  tables['app.workspaces'][0].name='Remote';
  tables['app.workspace_counters'][0].next_seq=1;
  const bundle={sourceMode:'local_daily_backup',sourceTimestamp:ts,coverage:'personal_spaces',ownerId:remote,tables,objects:[{name:upload,sha256:sha,dataBase64:pdf.toString('base64')}]};
  let snapshots=0;
  const snapshot=async()=>{
    const dump=path.join(root,'pre-'+(++snapshots)+'.dump');
    run('pg_dump',['--no-password','-Fc','-f',dump]);
    run('pg_restore',['-f',os.devNull,dump]);
    return {sha256:digest(await fs.readFile(dump))};
  };
  const options={db,targetOwner:owner,objectRoot:objects,snapshot};
  const one=await mergeLegacy(options,bundle);
  assert(one.written>0); assert.equal(one.objectsInserted,1);
  assert.equal(one.tables['app.records'].inserted,1);
  const two=await mergeLegacy(options,bundle); assert.equal(two.written,0); assert.deepEqual(two.before,two.after);
  assert.deepEqual(two.verified['app.workspace_counters'].expected,two.verified['app.workspace_counters'].local);
  assert.deepEqual(two.mappedCounters,[{source:'1',expectedLocal:'9007199254740996',observedLocal:'9007199254740996'}]);
  assert(!JSON.stringify(two).includes('Body fixture'));
  assert.equal((await lookupLegacy(db,{q:'Body fixture'},owner)).total,1);
  assert.equal((await lookupLegacy(db,{id},owner)).details['app.deadlines'].length,1);
  assert.equal((await db.query('SELECT next_seq FROM app.workspace_counters')).rows[0].next_seq,'9007199254740996');
  const precise=await db.query("SELECT jsonb_typeof(extracted->'fixture') AS type,extracted->>'fixture' AS n,extracted->>'decimal' AS d FROM app.document_versions");
  assert.deepEqual(precise.rows[0],{type:'number',n:'9007199254740999',d:'12345.0000000000000001'});
  assert.equal((await db.query('SELECT count(*) FROM app.local_outbox_jobs WHERE consumed_at IS NULL')).rows[0].count,'0');
  assert.equal((await db.query('SELECT id FROM app.reminder_rules')).rows[0].id,tables['app.reminder_rules'][0].id);
  assert.equal((await db.query('SELECT count(*) FROM app.document_search_passages')).rows[0].count,'2');
  assert.equal(digest(await fs.readFile(path.join(objects,upload))),sha);
  const expanded=parseLegacyJSON(JSON.stringify(bundle));expanded.coverage='all_spaces';
  const added={...expanded.tables['app.workspaces'][0],type:'STUDY',id:randomUUID()};
  expanded.tables['app.workspaces'].push(added);
  expanded.tables['app.memberships'].push({...expanded.tables['app.memberships'][0],workspace_id:added.id});
  expanded.tables['app.workspace_counters'].push({workspace_id:added.id,next_seq:0});
  const rewritten=parseLegacyJSON(JSON.stringify(expanded));
  rewritten.tables['app.records'][0].title='Unrelated fork';
  await assert.rejects(mergeLegacy(options,rewritten),/AMBIGUOUS/);
  assert((await mergeLegacy(options,expanded)).written>0);
  await assert.rejects(mergeLegacy(options,bundle),/COVERAGE_REGRESSION/);
  expanded.sourceTimestamp='2026-04-02T10:00:00Z';
  assert.equal((await mergeLegacy(options,expanded)).written,0);
  const lagged=parseLegacyJSON(JSON.stringify(expanded));lagged.sourceTimestamp='2026-04-02T09:00:00Z';
  lagged.tables['app.records'][0].title='Out-of-order source';
  await assert.rejects(mergeLegacy(options,lagged),/STALE/);
  const newBundle=parseLegacyJSON(JSON.stringify(expanded));newBundle.sourceTimestamp='2026-04-02T12:00:00Z';
  Object.assign(newBundle.tables['app.records'][0],{row_version:2,title:'Updated fixture'});
  newBundle.tables['app.record_versions'].push({...newBundle.tables['app.record_versions'][0],row_version:2,title:'Updated fixture'});
  assert.equal((await mergeLegacy(options,newBundle)).tables['app.records'].updated,1);
  assert.equal((await lookupLegacy(db,{id},owner)).versions.length,2);
  const corrected=parseLegacyJSON(JSON.stringify(newBundle));
  corrected.sourceTimestamp='2026-04-02T13:00:00Z';
  corrected.tables['app.records'][0].updated_at='2026-03-01T00:00:00Z';
  assert.equal((await mergeLegacy(options,corrected)).tables['app.records'].conflicts,1);
  await db.query("UPDATE app.records SET updated_at=updated_at+interval '1 second' WHERE id=$1",[id]);
  const originalClock=(await db.query("UPDATE app.record_versions SET created_at=created_at+interval '1 second' WHERE record_id=$1 AND row_version=1 RETURNING to_jsonb(created_at) AS stamp",[id])).rows[0].stamp;
  corrected.sourceMode='live_ssh';
  const recovered=await mergeLegacy(options,corrected);
  assert.equal(recovered.tables['app.records'].updated,1);
  assert.equal(recovered.archiveWritten,1);
  assert.equal(recovered.tables['app.record_versions'].updated,1);
  const packed=(await db.query("SELECT lo_get(oid) AS bytes FROM pg_largeobject_metadata ORDER BY oid DESC LIMIT 1")).rows[0].bytes;
  const {gunzipSync}=await import('node:zlib');
  const projections=JSON.parse(gunzipSync(packed)).projections['app.record_versions'];
  assert(Object.values(projections).some(v=>v.localCreatedAt===originalClock));
  assert.equal((await mergeLegacy(options,corrected)).written,0);
  corrected.sourceTimestamp='2026-04-02T14:00:00Z';
  corrected.tables['app.records'][0].updated_at='2026-02-01T00:00:00Z';
  const following=await mergeLegacy(options,corrected);
  assert.equal(following.conflicts,0);
  assert.equal(following.tables['app.records'].updated,1);
  await db.query("UPDATE app.records SET title='Local fork',row_version=3 WHERE id=$1",[id]);
  newBundle.sourceTimestamp='2026-04-03T12:00:00Z';
  Object.assign(newBundle.tables['app.records'][0],{row_version:3,title:'Remote fork'});
  const fork=await mergeLegacy(options,newBundle);assert.equal(fork.tables['app.records'].conflicts,1);
  assert.equal((await db.query('SELECT title FROM app.records WHERE id=$1',[id])).rows[0].title,'Local fork');
  assert.equal((await lookupLegacy(db,{id},owner)).record.title,'Remote fork');
  await db.query('UPDATE app.records SET quarantined_at=now() WHERE id=$1',[id]);
  assert.equal(await lookupLegacy(db,{id},owner),null);
  await assert.rejects(mergeLegacy(options,expanded),/STALE/);
  await assert.rejects(mergeLegacy(options,{...bundle,objects:[]}),/OBJECT_MISSING/);
  newBundle.sourceTimestamp='2026-04-04T12:00:00Z';
  await assert.rejects(mergeLegacy({...options,snapshot:async()=>{throw Error('fixture refusal');}},newBundle),/fixture refusal/);
  assert.equal((await db.query('SELECT count(*) FROM app.records')).rows[0].count,'1');

  // Verify duplicate open REPEAT_NEXT recurring children from the same completed parent task are deduplicated
  const parentTask=randomUUID(), localChild=randomUUID(), remoteChild=randomUUID();
  await db.query('BEGIN');
  await db.query("SELECT set_config('mwb.actor',$1,true)",[owner]);
  await db.query("INSERT INTO app.records(id,workspace_id,created_by,title,content,record_kind,row_version) VALUES ($1,$2,$3,'Daily outreach','Daily outreach','TASK',2)",[parentTask,space,owner]);
  await db.query("INSERT INTO app.tasks(id,workspace_id,state,device_context) VALUES ($1,$2,'DONE','repeat:DAILY')",[parentTask,space]);
  await db.query("INSERT INTO app.records(id,workspace_id,created_by,title,content,record_kind) VALUES ($1,$2,$3,'Daily outreach','Daily outreach','TASK')",[localChild,space,owner]);
  await db.query("INSERT INTO app.tasks(id,workspace_id,state,device_context) VALUES ($1,$2,'READY','repeat:DAILY')",[localChild,space]);
  await db.query("INSERT INTO app.deadlines(id,workspace_id,task_id,due_kind,due_date,due_timezone) VALUES ($1,$2,$3,'DATE_ONLY','2026-04-05','UTC')",[randomUUID(),space,localChild]);
  await db.query("INSERT INTO app.task_changes(id,workspace_id,task_id,field,old_value,new_value,changed_by) VALUES ($1,$2,$3,'REPEAT_NEXT',NULL,$4::jsonb,$5)",[randomUUID(),space,parentTask,JSON.stringify({id:localChild}),owner]);
  await db.query('COMMIT');

  // Build remote bundle containing the same completed parentTask plus a distinct open remoteChild via REPEAT_NEXT
  await db.query('BEGIN');
  await db.query("SELECT set_config('mwb.actor',$1,true)",[owner]);
  await db.query("INSERT INTO app.records(id,workspace_id,created_by,title,content,record_kind) VALUES ($1,$2,$3,'Daily outreach','Daily outreach','TASK')",[remoteChild,space,owner]);
  await db.query("INSERT INTO app.tasks(id,workspace_id,state,device_context,reminder_at) VALUES ($1,$2,'READY','repeat:DAILY','2027-01-02T09:00:00Z')",[remoteChild,space]);
  await db.query("INSERT INTO app.deadlines(id,workspace_id,task_id,due_kind,due_date,due_timezone) VALUES ($1,$2,$3,'DATE_ONLY','2026-04-05','UTC')",[randomUUID(),space,remoteChild]);
  await db.query("INSERT INTO app.record_versions(workspace_id,record_id,row_version,title,content,actor) VALUES ($1,$2,1,'Daily outreach','Daily outreach',$3)",[space,remoteChild,owner]);
  await db.query("INSERT INTO app.change_log(workspace_id,seq,record_id,row_version,visibility) VALUES ($1,9007199254740997,$2,1,'OWNER_ONLY')",[space,remoteChild]);
  await db.query("INSERT INTO app.outbox(id,workspace_id,record_id,event,row_version) VALUES ($1,$2,$3,'P02_TASK_CREATED',1)",[randomUUID(),space,remoteChild]);
  const remoteChangeId=randomUUID();
  await db.query("INSERT INTO app.task_changes(id,workspace_id,task_id,field,old_value,new_value,changed_by) VALUES ($1,$2,$3,'REPEAT_NEXT',NULL,$4::jsonb,$5)",[remoteChangeId,space,parentTask,JSON.stringify({id:remoteChild}),owner]);
  const repeatBundle=parseLegacyJSON(JSON.stringify(newBundle));
  repeatBundle.sourceMode='live_ssh';
  repeatBundle.sourceTimestamp='2026-04-05T12:00:00Z';
  const targetIds=new Set([parentTask,remoteChild,remoteChangeId]);
  for (const table of ['app.records','app.tasks','app.deadlines','app.record_versions','app.change_log','app.outbox','app.task_changes','app.reminder_rules']) {
    const {rows}=await db.query('SELECT to_jsonb(r)::text AS row FROM '+table+' r');
    for (const x of rows) {
      const parsed=parseLegacyJSON(x.row.replaceAll(owner,remote).replaceAll(space,foreign));
      if ([parsed.id,parsed.record_id,parsed.task_id,parsed.source_id].some(v=>targetIds.has(v))) {
        repeatBundle.tables[table].push(parsed);
      }
    }
  }
  await db.query('ROLLBACK');

  const dedup1=await mergeLegacy(options,repeatBundle);
  assert.equal((await db.query("SELECT count(*) FROM app.tasks t JOIN app.records r ON r.id=t.id WHERE r.title='Daily outreach' AND t.state='READY'")).rows[0].count,'1');
  assert.equal((await db.query('SELECT count(*) FROM app.records WHERE id=$1',[remoteChild])).rows[0].count,'0');
  assert(dedup1.tables['app.records'].mapped>=1);
  const dedup2=await mergeLegacy(options,repeatBundle);
  assert.equal(dedup2.written,0);
});
