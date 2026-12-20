"""All writes use a new fake 06-runtime below TEMP. No WSL, live state or application."""
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import uuid
import zipfile

sys.path.insert(0, str(Path(__file__).absolute().parent))
from test_aph_pg_archive import cluster, new, PRIVATE
import umi_cold_pair as pair


class Pair(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.out = self.root/"05-ops/backups"
        self.out.mkdir(parents=True)
        self.side = self.root/pair.SIDE
        self.pg = self.side/"pgdata"
        cluster(self.pg,79)
        self.origin = new(self.root,pair.IMAGE,b"test"*1024)
        self.st = self.side/"state"
        self.seed = b"SQ6="+os.urandom(32).hex().upper().encode("ascii")
        self.key = new(self.root,"05-ops/secrets/umi-c02-shadow.env",self.seed)
        identity = hmac.new(self.seed,(self.pg/"global/pg_control").read_bytes()[:8],"sha256")
        for f in ("PG_VERSION","postgresql.conf","postgresql.auto.conf","pg_ident.conf","pg_hba.conf"):
            identity.update((self.pg/f).read_bytes())
        self.mark = new(self.side,"cluster-binding",identity.hexdigest().encode())
        new(self.side,"postgres.log",b"do-not-include")
        self.owner = new(self.st,"owner.json",json.dumps(str(uuid.uuid4())).encode())
        new(self.st,"legacy-covered-all.json",b"true\n")
        self.tmp = new(self.st,".umi-"+str(uuid.uuid4())+".tmp",b'{"preview":"'+PRIVATE+b'"}')
        new(self.st,"task-"+"a"*64+".json",b'{"safe":"ok"}')
        new(self.st,"preferences.json",b'{"feature":true}')
        new(self.origin.parent,"legacy-snapshots/old.ext4",b"old")
        self.fake(pair.pg,"any_postgres",return_value=False)
        self.fake(pair.core,"listeners",return_value=set())
        self.fake(pair,"IMAGE_BYTES",new=self.origin.stat().st_size)
        self.image = self.fake(pair.ext,"inspect",return_value=47)
        self.fake(pair,"capacity",return_value=None)

    def fake(self,where,attr,**kw):
        obj = patch.object(where,attr,**kw)
        self.addCleanup(obj.stop)
        return obj.start()

    def reject(self):
        with self.assertRaises((pair.Refusal,OSError)):
            pair.capture(self.root)
        self.assertEqual(list(self.out.iterdir()),[])

    def test_roundtrip_and_separate_key_check(self):
        report = pair.capture(self.root)
        self.assertEqual(report["status"],"OFFLINE_PAIR")
        self.assertEqual(report["clusters"],2)
        self.assertEqual(report["state_files"],4)
        self.assertEqual(report["pending_files"],1)
        data = self.out/report["file"]
        self.assertEqual(hashlib.sha256(data.read_bytes()).hexdigest(),report["sha256"])
        self.assertNotIn(PRIVATE,data.read_bytes())
        self.assertNotIn(PRIVATE.decode(),json.dumps(report))
        self.assertNotIn(self.seed.decode(),json.dumps(report))
        args = self.root,data.name,report["sha256"]
        self.assertEqual(pair.open_bundle(*args),report)
        self.assertTrue(pair.open_bundle(*args,bind=True)["windows_binding_verified"])
        self.key.write_bytes(b"SQ6="+b"1"*64)
        with self.assertRaisesRegex(pair.Refusal,"BINDING"):
            pair.open_bundle(*args,bind=True)
        self.key.unlink()
        self.assertEqual(pair.open_bundle(*args),report)
        self.key.write_bytes(self.seed)
        before = self.origin.read_bytes()
        targets = set()
        for _ in range(2):
            copied = pair.open_bundle(*args,restore=True)
            self.assertTrue(copied.pop("windows_binding_verified"))
            path = self.root/copied.pop("copy")
            self.assertEqual(copied,report)
            self.assertEqual(path.parent,self.root/"06-runtime")
            self.assertEqual((path/pair.IMAGE).read_bytes(),before)
            self.assertFalse((path/"05-ops").exists())
            self.assertFalse((path/pair.SIDE/"postgres.log").exists())
            self.assertFalse((path/pair.IMAGE).with_name("legacy-snapshots").exists())
            self.assertEqual((path/pair.SIDE/"state"/self.tmp.name).read_bytes(),self.tmp.read_bytes())
            self.assertEqual((path/pair.SIDE/"cluster-binding").read_bytes(),self.mark.read_bytes())
            targets.add(path)
        self.assertEqual(len(targets),2)
        self.assertEqual(self.origin.read_bytes(),before)

    def test_restricted_birth_and_separate_receipt(self):
        records = self.out/"drill-reports"
        records.mkdir()
        report = pair.capture(self.root)
        raw = pair.serial(report)
        self.assertEqual(json.loads(raw), report)
        blob = self.out/report["file"]
        with pair.locked.restricted_read(blob):
            with self.assertRaises(OSError), blob.open("r+b"):
                self.fail("shared writer")
        self.key.unlink()
        arguments = (self.root, blob.name, report["sha256"], pair.core.digest(raw))
        result = pair.record(*arguments)
        self.assertEqual(result, report)
        receipt = records/(blob.stem+".receipt.json")
        self.assertEqual(receipt.read_bytes(), raw)
        self.assertNotIn(PRIVATE, raw)
        self.assertNotIn(self.seed, raw)
        with pair.locked.restricted_read(receipt):
            self.assertEqual(json.loads(receipt.read_bytes()), report)
        before = (receipt.stat().st_ino, receipt.read_bytes(), blob.stat().st_ino, blob.read_bytes())
        with self.assertRaises((pair.Refusal, OSError)):
            pair.record(*arguments)
        self.assertEqual(before,(receipt.stat().st_ino, receipt.read_bytes(),blob.stat().st_ino,blob.read_bytes()))
        self.assertEqual(list(records.iterdir()),[receipt])

    def test_record_requires_both_pins_and_exported_name(self):
        records = self.out/"drill-reports"
        records.mkdir()
        report = pair.capture(self.root)
        name, code = report["file"], report["sha256"]
        seal = pair.core.digest(pair.serial(report))
        for args in ((name, code, "f"*64), (name, "d"*64, seal),
                     ("../"+name,code,seal), (name,code,seal.upper()), (name,code,seal[:-1])):
            with self.assertRaises((pair.Refusal, OSError)):
                pair.record(self.root, *args)
            self.assertEqual(list(records.iterdir()), [])
        self.assertEqual(pair.open_bundle(self.root,name,code), report)

    def test_unrestricted_read_remains_compatible_but_no_new_receipt(self):
        records = self.out/"drill-reports"
        records.mkdir()
        report = pair.capture(self.root)
        name, code = report["file"], report["sha256"]
        seal = pair.core.digest(pair.serial(report))
        p = self.out/name
        data = p.read_bytes()
        p.unlink()
        p.write_bytes(data)
        self.assertEqual(pair.open_bundle(self.root, name, code), report)
        with self.assertRaises(OSError):
            pair.record(self.root, name, code, seal)
        self.assertEqual(list(records.iterdir()), [])

    def test_no_cleartext_fallback_on_private_check_error(self):
        with patch.object(pair.locked, "file_acl", side_effect=OSError("not private")):
            with self.assertRaises(OSError):
                pair.capture(self.root)
        self.assertFalse(list(self.out.iterdir()))

    def test_receipt_does_not_follow_hard_link(self):
        records = self.out/"drill-reports"
        records.mkdir()
        report = pair.capture(self.root)
        name, code = report["file"], report["sha256"]
        os.link(self.out/name,self.out/"other.enc")
        with self.assertRaises((pair.Refusal, OSError)):
            pair.record(self.root,name,code,pair.core.digest(pair.serial(report)))
        self.assertEqual(list(records.iterdir()),[])

    def test_pinned_parent_and_final_check(self):
        records = self.out/"drill-reports"
        records.mkdir()
        report = pair.capture(self.root)
        name, code = report["file"], report["sha256"]
        seal = pair.core.digest(pair.serial(report))
        destination = records/(Path(name).stem+".receipt.json")
        send = pair.locked.rename
        def guard(kernel,handle,path):
            with self.assertRaises(OSError):
                records.rename(records.with_name("moved"))
            send(kernel,handle,path)
            if path==destination:
                raise OSError("simulated post-publication failure")
        with patch.object(pair.locked, "rename", side_effect=guard):
            with self.assertRaises(OSError):
                pair.record(self.root,name,code,seal)
        self.assertFalse(list(records.iterdir()))
        self.assertEqual(pair.open_bundle(self.root,name,code), report)
        self.assertEqual(pair.record(self.root,name,code,seal), report)

    def test_last_source_check_failure_rolls_back_receipt(self):
        records = self.out/"drill-reports"
        records.mkdir()
        report = pair.capture(self.root)
        name, code = report["file"], report["sha256"]
        seal = pair.core.digest(pair.serial(report))
        blob = self.out/name
        before = blob.read_bytes()
        acl = pair.locked.file_acl
        source = []
        def fail(kernel,handle):
            if not source:
                source.append(handle.value)
            elif handle.value==source[0]:
                self.assertTrue((records/(blob.stem+".receipt.json")).is_file())
                raise OSError("last source check")
            acl(kernel,handle)
        with patch.object(pair.locked,"file_acl",side_effect=fail):
            with self.assertRaisesRegex(OSError,"last source check"):
                pair.record(self.root,name,code,seal)
        self.assertEqual(blob.read_bytes(), before)
        self.assertEqual(list(records.iterdir()), [])
        self.assertEqual(pair.record(self.root,name,code,seal),report)
        self.assertTrue(self.image.call_args.kwargs["capture"])

    def test_commit_uncertainty_stops_cli_after_successful_rename(self):
        from contextlib import redirect_stdout
        folder = self.out/"drill-reports"
        folder.mkdir()
        report = pair.capture(self.root)
        name, code = report["file"], report["sha256"]
        seal = pair.core.digest(pair.serial(report))
        source = self.out/name
        saved = source.read_bytes()
        target = folder/(source.stem+".receipt.json")
        tool = self.root/"05-ops/scripts/umi_cold_pair.py"

        def run():
            with patch.object(pair,"__file__",str(tool)), \
                 patch.object(sys,"argv",[str(tool),"record",name,code,seal]), \
                 redirect_stdout(io.StringIO()) as stdout:
                self.assertEqual(pair.main(),2)
                self.assertEqual(json.loads(stdout.getvalue()),{"error":"NEW_FILE_REQUIRES_INSPECTION"})
            self.assertEqual(source.read_bytes(),saved)
            self.assertEqual(list(folder.iterdir()),[target])
            self.assertEqual(target.read_bytes(),pair.serial(report))

        # Close the real descriptor first so the injected error never leaks a test handle.
        close = os.close
        for fail_at in (1,2):
            calls = []
            def fail(fd):
                close(fd)
                calls.append(fd)
                if len(calls)==fail_at:
                    raise OSError("close")
            with self.subTest(position=fail_at), patch.object(os,"close",side_effect=fail):
                run()
                self.assertEqual(len(calls),2)
            with self.assertRaisesRegex(pair.Refusal,"RECEIPT_EXISTS"):
                pair.record(self.root,name,code,seal)
            target.unlink()

        rename = pair.locked.rename
        def late_failure(kernel,handle,path):
            rename(kernel,handle,path)
            raise OSError("after rename")
        with patch.object(pair.locked,"rename",side_effect=late_failure), \
             patch.object(pair.locked,"_mark_for_delete",return_value=False):
            run()

    def test_window_must_accept_both_steps_for_each_new_file(self):
        reports = self.out/"drill-reports"
        reports.mkdir()
        grants = []
        def check(name, facts):
            self.assertRegex(name, r"^umi-cold-.*\.(?:enc|receipt\.json)$")
            self.assertEqual(facts["clusters"],2)
            self.assertNotIn("owner",facts)
            self.assertNotIn("copy",facts)
            where = self.out if name.endswith(".enc") else reports
            calls.append((name,(where/name).exists()))
            return grants.pop(0)

        for sequence in ([False], [True,False], [None], [True,1]):
            calls = []
            grants[:] = sequence
            with self.assertRaises(OSError):
                pair.capture(self.root,check_window=check)
            self.assertEqual(list(self.out.iterdir()),[reports])
            self.assertEqual([present for _,present in calls],[False,True][:len(sequence)])

        calls = []
        grants[:] = [True,True]
        result = pair.capture(self.root,check_window=check)
        name = result["file"]
        self.assertEqual(calls,[(name,False),(name,True)])
        args = self.root,name,result["sha256"],pair.core.digest(pair.serial(result))
        expected = (self.out/name).read_bytes()
        for sequence in ([False],[True,False]):
            calls = []
            grants[:] = sequence
            with self.assertRaises(OSError):
                pair.record(*args,check_window=check)
            self.assertEqual(list(reports.iterdir()),[])
            self.assertEqual([present for _,present in calls],[False,True][:len(sequence)])
        with self.assertRaises(EOFError):
            pair.record(*args,check_window=unittest.mock.Mock(side_effect=[True,EOFError()]))
        self.assertEqual(list(reports.iterdir()),[])
        self.assertEqual((self.out/name).read_bytes(),expected)
        calls = []
        grants[:] = [True,True]
        self.assertEqual(pair.record(*args,check_window=check),result)
        note = name[:-4]+".receipt.json"
        self.assertEqual(calls,[(note,False),(note,True)])
        self.assertEqual((reports/note).read_bytes(),pair.serial(result))

    def test_created_descriptor_failure_cleanup(self):
        import msvcrt
        with patch.object(msvcrt,"open_osfhandle",side_effect=OSError("fd fail")):
            with self.assertRaisesRegex(OSError,"fd fail"):
                pair.locked.new_bytes(self.out/"new.tmp",b"fake",restricted=True)
        self.assertEqual(list(self.out.iterdir()),[])

    def test_created_stream_failure_cleanup(self):
        with patch.object(os,"fdopen",side_effect=OSError("stream fail")):
            with self.assertRaisesRegex(OSError,"stream fail"):
                pair.locked.new_bytes(self.out/"new.tmp",b"fake",restricted=True)
        self.assertEqual(list(self.out.iterdir()),[])

    def test_failed_disposition_identifies_possible_residue(self):
        work = self.out/"new.tmp"
        with patch.object(pair.locked,"_mark_for_delete",return_value=False), \
             patch.object(pair.locked,"file_acl",side_effect=OSError("acl")):
            with self.assertRaises(pair.locked.OutputUncertain):
                pair.locked.new_bytes(work,b"fake",restricted=True)
        self.assertEqual(work.read_bytes(),b"")
        with self.assertRaises(OSError):
            pair.locked.new_bytes(work,b"not replaced",restricted=True)
        self.assertEqual(work.read_bytes(),b"")

    def test_pending_is_never_parsed_or_committed(self):
        for value in (b"",b'{"incomplete":',b'"unfinished"'):
            self.tmp.write_bytes(value)
            report = pair.capture(self.root)
            self.assertEqual(report["state_files"],4)
            self.assertEqual(report["pending_files"],1)
            copied = pair.open_bundle(self.root,report["file"],report["sha256"],restore=True)
            pending = self.root/copied["copy"]/pair.SIDE/"state"/self.tmp.name
            self.assertEqual(pending.read_bytes(),value)
            self.assertFalse(pending.with_suffix(".json").exists())

    def test_batch_cannot_be_renamed(self):
        original = pair.capture(self.root)
        copied = "umi-cold-20330301T211711Z-0123456789ab.enc"
        new(self.out,copied,(self.out/original["file"]).read_bytes())
        with self.assertRaisesRegex(pair.Refusal,"SCOPE_MISMATCH"):
            pair.open_bundle(self.root,copied,original["sha256"])

    def test_unbound_never_creates_private_copy(self):
        report = pair.capture(self.root)
        self.key.write_bytes(b"SQ6="+b"2"*64)
        with self.assertRaisesRegex(pair.Refusal,"BINDING_MISMATCH"):
            pair.open_bundle(self.root,report["file"],report["sha256"],restore=True)
        self.assertFalse(list((self.root/"06-runtime").glob("umi-copy-*")))

    def test_dirty_volume(self):
        self.image.side_effect = pair.Refusal("EXT_NOT_CLEAN")
        self.reject()

    def test_identical_clusters(self):
        self.image.return_value = 79
        self.reject()

    def test_missing_volume(self):
        self.origin.unlink()
        self.reject()

    def test_truncated_volume(self):
        self.origin.write_bytes(b"t")
        self.reject()

    def test_empty_pg_sort_directory_preserved_but_never_its_contents(self):
        temp = self.pg/"base/pgsql_tmp"
        temp.mkdir()
        report = pair.capture(self.root)
        copy = pair.open_bundle(self.root,report["file"],report["sha256"],restore=True)
        target = self.root/copy["copy"]/pair.PG/"base/pgsql_tmp"
        self.assertTrue(target.is_dir())
        self.assertEqual(list(target.iterdir()),[])
        new(temp,"live",b"unexpected contents")
        with self.assertRaises(pair.Refusal):
            pair.capture(self.root)

    def test_live_sidecar(self):
        new(self.pg,"postmaster.pid",b"99")
        self.reject()

    def test_active_or_unknown_application(self):
        for port in (4349,4351,15459,15461,15463,15465):
            with self.subTest(port=port),patch.object(pair.core,"listeners",return_value={port}):
                self.reject()
        with patch.object(pair.pg,"any_postgres",return_value=True):
            self.reject()

    def test_unclean_sidecar_control(self):
        from test_aph_pg_archive import control
        new(self.pg,"global/pg_control",control(79,6))
        self.reject()

    def test_missing_or_empty_transaction_log(self):
        new(self.pg,"pg_xact/0000",b"")
        self.reject()
        new(self.pg,"pg_xact/0000",b"x"*8193)
        self.reject()

    def test_no_stage_without_explicit_local_check(self):
        from contextlib import redirect_stdout
        args = ["tool","stage-private-copy","umi-cold-20261203T230000Z-333333333333.enc","a"*64]
        with patch.object(sys,"argv",args),patch.object(pair,"open_bundle",side_effect=AssertionError):
            with redirect_stdout(io.StringIO()):
                self.assertEqual(pair.main(),2)

    def test_bad_marker(self):
        self.mark.write_bytes(b"0"*63)
        self.reject()

    def test_no_unknown_state_or_secret(self):
        for name in ("key.pem","task-abc.json","nested/probe","other.json",".env",".umi-1.tmp"):
            with self.subTest(name=name):
                f = new(self.st,name,b'{"ok":1}')
                self.reject()
                f.unlink()
                if f.parent!=self.st:
                    f.parent.rmdir()

    def test_block_duplicates_secrets_and_wrong_person(self):
        self.owner.write_bytes(b"true")
        self.reject()
        self.owner.write_bytes(json.dumps(str(uuid.uuid4())).encode())
        for value in (b'{"a":1,"a":1}',b'{"nested":[{"access_token":"fake"}]}',b'{"bad":NaN}'):
            new(self.st,"preferences.json",value)
            self.reject()

    def test_required_owner(self):
        self.owner.unlink()
        self.reject()

    def test_hard_link(self):
        (self.st/"run-umi.json").hardlink_to(self.owner)
        self.reject()

    def test_drift_with_original_date(self):
        original = pair.inspect_wire
        def changed(*args,**kwargs):
            result = original(*args,**kwargs)
            info = self.origin.stat()
            self.origin.write_bytes(b"fake"*1024)
            os.utime(self.origin,ns=(info.st_atime_ns,info.st_mtime_ns))
            return result
        with patch.object(pair,"inspect_wire",side_effect=changed):
            self.reject()

    def test_no_fallback_if_dpapi_fails(self):
        with patch.object(pair.core,"dpapi",side_effect=OSError("SYNTHETIC")):
            self.reject()

    def test_digest_and_destructive_restore_never_inferred(self):
        snap = pair.capture(self.root)
        args = (self.root,snap["file"])
        for file,digest in [("../"+snap["file"],snap["sha256"]),(snap["file"],"f"*64)]:
            with self.assertRaises(pair.Refusal):
                pair.open_bundle(self.root,file,digest,restore=True)
        target = self.out/snap["file"]
        raw = bytearray(target.read_bytes())
        raw[len(raw)//2] ^= 1
        target.write_bytes(raw)
        with self.assertRaises(pair.Refusal):
            pair.open_bundle(*args,hashlib.sha256(raw).hexdigest(),restore=True)
        self.assertFalse(list((self.root/"06-runtime").glob("umi-copy-*")))

    def test_duplicate_or_missing_paths_and_different_scope(self):
        paths = list(pair.inventory(self.root))
        pair.names(paths)
        for bad in (paths+[paths[0]],paths+[pair.IMAGE.upper()],paths+["05-ops/secrets/foo"],
                    paths+[pair.PG+"../escape"],paths+["/absolute"],paths+["other"],
                    [n for n in paths if n!=pair.IMAGE],[n for n in paths if n!=pair.PG+"global/"]):
            with self.assertRaises(pair.Refusal):
                pair.names(bad)

    def test_caps_precede_decompression(self):
        class Bad(zipfile.ZipFile):
            def read(self,*args,**kwargs):
                self.fail_read = True
                raise AssertionError("must not read")
        with io.BytesIO() as stream:
            with zipfile.ZipFile(stream,"w",compression=zipfile.ZIP_DEFLATED) as z:
                for n in pair.inventory(self.root):
                    z.writestr(n,b"" if n.endswith("/") else b"x")
            with Bad(stream,"r") as z,self.assertRaises(pair.Refusal):
                pair.validate(z)

    def test_cannot_promote_if_sidecar_changes(self):
        original = pair.inspect_wire
        def changed(*args,**kwargs):
            result = original(*args,**kwargs)
            new(self.st,"run-umi.json",b"{}")
            return result
        with patch.object(pair,"inspect_wire",side_effect=changed):
            self.reject()

    def test_interrupted_copy_report_is_restricted(self):
        snap = pair.capture(self.root)
        with patch.object(pair.locked,"new_bytes",side_effect=OSError("SIMULATED")):
            with self.assertRaises(pair.locked.PartialCopy) as stopped:
                pair.open_bundle(self.root,snap["file"],snap["sha256"],restore=True)
            self.assertRegex(stopped.exception.relative,r"^06-runtime/umi-copy-[0-9a-f]{32}\.incomplete$")
            self.assertTrue((self.root/stopped.exception.relative).is_dir())
        self.assertTrue(self.origin.exists())
        self.assertEqual(pair.open_bundle(self.root,snap["file"],snap["sha256"]),snap)


@unittest.skipUnless(os.environ.get("LOCAL_PG17_TEST_BIN") and os.environ.get("UMI_TEST_EXT4"),
                     "requires opt-in PG17 tools and the dedicated synthetic Linux QA volume")
class NativePair(unittest.TestCase):
    def test_offline_qa_image_and_native_windows_sidecar(self):
        import shutil
        import test_aph_pg_archive as fixtures
        source = Path(os.environ["UMI_TEST_EXT4"])
        self.assertEqual(source.name,"umi-d362-qa-pg17.ext4")
        pair.core.local_volume(source)
        pair.core.directory(source.parent)
        self.assertEqual(source.resolve(),source)
        pair.core.local(source,False)
        with source.open("rb") as stream:
            stream.seek(1144)
            self.assertEqual(stream.read(16).rstrip(b"\0"),b"umi-c02-qa")
        helper = fixtures.Native()
        helper.setUp()
        self.addCleanup(helper.doCleanups)
        root = helper.root
        self.assertEqual(root,root.resolve())
        self.assertGreater(shutil.disk_usage(root).free,7*1024**3)
        path = helper.provision(Path(pair.PG),b"6147821")
        dest = root/pair.IMAGE
        dest.parent.mkdir(parents=True)
        with source.open("rb") as src,dest.open("xb") as dst:
            shutil.copyfileobj(src,dst,length=4*1024**2)
        seed = b"SQ6="+os.urandom(32).hex().upper().encode("ascii")
        new(root,"05-ops/secrets/umi-c02-shadow.env",seed)
        ident = hmac.new(seed,(path/"global/pg_control").read_bytes()[:8],"sha256")
        for file in ("PG_VERSION","postgresql.conf","postgresql.auto.conf","pg_ident.conf","pg_hba.conf"):
            ident.update((path/file).read_bytes())
        new(root,pair.MARKER,ident.hexdigest().encode())
        new(root,pair.STATE+"owner.json",json.dumps(str(uuid.uuid4())).encode())
        new(root,pair.STATE+".umi-"+str(uuid.uuid4())+".tmp",b'{"unfinished":')
        before = pair.inventory(root)
        # Both disk images keep their original label. Only the QA reader accepts the QA label.
        check = pair.ext.inspect
        with patch.object(pair.ext,"inspect",new=lambda image,pg,**opts:check(image,pg,label=b"umi-c02-qa",**opts)):
            saved = pair.capture(root)
            reports = root/"05-ops/backups/drill-reports"
            reports.mkdir()
            line = pair.serial(saved)
            receipt = pair.record(root,saved["file"],saved["sha256"],pair.core.digest(line))
            self.assertEqual(receipt,saved)
            self.assertEqual((reports/(Path(saved["file"]).stem+".receipt.json")).read_bytes(),line)
            restored = pair.open_bundle(root,saved["file"],saved["sha256"],restore=True)
        self.assertTrue(restored.pop("windows_binding_verified"))
        copy = root/restored.pop("copy")
        self.assertEqual(saved,restored)
        self.assertEqual(copy.resolve().parent,root/"06-runtime")
        self.assertNotEqual(copy/"06-runtime/shadow",root/"06-runtime/shadow")
        self.assertIn(b"6147821",helper.single(copy/pair.PG,b"SELECT value FROM marker;\n"))
        self.assertEqual(pair.inventory(root),before)
        self.assertEqual(pair.read_sources(root,before),saved["tree_sha256"])
        with (copy/pair.IMAGE).open("rb") as a,source.open("rb") as b:
            self.assertEqual(hashlib.file_digest(a,"sha256").digest(),hashlib.file_digest(b,"sha256").digest())


if __name__=="__main__":
    unittest.main()
