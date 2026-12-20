#!/usr/bin/python3
"""Linux implementation of the existing PG lease wire protocol.

No provisioning, RecoverPg, journal initialization, approval executor or migration entry.
All missing identity/capacity/data evidence fails closed. Same uid and root are
trusted, as in the accepted Windows user/SYSTEM/Administrators model.
"""
import ctypes
import errno
import fcntl
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import time
import uuid

PG_RESERVE = 16777216
FILE_BUDGET = 65536
APP_BUDGET = 2147483648
FREE_RESERVE = 268435456
INSTANCE = 'f7fa9e7e-2b73-464a-981e-985c6aa4c3ed'
PREFIX = 'p01-' + INSTANCE.replace('-', '')
COMPACT_PREFIX = 'p01c-'
COMPACT_MARKER = COMPACT_PREFIX + 'v1'
COMPACT_STATUS = {'DELETED': b'D', 'SKIPPED': b'S', 'FAILED': b'F'}
JOURNAL_BYTE_BUDGET = 10000
JOURNAL_ENTRY_BUDGET = 64
COMPACT_PAIR_BUDGET = 4096
COMPACT_BYTE_BUDGET = 262144
FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC


class JournalCapacity(ValueError):
    """A complete pair cannot fit. The current journal has not been changed."""


def need(ok, code):
    if not ok:
        raise ValueError(code)


def pairs(values):
    result = {}
    for k, v in values:
        need(k not in result, 'STORAGE_DUPLICATE_FIELD')
        result[k] = v
    return result


def decode(raw):
    return json.loads(raw, object_pairs_hook=pairs,
                      parse_constant=lambda _: need(False, 'STORAGE_JSON_NUMBER'))


def compact(value):
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False)


def valid_uuid(value):
    need(isinstance(value, str) and re.fullmatch('[a-f0-9-]{36}', value), 'JOURNAL_ID_CONTRACT')
    parsed = uuid.UUID(value)
    need(str(parsed) == value and parsed.int != 0, 'JOURNAL_ID_CONTRACT')


def journal_head(raw):
    head = decode(raw)
    need(list(head) == ['id','seq','hash'] and type(head['seq']) is int and 0 <= head['seq'] <= 64, 'JOURNAL_HEAD_CONTRACT')
    valid_uuid(head['id'])
    need(head['hash'] == 'GENESIS' if head['seq'] == 0 else isinstance(head['hash'],str) and re.fullmatch('[a-f0-9]{64}',head['hash']), 'JOURNAL_HEAD_HASH')
    need(compact(head) == raw, 'JOURNAL_HEAD_CANONICAL')
    return head


def journal_event(raw):
    event = decode(raw)
    result = event.get('kind') == 'RESULT'
    fields = ['kind','operation','record','space','actor'] + (['status'] if result else []) + ['seq','previous','hash']
    need(event.get('kind') in ('INTENT','RESULT') and list(event) == fields, 'JOURNAL_EVENT_FIELDS')
    for key in ('operation','record','space','actor'):
        valid_uuid(event[key])
    need(type(event['seq']) is int and 1 <= event['seq'] <= 64, 'JOURNAL_SEQ_RANGE')
    need(not result or event['status'] in ('DELETED','SKIPPED','FAILED'), 'JOURNAL_STATUS_CONTRACT')
    need(compact(event) == raw, 'JOURNAL_EVENT_CANONICAL')
    body = {k:v for k,v in event.items() if k != 'hash'}
    need(hashlib.sha256(compact(body).encode()).hexdigest() == event['hash'], 'JOURNAL_EVENT_HASH')
    return event


def identity(fd):
    s = os.fstat(fd)
    return str(s.st_dev) + ':' + str(s.st_ino)


def safe_stat(fd, directory):
    s = os.fstat(fd)
    need((stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode)), 'STORAGE_OBJECT_TYPE')
    need(s.st_uid in (0, os.getuid()) and not s.st_mode & 0o022, 'STORAGE_OWNER_OR_MODE')
    if not directory:
        need(s.st_nlink == 1 and not s.st_mode & 0o077, 'STORAGE_FILE_PROTECTION')
    return s


def absolute_dir(name):
    need(name.startswith('/') and name == os.path.normpath(name), 'STORAGE_PATH_CONTRACT')
    fd = os.open('/', FLAGS | os.O_DIRECTORY)
    try:
        safe_stat(fd, True)
        for part in name.split('/')[1:]:
            if not part:
                continue
            child = os.open(part, FLAGS | os.O_DIRECTORY, dir_fd=fd)
            try:
                safe_stat(child, True)
            except BaseException:
                os.close(child)
                raise
            os.close(fd)
            fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise


def read_at(parent, leaf, maximum):
    need('/' not in leaf and leaf not in ('', '.', '..'), 'STORAGE_LEAF_CONTRACT')
    fd = os.open(leaf, FLAGS, dir_fd=parent)
    try:
        before = safe_stat(fd, False)
        need(0 < before.st_size <= maximum, 'STORAGE_FILE_LIMIT')
        value = os.read(fd, maximum + 1)
        after = os.fstat(fd)
        need(len(value) == before.st_size == after.st_size and
             before.st_ino == after.st_ino and before.st_mtime_ns == after.st_mtime_ns,
             'STORAGE_READ_CHANGED')
        return value
    finally:
        os.close(fd)


