"""Offline D362 snapshot. Local Windows only. Never mounts, starts WSL, or writes a live path.

The encrypted image and sidecar are one publication unit. The optional binding
check reads one separately managed key, never archived or returned.
"""
from __future__ import annotations

import ctypes as ct
from datetime import datetime, timezone
import hashlib
import hmac
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import uuid
import zipfile


def sibling(name):
    spec = importlib.util.spec_from_file_location(name,Path(__file__).with_name(name+".py"))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


try:
    _kernel = Path(__file__).absolute().parents[2]/"01-kernel/local-recovery/pg17.py"
    _spec = importlib.util.spec_from_file_location("physical_pg17",_kernel)
    pg = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(pg)
    locked = sibling("private_backup_io")
    ext = sibling("umi_ext4_check")
    core, require, Refusal = pg.core, pg.require, pg.Refusal
    IMAGE_BYTES = ext.SIZE
    PartialCopy = locked.PartialCopy
except (ImportError,OSError,SyntaxError,IndexError,AttributeError):
    if __name__=="__main__":
        print('{"error":"RECOVERY_TOOLS_INCOMPLETE"}')
        sys.exit(2)
    raise


BASE = "02-domains/umi/ps01-umi-os"
VOL = BASE+"/.local-c02-workbench"
IMAGE = VOL+"/umi-d362-pg17.ext4"
SIDE = BASE+"/.local-c02"
PG = SIDE+"/pgdata/"
MARKER = SIDE+"/cluster-binding"
STATE = SIDE+"/state/"
CHUNK = 4*1024**2
MAGIC = b"MONADUM1"
FILE = r"umi-cold-([0-9]{8}T[0-9]{6}Z)-[a-f0-9]{12}\.enc"
TMP = r"\.umi-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp"
STATE_JSON = (r"(?:owner|preferences|legacy-(?:covered-all|scope-owner|scope-pending|sync-status)"
              r"|run-[a-z0-9_-]{1,48}|task-[a-f0-9]{64}|decision-[a-f0-9]{24})\.json")


def idle(root):
    ports = core.listeners()
    require(ports.isdisjoint({4349,4351,15459,15461,15463,15465}) and not pg.any_postgres(),
            "APPLICATION_BUSY")
    core.directory(root/VOL)
    core.directory(root/(SIDE+"/pgdata"))
    try:
        (root/(PG+"postmaster.pid")).lstat()
    except FileNotFoundError:
        return
    raise Refusal("PID_MARKER_PRESENT")


def capacity():
    memory = (ct.c_uint64*8)()
    memory[0] = 64
    require(ct.WinDLL("kernel32").GlobalMemoryStatusEx(ct.byref(memory)) and
            memory[2]>=6*1024**3 and memory[4]>=6*1024**3,"INSUFFICIENT_FREE_MEMORY")


def member(name):
    core.safe_name(name)
    if name in (IMAGE,MARKER,STATE,PG):
        return
    if name.startswith(STATE):
        item = name[len(STATE):]
        require(re.fullmatch(STATE_JSON,item) or re.fullmatch(TMP,item),"UNKNOWN_RUNTIME_FILE")
        return
    require(name.startswith(PG) and name!=PG+"postmaster.pid" and pg.allowed(name[len(PG):]),
            "UNSUPPORTED_DATA_FILE")


def names(items):
    require(0<len(items)<=core.MAX_ENTRIES,"INVENTORY_LIMIT")
    present = set()
    for name in items:
        member(name)
        key = name.removesuffix("/").casefold()
        require(key not in present,"DUPLICATE_MEMBER")
        present.add(key)
    entries = set(items)
    require({IMAGE,MARKER,PG,STATE,STATE+"owner.json"}<=entries and
            all(PG+tail in entries for tail in pg.NEEDED),"INCOMPLETE_PAIR")
    for name in items:
        if name not in (IMAGE,MARKER,STATE,PG):
            require(name.removesuffix("/").rsplit("/",1)[0]+"/" in entries,"MISSING_PARENT")


