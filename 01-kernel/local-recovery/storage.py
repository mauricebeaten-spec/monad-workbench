"""Bounded reads of offline local files. No application paths or restore destinations."""
from __future__ import annotations

import ctypes as ct
from ctypes import wintypes as wt
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import stat
import sys

ARCHIVES = Path("05-ops/backups")
MAX_BYTES = 512 * 1024 * 1024
MAX_ENVELOPE = MAX_BYTES + 32 * 1024 * 1024
MAX_ENTRIES = 25_000
PG_AREAS = {"base","global","pg_commit_ts","pg_dynshmem","pg_logical","pg_multixact","pg_notify",
            "pg_replslot","pg_serial","pg_snapshots","pg_stat","pg_stat_tmp","pg_subtrans",
            "pg_tblspc","pg_twophase","pg_wal","pg_xact"}
PG_TOP = {"PG_VERSION","pg_hba.conf","pg_ident.conf","postgresql.auto.conf","postgresql.conf",
          "postmaster.pid","postmaster.opts"}


class Refusal(Exception):
    """Only constant reason codes are safe to print."""


def require(ok, code="UNSAFE_PATH"):
    if not ok:
        raise Refusal(code)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def platform_required():
    require(os.name == "nt" and sys.version_info >= (3, 12, 4) and ct.sizeof(ct.c_void_p) == 8,
            "WINDOWS_PYTHON_3_12_4_X64_REQUIRED")


class Blob(ct.Structure):
    _fields_ = [("length", wt.DWORD), ("ptr", ct.c_void_p)]


def dpapi(data, decrypt):
    # CurrentUser only. No machine-wide scope, key file, password parameter or UI.
    source = Blob(len(data), ct.cast(ct.c_char_p(data),ct.c_void_p))
    result = Blob()
    lib = ct.WinDLL("crypt32")
    fn = lib.CryptUnprotectData if decrypt else lib.CryptProtectData
    ok = fn(ct.byref(source), None, None, None, None, 1, ct.byref(result))
    require(ok, "DPAPI_AUTHENTICATION_FAILED" if decrypt else "DPAPI_UNAVAILABLE")
    try:
        return ct.string_at(result.ptr, result.length)
    finally:
        if decrypt:
            ct.memset(result.ptr, 0, result.length)
        ct.WinDLL("kernel32").LocalFree(ct.c_void_p(result.ptr))


def process_live(pid):
    kernel = ct.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = wt.HANDLE
    handle = kernel.OpenProcess(0x00100000, False, wt.DWORD(pid))  # SYNCHRONIZE
    if not handle:
        require(ct.get_last_error() == 87, "PROCESS_STATUS_UNKNOWN")
        return False
    try:
        # A retained handle can outlive a terminated process. Only a signaled
        # process handle proves exit. Unknown results and access errors refuse.
        status = kernel.WaitForSingleObject(wt.HANDLE(handle),0)
        require(status in (0,258), "PROCESS_STATUS_UNKNOWN")
        return status==258
    finally:
        kernel.CloseHandle(wt.HANDLE(handle))


def listeners():
    # Windows MIB_TCP[6]TABLE_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER.
    # Read only the local port column. No probes, sockets or remote requests.
    query = ct.WinDLL("iphlpapi").GetExtendedTcpTable
    result = set()
    for family, width, offset in ((2,24,8),(23,56,20)):
        size = wt.DWORD()
        for _ in range(4):
            require(size.value <= 16*1024*1024, "LISTENERS_UNAVAILABLE")
            buf = ct.create_string_buffer(size.value) if size.value else None
            rc = query(buf,ct.byref(size),False,family,3,0)
            if rc == 122:
                continue
            require(rc == 0 and buf and len(buf)>=4, "LISTENERS_UNAVAILABLE")
            count = int.from_bytes(buf[:4],"little")
            require(4+count*width <= len(buf), "LISTENERS_UNAVAILABLE")
            for i in range(count):
                start = 4 + i*width + offset
                result.add(int.from_bytes(buf[start:start+2],"big"))
            break
        else:
            raise Refusal("LISTENERS_UNAVAILABLE")
    return result


