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


if __name__ == "__main__":
    unittest.main()