def inventory(root):
    core.directory(root/VOL)
    core.directory(root/SIDE)
    pending = [root/p for p in (PG,STATE,MARKER,IMAGE)]
    entries,total = {},0
    while pending:
        path = pending.pop()
        folder = stat.S_ISDIR(path.lstat().st_mode)
        meta = core.local(path,folder)
        name = path.relative_to(root).as_posix()+("/" if folder else "")
        member(name)
        entries[name] = core.identity(meta)
        require(len(entries)<=core.MAX_ENTRIES,"INVENTORY_LIMIT")
        if folder:
            pending.extend(path.iterdir())
        elif name==IMAGE:
            require(meta.st_size==IMAGE_BYTES,"EXT_SIZE")
        else:
            total += meta.st_size
            require(total<=core.MAX_BYTES,"SIZE_LIMIT")
    names(list(entries))
    return entries


def read_sources(root,expected,archive=None):
    # Do not pin or freeze production files. Recheck every identity, then every byte.
    without = {k:v for k,v in expected.items() if k!=IMAGE}
    side_hash = core.read_tree(root,without,archive)
    path = root/IMAGE
    core.directory(path.parent)
    def unchanged(meta):
        require(meta.st_nlink==1 and core.identity(meta)==expected[IMAGE],"VOLUME_CHANGED")
    unchanged(core.local(path,False))
    sha = hashlib.sha256()
    with path.open("rb") as src:
        unchanged(os.fstat(src.fileno()))
        dest = archive.open(IMAGE,"w") if archive is not None else None
        try:
            left = IMAGE_BYTES
            while left:
                part = src.read(min(CHUNK,left))
                require(part,"VOLUME_TRUNCATED")
                sha.update(part)
                if dest is not None:
                    require(dest.write(part)==len(part),"WRITE_INCOMPLETE")
                left -= len(part)
            require(not src.read(1),"VOLUME_GROWING")
        finally:
            if dest is not None:
                dest.close()
        unchanged(os.fstat(src.fileno()))
    unchanged(core.local(path,False))
    return summary(sha.hexdigest(),side_hash)


def summary(volume_hash,side_hash):
    return core.summary([(IMAGE,IMAGE_BYTES,volume_hash),(SIDE,0,side_hash)])


def check_state(name,data):
    item = name[len(STATE):]
    if item=="owner.json":
        try:
            owner = core.document(data)
        except (ValueError,RecursionError):
            raise Refusal("INVALID_OWNER") from None
        require(isinstance(owner,str) and re.fullmatch(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}",owner),
                "INVALID_OWNER")
    elif item=="legacy-covered-all.json":
        require(data.strip()==b"true","INVALID_SCOPE")
    else:
        pg.sidecar(data)


def check_binding(root,archive):
    # Matches identity() in local/c02-inbox.mjs. Do not enumerate or copy keys.
    private = core.directory(root/"05-ops/secrets")
    seed = core.checked_bytes(private/"umi-c02-shadow.env",69)
    require(re.fullmatch(rb"SQ6=[A-F0-9]{64}",seed),"BINDING_SEED")
    tag = hmac.new(seed,archive.read(PG+"global/pg_control")[:8],"sha256")
    for name in ("PG_VERSION","postgresql.conf","postgresql.auto.conf","pg_ident.conf","pg_hba.conf"):
        tag.update(archive.read(PG+name))
    require(hmac.compare_digest(tag.hexdigest().encode(),archive.read(MARKER)),"BINDING_MISMATCH")


def validate(archive,*,capture=False):
    names(archive.namelist())
    total,dirs = 0,0
    for entry in archive.infolist():
        name = entry.filename
        require(name==entry.orig_filename and entry.compress_type==zipfile.ZIP_DEFLATED and
                not entry.flag_bits and not (entry.is_dir() and entry.file_size),"INVALID_MEMBER")
        dirs += entry.is_dir()
        if name==IMAGE:
            require(entry.file_size==IMAGE_BYTES,"EXT_SIZE")
        else:
            total += entry.file_size
            require(total<=core.MAX_BYTES,"SIZE_LIMIT")
            if name.startswith(STATE):
                require(entry.file_size<=8_000_000,"STATE_LIMIT")
    rows,state,pending = [],0,0
    for entry in archive.infolist():
        name = entry.filename
        if name==IMAGE:
            continue
        content = archive.read(entry)
        require(len(content)==entry.file_size,"SIZE_MISMATCH")
        if name==MARKER:
            require(re.fullmatch(rb"[a-f0-9]{64}",content),"BINDING_FORMAT")
        elif name.startswith(STATE) and name!=STATE:
            if name.endswith(".tmp"):
                # Interrupted state writes may be empty or partial. Preserve bytes, never apply.
                pending += 1
            else:
                check_state(name,content)
                state += 1
        elif re.search(r"/(?:global|base/[0-9]+)/[0-9]+(?:_(?:fsm|vm|init))?(?:\.[0-9]+)?$",name):
            require(len(content)%8192==0,"TRUNCATED_RELATION")
        rows.append((name,len(content),core.digest(content)))
    windows = pg.cluster(archive,PG)
    capacity()
    image = bytearray(IMAGE_BYTES)
    with archive.open(IMAGE) as f:
        for position in range(0,IMAGE_BYTES,CHUNK):
            size = min(IMAGE_BYTES-position,CHUNK)
            chunk = f.read(size)
            require(len(chunk)==size,"VOLUME_TRUNCATED")
            image[position:position+size] = chunk
        require(not f.read(1),"VOLUME_GROWING")
    linux = ext.inspect(image,pg,capture=capture)
    require(linux!=windows,"DUPLICATED_CLUSTER")
    result = dict(status="OFFLINE_PAIR", clusters=2, volume_bytes=IMAGE_BYTES,
                  state_files=state, pending_files=pending, files=len(rows)+1-dirs, directories=dirs,
                  source_bytes=total+IMAGE_BYTES,tree_sha256=summary(core.digest(image),core.summary(rows)))
    return result,image