def safe_name(name):
    require(isinstance(name,str) and 0 < len(name) <= 640 and "\\" not in name and "\0" not in name)
    for part in name.removesuffix("/").split("/"):
        require(part and len(part.encode("utf-16-le"))//2 <= 255 and not part.endswith((".", " ")) and
                not re.search(r'[\x00-\x1f<>:"|?*]',part))
        reserved = getattr(os.path,"isreserved",None)
        require(not (reserved(part) if reserved else PureWindowsPath(part).is_reserved()))
        require(not re.search(r"(^|\.)(env|pgpass)(\.|$)|\.(pem|key|pfx|dpapi|pkcs12|p12|ppk|kdbx)$|"
                              r"^id_(rsa|dsa|ecdsa|ed25519)|secret|password|passwd|api[-_]?key|credential|"
                              r"(^|[-_.])token([-_.]|$)|^\.git$",part,re.I),"EXCLUDED_CONTENT")


def local(path, directory):
    return checked_local(path.lstat(), directory)


def checked_local(info, directory):
    require(not (info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT))
    require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    return info


def local_volume(path):
    drive = path.anchor
    kernel = ct.WinDLL("kernel32")
    flags = wt.DWORD()
    require(len(drive)==3 and kernel.GetDriveTypeW(drive)==3 and
            kernel.GetVolumeInformationW(drive,None,0,None,None,ct.byref(flags),None,0)
            and flags.value & 8, "LOCAL_ACL_VOLUME_REQUIRED")


def long_paths():
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,r"SYSTEM\CurrentControlSet\Control\FileSystem") as key:
            return winreg.QueryValueEx(key,"LongPathsEnabled")[0] == 1
    except OSError:
        return False


def directory(path, *, tracked=None):
    require(path.is_absolute() and not path.drive.startswith("\\") and ".." not in path.parts)
    for part in [*reversed(path.parents),path]:
        info = local(part, True)
        if tracked and part in tracked:
            require_identity(tracked[part], identity(info), "ancestor", True)
    return path


def identity(meta):
    return meta.st_dev,meta.st_ino,meta.st_size,meta.st_mtime_ns


class SourceChange(Refusal):
    """Report only where a sample disagreed, never a name or either value."""
    def __init__(self, point, folder, fields):
        super().__init__("SOURCE_CHANGED")
        self.point = point
        self.kind = "directory" if folder else "file"
        self.fields = fields


def require_identity(expected, observed, point, folder=False):
    if expected != observed:
        keys = ("device", "inode", "size", "mtime")
        fields = tuple(k for k,x,y in zip(keys,expected,observed) if x!=y)
        raise SourceChange(point, folder, fields or ("metadata",))


def checked_bytes(path, limit, expected=None):
    before = local(path, False)
    require(before.st_size <= limit, "SIZE_LIMIT")
    baseline = identity(before)
    if expected is not None:
        require_identity(expected, baseline, "preopen")
    with path.open("rb") as stream:
        actual = os.fstat(stream.fileno())
        require_identity(baseline, identity(actual), "handle")
        if actual.st_nlink != 1:
            raise SourceChange("handle", False, ("links",))
        result = stream.read(before.st_size+1)
    after = local(path, False)
    require_identity(baseline, identity(after), "finish")
    if len(result) != before.st_size:
        raise SourceChange("finish", False, ("read",))
    return result


def summary(items):
    # Tuple of path, byte length, content SHA-256. Empty folders are significant.
    return digest(json.dumps(sorted(items),separators=(",",":"),ensure_ascii=False).encode())


def read_tree(root, expected, dest=None, *, check_zip=None, pinned=None):
    items = []
    if pinned and not pinned.keys() <= expected.keys():
        raise SourceChange("reference", False, ("members",))
    tracked = {root/k:v for k,v in expected.items() if k.endswith("/")}
    for name in sorted(expected):
        path = root/name
        directory(path.parent, tracked=tracked)
        folder = name.endswith("/")
        require_identity(expected[name], identity(local(path,folder)), "entry", folder)
        data = b"" if folder else checked_bytes(path,MAX_BYTES,expected[name])
        if not folder and len(data) != expected[name][2]:
            raise SourceChange("finish", False, ("read",))
        fingerprint = digest(data)
        if pinned and name in pinned and pinned[name]!=fingerprint:
            raise SourceChange("reference", folder, ("digest",))
        items.append((name,len(data),fingerprint))
        if dest is not None:
            if name.lower().endswith(".zip"):
                require(check_zip is not None,"UNEXPECTED_ARCHIVE")
                check_zip(data)
            dest.writestr(name,data)
    return summary(items)


def document(raw):
    def distinct(pairs):
        result = dict(pairs)
        require(len(result)==len(pairs), "DUPLICATE_JSON_KEY")
        return result

    def invalid(_):
        raise Refusal("INVALID_JSON_NUMBER")

    return json.loads(raw,object_pairs_hook=distinct,parse_constant=invalid)
