import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes, randomUUID} from 'node:crypto';
import {gzipSync, gunzipSync} from 'node:zlib';
import {setTimeout as delay} from 'node:timers/promises';
import {legacyTables, requiredLegacyTables, summarize, canonical, uuid, digest, parseLegacyJSON, numericText} from './legacy-contract.mjs';

const name = field => '"' + field.replaceAll('"','""') + '"';
const bad = code => { throw Error('C063_' + code); };
const derived = new Set(['app.document_search_scopes','app.document_search_passages','app.meeting_search_passages','app.learning_search_passages']);
// Delivery state is bound to the source device. Preserve all receipt rows in
// the immutable archive; handset identities and delivery requests stay local.
const archiveOnly = new Set(['app.reminder_deliveries','app.reminder_delivery_attempts']);
const principals = new Set(('owner_id user_id actor created_by trashed_by changed_by responsible_user_id requested_by accepted_by confirmed_by assigned_to assignee_id').split(' '));
const keyOf = (row, cols) => canonical(cols.map(k => row[k] == null ? null : numericText(row[k])));
const integer = v => BigInt(numericText(v));
const tableSummary = tables => Object.fromEntries(Object.entries(tables).map(([table,rows])=>[table,summarize(rows)]));
const safeDate = t => typeof t === 'string' && /^\d{4}-\d\d-\d\dT/.test(t) && Number.isFinite(Date.parse(t));
function strictExpansion(prior,bundle) {
  if (!prior || prior.coverage!=='personal_spaces' || bundle.coverage!=='all_spaces' ||
      prior.sourceMode!=='local_daily_backup'||bundle.sourceMode!=='local_daily_backup') return false;
  let expanded=false;
  for(const [table,old] of Object.entries(prior.tables)){
    const newer=bundle.tables[table];
    if(!newer||newer.length<old.length)return false;
    const hashes=new Set(newer.map(r=>digest(canonical(r))));
    if(old.some(r=>!hashes.has(digest(canonical(r)))))return false;
    expanded ||= newer.length>old.length;
  }
  const blobs=new Map(bundle.objects.map(o=>[o.name,o.sha256]));
  return prior.objects.every(o=>blobs.get(o.name)===o.sha256) && (expanded || bundle.objects.length>prior.objects.length);
}

export function validateBundle(bundle) {
  if (!bundle || !['live_ssh','local_daily_backup'].includes(bundle.sourceMode) || !uuid.test(bundle.ownerId) ||
      !safeDate(bundle.sourceTimestamp) || !bundle.tables || !Array.isArray(bundle.objects)) bad('BUNDLE');
  if(bundle.coverage!==undefined&&!['personal_spaces','all_spaces'].includes(bundle.coverage))bad('COVERAGE');
  for (const table of requiredLegacyTables) if (!Array.isArray(bundle.tables[table])) bad('REQUIRED_TABLE');
  for (const [table,rows] of Object.entries(bundle.tables)) {
    if (!legacyTables.includes(table) || !Array.isArray(rows) || rows.some(row=>!row || typeof row!=='object' || Array.isArray(row))) bad('TABLE');
  }
  const spaces = new Map(bundle.tables['app.workspaces'].map(s=>[s.id,s]));
  if (!spaces.size || !Array.from(spaces.values()).some(s=>s.owner_id===bundle.ownerId)) bad('SOURCE_OWNER');
  const uploads = new Map(bundle.tables['app.document_uploads'].map(r=>[r.id,r])), objects = new Map();
  for (const object of bundle.objects) {
    if (!uuid.test(object.name) || objects.has(object.name) || typeof object.dataBase64!=='string' ||
        !/^[a-f0-9]{64}$/.test(object.sha256)) bad('OBJECT');
    const bytes = Buffer.from(object.dataBase64,'base64'), upload=uploads.get(object.name);
    if (bytes.toString('base64')!==object.dataBase64 || digest(bytes)!==object.sha256 || !upload ||
        upload.sha256!==object.sha256 || +upload.size_bytes!==bytes.length) bad('OBJECT_INTEGRITY');
    objects.set(object.name, object);
  }
  if ([...uploads.values()].some(u=>u.completed && !objects.has(u.id))) bad('OBJECT_MISSING');
  for (const v of bundle.tables['app.document_versions']) if (!objects.has(v.id)) bad('VERSION_OBJECT_MISSING');
  return objects;
}

