"""
Базовые дымовые тесты для всех Python MCP-серверов (`data_1c`, `rag_1c`, `techlog_ch`, `runtime_1c`):
- безопасный импорт (с поддержкой как реального `mcp` SDK v2 в `agy-venv`, так и стаба в системном Python);
- проверка return_annotation is str на зарегистрированных тулах (требование Pydantic v2 в `MCPServer`);
- проверка graceful degradation при отключении флагами `*_ENABLED=false`.
"""

import importlib
import importlib.util
import inspect
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


def _ensure_mcp_stub_if_missing() -> None:
    if importlib.util.find_spec("mcp") is not None:
        return
    mcp_pkg = types.ModuleType("mcp")
    server_pkg = types.ModuleType("mcp.server")
    mcpserver_mod = types.ModuleType("mcp.server.mcpserver")
    fastmcp_mod = types.ModuleType("mcp.server.fastmcp")

    class _StubMCPServer:
        def __init__(self, name: str) -> None:
            self.name = name
            self._registered: dict[str, object] = {}

        def tool(self, *args, **kwargs):
            def _dec(fn):
                self._registered[fn.__name__] = fn
                return fn

            return _dec

        def run(self) -> None:
            pass

    mcpserver_mod.MCPServer = _StubMCPServer  # type: ignore[attr-defined]
    fastmcp_mod.FastMCP = _StubMCPServer  # type: ignore[attr-defined]
    sys.modules.setdefault("mcp", mcp_pkg)
    sys.modules.setdefault("mcp.server", server_pkg)
    sys.modules.setdefault("mcp.server.mcpserver", mcpserver_mod)
    sys.modules.setdefault("mcp.server.fastmcp", fastmcp_mod)


