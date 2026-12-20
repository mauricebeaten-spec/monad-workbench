"""An unprivileged, fail-closed Linux parser. Input and result use inherited pipes."""
import codecs
import ctypes
import errno
import io
import json
import os
import platform
import posixpath
import resource
import runpy
import stat
import struct
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

MAX_FILE = 50 * 1024 * 1024
MAX_EXPANDED = 64 * 1024 * 1024
MAX_XML = 8 * 1024 * 1024
MAX_CHARS = 750000
MAX_FRAGMENTS = 12000
ROOT = Path(__file__).resolve().parent
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
REL = '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship'
MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'


def insist(condition, code):
    if not condition:
        raise ValueError(code)


def checked(ret):
    insist(ret >= 0,'PARSER_SANDBOX_UNAVAILABLE')
    return ret


def landlock(libc, abi, node):
    # Landlock disallows reads outside the interpreter, its libraries and the parser.
    # No path is granted write/remove/create rights. The original is supplied on stdin.
    mask=(1 << (16 if abi>=5 else 15 if abi>=3 else 14 if abi>=2 else 13))-1
    raw=ctypes.create_string_buffer(struct.pack('Q',mask))
    rules=checked(libc.syscall(444,raw,8,0))
    try:
        paths={ROOT,Path('/usr/lib'),Path('/lib'),Path('/lib64'),Path(node).resolve(),Path(sys.executable).resolve(),Path('/etc/ld.so.cache'),Path('/dev/urandom'),Path('/dev/null')}
        for path in paths:
            if not path.exists():continue
            parent=os.open(str(path),os.O_PATH|os.O_CLOEXEC)
            try:
                rights=5 | (8 if path.is_dir() else 0)  # execute/read; read-directory if appropriate
                arg=ctypes.create_string_buffer(struct.pack('=Qi',rights,parent))
                checked(libc.syscall(445,rules,1,arg,0))
            finally:os.close(parent)
        checked(libc.syscall(446,rules,0))
    finally:os.close(rules)


def bootstrap_seccomp(libc):
    # Classic seccomp BPF. Match native x86_64, reject alternate ABI and OS network interfaces.
    class Ins(ctypes.Structure):
        _fields_=[('op',ctypes.c_ushort),('yes',ctypes.c_ubyte),('no',ctypes.c_ubyte),('operand',ctypes.c_uint)]
    class Prog(ctypes.Structure):
        _fields_=[('length',ctypes.c_ushort),('instructions',ctypes.POINTER(Ins))]
    denied=0x00050000 | errno.EPERM
    filters=[Ins(0x20,0,0,4),Ins(0x15,1,0,0xc000003e),Ins(0x06,0,0,denied),
             Ins(0x20,0,0,0),Ins(0x35,0,1,0x40000000),Ins(0x06,0,0,denied)]
    for number in (*range(41,56),101,155,165,166,246,248,249,250,272,288,299,307,308,310,311,321,323,425,426,427):
        filters.extend((Ins(0x15,0,1,number),Ins(0x06,0,0,denied)))
    filters.append(Ins(0x06,0,0,0x7fff0000))
    array=(Ins*len(filters))(*filters)
    checked(libc.prctl(22,2,ctypes.byref(Prog(len(filters),array)),0,0))


def limit_resources():
    for key,lim in [(resource.RLIMIT_CPU,8),(resource.RLIMIT_AS,768*1024*1024),(resource.RLIMIT_FSIZE,0),(resource.RLIMIT_NOFILE,48),(resource.RLIMIT_CORE,0)]:
        resource.setrlimit(key,(lim,lim))


def close_extra_descriptors():
    # The launcher sends the input/result over stdio. Drop other inherited handles.
    try:
        for name in os.listdir('/proc/self/fd'):
            if name.isdecimal() and int(name) > 2:
                try:
                    os.close(int(name))
                except OSError as exc:
                    if exc.errno != errno.EBADF:
                        raise
    except OSError:
        raise ValueError('PARSER_SANDBOX_UNAVAILABLE') from None


