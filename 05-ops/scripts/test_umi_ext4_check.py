"""Metadata checks. UMI_TEST_EXT4 may point ONLY at the read-only synthetic QA volume."""
import mmap
import os
from pathlib import Path
import struct
import sys
import unittest

sys.path.insert(0, str(Path(__file__).absolute().parent))
from umi_cold_pair import pg
import umi_ext4_check as ext


class Unit(unittest.TestCase):
    def test_seeded_crc(self):
        self.assertEqual(ext.crc(b"123456789"), pg.crc32c(b"123456789") ^ 0xffffffff)
        self.assertEqual(ext.crc(b"89", ext.crc(b"1234567")), ext.crc(b"123456789"))

    def test_blank_and_wrong_size(self):
        for image in [b"", b"\0" * 2048, b"wrong"]:
            with self.assertRaises(pg.Refusal):
                ext.inspect(image, pg)


@unittest.skipUnless(os.environ.get("UMI_TEST_EXT4"), "dedicated offline QA image not provided")
class Native(unittest.TestCase):
    def setUp(self):
        p = Path(os.environ["UMI_TEST_EXT4"])
        self.assertEqual(p.name, "umi-d362-qa-pg17.ext4")
        pg.core.local_volume(p)
        pg.core.directory(p.parent)
        pg.core.local(p,False)
        self.assertEqual(p.resolve(), p)
        self.assertEqual(p.stat().st_nlink, 1)
        f = p.open("rb")
        self.addCleanup(f.close)
        f.seek(1144)
        self.assertEqual(f.read(16).rstrip(b"\0"), b"umi-c02-qa")
        self.data = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_COPY)
        self.addCleanup(self.data.close)

    def check(self):
        return ext.inspect(self.data, pg, label=b"umi-c02-qa")

    def test_qa_cluster_metadata(self):
        self.assertGreater(self.check(), 0)

    def test_cannot_substitute_qa_for_daily(self):
        with self.assertRaises(pg.Refusal):
            ext.inspect(self.data, pg)

    def test_super_checksum(self):
        self.data[1024+48] ^= 4
        with self.assertRaises(pg.Refusal):
            self.check()

    def test_unclean_and_journal_bit_even_with_valid_checksum(self):
        for offset, mask in [(58, 1), (96, 4), (232, 1), (100, 0x10000)]:
            saved = self.data[1024:2048]
            address = 1024 + offset
            self.data[address:address+4] = struct.pack("<I", ext.u32(self.data,address) ^ mask)
            self.data[2044:2048] = struct.pack("<I",ext.crc(self.data[1024:2044]))
            with self.subTest(offset=offset), self.assertRaises(pg.Refusal):
                self.check()
            self.data[1024:2048] = saved

    def test_group_inode_and_directory_checksums(self):
        root = ext.u32(self.data,4096+8)*4096+256
        for off in [4096+16,root+30,ext.u32(self.data,root+60)*4096+10]:
            self.data[off] ^= 1
            with self.subTest(offset=off), self.assertRaises(pg.Refusal):
                self.check()
            self.data[off] ^= 1

    def test_directory_or_config_or_pg_substitution(self):
        reader = ext.Reader(self.data,pg,b"umi-c02-qa")
        for name in [b"identity.json", b"storage.json", b"pgdata/postgresql.conf", b"pgdata/global/pg_control",
                     b"pgdata/base/1/pg_filenode.map", b"pgdata/PG_VERSION"]:
            off = reader.offsets(reader.lookup(name))[0]
            self.data[off] ^= 1
            with self.subTest(path=name), self.assertRaises(pg.Refusal):
                self.check()
            self.data[off] ^= 1

    def test_sort_directory_cannot_hide_active_files(self):
        from unittest.mock import patch
        read = ext.Reader.members
        sample = ext.Reader(self.data,pg,b"umi-c02-qa")
        base = sample.lookup(b"pgdata/base",True)
        def with_contents(self,n):
            result = read(self,n)
            if n==base:
                result = dict(result)
                result[b"pgsql_tmp"] = result[b"1"]  # A non-empty directory.
            return result
        with patch.object(ext.Reader,"members",with_contents),self.assertRaises(pg.Refusal):
            self.check()

    def test_preserved_images_keep_their_previous_admission_rules(self):
        from unittest.mock import patch
        read=ext.Reader.members
        sample=ext.Reader(self.data,pg,b"umi-c02-qa")
        base=sample.lookup(b"pgdata/base",True)
        def with_contents(self,n):
            result=read(self,n)
            if n==base:
                result={**result,b"pgsql_tmp":result[b"1"]}
            return result
        with patch.object(ext.Reader,"members",with_contents):
            self.assertGreater(ext.inspect(self.data,pg,label=b"umi-c02-qa",capture=False),0)
            with self.assertRaises(pg.Refusal):
                ext.inspect(self.data,pg,label=b"umi-c02-qa",capture=True)

    def test_aged_out_or_empty_transaction_state(self):
        from unittest.mock import patch
        reader = ext.Reader(self.data,pg,b"umi-c02-qa")
        self.assertGreaterEqual(len(reader.read(b"pgdata/pg_xact/0000",8*1024**2)),8192)
        original = ext.Reader.node
        xact = reader.lookup(b"pgdata/pg_xact/0000")
        def empty(self,n):
            raw,seed = original(self,n)
            if n==xact:
                raw = raw[:4]+bytes(4)+raw[8:]
            return raw,seed
        with patch.object(ext.Reader,"node",empty),self.assertRaises(pg.Refusal):
            self.check()

    def test_missing_or_malformed_wal_header(self):
        reader = ext.Reader(self.data,pg,b"umi-c02-qa")
        ctrl = reader.read(b"pgdata/global/pg_control",8192)
        point,_,timeline = struct.unpack_from("<QQI",ctrl,32)
        wal = f"pgdata/pg_wal/{timeline:08X}{point>>32:08X}{point>>24&255:08X}".encode()
        offset = reader.offsets(reader.lookup(wal))[0]
        self.data[offset] ^= 1
        with self.assertRaises(pg.Refusal):
            self.check()


if __name__ == "__main__":
    unittest.main()
