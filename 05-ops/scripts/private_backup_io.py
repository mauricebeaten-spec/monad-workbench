"""Handle-bound Windows output for a local archive and a fresh, private rehearsal tree."""
from __future__ import annotations

from contextlib import contextmanager, ExitStack
import ctypes as ct
from ctypes import wintypes as wt
import hashlib
import os
from pathlib import Path
import stat
import sys

READ_ATTRIBUTES = 0x80
LIST_DIRECTORY = 1
READ_CONTROL = 0x20000
DELETE = 0x10000
DIRECTORY = 0x02000000
NO_FOLLOW = 0x00200000
CREATE_NEW, OPEN_EXISTING = 1, 3


def expect(valid):
    if not valid:
        raise OSError("PRIVATE_BACKUP_IO_REFUSED")


def libraries():
    expect(os.name=="nt" and ct.sizeof(ct.c_void_p)==8 and sys.version_info>=(3,12,4))
    kernel = ct.WinDLL("kernel32",use_last_error=True)
    kernel.CreateFileW.restype = wt.HANDLE
    kernel.CreateFileW.argtypes = [wt.LPCWSTR,wt.DWORD,wt.DWORD,ct.c_void_p,wt.DWORD,wt.DWORD,wt.HANDLE]
    return kernel


def check_handle(kernel,h,path):
    result = ct.create_unicode_buffer(32768)
    n = kernel.GetFinalPathNameByHandleW(h,result,len(result),0)
    expect(0<n<len(result) and result.value.casefold()==("\\\\?\\"+str(path)).casefold())


def private_acl(kernel,h):
    # CPython's private 0700 directory on supported Windows versions.
    acl = ct.WinDLL("advapi32")
    desc = ct.c_void_p()
    txt = wt.LPWSTR()
    try:
        expect(acl.GetSecurityInfo(h,1,4,None,None,None,None,ct.byref(desc))==0)
        expect(acl.ConvertSecurityDescriptorToStringSecurityDescriptorW(desc,1,4,ct.byref(txt),None))
        # Windows may reorder the three full-control ACEs.
        grants = txt.value.removeprefix("D:P").split(")")
        expect(txt.value.startswith("D:P(") and grants[-1]=="" and
               sorted(grants[:-1]) in (["(A;OICI;FA;;;BA","(A;OICI;FA;;;OW"],
                                       ["(A;OICI;FA;;;BA","(A;OICI;FA;;;OW","(A;OICI;FA;;;SY"]))
    finally:
        if txt:
            kernel.LocalFree(ct.cast(txt,ct.c_void_p))
        if desc:
            kernel.LocalFree(desc)


def rename(kernel,h,target):
    class Rename(ct.Structure):
        _fields_ = [("replace",wt.DWORD),("root",wt.HANDLE),("length",wt.DWORD),("name",wt.WCHAR*1)]

    encoded = str(target).encode("utf-16-le")
    buf = ct.create_string_buffer(ct.sizeof(Rename)+len(encoded))
    info = Rename.from_buffer(buf)
    info.length = len(encoded)
    ct.memmove(ct.addressof(buf)+Rename.name.offset,encoded,len(encoded))
    # ReplaceIfExists and RootDirectory remain zero.
    expect(kernel.SetFileInformationByHandle(h,3,buf,len(buf)))


