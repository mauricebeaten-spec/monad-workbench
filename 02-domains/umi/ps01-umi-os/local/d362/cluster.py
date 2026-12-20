"""Start the bounded local PG17 volume in an isolated Linux network namespace."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import sys
import subprocess
import time

os.setgroups([])
os.setgid(1000)
os.setuid(1000)
os.umask(0o077)
volume = Path('/c02')
store = volume / 'store'
data = volume / 'pgdata'
tools = Path('/usr/lib/postgresql/17/bin')
app = Path('/opt/project/sandbox')
env = {
    'PATH': '/opt/node/bin:/usr/lib/postgresql/17/bin:/usr/bin:/bin',
    'HOME': '/c02', 'LC_ALL': 'C', 'TZ': 'UTC', 'TMPDIR': '/tmp',
    'ESBUILD_BINARY_PATH': '/opt/tools/esbuild-0.28.2',
    'TSX_DISABLE_CACHE': '1', 'NODE_DISABLE_COMPILE_CACHE': '1',
    'STORAGE_BACKEND': 'local', 'MVP06_STORAGE_ROOT': str(store),
    'MVP06_STORAGE_MANIFEST': '/c02/storage.json',
    'MWB_P05_LOCAL_ROOT': '/c02/document-objects',
    'BETTER_AUTH_TELEMETRY': 'false', 'BETTER_AUTH_TELEMETRY_DEBUG': 'false',
    'MWB_PROFILE': 'e2e', 'MWB_P04_TEST_APPROVAL': 'app48',
    'MWB_E2E_WEB_PORT': '60443',
}

def execute(args):
    return subprocess.check_output(list(map(str, args)), env=env, stderr=subprocess.STDOUT)

for directory in [store, store/'logs', store/'temp', store/'runtime',
                  volume/'pgtemp', volume/'pglog', volume/'document-objects']:
    directory.mkdir(exist_ok=True, mode=0o700)
(store/'runtime/capacity.lock').touch(exist_ok=True, mode=0o600)
config = """port = 55455
listen_addresses = '127.0.0.1'
logging_collector = on
log_directory = '/c02/pglog'
unix_socket_directories = '/c02/pgtemp'
log_statement = 'none'
log_min_error_statement = 'panic'
log_parameter_max_length = 0
log_parameter_max_length_on_error = 0
fsync = on
synchronous_commit = on
full_page_writes = on
"""
fresh = not data.exists()
if fresh:
    execute([tools/'initdb', '-D', data, '-U', 'umi', '--auth-local=peer',
             '--auth-host=scram-sha-256', '--encoding=UTF8', '--no-locale'])
    (data/'postgresql.conf').write_text(config)
elif (data/'PG_VERSION').read_text().strip() != '17':
    raise RuntimeError('C02_CLUSTER_VERSION')

system = re.search(rb'Database system identifier:\s*(\d+)', execute([tools/'pg_controldata', data]))[1].decode()
if (data/'postgresql.conf').read_text() != config:
    raise RuntimeError('C02_CLUSTER_CONFIG_CHANGED')
hashes = {name: hashlib.sha256((data/name).read_bytes()).hexdigest() for name in
          ['postgresql.conf', 'postgresql.auto.conf', 'pg_hba.conf', 'pg_ident.conf']}
identity = volume/'identity.json'
if fresh:
    with identity.open('x') as stream:
        json.dump({'system':system, 'hashes':hashes}, stream)
elif json.loads(identity.read_text()) != {'system':system, 'hashes':hashes}:
    raise RuntimeError('C02_CLUSTER_IDENTITY')
dirs = dict(root=store,runtime=store/'runtime',temp=store/'temp',logs=store/'logs',
            pgdata=data,pgtemp=volume/'pgtemp',wal=data/'pg_wal',pglog=volume/'pglog')
manifest = dict(schema='mvp06-linux-storage/v1',root=str(store),uid=os.getuid(),pg_system_id=system,
                pg_config_sha256=hashes,directories={key:dict(path=str(p),identity='%s:%s'%(p.stat().st_dev,p.stat().st_ino)) for key,p in dirs.items()})
(volume/'storage.json').write_text(json.dumps(manifest))
postgres = subprocess.Popen([str(tools/'postgres'), '-D', str(data)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
server = None
def stop(signum, _frame):
    if server and server.poll() is None:
        server.terminate()
for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    signal.signal(sig, stop)
try:
    for _ in range(200):
        if postgres.poll() is not None:
            raise RuntimeError('C02_POSTGRES_FAILED')
        pidfile = data/'postmaster.pid'
        if pidfile.is_file() and 'ready' in pidfile.read_text():
            break
        time.sleep(.1)
    else:
        raise RuntimeError('C02_POSTGRES_TIMEOUT')
    runtime_dir = store/'runtime'
    pending_tmp = runtime_dir/'pg-write.pending.tmp'
    if pending_tmp.is_symlink():
        raise RuntimeError('C02_PENDING_FENCE_SYMLINK')
    if pending_tmp.exists():
        pending_tmp.unlink()
    pending_file = runtime_dir/'pg-write.pending'
    if pending_file.is_symlink():
        raise RuntimeError('C02_PENDING_FENCE_SYMLINK')
    if pending_file.is_file():
        pending_doc = json.loads(pending_file.read_text('utf-8'))
        op_id = pending_doc.get('operation', '')
        if pending_doc.get('schema') != 'p04-pg-admission/v1' or not re.fullmatch(r'[a-f0-9]{32}', op_id):
            raise RuntimeError('C02_PENDING_FENCE_CORRUPT')
        closed_target = runtime_dir/f'pg-{op_id}.closed'
        if closed_target.exists():
            pending_file.unlink()
        else:
            pending_file.chmod(0o600)
            pending_file.replace(closed_target)
    closed_receipts = [
        entry for entry in runtime_dir.iterdir()
        if not entry.is_symlink() and entry.is_file() and re.fullmatch(r'pg-[a-f0-9]{32}\.closed', entry.name)
    ]
    if len(closed_receipts) > 64:
        closed_receipts.sort(key=lambda p: p.stat().st_mtime_ns)
        for old_receipt in closed_receipts[:-64]:
            old_receipt.unlink()
    rt_fd = os.open(str(runtime_dir), os.O_RDONLY)
    try:
        os.fsync(rt_fd)
    finally:
        os.close(rt_fd)
    server = subprocess.Popen(['/opt/node/bin/node', '--import', 'tsx', 'local/d362/workbench.mjs', '--desktop' if sys.argv[1:] == ['desktop'] else '--qa'], env=env, cwd=app)
    raise SystemExit(server.wait())
finally:
    if server and server.poll() is None:
        server.terminate()
        server.wait(20)
    postgres.terminate()
    postgres.wait(30)