class TestMcpServersSmoke(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        _ensure_mcp_stub_if_missing()
        cls.data_srv = importlib.import_module("mcp_1c_data_server")
        cls.rag_srv = importlib.import_module("mcp_pgvector_server")
        cls.tl_srv = importlib.import_module("mcp_techlog_ch_server")
        cls.rt_srv = importlib.import_module("mcp_1c_runtime_server")

    def test_all_four_servers_load_and_expose_tools(self) -> None:
        for mod in (self.data_srv, self.rag_srv, self.tl_srv, self.rt_srv):
            self.assertTrue(hasattr(mod, "mcp"), f"{mod.__name__} missing mcp instance")

    def test_disabled_flags_trigger_graceful_degradation(self) -> None:
        with patch.dict(os.environ, {"DATA_1C_ENABLED": "false"}, clear=False):
            payload = json.loads(self.data_srv.onec_data_status())
            self.assertEqual(payload.get("status"), "disabled")

        with patch.dict(os.environ, {"RAG_1C_ENABLED": "false"}, clear=False):
            payload = json.loads(self.rag_srv.rag_1c_status())
            self.assertEqual(payload.get("status"), "disabled")

        with patch.dict(os.environ, {"TECHLOG_CH_ENABLED": "false"}, clear=False):
            payload = json.loads(self.tl_srv.techlog_summary())
            self.assertEqual(payload.get("status"), "disabled")

        with patch.dict(os.environ, {"RUNTIME_1C_ENABLED": "false"}, clear=False):
            payload = json.loads(self.rt_srv.runtime_1c_status())
            self.assertEqual(payload.get("status"), "disabled")

    def test_status_tools_declare_str_return_annotation_for_sdk_v2(self) -> None:
        for fn in (
            self.data_srv.onec_data_status,
            self.rag_srv.rag_1c_status,
            self.tl_srv.techlog_summary,
            self.rt_srv.runtime_1c_status,
        ):
            sig = inspect.signature(fn, eval_str=True)
            self.assertIs(sig.return_annotation, str, f"{fn.__name__} must return str")

    def test_agy_project_env_takes_precedence_over_cwd_dotenv(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cwd_dir = tmp_path / "wrong_cwd"
            target_dir = tmp_path / "target_project"
            cwd_dir.mkdir(parents=True, exist_ok=True)
            target_dir.mkdir(parents=True, exist_ok=True)

            (cwd_dir / ".env").write_text(
                "\n".join([
                    "DATA_IB_URL=http://wrong-cwd/hs/agydata",
                    "DATA_IB_TIMEOUT=45",
                    "PGHOST=wrong-host",
                    "PGPASSWORD=wrong-pass",
                ]) + "\n",
                encoding="utf-8",
            )
            target_env = target_dir / ".env"
            target_env.write_text(
                "\n".join([
                    "DATA_IB_URL=http://target-1c/DEMOAI27/hs/agydata",
                    "PGHOST=target-pg",
                    "PGPASSWORD=target-pass",
                ]) + "\n",
                encoding="utf-8",
            )
            resolved_target = target_env.resolve()
            orig_cwd = Path.cwd()

            try:
                os.chdir(cwd_dir)

                with patch.dict(os.environ, {"AGY_PROJECT_ENV": str(target_env)}, clear=True):
                    self.data_srv.load_local_dotenv()
                    self.assertEqual(os.environ.get("DATA_IB_URL"), "http://target-1c/DEMOAI27/hs/agydata")
                    self.assertEqual(os.environ.get("DATA_IB_TIMEOUT"), "45")
                    self.assertEqual(self.data_srv._LOADED_ENV_PATH, resolved_target)

                    with patch.object(self.data_srv, "_call_1c", return_value={"ok": True, "service": "agydata"}):
                        active_payload = json.loads(self.data_srv.onec_data_status())
                    self.assertEqual(active_payload.get("status"), "active")
                    self.assertEqual(active_payload.get("env_path"), str(resolved_target))

                    with patch.dict(os.environ, {"DATA_1C_ENABLED": "false"}, clear=False):
                        disabled_payload = json.loads(self.data_srv.onec_data_status())
                    self.assertEqual(disabled_payload.get("status"), "disabled")
                    self.assertEqual(disabled_payload.get("env_path"), str(resolved_target))

                    with patch.object(self.data_srv, "_call_1c", side_effect=RuntimeError("conn refused")):
                        unavail_payload = json.loads(self.data_srv.onec_data_status())
                    self.assertEqual(unavail_payload.get("status"), "unavailable")
                    self.assertEqual(unavail_payload.get("env_path"), str(resolved_target))

                empty_env = tmp_path / "empty_project" / ".env"
                empty_env.parent.mkdir(parents=True, exist_ok=True)
                empty_env.write_text("PGHOST=only-pg\n", encoding="utf-8")
                with patch.dict(os.environ, {"AGY_PROJECT_ENV": str(empty_env), "DATA_IB_URL": ""}, clear=True):
                    os.chdir(empty_env.parent)
                    not_cfg_payload = json.loads(self.data_srv.onec_data_status())
                self.assertEqual(not_cfg_payload.get("status"), "not_configured")
                self.assertEqual(not_cfg_payload.get("env_path"), str(empty_env.resolve()))

                os.chdir(cwd_dir)
                with patch.dict(os.environ, {"AGY_PROJECT_ENV": str(target_env)}, clear=True):
                    self.rag_srv.load_local_dotenv()
                    self.assertEqual(self.rag_srv._LOADED_ENV_PATH, resolved_target)
                    self.assertEqual(os.environ.get("DATA_IB_TIMEOUT"), "45")
                    cfg = self.rag_srv.get_db_config()
                    self.assertEqual(cfg.get("host"), "target-pg")
                    self.assertEqual(cfg.get("password"), "target-pass")
            finally:
                os.chdir(orig_cwd)

    def test_workspace_root_isolation_and_active_project_pointer_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            proj_a = tmp_path / "proj_a"
            proj_b = tmp_path / "proj_b"
            proj_a.mkdir(parents=True, exist_ok=True)
            proj_b.mkdir(parents=True, exist_ok=True)

            env_a = proj_a / ".env"
            env_b = proj_b / ".env"
            env_a.write_text(
                "\n".join([
                    "TECHLOG_CH_URL=http://ch-a:8123",
                    "TECHLOG_CH_PROCESS_NAME=base_a",
                    "DATA_IB_URL=http://1c-a/hs/agydata",
                    "PGHOST=pg-a",
                    "PGPASSWORD=pass-a",
                ]) + "\n",
                encoding="utf-8",
            )
            env_b.write_text(
                "\n".join([
                    "TECHLOG_CH_URL=http://ch-b:8123",
                    "TECHLOG_CH_PROCESS_NAME=base_b",
                    "DATA_IB_URL=http://1c-b/hs/agydata",
                    "PGHOST=pg-b",
                    "PGPASSWORD=pass-b",
                ]) + "\n",
                encoding="utf-8",
            )
            pointer = tmp_path / "active-project-env.json"
            pointer.write_text(
                json.dumps({"workspaceRoot": str(proj_a), "envPath": str(env_a)}),
                encoding="utf-8",
            )

            plugin_root = SCRIPTS_DIR.parent
            orig_cwd = Path.cwd()
            try:
                os.chdir(plugin_root)
                with patch.dict(os.environ, {"AGY_ACTIVE_PROJECT_FILE": str(pointer)}, clear=True):
                    # Без workspace_root из каталога плагина -> fallback на указатель proj_a
                    scope_ptr = json.loads(self.tl_srv.techlog_get_scope_config())
                    self.assertEqual(scope_ptr.get("status"), "active")
                    self.assertEqual(scope_ptr.get("process_name"), "base_a")
                    self.assertEqual(scope_ptr.get("env_path"), str(env_a.resolve()))
                    self.assertNotIn("TECHLOG_CH_PROCESS_NAME", os.environ)

                    # Переключение между proj_b и proj_a через workspace_root без утечки в os.environ
                    scope_b = json.loads(self.tl_srv.techlog_get_scope_config(workspace_root=str(proj_b)))
                    self.assertEqual(scope_b.get("status"), "active")
                    self.assertEqual(scope_b.get("process_name"), "base_b")
                    self.assertEqual(scope_b.get("env_path"), str(env_b.resolve()))

                    scope_a = json.loads(self.tl_srv.techlog_get_scope_config(workspace_root=str(proj_a)))
                    self.assertEqual(scope_a.get("process_name"), "base_a")
                    self.assertEqual(scope_a.get("env_path"), str(env_a.resolve()))

                    # data_1c: явное переключение workspace_root
                    with patch.object(self.data_srv, "_call_1c", return_value={"ok": True}):
                        data_b = json.loads(self.data_srv.onec_data_status(workspace_root=str(proj_b)))
                        self.assertEqual(data_b.get("status"), "active")
                        self.assertEqual(data_b.get("env_path"), str(env_b.resolve()))

                    # rag_1c: явное переключение workspace_root
                    cfg_b = self.rag_srv.get_db_config(workspace_root=str(proj_b))
                    cfg_a = self.rag_srv.get_db_config(workspace_root=str(proj_a))
                    self.assertEqual(cfg_b.get("host"), "pg-b")
                    self.assertEqual(cfg_a.get("host"), "pg-a")

                    # runtime_1c: resolve_project_root использует pointer при cwd внутри plugin_root
                    self.assertEqual(self.rt_srv.resolve_project_root(), proj_a.resolve())
                    self.assertEqual(self.rt_srv.resolve_project_root(str(proj_b)), proj_b.resolve())
            finally:
                os.chdir(orig_cwd)


if __name__ == "__main__":
    unittest.main()
