"""Synthetic tests. Never attach a real workspace, application, socket or D362 volume."""
import contextlib
import gc
import re
import weakref
import io
import json
import mmap
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import unittest
from unittest.mock import patch
import uuid

sys.path.insert(0, str(Path(__file__).absolute().parent))
import verify_umi_pair as tool

pair = tool.pair
BAD = "f" * 64


class Inputs(unittest.TestCase):
    def test_qa_path_rejected_before_filesystem(self):
        for path in (r"\\host\share\umi-d362-qa-pg17.ext4", "umi-d362-qa-pg17.ext4",
                     r"E:\a\..\umi-d362-qa-pg17.ext4", r"E:\demo:stream\umi-d362-qa-pg17.ext4"):
            with patch.dict(os.environ, UMI_TEST_EXT4=path), patch.object(pair.core, "local_volume") as called:
                with self.assertRaisesRegex(AssertionError, "dedicated local"):
                    with source():
                        self.fail()
                called.assert_not_called()

    def test_wrong_options_are_refused_before_reading(self):
        with patch.object(pair.core, "platform_required") as enter:
            for name in ("../test.enc", r"C:\abc", "umi-cold-19990101T010203Z-112233445566.enc:alt",
                         "umi-cold-19990101T010203Z-112233445566.enc\n", "umi-cold-١9990101T010203Z-112233445566.enc"):
                with self.assertRaisesRegex(pair.Refusal, "^INVALID_REFERENCE$"):
                    tool.verify(Path.cwd(), name, BAD, BAD, current=True)
            enter.assert_not_called()

    def test_untrusted_digest(self):
        with patch.object(pair.core, "platform_required") as enter:
            for x, y, mode in ((BAD.upper(), BAD, True), (BAD, BAD+"\n", False),
                               (BAD, BAD, 1), ("", BAD, False), (BAD, None, False)):
                with self.assertRaisesRegex(pair.Refusal, "^INVALID_REFERENCE$"):
                    tool.verify(Path.cwd(), "umi-cold-20261212T222222Z-123456789abc.enc", x, y, current=mode)
            enter.assert_not_called()

    def test_invalid_envelope(self):
        with patch.object(pair.core, "dpapi") as decrypt:
            for data in (b"", pair.MAGIC, pair.MAGIC + b"\0\0\0\x02x"):
                with self.assertRaisesRegex(pair.Refusal, "^INVALID_ENVELOPE$"):
                    tool.inspect(data, "batch", b"", BAD)
            decrypt.assert_not_called()

    def test_different_batch(self):
        with patch.object(pair.core, "dpapi", return_value=pair.MAGIC + b"other\0"):
            with self.assertRaisesRegex(pair.Refusal, "^SCOPE_MISMATCH$"):
                tool.inspect(pair.MAGIC + b"\0\0\0\x01x", "batch", b"", BAD)

    def test_output_does_not_echo_arguments_or_exceptions(self):
        for failure in (OSError("PRIVATE"), ValueError("PRIVATE"), pair.Refusal("PRIVATE"),
                        tool.clean.base.Stop("PRIVATE")):
            with patch.object(tool, "verify", side_effect=failure), contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(tool.main(["verify-archive", "PRIVATE", "a", "b"]), 2)
                self.assertEqual(json.loads(out.getvalue()), {"error": "UMI_CHECK_FAILED"})

    def test_no_restore_write_bind_or_capture(self):
        for mode in ("verify-local-binding", "--stage-private-copy", "capture", "record", "restore"):
            with patch.object(tool, "verify") as verify, contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(tool.main([mode, "PRIVATE", BAD, BAD]), 2)
                self.assertEqual(json.loads(out.getvalue()), {"error": "BAD_USAGE"})
                verify.assert_not_called()

    def test_interpreter_options_required(self):
        for remove in ("-S", "-B", "-I"):
            options = [x for x in ("-I", "-S", "-B") if x != remove]
            env = dict(os.environ)
            for key in list(env):
                if key.upper().startswith("PYTHON"):
                    del env[key]
            proc = subprocess.run([sys.executable, *options, str(Path(tool.__file__).absolute()), "PRIVATE"],
                                  env=env, capture_output=True, timeout=20)
            self.assertEqual(proc.returncode, 2)
            self.assertEqual(json.loads(proc.stdout), {"error": "ISOLATED_MODE_REQUIRED"})
            self.assertNotIn(b"PRIVATE", proc.stderr)

    def test_inventory_rechecked_at_exit(self):
        with patch.object(pair, "idle"), patch.object(pair, "inventory", side_effect=[{"a": 1}, {"a": 2}]), \
             patch.object(pair, "read_sources", return_value=BAD):
            with self.assertRaisesRegex(pair.Refusal, "^SOURCE_CHANGED$"):
                tool.current_tree(Path.cwd())

    def test_wal_and_relation_names(self):
        self.assertTrue(tool.REL.fullmatch("base/16384/567_fsm.2"))
        self.assertTrue(tool.REL.fullmatch("global/2610"))
        self.assertIsNone(tool.REL.fullmatch("base/4/2610.tmp"))
        self.assertIsNone(tool.REL.fullmatch("base/4/../../9"))
        self.assertTrue(tool.WAL.fullmatch("pg_wal/" + "A"*24))
        self.assertIsNone(tool.WAL.fullmatch("pg_wal/" + "0"*23))