def load_manifest(filename):
    parent = absolute_dir(os.path.dirname(filename))
    try:
        return decode(read_at(parent, os.path.basename(filename), 16384).decode('utf-8'))
    finally:
        os.close(parent)


def move_noreplace(parent, source, target):
    # Linux renameat2 atomically publishes the SAME inode and never replaces.
    libc = ctypes.CDLL(None, use_errno=True)
    fn = libc.renameat2
    fn.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    fn.restype = ctypes.c_int
    if fn(parent, os.fsencode(source), parent, os.fsencode(target), 1) != 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))
    os.fsync(parent)


def capacity_timeout_snapshot(fd, shared):
    # Diagnostics only, after the unchanged five-second lock deadline.
    started = time.monotonic()
    ident = os.fstat(fd)
    capture = 'CAPACITY_LOCK_SNAPSHOT_%X_%X' % (os.getpid(), time.monotonic_ns())
    result = {'schema':'capacity-lock-timeout/v1', 'capture_code':capture,
              'reader_pid':os.getpid(), 'requested_mode':'READ' if shared else 'WRITE',
              'device_major':os.major(ident.st_dev), 'device_minor':os.minor(ident.st_dev),
              'inode':ident.st_ino, 'at':time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
              'monotonic_ns':str(time.monotonic_ns()), 'status':'CAPTURED', 'holders':[]}
    def listed():
        with open('/proc/locks', 'rb') as source:
            raw = source.read(1048577)
        if len(raw) > 1048576:
            result['status'] = 'PARTIAL'
            raw = raw[:1048576].rsplit(b'\n', 1)[0]
        found = []
        for line in raw.decode('ascii', errors='replace').splitlines():
            fields = line.split()
            if len(fields) < 6 or fields[1] != 'FLOCK' or fields[3] != 'WRITE':
                continue
            address = fields[5].split(':')
            if len(address) == 3 and (int(address[0],16),int(address[1],16),int(address[2])) == (os.major(ident.st_dev),os.minor(ident.st_dev),ident.st_ino):
                found.append(int(fields[4]))
        return found
    try:
        for holder in listed():
            if len(result['holders']) >= 4 or time.monotonic()-started > .05:
                result['status'] = 'PARTIAL'
                break
            item = {'pid':holder, 'mode':'WRITE', 'lock_type':'FLOCK', 'metadata':'UNAVAILABLE',
                    'cmdline':['<redacted>']}
            result['holders'].append(item)
            try:
                prefix = '/proc/' + str(holder)
                with open(prefix+'/stat','r') as source:
                    before = source.read(4096).rsplit(')',1)[1].split()
                with open(prefix+'/cmdline','rb') as source:
                    command = source.read(4097)
                need(len(command) <= 4096, 'DIAGNOSTIC_CMDLINE_LIMIT')
                args = command.rstrip(b'\0').split(b'\0')
                item.update(ppid=int(before[1]),uid=os.stat(prefix).st_uid,start_ticks=before[19],
                            cmdline_sha256=hashlib.sha256(command).hexdigest())
                # Only the exact known helper command gets a fixed, redacted template.
                expected = [os.fsencode(os.path.abspath(__file__)), os.fsencode(sys.argv[1]), os.fsencode(sys.argv[2])]
                if len(args) == 5 and args[1] == b'-I' and args[2:] == expected:
                    item['cmdline'] = ['python3','-I','local-storage.py','<manifest>','<storage_root>']
                with open(prefix+'/stat','r') as source:
                    after = source.read(4096).rsplit(')',1)[1].split()
                item['metadata'] = 'VERIFIED_SAME_PROCESS' if before[19] == after[19] else 'PID_CHANGED'
            except (OSError,ValueError,IndexError):
                item['metadata'] = 'EXITED_OR_UNREADABLE'
        current = listed()
        for item in result['holders']:
            item['listed_on_recheck'] = item['pid'] in current
        if not result['holders'] and result['status'] == 'CAPTURED':
            result['status'] = 'NO_HOLDER_AT_CAPTURE'
    except Exception:
        result['status'] = 'UNAVAILABLE'
    result['capture_elapsed_ms'] = round((time.monotonic()-started)*1000,3)
    return result