export async function frozenImageSnapshot() {
  const token = randomBytes(16).toString('hex');
  const root='/run/c063';
  const fifo=path.join(root,'request');
  if (!(await fs.lstat(fifo)).isFIFO()) bad('SNAPSHOT_CHANNEL');
  const request=await fs.open(fifo,fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{await request.writeFile(token+'\n');}finally{await request.close();}
  const start=Date.now();
  while (Date.now()-start<300000) {
    try {
      const hash=(await fs.readFile(path.join(root,token+'.done'),'utf8')).trim();
      if (!/^[a-f0-9]{64}$/.test(hash)) bad('SNAPSHOT_FAILED');
      return {sha256:hash, bytes:1610612736, timestamp:new Date(start).toISOString()};
    } catch (e) { if (e.code!=='ENOENT') throw e; }
    await delay(200);
  }
  bad('SNAPSHOT_TIMEOUT');
}

// Archive bytes and the native projections commit in the same PG transaction.
// Large objects are private to the local maintenance role and survive pg_dump
// and full-volume recovery without introducing a schema outside the D362 ledger.
const prefix = 'umi-legacy-c063-v1:';
async function archives(db) {
  const {rows}=await db.query(`SELECT m.oid, d.description FROM pg_largeobject_metadata m
    JOIN pg_description d ON d.classoid='pg_largeobject'::regclass AND d.objoid=m.oid AND d.objsubid=0
    WHERE m.lomowner=current_user::regrole AND d.description LIKE $1`,[prefix+'%']);
  return rows.map(r=>{
    const [timestamp,hash]=r.description.slice(prefix.length).split('|');
    if (!safeDate(timestamp)||!/^[a-f0-9]{64}$/.test(hash)) bad('ARCHIVE_HEADER');
    return {...r,timestamp,hash};
  }).sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp)||b.oid-a.oid);
}
async function readArchive(db,header) {
  if (!header) return null;
  const r=await db.query('SELECT lo_get($1::oid) AS bytes',[header.oid]);
  const pack=parseLegacyJSON(gunzipSync(r.rows[0].bytes).toString('utf8'));
  if (pack.hash!==header.hash) bad('ARCHIVE_INTEGRITY');
  return pack;
}
async function writeArchive(db,pack,stamp) {
  const bytes=gzipSync(Buffer.from(JSON.stringify(pack)));
  const {rows:[{oid}]}=await db.query('SELECT lo_from_bytea(0,$1) AS oid',[bytes]);
  if (!Number.isSafeInteger(+oid)||+oid<=0) bad('ARCHIVE_ID');
  const label=prefix+new Date(stamp).toISOString()+'|'+pack.hash;
  await db.query(`COMMENT ON LARGE OBJECT ${Number(oid)} IS '${label}'`);
  const verified=await db.query('SELECT sha256(lo_get($1::oid)) AS hash',[oid]);
  if (verified.rows[0].hash.toString('hex')!==digest(bytes)) bad('ARCHIVE_VERIFY');
}
async function metadata(db,table) {
  const {rows}=await db.query(`SELECT a.attname AS n, a.attgenerated<>'' AS generated,
    EXISTS (SELECT FROM pg_index i WHERE i.indrelid=a.attrelid AND i.indisprimary AND a.attnum=ANY(i.indkey)) AS pk
    FROM pg_attribute a WHERE a.attrelid=$1::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,[table]);
  const keys=rows.filter(x=>x.pk).map(x=>x.n);
  if (!keys.length) bad('PRIMARY_KEY');
  return {keys,fields:rows.filter(x=>!x.generated).map(x=>x.n),names:rows.map(x=>x.n)};
}
async function rowsOf(db,table) {
  const {rows}=await db.query('SELECT to_jsonb(r)::text AS v FROM '+table+' r');
  return rows.map(r=>parseLegacyJSON(r.v));
}
function adapt(row, table, spaces, sourceOwner, targetOwner) {
  const result={...row};
  if (table==='app.workspaces') {
    result.id=spaces.get(row.id);
  }
  if ('workspace_id' in row) result.workspace_id=spaces.get(row.workspace_id)??row.workspace_id;
  for (const k of principals) if (row[k]===sourceOwner) result[k]=targetOwner;
  return result;
}
function revisions(a,b) {
  for (const k of ['row_version','auth_epoch','latest','latest_version','next_seq']) {
    if (a[k]!=null && b[k]!=null) {
      if(integer(a[k])!==integer(b[k]))return integer(a[k])>integer(b[k])?1:-1;
      if(a.updated_at && b.updated_at)return Math.sign(Date.parse(a.updated_at)-Date.parse(b.updated_at));
      return 0;
    }
  }
  if (a.updated_at && b.updated_at) return Math.sign(Date.parse(a.updated_at)-Date.parse(b.updated_at));
  return null;
}
async function publishFiles(root,objects,published) {
  if (await fs.realpath(root)!==path.resolve(root)) bad('OBJECT_ROOT');
  const verifiedObjects=[];
  for (const [id,obj] of objects) {
    const file=path.join(root,id),existing=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if (existing) {
      if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink!==1) bad('LOCAL_OBJECT_COLLISION');
    } else {
      const temp=file+'.'+randomUUID()+'.part', stream=await fs.open(temp,'wx',0o600);
      try {
        await stream.writeFile(Buffer.from(obj.dataBase64,'base64')); await stream.sync();
        await fs.link(temp,file); published.push({file,stat:await stream.stat()});
      } finally { await stream.close(); await fs.unlink(temp); }
    }
    const bytes=await fs.readFile(file),sha256=digest(bytes),sourceBytes=Buffer.byteLength(obj.dataBase64,'base64');
    if (sha256!==obj.sha256 || bytes.length!==sourceBytes) bad(existing?'LOCAL_OBJECT_COLLISION':'LOCAL_OBJECT_INTEGRITY');
    verifiedObjects.push({sourceBytes,localBytes:bytes.length,sourceSha256:obj.sha256,localSha256:sha256});
  }
  if (process.platform!=='win32' && published.length) {
    const dir=await fs.open(root,'r'); try { await dir.sync(); } finally { await dir.close(); }
  }
  return verifiedObjects;
}
function normalizedEqual(a,b,fields) {
  return fields.every(f=>canonical(a[f])===canonical(b[f]));
}
async function refreshWatermark(file,mark) {
  const tmp=file+'.'+randomUUID()+'.partial', stream=await fs.open(tmp,'wx',0o600);
  try {
    try {await stream.writeFile(JSON.stringify(mark));await stream.sync();}
    finally {await stream.close();}
    await fs.rename(tmp,file);
    if(process.platform!=='win32'){
      const dir=await fs.open(path.dirname(file),'r'); try{await dir.sync();}finally{await dir.close();}
    }
  } catch(e) {await fs.unlink(tmp).catch(()=>{});throw e;}
}

export async function mergeLegacy({db, targetOwner, objectRoot, snapshot},bundle) {
  const objects=validateBundle(bundle), tables=bundle.tables, source=tableSummary(tables);
  const objectStats=summarize([...objects].map(([name,{sha256}])=>({name,sha256})));
  const hash=digest(canonical({source,objectStats,ownerId:bundle.ownerId}));
  const active=legacyTables.filter(t=>Object.hasOwn(tables,t)), native=active.filter(t=>!derived.has(t)&&!archiveOnly.has(t));
  const published=[], dirtyDocuments=new Set(), blockedIds=new Set();
  let committing=false;
  await db.query('BEGIN READ WRITE');
  try {
    const {rows:[target]}=await db.query("SELECT current_setting('server_version_num')::int/10000 AS major, pg_try_advisory_xact_lock(20063,1) AS acquired");
    if (target.major!==17 || !target.acquired) bad('TARGET_BUSY_OR_VERSION');
    await db.query("SET LOCAL lock_timeout='15s'");
    await db.query("SELECT set_config('mwb.actor',$1,true)",[targetOwner]);
    // Keep the relational before-image stable through snapshot, comparison and commit.
    await db.query('LOCK TABLE '+active.join(',')+' IN SHARE ROW EXCLUSIVE MODE');
    const heads=await archives(db), previous=await readArchive(db,heads[0]);
    const markPath=path.join(path.dirname(objectRoot),'legacy-watermark.json');
    const mark=await fs.readFile(markPath,'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
    if(mark && (!safeDate(mark.timestamp)||!/^[a-f0-9]{64}$/.test(mark.hash)||mark.ownerHash!==digest(bundle.ownerId)))bad('SOURCE_WATERMARK');
    const coverage=bundle.coverage??'all_spaces';
    if((mark?.coverage==='all_spaces'||previous?.coverage==='all_spaces') && coverage!=='all_spaces')bad('COVERAGE_REGRESSION');
    const expansion=strictExpansion(previous,bundle);
    const stale=(timestamp,oldHash)=>hash!==oldHash && (Date.parse(bundle.sourceTimestamp)<Date.parse(timestamp) ||
      Date.parse(bundle.sourceTimestamp)===Date.parse(timestamp) && !expansion);
    if(mark && stale(mark.timestamp,mark.hash))bad('STALE_OR_AMBIGUOUS_SOURCE');
    if (previous && previous.ownerId!==bundle.ownerId) bad('SOURCE_IDENTITY_CHANGED');
    if (previous && stale(heads[0].timestamp,heads[0].hash)) bad('STALE_OR_AMBIGUOUS_SOURCE');
    const saved=await snapshot();
    if (!saved || !/^[a-f0-9]{64}$/.test(saved.sha256)) bad('PRE_SNAPSHOT');
    const before={},after={},stats={},attrs={},current={},projections={},diagnostics={};
    for (const t of active) {
      const rows=await rowsOf(db,t);
      before[t]=summarize(rows);
      stats[t]={inserted:0,updated:0,unchanged:0,mapped:0,conflicts:0,derived:0,archivedOnly:0};
      if (derived.has(t)) {stats[t].derived=tables[t].length;continue;}
      if (archiveOnly.has(t)) {stats[t].archivedOnly=tables[t].length;continue;}
      attrs[t]=await metadata(db,t);
      current[t]=new Map(rows.map(r=>[keyOf(r,attrs[t].keys),r]));
      projections[t]={};
    }
    const confirmedReminder=bundle.sourceMode==='live_ssh'&&bundle.resolveReminder?.length===2&&
      source['app.reminder_rules']?.count===1&&before['app.reminder_rules']?.count===1&&
      source['app.reminder_rules'].sha256===bundle.resolveReminder[0]&&before['app.reminder_rules'].sha256===bundle.resolveReminder[1];
    const expectedRows=Object.fromEntries(native.map(t=>[t,new Map()]));
    const spaces=new Map();
    for (const w of tables['app.workspaces']) {
      const sameType=[...current['app.workspaces'].values()].find(local=>local.type===w.type);
      if (sameType && sameType.owner_id!==targetOwner) bad('LOCAL_SPACE_OWNER');
      spaces.set(w.id,sameType?.id??w.id);
    }
    const counters=new Map([...current['app.workspace_counters'].values()].map(r=>[r.workspace_id,integer(r.next_seq)]));
    const triggerNames={'app.tasks':'reminder_task_intent','app.event_series':'reminder_event_intent'};
    const reminderTriggers=new Map();
    const highest=new Map(counters);
    for (const log of current['app.change_log'].values()) {
      if (integer(log.seq)>(highest.get(log.workspace_id)??0n)) highest.set(log.workspace_id,integer(log.seq));
    }

    const versionTable='app.record_versions';
    const archivedVersions=new Map((previous?.tables?.[versionTable]??[]).map(v=>[keyOf(v,attrs[versionTable].keys),digest(canonical(v))]));

    // Suppress duplicate open recurring child tasks when both source and local independently
    // completed the same parent task and emitted distinct REPEAT_NEXT child UUIDs.
    const suppressedRepeatIds=new Set(), suppressedRepeatChanges=new Set();
    if (current['app.task_changes'] && current['app.records'] && current['app.tasks'] && Array.isArray(tables['app.task_changes'])) {
      const openLocalTask=id=>{
        const rec=current['app.records'].get(canonical([id])), tsk=current['app.tasks'].get(canonical([id]));
        return Boolean(rec && !rec.deleted_at && !rec.trashed_at && !rec.quarantined_at && tsk && !['DONE','CANCELLED'].includes(tsk.state));
      };
      const remoteRecords=new Map((tables['app.records']??[]).map(r=>[r.id,r]));
      const remoteTasks=new Map((tables['app.tasks']??[]).map(t=>[t.id,t]));
      const openRemoteTask=id=>{
        const rec=remoteRecords.get(id), tsk=remoteTasks.get(id);
        return Boolean(rec && !rec.deleted_at && !rec.trashed_at && !rec.quarantined_at && tsk && !['DONE','CANCELLED'].includes(tsk.state));
      };
      const localRepeatChildrenByParent=new Map();
      for (const ch of current['app.task_changes'].values()) {
        const childId=ch.field==='REPEAT_NEXT'?ch.new_value?.id:null;
        if (typeof childId==='string' && openLocalTask(childId)) {
          let set=localRepeatChildrenByParent.get(ch.task_id);
          if (!set) { set=new Set(); localRepeatChildrenByParent.set(ch.task_id,set); }
          set.add(childId);
        }
      }
      for (const ch of tables['app.task_changes']) {
        const remoteChildId=ch.field==='REPEAT_NEXT'?ch.new_value?.id:null;
        const localChildren=localRepeatChildrenByParent.get(ch.task_id);
        if (typeof remoteChildId==='string' && localChildren?.size && !localChildren.has(remoteChildId) &&
            !current['app.records'].has(canonical([remoteChildId])) && openRemoteTask(remoteChildId)) {
          suppressedRepeatIds.add(remoteChildId);
          if (ch.id) suppressedRepeatChanges.add(ch.id);
        }
      }
      if (suppressedRepeatIds.size) {
        for (const rule of tables['app.reminder_rules']??[]) if (suppressedRepeatIds.has(rule.source_id)) suppressedRepeatIds.add(rule.id);
        for (const occ of tables['app.reminder_occurrences']??[]) if (suppressedRepeatIds.has(occ.rule_id)||suppressedRepeatIds.has(occ.source_id)) suppressedRepeatIds.add(occ.id);
      }
    }

    async function project(table,raw) {
      const {fields,names,keys}=attrs[table];
      if (Object.keys(raw).some(f=>!names.includes(f)) || fields.some(f=>!Object.hasOwn(raw,f))) bad('SCHEMA_DRIFT');
      const sourceKey=keyOf(raw,keys), baseline=previous?.projections?.[table]?.[sourceKey];
      if ((table==='app.task_changes' && suppressedRepeatChanges.has(raw.id)) ||
          (suppressedRepeatIds.size && Object.entries(raw).some(([k,v])=>(k==='id'||k.endsWith('_id'))&&suppressedRepeatIds.has(v)))) {
        projections[table][sourceKey]={hash:digest(canonical(raw)),suppressedRepeatDuplicate:true};
        stats[table].mapped++;
        return;
      }
      if (Object.entries(raw).some(([k,v])=>(k==='id'||k.endsWith('_id'))&&blockedIds.has(v))) {
        stats[table].conflicts++;
        if(raw.id)blockedIds.add(raw.id);
        if(baseline)projections[table][sourceKey]=baseline;
        return;
      }
      const adapted=adapt(raw,table,spaces,bundle.ownerId,targetOwner);
      // The source log cursor belongs to its own workspace epoch. Never reuse
      // a local occupied or already-issued cursor for a different source event.
      if (table==='app.change_log') {
        if (baseline?.seq!=null) adapted.seq=baseline.seq;
        else {
          const next=highest.get(adapted.workspace_id)??0n;
          const same=current[table].get(keyOf(adapted,keys));
          if (integer(adapted.seq)<=next && !(same && same.record_id===adapted.record_id && same.row_version===adapted.row_version && same.created_at===adapted.created_at))
            adapted.seq=(next+1n).toString();
        }
      }
      const cast=await db.query('SELECT to_jsonb(jsonb_populate_record(NULL::'+table+',$1::jsonb))::text AS v',[JSON.stringify(adapted)]);
      const row=parseLegacyJSON(cast.rows[0].v), pk=keyOf(row,keys), existing=current[table].get(pk);
      expectedRows[table].set(pk,row);
      const incomingHash=digest(canonical(row));
      let localCreatedAt=baseline?.localCreatedAt;
      const remember=()=>{projections[table][sourceKey]={hash:incomingHash,...(table==='app.change_log'?{seq:row.seq}:{}),
        ...(localCreatedAt?{localCreatedAt}:{})};};
      const conflict=()=>{
        stats[table].conflicts++;
        const clue=existing?fields.filter(f=>canonical(existing[f])!==canonical(row[f])).join(',')+
          ';revision='+revisions(row,existing)+';baseline='+Boolean(baseline):'NO_LOCAL_ROW';
        (diagnostics[table]??={})[clue]=1+(diagnostics[table]?.[clue]??0);
        if(raw.id&&table!=='app.workspaces')blockedIds.add(raw.id);
        if(baseline) projections[table][sourceKey]=baseline;
      };
      if (existing && normalizedEqual(existing,row,fields)) {remember();stats[table].unchanged++;return;}
      if (existing) {
        if(table==='app.memberships' && row.workspace_id!==raw.workspace_id &&
          (row.role!==existing.role || row.status!==existing.status)) {conflict();return;}
        if (table==='app.workspaces' && raw.id!==existing.id && existing.type===raw.type && existing.owner_id===targetOwner ||
            table==='app.workspace_counters' && integer(existing.next_seq)>=integer(row.next_seq)) {
          stats[table].mapped++;return;
        }
        if(table==='app.reminder_rules'&&integer(existing.row_version)>integer(row.row_version)){
          const business=fields.filter(k=>!['row_version','updated_at'].includes(k));
          if(normalizedEqual(existing,row,business)){stats[table].mapped++;remember();return;}
          if(confirmedReminder && normalizedEqual(existing,row,business.filter(k=>k!=='enabled'))){
            const applied=await db.query('UPDATE app.reminder_rules SET enabled=$1,row_version=row_version+1,updated_at=now() WHERE id=$2 AND row_version=$3',[row.enabled,row.id,existing.row_version]);
            if(applied.rowCount!==1)bad('REMINDER_VERSION_CHANGED');
            stats[table].updated++;remember();return;
          }
        }
        const immutable=['app.record_versions','app.change_log','app.document_versions','app.meeting_note_versions','app.learning_versions'].includes(table);
        const rev=revisions(row,existing);
        const fromPrior=baseline?.hash===digest(canonical(existing));
        // A matched workspace type or credential row already present on the
        // desktop belongs to the desktop until our own previous revision matches.
        const ownerPreferences=table==='authn.preferences' && raw.user_id===bundle.ownerId && bundle.sourceMode==='live_ssh' && bundle.alignOwnerPreferences===true;
        // A later live snapshot may correct only its modification timestamp backwards.
        // Only previously imported records qualify; equality includes ID, revision, owner and all business fields.
        // The locked pre-merge snapshot retains the previous local timestamp.
        const sourceClockOnly=table==='app.records' && bundle.sourceMode==='live_ssh' && baseline &&
          normalizedEqual(existing,row,fields.filter(field=>field!=='updated_at'));
        // Matching immutable payloads from two clocks retain both timestamps in the archive.
        // Reconcile only a version already present in an earlier, verified cloud snapshot.
        const sameVersionClock=table===versionTable && bundle.sourceMode==='live_ssh' &&
          archivedVersions.get(sourceKey)===digest(canonical(raw)) &&
          normalizedEqual(existing,row,fields.filter(field=>field!=='created_at'));
        if(sameVersionClock)localCreatedAt??=existing.created_at;
        if (!ownerPreferences && !sourceClockOnly && !sameVersionClock && (immutable || rev!==null && rev<=0 || !fromPrior && table!=='app.workspace_counters')) {conflict();return;}
      }
      if ((table==='app.workspaces' && row.owner_id!==targetOwner) ||
          (table==='app.memberships' && row.user_id!==targetOwner)) {conflict();return;}
      const columns=fields.map(name).join(',');
      const expand='jsonb_populate_record(NULL::'+table+',$1::jsonb)';
      const trigger=triggerNames[table];
      if(trigger&&tables['app.reminder_rules']&&(!existing||existing.reminder_at!==row.reminder_at)) {
        const state=await db.query('SELECT tgenabled FROM pg_trigger WHERE tgrelid=$1::regclass AND tgname=$2',[table,trigger]);
        if(state.rows[0]?.tgenabled==='O')await db.query('ALTER TABLE '+table+' DISABLE TRIGGER '+trigger);
        else if(!reminderTriggers.has(table))bad('REMINDER_TRIGGER_STATE');
        reminderTriggers.set(table,trigger);
      }
      if (existing) {
        const modified=fields.filter(f=>!keys.includes(f) && canonical(row[f])!==canonical(existing[f]));
        await db.query('UPDATE '+table+' AS dest SET '+modified.map(f=>name(f)+'=incoming.'+name(f)).join(',')+
          ' FROM '+expand+' AS incoming WHERE '+keys.map(k=>'dest.'+name(k)+'=incoming.'+name(k)).join(' AND '),[JSON.stringify(adapted)]);
        stats[table].updated++;
      } else {
        await db.query('INSERT INTO '+table+' ('+columns+') SELECT '+columns+' FROM '+expand,[JSON.stringify(adapted)]);
        if (table==='app.outbox') await db.query('UPDATE app.local_outbox_jobs SET consumed_at=created_at WHERE outbox_id=$1 AND consumed_at IS NULL',[row.id]);
        stats[table].inserted++;
      }
      if (table==='app.document_versions' || table==='app.document_files' || table==='app.document_uploads')
        dirtyDocuments.add(JSON.stringify([row.workspace_id,row.owner_id,row.document_id??row.id]));
      if (table==='app.change_log' && integer(row.seq)>(highest.get(row.workspace_id)??0n)) highest.set(row.workspace_id,integer(row.seq));
      remember(); current[table].set(pk,row);
    }
    // These two projections would mint a fresh rule UUID for an imported
    // reminder. Restore the source rules themselves under the same locks and
    // keep the published triggers enabled for all normal app transactions.
    let pending=native.flatMap(t=> {
      const rows=t==='app.change_log'?[...tables[t]].sort((a,b)=>integer(a.seq)<integer(b.seq)?-1:integer(a.seq)>integer(b.seq)?1:0):tables[t];
      const seen=new Set();
      return rows.map(row=>{
        const key=keyOf(row,attrs[t].keys);
        if (seen.has(key)) bad('DUPLICATE_SOURCE_KEY');
        seen.add(key); return [t,row];
      });
    });
    while (pending.length) {
      const retry=[];
      for (const [t,row] of pending) {
        await db.query('SAVEPOINT c063_row');
        try { await project(t,row); }
        catch (e) {
          await db.query('ROLLBACK TO c063_row');
          if (e.code==='23503') retry.push([t,row]);
          else if (['23505','23514'].includes(e.code)) {(diagnostics[t]??={})[e.constraint??e.code]=1;stats[t].conflicts++;if(row.id)blockedIds.add(row.id);}
          else throw e;
        }
        await db.query('RELEASE c063_row');
      }
      if (retry.length===pending.length) { for (const [t] of retry) stats[t].conflicts++;break; }
      pending=retry;
    }
    for(const [table,trigger] of reminderTriggers)await db.query('ALTER TABLE '+table+' ENABLE TRIGGER '+trigger);
    for (const [space,max] of highest) {
      const result=await db.query('UPDATE app.workspace_counters SET next_seq=$2 WHERE workspace_id=$1 AND next_seq<$2::bigint',[space,String(max)]);
      stats['app.workspace_counters'].updated+=result.rowCount;
    }
    for (const key of dirtyDocuments) await db.query('SELECT app.refresh_document_search($1,$2,$3)',JSON.parse(key));
    const verifiedObjects=await publishFiles(objectRoot,objects,published);
    const verified={},mappedCounters=[];
    for(const t of active){
      const actual=await rowsOf(db,t);after[t]=summarize(actual);
      if(!expectedRows[t])continue;
      const {keys,fields}=attrs[t],index=new Map(actual.map(r=>[keyOf(r,keys),r]));
      const want=[],found=[];
      for(const [pk,row] of expectedRows[t]){
        const persisted=index.get(pk);
        // Revision clocks belong to the local reminder after an explicit conflict decision.
        const cols=t==='app.reminder_rules'&&persisted&&integer(persisted.row_version)>integer(row.row_version)?
          fields.filter(k=>!['row_version','updated_at'].includes(k)):fields;
        const select=r=>Object.fromEntries(cols.map(k=>[k,r[k]]));
        let expected=row;
        if(t==='app.workspace_counters'){
          // The local cursor must cover all pre-existing and newly assigned log sequences.
          const sourceSeq=integer(row.next_seq);
          const mappedSeq=highest.get(row.workspace_id)??0n;
          if(mappedSeq>sourceSeq){
            expected={...row,next_seq:parseLegacyJSON(String(mappedSeq))};
            mappedCounters.push({source:String(sourceSeq),expectedLocal:String(mappedSeq),
              observedLocal:persisted?numericText(persisted.next_seq):null});
          }
        }
        want.push(select(expected));if(persisted)found.push(select(persisted));
      }
      verified[t]={expected:summarize(want),local:summarize(found)};
    }
    // A retry can resolve a prior conflict without changing the cloud snapshot.
    // Retain its new comparison baseline beside the immutable earlier archive.
    const immutableArchive=previous?.hash===hash && canonical(previous.projections)===canonical(projections)?0:1;
    if (immutableArchive) await writeArchive(db,{hash,ownerId:bundle.ownerId,coverage,sourceMode:bundle.sourceMode,tables,objects:bundle.objects,projections},bundle.sourceTimestamp);
    const archive=await readArchive(db,(await archives(db))[0]);
    const archived=tableSummary(archive.tables);
    if(canonical(archived)!==canonical(source)||canonical(summarize(archive.objects.map(({name,sha256})=>({name,sha256}))))!==canonical(objectStats))bad('ARCHIVE_READBACK');
    const nativeWrites=Object.values(stats).reduce((n,s)=>n+s.inserted+s.updated,0);
    const receipt={sourceMode:bundle.sourceMode,sourceTimestamp:bundle.sourceTimestamp,source,before,after,tables:stats,diagnostics,verified,mappedCounters,archived,
      sourceObjects:objectStats,verifiedObjects,objectsInserted:published.length,archiveWritten:immutableArchive,
      conflicts:Object.values(stats).reduce((n,s)=>n+s.conflicts,0),written:nativeWrites+immutableArchive+published.length,snapshot:saved};
    // The observation may survive a connection loss at COMMIT. Its exact
    // bundle may be retried. It prevents an older source succeeding instead.
    if (!mark || Date.parse(bundle.sourceTimestamp)>Date.parse(mark.timestamp) || mark.coverage!==coverage)
      await refreshWatermark(markPath,{timestamp:bundle.sourceTimestamp,hash,coverage,ownerHash:digest(bundle.ownerId)});
    committing=true;
    await db.query('COMMIT');
    return receipt;
  } catch(e) {
    // If COMMIT may have reached PG, retain immutable bytes for recovery/retry.
    const rolledBack=await db.query('ROLLBACK').then(()=>true,()=>false);
    if (!committing && rolledBack) for (const {file,stat} of published) {
      const found=await fs.lstat(file).catch(()=>null);
      if(found?.ino===stat.ino && found?.dev===stat.dev) await fs.unlink(file);
    }
    throw e;
  }
}

export async function lookupLegacy(db,query,targetOwner) {
  if(!uuid.test(targetOwner))bad('LOCAL_OWNER');
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const data=await lookupInTransaction(db,query,targetOwner);
    await db.query('COMMIT');return data;
  } catch(e) {await db.query('ROLLBACK');throw e;}
}
async function lookupInTransaction(db,{q='',offset=0,limit=40,id}={},targetOwner) {
  if(typeof q!=='string' || q.length>256 || !Number.isInteger(offset) || offset<0 ||
     !Number.isInteger(limit) || limit<1 || limit>100 || id!==undefined && !uuid.test(id)) bad('LOOKUP_INPUT');
  const pack=await readArchive(db,(await archives(db))[0]);
  if(!pack)return id?null:{items:[],total:0};
  const t=pack.tables, owner=pack.ownerId;
  const native=new Set((await db.query('SELECT id FROM app.records')).rows.map(r=>r.id));
  const erased=new Set((await db.query('SELECT record_id AS id FROM app.purge_tombstones UNION SELECT object_id FROM app.data_deletion_tombstones')).rows.map(r=>r.id));
  await db.query('SET LOCAL ROLE mwb_app');
  await db.query("SELECT set_config('mwb.actor',$1,true)",[targetOwner]);
  const nativeReadable=new Set((await db.query('SELECT id FROM app.records')).rows.map(r=>r.id));
  const spaceTypes=new Set((await db.query('SELECT type FROM app.workspaces WHERE id=ANY(app.readable_workspace_ids())')).rows.map(w=>w.type));
  const activeSpaces=new Set(t['app.workspaces'].filter(w=>spaceTypes.has(w.type)).map(w=>w.id));
  const member=new Set(t['app.memberships'].filter(m=>m.user_id===owner && m.status==='ACTIVE').map(m=>m.workspace_id));
  const readable=r=>activeSpaces.has(r.workspace_id) && member.has(r.workspace_id) && !r.deleted_at && !r.quarantined_at &&
    !erased.has(r.id) && (native.has(r.id)?nativeReadable.has(r.id):r.created_by===owner) &&
    (r.created_by===owner || !r.trashed_at && r.visibility==='WORKSPACE_MEMBERS');
  const all=t['app.records'].filter(readable);
  if (id!==undefined) {
    const record=all.find(r=>r.id===id);
    if (!record)return null;
    const versions=t['app.record_versions'].filter(r=>r.record_id===id && r.workspace_id===record.workspace_id);
    const details={};
    const denied=new Set(t['app.records'].filter(r=>!readable(r)).map(r=>r.id));
    for (const [table,rows] of Object.entries(t)) {
      if (requiredLegacyTables.includes(table)||derived.has(table))continue;
      const matches=rows.filter(r=>r.workspace_id===record.workspace_id && (!r.owner_id||r.owner_id===owner) &&
        (!r.user_id || r.user_id===owner) &&
        ['id','record_id','task_id','target_id','occurrence_id','project_id','source_id'].some(k=>r[k]===id) &&
        !Object.entries(r).some(([k,v])=>(k==='id'||k.endsWith('_id')) && (denied.has(v)||erased.has(v))));
      if (matches.length) details[table]=matches;
    }
    return {record,versions,details};
  }
  const query=q.trim().toLocaleLowerCase();
  const matches=all.filter(r=>!query || [r.title,r.content].some(v=>(v??'').toLocaleLowerCase().includes(query)))
    .sort((a,b)=>b.updated_at.localeCompare(a.updated_at)||a.id.localeCompare(b.id));
  return {total:matches.length,items:matches.slice(offset,offset+limit).map(r=>({id:r.id,title:r.title,kind:r.record_kind,updatedAt:r.updated_at}))};
}
