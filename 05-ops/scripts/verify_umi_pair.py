"""Bounded, read-only PG17 page checks for a sealed D362 + sidecar pair.

No write path, mount, WSL, cluster startup, app key, binding check or network.
Use independent digests and an isolated interpreter on a trusted Windows host.
"""
from __future__ import annotations

from contextlib import ExitStack
import importlib.util
import io
import json
from pathlib import Path
import re
import struct
import sys
import zipfile


if __name__ == "__main__" and not (sys.flags.isolated and sys.flags.dont_write_bytecode
                                  and sys.flags.no_site):
    print('{"error":"ISOLATED_MODE_REQUIRED"}')
    sys.exit(2)


def sibling(name):
    path = Path(__file__).absolute().with_name(name+".py")
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


try:
    pair = sibling("umi_cold_pair")
    clean = sibling("pg17_clean_drill")
    need, core = pair.require, pair.core
except Exception:
    if __name__ == "__main__":
        print('{"error":"RECOVERY_TOOLS_INCOMPLETE"}')
        sys.exit(2)
    raise


REL = re.compile(r"(?:global|base/[0-9]+)/[0-9]+(?:_fsm|_vm|_init)?(?:\.[0-9]+)?")
WAL = re.compile(r"pg_wal/[0-9A-F]{24}")


class Members:
    """Only expose a previously admitted cluster to the shared PG17 checker."""
    def __init__(self, archive, prefix):
        self.archive = archive
        self.names = frozenset(n for n in archive.namelist() if n.startswith(prefix))

    def namelist(self):
        return self.names

    def read(self, name):
        need(name in self.names, "SCOPE_MISMATCH")
        return self.archive.read(name)


class Linux:
    """Bound the ordinary relation and WAL files on the admitted ext4 image."""
    def __init__(self, reader):
        self.reader = reader
        self.names = frozenset(pair.ext.ClusterView(reader, True).namelist())
        self.files = {}
        owned = set()
        for name in sorted(self.names):
            if name.startswith(("pg_wal/", "global/", "base/")):
                need(pair.pg.allowed(name), "UNSUPPORTED_DATA_FILE")
            if not (REL.fullmatch(name) or WAL.fullmatch(name) or name == "global/pg_control"):
                continue
            inode = reader.lookup(b"pgdata/" + name.encode("ascii"))
            size = pair.ext.u32(reader.node(inode)[0], 4)
            offsets = reader.offsets(inode)
            need(owned.isdisjoint(offsets), "EXT_SHARED_DATA")
            owned.update(offsets)
            self.files[name] = size, offsets

    def namelist(self):
        return self.names

    def getinfo(self, name):
        from types import SimpleNamespace
        return SimpleNamespace(file_size=self.files[name][0])

    def read(self, name):
        need(name in self.files, "SCOPE_MISMATCH")
        size, blocks = self.files[name]
        image = self.reader.image
        return b"".join(image[o:o+pair.ext.BLOCK] for o in blocks)[:size]


def linux_pages(reader):
    return physical(Linux(reader), "")


def physical(archive, prefix):
    """The normal adapter has already checked control CRC, relmaps, shutdown and checkpoint."""
    view = Members(archive, prefix)
    ctrl = view.read(prefix+"global/pg_control")
    need(len(ctrl) == 8192, "UNSUPPORTED_CONTROL")
    fields = struct.unpack_from("<8IB3xI", ctrl, 216)
    need(fields[:9] == (8192, 131072, 8192, 1 << 24, 64, 32, 1996, 2048, 1)
         and fields[9] in (0, 1), "UNSUPPORTED_CONTROL")
    segments = [n for n in view.namelist() if WAL.fullmatch(n[len(prefix):])]
    need(segments and all(archive.getinfo(n).file_size == pair.pg.WALSIZE for n in segments),
         "WAL_SHORT")
    result = clean.physical(pair, view, prefix)
    # PG17 XLP_ALL_FLAGS is 0x000F. The record CRC excludes the page header.
    point, = struct.unpack_from("<Q", ctrl, 32)
    timeline, = struct.unpack_from("<I", ctrl, 48)
    number, relative = divmod(point, pair.pg.WALSIZE)
    checkpoint = prefix + f"pg_wal/{timeline:08X}{number//256:08X}{number%256:08X}"
    segment = view.read(checkpoint)
    for offset in {0, relative - relative % 8192}:
        flags, = struct.unpack_from("<H", segment, offset + 2)
        need(flags & ~0x000F == 0, "WAL_RESERVED_FLAGS")
    return dict(**result, wal_segments=len(segments),
                checksums_enabled=bool(fields[9]))