@contextmanager
def pinned(path,*,private=False,publish=False):
    kernel = libraries()
    before = path.lstat()
    expect(stat.S_ISDIR(before.st_mode) and not before.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    flags = LIST_DIRECTORY | READ_ATTRIBUTES | (READ_CONTROL if private else 0) | (DELETE if publish else 0)
    raw = kernel.CreateFileW(str(path),flags,1 if private else 3,None,OPEN_EXISTING,DIRECTORY|NO_FOLLOW,None)
    expect(raw not in {None,0,wt.HANDLE(-1).value})
    h = wt.HANDLE(raw)
    try:
        check_handle(kernel,h,path)
        expect(os.path.samestat(before,path.lstat()))
        if private:
            private_acl(kernel,h)
        yield h
    finally:
        kernel.CloseHandle(h)


@contextmanager
def parents(path):
    expect(path.is_absolute() and len(path.anchor)==3 and ".." not in path.parts)
    with ExitStack() as stack:
        for part in [*reversed(path.parents),path]:
            if part!=Path(path.anchor):
                stack.enter_context(pinned(part))
        yield


def _sid_text(kernel, acl, sid):
    value = wt.LPWSTR()
    try:
        expect(acl.ConvertSidToStringSidW(sid,ct.byref(value)))
        return value.value
    finally:
        if value:
            kernel.LocalFree(ct.cast(value,ct.c_void_p))


def _current_user(kernel, acl):
    # This tool runs under the interactive user's DPAPI identity.
    token = wt.HANDLE()
    expect(acl.OpenProcessToken(wt.HANDLE(-1),8,ct.byref(token)))
    try:
        length = wt.DWORD()
        acl.GetTokenInformation(token,1,None,0,ct.byref(length))
        expect(0 < length.value <= 65536)
        buf = ct.create_string_buffer(length.value)
        expect(acl.GetTokenInformation(token,1,buf,len(buf),ct.byref(length)))
        user = ct.c_void_p.from_buffer(buf)
        return _sid_text(kernel,acl,user)
    finally:
        kernel.CloseHandle(token)


# Protected DACL. OWNER RIGHTS is tied to the checked file owner. No inherited
# permissions and no open interval between file creation and a later ACL edit.
_GRANTS = ("(A;;FA;;;OW)", "(A;;FA;;;SY)", "(A;;FA;;;BA)")


def _restricted_create(kernel, path):
    class SecurityAttributes(ct.Structure):
        _fields_ = (("length",wt.DWORD),("descriptor",ct.c_void_p),("inherit",wt.BOOL))
    acl = ct.WinDLL("advapi32")
    policy = "O:"+_current_user(kernel,acl)+"D:P"+"".join(_GRANTS)
    desc = ct.c_void_p()
    try:
        expect(acl.ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wt.LPCWSTR(policy),1,ct.byref(desc),None))
        attrs = SecurityAttributes(ct.sizeof(SecurityAttributes),desc,False)
        return kernel.CreateFileW(str(path),0xC0000000|DELETE,0,ct.byref(attrs),
                                  CREATE_NEW,NO_FOLLOW,None)
    finally:
        if desc:
            kernel.LocalFree(desc)


def file_acl(kernel,h):
    acl = ct.WinDLL("advapi32")
    owner, desc = ct.c_void_p(),ct.c_void_p()
    text = wt.LPWSTR()
    try:
        expect(acl.GetSecurityInfo(h,1,5,ct.byref(owner),None,None,None,ct.byref(desc))==0)
        expect(_sid_text(kernel,acl,owner)==_current_user(kernel,acl))
        expect(acl.ConvertSecurityDescriptorToStringSecurityDescriptorW(desc,1,4,ct.byref(text),None))
        policy = text.value
        for ace in _GRANTS:
            expect(policy.count(ace)==1)
            policy = policy.replace(ace,"")
        expect(policy=="D:P")
    finally:
        if text:
            kernel.LocalFree(ct.cast(text,ct.c_void_p))
        if desc:
            kernel.LocalFree(desc)