class View:
    prefix = "x/"
    wal = "pg_wal/000000010000000000000001"

    def __init__(self):
        ctrl = bytearray(8192)
        struct.pack_into("<QQI", ctrl, 32, (1 << 24) + 40, (1 << 24) + 40, 1)
        struct.pack_into("<8IB3xI", ctrl, 216, 8192, 131072, 8192, 1 << 24, 64, 32, 1996, 2048, 1, 0)
        page = bytearray(8192)
        struct.pack_into("<5H", page, 10, 0, 24, 8168, 8192, 0x2004)
        self.files = {"x/global/pg_control": ctrl, "x/base/4/1259": page, "x/base/4/888": bytearray(8192),
                      "x/" + self.wal: bytearray(1 << 24), "other/hidden": None}

    def namelist(self):
        return self.files.keys()

    def read(self, name):
        if self.files[name] is None:
            raise AssertionError("unexpected scope")
        return self.files[name]

    def getinfo(self, name):
        from types import SimpleNamespace
        return SimpleNamespace(file_size=len(self.read(name)))


class Physical(unittest.TestCase):
    def setUp(self):
        self.v = View()
        self.ok()

    def ok(self):
        self.assertEqual(tool.physical(self.v, "x/"), dict(checked_pages=1, zero_pages=1, wal_segments=1,
                                                         checksums_enabled=False))

    def test_changed_page_boundary(self):
        self.v.read("x/base/4/1259")[12:14] = b"\xff\xff"
        with self.assertRaisesRegex(tool.clean.base.Stop, "^PAGE_HEADER_INVALID$"):
            self.ok()

    def test_partial_page(self):
        self.v.read("x/base/4/1259").pop()
        with self.assertRaisesRegex(tool.clean.base.Stop, "^PAGE_HEADER_INVALID$"):
            self.ok()

    def test_not_entirely_zero(self):
        self.v.read("x/base/4/888")[-1] = 1
        with self.assertRaisesRegex(tool.clean.base.Stop, "^PAGE_HEADER_INVALID$"):
            self.ok()

    def test_short_earlier_wal(self):
        self.v.files["x/pg_wal/000000010000000000000000"] = b"x"
        with self.assertRaisesRegex(pair.Refusal, "^WAL_SHORT$"):
            self.ok()

    def test_late_log(self):
        self.v.read("x/"+self.v.wal)[400] = 1
        with self.assertRaisesRegex(tool.clean.base.Stop, "^AMBIGUOUS_WAL_TAIL$"):
            self.ok()

    def test_missing_checkpoint_segment(self):
        self.v.files["x/pg_wal/000000010000000000000000"] = self.v.files.pop("x/" + self.v.wal)
        with self.assertRaisesRegex(tool.clean.base.Stop, "^MISSING_DATA$"):
            self.ok()

    def test_other_control_layout(self):
        self.v.read("x/global/pg_control")[240] ^= 1
        with self.assertRaisesRegex(pair.Refusal, "^UNSUPPORTED_CONTROL$"):
            self.ok()

    def test_checksum_setting_is_not_a_pass(self):
        self.v.read("x/global/pg_control")[252] = 1
        self.assertTrue(tool.physical(self.v, "x/")["checksums_enabled"])
        self.v.read("x/global/pg_control")[252] = 2
        with self.assertRaisesRegex(pair.Refusal, "^UNSUPPORTED_CONTROL$"):
            self.ok()


LABEL = b"umi-c02-qa"


