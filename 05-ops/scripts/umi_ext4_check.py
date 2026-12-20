"""Read only the metadata needed for the known 1536 MiB D362 volume.

No mounts, shell, symlinks, general extraction or file-name output. This is
a bounded admission check for one provisioned layout, not an fsck replacement.
See Linux ext4 super, group_descr, inodes, ifork, directory and checksums.
"""
import io
import struct
from types import SimpleNamespace

SIZE = 1536 * 1024**2
BLOCK = 4096
LABEL = b"umi-c02-d362"
CONFIG = ("postgresql.conf", "postgresql.auto.conf", "pg_hba.conf", "pg_ident.conf")


def _entry(n):
    for _ in range(8):
        n = (n >> 1) ^ (0x82F63B78 if n & 1 else 0)
    return n


_TABLE = tuple(map(_entry,range(256)))


def crc(data, seed=0xffffffff):
    # ext4 uses the running Castagnoli state without PostgreSQL's final xor.
    for value in data:
        seed = _TABLE[(seed ^ value) & 255] ^ (seed >> 8)
    return seed


def u16(b,offset):
    return struct.unpack_from("<H",b,offset)[0]


def u32(b,offset):
    return struct.unpack_from("<I",b,offset)[0]


def le(n):
    return struct.pack("<I", n)


