"""Checks shared by the offline PG17 adapters. No domain-specific file roots or business SQL."""
from __future__ import annotations

import ctypes as ct
from ctypes import wintypes as wt
import importlib.util
from pathlib import Path
import re
import struct

_spec = importlib.util.spec_from_file_location("local_storage",Path(__file__).with_name("storage.py"))
core = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(core)
require, Refusal = core.require, core.Refusal

WALSIZE = 1 << 24
NEEDED = {*(n+"/" for n in core.PG_AREAS), "base/1/PG_VERSION","global/pg_control",
          "pg_wal/archive_status/","pg_wal/summaries/","pg_multixact/members/","pg_multixact/offsets/",
          "pg_logical/mappings/","pg_logical/snapshots/","pg_xact/0000",*(core.PG_TOP-{"postmaster.pid"})}


class Process(ct.Structure):
    _fields_ = [("size",wt.DWORD),("usage",wt.DWORD),("pid",wt.DWORD),("heap",ct.c_size_t),
                ("module",wt.DWORD),("threads",wt.DWORD),("parent",wt.DWORD),("priority",wt.LONG),
                ("flags",wt.DWORD),("name",wt.WCHAR*260)]


def any_postgres():
    # Deliberately conservative. Do not inspect connection details or command lines.
    kernel = ct.WinDLL("kernel32",use_last_error=True)
    kernel.CreateToolhelp32Snapshot.restype = wt.HANDLE
    handle = kernel.CreateToolhelp32Snapshot(2,0)
    require(handle not in {None,0,wt.HANDLE(-1).value}, "PROCESS_STATUS_UNKNOWN")
    try:
        proc = Process()
        proc.size = ct.sizeof(proc)
        ok = kernel.Process32FirstW(wt.HANDLE(handle),ct.byref(proc))
        require(ok, "PROCESS_STATUS_UNKNOWN")
        while ok:
            if proc.name.casefold() in {"postgres.exe","pg_ctl.exe","initdb.exe"}:
                return True
            ok = kernel.Process32NextW(wt.HANDLE(handle),ct.byref(proc))
        require(ct.get_last_error()==18, "PROCESS_STATUS_UNKNOWN")
        return False
    finally:
        kernel.CloseHandle(wt.HANDLE(handle))


def marker_fields(raw,relative,source=None):
    lines = raw.splitlines()
    require(len(raw)<=2048 and len(lines)>=4 and re.fullmatch(rb"[1-9][0-9]{0,9}",lines[0])
            and int(lines[0])<=0xffffffff and re.fullmatch(rb"[1-9][0-9]{8,10}",lines[2])
            and re.fullmatch(rb"[1-9][0-9]{0,4}",lines[3]) and int(lines[3])<=65535,"MARKER_INVALID")
    try:
        path = lines[1].decode("utf-8").replace("\\","/")
    except UnicodeDecodeError:
        raise Refusal("MARKER_INVALID") from None
    require(re.fullmatch("[A-Za-z]:/[^:]+",path) and path.casefold().endswith("/"+relative.casefold())
            and not set(path[3:].split("/")) & {"",".",".."},"MARKER_PATH")
    core.safe_name(path[3:])
    if source is not None:
        require(path.casefold()==source.as_posix().casefold(),"MARKER_PATH")
    return int(lines[0]),int(lines[3])


def allowed(tail):
    # Only this directory entry is normal after a completed disk sort. No children are allowed.
    if tail in NEEDED or tail in ("postmaster.pid","base/pgsql_tmp/"):
        return True
    return re.fullmatch(
        r"base/[1-9][0-9]*/|(?:base/[1-9][0-9]*|global)/(?:PG_VERSION|pg_filenode\.map|pg_internal\.init|"
        r"[0-9]+(?:_fsm|_vm|_init)?(?:\.[0-9]+)?)|global/config_exec_params|pg_stat/pgstat\.stat|"
        r"pg_logical/replorigin_checkpoint|pg_(?:xact|subtrans|multixact/(?:members|offsets))/[0-9A-F]{4,12}|"
        r"pg_wal/[0-9A-F]{24}",tail)


def crc32c(data):
    crc = 0xffffffff
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = (crc >> 1) ^ (0x82f63b78 if crc & 1 else 0)
    return crc ^ 0xffffffff


def mappings(archive,prefix):
    names = {n[len(prefix):] for n in archive.namelist() if n.startswith(prefix)}
    dbs = {int(n.split("/")[1]) for n in names if re.fullmatch(r"base/[0-9]+/",n)}
    require({1,4,5}<=dbs and dbs-{1,4,5},"APPLICATION_DIRECTORY_REQUIRED")
    for folder in ["global/",*(f"base/{n}/" for n in dbs)]:
        if folder!="global/":
            require(folder+"PG_VERSION" in names and archive.read(prefix+folder+"PG_VERSION").strip()==b"17",
                    "DATABASE_VERSION")
        name = folder+"pg_filenode.map"
        require(name in names, "MISSING_RELMAP")
        raw = archive.read(prefix+name)
        require(len(raw)==524 and struct.unpack_from("<I",raw,520)[0]==crc32c(raw[:520]),"RELMAP_CRC")
        magic,count = struct.unpack_from("<II",raw)
        require(magic==0x592717 and 1<=count<=64,"RELMAP_FORMAT")
        items = dict(struct.iter_unpack("<II",raw[8:8+count*8]))
        required = {1260,1262} if folder=="global/" else {1249,1259}
        require(len(items)==count and required<=items.keys()
                and all(folder+str(number) in names for number in items.values())
                and all(archive.getinfo(prefix+folder+str(items[k])).file_size>=8192 for k in required),
                "MISSING_RELATION")