@contextlib.contextmanager
def source():
    import ctypes as ct
    from ctypes import wintypes as wt
    import msvcrt
    path = Path(os.environ["UMI_TEST_EXT4"])
    if (not path.is_absolute() or not re.fullmatch("[A-Za-z]:", path.drive)
            or ".." in path.parts or path.name != "umi-d362-qa-pg17.ext4"
            or any(":" in part for part in path.parts[1:])):
        raise AssertionError("dedicated local QA image required")
    pair.core.local_volume(path)
    with pair.locked.parents(pair.core.directory(path.parent)):
        before = pair.core.local(path, False)
        if before.st_nlink != 1 or before.st_size != pair.IMAGE_BYTES:
            raise AssertionError("QA size or link count")
        k = pair.locked.libraries()
        raw = k.CreateFileW(str(path), 0x80000000, 1, None, pair.locked.OPEN_EXISTING, pair.locked.NO_FOLLOW, None)
        if raw in (None, 0, wt.HANDLE(-1).value):
            raise ct.WinError(ct.get_last_error())
        try:
            fd = msvcrt.open_osfhandle(raw, os.O_BINARY | os.O_RDONLY | os.O_NOINHERIT)
        except BaseException:
            k.CloseHandle(wt.HANDLE(raw))
            raise
        with os.fdopen(fd, "rb") as f:
            def check():
                pair.locked.check_handle(k, wt.HANDLE(raw), path)
                now = os.fstat(f.fileno())
                if (not os.path.samestat(now, before) or now.st_size != pair.IMAGE_BYTES
                        or now.st_nlink != 1 or now.st_mtime_ns != before.st_mtime_ns):
                    raise AssertionError("QA image changed")
            check()
            f.seek(1144)
            if f.read(16).rstrip(b"\0") != LABEL:
                raise AssertionError("QA label required")
            f.seek(0)
            yield f
            check()


