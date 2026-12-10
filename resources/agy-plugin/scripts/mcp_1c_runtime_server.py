#!/usr/bin/env python3
"""1C-AGY Tools — Original MIT Clean-Room MCP Server `runtime_1c`.

Production-grade runtime orchestration for 1C:Enterprise 8.3.27+ and 1C:EDT 2026.2+:
- Strict IB safety guardrails (`*-STR`, `SYNC_IB_CONNECTION`, `PROTECTED_IB_PATTERNS`,
  optional `RUNTIME_1C_ALLOWED_DBS` allowlist).
- Cross-process exclusive IB locks in `.1cpt/locks/` compatible with TypeScript IDE runner.
- Generation tracking (`/GetConfigGenerationID`) in `.1cpt/ib-state/<ibKey>.json`.
- Headless execution on Windows & Linux (`xvfb-run -a`), process-tree termination on timeout.
- Persistent `1cedtcli` interactive session actor (`RUNTIME_1C_EDT_PERSISTENT`) with auto-recovery.
- Direct execution of incremental XML load (`-partial -listFile -Format Hierarchical`) +
  separate `/UpdateDBCfg -Dynamic-`, syntax check, YAxUnit, Vanessa Automation, and CI/CD artifact build.
"""

from __future__ import annotations

import atexit
import fnmatch
import functools
import glob
import hashlib
import json
import os
import platform
import queue
import re
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable

try:
    from mcp.server.fastmcp import FastMCP  # type: ignore
except ImportError:  # pragma: no cover - lightweight fallback for offline unittest / environments without mcp
    class FastMCP:  # type: ignore[no-redef]
        def __init__(self, name: str, **_: Any) -> None:
            self.name = name
            self._tools: dict[str, Callable[..., Any]] = {}

        def tool(self, *args: Any, **kwargs: Any) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
            def decorator(fn: Callable[..., Any]) -> Callable[..., Any]:
                self._tools[fn.__name__] = fn
                return fn
            return decorator

        def run(self, *args: Any, **kwargs: Any) -> None:
            raise RuntimeError("Python package 'mcp' is not installed. Install mcp to run the MCP server.")


_DOTENV_CACHE: dict[str, str] | None = None
_AUDIT_LOCK = threading.Lock()
_DEFAULT_MAX_TIMEOUT_SEC = 900
_DEFAULT_CHECK_FLAGS = ("-Server", "-ThinClient", "-WebClient", "-ExtendedModulesCheck")
_ALLOWED_CHECK_FLAGS = {
    "-ConfigLogIntegrity",
    "-IncorrectReferences",
    "-ThinClient",
    "-WebClient",
    "-Server",
    "-ExternalConnection",
    "-ExternalConnectionServer",
    "-MobileAppClient",
    "-MobileAppServer",
    "-MobileClient",
    "-MobileClientDigiSign",
    "-ExtendedModulesCheck",
    "-UnreferenceProcedures",
    "-HandlersExistence",
    "-EmptyHandlers",
    "-SupportsExtendedModulesCheck",
    "-AllExtensions",
}
_GEN_ID_RE = re.compile(r"\b([0-9a-fA-F]{40})\b")
_SECRETS_KV_RE = re.compile(
    r"(?i)((?:Pwd|Password|PGPASSWORD|ONEC_PASSWORD|SYNC_SECRET|TOKEN|SECRET)\s*[=:]\s*)(\"[^\"]*\"|'[^']*'|[^\s;,]+)"
)
_CLI_FLAG_SECRET_RE = re.compile(r"(?i)(/(?:P|AP)\s+)(\"[^\"]*\"|'[^']*'|\S+)")
_BASIC_AUTH_RE = re.compile(r"(?i)(https?://[^:/\s]+:)([^@/\s]+)(@)")