def check_wal(archive,prefix,timeline,system,point,redo,checkpoint,clean):
    def segment(number):
        name = prefix+f"pg_wal/{timeline:08X}{number//256:08X}{number%256:08X}"
        require(name in archive.NameToInfo and archive.getinfo(name).file_size==WALSIZE,"REDO_MISSING")
        with archive.open(name) as stream:
            magic,flags,tli,address,ident,size,block = struct.unpack("<HHIQ8xQII",stream.read(40))
        require(magic==0xd116 and flags&2 and (tli,address,ident,size,block)==
                (timeline,number*WALSIZE,system,WALSIZE,8192),"WAL_MISMATCH")
        return name

    def record(pos,length):
        # PG17 checkpoint records are at most 114 bytes. Respect the header of a continuation page.
        require(pos%8==0 and pos%8192>=(40 if pos//8192%2048==0 else 24),"RECORD_POSITION")
        number,offset = divmod(pos,WALSIZE)
        first = min(length,8192-offset%8192)
        with archive.open(segment(number)) as stream:
            page = offset-offset%8192
            stream.seek(page)
            magic,flags,tli,address = struct.unpack("<HHIQ",stream.read(16))
            require(magic==0xd116 and bool(flags&2)==(page==0)
                    and tli==timeline and address==number*WALSIZE+page,"RECORD_PAGE")
            stream.seek(offset)
            data = stream.read(first)
        if first<length:
            number,offset = divmod(pos+first,WALSIZE)
            with archive.open(segment(number)) as stream:
                stream.seek(offset)
                header = stream.read(24 if offset else 40)
                magic,flags,tli,address,remaining = struct.unpack_from("<HHIQI",header)
                require(magic==0xd116 and flags&1 and bool(flags&2)==(offset==0) and tli==timeline and address==pos+first
                        and remaining==length-first,"CONTINUATION_PAGE")
                data += stream.read(remaining)
        require(len(data)==length and struct.unpack_from("<I",data)[0]==length and data[17]==0 and
                struct.unpack_from("<I",data,20)[0]==crc32c(data[24:]+data[:20]),"WAL_RECORD_CRC")
        return data

    require(0<redo<=point and point//WALSIZE-redo//WALSIZE<core.MAX_BYTES//WALSIZE,"WAL_RANGE")
    for number in range(redo//WALSIZE,point//WALSIZE+1):
        segment(number)
    primary = record(point,114)
    require(primary[16] in (0,16) and primary[24:]==b"\xff\x58"+checkpoint,"WAL_CHECKPOINT")
    if point==redo:
        require(primary[16]==0,"SHUTDOWN_RECORD_MISMATCH")
    else:
        require(not clean and primary[16]==16 and record(redo,30)[16]==0xe0,"REDO_RECORD_MISMATCH")


def cluster(archive,prefix,*,pending=False):
    # PG17 x64, little endian. Refuse other layouts and segment sizes.
    # See catalog/pg_control.h and access/xlog_internal.h in REL_17_STABLE.
    require(archive.read(prefix+"PG_VERSION").strip()==b"17","PG_VERSION")
    ctrl = archive.read(prefix+"global/pg_control")
    require(len(ctrl)==8192 and struct.unpack_from("<I",ctrl,288)[0]==crc32c(ctrl[:288]),"CONTROL_CRC")
    ident,version,catalog,state,point,redo,timeline = struct.unpack_from("<QIII12xQQI",ctrl)
    require(ident and version==1700 and catalog==202406281 and timeline>=1
            and struct.unpack_from("<I4xII",ctrl,216)==(8192,8192,WALSIZE),"UNSUPPORTED_LAYOUT")
    require(state==(6 if pending else 1),"SHUTDOWN_MISMATCH")
    # This supported layout already requires segment 0000. A name alone cannot prove a page exists.
    state_file = prefix+"pg_xact/0000"
    require(state_file in archive.NameToInfo,"XACT_STATE")
    length = archive.getinfo(state_file).file_size
    require(8192<=length<=32*8192 and length%8192==0,"XACT_STATE")
    mappings(archive,prefix)
    check_wal(archive,prefix,timeline,ident,point,redo,ctrl[40:128],state==1)
    if pending:
        marker_fields(archive.read(prefix+"postmaster.pid"),prefix[:-1])
    return ident


def sidecar(raw):
    try:
        doc = core.document(raw)
    except (ValueError,RecursionError):
        raise Refusal("SIDECAR_INVALID") from None
    require(isinstance(doc,(dict,list)),"SIDECAR_INVALID")
    pending = [doc]
    while pending:
        obj = pending.pop()
        if isinstance(obj,dict):
            require(not any(re.search(r"pass(word|wd)?$|api[_-]?key|authorization|credential|secret|access[_-]?token|"
                                      r"private[_-]?key|refresh[_-]?token",k,re.I) for k in obj),"SIDECAR_RESTRICTED")
            pending.extend(obj.values())
        elif isinstance(obj,list):
            pending.extend(obj)