def confine(node, fmt='docx'):
    insist(sys.platform == 'linux' and os.geteuid() != 0 and platform.machine()=='x86_64','PARSER_SANDBOX_UNAVAILABLE')
    libc=ctypes.CDLL(None,use_errno=True)
    checked(libc.prctl(38,1,0,0,0))  # PR_SET_NO_NEW_PRIVS
    abi=libc.syscall(444,0,0,1)
    if abi >= 1:
        landlock(libc, abi, node)
        bootstrap_seccomp(libc)
        limit_resources()
        return 'landlock'
    insist(abi == -1 and ctypes.get_errno() in (errno.ENOSYS,errno.EOPNOTSUPP),'PARSER_SANDBOX_UNAVAILABLE')
    close_extra_descriptors()
    limit_resources()
    if fmt == 'docx':
        # ZIP and XML may load codecs lazily. Resolve them before denying pathname operations.
        for name in ('cp437','utf-8-sig','utf-16','utf-16-be','utf-16-le'):
            codecs.lookup(name)
        policy=runpy.run_path(str(ROOT/'seccomp_policy.py'))
        policy['apply_filter'](libc,policy['build_allowlist']('docx'))
    else:
        # Prevent libuv from creating io_uring handles while loading trusted modules.
        # The Node entrypoint tightens this inherited filter before reading stdin.
        bootstrap_seccomp(libc)
    # PDF runs the signed Node entrypoint and installs the filter in that process,
    # on all threads and before the first read of the input pipe.
    return 'seccomp'


def parse_xml(content):
    # Decode before checking declarations so UTF-16 cannot hide a DTD.
    insist(len(content)<=MAX_XML,'DOCUMENT_LIMIT')
    if content.startswith((b'\xff\xfe',b'\xfe\xff')):text=content.decode('utf-16')
    else:text=content.decode('utf-8-sig')
    upper=text.upper()
    insist('<!DOCTYPE' not in upper and '<!ENTITY' not in upper and '\x00' not in text,'UNSAFE_DOCUMENT')
    root=ET.fromstring(text)
    insist(all(not key.tag.startswith('{http://www.w3.org/2001/XInclude}') for key in root.iter()),'UNSAFE_DOCUMENT')
    return root