class RuntimeGuardError(Exception):
    """Raised when configuration is missing, disabled, or blocked by safety policies."""

    def __init__(self, status: str, message: str, hints: list[str] | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.message = message
        self.hints = hints or []


def _env_file_candidates_from_environ() -> list[Path]:
    out: list[Path] = []
    for var in ("AGY_PROJECT_ENV", "ENV_FILE", "ENV_PATH"):
        raw = (os.environ.get(var) or "").strip()
        if raw:
            p = Path(raw).expanduser()
            try:
                out.append(p.resolve())
            except OSError:
                out.append(p)
    return out


def resolve_project_root(explicit_root: str | None = None) -> Path:
    """Resolve workspace project root safely."""
    candidates = [
        explicit_root,
        os.environ.get("WORKSPACE_ROOT"),
        os.environ.get("PROJECT_ROOT"),
    ]
    for candidate in candidates:
        if candidate and candidate.strip():
            return Path(candidate.strip()).resolve()
    for env_file in _env_file_candidates_from_environ():
        return env_file.parent
    return Path.cwd().resolve()


def _parse_dotenv_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    try:
        text = path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return values
    escape_map = {'"': '"', "\\": "\\", "n": "\n", "r": "\r", "t": "\t"}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export "):].strip()
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == '"' and val[-1] == '"':
            val = re.sub(r'\\(["\\nrt])', lambda m: escape_map[m.group(1)], val[1:-1])
        elif len(val) >= 2 and val[0] == "'" and val[-1] == "'":
            val = val[1:-1]
        else:
            inline_comment = re.search(r"\s+#", val)
            if inline_comment:
                val = val[:inline_comment.start()].rstrip()
        if key:
            values[key] = val
    return values


def _resolve_dotenv_paths(project_root: Path | None = None) -> list[Path]:
    root = project_root or resolve_project_root()
    candidates: list[Path] = []
    if project_root is not None:
        candidates.extend([root / ".env", root / "env-agy" / ".env"])
        candidates.extend(_env_file_candidates_from_environ())
    else:
        candidates.extend(_env_file_candidates_from_environ())
        candidates.extend([root / ".env", root / "env-agy" / ".env"])
    candidates.append(Path(__file__).resolve().parents[1] / "env-agy" / ".env")
    seen: set[Path] = set()
    unique: list[Path] = []
    for p in candidates:
        try:
            rp = p.resolve()
        except OSError:
            rp = p
        if rp not in seen:
            seen.add(rp)
            unique.append(p)
    return unique


def load_local_dotenv(project_root: Path | None = None, force: bool = False) -> dict[str, str]:
    """Read `.env` files dynamically without mutating real OS secrets unnecessarily."""
    global _DOTENV_CACHE
    _ = force
    merged: dict[str, str] = {}
    for candidate in _resolve_dotenv_paths(project_root):
        for k, v in _parse_dotenv_file(candidate).items():
            merged.setdefault(k, v)
    merged.update(os.environ)
    if project_root is None:
        _DOTENV_CACHE = dict(merged)
    return merged


def _env_flag_enabled(env: dict[str, str], key: str, default: bool = True) -> bool:
    raw = str(env.get(key, "")).strip().lower()
    if not raw:
        return default
    return raw not in {"0", "false", "no", "off", "disabled"}


def mask_secrets(text: str, extra_secrets: Iterable[str] = ()) -> str:
    """Redact credentials, passwords and tokens before returning or logging."""
    if not text:
        return ""
    masked = _SECRETS_KV_RE.sub(r"\1***", text)
    masked = _CLI_FLAG_SECRET_RE.sub(r"\1***", masked)
    masked = _BASIC_AUTH_RE.sub(r"\1***\3", masked)
    for secret in extra_secrets:
        if secret and len(secret) >= 3:
            masked = masked.replace(secret, "***")
    return masked


def parse_ib_connection_args(connection: str) -> list[str]:
    """Parse 1C connection string (`Srvr=...;Ref=...;`, `File=...;`, `/S ...`, `/F ...`, `host\\base`)
    into CLI arguments matching `src/features/repoSync/repoSyncCore.ts` (`parseIbConnectionArgs`).
    """
    trimmed = (connection or "").strip()
    if not trimmed:
        return []

    srvr_match = re.search(r'(?:^|;)\s*Srvr\s*=\s*"?([^";]+)"?', trimmed, flags=re.IGNORECASE)
    ref_match = re.search(r'(?:^|;)\s*Ref\s*=\s*"?([^";]+)"?', trimmed, flags=re.IGNORECASE)
    if srvr_match and ref_match:
        return ["/S", f"{srvr_match.group(1).strip()}\\{ref_match.group(1).strip()}"]

    file_match = re.search(r'(?:^|;)\s*File\s*=\s*"?([^";]+)"?', trimmed, flags=re.IGNORECASE)
    if file_match:
        return ["/F", file_match.group(1).strip()]

    if re.match(r"^/[SF]\s+", trimmed, flags=re.IGNORECASE):
        flag = trimmed[:2].upper()
        value = re.sub(r'^"(.*)"$', r"\1", trimmed[2:].strip())
        return [flag, value]

    if re.match(r"^/[SF]", trimmed, flags=re.IGNORECASE):
        flag = trimmed[:2].upper()
        value = re.sub(r'^"(.*)"$', r"\1", trimmed[2:].strip())
        return [flag, value]

    if "\\" in trimmed or "/" in trimmed:
        return ["/S", re.sub(r'^"(.*)"$', r"\1", trimmed)]

    return ["/F", trimmed]


def canonical_ib_key(connection: str) -> str:
    """Compute canonical 16-hex SHA-256 IB key matching TypeScript `canonicalIbLockKey`."""
    args = parse_ib_connection_args(connection)
    if len(args) >= 2:
        flag = args[0].strip().upper()
        target = args[1].strip().rstrip("\\/").replace("\\", "/").lower()
        canonical = f"{flag}:{target}"
    else:
        canonical = (connection or "").strip().lower()
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _extract_db_identifier(connection: str) -> str:
    args = parse_ib_connection_args(connection)
    if len(args) >= 2:
        return args[1]
    return connection.strip()


def _parse_patterns(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [part.strip() for part in re.split(r"[,;\r\n]+", raw) if part.strip()]


def assert_safe_dev_ib(
    connection: str,
    env: dict[str, str],
    *,
    allow_protected: bool = False,
) -> None:
    """Block service `*-STR` databases, `SYNC_IB_CONNECTION`, `PROTECTED_IB_PATTERNS`, and unallowed DBs."""
    conn = (connection or "").strip()
    if not conn:
        raise RuntimeGuardError(
            "not_configured",
            "Не задана строка подключения к ИБ (DEV_IB_CONNECTION).",
            ["Укажите DEV_IB_CONNECTION в .env или передайте ib_connection явно."],
        )

    args = parse_ib_connection_args(conn)
    target_val = args[1] if len(args) >= 2 else conn
    target_norm = target_val.strip().lower()

    sync_conn = (env.get("SYNC_IB_CONNECTION") or "").strip()
    if sync_conn:
        if canonical_ib_key(conn) == canonical_ib_key(sync_conn) or conn.lower() == sync_conn.lower():
            raise RuntimeGuardError(
                "forbidden",
                "Заблокировано: подключение совпадает с сервисной базой синхронизации SYNC_IB_CONNECTION.",
                ["Используйте базу разработки DEV_IB_CONNECTION вместо SYNC_IB_CONNECTION."],
            )

    if re.search(r"(?:^|[\\/;=])[^\\/;=]+-str(?:$|[;\s\"])", conn, flags=re.IGNORECASE) or target_norm.endswith("-str"):
        raise RuntimeGuardError(
            "forbidden",
            f"Заблокировано: база '{mask_secrets(target_val)}' похожа на сервисную базу Хранилища (*-STR).",
            ["Операции разработки и тестирования запрещены на сервисных базах Хранилища 1С."],
        )

    if not allow_protected:
        patterns = _parse_patterns(env.get("PROTECTED_IB_PATTERNS"))
        for pat in patterns:
            pat_low = pat.lower()
            is_glob = any(ch in pat for ch in "*?[")
            matched = (
                fnmatch.fnmatch(conn.lower(), pat_low)
                or fnmatch.fnmatch(target_norm, pat_low)
                if is_glob
                else (pat_low in conn.lower() or pat_low in target_norm)
            )
            if matched:
                raise RuntimeGuardError(
                    "forbidden",
                    f"Заблокировано правилом PROTECTED_IB_PATTERNS ('{pat}'): целевая ИБ защищена от модификаций.",
                    ["Проверьте DEV_IB_CONNECTION и PROTECTED_IB_PATTERNS в .env."],
                )

    allowed_list = _parse_patterns(env.get("RUNTIME_1C_ALLOWED_DBS"))
    if allowed_list:
        allowed_hit = False
        for allowed in allowed_list:
            allowed_low = allowed.lower()
            is_glob = any(ch in allowed for ch in "*?[")
            if is_glob:
                if fnmatch.fnmatch(conn.lower(), allowed_low) or fnmatch.fnmatch(target_norm, allowed_low):
                    allowed_hit = True
                    break
            elif allowed_low == target_norm or allowed_low == conn.lower() or target_norm.endswith("/" + allowed_low) or target_norm.endswith("\\" + allowed_low):
                allowed_hit = True
                break
        if not allowed_hit:
            raise RuntimeGuardError(
                "forbidden",
                f"База '{mask_secrets(target_val)}' отсутствует в белом списке RUNTIME_1C_ALLOWED_DBS.",
                ["Добавьте разрешённую базу разработки в RUNTIME_1C_ALLOWED_DBS или исправьте ib_connection."],
            )


def _is_local_pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes

            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            SYNCHRONIZE = 0x00100000
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            handle = kernel32.OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
            if not handle:
                err = kernel32.GetLastError()
                # Access denied (5) still means process exists
                return err == 5
            try:
                WAIT_TIMEOUT = 0x00000102
                res = kernel32.WaitForSingleObject(handle, 0)
                return res == WAIT_TIMEOUT
            finally:
                kernel32.CloseHandle(handle)
        except Exception:
            return True
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


class FileLock:
    """Exclusive cross-process lock file in `.1cpt/locks/ib-<key>.lock.json`."""

    def __init__(
        self,
        project_root: Path,
        connection: str,
        operation: str,
        wait_timeout_sec: float = 0.0,
    ) -> None:
        self.project_root = project_root
        self.ib_key = canonical_ib_key(connection)
        self.operation = operation
        self.wait_timeout_sec = max(0.0, float(wait_timeout_sec))
        self.target_label = mask_secrets(_extract_db_identifier(connection))
        self.lock_path = project_root / ".1cpt" / "locks" / f"ib-{self.ib_key}.lock.json"
        self._acquired = False

    def _try_acquire_once(self) -> tuple[bool, dict[str, Any] | None]:
        self.lock_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "pid": os.getpid(),
            "host": socket.gethostname(),
            "startedAt": datetime.now(timezone.utc).isoformat(),
            "operation": self.operation,
            "targetLabel": self.target_label,
        }
        try:
            fd = os.open(str(self.lock_path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            try:
                os.write(fd, (json.dumps(payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
            finally:
                os.close(fd)
            self._acquired = True
            return True, None
        except FileExistsError:
            existing = self._read_existing()
            if existing and existing.get("host") == socket.gethostname():
                pid = existing.get("pid")
                if isinstance(pid, int) and not _is_local_pid_alive(pid):
                    try:
                        self.lock_path.unlink(missing_ok=True)
                    except OSError:
                        pass
                    return self._try_acquire_once()
            return False, existing

    def _read_existing(self) -> dict[str, Any] | None:
        try:
            data = json.loads(self.lock_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else None
        except Exception:
            return None

    def __enter__(self) -> "FileLock":
        deadline = time.monotonic() + self.wait_timeout_sec
        while True:
            ok, existing = self._try_acquire_once()
            if ok:
                return self
            if time.monotonic() >= deadline:
                holder = ""
                if existing:
                    holder = (
                        f" (занято PID {existing.get('pid')} на {existing.get('host')}, "
                        f"операция: {existing.get('operation')}, с {existing.get('startedAt')})"
                    )
                raise RuntimeGuardError(
                    "locked",
                    f"Информационная база {self.target_label} заблокирована другой операцией 1С{holder}.",
                    [f"Дождитесь завершения или проверьте lock-файл: {self.lock_path}"],
                )
            time.sleep(min(0.25, max(0.05, deadline - time.monotonic())))

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        if self._acquired:
            try:
                existing = self._read_existing()
                if not existing or existing.get("pid") == os.getpid():
                    self.lock_path.unlink(missing_ok=True)
            except OSError:
                pass
            self._acquired = False


def decode_1c_output(raw: bytes) -> str:
    """Decode `/Out` logs or subprocess bytes safely on Windows (CP866/CP1251/UTF-8) & Linux."""
    if not raw:
        return ""
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw.decode("utf-8-sig", errors="replace")
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        if os.name == "nt":
            try:
                return raw.decode("cp866")
            except UnicodeDecodeError:
                return raw.decode("cp1251", errors="replace")
        return raw.decode("utf-8", errors="replace")


def read_text_auto(path: Path) -> str:
    if not path.is_file():
        return ""
    try:
        return decode_1c_output(path.read_bytes())
    except OSError:
        return ""


def _kill_process_tree(proc: subprocess.Popen[bytes]) -> None:
    """Terminate subprocess and its entire child tree on Windows and POSIX."""
    if proc.poll() is not None:
        return
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                capture_output=True,
                check=False,
                timeout=10,
            )
        except Exception:
            pass
    else:
        try:
            os.killpg(os.getpgid(proc.pid), 15)
            time.sleep(0.3)
            if proc.poll() is None:
                os.killpg(os.getpgid(proc.pid), 9)
        except Exception:
            pass
    if proc.poll() is None:
        try:
            proc.kill()
        except Exception:
            pass


def _clamp_timeout(requested: float | None, env: dict[str, str], default_sec: int = 300) -> int:
    try:
        max_timeout = int(str(env.get("RUNTIME_1C_MAX_TIMEOUT_SEC", _DEFAULT_MAX_TIMEOUT_SEC)).strip() or _DEFAULT_MAX_TIMEOUT_SEC)
    except ValueError:
        max_timeout = _DEFAULT_MAX_TIMEOUT_SEC
    max_timeout = max(30, min(max_timeout, 7200))
    if requested is None:
        return min(default_sec, max_timeout)
    try:
        val = int(requested)
    except (TypeError, ValueError):
        return min(default_sec, max_timeout)
    return max(5, min(val, max_timeout))


def run_process_tree(
    args: list[str],
    *,
    cwd: Path,
    timeout_sec: int,
    env_overrides: dict[str, str] | None = None,
    use_xvfb_if_headless: bool = False,
    secrets_to_mask: Iterable[str] = (),
) -> dict[str, Any]:
    """Run subprocess in its own process group/session with strict timeout and tree kill."""
    cmd = list(args)
    if use_xvfb_if_headless and os.name != "nt" and not os.environ.get("DISPLAY") and shutil.which("xvfb-run"):
        cmd = ["xvfb-run", "-a", *cmd]

    proc_env = os.environ.copy()
    if env_overrides:
        proc_env.update(env_overrides)

    popen_kwargs: dict[str, Any] = {
        "cwd": str(cwd),
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "env": proc_env,
    }
    if os.name == "nt":
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
    else:
        popen_kwargs["start_new_session"] = True

    started = time.monotonic()
    timed_out = False
    proc = subprocess.Popen(cmd, **popen_kwargs)
    try:
        stdout_b, stderr_b = proc.communicate(timeout=timeout_sec)
        exit_code = proc.returncode if proc.returncode is not None else -1
    except subprocess.TimeoutExpired:
        timed_out = True
        _kill_process_tree(proc)
        try:
            stdout_b, stderr_b = proc.communicate(timeout=5)
        except Exception:
            stdout_b, stderr_b = b"", b""
        exit_code = -1

    duration_ms = int((time.monotonic() - started) * 1000)
    return {
        "exit_code": exit_code,
        "timed_out": timed_out,
        "duration_ms": duration_ms,
        "command": mask_secrets(" ".join(cmd), secrets_to_mask),
        "stdout": mask_secrets(decode_1c_output(stdout_b or b""), secrets_to_mask),
        "stderr": mask_secrets(decode_1c_output(stderr_b or b""), secrets_to_mask),
    }


def _newest_1c_version_binary(binary_names: tuple[str, ...]) -> str | None:
    roots = (
        [Path(r"C:\Program Files\1cv8"), Path(r"C:\Program Files (x86)\1cv8")]
        if os.name == "nt"
        else [Path("/opt/1cv8/x86_64"), Path("/opt/1cv8")]
    )
    hits: list[tuple[tuple[int, ...], Path]] = []
    for root in roots:
        if not root.is_dir():
            continue
        for entry in root.iterdir():
            if not entry.is_dir():
                continue
            ver_parts = tuple(int(p) for p in re.findall(r"\d+", entry.name))
            bin_dir = entry / "bin" if os.name == "nt" else entry
            for name in binary_names:
                cand = bin_dir / name
                if cand.is_file():
                    hits.append((ver_parts, cand))
    if not hits:
        return None
    hits.sort(key=lambda item: item[0], reverse=True)
    return str(hits[0][1])


def resolve_platform_bin(env: dict[str, str], kind: str = "thick") -> str | None:
    """Resolve `1cv8` (thick), `1cv8c` (thin), or `ibcmd` cleanly across Windows/Linux."""
    exe_suffix = ".exe" if os.name == "nt" else ""
    if kind == "ibcmd":
        explicit = (env.get("ONEC_IBCMD_PATH") or "").strip()
        if explicit and Path(explicit).is_file():
            return explicit
        names = (f"ibcmd{exe_suffix}",)
    elif kind == "thin":
        names = (f"1cv8c{exe_suffix}", f"1cv8{exe_suffix}")
    else:
        names = (f"1cv8{exe_suffix}",)

    env_bin = (env.get("ONEC_BIN_PATH") or env.get("PLATFORM_1C_BIN") or "").strip()
    if env_bin:
        p = Path(env_bin)
        if p.is_file():
            if kind == "thin" and p.name.lower().startswith("1cv8."):
                sibling = p.with_name(f"1cv8c{exe_suffix}")
                if sibling.is_file():
                    return str(sibling)
            if kind == "ibcmd" and not p.name.lower().startswith("ibcmd"):
                sibling = p.with_name(f"ibcmd{exe_suffix}")
                if sibling.is_file():
                    return str(sibling)
            return str(p)
        if p.is_dir():
            for name in names:
                cand = p / name
                if cand.is_file():
                    return str(cand)

    for name in names:
        found = shutil.which(name)
        if found:
            return found

    return _newest_1c_version_binary(names)


def resolve_edt_cli(env: dict[str, str]) -> str | None:
    """Resolve `1cedtcli` executable path."""
    exe_names = ("1cedtcli.exe", "1cedtcli.bat", "1cedtcli.cmd") if os.name == "nt" else ("1cedtcli",)
    explicit = (env.get("EDT_CLI_PATH") or "").strip()
    if explicit:
        p = Path(explicit)
        if p.is_file():
            return str(p)
        if p.is_dir():
            for name in exe_names:
                cand = p / name
                if cand.is_file():
                    return str(cand)

    for name in exe_names:
        found = shutil.which(name)
        if found:
            return found

    search_roots = (
        [Path(r"C:\Program Files\1C\1CEdt"), Path(r"C:\Program Files\1C")]
        if os.name == "nt"
        else [Path("/opt/1C/1CE/components"), Path("/opt/1C")]
    )
    for root in search_roots:
        if not root.is_dir():
            continue
        for name in exe_names:
            for hit in sorted(root.rglob(name), reverse=True):
                if hit.is_file():
                    return str(hit)
    return None


def _resolve_ib_credentials(
    env: dict[str, str],
    ib_connection: str | None = None,
    ib_user: str | None = None,
    ib_password: str | None = None,
) -> tuple[str, str, str]:
    conn = (ib_connection or env.get("DEV_IB_CONNECTION") or "").strip()
    user = (ib_user if ib_user is not None else env.get("DEV_IB_USER", "")).strip()
    password = ib_password if ib_password is not None else env.get("DEV_IB_PASSWORD", "")
    return conn, user, password


def _build_auth_args(user: str, password: str) -> list[str]:
    args: list[str] = []
    if user:
        args.extend(["/N", user])
    if password:
        args.extend(["/P", password])
    return args


def _append_audit_log(
    project_root: Path,
    operation: str,
    status: str,
    duration_ms: int,
    details: dict[str, Any] | None = None,
    secrets_to_mask: Iterable[str] = (),
) -> None:
    log_path = project_root / ".1cpt" / "logs" / "runtime-1c-audit.jsonl"
    record = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "pid": os.getpid(),
        "operation": operation,
        "status": status,
        "duration_ms": duration_ms,
        "details": details or {},
    }
    line = mask_secrets(json.dumps(record, ensure_ascii=False), secrets_to_mask)
    try:
        with _AUDIT_LOCK:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("a", encoding="utf-8") as fh:
                fh.write(line + "\n")
    except OSError:
        pass


def parse_generation_id(output: str) -> str | None:
    match = _GEN_ID_RE.search(output or "")
    return match.group(1).lower() if match else None


def generation_target_key(extension_name: str | None = None) -> str:
    ext = (extension_name or "").strip()
    return f"ext:{ext}" if ext else "cfg"


def read_ib_state(project_root: Path, connection: str) -> dict[str, Any]:
    ib_key = canonical_ib_key(connection)
    state_path = project_root / ".1cpt" / "ib-state" / f"{ib_key}.json"
    if not state_path.is_file():
        return {"version": 1, "ibKey": ib_key, "targets": {}}
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("targets"), dict):
            return data
    except Exception:
        pass
    return {"version": 1, "ibKey": ib_key, "targets": {}}


def write_ib_state(
    project_root: Path,
    connection: str,
    target_key: str,
    generation_id: str,
    files_count: int = 0,
    source: str = "mcp",
) -> Path:
    ib_key = canonical_ib_key(connection)
    state_dir = project_root / ".1cpt" / "ib-state"
    state_dir.mkdir(parents=True, exist_ok=True)
    state_path = state_dir / f"{ib_key}.json"
    state = read_ib_state(project_root, connection)
    state["version"] = 1
    state["ibKey"] = ib_key
    state.setdefault("targets", {})[target_key] = {
        "generationId": generation_id.lower(),
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "source": source,
        "filesCount": int(files_count),
    }
    tmp_path = state_path.with_suffix(f".json.tmp.{os.getpid()}.{uuid.uuid4().hex[:8]}")
    tmp_path.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp_path, state_path)
    return state_path


def query_generation_id(
    *,
    platform_bin: str,
    project_root: Path,
    connection: str,
    user: str,
    password: str,
    extension_name: str | None = None,
    timeout_sec: int = 120,
) -> tuple[str | None, str]:
    """Query `/GetConfigGenerationID` for configuration or extension."""
    out_fd, out_name = tempfile.mkstemp(prefix="1c-genid-", suffix=".log")
    os.close(out_fd)
    out_path = Path(out_name)
    try:
        args = [
            platform_bin,
            "DESIGNER",
            *parse_ib_connection_args(connection),
            *_build_auth_args(user, password),
            "/DisableStartupDialogs",
            "/DisableStartupMessages",
            "/GetConfigGenerationID",
        ]
        if extension_name:
            args.extend(["-Extension", extension_name])
        args.extend(["/Out", str(out_path)])
        res = run_process_tree(
            args,
            cwd=project_root,
            timeout_sec=timeout_sec,
            use_xvfb_if_headless=True,
            secrets_to_mask=[password] if password else (),
        )
        log_text = read_text_auto(out_path) or res["stdout"] or res["stderr"]
        return parse_generation_id(log_text), mask_secrets(log_text, [password] if password else ())
    finally:
        try:
            out_path.unlink(missing_ok=True)
        except OSError:
            pass


def parse_edt_tsv_issues(tsv_path: Path) -> list[dict[str, str]]:
    """Parse TSV validation report emitted by `1cedtcli validate`."""
    if not tsv_path.is_file():
        return []
    text = read_text_auto(tsv_path)
    issues: list[dict[str, str]] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        cols = raw_line.split("\t")
        if len(cols) >= 3 and cols[0].lower() in {"object", "объект", "path", "путь"}:
            continue
        if len(cols) >= 4:
            issues.append(
                {
                    "object": cols[0].strip(),
                    "severity": cols[1].strip(),
                    "code": cols[2].strip(),
                    "message": cols[3].strip(),
                }
            )
        else:
            issues.append({"object": "", "severity": "unknown", "code": "", "message": line})
    return issues


class EdtSessionManager:
    """Thread-safe persistent `1cedtcli` interactive actor (`RUNTIME_1C_EDT_PERSISTENT`)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[bytes] | None = None
        self._edt_cli: str | None = None
        self._workspace: Path | None = None
        self._stdout_q: queue.Queue[str | None] = queue.Queue()
        self._reader_thread: threading.Thread | None = None
        atexit.register(self.shutdown)

    def _start_reader(self, proc: subprocess.Popen[bytes]) -> None:
        self._stdout_q = queue.Queue()

        def _reader() -> None:
            buf = bytearray()
            assert proc.stdout is not None
            try:
                while True:
                    ch = proc.stdout.read(1)
                    if not ch:
                        if buf:
                            self._stdout_q.put(decode_1c_output(bytes(buf)))
                        break
                    buf.extend(ch)
                    if ch in (b"\n", b">"):
                        self._stdout_q.put(decode_1c_output(bytes(buf)))
                        buf.clear()
            except Exception:
                pass
            finally:
                self._stdout_q.put(None)

        t = threading.Thread(target=_reader, daemon=True, name="edt-cli-stdout-reader")
        t.start()
        self._reader_thread = t

    def _drain_until_prompt(self, timeout_sec: float) -> tuple[str, bool]:
        deadline = time.monotonic() + timeout_sec
        chunks: list[str] = []
        while time.monotonic() < deadline:
            remaining = max(0.05, min(0.5, deadline - time.monotonic()))
            try:
                piece = self._stdout_q.get(timeout=remaining)
            except queue.Empty:
                joined = "".join(chunks)
                if joined.rstrip().endswith("1C:EDT>"):
                    return joined, True
                continue
            if piece is None:
                return "".join(chunks), False
            chunks.append(piece)
            if "".join(chunks).rstrip().endswith("1C:EDT>"):
                return "".join(chunks), True
        return "".join(chunks), False

    def _ensure_started(self, edt_cli: str, workspace: Path, timeout_sec: int) -> None:
        if (
            self._proc is not None
            and self._proc.poll() is None
            and self._edt_cli == edt_cli
            and self._workspace == workspace
        ):
            return
        self.shutdown()
        workspace.mkdir(parents=True, exist_ok=True)
        popen_kwargs: dict[str, Any] = {
            "stdin": subprocess.PIPE,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.STDOUT,
            "cwd": str(workspace),
        }
        if os.name == "nt":
            popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
        else:
            popen_kwargs["start_new_session"] = True
        self._proc = subprocess.Popen([edt_cli, "-data", str(workspace)], **popen_kwargs)
        self._edt_cli = edt_cli
        self._workspace = workspace
        self._start_reader(self._proc)
        _, ready = self._drain_until_prompt(min(timeout_sec, 120))
        if not ready:
            self.shutdown()
            raise RuntimeError("Persistent 1cedtcli did not reach '1C:EDT>' prompt in time.")

    def execute_command(
        self,
        *,
        edt_cli: str,
        workspace: Path,
        command: str,
        timeout_sec: int,
        persistent: bool,
    ) -> dict[str, Any]:
        if not persistent:
            return self._run_oneshot(edt_cli=edt_cli, workspace=workspace, command=command, timeout_sec=timeout_sec)

        with self._lock:
            try:
                self._ensure_started(edt_cli, workspace, timeout_sec)
                assert self._proc is not None and self._proc.stdin is not None
                started = time.monotonic()
                self._proc.stdin.write((command.rstrip() + "\n").encode("utf-8"))
                self._proc.stdin.flush()
                output, ok = self._drain_until_prompt(timeout_sec)
                duration_ms = int((time.monotonic() - started) * 1000)
                if ok:
                    return {
                        "exit_code": 0,
                        "timed_out": False,
                        "duration_ms": duration_ms,
                        "persistent_session": True,
                        "stdout": output,
                        "stderr": "",
                    }
                self.shutdown()
            except Exception:
                self.shutdown()
            # Automatic fallback to one-shot invocation
            res = self._run_oneshot(edt_cli=edt_cli, workspace=workspace, command=command, timeout_sec=timeout_sec)
            res["persistent_session"] = False
            return res

    @staticmethod
    def _run_oneshot(*, edt_cli: str, workspace: Path, command: str, timeout_sec: int) -> dict[str, Any]:
        workspace.mkdir(parents=True, exist_ok=True)
        return run_process_tree(
            [edt_cli, "-data", str(workspace), "-command", command],
            cwd=workspace,
            timeout_sec=timeout_sec,
            use_xvfb_if_headless=False,
        )

    def shutdown(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is None:
            return
        if proc.poll() is None:
            try:
                if proc.stdin:
                    proc.stdin.write(b"exit --yes\n")
                    proc.stdin.flush()
                    proc.wait(timeout=3)
            except Exception:
                pass
            if proc.poll() is None:
                _kill_process_tree(proc)


_EDT_MANAGER = EdtSessionManager()


def _quote_edt_arg(value: str | Path) -> str:
    s = str(value).replace('"', '""')
    return f'"""{s}"""' if (" " in s or "\t" in s) else s


def _resolve_edt_project_dir(env: dict[str, str], project_root: Path, edt_project_path: str | None) -> Path:
    raw = (edt_project_path or env.get("EDT_PROJECT_SRC") or "").strip()
    if not raw:
        raise RuntimeGuardError(
            "not_configured",
            "Не задан путь к EDT-проекту (EDT_PROJECT_SRC).",
            ["Укажите EDT_PROJECT_SRC в .env или передайте edt_project_path явно."],
        )
    cand = Path(raw)
    if not cand.is_absolute():
        cand = (project_root / cand).resolve()
    else:
        cand = cand.resolve()
    if cand.name.lower() == "src" and (cand.parent / ".project").is_file():
        return cand.parent
    if (cand / ".project").is_file():
        return cand
    if cand.is_dir():
        return cand
    raise RuntimeGuardError(
        "not_configured",
        f"Каталог EDT-проекта не найден: {cand}",
        ["Проверьте EDT_PROJECT_SRC в .env."],
    )


def _read_edt_project_name(edt_dir: Path) -> str:
    proj_file = edt_dir / ".project"
    if proj_file.is_file():
        try:
            tree = ET.fromstring(proj_file.read_text(encoding="utf-8", errors="replace"))
            name_node = tree.find("name")
            if name_node is not None and name_node.text and name_node.text.strip():
                return name_node.text.strip()
        except Exception:
            pass
    return edt_dir.name


_STANDALONE_BSL_EXACT_NAMES = {
    "Module.bsl",
    "ObjectModule.bsl",
    "ManagerModule.bsl",
    "RecordSetModule.bsl",
    "ValueManagerModule.bsl",
    "CommandModule.bsl",
    "ApplicationModule.bsl",
    "ManagedApplicationModule.bsl",
    "OrdinaryApplicationModule.bsl",
    "SessionModule.bsl",
    "ExternalConnectionModule.bsl",
}


def _is_standalone_editable_module(rel: str) -> bool:
    norm = rel.replace("\\", "/")
    base = Path(norm).name
    if base not in _STANDALONE_BSL_EXACT_NAMES:
        return False
    if norm.startswith("Ext/") and base in {
        "ManagedApplicationModule.bsl",
        "OrdinaryApplicationModule.bsl",
        "SessionModule.bsl",
        "ExternalConnectionModule.bsl",
        "ApplicationModule.bsl",
    }:
        return True
    parts = [p for p in norm.split("/") if p]
    if len(parts) == 4 and parts[0] == "CommonModules" and parts[2] == "Ext" and base == "Module.bsl":
        return True
    if len(parts) == 4 and parts[2] == "Ext" and base in {
        "ObjectModule.bsl",
        "ManagerModule.bsl",
        "RecordSetModule.bsl",
        "ValueManagerModule.bsl",
    }:
        return True
    if len(parts) == 7 and parts[2] == "Forms" and parts[4] == "Ext" and parts[5] == "Form" and base == "Module.bsl":
        return True
    if len(parts) == 6 and parts[2] == "Commands" and parts[4] == "Ext" and base == "CommandModule.bsl":
        return True
    return False


def _map_edt_files_to_xml_files(edt_rel_files: Iterable[str], xml_root: Path) -> list[str]:
    """Map changed EDT `src/...` files to existing XML dump paths without full dump traversal."""
    matched: list[str] = []
    seen: set[str] = set()

    def _add(rel_path: str) -> None:
        norm = rel_path.replace("\\", "/")
        full_path = xml_root / norm
        if not full_path.is_file():
            return
        key = norm.lower()
        if key not in seen:
            seen.add(key)
            matched.append(norm)

    for raw in edt_rel_files:
        norm = raw.replace("\\", "/").lstrip("./")
        if "/src/" in norm:
            norm = "src/" + norm.split("/src/", 1)[1]
        if not norm.startswith("src/"):
            continue
        parts = [p for p in norm[len("src/"):].split("/") if p]
        if len(parts) < 2:
            continue
        meta_kind, obj_name = parts[0], parts[1]
        if meta_kind == "Configuration" and obj_name == "Configuration.mdo":
            _add("Configuration.xml")
            continue

        _add(f"{meta_kind}/{obj_name}.xml")
        last = parts[-1]
        if last.lower().endswith(".bsl"):
            bsl_base = Path(last).stem
            if len(parts) >= 4 and parts[2] == "Forms":
                _add(f"{meta_kind}/{obj_name}/Forms/{parts[3]}.xml")
                _add(f"{meta_kind}/{obj_name}/Forms/{parts[3]}/Ext/Form.xml")
                _add(f"{meta_kind}/{obj_name}/Forms/{parts[3]}/Ext/Form/Module.bsl")
            elif len(parts) >= 4 and parts[2] == "Commands":
                _add(f"{meta_kind}/{obj_name}/Commands/{parts[3]}/Ext/CommandModule.bsl")
            else:
                _add(f"{meta_kind}/{obj_name}/Ext/{bsl_base}.bsl")
        elif len(parts) >= 4 and parts[2] == "Forms":
            _add(f"{meta_kind}/{obj_name}/Forms/{parts[3]}.xml")
            _add(f"{meta_kind}/{obj_name}/Forms/{parts[3]}/Ext/Form.xml")
        elif len(parts) >= 4 and parts[2] == "Templates":
            _add(f"{meta_kind}/{obj_name}/Templates/{parts[3]}.xml")
            _add(f"{meta_kind}/{obj_name}/Templates/{parts[3]}/Ext/Template.xml")

    return matched


def plan_xml_partial_load(xml_root: Path, rel_paths: Iterable[str | dict[str, Any]]) -> dict[str, Any]:
    """Plan partial XML load matching TypeScript `planXmlPartialLoad` (including parent descriptors)."""
    list_entries: list[str] = []
    deleted_paths: list[str] = []
    added_descriptors: list[str] = []
    load_seen: set[str] = set()
    deleted_seen: set[str] = set()
    descriptor_seen: set[str] = set()
    has_config_dump_info = False

    def _push_load(rel_val: str, as_descriptor: bool) -> None:
        clean = rel_val.replace("\\", "/").lstrip("./")
        key = clean.lower()
        if not clean or Path(clean).name == "ConfigDumpInfo.xml":
            return
        if key not in load_seen:
            load_seen.add(key)
            list_entries.append(clean)
        if as_descriptor and key not in descriptor_seen:
            descriptor_seen.add(key)
            added_descriptors.append(clean)

    for item in rel_paths:
        if isinstance(item, dict):
            raw_rel = str(item.get("relativePath") or item.get("relative_path") or "")
            status = str(item.get("status") or "").strip().upper()
            explicit_del = bool(item.get("deleted"))
        else:
            raw_rel = str(item or "")
            status = ""
            explicit_del = False

        rel = raw_rel.replace("\\", "/").lstrip("./").strip("/")
        if not rel:
            continue
        if Path(rel).name == "ConfigDumpInfo.xml":
            has_config_dump_info = True
            continue

        abs_path = (xml_root / rel).resolve()
        if explicit_del or status == "D" or not abs_path.exists():
            dkey = rel.lower()
            if dkey not in deleted_seen:
                deleted_seen.add(dkey)
                deleted_paths.append(rel)
            continue

        _push_load(rel, False)

        is_new_object = status in {"A", "??"}
        if not is_new_object and _is_standalone_editable_module(rel):
            continue

        parts = [p for p in rel.split("/") if p]
        if len(parts) >= 2 and parts[0] not in {"Configuration.xml", "Ext"}:
            meta_kind = parts[0]
            obj_name = re.sub(r"\.xml$", "", parts[1], flags=re.IGNORECASE)
            obj_desc = f"{meta_kind}/{obj_name}.xml"
            if obj_desc.lower() != rel.lower() and (xml_root / obj_desc).is_file():
                _push_load(obj_desc, True)
            if len(parts) >= 4 and parts[2] == "Forms":
                form_name = re.sub(r"\.xml$", "", parts[3], flags=re.IGNORECASE)
                form_desc = f"{meta_kind}/{obj_name}/Forms/{form_name}.xml"
                if form_desc.lower() != rel.lower() and (xml_root / form_desc).is_file():
                    _push_load(form_desc, True)
            elif len(parts) >= 4 and parts[2] == "Templates":
                tpl_name = re.sub(r"\.xml$", "", parts[3], flags=re.IGNORECASE)
                tpl_desc = f"{meta_kind}/{obj_name}/Templates/{tpl_name}.xml"
                if tpl_desc.lower() != rel.lower() and (xml_root / tpl_desc).is_file():
                    _push_load(tpl_desc, True)

        if is_new_object and (xml_root / "Configuration.xml").is_file():
            _push_load("Configuration.xml", True)

    return {
        "list_entries": list_entries,
        "deleted_paths": deleted_paths,
        "added_descriptors": added_descriptors,
        "has_config_dump_info": has_config_dump_info,
    }


def parse_junit_xml(junit_path: Path) -> dict[str, Any]:
    """Parse JUnit XML test report generated by YAxUnit or Vanessa Automation."""
    if not junit_path.is_file():
        return {"found": False, "tests": 0, "failures": 0, "errors": 0, "skipped": 0, "failed_cases": []}
    try:
        root = ET.fromstring(read_text_auto(junit_path))
    except Exception as exc:
        return {"found": True, "parse_error": str(exc), "tests": 0, "failures": 0, "errors": 0, "skipped": 0, "failed_cases": []}

    suites = [root] if root.tag == "testsuite" else root.findall(".//testsuite")
    total_tests = 0
    total_failures = 0
    total_errors = 0
    total_skipped = 0
    failed_cases: list[dict[str, str]] = []

    if not suites and root.tag == "testsuites":
        total_tests = int(root.attrib.get("tests", 0) or 0)
        total_failures = int(root.attrib.get("failures", 0) or 0)
        total_errors = int(root.attrib.get("errors", 0) or 0)
        total_skipped = int(root.attrib.get("skipped", 0) or 0)

    for suite in suites:
        tcs = suite.findall(".//testcase")
        suite_tests = int(suite.attrib.get("tests", len(tcs)) or len(tcs))
        total_tests += suite_tests
        for tc in tcs:
            fail_node = tc.find("failure")
            err_node = tc.find("error")
            skip_node = tc.find("skipped")
            if fail_node is not None:
                total_failures += 1
                failed_cases.append(
                    {
                        "classname": tc.attrib.get("classname", ""),
                        "name": tc.attrib.get("name", ""),
                        "kind": "failure",
                        "message": (fail_node.attrib.get("message") or fail_node.text or "").strip()[:600],
                    }
                )
            elif err_node is not None:
                total_errors += 1
                failed_cases.append(
                    {
                        "classname": tc.attrib.get("classname", ""),
                        "name": tc.attrib.get("name", ""),
                        "kind": "error",
                        "message": (err_node.attrib.get("message") or err_node.text or "").strip()[:600],
                    }
                )
            elif skip_node is not None:
                total_skipped += 1

    return {
        "found": True,
        "tests": total_tests,
        "failures": total_failures,
        "errors": total_errors,
        "skipped": total_skipped,
        "failed_cases": failed_cases[:50],
    }


def _collect_git_changed_files(project_root: Path, source_mode: str, changed_files: list[str] | None) -> list[str]:
    if source_mode == "explicit":
        return list(changed_files or [])
    if source_mode == "changed_list":
        return list(changed_files or [])
    if source_mode == "git_head1":
        res = run_process_tree(
            ["git", "diff", "--name-only", "HEAD~1..HEAD"],
            cwd=project_root,
            timeout_sec=30,
        )
        return [line.strip() for line in res["stdout"].splitlines() if line.strip()]
    # Default: git_status
    res = run_process_tree(
        ["git", "status", "--porcelain", "-uall"],
        cwd=project_root,
        timeout_sec=30,
    )
    out: list[str] = []
    for raw in res["stdout"].splitlines():
        if len(raw) < 4:
            continue
        rel = raw[3:].strip()
        if " -> " in rel:
            rel = rel.split(" -> ", 1)[1].strip()
        if rel:
            out.append(rel.strip('"'))
    return out


def _safe_runtime_tool(op_name: str) -> Callable[[Callable[..., dict[str, Any]]], Callable[..., str]]:
    """Standardize JSON response, error isolation, secret masking, and audit logging."""

    def decorator(fn: Callable[..., dict[str, Any]]) -> Callable[..., str]:
        @functools.wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> str:
            started = time.monotonic()
            root = resolve_project_root(kwargs.get("workspace_root") if isinstance(kwargs.get("workspace_root"), str) else None)
            env = load_local_dotenv(root)
            secrets = [v for k, v in env.items() if "PASSWORD" in k or "SECRET" in k or "TOKEN" in k]
            if not _env_flag_enabled(env, "RUNTIME_1C_ENABLED", default=True):
                payload = {
                    "ok": False,
                    "status": "disabled",
                    "operation": op_name,
                    "duration_ms": 0,
                    "message": "Модуль runtime_1c отключён настройкой RUNTIME_1C_ENABLED=false.",
                    "hints": ["Включите module runtime в AGY Control Center или удалите RUNTIME_1C_ENABLED=false."],
                }
                return json.dumps(payload, ensure_ascii=False, indent=2)
            try:
                result = fn(*args, **kwargs)
                duration_ms = int((time.monotonic() - started) * 1000)
                result.setdefault("ok", True)
                result.setdefault("status", "ok" if result["ok"] else "failed")
                result["operation"] = op_name
                result["duration_ms"] = duration_ms
                _append_audit_log(
                    root,
                    op_name,
                    str(result.get("status", "ok")),
                    duration_ms,
                    {"ok": result.get("ok")},
                    secrets_to_mask=secrets,
                )
                return mask_secrets(json.dumps(result, ensure_ascii=False, indent=2), secrets)
            except RuntimeGuardError as guard_err:
                duration_ms = int((time.monotonic() - started) * 1000)
                payload = {
                    "ok": False,
                    "status": guard_err.status,
                    "operation": op_name,
                    "duration_ms": duration_ms,
                    "message": mask_secrets(guard_err.message, secrets),
                    "hints": guard_err.hints,
                }
                _append_audit_log(root, op_name, guard_err.status, duration_ms, {"error": guard_err.message}, secrets)
                return json.dumps(payload, ensure_ascii=False, indent=2)
            except Exception as exc:
                duration_ms = int((time.monotonic() - started) * 1000)
                msg = mask_secrets(str(exc), secrets)
                payload = {
                    "ok": False,
                    "status": "error",
                    "operation": op_name,
                    "duration_ms": duration_ms,
                    "message": msg,
                    "hints": ["Проверьте логи runtime-1c-audit.jsonl и переменные окружения."],
                }
                _append_audit_log(root, op_name, "error", duration_ms, {"error": msg}, secrets)
                return json.dumps(payload, ensure_ascii=False, indent=2)

        return wrapper

    return decorator


mcp = FastMCP("runtime_1c")


@mcp.tool()
@_safe_runtime_tool("runtime_1c_status")
def runtime_1c_status(workspace_root: str | None = None) -> dict[str, Any]:
    """Вернуть сводку готовности 1С-инструментов (`1cv8`, `1cv8c`, `ibcmd`, `1cedtcli`), ИБ и активных блокировок."""
    root = resolve_project_root(workspace_root)
    env = load_local_dotenv(root)
    env_files = [str(p) for p in _resolve_dotenv_paths(root) if p.is_file()]
    resolved_va_epf = _resolve_vanessa_epf(env.get("VANESSA_AUTOMATION_EPF") or "", root)
    thick = resolve_platform_bin(env, "thick")
    thin = resolve_platform_bin(env, "thin")
    ibcmd = resolve_platform_bin(env, "ibcmd")
    edt_cli = resolve_edt_cli(env)
    conn = (env.get("DEV_IB_CONNECTION") or "").strip()

    locks_dir = root / ".1cpt" / "locks"
    active_locks: list[dict[str, Any]] = []
    if locks_dir.is_dir():
        for lf in sorted(locks_dir.glob("ib-*.lock.json")):
            try:
                active_locks.append({"file": lf.name, **json.loads(lf.read_text(encoding="utf-8"))})
            except Exception:
                active_locks.append({"file": lf.name})

    ib_safe = False
    safety_note = "DEV_IB_CONNECTION not configured"
    if conn:
        try:
            assert_safe_dev_ib(conn, env)
            ib_safe = True
            safety_note = "ok"
        except RuntimeGuardError as ge:
            safety_note = ge.message

    return {
        "ok": True,
        "status": "ok" if (thick or edt_cli or conn) else "not_configured",
        "workspace_root": str(root),
        "env_file": env_files[0] if env_files else None,
        "resolved_vanessa_epf": str(resolved_va_epf) if resolved_va_epf else None,
        "platform": platform.platform(),
        "binaries": {
            "1cv8": thick,
            "1cv8c": thin,
            "ibcmd": ibcmd,
            "1cedtcli": edt_cli,
            "xvfb_run": shutil.which("xvfb-run") if os.name != "nt" else None,
        },
        "ib": {
            "configured": bool(conn),
            "ib_key": canonical_ib_key(conn) if conn else None,
            "target": mask_secrets(_extract_db_identifier(conn)) if conn else None,
            "safe": ib_safe,
            "safety_note": safety_note,
            "state": read_ib_state(root, conn) if conn else None,
        },
        "active_locks": active_locks,
        "edt_persistent": _env_flag_enabled(env, "RUNTIME_1C_EDT_PERSISTENT", default=True),
    }


@mcp.tool()
@_safe_runtime_tool("runtime_1c_check_connection")
def runtime_1c_check_connection(
    ib_connection: str | None = None,
    ib_user: str | None = None,
    ib_password: str | None = None,
    extension_name: str | None = None,
    timeout_sec: int = 120,
    workspace_root: str | None = None,
) -> dict[str, Any]:
    """Проверить подключение к ИБ разработки (без модификации данных) и получить `ConfigGenerationID`."""
    root = resolve_project_root(workspace_root)
    env = load_local_dotenv(root)
    conn, user, password = _resolve_ib_credentials(env, ib_connection, ib_user, ib_password)
    assert_safe_dev_ib(conn, env)
    thick = resolve_platform_bin(env, "thick")
    if not thick:
        raise RuntimeGuardError(
            "not_configured",
            "Не найден исполняемый файл платформы 1С (1cv8).",
            ["Задайте ONEC_BIN_PATH в .env."],
        )

    eff_timeout = _clamp_timeout(timeout_sec, env, default_sec=120)
    gen_id, output = query_generation_id(
        platform_bin=thick,
        project_root=root,
        connection=conn,
        user=user,
        password=password,
        extension_name=extension_name,
        timeout_sec=eff_timeout,
    )
    return {
        "ok": bool(gen_id),
        "status": "ok" if gen_id else "failed",
        "ib_key": canonical_ib_key(conn),
        "target": generation_target_key(extension_name),
        "generation_id": gen_id,
        "output_tail": output[-2000:],
    }


@mcp.tool()
@_safe_runtime_tool("runtime_1c_validate_edt")
def runtime_1c_validate_edt(
    edt_project_path: str | None = None,
    timeout_sec: int = 300,
    workspace_root: str | None = None,
) -> dict[str, Any]:
    """Выполнить валидацию проекта 1C:EDT через `1cedtcli validate` (persistent или one-shot) и вернуть ошибки в JSON."""
    root = resolve_project_root(workspace_root)
    env = load_local_dotenv(root)
    edt_cli = resolve_edt_cli(env)
    if not edt_cli:
        raise RuntimeGuardError(
            "not_configured",
            "Не найден 1cedtcli для валидации EDT-проекта.",
            ["Задайте EDT_CLI_PATH в .env."],
        )

    edt_dir = _resolve_edt_project_dir(env, root, edt_project_path)
    proj_name = _read_edt_project_name(edt_dir)
    persistent = _env_flag_enabled(env, "RUNTIME_1C_EDT_PERSISTENT", default=True)
    edt_ws = root / ".1cpt" / "edt-mcp-workspace"
    report_fd, report_name = tempfile.mkstemp(prefix="edt-validate-", suffix=".tsv")
    os.close(report_fd)
    report_path = Path(report_name)
    eff_timeout = _clamp_timeout(timeout_sec, env, default_sec=300)

    try:
        # Ensure project imported into dedicated workspace, then validate
        import_cmd = f"import --project {_quote_edt_arg(edt_dir)}"
        if not (edt_ws / ".metadata").is_dir() or persistent:
            _EDT_MANAGER.execute_command(
                edt_cli=edt_cli,
                workspace=edt_ws,
                command=import_cmd,
                timeout_sec=eff_timeout,
                persistent=persistent,
            )

        validate_cmd = f"validate --project-list {_quote_edt_arg(proj_name)} --file {_quote_edt_arg(report_path)}"
        res = _EDT_MANAGER.execute_command(
            edt_cli=edt_cli,
            workspace=edt_ws,
            command=validate_cmd,
            timeout_sec=eff_timeout,
            persistent=persistent,
        )
        issues = parse_edt_tsv_issues(report_path)
        errors_count = sum(1 for item in issues if "error" in item.get("severity", "").lower() or "ошиб" in item.get("severity", "").lower())
        ok = (not res["timed_out"]) and errors_count == 0
        return {
            "ok": ok,
            "status": "ok" if ok else "failed",
            "project": proj_name,
            "issues_count": len(issues),
            "errors_count": errors_count,
            "issues": issues[:100],
            "persistent_session": bool(res.get("persistent_session", persistent)),
            "output_tail": (res.get("stdout") or "")[-2000:],
        }
    finally:
        try:
            report_path.unlink(missing_ok=True)
        except OSError:
            pass


@mcp.tool()
@_safe_runtime_tool("runtime_1c_check_syntax")
def runtime_1c_check_syntax(
    flags: list[str] | None = None,
    extension_name: str | None = None,
    ib_connection: str | None = None,
    ib_user: str | None = None,
    ib_password: str | None = None,
    timeout_sec: int = 300,
    workspace_root: str | None = None,
) -> dict[str, Any]:
    """Запустить синтаксический контроль конфигурации/расширения (`/CheckConfig`) с официальными флагами 8.3.27."""
    root = resolve_project_root(workspace_root)
    env = load_local_dotenv(root)
    conn, user, password = _resolve_ib_credentials(env, ib_connection, ib_user, ib_password)
    assert_safe_dev_ib(conn, env)
    thick = resolve_platform_bin(env, "thick")
    if not thick:
        raise RuntimeGuardError("not_configured", "Не найден 1cv8.", ["Задайте ONEC_BIN_PATH в .env."])

    requested_flags = list(flags) if flags else list(_DEFAULT_CHECK_FLAGS)
    sanitized_flags: list[str] = []
    for f in requested_flags:
        flag = str(f).strip()
        if flag not in _ALLOWED_CHECK_FLAGS:
            raise RuntimeGuardError(
                "invalid_argument",
                f"Неподдерживаемый флаг /CheckConfig: '{flag}'.",
                [f"Разрешены только флаги платформы 8.3.27: {', '.join(sorted(_ALLOWED_CHECK_FLAGS))}"],
            )
        sanitized_flags.append(flag)

    if extension_name and "-Extension" not in sanitized_flags:
        sanitized_flags.extend(["-Extension", extension_name.strip()])

    eff_timeout = _clamp_timeout(timeout_sec, env, default_sec=300)
    out_fd, out_name = tempfile.mkstemp(prefix="1c-checkcfg-", suffix=".log")
    os.close(out_fd)
    out_path = Path(out_name)

    try:
        with FileLock(root, conn, "runtime_1c_check_syntax", wait_timeout_sec=30):
            cmd = [
                thick,
                "DESIGNER",
                *parse_ib_connection_args(conn),
                *_build_auth_args(user, password),
                "/DisableStartupDialogs",
                "/DisableStartupMessages",
                "/CheckConfig",
                *sanitized_flags,
                "/Out",
                str(out_path),
            ]
            res = run_process_tree(
                cmd,
                cwd=root,
                timeout_sec=eff_timeout,
                use_xvfb_if_headless=True,
                secrets_to_mask=[password] if password else (),
            )
        log_text = read_text_auto(out_path)
        ok = (not res["timed_out"]) and res["exit_code"] == 0
        return {
            "ok": ok,
            "status": "ok" if ok else "failed",
            "exit_code": res["exit_code"],
            "timed_out": res["timed_out"],
            "flags": sanitized_flags,
            "log_tail": mask_secrets(log_text[-6000:], [password] if password else ()),
        }
    finally:
        try:
            out_path.unlink(missing_ok=True)
        except OSError:
            pass


def _resolve_xml_and_edt_roots(env: dict[str, str], root: Path, xml_dir: str | None) -> tuple[Path, Path | None]:
    edt_src_raw = (env.get("EDT_PROJECT_SRC") or "").strip()
    edt_src = (root / edt_src_raw).resolve() if edt_src_raw and not Path(edt_src_raw).is_absolute() else (Path(edt_src_raw).resolve() if edt_src_raw else None)
    if xml_dir and xml_dir.strip():
        p = Path(xml_dir.strip())
        return (p.resolve() if p.is_absolute() else (root / p).resolve()), edt_src
    env_xml = (env.get("ONEC_XML_DIR") or env.get("XML_SRC_DIR") or "").strip()
    if env_xml:
        p = Path(env_xml)
        return (p.resolve() if p.is_absolute() else (root / p).resolve()), edt_src
    return (root / ".1cpt" / "xml-staging").resolve(), edt_src


@mcp.tool()
@_safe_runtime_tool("runtime_1c_load_changes")
def runtime_1c_load_changes(
    source_mode: str = "git_status",
    changed_files: list[str] | None = None,
    xml_dir: str | None = None,
    extension_name: str | None = None,
    update_db_cfg: bool = True,
    dynamic_update: bool = False,
    update_config_dump_info: bool = False,
    allow_external_changes: bool = False,
    dry_run: bool = False,
    ib_connection: str | None = None,
    ib_user: str | None = None,
    ib_password: str | None = None,
    timeout_sec: int = 420,
    workspace_root: str | None = None,
) -> dict[str, Any]:
    """Инкрементально загрузить изменения в ИБ (`-partial -listFile -Format Hierarchical`) и отдельно выполнить `/UpdateDBCfg`."""
    root = resolve_project_root(workspace_root)
    env = load_local_dotenv(root)
    conn, user, password = _resolve_ib_credentials(env, ib_connection, ib_user, ib_password)
    assert_safe_dev_ib(conn, env)
    thick = resolve_platform_bin(env, "thick")
    if not thick:
        raise RuntimeGuardError("not_configured", "Не найден 1cv8.", ["Задайте ONEC_BIN_PATH в .env."])

    xml_root, edt_src = _resolve_xml_and_edt_roots(env, root, xml_dir)
    raw_changed = _collect_git_changed_files(root, source_mode, changed_files)

    # Map EDT paths vs direct XML paths
    needs_edt_export = False
    edt_rel_files: list[str] = []
    rel_xml_files: list[str] = []
    for raw_item in raw_changed:
        p = Path(raw_item)
        abs_item = p.resolve() if p.is_absolute() else (root / p).resolve()
        in_edt = bool(edt_src and (abs_item == edt_src or edt_src in abs_item.parents or (edt_src.parent in abs_item.parents and abs_item.name == ".project")))
        if in_edt:
            needs_edt_export = True
            assert edt_src is not None
            edt_base = edt_src.parent if (edt_src.name.lower() == "src" and (edt_src.parent / ".project").is_file()) else edt_src
            try:
                edt_rel_files.append(str(abs_item.relative_to(edt_base)).replace("\\", "/"))
            except ValueError:
                edt_rel_files.append(raw_item.replace("\\", "/").strip("/"))
        try:
            rel_to_xml = abs_item.relative_to(xml_root)
            rel_xml_files.append(str(rel_to_xml).replace("\\", "/"))
        except ValueError:
            if not p.is_absolute() and not in_edt:
                rel_xml_files.append(raw_item.replace("\\", "/").strip("/"))

    if needs_edt_export and not dry_run:
        edt_cli = resolve_edt_cli(env)
        if not edt_cli:
            raise RuntimeGuardError(
                "not_configured",
                "Обнаружены изменения в EDT-проекте, но 1cedtcli не найден для экспорта XML в staging.",
                ["Задайте EDT_CLI_PATH в .env или экспортируйте XML вручную и передайте xml_dir."],
            )
        edt_dir = edt_src.parent if (edt_src and edt_src.name.lower() == "src" and (edt_src.parent / ".project").is_file()) else (edt_src or root)
        proj_name = _read_edt_project_name(edt_dir)
        xml_root.mkdir(parents=True, exist_ok=True)
        edt_ws = root / ".1cpt" / "edt-mcp-workspace"
        persistent = _env_flag_enabled(env, "RUNTIME_1C_EDT_PERSISTENT", default=True)
        eff_t = _clamp_timeout(timeout_sec, env, default_sec=420)
        _EDT_MANAGER.execute_command(
            edt_cli=edt_cli,
            workspace=edt_ws,
            command=f"import --project {_quote_edt_arg(edt_dir)}",
            timeout_sec=eff_t,
            persistent=persistent,
        )
        export_res = _EDT_MANAGER.execute_command(
            edt_cli=edt_cli,
            workspace=edt_ws,
            command=f"export --project-name {_quote_edt_arg(proj_name)} --configuration-files {_quote_edt_arg(xml_root)}",
            timeout_sec=eff_t,
            persistent=persistent,
        )
        if export_res["timed_out"]:
            raise RuntimeGuardError("timeout", "Таймаут экспорта EDT -> XML staging.")
        mapped_from_edt = _map_edt_files_to_xml_files(edt_rel_files, xml_root)
        for mapped_rel in mapped_from_edt:
            if mapped_rel not in rel_xml_files:
                rel_xml_files.append(mapped_rel)

    plan = plan_xml_partial_load(xml_root, rel_xml_files)
    if plan["deleted_paths"]:
        raise RuntimeGuardError(
            "manual_action_required",
            f"Обнаружены удалённые XML-файлы ({len(plan['deleted_paths'])}). Частичная загрузка удалений требует полной загрузки или ручного подтверждения.",
            ["Удалите объекты через IDE (с подтверждением) или выполните полную загрузку конфигурации."],
        )

    if dry_run:
        return {
            "ok": True,
            "status": "dry_run",
            "xml_root": str(xml_root),
            "needs_edt_export": needs_edt_export,
            "files_count": len(plan["list_entries"]),
            "files": plan["list_entries"][:200],
            "update_db_cfg": update_db_cfg,
            "dynamic_update": dynamic_update,
            "update_config_dump_info": update_config_dump_info,
        }

    if not plan["list_entries"]:
        return {
            "ok": True,
            "status": "no_changes",
            "message": "Нет изменённых XML-файлов для частичной загрузки.",
            "xml_root": str(xml_root),
            "files_count": 0,
        }

    eff_timeout = _clamp_timeout(timeout_sec, env, default_sec=420)
    list_fd, list_name = tempfile.mkstemp(prefix="1c-partial-", suffix=".txt")
    os.close(list_fd)
    list_path = Path(list_name)
    out1_fd, out1_name = tempfile.mkstemp(prefix="1c-load-", suffix=".log")
    os.close(out1_fd)
    out1_path = Path(out1_name)
    out2_fd, out2_name = tempfile.mkstemp(prefix="1c-updatedb-", suffix=".log")
    os.close(out2_fd)
    out2_path = Path(out2_name)

    try:
        # Strict UTF-8 with BOM, LF, no trailing blank lines
        list_path.write_bytes(("\n".join(plan["list_entries"]) + "\n").encode("utf-8-sig"))

        with FileLock(root, conn, "runtime_1c_load_changes", wait_timeout_sec=30):
            target_key = generation_target_key(extension_name)
            state = read_ib_state(root, conn)
            expected_gen = (state.get("targets", {}).get(target_key) or {}).get("generationId")
            current_gen, _ = query_generation_id(
                platform_bin=thick,
                project_root=root,
                connection=conn,
                user=user,
                password=password,
                extension_name=extension_name,
                timeout_sec=min(eff_timeout, 120),
            )
            if expected_gen and current_gen and expected_gen.lower() != current_gen.lower() and not allow_external_changes:
                raise RuntimeGuardError(
                    "generation_mismatch",
                    f"Поколение конфигурации ИБ изменилось извне (ожидалось {expected_gen[:12]}, в ИБ {current_gen[:12]}).",
                    ["Синхронизируйтесь с ИБ или передайте allow_external_changes=true после проверки."],
                )

            # Step 1: Partial XML load (NEVER combined with /UpdateDBCfg)
            load_cmd = [
                thick,
                "DESIGNER",
                *parse_ib_connection_args(conn),
                *_build_auth_args(user, password),
                "/DisableStartupDialogs",
                "/DisableStartupMessages",
                "/LoadConfigFromFiles",
                str(xml_root),
            ]
            if extension_name:
                load_cmd.extend(["-Extension", extension_name.strip()])
            load_cmd.extend(["-partial", "-listFile", str(list_path), "-Format", "Hierarchical"])
            if update_config_dump_info:
                load_cmd.append("-updateConfigDumpInfo")
            load_cmd.extend(["/Out", str(out1_path)])

            load_res = run_process_tree(
                load_cmd,
                cwd=root,
                timeout_sec=eff_timeout,
                use_xvfb_if_headless=True,
                secrets_to_mask=[password] if password else (),
            )
            load_log = read_text_auto(out1_path)
            if load_res["timed_out"] or load_res["exit_code"] != 0:
                return {
                    "ok": False,
                    "status": "timeout" if load_res["timed_out"] else "failed",
                    "step": "LoadConfigFromFiles",
                    "exit_code": load_res["exit_code"],
                    "files_count": len(plan["list_entries"]),
                    "log_tail": mask_secrets(load_log[-4000:], [password] if password else ()),
                }

            update_log = ""
            if update_db_cfg:
                conn_args = parse_ib_connection_args(conn)
                upd_cmd = [
                    thick,
                    "DESIGNER",
                    *conn_args,
                    *_build_auth_args(user, password),
                    "/DisableStartupDialogs",
                    "/DisableStartupMessages",
                    "/UpdateDBCfg",
                    "-Dynamic+" if dynamic_update else "-Dynamic-",
                ]
                if not extension_name and conn_args and conn_args[0] == "/S":
                    upd_cmd.append("-Server")
                if extension_name:
                    upd_cmd.extend(["-Extension", extension_name.strip()])
                upd_cmd.extend(["/Out", str(out2_path)])

                upd_res = run_process_tree(
                    upd_cmd,
                    cwd=root,
                    timeout_sec=eff_timeout,
                    use_xvfb_if_headless=True,
                    secrets_to_mask=[password] if password else (),
                )
                update_log = read_text_auto(out2_path)
                if upd_res["timed_out"] or upd_res["exit_code"] != 0:
                    return {
                        "ok": False,
                        "status": "timeout" if upd_res["timed_out"] else "failed",
                        "step": "UpdateDBCfg",
                        "exit_code": upd_res["exit_code"],
                        "files_count": len(plan["list_entries"]),
                        "load_log_tail": mask_secrets(load_log[-2000:], [password] if password else ()),
                        "update_log_tail": mask_secrets(update_log[-4000:], [password] if password else ()),
                    }

            new_gen, _ = query_generation_id(
                platform_bin=thick,
                project_root=root,
                connection=conn,
                user=user,
                password=password,
                extension_name=extension_name,
                timeout_sec=min(eff_timeout, 120),
            )
            if new_gen:
                write_ib_state(root, conn, target_key, new_gen, files_count=len(plan["list_entries"]), source="mcp")

            return {
                "ok": True,
                "status": "ok",
                "files_count": len(plan["list_entries"]),
                "files": plan["list_entries"][:100],
                "update_db_cfg": update_db_cfg,
                "dynamic_mode": "-Dynamic+" if dynamic_update else "-Dynamic-",
                "generation_id": new_gen,
                "load_log_tail": mask_secrets(load_log[-2000:], [password] if password else ()),
                "update_log_tail": mask_secrets(update_log[-2000:], [password] if password else ()),
            }
    finally:
        for p in (list_path, out1_path, out2_path):
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass


@mcp.tool()
@_safe_runtime_tool("runtime_1c_run_yaxunit")
def runtime_1c_run_yaxunit(
    filter_modules: list[str] | None = None,
    extension_name: str | None = None,
    config_path: str | None = None,
    ordinary_app: bool = False,
    ib_connection: str | None = None,
    ib_user: str | None = None,
    ib_password: str | None = None,
    timeout_sec: int = 300,
    workspace_root: str | None = None,
) -> dict[str, Any]:
    """Запустить тесты YAxUnit напрямую через `1cv8c` (без vrunner/OneScript) с отчётом JUnit XML."""
    root = resolve_project_root(workspace_root)
    env = load_local_dotenv(root)
    conn, user, password = _resolve_ib_credentials(env, ib_connection, ib_user, ib_password)
    assert_safe_dev_ib(conn, env)
    client_bin = (
        resolve_platform_bin(env, "thick")
        if ordinary_app
        else (resolve_platform_bin(env, "thin") or resolve_platform_bin(env, "thick"))
    )
    if not client_bin:
        raise RuntimeGuardError("not_configured", "Не найден 1cv8c / 1cv8.", ["Задайте ONEC_BIN_PATH в .env."])

    eff_timeout = _clamp_timeout(timeout_sec, env, default_sec=300)
    run_id = uuid.uuid4().hex[:8]
    reports_dir = root / ".1cpt" / "reports" / f"yaxunit-{run_id}"
    reports_dir.mkdir(parents=True, exist_ok=True)
    junit_path = reports_dir / "junit.xml"
    exit_code_path = reports_dir / "exitCode.txt"
    yax_log_path = reports_dir / "yaxunit.log"
    out_log_path = reports_dir / "1c-client.log"

    base_cfg: dict[str, Any] = {}
    cfg_candidate = (config_path or env.get("YAXUNIT_CONFIG_PATH") or "").strip()
    if cfg_candidate:
        cp = Path(cfg_candidate)
        if not cp.is_absolute():
            cp = (root / cp).resolve()
        if cp.is_file():
            try:
                loaded = json.loads(cp.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    base_cfg = loaded
            except Exception:
                pass

    cfg_payload: dict[str, Any] = dict(base_cfg)
    cfg_payload["reportPath"] = str(junit_path)
    cfg_payload["reportFormat"] = "jUnit"
    cfg_payload["closeAfterTests"] = True
    cfg_payload["exitCode"] = str(exit_code_path)
    cfg_payload["logging"] = {**(cfg_payload.get("logging") if isinstance(cfg_payload.get("logging"), dict) else {}), "file": str(yax_log_path)}
    if filter_modules:
        flt = dict(cfg_payload.get("filter") if isinstance(cfg_payload.get("filter"), dict) else {})
        flt["modules"] = list(filter_modules)
        cfg_payload["filter"] = flt
    if extension_name:
        flt = dict(cfg_payload.get("filter") if isinstance(cfg_payload.get("filter"), dict) else {})
        flt["extensions"] = [extension_name.strip()]
        cfg_payload["filter"] = flt

    generated_cfg_path = reports_dir / "yaxunit-config.json"
    generated_cfg_path.write_text(json.dumps(cfg_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    with FileLock(root, conn, "runtime_1c_run_yaxunit", wait_timeout_sec=30):
        cmd = [
            client_bin,
            "ENTERPRISE",
            *parse_ib_connection_args(conn),
            *_build_auth_args(user, password),
            "/DisableStartupDialogs",
            "/DisableStartupMessages",
        ]
        if ordinary_app:
            cmd.append("/RunModeOrdinaryApplication")
        cmd.extend([
            "/C",
            f"RunUnitTests={generated_cfg_path}",
            "/Out",
            str(out_log_path),
        ])
        res = run_process_tree(
            cmd,
            cwd=root,
            timeout_sec=eff_timeout,
            use_xvfb_if_headless=True,
            secrets_to_mask=[password] if password else (),
        )

    raw_exit = read_text_auto(exit_code_path).strip()
    yax_exit = int(raw_exit) if re.fullmatch(r"-?\d+", raw_exit) else None
    junit = parse_junit_xml(junit_path)
    yax_log = read_text_auto(yax_log_path)
    cli_log = read_text_auto(out_log_path)

    ok = (
        not res["timed_out"]
        and junit.get("found") is True
        and junit.get("failures", 0) == 0
        and junit.get("errors", 0) == 0
        and (yax_exit is None or yax_exit == 0)
    )
    return {
        "ok": ok,
        "status": "timeout" if res["timed_out"] else ("ok" if ok else "failed"),
        "process_exit_code": res["exit_code"],
        "yaxunit_exit_code": yax_exit,
        "junit_path": str(junit_path),
        "junit": junit,
        "yaxunit_log_tail": mask_secrets(yax_log[-3000:], [password] if password else ()),
        "client_log_tail": mask_secrets(cli_log[-2000:], [password] if password else ()),
    }


def _resolve_vanessa_epf(raw_value: str, root: Path) -> Path | None:
    """Resolve Vanessa Automation `.epf` path from either a direct file path or a directory."""
    cleaned = (raw_value or "").strip()
    if not cleaned:
        return None
    p = Path(cleaned)
    if not p.is_absolute():
        p = (root / p).resolve()
    if p.is_file():
        return p
    if p.is_dir():
        direct_files = sorted(item for item in p.iterdir() if item.is_file())
        for item in direct_files:
            if item.name.lower() == "vanessa-automation.epf":
                return item
        for item in direct_files:
            if item.suffix.lower() == ".epf" and "vanessa-automation" in item.name.lower():
                return item
        subdirs = sorted(item for item in p.iterdir() if item.is_dir())
        for sub in subdirs:
            sub_files = sorted(item for item in sub.iterdir() if item.is_file())
            for sub_item in sub_files:
                if sub_item.name.lower() == "vanessa-automation.epf":
                    return sub_item
            for sub_item in sub_files:
                if sub_item.suffix.lower() == ".epf" and "vanessa-automation" in sub_item.name.lower():
                    return sub_item
        for item in direct_files:
            if item.suffix.lower() == ".epf":
                return item
        for sub in subdirs:
            for sub_item in sorted(item for item in sub.iterdir() if item.is_file()):
                if sub_item.suffix.lower() == ".epf":
                    return sub_item
    return None


@mcp.tool()
@_safe_runtime_tool("runtime_1c_run_vanessa")
def runtime_1c_run_vanessa(
    feature_path: str | None = None,
    tags: list[str] | None = None,
    vanessa_epf_path: str | None = None,
    ordinary_app: bool = False,
    ib_connection: str | None = None,
    ib_user: str | None = None,
    ib_password: str | None = None,
    timeout_sec: int = 600,
    workspace_root: str | None = None,
) -> dict[str, Any]:
    """Запустить BDD-сценарии Vanessa Automation напрямую через `1cv8c` с отчётом JUnit XML."""
    root = resolve_project_root(workspace_root)
    env = load_local_dotenv(root)
    conn, user, password = _resolve_ib_credentials(env, ib_connection, ib_user, ib_password)
    assert_safe_dev_ib(conn, env)
    client_bin = (
        resolve_platform_bin(env, "thick")
        if ordinary_app
        else (resolve_platform_bin(env, "thin") or resolve_platform_bin(env, "thick"))
    )
    if not client_bin:
        raise RuntimeGuardError("not_configured", "Не найден 1cv8c / 1cv8.", ["Задайте ONEC_BIN_PATH в .env."])

    epf_raw = (vanessa_epf_path or env.get("VANESSA_AUTOMATION_EPF") or "").strip()
    if not epf_raw:
        raise RuntimeGuardError(
            "not_configured",
            "Не задан путь к обработке Vanessa Automation (VANESSA_AUTOMATION_EPF).",
            ["Укажите VANESSA_AUTOMATION_EPF в .env или передайте vanessa_epf_path."],
        )
    epf_path = _resolve_vanessa_epf(epf_raw, root)
    if not epf_path:
        raise RuntimeGuardError("not_configured", f"Файл Vanessa Automation EPF не найден: {epf_raw}")

    eff_timeout = _clamp_timeout(timeout_sec, env, default_sec=600)
    run_id = uuid.uuid4().hex[:8]
    reports_dir = root / ".1cpt" / "reports" / f"vanessa-{run_id}"
    junit_dir = reports_dir / "junit"
    junit_dir.mkdir(parents=True, exist_ok=True)
    va_log_path = reports_dir / "vanessa.log"
    out_log_path = reports_dir / "1c-client.log"

    features_target = Path(feature_path) if feature_path else (root / "features")
    if not features_target.is_absolute():
        features_target = (root / features_target).resolve()

    va_params: dict[str, Any] = {
        "ВерсияПлатформыДляГенерацииEPF": "8.3",
        "ВыполнитьСценарии": True,
        "ЗавершитьРаботуСистемы": True,
        "ЗакрытьTestClientПослеЗапускаСценариев": True,
        "КаталогФич": str(features_target),
        "ДелатьОтчетВФорметеJUnit": True,
        "КаталогВыгрузкиJUnit": str(junit_dir),
        "ВыводитьЛогВФайл": str(va_log_path),
        "СписокТеговИсключение": ["IgnoreOnCIMainBuild", "Ignore"],
    }
    if tags:
        va_params["СписокТеговОтбор"] = list(tags)
    va_ext = (env.get("VANESSA_EXT_PATH") or "").strip()
    if va_ext:
        va_params["ПутьКVanessaExt"] = va_ext

    va_params_path = reports_dir / "VAParams.json"
    va_params_path.write_text(json.dumps(va_params, ensure_ascii=False, indent=2), encoding="utf-8")

    with FileLock(root, conn, "runtime_1c_run_vanessa", wait_timeout_sec=30):
        cmd = [
            client_bin,
            "ENTERPRISE",
            *parse_ib_connection_args(conn),
            *_build_auth_args(user, password),
            "/DisableStartupDialogs",
            "/DisableStartupMessages",
        ]
        if ordinary_app:
            cmd.append("/RunModeOrdinaryApplication")
        cmd.extend([
            "/Execute",
            str(epf_path),
            "/C",
            f"StartFeaturePlayer;VAParams={va_params_path}",
            "/Out",
            str(out_log_path),
        ])
        res = run_process_tree(
            cmd,
            cwd=root,
            timeout_sec=eff_timeout,
            use_xvfb_if_headless=True,
            secrets_to_mask=[password] if password else (),
        )

    junit_files = sorted(junit_dir.glob("*.xml"))
    parsed_junit = (
        parse_junit_xml(junit_files[0])
        if junit_files
        else {"found": False, "tests": 0, "failures": 0, "errors": 0, "skipped": 0, "failed_cases": []}
    )
    ok = (
        not res["timed_out"]
        and parsed_junit.get("found") is True
        and parsed_junit.get("failures", 0) == 0
        and parsed_junit.get("errors", 0) == 0
    )
    return {
        "ok": ok,
        "status": "timeout" if res["timed_out"] else ("ok" if ok else "failed"),
        "process_exit_code": res["exit_code"],
        "junit_files": [str(p) for p in junit_files],
        "junit": parsed_junit,
        "vanessa_log_tail": mask_secrets(read_text_auto(va_log_path)[-3000:], [password] if password else ()),
        "client_log_tail": mask_secrets(read_text_auto(out_log_path)[-2000:], [password] if password else ()),
    }


@mcp.tool()
@_safe_runtime_tool("runtime_1c_build_artifact")
def runtime_1c_build_artifact(
    artifact_kind: str = "cf",
    output_path: str | None = None,
    xml_dir: str | None = None,
    extension_name: str | None = None,
    timeout_sec: int = 600,
    workspace_root: str | None = None,
) -> dict[str, Any]:
    """Собрать `.cf` или `.cfe` во временной изолированной файловой ИБ и атомарно опубликовать артефакт с SHA-256."""
    kind = artifact_kind.strip().lower()
    if kind not in {"cf", "cfe"}:
        raise RuntimeGuardError("invalid_argument", "artifact_kind должен быть 'cf' или 'cfe'.")
    if kind == "cfe" and not (extension_name and extension_name.strip()):
        raise RuntimeGuardError("invalid_argument", "Для сборки '.cfe' необходимо указать extension_name.")

    root = resolve_project_root(workspace_root)
    env = load_local_dotenv(root)
    thick = resolve_platform_bin(env, "thick")
    if not thick:
        raise RuntimeGuardError("not_configured", "Не найден 1cv8 для сборки артефакта.", ["Задайте ONEC_BIN_PATH в .env."])

    xml_root, _ = _resolve_xml_and_edt_roots(env, root, xml_dir)
    if not xml_root.is_dir():
        raise RuntimeGuardError("not_configured", f"Каталог XML-исходников не найден: {xml_root}")

    default_name = f"{extension_name.strip() if extension_name else 'configuration'}.{kind}"
    target_out = Path(output_path) if output_path else (root / ".1cpt" / "artifacts" / default_name)
    if not target_out.is_absolute():
        target_out = (root / target_out).resolve()
    target_out.parent.mkdir(parents=True, exist_ok=True)

    eff_timeout = _clamp_timeout(timeout_sec, env, default_sec=600)
    with tempfile.TemporaryDirectory(prefix="1c-build-ib-") as tmp_dir:
        tmp_path = Path(tmp_dir)
        ib_dir = tmp_path / "ib"
        tmp_artifact = tmp_path / default_name
        out_log = tmp_path / "build.log"

        # 1. Create empty temp IB (prefer ibcmd or CREATEINFOBASE)
        ibcmd = resolve_platform_bin(env, "ibcmd")
        if ibcmd:
            ib_create = run_process_tree([ibcmd, "infobase", "create", "--dbms=File", f"--db-path={ib_dir}"], cwd=tmp_path, timeout_sec=120)
        else:
            ib_create = run_process_tree(
                [thick, "CREATEINFOBASE", f'File="{ib_dir}"', "/DisableStartupDialogs", "/Out", str(out_log)],
                cwd=tmp_path,
                timeout_sec=120,
                use_xvfb_if_headless=True,
            )
        if ib_create["exit_code"] != 0:
            return {"ok": False, "status": "failed", "step": "create_temp_ib", "log": read_text_auto(out_log)[-2000:] or ib_create["stderr"]}

        # 2. Load XML
        load_cmd = [thick, "DESIGNER", "/F", str(ib_dir), "/DisableStartupDialogs", "/LoadConfigFromFiles", str(xml_root)]
        if kind == "cfe":
            load_cmd.extend(["-Extension", extension_name.strip()])
        load_cmd.extend(["/Out", str(out_log)])
        r_load = run_process_tree(load_cmd, cwd=tmp_path, timeout_sec=eff_timeout, use_xvfb_if_headless=True)
        if r_load["exit_code"] != 0:
            return {"ok": False, "status": "failed", "step": "LoadConfigFromFiles", "log": read_text_auto(out_log)[-3000:]}

        # 3. Separate /UpdateDBCfg -Dynamic-
        upd_cmd = [thick, "DESIGNER", "/F", str(ib_dir), "/DisableStartupDialogs", "/UpdateDBCfg", "-Dynamic-"]
        if kind == "cfe":
            upd_cmd.extend(["-Extension", extension_name.strip()])
        upd_cmd.extend(["/Out", str(out_log)])
        r_upd = run_process_tree(upd_cmd, cwd=tmp_path, timeout_sec=eff_timeout, use_xvfb_if_headless=True)
        if r_upd["exit_code"] != 0:
            return {"ok": False, "status": "failed", "step": "UpdateDBCfg", "log": read_text_auto(out_log)[-3000:]}

        # 4. DumpCfg
        dump_cmd = [thick, "DESIGNER", "/F", str(ib_dir), "/DisableStartupDialogs", "/DumpCfg", str(tmp_artifact)]
        if kind == "cfe":
            dump_cmd.extend(["-Extension", extension_name.strip()])
        dump_cmd.extend(["/Out", str(out_log)])
        r_dump = run_process_tree(dump_cmd, cwd=tmp_path, timeout_sec=eff_timeout, use_xvfb_if_headless=True)
        if r_dump["exit_code"] != 0 or not tmp_artifact.is_file():
            return {"ok": False, "status": "failed", "step": "DumpCfg", "log": read_text_auto(out_log)[-3000:]}

        sha256 = hashlib.sha256(tmp_artifact.read_bytes()).hexdigest()
        staged_out = target_out.with_suffix(target_out.suffix + f".tmp.{os.getpid()}")
        shutil.copyfile(tmp_artifact, staged_out)
        os.replace(staged_out, target_out)

        return {
            "ok": True,
            "status": "ok",
            "artifact_kind": kind,
            "output_path": str(target_out),
            "size_bytes": target_out.stat().st_size,
            "sha256": sha256,
        }


@mcp.tool()
@_safe_runtime_tool("runtime_1c_read_debug_snapshot")
def runtime_1c_read_debug_snapshot(snapshot_path: str | None = None, workspace_root: str | None = None) -> dict[str, Any]:
    """Прочитать текущий RDBG-снимок отладки (стек вызовов, переменные, точку останова) без запуска нового процесса 1С."""
    root = resolve_project_root(workspace_root)
    candidates: list[Path] = []
    if snapshot_path and snapshot_path.strip():
        p = Path(snapshot_path.strip())
        candidates.append(p if p.is_absolute() else (root / p).resolve())
    candidates.extend([
        root / ".1cpt" / "debug-snapshot.json",
        Path(tempfile.gettempdir()) / "1c-agy-debug-snapshot.json",
    ])
    for cand in candidates:
        if cand.is_file():
            try:
                data = json.loads(cand.read_text(encoding="utf-8"))
                return {"ok": True, "status": "ok", "snapshot_path": str(cand), "snapshot": data}
            except Exception as exc:
                return {"ok": False, "status": "error", "snapshot_path": str(cand), "message": f"Ошибка разбора снимка: {exc}"}
    return {
        "ok": True,
        "status": "not_found",
        "message": "Активный снимок отладки не найден.",
        "searched_paths": [str(c) for c in candidates],
    }


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