class Storage:
    def __init__(self, manifest, root):
        self.fds = {}
        self.lock = None
        self.operation = None
        self.pending_id = None
        try:
            self.m = load_manifest(manifest)
            need(self.m.get('schema') == 'mvp06-linux-storage/v1' and self.m.get('root') == root,
                 'STORAGE_MANIFEST_CONTRACT')
            need(self.m.get('uid') == os.getuid() and os.getuid() != 0, 'STORAGE_RUNTIME_UID')
            need(self.m.get('pg_system_id') and re.fullmatch(r'[0-9]{16,20}', self.m['pg_system_id']),
                 'PG_INSTANCE_IDENTITY_REQUIRED')
            need(set(self.m['directories']) == {'root', 'runtime', 'temp', 'logs', 'pgdata', 'wal', 'pgtemp', 'pglog'},
                 'STORAGE_DIRECTORY_CONTRACT')
            for key, item in self.m['directories'].items():
                need(item['path'] == root if key == 'root' else True, 'STORAGE_ROOT_CHANGED')
                if key in ('runtime', 'temp', 'logs'):
                    need(item['path'] == root + '/' + key, 'STORAGE_DIRECTORY_SCOPE')
                self.fds[key] = absolute_dir(item['path'])
                need(identity(self.fds[key]) == item['identity'], 'STORAGE_DIRECTORY_CHANGED')
            self.revalidate()
            # Existing instance only. No initdb or namespace switch is provided.
            need(read_at(self.fds['pgdata'], 'PG_VERSION', 16).strip() == b'17', 'PG_VERSION_REFUSED')
            self.check_pg_identity()
            self.check_pg_files()
            self.check_pg_process()
        except BaseException:
            self.dispose()
            raise

    def check_pg_identity(self):
        # Use the installed PG17 tool, not a manifest's assertion of identity.
        tool = '/usr/lib/postgresql/17/bin/pg_controldata'
        st = os.stat(tool, follow_symlinks=False)
        need(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022, 'PG_CONTROL_TOOL_REFUSED')
        result = subprocess.run([tool, self.m['directories']['pgdata']['path']],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=5, check=True,
                                env={'PATH':'/usr/bin:/bin', 'LC_ALL':'C'}, close_fds=True)
        need(len(result.stdout) <= 32768, 'PG_CONTROL_OUTPUT_LIMIT')
        match = re.search(rb'^Database system identifier:\s*([0-9]+)\s*$', result.stdout, re.MULTILINE)
        need(match and match[1].decode() == self.m['pg_system_id'], 'PG_SYSTEM_ID_CHANGED')

    def check_pg_files(self):
            # Audit/configuration receipts must pin actual config bytes. No
            # includes, external archive destinations or implicit path fallback.
            hashes = self.m.get('pg_config_sha256', {})
            need(set(hashes) == {'postgresql.conf', 'postgresql.auto.conf', 'pg_hba.conf', 'pg_ident.conf'}, 'PG_CONFIG_HASH_REQUIRED')
            text = ''
            for name, expected in hashes.items():
                raw = read_at(self.fds['pgdata'], name, FILE_BUDGET)
                need(hashlib.sha256(raw).hexdigest() == expected, 'PG_CONFIG_CHANGED')
                if name.startswith('postgresql.'):
                    text += raw.decode('utf-8') + '\n'
            settings = {}
            for line in text.splitlines():
                line = line.strip()
                if not line or line.startswith('#'):
                    continue
                need(not re.match(r'include(?:_if_exists|_dir)?\b', line), 'PG_EXTERNAL_CONFIG_REFUSED')
                match = re.fullmatch(r"([a-z_]+)\s*=\s*(?:'([^'\\]*)'|([a-z0-9_., -]+))\s*(?:#.*)?", line)
                need(match, 'PG_CONFIG_SYNTAX_REFUSED')
                settings[match[1]] = (match[2] if match[2] is not None else match[3]).strip()
            pgdata = self.m['directories']['pgdata']['path']
            for key in ('data_directory', 'hba_file', 'ident_file'):
                expected = pgdata if key == 'data_directory' else pgdata + ('/pg_hba.conf' if key == 'hba_file' else '/pg_ident.conf')
                need(key not in settings or settings[key] == expected, 'PG_CONFIG_PATH_ESCAPE')
            need(settings.get('port') == '55455' and settings.get('listen_addresses') in ('localhost', '127.0.0.1'), 'PG_LOCAL_BINDING_REQUIRED')
            need(settings.get('logging_collector') == 'on' and settings.get('log_directory') == self.m['directories']['pglog']['path'], 'PG_LOG_ESCAPE')
            need(settings.get('unix_socket_directories') == self.m['directories']['pgtemp']['path'], 'PG_SOCKET_PATH_ESCAPE')
            for key in ('fsync', 'full_page_writes', 'synchronous_commit'):
                need(settings.get(key, 'on') == 'on', 'PG_DURABILITY_REFUSED')
            for key in ('archive_mode', 'archive_command', 'archive_library', 'external_pid_file', 'default_tablespace', 'temp_tablespaces', 'shared_preload_libraries', 'session_preload_libraries', 'local_preload_libraries'):
                need(settings.get(key, 'off' if key == 'archive_mode' else '') == ('off' if key == 'archive_mode' else ''), 'PG_EXTERNAL_OUTPUT_REFUSED')
            need(os.path.realpath(pgdata + '/pg_wal') == self.m['directories']['wal']['path'], 'PG_WAL_ESCAPE')
            tbl = os.open('pg_tblspc', FLAGS | os.O_DIRECTORY, dir_fd=self.fds['pgdata'])
            try:
                need(not os.listdir(tbl), 'PG_EXTERNAL_TABLESPACE_REFUSED')
            finally:
                os.close(tbl)

    def check_pg_process(self):
        lines = read_at(self.fds['pgdata'], 'postmaster.pid', 4096).decode('ascii').splitlines()
        need(len(lines) >= 6 and lines[0].isdigit() and lines[1] == self.m['directories']['pgdata']['path'] and lines[3] == '55455', 'PG_PROCESS_IDENTITY')
        process = '/proc/' + lines[0]
        need(os.stat(process).st_uid == os.getuid() and os.readlink(process + '/exe') == '/usr/lib/postgresql/17/bin/postgres', 'PG_PROCESS_IDENTITY')
        with open(process + '/cmdline', 'rb') as f:
            args = f.read(8193).split(b'\0')
        # Reject command-line config overrides, even if config files are pinned.
        need(args == [b'/usr/lib/postgresql/17/bin/postgres', b'-D', os.fsencode(lines[1]), b''], 'PG_PROCESS_ARGUMENTS')
        with open(process + '/stat', 'r', encoding='ascii') as f:
            fields = f.read(4096).rsplit(')', 1)[1].split()
        with open('/proc/stat', 'r', encoding='ascii') as f:
            boot = next(int(line.split()[1]) for line in f if line.startswith('btime '))
        started = boot + int(fields[19]) / os.sysconf('SC_CLK_TCK')
        need(lines[2].isdigit() and abs(started - int(lines[2])) < 3, 'PG_PROCESS_CREATION_TIME')

    def revalidate(self):
        pg_devices = set()
        for key, fd in self.fds.items():
            safe_stat(fd, True)
            item = self.m['directories'][key]
            probe = absolute_dir(item['path'])
            try:
                need(identity(fd) == identity(probe) == item['identity'], 'STORAGE_DIRECTORY_CHANGED')
            finally:
                os.close(probe)
            if key in ('pgdata', 'wal', 'pgtemp', 'pglog'):
                pg_devices.add(os.fstat(fd).st_dev)
        need(len(pg_devices) == 1, 'PG_STORAGE_VOLUME_ESCAPE')
        volume = os.fstatvfs(self.fds['pgdata'])
        # The old 2 GiB physical gate is NOT replaced by an application counter.
        need(0 < volume.f_blocks * volume.f_frsize <= APP_BUDGET, 'PG_PHYSICAL_CAPACITY_BOUNDARY_NOT_ESTABLISHED')

    def measure(self, fd, device, depth=0, counter=None):
        counter = [0] if counter is None else counter
        need(depth <= 12, 'STORAGE_DEPTH_LIMIT')
        total = 0
        for name in os.listdir(fd):
            counter[0] += 1
            need(counter[0] <= 32768, 'STORAGE_ENTRY_LIMIT')
            try:
                child = os.open(name, FLAGS | os.O_NONBLOCK, dir_fd=fd)
            except OSError as error:
                try:
                    parent = os.readlink('/proc/self/fd/' + str(fd))
                    error.lease_object_role = 'runtime' if parent == self.m['directories']['runtime']['path'] else 'storage_entry'
                    error.lease_fingerprint = hashlib.sha256(os.fsencode(parent) + b'\0' + os.fsencode(name)).hexdigest()[:16]
                    error.lease_stage = 'measure_open'
                except Exception:
                    pass
                raise
            try:
                s = os.fstat(child)
                need(s.st_dev == device and (stat.S_ISDIR(s.st_mode) or stat.S_ISREG(s.st_mode)), 'STORAGE_OBJECT_ESCAPE')
                safe_stat(child, stat.S_ISDIR(s.st_mode))
                total += self.measure(child, device, depth + 1, counter) if stat.S_ISDIR(s.st_mode) else s.st_size
                need(total <= APP_BUDGET, 'TOTAL_STORAGE_BUDGET')
            finally:
                os.close(child)
        return total

    def check_capacity(self, journal_bytes=0, journal_entries=0):
        self.revalidate()
        used = self.measure(self.fds['root'], os.fstat(self.fds['root']).st_dev, counter=[journal_entries])
        available = os.fstatvfs(self.fds['root'])
        need(available.f_bavail * available.f_frsize >= FREE_RESERVE + PG_RESERVE + journal_bytes, 'STORAGE_CAPACITY_INSUFFICIENT')
        pg_available = os.fstatvfs(self.fds['pgdata'])
        need(pg_available.f_bavail * pg_available.f_frsize >= FREE_RESERVE + PG_RESERVE, 'STORAGE_CAPACITY_INSUFFICIENT')
        need(used + PG_RESERVE + journal_bytes <= APP_BUDGET, 'TOTAL_STORAGE_BUDGET')

    def publish(self, leaf, content):
        need(0 < len(content) <= FILE_BUDGET, 'SESSION_FILE_LIMIT')
        parent = self.fds['runtime']
        temp = leaf + '.tmp'
        fd = os.open(temp, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=parent)
        try:
            before = identity(fd)
            view = memoryview(content)
            while view:
                n = os.write(fd, view)
                need(n > 0, 'SESSION_SHORT_WRITE')
                view = view[n:]
            os.fsync(fd)
            os.lseek(fd, 0, os.SEEK_SET)
            need(os.read(fd, len(content) + 1) == content and identity(fd) == before, 'SESSION_READBACK')
            self.revalidate()
            move_noreplace(parent, temp, leaf)
            need(identity(fd) == before, 'SESSION_COMMIT_ID_CHANGED')
            return before
        finally:
            os.close(fd)

    def acquire_capacity_lock(self, shared=False):
        need(self.lock is None, 'CAPACITY_LOCK_ALREADY_HELD')
        fd = os.open('capacity.lock', os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=self.fds['runtime'])
        self.lock = fd
        safe_stat(fd, False)
        # Other processes use the same lock. Wait only before any pending
        # publication, with the existing five-second admission queue budget.
        deadline = time.monotonic() + 5
        while True:
            try:
                fcntl.flock(fd, (fcntl.LOCK_SH if shared else fcntl.LOCK_EX) | fcntl.LOCK_NB)
                break
            except OSError as error:
                error.lease_stage = 'capacity_lock_flock'
                if error.errno not in (errno.EACCES, errno.EAGAIN):
                    raise
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    failure = ValueError('PG_CAPACITY_LOCK_TIMEOUT')
                    try:
                        failure.lock_snapshot = capacity_timeout_snapshot(fd, shared)
                    except Exception:
                        pass
                    raise failure from error
                time.sleep(min(0.05, remaining))
        self.lock_id = identity(fd)

    def begin(self, request):
        need(set(request) == {'mode', 'operation', 'owner', 'seal_key'} and
             re.fullmatch('[a-f0-9]{32}', request['operation']) and
             all(re.fullmatch('[a-f0-9]{64}', request[k]) for k in ('owner', 'seal_key')),
             'PG_OPERATION_ID')
        self.acquire_capacity_lock()
        # Any previous possibly-started write or interrupted publication blocks.
        need(not any(n in os.listdir(self.fds['runtime']) for n in ('pg-write.pending', 'pg-write.pending.tmp')), 'PG_WRITE_RECOVERY_REQUIRED')
        self.check_capacity()
        content = compact({'schema':'p04-pg-admission/v1', 'operation':request['operation'], 'reserved_bytes':str(PG_RESERVE)}).encode()
        self.pending_id = self.publish('pg-write.pending', content)
        self.operation = request['operation']

    def check(self):
        need(self.lock is not None and self.operation, 'PG_ADMISSION_REQUIRED')
        lock = os.open('capacity.lock', FLAGS, dir_fd=self.fds['runtime'])
        try:
            need(identity(lock) == identity(self.lock) == self.lock_id, 'CAPACITY_LOCK_CHANGED')
        finally:
            os.close(lock)
        self.check_capacity()
        self.check_pg_files()
        self.check_pg_process()
        pending = decode(read_at(self.fds['runtime'], 'pg-write.pending', 4096))
        need(pending == {'schema':'p04-pg-admission/v1', 'operation':self.operation, 'reserved_bytes':str(PG_RESERVE)}, 'PG_FENCE_OPERATION')

    def close(self, request):
        need(set(request) == {'mode', 'operation'} and request['operation'] == self.operation, 'PG_FENCE_OPERATION')
        self.check()
        if getattr(self, 'journal_touched', False):
            _, events, total = self.read_journal()
            self.read_compact_journal(events, total)
        fd = os.open('pg-write.pending', FLAGS, dir_fd=self.fds['runtime'])
        try:
            need(identity(fd) == self.pending_id, 'PG_FENCE_ID_CHANGED')
            move_noreplace(self.fds['runtime'], 'pg-write.pending', 'pg-' + self.operation + '.closed')
            need(identity(fd) == self.pending_id, 'PG_FENCE_ID_CHANGED')
        finally:
            os.close(fd)

    def journal_readonly(self, request):
        need(set(request) == {'mode', 'instance'} and request['mode'] == 'journal-readonly' and request['instance'] == INSTANCE, 'JOURNAL_INSTANCE_REFUSED')
        self.acquire_capacity_lock(shared=True)
        need(not any(n in os.listdir(self.fds['runtime']) for n in ('pg-write.pending', 'pg-write.pending.tmp')), 'PG_WRITE_RECOVERY_REQUIRED')
        self.check_capacity()
        return self.journal_contents({'mode':'journal-load', 'instance':request['instance']})

    def journal_load(self, request):
        self.check()
        return self.journal_contents(request, pending=True)

    def journal_contents(self, request, pending=False):
        need(set(request) == {'mode', 'instance'} and request['instance'] == INSTANCE, 'JOURNAL_INSTANCE_REFUSED')
        files, events, total = self.read_journal(pending)
        if self.read_compact_journal(events, total, pending) is not None:
            files['compact-v1'] = '1'
        return files

    def read_journal(self, pending=False):
        result, reserves = {}, {}
        total = 0
        names = [n for n in os.listdir(self.fds['runtime']) if n.startswith(PREFIX)]
        need(len(names) <= 322, 'JOURNAL_ENTRY_BUDGET')
        for name in names:
            need(re.fullmatch(PREFIX + r'(?:\.genesis|-\d{12}\.(?:event|head|reserve))', name), 'JOURNAL_INCOMPLETE')
            raw = read_at(self.fds['runtime'], name, 1536 if name.endswith('.reserve') else 512 if name.endswith('.event') else 256)
            total += len(raw)
            need(total <= JOURNAL_BYTE_BUDGET, 'JOURNAL_BYTE_BUDGET')
            if name.endswith('.reserve'):
                reserves[int(name[len(PREFIX)+1:-8])] = decode(raw.decode('utf-8'))
            else:
                result[name] = raw.decode('utf-8')
        need(result and len(result) <= 129, 'PURGE_JOURNAL_MISSING_OR_STALE')
        need(PREFIX + '.genesis' in result, 'JOURNAL_GENESIS_REQUIRED')
        genesis = journal_head(result[PREFIX + '.genesis'])
        need(genesis['seq'] == 0, 'JOURNAL_GENESIS_INVALID')
        events = {}
        previous = 'GENESIS'
        count = sum(n.endswith('.event') for n in result)
        need(len(result) == 1 + count * 2 and count <= JOURNAL_ENTRY_BUDGET, 'JOURNAL_INCOMPLETE')
        for n in range(1, count + 1):
            stem = PREFIX + '-' + str(n).zfill(12)
            need(stem + '.event' in result and stem + '.head' in result, 'JOURNAL_INCOMPLETE')
            e = journal_event(result[stem + '.event'])
            h = journal_head(result[stem + '.head'])
            need(e['seq'] == n and e['previous'] == previous and h == {'id':genesis['id'],'seq':n,'hash':e['hash']}, 'JOURNAL_CHAIN_MISMATCH')
            previous = e['hash']
            events[n] = e
        for n, record in reserves.items():
            need(set(record) == {'schema','journal','intent','witness'} and record['schema'] == 'p01-capacity/v1' and record['journal'] == genesis['id'], 'JOURNAL_RESERVATION_CONTRACT')
            intent = journal_event(record['intent'])
            witness = journal_head(record['witness'])
            need(n in events and events[n] == intent and intent['kind'] == 'INTENT', 'JOURNAL_INCOMPLETE')
            need(witness == {'id':genesis['id'],'seq':n,'hash':intent['hash']}, 'JOURNAL_WITNESS_BINDING')
            if pending and n == count:
                continue
            need(n + 1 in events and events[n+1]['kind'] == 'RESULT', 'JOURNAL_INCOMPLETE')
            need(all(events[n][k] == events[n+1][k] for k in ('operation','record','space','actor')), 'JOURNAL_RESULT_IDENTITY')
        for n, event in events.items():
            need(n in reserves if event['kind'] == 'INTENT' else n - 1 in reserves, 'JOURNAL_RESERVATION_REQUIRED')
        return result, events, total

    def read_compact_journal(self, events, legacy_bytes, pending=False):
        parent = self.fds['runtime']
        names = {name for name in os.listdir(parent) if name.startswith(COMPACT_PREFIX)}
        if not names:
            return None
        need(COMPACT_MARKER in names and read_at(parent, COMPACT_MARKER, 1) == b'\x01',
             'JOURNAL_COMPACT_MARKER')
        names.remove(COMPACT_MARKER)
        # The predecessor must already be unable to start a legacy pair. Its
        # budget check cannot see this format after a rollback.
        need(JOURNAL_BYTE_BUDGET - legacy_bytes < 256 and events
             and events[len(events)]['kind'] == 'RESULT'
             and any(event.get('status') == 'DELETED' for event in events.values()),
             'JOURNAL_COMPACT_LEGACY_GATE')
        need(len(names) <= 2 * COMPACT_PAIR_BUDGET, 'JOURNAL_ENTRY_BUDGET')
        seal = bytes.fromhex(events[len(events)]['hash'])
        next_pair = 1
        seen = set()
        total = legacy_bytes + 1
        open_intent = None
        while names:
            stem = f'{COMPACT_PREFIX}{next_pair:03d}'
            intent_leaf, result_leaf = stem + '.intent', stem + '.result'
            need(intent_leaf in names, 'JOURNAL_COMPACT_INCOMPLETE')
            intent = read_at(parent, intent_leaf, 32)
            need(len(intent) == 32 and any(intent[:16]) and any(intent[16:]) and intent not in seen,
                 'JOURNAL_COMPACT_INTENT')
            seen.add(intent)
            names.remove(intent_leaf)
            total += len(intent)
            if result_leaf not in names:
                need(pending and not names, 'JOURNAL_COMPACT_INCOMPLETE')
                open_intent = intent
                break
            result = read_at(parent, result_leaf, 17)
            need(len(result) == 17 and result[:1] in COMPACT_STATUS.values()
                 and result[1:] == hashlib.sha256(seal + intent + result[:1]).digest()[:16],
                 'JOURNAL_COMPACT_CHAIN')
            seal = result[1:]
            total += len(result)
            names.remove(result_leaf)
            next_pair += 1
        need(total <= COMPACT_BYTE_BUDGET, 'JOURNAL_BYTE_BUDGET')
        return next_pair, seal, total, open_intent, seen

    def append_compact_journal(self, request):
        self.check()
        kind = request.get('kind')
        fields = {'mode', 'instance', 'kind', 'operation', 'record'}
        need(kind in ('INTENT', 'RESULT') and request['instance'] == INSTANCE
             and set(request) == (fields | {'status'} if kind == 'RESULT' else fields),
             'JOURNAL_COMPACT_REQUEST')
        for key in ('operation', 'record'):
            valid_uuid(request[key])
        intent = uuid.UUID(request['operation']).bytes + uuid.UUID(request['record']).bytes
        _, events, legacy_bytes = self.read_journal()
        state = self.read_compact_journal(events, legacy_bytes, pending=True)
        need(state is not None, 'JOURNAL_COMPACT_MARKER')
        pair, seal, total, open_intent, seen = state
        stem = f'{COMPACT_PREFIX}{pair:03d}'
        if kind == 'INTENT':
            need(open_intent is None and intent not in seen, 'JOURNAL_COMPACT_INCOMPLETE')
            if pair > COMPACT_PAIR_BUDGET:
                raise JournalCapacity('JOURNAL_ENTRY_BUDGET')
            if total + 32 + 17 > COMPACT_BYTE_BUDGET:
                raise JournalCapacity('JOURNAL_BYTE_BUDGET')
            self.check_capacity(journal_bytes=32 + 17, journal_entries=2)
            leaf, data = stem + '.intent', intent
        else:
            status = COMPACT_STATUS.get(request['status'])
            need(open_intent == intent and status is not None, 'JOURNAL_COMPACT_RESULT')
            self.check_capacity(journal_bytes=17, journal_entries=1)
            leaf, data = stem + '.result', status + hashlib.sha256(seal + intent + status).digest()[:16]
        self.journal_touched = True
        self.publish(leaf, data)
        observed = self.read_compact_journal(events, legacy_bytes, pending=kind == 'INTENT')
        need(observed[:4] == (pair, seal, total + len(data), intent) if kind == 'INTENT'
             else observed[:4] == (pair + 1, data[1:], total + len(data), None),
             'JOURNAL_COMPACT_READBACK')
        return {'pair': pair}

    def journal_append(self, request):
        self.check()
        need(set(request) == {'mode', 'instance', 'expected', 'entry', 'witness'}
             and request['instance'] == INSTANCE, 'JOURNAL_INSTANCE_REFUSED')
        files, events, total = self.read_journal(pending=True)
        need(self.read_compact_journal(events, total) is None, 'JOURNAL_COMPACT_REQUIRED')
        seq = len(events) + 1
        if seq > JOURNAL_ENTRY_BUDGET:
            raise JournalCapacity('JOURNAL_ENTRY_BUDGET')
        previous = files[PREFIX+'.genesis'] if seq == 1 else files[f'{PREFIX}-{seq-1:012d}.head']
        old = journal_head(previous)
        need(hashlib.sha256(previous.encode()).hexdigest() == request['expected'], 'JOURNAL_HEAD_CHANGED')
        entry = journal_event(request['entry'])
        head = journal_head(request['witness'])
        need(entry['seq'] == seq and entry['previous'] == old['hash']
             and head == {'id':old['id'],'seq':seq,'hash':entry['hash']}, 'JOURNAL_PUBLICATION_IDENTITY')
        stem = f'{PREFIX}-{seq:012d}'
        new_files = [(stem+'.event', request['entry'].encode()), (stem+'.head', request['witness'].encode())]
        need(len(new_files[0][1]) <= 512 and len(new_files[1][1]) <= 256, 'JOURNAL_FILE_BUDGET')
        prior = events.get(seq - 1)
        if entry['kind'] == 'INTENT':
            need(not prior or prior['kind'] == 'RESULT', 'JOURNAL_INCOMPLETE')
            if seq >= JOURNAL_ENTRY_BUDGET:
                raise JournalCapacity('JOURNAL_ENTRY_BUDGET')
            reserve = compact({'schema':'p01-capacity/v1','journal':old['id'],
                               'intent':request['entry'],'witness':request['witness']}).encode()
            need(len(reserve) <= 1536, 'JOURNAL_FILE_BUDGET')
            new_files.insert(0, (stem+'.reserve', reserve))
            # Reserve the longest valid RESULT and its witness before committing INTENT.
            result = {'kind':'RESULT', **{k:entry[k] for k in ('operation','record','space','actor')},
                      'status':'DELETED','seq':seq+1,'previous':entry['hash']}
            result['hash'] = hashlib.sha256(compact(result).encode()).hexdigest()
            result_witness = compact({'id':old['id'],'seq':seq+1,'hash':result['hash']})
            future_bytes = len(compact(result).encode()) + len(result_witness.encode())
            future_entries = 2
        else:
            need(prior and prior['kind'] == 'INTENT'
                 and all(entry[k] == prior[k] for k in ('operation','record','space','actor')),
                 'JOURNAL_RESULT_IDENTITY')
            future_bytes = 0
            future_entries = 0
        added_bytes = sum(len(data) for _, data in new_files) + future_bytes
        if total + added_bytes > JOURNAL_BYTE_BUDGET:
            raise JournalCapacity('JOURNAL_BYTE_BUDGET')
        self.check_capacity(journal_bytes=added_bytes, journal_entries=len(new_files) + future_entries)
        self.journal_touched = True
        for leaf, data in new_files:
            self.publish(leaf, data)
        _, observed, _ = self.read_journal(pending=entry['kind'] == 'INTENT')
        need(observed.get(seq) == entry, 'JOURNAL_APPEND_READBACK')
        return {'seq':seq}

    def dispose(self):
        # Never remove pending on EOF, error, death, or uncertain completion.
        if self.lock is not None:
            os.close(self.lock)
            self.lock = None
        for fd in self.fds.values():
            os.close(fd)
        self.fds.clear()


