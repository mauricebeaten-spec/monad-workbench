import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import os from 'node:os';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, createHash, randomBytes } from 'node:crypto';
import { backup, recipient, openBackup } from './umi-pg-envelope.mjs';

// Generates two empty loopback clusters. KeyObject private material exists only in the parent process.
const bin = path.resolve(process.argv[2] ?? '');
const temp = path.resolve(process.env.MONAD_DRILL_TEMP || os.tmpdir());
const root = fs.mkdtempSync(path.join(temp, 'umi-c062-drill-'));
const exe = name => path.join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
Object.assign(env, { PGHOST: '127.0.0.1', PGUSER: 'umi_drill', PGDATABASE: 'postgres', PGCONNECT_TIMEOUT: '5', PGCLIENTENCODING: 'UTF8', PGSSLMODE: 'disable' });
function run(name, args, options = {}) {
  const p = spawnSync(exe(name), args, { cwd: root, env, windowsHide: true, timeout: 90000, encoding: 'utf8', ...options });
  if (p.status !== 0) throw Error(name + ' failed: ' + (p.error?.code ?? p.status) + ' ' + (p.stderr || '').slice(-600));
  return (p.stdout || '').trim();
}
async function freePort() {
  const s = net.createServer();
  await new Promise((ok, fail) => s.once('error', fail).listen(0, '127.0.0.1', ok));
  const port = s.address().port;
  await new Promise(ok => s.close(ok)); return port;
}
const live = [];
async function start(name) {
  const directory = path.join(root, name), port = await freePort(), password = randomBytes(32).toString('hex');
  const local = { ...env, PGPASSWORD: password, PGPORT: String(port) };
  const bootstrap = path.join(root, 'bootstrap.once');
  fs.writeFileSync(bootstrap, password + '\n', { mode: 0o600, flag: 'wx' });
  try { run('initdb', ['-D', directory, '-U', env.PGUSER, '-E', 'UTF8', '--locale=C', '--auth=scram-sha-256', '--pwfile=' + bootstrap]); }
  finally { fs.unlinkSync(bootstrap); }
  fs.appendFileSync(path.join(directory, 'postgresql.conf'), "\nlisten_addresses='127.0.0.1'\nport=" + port + "\nshared_buffers='16MB'\n");
  run('pg_ctl', ['-D',directory,'-w','-l',path.join(root, name + '.log'),'start'], { stdio: 'ignore' });
  live.push(directory);
  const sql = (q, db = 'postgres') => run('psql', ['-XwqAt','-v','ON_ERROR_STOP=1','-d',db,'-f','-'], { env: local, input: q + '\n' });
  assert.equal(fs.realpathSync(sql('show data_directory')), fs.realpathSync(directory));
  assert.equal(sql('show listen_addresses'), '127.0.0.1');
  sql('CREATE DATABASE umi_core');
  return { sql, local, system: sql('SELECT system_identifier FROM pg_control_system()') };
}
try {
  const version = run('postgres', ['--version']);
  assert.match(version, /PostgreSQL\) 17\./);
  const source = await start('source'), target = await start('restore');
  assert.notEqual(source.system, target.system);
  source.sql("CREATE TABLE public.umi_fixture(id integer PRIMARY KEY, body text NOT NULL); INSERT INTO public.umi_fixture VALUES(1,'synthetic-private-content'),(2,'合成恢复记录'),(3,'');", 'umi_core');
  const compare = "SELECT json_agg(t ORDER BY id)::text FROM public.umi_fixture AS t";
  const before = source.sql(compare, 'umi_core');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
  const publicPem = publicKey.export({ format: 'pem', type: 'spki' });
  const encryptedDir = fs.mkdirSync(path.join(root, 'cloud-ciphertext'), { recursive: true });
  const restoredDir = fs.mkdirSync(path.join(root, 'workstation-restore'), { recursive: true });
  const output = path.join(encryptedDir, 'umi.enc'), restored = path.join(restoredDir, 'verified.dump');
  assert.throws(() => recipient(privateKey.export({ format: 'pem', type: 'pkcs8' })), /PUBLIC_SPKI_ONLY/);
  const job = { exe: exe('pg_dump'), db: 'umi_core', env: source.local, publicPem, recipientPin: recipient(publicPem).pin, output };
  const r = await backup(job);
  assert.deepEqual(fs.readdirSync(encryptedDir), ['umi.enc']);
  assert.equal(fs.readFileSync(output).includes(Buffer.from('synthetic-private-content')), false);
  const open = { privateKey, envelope: output, ciphertextSha256: r.ciphertextSha256, dumpSha256: r.dumpSha256, output: restored };
  await assert.rejects(openBackup({ ...open, privateKey: publicKey }), /LOCAL_PRIVATE_KEY_REQUIRED/);
  await assert.rejects(openBackup({ ...open, dumpSha256: '0'.repeat(64) }), /SOURCE_RECEIPT_MISMATCH/);
  const corrupt = path.join(encryptedDir, 'corrupt.enc'), bytes = fs.readFileSync(output);
  bytes[bytes.length - 1] ^= 1; fs.writeFileSync(corrupt, bytes);
  await assert.rejects(openBackup({ ...open, envelope: corrupt }));
  assert.equal(fs.existsSync(restored), false);
  await assert.rejects(backup({ ...job, db: 'missing_database', output: path.join(encryptedDir, 'failed.enc') }));
  assert.equal(fs.existsSync(path.join(encryptedDir, 'failed.enc')), false);
  await openBackup(open);
  assert.equal(createHash('sha256').update(fs.readFileSync(restored)).digest('hex'), r.dumpSha256);
  run('pg_restore', ['--exit-on-error','--single-transaction','--no-owner','--no-acl','-w','-d','umi_core',restored], { env: target.local });
  assert.equal(target.sql(compare, 'umi_core'), before);
  assert.equal(target.sql("SELECT count(*) FROM pg_constraint WHERE conrelid='umi_fixture'::regclass AND contype='p'", 'umi_core'), '1');
  assert.equal(target.sql('SELECT count(*) FROM umi_fixture', 'umi_core'), '3');
  console.log(JSON.stringify({ version, sourceSystem: source.system, restoreSystem: target.system, rows: 3,
    verifiedRowsSha256: createHash('sha256').update(before).digest('hex'), dumpSha256: r.dumpSha256, ciphertextSha256: r.ciphertextSha256,
    privateKeyInMemory: true, tamperingRejected: true, falseReceiptRejected: true, failedDumpUnpublished: true }));
} finally {
  for (const directory of live.reverse()) run('pg_ctl', ['-D', directory, '-m','fast','-w','stop'], { stdio: 'ignore' });
  assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(temp));
  assert.ok(path.basename(root).startsWith('umi-c062-drill-'));
  fs.rmSync(root, { recursive: true });
}
