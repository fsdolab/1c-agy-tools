import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import mcp_1c_runtime_server as srv  # noqa: E402


class TestMcp1cRuntimeServer(unittest.TestCase):
    def test_parse_ib_connection_and_canonical_key_parity(self) -> None:
        self.assertEqual(srv.parse_ib_connection_args('Srvr="127.0.0.1";Ref="DemoDev";'), ["/S", "127.0.0.1\\DemoDev"])
        self.assertEqual(srv.parse_ib_connection_args('File="C:\\Bases\\Dev";'), ["/F", "C:\\Bases\\Dev"])
        self.assertEqual(srv.parse_ib_connection_args('/s 127.0.0.1\\DemoDev'), ["/S", "127.0.0.1\\DemoDev"])
        self.assertEqual(srv.parse_ib_connection_args('127.0.0.1/DemoDev'), ["/S", "127.0.0.1/DemoDev"])

        k1 = srv.canonical_ib_key('Srvr="127.0.0.1";Ref="DemoDev";')
        k2 = srv.canonical_ib_key('/S 127.0.0.1\\demodev/')
        self.assertEqual(len(k1), 16)
        self.assertEqual(k1, k2)

        f1 = srv.canonical_ib_key('File="C:\\Bases\\MyDev\\";')
        f2 = srv.canonical_ib_key('/F c:/bases/mydev')
        self.assertEqual(f1, f2)
        self.assertNotEqual(k1, f1)

    def test_assert_safe_dev_ib_blocks_service_protected_and_unlisted(self) -> None:
        env = {
            "SYNC_IB_CONNECTION": 'Srvr="127.0.0.1";Ref="ERP-STR";',
            "PROTECTED_IB_PATTERNS": "*_PROD, *staging*",
            "RUNTIME_1C_ALLOWED_DBS": "127.0.0.1\\ERP_DEV, c:\\bases\\local_dev",
        }
        srv.assert_safe_dev_ib('Srvr="127.0.0.1";Ref="ERP_DEV";', env)

        with self.assertRaises(srv.RuntimeGuardError) as cm_str:
            srv.assert_safe_dev_ib('Srvr="127.0.0.1";Ref="OTHER-STR";', {})
        self.assertEqual(cm_str.exception.status, "forbidden")

        with self.assertRaises(srv.RuntimeGuardError):
            srv.assert_safe_dev_ib('Srvr="127.0.0.1";Ref="ERP-STR";', env)

        with self.assertRaises(srv.RuntimeGuardError):
            srv.assert_safe_dev_ib('Srvr="127.0.0.1";Ref="ERP_PROD";', env)

        with self.assertRaises(srv.RuntimeGuardError):
            srv.assert_safe_dev_ib('Srvr="127.0.0.1";Ref="UNLISTED_DEV";', env)

    def test_file_lock_contention_and_stale_recovery(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            conn = 'Srvr="127.0.0.1";Ref="DemoDev";'
            with srv.FileLock(root, conn, "op1"):
                with self.assertRaises(srv.RuntimeGuardError) as cm:
                    with srv.FileLock(root, conn, "op2"):
                        pass
                self.assertEqual(cm.exception.status, "locked")

            # Write stale lock for non-existent local PID
            lock_path = root / ".1cpt" / "locks" / f"ib-{srv.canonical_ib_key(conn)}.lock.json"
            lock_path.parent.mkdir(parents=True, exist_ok=True)
            import socket
            lock_path.write_text(
                json.dumps({"pid": 999999999, "host": socket.gethostname(), "operation": "dead"}),
                encoding="utf-8",
            )
            with srv.FileLock(root, conn, "recovered"):
                self.assertTrue(lock_path.is_file())
            self.assertFalse(lock_path.exists())

    def test_mask_secrets_and_parse_generation_id(self) -> None:
        raw = '/P "MyPass!1" Srvr="host";Pwd=InlinePwd; /N admin ONEC_PASSWORD=SecretEnv'
        masked = srv.mask_secrets(raw, ["MyPass!1", "InlinePwd"])
        self.assertNotIn("MyPass!1", masked)
        self.assertNotIn("InlinePwd", masked)
        self.assertNotIn("SecretEnv", masked)

        gen = "ABCDEF0123456789ABCDEF0123456789ABCDEF01"
        self.assertEqual(srv.parse_generation_id(f"GenerationID: {gen}"), gen.lower())
        self.assertIsNone(srv.parse_generation_id("no id here"))

    def test_plan_xml_partial_load_descriptors_and_deletions(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            xml_root = Path(tmp)
            (xml_root / "Documents" / "Order" / "Forms" / "Main" / "Ext").mkdir(parents=True)
            (xml_root / "CommonModules" / "CoreMod" / "Ext").mkdir(parents=True)
            (xml_root / "Configuration.xml").write_text("<MetaDataObject/>", encoding="utf-8")
            (xml_root / "Documents" / "Order.xml").write_text("<MetaDataObject/>", encoding="utf-8")
            (xml_root / "Documents" / "Order" / "Forms" / "Main.xml").write_text("<MetaDataObject/>", encoding="utf-8")
            (xml_root / "Documents" / "Order" / "Forms" / "Main" / "Ext" / "Form.xml").write_text("<Form/>", encoding="utf-8")
            (xml_root / "CommonModules" / "CoreMod" / "Ext" / "Module.bsl").write_text("// c", encoding="utf-8")

            plan = srv.plan_xml_partial_load(
                xml_root,
                [
                    "Documents/Order/Forms/Main/Ext/Form.xml",
                    "CommonModules/CoreMod/Ext/Module.bsl",
                    "Catalogs/Missing.xml",
                ],
            )
            self.assertIn("Documents/Order/Forms/Main/Ext/Form.xml", plan["list_entries"])
            self.assertIn("Documents/Order/Forms/Main.xml", plan["list_entries"])
            self.assertIn("Documents/Order.xml", plan["list_entries"])
            self.assertIn("CommonModules/CoreMod/Ext/Module.bsl", plan["list_entries"])
            self.assertEqual(plan["deleted_paths"], ["Catalogs/Missing.xml"])

    def test_check_syntax_rejects_disallowed_or_bare_extension_flag(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_1cv8 = Path(tmp) / ("1cv8.exe" if os.name == "nt" else "1cv8")
            fake_1cv8.write_text("dummy", encoding="utf-8")
            old_env = os.environ.copy()
            try:
                os.environ["DEV_IB_CONNECTION"] = 'Srvr="127.0.0.1";Ref="DemoDev";'
                os.environ["ONEC_BIN_PATH"] = str(fake_1cv8)
                os.environ["RUNTIME_1C_ENABLED"] = "true"
                srv._DOTENV_CACHE = None

                res = json.loads(
                    srv.runtime_1c_check_syntax(
                        flags=["-Extension"],
                        workspace_root=tmp,
                    )
                )
                self.assertEqual(res["ok"], False)
                self.assertEqual(res["status"], "invalid_argument")
            finally:
                os.environ.clear()
                os.environ.update(old_env)
                srv._DOTENV_CACHE = None

    def test_parsers_edt_tsv_and_junit_xml(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tsv = Path(tmp) / "edt.tsv"
            tsv.write_text(
                "Object\tSeverity\tCode\tMessage\nCommonModule.Foo\tError\tE01\tBroken ref\n",
                encoding="utf-8",
            )
            issues = srv.parse_edt_tsv_issues(tsv)
            self.assertEqual(len(issues), 1)
            self.assertEqual(issues[0]["severity"], "Error")

            junit = Path(tmp) / "junit.xml"
            junit.write_text(
                '<testsuite name="YAxUnit" tests="2"><testcase classname="M" name="T1"/><testcase classname="M" name="T2"><failure message="boom"/></testcase></testsuite>',
                encoding="utf-8",
            )
            parsed = srv.parse_junit_xml(junit)
            self.assertTrue(parsed["found"])
            self.assertEqual(parsed["tests"], 2)
            self.assertEqual(parsed["failures"], 1)
            self.assertEqual(parsed["failed_cases"][0]["name"], "T2")

    def test_disabled_graceful_and_load_changes_dry_run_and_debug_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_1cv8 = root / ("1cv8.exe" if os.name == "nt" else "1cv8")
            fake_1cv8.write_text("dummy", encoding="utf-8")
            xml_dir = root / "xml"
            (xml_dir / "CommonModules" / "TestMod" / "Ext").mkdir(parents=True)
            (xml_dir / "CommonModules" / "TestMod" / "Ext" / "Module.bsl").write_text("// ok", encoding="utf-8")

            old_env = os.environ.copy()
            try:
                os.environ["DEV_IB_CONNECTION"] = 'Srvr="127.0.0.1";Ref="DemoDev";'
                os.environ["ONEC_BIN_PATH"] = str(fake_1cv8)
                os.environ["RUNTIME_1C_ENABLED"] = "false"
                srv._DOTENV_CACHE = None

                disabled_res = json.loads(srv.runtime_1c_status(workspace_root=tmp))
                self.assertEqual(disabled_res["ok"], False)
                self.assertEqual(disabled_res["status"], "disabled")

                os.environ["RUNTIME_1C_ENABLED"] = "true"
                srv._DOTENV_CACHE = None

                dry_res = json.loads(
                    srv.runtime_1c_load_changes(
                        source_mode="explicit",
                        changed_files=["CommonModules/TestMod/Ext/Module.bsl"],
                        xml_dir=str(xml_dir),
                        dry_run=True,
                        workspace_root=tmp,
                    )
                )
                self.assertTrue(dry_res["ok"])
                self.assertEqual(dry_res["status"], "dry_run")
                self.assertEqual(dry_res["files_count"], 1)

                snap_path = root / ".1cpt" / "debug-snapshot.json"
                snap_path.parent.mkdir(parents=True, exist_ok=True)
                snap_path.write_text(json.dumps({"stack": ["Proc1"], "locals": {"x": 42}}), encoding="utf-8")
                snap_res = json.loads(srv.runtime_1c_read_debug_snapshot(workspace_root=tmp))
                self.assertTrue(snap_res["ok"])
                self.assertEqual(snap_res["snapshot"]["locals"]["x"], 42)
            finally:
                os.environ.clear()
                os.environ.update(old_env)
                srv._DOTENV_CACHE = None


if __name__ == "__main__":
    unittest.main()
