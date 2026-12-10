import asyncio
import inspect
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path, PurePosixPath, PureWindowsPath
from unittest.mock import patch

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

    def test_dotenv_unescape_and_dynamic_agy_project_env(self) -> None:
        with tempfile.TemporaryDirectory() as proj_tmp, tempfile.TemporaryDirectory() as cwd_tmp:
            proj_dir = Path(proj_tmp)
            env_path = proj_dir / ".env"
            env_path.write_text(
                '\ufeffDEV_IB_CONNECTION="Srvr=\\"127.0.0.1\\";Ref=\\"DEMOAI27\\";"\n'
                'ONEC_BIN_PATH="c:\\\\Program Files\\\\1cv8\\\\8.3.27\\\\bin"\n'
                "PROTECTED_IB_PATTERNS=*-STR,*_PROD # inline comment\n"
                "SINGLE_QUOTED='value\\\\kept'\n",
                encoding="utf-8",
            )
            parsed = srv._parse_dotenv_file(env_path)
            self.assertEqual(parsed["DEV_IB_CONNECTION"], 'Srvr="127.0.0.1";Ref="DEMOAI27";')
            self.assertEqual(parsed["ONEC_BIN_PATH"], r"c:\Program Files\1cv8\8.3.27\bin")
            self.assertEqual(parsed["PROTECTED_IB_PATTERNS"], "*-STR,*_PROD")
            self.assertEqual(parsed["SINGLE_QUOTED"], r"value\\kept")
            self.assertEqual(srv.parse_ib_connection_args(parsed["DEV_IB_CONNECTION"]), ["/S", r"127.0.0.1\DEMOAI27"])

            old_env = os.environ.copy()
            old_cwd = os.getcwd()
            try:
                for key in ("WORKSPACE_ROOT", "PROJECT_ROOT", "AGY_PROJECT_ENV", "ENV_FILE", "ENV_PATH", "DEV_IB_CONNECTION"):
                    os.environ.pop(key, None)
                os.environ["AGY_PROJECT_ENV"] = str(env_path)
                os.chdir(cwd_tmp)

                self.assertEqual(srv.resolve_project_root(), proj_dir.resolve())
                loaded1 = srv.load_local_dotenv()
                self.assertEqual(loaded1["DEV_IB_CONNECTION"], 'Srvr="127.0.0.1";Ref="DEMOAI27";')

                # Modify .env and verify immediate pickup without restart
                env_path.write_text('DEV_IB_CONNECTION="Srvr=\\"127.0.0.1\\";Ref=\\"DEMO2\\";"\n', encoding="utf-8")
                loaded2 = srv.load_local_dotenv()
                self.assertEqual(loaded2["DEV_IB_CONNECTION"], 'Srvr="127.0.0.1";Ref="DEMO2";')
            finally:
                os.chdir(old_cwd)
                os.environ.clear()
                os.environ.update(old_env)
                srv._DOTENV_CACHE = None

    def test_resolve_vanessa_epf_dir_and_run_vanessa_client_bin(self) -> None:
        from unittest.mock import patch

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bin_dir = root / "bin"
            bin_dir.mkdir()
            (bin_dir / ("1cv8c.exe" if os.name == "nt" else "1cv8c")).write_text("dummy", encoding="utf-8")
            (bin_dir / ("1cv8.exe" if os.name == "nt" else "1cv8")).write_text("dummy", encoding="utf-8")

            va_dir = root / "vanessa-cache" / "1.2.043.1"
            va_dir.mkdir(parents=True)
            epf_file = va_dir / "vanessa-automation.epf"
            epf_file.write_text("epf", encoding="utf-8")

            resolved = srv._resolve_vanessa_epf(str(va_dir), root)
            self.assertEqual(resolved, epf_file)

            va_parent = root / "vanessa-parent"
            (va_parent / "sub").mkdir(parents=True)
            nested_epf = va_parent / "sub" / "vanessa-automation-single.epf"
            nested_epf.write_text("epf", encoding="utf-8")
            self.assertEqual(srv._resolve_vanessa_epf(str(va_parent), root), nested_epf)

            captured_cmds: list[list[str]] = []

            def fake_run_process_tree(cmd: list[str], **_: object) -> dict[str, object]:
                captured_cmds.append(cmd)
                # Write a passing JUnit XML into the nested directory ОтчетJUnit.КаталогВыгрузкиJUnit
                for part in cmd:
                    if part.startswith("StartFeaturePlayer;VAParams="):
                        params_path = Path(part.split("=", 1)[1])
                        params = json.loads(params_path.read_text(encoding="utf-8"))
                        self.assertTrue(params.get("ДелатьОтчетВФорматеjUnit"))
                        self.assertTrue(params.get("ДелатьЛогВыполненияСценариевВТекстовыйФайл"))
                        self.assertIn("ИмяФайлаЛогВыполненияСценариев", params)
                        self.assertIn("КлиентТестирования", params)
                        junit_dir = Path(params["ОтчетJUnit"]["КаталогВыгрузкиJUnit"])
                        (junit_dir / "va.xml").write_text(
                            '<testsuite tests="1" failures="0" errors="0"><testcase name="ok"/></testsuite>',
                            encoding="utf-8",
                        )
                return {"exit_code": 0, "timed_out": False, "stdout": "", "stderr": ""}

            old_env = os.environ.copy()
            try:
                os.environ["DEV_IB_CONNECTION"] = 'Srvr="127.0.0.1";Ref="DemoDev";'
                os.environ["ONEC_BIN_PATH"] = str(bin_dir)
                os.environ["VANESSA_AUTOMATION_EPF"] = str(va_dir)
                os.environ["RUNTIME_1C_ENABLED"] = "true"
                srv._DOTENV_CACHE = None

                with patch.object(srv, "run_process_tree", side_effect=fake_run_process_tree):
                    res_thin = json.loads(srv.runtime_1c_run_vanessa(workspace_root=tmp))
                    self.assertTrue(res_thin["ok"])
                    self.assertIn("1cv8c", Path(captured_cmds[0][0]).name)
                    self.assertIn("/TESTMANAGER", captured_cmds[0])
                    self.assertNotIn("/RunModeOrdinaryApplication", captured_cmds[0])

                    res_thick = json.loads(srv.runtime_1c_run_vanessa(ordinary_app=True, workspace_root=tmp))
                    self.assertTrue(res_thick["ok"])
                    self.assertIn("1cv8", Path(captured_cmds[1][0]).name)
                    self.assertIn("/TESTMANAGER", captured_cmds[1])
                    self.assertIn("/RunModeOrdinaryApplication", captured_cmds[1])
            finally:
                os.environ.clear()
                os.environ.update(old_env)
                srv._DOTENV_CACHE = None

    def test_parse_ib_connection_args_file_paths_and_cross_language_ts_parity(self) -> None:
        samples = [
            'Srvr="127.0.0.1";Ref="DemoDev";',
            'File="C:\\Bases\\MyDev";',
            r"C:\Bases\DevBase",
            r"\\1c-srv\bases\DevBase",
            "/tmp/local_ib",
            "/srv/1c/devbase",
            "/files/ib",
            "/F /tmp/ib",
            "/F/tmp/ib",
            r"/S127.0.0.1\DemoDev",
            "127.0.0.1/DemoDev",
        ]
        self.assertEqual(srv.parse_ib_connection_args(r"C:\Bases\DevBase"), ["/F", r"C:\Bases\DevBase"])
        self.assertEqual(srv.parse_ib_connection_args(r"\\1c-srv\bases\DevBase"), ["/F", r"\\1c-srv\bases\DevBase"])
        self.assertEqual(srv.parse_ib_connection_args("/tmp/local_ib"), ["/F", "/tmp/local_ib"])
        self.assertEqual(srv.parse_ib_connection_args("/srv/1c/devbase"), ["/F", "/srv/1c/devbase"])
        self.assertEqual(srv.parse_ib_connection_args("/files/ib"), ["/F", "/files/ib"])
        self.assertEqual(srv.parse_ib_connection_args("/F/tmp/ib"), ["/F", "/tmp/ib"])
        self.assertEqual(srv.parse_ib_connection_args(r"/S127.0.0.1\DemoDev"), ["/S", r"127.0.0.1\DemoDev"])

        repo_root = Path(__file__).resolve().parents[4]
        guard_js = repo_root / "out" / "features" / "configuration" / "ibExecutionGuard.js"
        sync_js = repo_root / "out" / "features" / "repoSync" / "repoSyncCore.js"
        node_bin = shutil.which("node")
        if node_bin and guard_js.is_file() and sync_js.is_file():
            script = (
                "const g = require(process.argv[1]);"
                "const r = require(process.argv[2]);"
                "const samples = JSON.parse(process.argv[3]);"
                "console.log(JSON.stringify(samples.map(s => ({ s, args: r.parseIbConnectionArgs(s), key: g.canonicalIbLockKey(s) }))));"
            )
            proc = subprocess.run(
                [node_bin, "-e", script, str(guard_js), str(sync_js), json.dumps(samples)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=True,
            )
            ts_rows = json.loads(proc.stdout)
            for row in ts_rows:
                self.assertEqual(srv.parse_ib_connection_args(row["s"]), row["args"], f"Mismatch args for {row['s']}")
                self.assertEqual(srv.canonical_ib_key(row["s"]), row["key"], f"Mismatch key for {row['s']}")

    def test_validate_edt_quote_and_no_false_positive_ok(self) -> None:
        self.assertEqual(srv._quote_edt_arg(r"C:\My Path\edt"), '"C:/My Path/edt"')
        self.assertEqual(srv._quote_edt_arg(PureWindowsPath(r"C:\NoSpace\edt")), '"C:/NoSpace/edt"')
        self.assertEqual(srv._quote_edt_arg(PurePosixPath("/tmp/NoSpace/edt")), '"/tmp/NoSpace/edt"')
        self.assertEqual(srv._quote_edt_arg(Path(r"C:\NoSpace\edt")), '"C:/NoSpace/edt"')
        self.assertEqual(srv._quote_edt_arg("DemoCfg"), "DemoCfg")
        self.assertIsNone(srv._detect_edt_cli_error("Ошибок не обнаружено"))
        self.assertIsNotNone(srv._detect_edt_cli_error("Ошибка: неверный аргумент --project-list"))
        self.assertIsNotNone(srv._detect_edt_cli_error("Введите '$exception printStackTrace' для получения"))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            edt_dir = root / "cfg"
            edt_dir.mkdir()
            (edt_dir / ".project").write_text("<projectDescription><name>DemoCfg</name></projectDescription>", encoding="utf-8")
            fake_cli = root / ("1cedtcli.exe" if os.name == "nt" else "1cedtcli")
            fake_cli.write_text("dummy", encoding="utf-8")

            observed_cmds: list[str] = []

            def fake_exec(*, edt_cli: str, workspace: Path, command: str, timeout_sec: int, persistent: bool) -> dict[str, object]:
                observed_cmds.append(command)
                if command.startswith("import "):
                    return {
                        "exit_code": 0,
                        "timed_out": False,
                        "stdout": "1C:EDT> ",
                        "stderr": "",
                        "persistent_session": persistent,
                    }
                # Return exit_code=0 without writing report.tsv (simulating CLI failure on validate)
                return {
                    "exit_code": 0,
                    "timed_out": False,
                    "stdout": "Invalid argument --project-list",
                    "stderr": "",
                    "persistent_session": persistent,
                }

            old_env = os.environ.copy()
            try:
                os.environ["EDT_CLI_PATH"] = str(fake_cli)
                os.environ["EDT_PROJECT_SRC"] = str(edt_dir)
                os.environ["RUNTIME_1C_ENABLED"] = "true"
                srv._DOTENV_CACHE = None

                with patch.object(srv._EDT_MANAGER, "execute_command", side_effect=fake_exec):
                    res = json.loads(srv.runtime_1c_validate_edt(workspace_root=tmp))
                    self.assertFalse(res["ok"])
                    self.assertEqual(res["status"], "failed")
                    val_cmds = [c for c in observed_cmds if c.startswith("validate ")]
                    self.assertEqual(len(val_cmds), 1)
                    self.assertIn("--project-name-list DemoCfg", val_cmds[0])
            finally:
                os.environ.clear()
                os.environ.update(old_env)
                srv._DOTENV_CACHE = None

    def test_edt_mapping_octal_decode_and_changed_list(self) -> None:
        octal = '"src/Documents/\\320\\227\\320\\260\\320\\272\\320\\260\\320\\267/Ext/ObjectModule.bsl"'
        self.assertEqual(srv._decode_git_quoted_path(octal), "src/Documents/Заказ/Ext/ObjectModule.bsl")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Prepare XML dump targets
            for rel in (
                "Configuration.xml",
                "Ext/SessionModule.bsl",
                "CommonForms/ФормаНастройки.xml",
                "CommonForms/ФормаНастройки/Ext/Form.xml",
                "CommonForms/ФормаНастройки/Ext/Form/Module.bsl",
                "Roles/ПолныеПрава.xml",
                "Roles/ПолныеПрава/Ext/Rights.xml",
                "Catalogs/Товары.xml",
                "Catalogs/Товары/Ext/Predefined.xml",
                "Reports/Отчет.xml",
                "Reports/Отчет/Templates/Схема.xml",
                "Reports/Отчет/Templates/Схема/Ext/Template.xml",
            ):
                p = root / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text("<xml/>", encoding="utf-8")

            mapped = srv._map_edt_files_to_xml_files(
                [
                    {"relativePath": "src/Configuration/SessionModule.bsl", "status": "M"},
                    {"relativePath": "src/CommonForms/ФормаНастройки/Module.bsl", "status": "M"},
                    {"relativePath": "src/Roles/ПолныеПрава/Rights.rights", "status": "M"},
                    {"relativePath": "src/Catalogs/Товары/Товары.mdo", "status": "A"},
                    {"relativePath": "src/Reports/Отчет/Templates/Схема/Template.dcs", "status": "M"},
                ],
                root,
            )
            rel_paths = [m["relativePath"] for m in mapped]
            self.assertIn("Ext/SessionModule.bsl", rel_paths)
            self.assertIn("CommonForms/ФормаНастройки/Ext/Form/Module.bsl", rel_paths)
            self.assertIn("Roles/ПолныеПрава/Ext/Rights.xml", rel_paths)
            self.assertIn("Catalogs/Товары/Ext/Predefined.xml", rel_paths)
            self.assertIn("Reports/Отчет/Templates/Схема/Ext/Template.xml", rel_paths)

            list_dir = root / ".1cpt"
            list_dir.mkdir(exist_ok=True)
            (list_dir / "changed-files.txt").write_text("# comment\nCatalogs/Товары.xml\n\n", encoding="utf-8-sig")
            entries = srv._collect_git_changed_files(root, "changed_list", None)
            self.assertEqual(len(entries), 1)
            self.assertEqual(entries[0]["path"], "Catalogs/Товары.xml")
            self.assertFalse(srv._is_1c_metadata_source_file("epf/EPF/bin/EPF.epf"))
            self.assertFalse(srv._is_1c_metadata_source_file("cfg/.project"))
            self.assertTrue(srv._is_1c_metadata_source_file("cfg/src/Documents/Заказ/Module.bsl"))

    def test_prefers_mcp_sdk_v2_mcpserver_over_stub(self) -> None:
        import importlib.util
        import types

        created_instances: list[str] = []

        class FakeMCPServer:
            def __init__(self, name: str, **_: object) -> None:
                self.name = name
                created_instances.append(name)

            def tool(self, *_: object, **__: object):
                return lambda fn: fn

            def run(self, *_: object, **__: object) -> None:
                pass

        mcp_pkg = types.ModuleType("mcp")
        mcp_srv_pkg = types.ModuleType("mcp.server")
        mcp_v2_mod = types.ModuleType("mcp.server.mcpserver")
        mcp_v2_mod.MCPServer = FakeMCPServer  # type: ignore[attr-defined]

        with patch.dict(
            sys.modules,
            {
                "mcp": mcp_pkg,
                "mcp.server": mcp_srv_pkg,
                "mcp.server.mcpserver": mcp_v2_mod,
            },
        ):
            spec = importlib.util.spec_from_file_location("_probe_runtime_v2", SCRIPTS_DIR / "mcp_1c_runtime_server.py")
            assert spec and spec.loader
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            self.assertIsInstance(mod.mcp, FakeMCPServer)
            self.assertEqual(created_instances, ["runtime_1c"])

    def test_all_runtime_tools_have_str_return_signature_for_mcp_v2(self) -> None:
        tool_names = (
            "runtime_1c_status",
            "runtime_1c_check_connection",
            "runtime_1c_validate_edt",
            "runtime_1c_check_syntax",
            "runtime_1c_load_changes",
            "runtime_1c_run_yaxunit",
            "runtime_1c_run_vanessa",
            "runtime_1c_build_artifact",
            "runtime_1c_read_debug_snapshot",
        )
        for name in tool_names:
            fn = getattr(srv, name)
            sig = inspect.signature(fn, eval_str=True)
            self.assertIs(sig.return_annotation, str, msg=f"{name} must expose return_annotation=str")

        if hasattr(srv.mcp, "call_tool"):
            with tempfile.TemporaryDirectory() as tmp:
                res = asyncio.run(srv.mcp.call_tool("runtime_1c_status", {"workspace_root": tmp}))
                content = getattr(res, "content", res)
                first = content[0] if isinstance(content, (list, tuple)) else content
                payload = json.loads(first.text)
                self.assertEqual(payload.get("operation"), "runtime_1c_status")
                self.assertTrue(payload.get("ok"))


if __name__ == "__main__":
    unittest.main()