def reply(value):
    print(compact(value), flush=True)


def main():
    session = None
    try:
        need(sys.platform == 'linux' and len(sys.argv) == 3, 'LOCAL_STORAGE_REQUIRES_LINUX')
        session = Storage(sys.argv[1], sys.argv[2])
        first = True
        while True:
            raw = sys.stdin.buffer.readline(32770)
            if not raw:
                return 20 if session.operation else 0
            need(len(raw) <= 32768 and raw.endswith(b'\n'), 'STORAGE_REQUEST_LIMIT')
            req = decode(raw.decode('utf-8'))
            mode = req.get('mode')
            if first:
                first = False
                if mode == 'journal-readonly':
                    result = session.journal_readonly(req)
                    reply({'status':'JOURNAL_READ_ONLY', 'result':result})
                    return 0
                if mode == 'physical-check':
                    session.check_capacity()
                    reply({'physical':'PASS'})
                    return 0
                need(mode == 'pg-lease', 'STORAGE_MODE_REFUSED')
                session.begin(req)
                reply({'status':'PG_ADMITTED', 'operation':session.operation, 'reserved_bytes':PG_RESERVE})
            elif mode == 'check':
                need(set(req) == {'mode'}, 'STORAGE_REQUEST_CONTRACT')
                session.check()
                reply({'status':'PG_STEP', 'result':{'status':'PG_CAPACITY_CHECKED'}})
            elif mode == 'close':
                session.close(req)
                reply({'status':'PG_CLOSED'})
                return 0
            elif mode == 'journal-load':
                reply({'status':'PG_STEP', 'result':session.journal_load(req)})
            elif mode in ('journal-append', 'journal-compact-append'):
                try:
                    result = (session.journal_append(req) if mode == 'journal-append'
                              else session.append_compact_journal(req))
                except JournalCapacity as error:
                    reply({'error':str(error)})
                    continue
                reply({'status':'PG_STEP', 'result':result})
            else:
                raise ValueError('LINUX_STORAGE_OPERATION_NOT_IMPLEMENTED')
    except Exception as error:
        # Free-form OSError paths/text never enter application logs or wire.
        code = str(error) if isinstance(error, ValueError) and re.fullmatch('[A-Z][A-Z0-9_]{2,100}', str(error)) else 'STORAGE_IO_ERROR'
        payload = {'error':code}
        if code in ('STORAGE_IO_ERROR', 'PG_CAPACITY_LOCK_TIMEOUT'):
            try:
                native = error.__cause__ if code == 'PG_CAPACITY_LOCK_TIMEOUT' else error
                frames = native.__traceback__
                stage, line = 'unknown', 0
                while frames:
                    if frames.tb_frame.f_code.co_filename == __file__:
                        stage, line = frames.tb_frame.f_code.co_name, frames.tb_lineno
                    frames = frames.tb_next
                stage = getattr(native, 'lease_stage', stage)
                number = native.errno if isinstance(native, OSError) else None
                lock_step = stage == 'capacity_lock_flock'
                scope = os.path.join(sys.argv[2], 'runtime', 'capacity.lock') if lock_step else sys.argv[2]
                payload['linux_io'] = {
                    'errno': number, 'errno_name': errno.errorcode.get(number),
                    'stage': stage, 'line': line,
                    'object_role': getattr(native, 'lease_object_role', 'capacity_lock' if lock_step else 'storage_scope'),
                    'path_fingerprint': getattr(native, 'lease_fingerprint', hashlib.sha256(os.fsencode(scope)).hexdigest()[:16]),
                    'lock_contention': lock_step and number in (errno.EACCES, errno.EAGAIN),
                }
            except Exception:
                pass
        if code == 'PG_CAPACITY_LOCK_TIMEOUT' and hasattr(error, 'lock_snapshot'):
            payload['lock_snapshot'] = error.lock_snapshot
        reply(payload)
        return 20
    finally:
        if session:
            session.dispose()


if __name__ == '__main__':
    sys.exit(main())