@unittest.skipUnless(os.environ.get("UMI_TEST_EXT4"), "requires synthetic D362")
class Linux(unittest.TestCase):
    def setUp(self):
        guard = contextlib.ExitStack()
        self.addCleanup(guard.close)
        f = guard.enter_context(source())
        self.image = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_COPY)
        self.addCleanup(self.image.close)
        self.reader = pair.ext.Reader(self.image, pair.pg, LABEL)
        self.view = pair.ext.ClusterView(self.reader, True)
        self.page = None
        for name in sorted(self.view.namelist()):
            if tool.REL.fullmatch(name) and self.view.getinfo(name).file_size >= 8192:
                index = self.reader.lookup(b"pgdata/" + name.encode())
                pos = self.reader.offsets(index)[0]
                if pair.ext.u16(self.image, pos+14) != 0:
                    self.page = pos
                    break
        self.assertIsNotNone(self.page)

    def test_reader_released_immediately(self):
        def probe():
            r = pair.ext.Reader(self.image, pair.pg, LABEL)
            r.offsets(2)
            return weakref.ref(r)

        enabled = gc.isenabled()
        gc.disable()
        try:
            self.assertIsNone(probe()())
        finally:
            if enabled:
                gc.enable()

    def test_reserved_flag_outside_record_crc(self):
        self.assertGreater(tool.linux_pages(self.reader)["checked_pages"], 0)
        ctrl = self.view.read("global/pg_control")
        point, _, timeline = struct.unpack_from("<QQI", ctrl, 32)
        number, offset = divmod(point, pair.pg.WALSIZE)
        name = f"pg_wal/{timeline:08X}{number//256:08X}{number%256:08X}"
        inode = self.reader.lookup(b"pgdata/" + name.encode())
        for page in {0, offset - offset % 8192}:
            i = self.reader.offsets(inode)[page//pair.ext.BLOCK] + 3
            self.image[i] |= 0x80
            self.assertGreater(pair.ext.inspect(self.image, pair.pg, label=LABEL), 0)
            with self.assertRaisesRegex(pair.Refusal, "^WAL_RESERVED_FLAGS$"):
                tool.linux_pages(pair.ext.Reader(self.image, pair.pg, LABEL))
            self.image[i] &= 0x7f

    def test_problem_not_caught_by_metadata(self):
        before = pair.ext.inspect(self.image, pair.pg, label=LABEL)
        self.assertGreater(tool.linux_pages(self.reader)["checked_pages"], 0)
        self.image[self.page+12:self.page+14] = b"\xff\xff"
        self.assertEqual(pair.ext.inspect(self.image, pair.pg, label=LABEL), before)
        with self.assertRaisesRegex(tool.clean.base.Stop, "^PAGE_HEADER_INVALID$"):
            tool.linux_pages(pair.ext.Reader(self.image, pair.pg, LABEL))

    def test_no_duplicate_data_blocks(self):
        count = 0
        original = self.reader.offsets
        first = None

        def offsets(inode):
            nonlocal count, first
            result = original(inode)
            if len(result) == 2 and pair.ext.u16(self.reader.node(inode)[0], 0) >> 12 == 8:
                count += 1
                if count == 1:
                    first = result
                elif count == 2:
                    return first
            return result

        with patch.object(self.reader, "offsets", offsets):
            with self.assertRaisesRegex(pair.Refusal, "^EXT_SHARED_DATA$"):
                tool.linux_pages(self.reader)
        self.assertGreaterEqual(count, 2)

    def test_wrong_volume_is_never_admitted(self):
        with self.assertRaisesRegex(pair.Refusal, "^EXT_SUPER$"):
            pair.ext.inspect(self.image, pair.pg)


@unittest.skipUnless(os.environ.get("LOCAL_PG17_TEST_BIN") and os.environ.get("UMI_TEST_EXT4"),
                     "requires synthetic D362 and PG17")
class Native(unittest.TestCase):
    def test_closed_pair(self):
        import test_aph_pg_archive as fixtures

        helper = fixtures.Native()
        helper.setUp()
        self.addCleanup(helper.doCleanups)
        root = helper.root
        self.assertGreater(shutil.disk_usage(root).free, 8 * 1024**3)
        helper.provision(Path(pair.PG), b"1668")
        dest = root / pair.IMAGE
        dest.parent.mkdir(parents=True)
        with source() as f, dest.open("xb") as g:
            remaining = pair.IMAGE_BYTES
            while remaining:
                block = f.read(min(remaining, 4*1024**2))
                self.assertTrue(block)
                self.assertEqual(g.write(block), len(block))
                remaining -= len(block)
            self.assertFalse(f.read(1))
        fixtures.new(root, pair.MARKER, b"c"*64)
        fixtures.new(root, pair.STATE+"owner.json", json.dumps(str(uuid.uuid4())).encode())
        fixtures.new(root, pair.STATE+".umi-"+str(uuid.uuid4())+".tmp", b"partial")
        files = pair.inventory(root)
        link = root/"05-ops/backups/drill-reports"
        link.mkdir()
        # The QA image keeps its label. No reader override exists in the production CLI.
        init = pair.ext.Reader
        def open_qa(data, pg, label):
            self.assertEqual(label, pair.ext.LABEL)
            return init(data, pg, LABEL)
        with patch.object(pair.ext, "Reader", new=open_qa):
            record = pair.capture(root)
            packet = pair.serial(record)
            args = (root, record["file"], record["sha256"], pair.core.digest(packet))
            path = link/(Path(args[1]).stem+".receipt.json")
            pair.locked.new_bytes(path, packet, restricted=True)
            with patch.object(pair, "private_copy", side_effect=AssertionError), \
                 patch.object(pair, "check_binding", side_effect=AssertionError), \
                 patch.object(pair, "capture", side_effect=AssertionError):
                with patch.object(pair, "idle", side_effect=AssertionError), \
                     patch.object(pair, "inventory", side_effect=AssertionError):
                    saved = tool.verify(*args, current=False)
                actual = tool.verify(*args, current=True)
                self.assertEqual(saved.pop("status"), "ARCHIVE_ONLY")
                self.assertEqual(actual.pop("status"), "CURRENT_MATCH")
                self.assertEqual(saved, actual)
                self.assertFalse(actual["binding_verified"] or actual["replay_performed"]
                                 or actual["page_checksums_verified"])
                self.assertEqual(actual["pending_files"], 1)
                self.assertGreater(actual["clusters"]["linux"]["checked_pages"], 0)
                self.assertGreater(actual["clusters"]["windows"]["checked_pages"], 0)
                with self.assertRaisesRegex(pair.Refusal, "^RECEIPT_CHANGED$"):
                    tool.verify(*args[:3], BAD, current=False)
                with self.assertRaisesRegex(pair.Refusal, "^HASH_MISMATCH$"):
                    tool.verify(*args[:2], BAD, args[3], current=False)
                with patch.object(tool, "inspect", side_effect=AssertionError):
                    state = root / pair.STATE / "owner.json"
                    original = state.read_bytes()
                    state.write_bytes(json.dumps(str(uuid.uuid4())).encode())
                    with self.assertRaisesRegex(pair.Refusal, "^CURRENT_DIFFERS$"):
                        tool.verify(*args, current=True)
                    state.write_bytes(original)
        self.assertEqual(set(pair.inventory(root)), set(files))
        self.assertEqual(pair.read_sources(root, pair.inventory(root)), record["tree_sha256"])
        with self.assertRaisesRegex(pair.Refusal, "^EXT_SUPER$"):
            tool.verify(*args, current=False)


if __name__ == "__main__":
    unittest.main()