def inspect(wire, name, receipt, digest):
    need(wire.startswith(pair.MAGIC) and 12 < len(wire) <= core.MAX_ENVELOPE and
         int.from_bytes(wire[8:12], "big") == len(wire)-12, "INVALID_ENVELOPE")
    clear = core.dpapi(wire[12:], True)
    head = pair.MAGIC + name.encode("ascii") + b"\0"
    need(clear.startswith(head) and len(clear) <= core.MAX_BYTES, "SCOPE_MISMATCH")
    with zipfile.ZipFile(io.BytesIO(clear[len(head):]), "r") as archive:
        del clear
        report, image = pair.validate(archive, capture=True)
        expected = dict(file=name, sha256=digest, **report)
        need(receipt == pair.serial(expected), "RECEIPT_MISMATCH")
        windows = physical(archive, pair.PG)
        linux = linux_pages(pair.ext.Reader(image, pair.pg, pair.ext.LABEL))
        return {"linux": linux, "windows": windows}


def current_tree(root):
    pair.idle(root)
    entries = pair.inventory(root)
    signature = pair.read_sources(root, entries)
    need(entries == pair.inventory(root), "SOURCE_CHANGED")
    pair.idle(root)
    return entries, signature


def verify(root, name, digest, receipt_digest, *, current):
    need(isinstance(name, str) and re.fullmatch(pair.FILE, name)
         and all(isinstance(v, str) and re.fullmatch("[a-f0-9]{64}", v)
                 for v in (digest, receipt_digest)) and type(current) is bool, "INVALID_REFERENCE")
    core.platform_required()
    core.local_volume(root)
    pair.capacity()
    shelf = core.directory(root/core.ARCHIVES)
    packet = shelf/name
    record = core.directory(shelf/"drill-reports")/(name[:-4]+".receipt.json")
    with ExitStack() as hold:
        recheck = hold.enter_context(pair.locked.restricted_read(packet))
        confirm = hold.enter_context(pair.locked.restricted_read(record))
        wire = core.checked_bytes(packet, core.MAX_ENVELOPE)
        need(core.digest(wire) == digest, "HASH_MISMATCH")
        receipt = core.checked_bytes(record, 65536)
        need(core.digest(receipt) == receipt_digest, "RECEIPT_CHANGED")
        doc = core.document(receipt)
        need(isinstance(doc, dict) and doc.get("file") == name and doc.get("sha256") == digest
             and doc.get("status") == "OFFLINE_PAIR" and doc.get("clusters") == 2, "RECEIPT_MISMATCH")
        if current:
            hold.enter_context(pair.locked.parents(core.directory(root/pair.BASE)))
            before = current_tree(root)
            need(before[1] == doc.get("tree_sha256"), "CURRENT_DIFFERS")
        clusters = inspect(wire, name, receipt, digest)
        del wire
        if current:
            need(current_tree(root) == before, "SOURCE_CHANGED")
        need(core.digest(core.checked_bytes(packet, core.MAX_ENVELOPE)) == digest, "HASH_MISMATCH")
        need(core.checked_bytes(record, 65536) == receipt, "RECEIPT_CHANGED")
        if current:
            pair.idle(root)
            need(pair.inventory(root) == before[0], "SOURCE_CHANGED")
            pair.idle(root)
        recheck()
        confirm()
    # Observations require a trusted, quiescent source. This is not a filesystem snapshot.
    return dict(status="CURRENT_MATCH" if current else "ARCHIVE_ONLY", files=doc["files"],
                directories=doc["directories"], state_files=doc["state_files"],
                pending_files=doc["pending_files"], clusters=clusters, replay_performed=False,
                page_checksums_verified=False, binding_verified=False, atomic_snapshot=False)


REASONS = {
    "INVALID_REFERENCE", "RECEIPT_CHANGED", "RECEIPT_MISMATCH", "HASH_MISMATCH", "APPLICATION_BUSY",
    "BAD_USAGE", "PID_MARKER_PRESENT", "INSUFFICIENT_FREE_MEMORY", "SOURCE_CHANGED", "CURRENT_DIFFERS",
    "PAGE_HEADER_INVALID", "WAL_SHORT", "WAL_RESERVED_FLAGS", "AMBIGUOUS_WAL_TAIL", "UNSUPPORTED_CHECKPOINT",
    "UNSUPPORTED_CONTROL", "EXT_SHARED_DATA", "EXT_METADATA_LIMIT", "UNSUPPORTED_DATA_FILE",
}


def main(args):
    error = "UMI_CHECK_FAILED"
    try:
        need(len(args) == 4 and args[0] in ("verify-current", "verify-archive"), "BAD_USAGE")
        root = Path(__file__).absolute().parents[2]
        output = verify(root, *args[1:], current=args[0] == "verify-current")
        print(json.dumps(output, sort_keys=True))
        return 0
    except (clean.base.Stop, pair.Refusal) as exc:
        if str(exc) in REASONS:
            error = str(exc)
    except Exception:
        pass
    print(json.dumps({"error": error}))
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