class Reader:
    def __init__(self, image, pg, label):
        self.pg, self.image, self.need = pg, image, pg.require
        self.need(len(image)==SIZE,"EXT_SIZE")
        sb = image[1024:2048]
        self.need(u16(sb,56)==0xef53 and sb[120:136]==label.ljust(16,b"\0")
                  and sb[373]==1 and u32(sb,1020)==crc(sb[:1020]),"EXT_SUPER")
        self.need(u16(sb,58)==1 and not u32(sb,232) and not u32(sb,96)&4,"EXT_NOT_CLEAN")
        # 64-bit group descriptors, metadata_csum, csum_seed, extents, no META_BG.
        self.need((u32(sb,92),u32(sb,96),u32(sb,100))==(0x103c,0x22c2,0x46b)
                  and (u32(sb,24),u32(sb,32),u32(sb,40),u16(sb,88),u16(sb,254))==
                      (2,32768,8192,256,64)
                  and u32(sb,0)==12*8192 and u32(sb,4)==SIZE//BLOCK
                  and not u32(sb,336) and not u32(sb,20),"EXT_LAYOUT")
        self.seed = u32(sb,624)
        self.dirs, self.nodes, self.tables = {}, {}, []
        for group in range(12):
            start = BLOCK+64*group
            desc = image[start:start+64]
            table = u32(desc,8)
            check = crc(le(group)+desc[:30]+b"\0\0"+desc[32:], self.seed)
            self.need(u16(desc,30)==check&0xffff and not u32(desc,40)
                      and 1<table<=SIZE//BLOCK-512
                      and all(abs(t-table)>=512 for t in self.tables),"EXT_DESCRIPTOR")
            self.tables.append(table)

    def block(self, n):
        self.need(1<n<SIZE//BLOCK,"EXT_BLOCK")
        return self.image[n*BLOCK:n*BLOCK+BLOCK]

    def node(self, n):
        if n not in self.nodes:
            self.need(0<n<=12*8192 and len(self.nodes)<12000,"EXT_INODE_RANGE")
            group,index = divmod(n-1,8192)
            start = self.tables[group]*BLOCK + index*256
            raw = self.image[start:start+256]
            seed = crc(le(n)+raw[100:104], self.seed)
            actual = crc(raw[:124]+b"\0\0"+raw[126:130]+b"\0\0"+raw[132:],seed)
            self.need(u16(raw,128)>=4 and actual==u16(raw,124)|(u16(raw,130)<<16)
                      and not u32(raw,20) and u16(raw,26)>0,"EXT_INODE_CRC")
            self.nodes[n] = (raw,seed)
        return self.nodes[n]

    def offsets(self,n):
        raw,seed = self.node(n)
        self.need(u32(raw,32) in (0x80000,0x81000) and not u32(raw,108),"EXT_FLAGS")
        size = u32(raw,4)
        self.need(size<=32*1024**2,"EXT_METADATA_LIMIT")
        blocks = (size+BLOCK-1)//BLOCK
        data = []
        def walk(body,depth,root):
            magic,count,limit,level = struct.unpack_from("<HHHH",body)
            self.need(magic==0xf30a and 0<=depth==level<=2 and limit==(4 if root else 340)
                      and count<=limit and (count or not blocks),"EXT_EXTENTS")
            if not root:
                self.need(crc(body[:-4],seed)==u32(body,BLOCK-4),"EXT_EXTENT_CRC")
            for index in range(count):
                off = 12+index*12
                self.need(u32(body,off)==len(data) and len(data)<blocks,"EXT_GAP")
                if level:
                    self.need(not u16(body,off+8),"EXT_INDEX")
                    walk(self.block(u32(body,off+4)),depth-1,False)
                else:
                    length,high,first = struct.unpack_from("<HHI",body,off+4)
                    self.need(not high and 0<length<=blocks-len(data)
                              and 1<first<=SIZE//BLOCK-length,"EXT_PHYSICAL")
                    data.extend(i*BLOCK for i in range(first,first+length))
        # Break the recursive closure immediately: it also owns the entire image.
        try:
            walk(raw[40:100],u16(raw,46),True)
        finally:
            del walk
        self.need(len(data)==len(set(data))==blocks,"EXT_INCOMPLETE")
        return data

    def members(self,n):
        if n in self.dirs:
            return self.dirs[n]
        raw,seed = self.node(n)
        size = u32(raw,4)
        self.need(u16(raw,0)>>12==4 and 0<size<=512*1024 and size%BLOCK==0,"EXT_DIRECTORY")
        offsets = self.offsets(n)
        found = {}
        if u32(raw,32)&0x1000:  # one-level HTree, checksum includes the zeroed dx_tail
            page = self.image[offsets[0]:offsets[0]+BLOCK]
            limit,count = struct.unpack_from("<HH",page,32)
            self.need(page[29:32]==b"\x08\0\0" and 0<count==len(offsets)-1<=limit==507
                      and crc(page[:32+count*8]+page[-8:-4]+le(0),seed)==u32(page,BLOCK-4)
                      and {u32(page,36+i*8) for i in range(count)}==set(range(1,count+1)),
                      "EXT_HASH_INDEX")
            offsets = offsets[1:]
        for where in offsets:
            page = self.image[where:where+BLOCK]
            self.need(page[-12:-4]==b"\0\0\0\0\x0c\0\0\xde"
                      and crc(page[:-12],seed)==u32(page,BLOCK-4),"EXT_DIRECTORY_CRC")
            pos = 0
            while pos<BLOCK-12:
                self.need(pos+8<=BLOCK-12,"EXT_DIRECTORY_TAIL")
                child,step,length,kind = struct.unpack_from("<IHBB",page,pos)
                self.need(step%4==0 and step>=8+length and pos+step<=BLOCK-12,"EXT_DIRECTORY_STEP")
                if child:
                    name = bytes(page[pos+8:pos+8+length])
                    self.need(name and b"/" not in name and b"\0" not in name and name not in found
                              and kind in (1,2) and len(found)<12000,"EXT_ENTRY")
                    found[name] = (child,kind)
                pos += step
        self.dirs[n] = found
        return found

    def lookup(self,path,folder=False):
        n = 2
        parts = path.split(b"/")
        for index,key in enumerate(parts):
            target = self.members(n).get(key)
            is_dir = folder or index<len(parts)-1
            self.need(target and target[1]==(2 if is_dir else 1),"EXT_REQUIRED_ENTRY")
            n = target[0]
            raw,_ = self.node(n)
            self.need(u16(raw,0)>>12==(4 if is_dir else 8) and (is_dir or u16(raw,26)==1),
                      "EXT_UNEXPECTED_FILE")
        return n

    def read(self,path,bound):
        n = self.lookup(path)
        size = u32(self.node(n)[0],4)
        self.need(size<=bound,"EXT_FILE_SIZE")
        return b"".join(self.image[o:o+BLOCK] for o in self.offsets(n))[:size]


class ClusterView:
    """Expose just enough of the Linux cluster for the PG17 metadata checks."""
    def __init__(self,reader,capture):
        self.view = reader
        self.NameToInfo = set()
        def index(parent):
            directory = reader.lookup(b"pgdata/"+parent.encode(),True) if parent else reader.lookup(b"pgdata",True)
            entries = reader.members(directory)
            for name,(_,kind) in entries.items():
                if name not in (b".",b".."):
                    self.NameToInfo.add((parent+"/" if parent else "")+name.decode("ascii")+("/" if kind==2 else ""))
            return entries
        top = index("")
        reader.need(all(key not in top for key in (b"postmaster.pid",b"recovery.signal",
                    b"standby.signal",b"backup_label",b"tablespace_map")),"LINUX_CLUSTER_MARKER")
        reader.need(all(key in (b".",b"..") for key in index("pg_tblspc")),"EXTERNAL_TABLESPACE")
        index("global")
        index("pg_wal")
        index("pg_xact")
        base = index("base")
        if capture and b"pgsql_tmp" in base:
            reader.need(all(k in (b".",b"..") for k in index("base/pgsql_tmp")),"TEMPORARY_PAGES")
        dirs = [key for key in base if key.isdigit()]
        reader.need(4<=len(dirs)<=32,"LINUX_DATABASES")
        for key in dirs:
            index("base/"+key.decode())
        for required in reader.pg.core.PG_AREAS:
            reader.lookup(b"pgdata/"+required.encode(),True)

    def namelist(self):
        return self.NameToInfo

    def getinfo(self,name):
        n = self.view.lookup(b"pgdata/"+name.encode())
        self.view.offsets(n)
        return SimpleNamespace(file_size=u32(self.view.node(n)[0],4))

    def read(self,name):
        return self.view.read(b"pgdata/"+name.encode(),self.view.pg.WALSIZE if name.startswith("pg_wal/") else 65536)

    def open(self,name):
        return io.BytesIO(self.read(name))


def inspect(image,pg,*,label=LABEL,capture=True):
    try:
        return _check(image,pg,label,capture)
    except (ValueError, struct.error, RecursionError, OverflowError):
        raise pg.Refusal("EXT_METADATA_INVALID") from None


def _check(image,pg,label,capture):
    view = Reader(image,pg,label)
    for directory in (b"store", b"document-objects", b"store/runtime"):
        view.lookup(directory,True)
    cluster = ClusterView(view,capture)
    system = pg.cluster(cluster,"")
    hashes = {name:pg.core.digest(cluster.read(name)) for name in CONFIG}
    expected = {"hashes":hashes, "system":str(system)}
    stash = pg.core.document(view.read(b"storage.json",65536))
    pg.require(pg.core.document(view.read(b"identity.json",65536))==expected
               and isinstance(stash,dict) and stash.get("schema") in ("monad-linux-storage/v1","mvp06-linux-storage/v1")
               and stash.get("root")=="/c02/store" and stash.get("pg_system_id")==str(system)
               and stash.get("pg_config_sha256")==hashes,"LINUX_IDENTITY")
    return system