def private_copy(root,archive,report,image):
    runtime = core.directory(root/"06-runtime")
    require(shutil.disk_usage(runtime).free>report["source_bytes"]*2+core.MAX_BYTES,"INSUFFICIENT_SPACE")
    target = runtime/("umi-copy-"+uuid.uuid4().hex)
    work = target.with_suffix(".incomplete")
    limit = 32000 if core.long_paths() else 244
    require(all(len(str(work/n).encode("utf-16-le"))//2<=limit for n in archive.namelist()),
            "RESTORE_PATH_LIMIT")
    def verify(path):
        require(read_sources(path,inventory(path))==report["tree_sha256"],"RESTORE_MISMATCH")
    with locked.private_tree(root,target,verify) as (work,mkdir):
        for folder in ("06-runtime","06-runtime/shadow",BASE,VOL,SIDE):
            core.directory((work/folder).parent)
            mkdir(work/folder)
        for name in sorted(archive.namelist()):
            path = work/name
            core.directory(path.parent)
            if name.endswith("/"):
                mkdir(path)
            else:
                locked.new_bytes(path,image if name==IMAGE else archive.read(name))
        verify(work)
    return target.relative_to(root).as_posix()


def inspect_wire(wire,name,*,restore_to=None,bind_to=None,capture=False):
    require(wire.startswith(MAGIC) and 12<len(wire)<=core.MAX_ENVELOPE and
            int.from_bytes(wire[8:12],"big")==len(wire)-12,"INVALID_ENVELOPE")
    clear = core.dpapi(wire[12:],True)
    boundary = MAGIC+name.encode("ascii")+b"\0"
    require(clear.startswith(boundary) and len(clear)<=core.MAX_BYTES,"SCOPE_MISMATCH")
    require(restore_to is None or restore_to==bind_to,"COPY_REQUIRES_BINDING")
    with zipfile.ZipFile(io.BytesIO(clear[len(boundary):]),"r") as archive:
        report,image = validate(archive,capture=capture)
        if bind_to is not None:
            check_binding(bind_to,archive)
            report["windows_binding_verified"] = True
        if restore_to is not None:
            report["copy"] = private_copy(restore_to,archive,report,image)
        return report


def open_bundle(root,name,sha256,*,restore=False,bind=False,capture_checks=False):
    core.platform_required()
    require(re.fullmatch(FILE,name) and re.fullmatch("[0-9a-f]{64}",sha256),"INVALID_REFERENCE")
    core.local_volume(root)
    folder = core.directory(root/core.ARCHIVES)
    capacity()
    wire = core.checked_bytes(folder/name,core.MAX_ENVELOPE)
    require(core.digest(wire)==sha256,"HASH_MISMATCH")
    result = inspect_wire(wire,name,restore_to=root if restore else None,
                          bind_to=root if bind or restore else None,capture=capture_checks)
    return dict(file=name,sha256=sha256,**result)


class Limited(io.BytesIO):
    def write(self,data):
        require(self.tell()+len(data)<=core.MAX_BYTES-len(MAGIC),"COMPRESSED_SIZE_LIMIT")
        return super().write(data)


def capture(root,*,check_window=None):
    core.platform_required()
    core.local_volume(root)
    folder = core.directory(root/core.ARCHIVES)
    idle(root)
    capacity()
    before = inventory(root)
    require(shutil.disk_usage(folder).free>core.MAX_ENVELOPE+core.MAX_BYTES,"INSUFFICIENT_SPACE")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    target = folder/("umi-cold-"+stamp+"-"+uuid.uuid4().hex[:12]+".enc")
    boundary = MAGIC+target.name.encode("ascii")+b"\0"
    with Limited() as buffer:
        with zipfile.ZipFile(buffer,"w",compression=zipfile.ZIP_DEFLATED,compresslevel=1) as archive:
            original = read_sources(root,before,archive)
        idle(root)
        require(buffer.tell()+len(boundary)<=core.MAX_BYTES,"COMPRESSED_SIZE_LIMIT")
        cipher = core.dpapi(boundary+buffer.getvalue(),False)
    wire = MAGIC+len(cipher).to_bytes(4,"big")+cipher
    del cipher
    require(len(wire)<=core.MAX_ENVELOPE,"ENVELOPE_LIMIT")
    sha256 = core.digest(wire)

    def verify_saved(saved):
        report = inspect_wire(saved,target.name,capture=True)
        require(report["tree_sha256"]==original,"ARCHIVE_MISMATCH")
        require(inventory(root)==before and read_sources(root,before)==original and
                inventory(root)==before,"SOURCE_CHANGED")
        idle(root)
        return report

    report = locked.publish(target,wire,verify_saved,restricted=True,check_window=check_window)
    return dict(file=target.name,sha256=sha256,**report)


def serial(report):
    """The CLI capture line, canonicalized independently of its line endings."""
    fields = {"file","sha256","status","clusters","volume_bytes","state_files",
              "pending_files","files","directories","source_bytes","tree_sha256"}
    require(set(report)==fields,"UNEXPECTED_RECEIPT")
    return (json.dumps(report,sort_keys=True)+"\n").encode("ascii")


def record(root,name,sha256,capture_sha256,*,check_window=None):
    """Re-read the encrypted pair and append only the matching, verified summary."""
    core.platform_required()
    core.local_volume(root)
    require(re.fullmatch(FILE,name) and re.fullmatch("[0-9a-f]{64}",sha256)
            and re.fullmatch("[0-9a-f]{64}",capture_sha256),"INVALID_REFERENCE")
    home = core.directory(root/core.ARCHIVES)
    reports = core.directory(home/"drill-reports")
    stem = name.removesuffix(".enc")
    receipt = reports/(stem+".receipt.json")
    staging = reports/(stem+".receipt.partial.json")
    with locked.restricted_read(home/name) as recheck, locked.parents(reports):
        require(not os.path.lexists(receipt) and not os.path.lexists(staging),"RECEIPT_EXISTS")
        verified = open_bundle(root,name,sha256,capture_checks=True)
        raw = serial(verified)
        require(core.digest(raw)==capture_sha256,"CAPTURE_MISMATCH")

        def checked(data):
            require(data==raw and core.document(data)==verified,"RECEIPT_MISMATCH")
            return verified

        return locked.new_bytes(staging,raw,promote=receipt,validate=checked,
                                restricted=True,final_check=recheck,check_window=check_window)


def main():
    root = Path(__file__).absolute().parents[2]
    args = sys.argv[1:]
    try:
        if args==["capture"]:
            report = capture(root)
        elif len(args)==4 and args[0]=="record":
            report = record(root,args[1],args[2],args[3])
        elif len(args)==3 and args[0] in ("verify","verify-local-binding"):
            report = open_bundle(root,args[1],args[2],bind=args[0]=="verify-local-binding")
        elif len(args)==4 and args[0]=="verify-local-binding" and args[3]=="--stage-private-copy":
            report = open_bundle(root,args[1],args[2],restore=True,bind=True)
        else:
            raise Refusal("BAD_USAGE")
        print(json.dumps(report,sort_keys=True))
        return 0
    except PartialCopy as exc:
        print(json.dumps({"error":"PRIVATE_COPY_INCOMPLETE","inspect_private_directory":exc.relative}))
    except locked.OutputUncertain:
        print('{"error":"NEW_FILE_REQUIRES_INSPECTION"}')
    except Refusal as exc:
        print(json.dumps({"error":str(exc)}))
    except Exception:
        print('{"error":"ARCHIVE_CHECK_FAILED"}')
    return 2


if __name__=="__main__":
    sys.exit(main())