@contextmanager
def restricted_read(path):
    """Hold a private, single-link file read-only across verification and publication."""
    import msvcrt
    kernel = libraries()
    with parents(path.parent):
        before = path.lstat()
        expect(stat.S_ISREG(before.st_mode) and before.st_nlink==1
               and not before.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
        raw = kernel.CreateFileW(str(path),0x80000000,1,None,OPEN_EXISTING,NO_FOLLOW,None)
        expect(raw not in {None,0,wt.HANDLE(-1).value})
        h = wt.HANDLE(raw)
        try:
            fd = msvcrt.open_osfhandle(raw,os.O_BINARY|os.O_RDONLY)
        except BaseException:
            kernel.CloseHandle(h)
            raise
        try:
            def check():
                check_handle(kernel,h,path)
                meta = os.fstat(fd)
                expect(os.path.samestat(before,meta) and meta.st_nlink==1
                       and os.path.samestat(meta,path.lstat()))
                file_acl(kernel,h)
            check()
            # Callers publishing a dependent file must recheck inside its
            # rollback window, while both handles are still open.
            yield check
        finally:
            try:
                os.close(fd)
            except OSError as exc:
                raise OutputUncertain() from exc


class OutputUncertain(OSError):
    def __init__(self):
        super().__init__("NEW_FILE_REQUIRES_INSPECTION")


def _mark_for_delete(kernel,handle):
    disposition = wt.BOOLEAN(1)
    return bool(kernel.SetFileInformationByHandle(handle,4,ct.byref(disposition),ct.sizeof(disposition)))


def new_bytes(path,data,*,promote=None,validate=None,restricted=False,final_check=None,check_window=None):
    """Create exclusively. Never clean up or publish by reopening a path."""
    import msvcrt
    kernel = libraries()
    expect(check_window is None or (promote is not None and restricted and callable(check_window)))
    if restricted:
        raw = _restricted_create(kernel,path)
    else:
        raw = kernel.CreateFileW(str(path),0xC0000000|DELETE,0,None,CREATE_NEW,NO_FOLLOW,None)
    expect(raw not in {None,0,wt.HANDLE(-1).value})
    h = wt.HANDLE(raw)
    fd, done, report = None, False, None
    try:
        fd = msvcrt.open_osfhandle(raw,os.O_BINARY|os.O_RDWR)
        # Keep the native handle until the stream has also closed cleanly.
        with os.fdopen(fd,"w+b",closefd=False) as stream:
            check_handle(kernel,h,path)
            meta = os.fstat(fd)
            expect(stat.S_ISREG(meta.st_mode) and not meta.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
                   and meta.st_nlink==1 and meta.st_size==0)
            if restricted:
                file_acl(kernel,h)
            expect(stream.write(data)==len(data))
            stream.flush()
            os.fsync(fd)
            expect(os.fstat(fd).st_nlink==1)
            if promote is not None:
                expect(promote.parent==path.parent and validate is not None)
                stream.seek(0)
                saved = stream.read(len(data)+1)
                expect(saved==data)
                report = validate(saved)
                digest = hashlib.sha256(saved).digest()
                del saved
                if check_window is not None:
                    # An extra veto only. A missing answer, False or an exception
                    # must unwind the new output before the handle is released.
                    expect(check_window(promote.name,dict(report)) is True)
                check_handle(kernel,h,path)
                expect(os.fstat(fd).st_nlink==1)
                rename(kernel,h,promote)
                check_handle(kernel,h,promote)
                if restricted:
                    file_acl(kernel,h)
                stream.seek(0)
                expect(hashlib.sha256(stream.read(len(data)+1)).digest()==digest)
        if check_window is not None:
            expect(check_window(promote.name,dict(report)) is True)
            check_handle(kernel,h,promote)
            expect(os.fstat(fd).st_nlink==1)
            file_acl(kernel,h)
        if final_check is not None:
            final_check()
        done = True
        return report
    finally:
        try:
            if not done and not _mark_for_delete(kernel,h):
                raise OutputUncertain()
        finally:
            try:
                if fd is None:
                    expect(kernel.CloseHandle(h))
                else:
                    os.close(fd)
            except OSError as exc:
                raise OutputUncertain() from exc


def publish(target,wire,validate,*,restricted=False,check_window=None):
    with parents(target.parent):
        return new_bytes(target.with_suffix(".partial.enc"),wire,promote=target,validate=validate,
                         restricted=restricted,check_window=check_window)


class PartialCopy(OSError):
    def __init__(self,path):
        super().__init__("PRIVATE_COPY_INCOMPLETE")
        self.relative = path


@contextmanager
def private_tree(root,target,verify=None):
    """Pin each new private directory until the last file has been checked."""
    work = target.with_suffix(".incomplete")
    kernel = libraries()
    with parents(work.parent):
        work.mkdir(mode=0o700)
        current = work
        try:
            with pinned(work,private=True,publish=True) as top:
                with ExitStack() as stack:
                    def mkdir(path):
                        path.mkdir(mode=0o700)
                        stack.enter_context(pinned(path,private=True))
                    yield work,mkdir
                check_handle(kernel,top,work)
                rename(kernel,top,target)
                current = target
                check_handle(kernel,top,target)
                if verify is not None:
                    verify(target)
        except Exception:
            raise PartialCopy(current.relative_to(root).as_posix()) from None