def docx(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        infos=z.infolist()
        names={x.filename for x in infos}
        insist(len(infos)<=1024 and len(names)==len(infos) and len({n.casefold() for n in names})==len(names),'DOCUMENT_LIMIT')
        insist(sum(x.file_size for x in infos)<=MAX_EXPANDED,'DOCUMENT_LIMIT')
        for item in infos:
            name=item.filename
            insist(not name.startswith('/') and '\\' not in name and ':' not in name and
                   all(p not in ('','.','..') for p in name.rstrip('/').split('/')),'UNSAFE_DOCUMENT')
            insist(not item.flag_bits&1 and not stat.S_ISLNK(item.external_attr>>16) and
                   item.compress_type in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED),'UNSAFE_DOCUMENT')
            insist(item.file_size<=16*1024*1024 and item.file_size<=max(4096,200*item.compress_size),'DOCUMENT_LIMIT')
            low=name.lower()
            insist(not any(x in low for x in ('vbaproject','vbadata','activex/','embeddings/','altchunk')) and
                   not low.endswith(('.bin','.exe','.dll','.js','.vbs','.docm','.zip')),'UNSAFE_DOCUMENT')
        insist({'[Content_Types].xml','_rels/.rels','word/document.xml'}<=names,'DOCUMENT_TYPE_MISMATCH')
        def member(name,limit=MAX_XML):
            with z.open(name) as file:content=file.read(limit+1)
            insist(len(content)<=limit and len(content)==z.getinfo(name).file_size,'DOCUMENT_LIMIT')
            return content
        ct=parse_xml(member('[Content_Types].xml'))
        insist(any(x.get('PartName')=='/word/document.xml' and x.get('ContentType')==MAIN_TYPE for x in ct),'DOCUMENT_TYPE_MISMATCH')
        insist(all(not any(s in x.get('ContentType','').lower() for s in ('macroenabled','vba','oleobject','activex')) for x in ct),'UNSAFE_DOCUMENT')
        main_rel=False
        for name in sorted(n for n in names if n.lower().endswith('.rels')):
            for r in parse_xml(member(name)).iter(REL):
                target=r.get('Target','')
                kind=r.get('Type','').lower()
                insist(r.get('TargetMode','Internal')=='Internal' and target and not any(k in target for k in ('\\',':','%','?','#')) and
                       not target.startswith('//') and not any(k in kind for k in ('oleobject','vbaproject','activex','afchunk','attachedtemplate')),'UNSAFE_DOCUMENT')
                base='' if name=='_rels/.rels' else posixpath.dirname(posixpath.dirname(name))
                resolved=posixpath.normpath(posixpath.join(base,target) if not target.startswith('/') else target[1:])
                insist(resolved in names and not resolved.startswith('../'),'UNSAFE_DOCUMENT')
                if name=='_rels/.rels' and kind.endswith('/officedocument') and resolved=='word/document.xml':main_rel=True
        insist(main_rel,'DOCUMENT_TYPE_MISMATCH')
        tree=parse_xml(member('word/document.xml'))
        insist(tree.tag==W+'document','DOCUMENT_TYPE_MISMATCH')
        refused={W+n for n in ('altChunk','object','control','instrText','fldSimple','txbxContent')}
        insist(not any(node.tag in refused for node in tree.iter()),'UNSAFE_DOCUMENT')
        # Word does not store reliable printed pagination for flowing text.
        # Report explicit/rendered breaks and paragraph locations, never invented physical pages.
        page=1;fragments=[];total=0
        for pos,para in enumerate(tree.iter(W+'p'),1):
            before=para.find('./'+W+'pPr/'+W+'pageBreakBefore')
            if pos>1 and before is not None and before.get(W+'val','1') not in ('0','false','off'):page+=1
            parts=[]
            last_break=None
            def flush():
                nonlocal total
                text=''.join(parts);parts.clear()
                if not text.strip():return
                total+=len(text)
                insist(total<=MAX_CHARS and len(fragments)<MAX_FRAGMENTS,'DOCUMENT_LIMIT')
                fragments.append(dict(page=page,location={'part':'word/document.xml','paragraph':pos},text=text))
            for item in para.iter():
                if item.tag==W+'t':
                    parts.append(item.text or '')
                    if item.text:last_break=None
                elif item.tag==W+'tab':parts.append('\t')
                elif item.tag==W+'br' and item.get(W+'type')=='page' or item.tag==W+'lastRenderedPageBreak':
                    flush()
                    if last_break is None or last_break==item.tag:page+=1
                    last_break=item.tag
                elif item.tag==W+'br':parts.append('\n')
            flush()
        return dict(page_basis='OOXML_EXPLICIT_BREAKS',status='TEXT' if fragments else 'NO_TEXT_LAYER',fragments=fragments)


def main():
    fmt,node=sys.argv[1:3]
    insist(fmt in ('docx','pdf'),'DOCUMENT_TYPE_MISMATCH')
    isolation=confine(node,fmt)
    if fmt=='pdf':
        # Bound V8 nursery and allocator arenas inside the unchanged address-space cap.
        args=[node,'--jitless','--disable-wasm-trap-handler','--max-old-space-size=96',
              '--max-semi-space-size=1','--single-threaded-gc','--v8-pool-size=1','--no-warnings']
        if isolation == 'seccomp':
            args += ['--single-threaded',str(ROOT/'pdf-seccomp.mjs')]
        else:
            args += [str(ROOT/'pdf-text.mjs')]
        os.execve(node,args,{'PATH':'/usr/bin:/bin','LANG':'C.UTF-8','LC_ALL':'C.UTF-8',
                            'UV_THREADPOOL_SIZE':'1','MALLOC_ARENA_MAX':'1'})
    raw=sys.stdin.buffer.read(MAX_FILE+1);insist(len(raw)<=MAX_FILE,'DOCUMENT_LIMIT')
    print(json.dumps(dict(docx(raw),isolation=isolation),ensure_ascii=False,separators=(',',':')))


if __name__=='__main__':
    try:main()
    except Exception as exc:
        code=str(exc) if type(exc)==ValueError and str(exc) in ('PARSER_SANDBOX_UNAVAILABLE','DOCUMENT_LIMIT','DOCUMENT_TYPE_MISMATCH','UNSAFE_DOCUMENT') else 'DOCUMENT_INVALID'
        print(json.dumps({'error':code}))
        sys.exit(1)
