import base64
import functools
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import date
from pathlib import Path
from typing import Any

try:
    from mcp.server.mcpserver import MCPServer as FastMCP
except ImportError:
    from mcp.server.fastmcp import FastMCP

_LOADED_ENV_PATH: Path | None = None
_DOTENV_INJECTED_VALUES: dict[str, str] = {}


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except (ValueError, OSError):
        return False


def _read_active_project_pointer_candidates() -> list[Path]:
    raw_ptr = (os.getenv("AGY_ACTIVE_PROJECT_FILE") or "").strip()
    if raw_ptr:
        ptr_path = Path(raw_ptr).expanduser()
    else:
        try:
            ptr_path = Path.home() / ".1c-agy-tools" / "active-project-env.json"
        except (RuntimeError, OSError):
            return []
    if not ptr_path.is_file():
        return []
    try:
        payload = json.loads(ptr_path.read_text(encoding="utf-8-sig"))
    except Exception:
        return []
    if not isinstance(payload, dict):
        return []
    out: list[Path] = []
    env_raw = str(payload.get("envPath") or "").strip()
    ws_raw = str(payload.get("workspaceRoot") or "").strip()
    if env_raw:
        out.append(Path(env_raw).expanduser())
    if ws_raw:
        out.append(Path(ws_raw).expanduser() / ".env")
    return out


def _parse_dotenv_entries(path: Path) -> list[tuple[str, str]]:
    entries: list[tuple[str, str]] = []
    with open(path, "r", encoding="utf-8-sig") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if not (val.startswith(('"', "'")) and val.endswith(('"', "'"))):
                if "#" in val:
                    val = val.split("#", 1)[0].strip()
            else:
                val = val.strip('"').strip("'")
            if key:
                entries.append((key, val))
    return entries


def _collect_env_candidates(workspace_root: str = "") -> tuple[list[Path], list[Path]]:
    plugin_root = Path(__file__).resolve().parent.parent
    primary_raw: list[Path] = []
    fallback_raw: list[Path] = [
        plugin_root / ".env",
        plugin_root / "env",
        plugin_root / "env-agy" / ".env",
        plugin_root.parent / "env-agy" / ".env",
    ]
    ws = (workspace_root or "").strip()
    if ws:
        ws_path = Path(ws).expanduser()
        try:
            ws_res = ws_path.resolve()
        except OSError:
            ws_res = ws_path
        for p in [ws_res] + list(ws_res.parents)[:3]:
            primary_raw.append(p / ".env")
            primary_raw.append(p / "env")
    else:
        for env_var in ("AGY_PROJECT_ENV", "ENV_FILE", "ENV_PATH"):
            raw = (os.getenv(env_var) or "").strip()
            if raw:
                primary_raw.append(Path(raw).expanduser())
        cur = Path.cwd().resolve()
        if not _is_within(cur, plugin_root):
            for p in [cur] + list(cur.parents)[:6]:
                if _is_within(p, plugin_root):
                    continue
                primary_raw.append(p / ".env")
                primary_raw.append(p / "env")
        primary_raw.extend(_read_active_project_pointer_candidates())

    def _dedup(paths: list[Path]) -> list[Path]:
        seen: set[Path] = set()
        res: list[Path] = []
        for raw_p in paths:
            try:
                rp = raw_p.expanduser().resolve()
            except OSError:
                rp = raw_p
            if rp not in seen:
                seen.add(rp)
                res.append(rp)
        return res

    return _dedup(primary_raw), _dedup(fallback_raw)


def _resolve_env(workspace_root: str = "") -> tuple[dict[str, str], Path | None]:
    """Читает `.env` для конкретного вызова без мутации глобального `os.environ`."""
    primary_cands, fallback_cands = _collect_env_candidates(workspace_root)
    merged: dict[str, str] = {}
    primary_keys: set[str] = set()
    loaded_path: Path | None = None

    for candidate in primary_cands:
        if not candidate.is_file():
            continue
        try:
            entries = _parse_dotenv_entries(candidate)
        except Exception:
            continue
        if loaded_path is None:
            loaded_path = candidate
            for key, val in entries:
                primary_keys.add(key)
                merged[key] = val
        elif not (workspace_root or "").strip():
            for key, val in entries:
                if key not in primary_keys and key not in merged:
                    merged[key] = val

    for candidate in fallback_cands:
        if not candidate.is_file():
            continue
        try:
            entries = _parse_dotenv_entries(candidate)
        except Exception:
            continue
        if loaded_path is None:
            loaded_path = candidate
        for key, val in entries:
            if key not in primary_keys and key not in merged:
                merged[key] = val

    # Явные переменные окружения процесса имеют приоритет над файлами `.env`
    # (ключи, подмешанные ранее через load_local_dotenv, не перетирают целевой `.env`).
    for key, val in os.environ.items():
        if key in _DOTENV_INJECTED_VALUES and _DOTENV_INJECTED_VALUES[key] == val and key in merged:
            continue
        merged[key] = val

    return merged, loaded_path


def _set_dotenv_env(key: str, val: str) -> None:
    if key not in os.environ or key in _DOTENV_INJECTED_VALUES:
        _DOTENV_INJECTED_VALUES[key] = val
    os.environ[key] = val


def load_local_dotenv(override: bool = True) -> None:
    """Обратная совместимость: загружает `.env` в `os.environ` (при отсутствии `workspace_root`)."""
    global _LOADED_ENV_PATH
    _LOADED_ENV_PATH = None
    primary_cands, fallback_cands = _collect_env_candidates("")
    primary_keys: set[str] = set()
    primary_loaded = False

    for candidate in primary_cands + fallback_cands:
        if not candidate.is_file():
            continue
        try:
            entries = _parse_dotenv_entries(candidate)
        except Exception:
            continue
        if not primary_loaded:
            _LOADED_ENV_PATH = candidate
            primary_loaded = True
            for key, val in entries:
                primary_keys.add(key)
                if override or key not in os.environ:
                    _set_dotenv_env(key, val)
        else:
            for key, val in entries:
                if key not in primary_keys and key not in os.environ:
                    _set_dotenv_env(key, val)

mcp = FastMCP("1c-techlog-clickhouse")

ALLOWED_FIRST_TOKENS = frozenset({"SELECT", "WITH", "SHOW", "DESCRIBE", "DESC", "EXPLAIN"})
FORBIDDEN_KEYWORDS_RE = re.compile(
    r"\b(?:INSERT|ALTER|DROP|TRUNCATE|DELETE|UPDATE|CREATE|ATTACH|DETACH|"
    r"RENAME|GRANT|REVOKE|SYSTEM|KILL|OPTIMIZE|EXCHANGE|SET|USE)\b",
    re.IGNORECASE,
)
DB_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
LIMIT_RE = re.compile(r"\bLIMIT\b", re.IGNORECASE)

SERVICE_PROCESS_COND = (
    "(process_name IN ('unknown', 'ServerJobExecutorContext', '') "
    "OR process_name LIKE 'test_gilev%')"
)


def _strip_sql_comments_and_strings(sql: str) -> tuple[str, str]:
    """Удаляет SQL-комментарии; для поиска запрещённых ключевых слов заменяет строковые литералы на ''."""
    no_block = re.sub(r"/\*.*?\*/", " ", sql, flags=re.DOTALL)
    no_line = re.sub(r"--[^\r\n]*", " ", no_block)
    cleaned = no_line.strip()
    without_strings = re.sub(r"'(?:\\.|''|[^'\\])*'", "''", cleaned)
    return cleaned, without_strings


def validate_readonly_sql(sql: str, default_limit: int = 200) -> str:
    """Проверяет, что запрос строго read-only, и при необходимости добавляет LIMIT."""
    if not sql or not sql.strip():
        raise ValueError("Пустой SQL-запрос.")

    cleaned, scan_text = _strip_sql_comments_and_strings(sql)
    cleaned = cleaned.rstrip("; \t\r\n")
    scan_text = scan_text.rstrip("; \t\r\n")

    if not cleaned:
        raise ValueError("SQL-запрос не содержит исполняемых выражений.")

    if ";" in scan_text:
        raise ValueError("Запрещено выполнять несколько SQL-операторов в одном запросе.")

    first_token_match = re.match(r"^\s*([A-Za-z]+)", scan_text)
    if not first_token_match:
        raise ValueError("Не удалось определить тип SQL-запроса.")

    first_token = first_token_match.group(1).upper()
    if first_token not in ALLOWED_FIRST_TOKENS:
        raise ValueError(
            f"Операция '{first_token}' запрещена. Разрешены только: {', '.join(sorted(ALLOWED_FIRST_TOKENS))}."
        )

    forbidden_match = FORBIDDEN_KEYWORDS_RE.search(scan_text)
    if forbidden_match:
        raise ValueError(f"Запрещённое ключевое слово '{forbidden_match.group(0).upper()}' в read-only режиме.")

    if first_token in {"SELECT", "WITH"} and not LIMIT_RE.search(scan_text):
        cleaned = f"{cleaned}\nLIMIT {int(default_limit)}"

    return cleaned


class TechlogNotConfiguredError(Exception):
    def __init__(self, status: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _is_techlog_enabled(env: dict[str, str] | None = None) -> bool:
    src = env if env is not None else os.environ
    raw = (src.get("TECHLOG_CH_ENABLED") or "true").strip().lower()
    return raw not in {"0", "false", "no", "off", "disabled"}


def _techlog_fallback_json(status: str, message: str) -> str:
    return json.dumps(
        {
            "ok": False,
            "status": status,
            "message": message,
            "fallback_hint": (
                "Модуль ClickHouse ТЖ (techlog_ch) опционален. Переключитесь на оффлайн-анализ "
                "файлов ТЖ (.log/.zip) или статический аудит BSL-кода и SQL-запросов без падения."
            ),
        },
        ensure_ascii=False,
        indent=2,
    )


def _safe_techlog_tool(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except TechlogNotConfiguredError as exc:
            return _techlog_fallback_json(exc.status, exc.message)
        except ValueError as exc:
            return _techlog_fallback_json("invalid_input", str(exc))
        except Exception as exc:
            return _techlog_fallback_json("unavailable", str(exc))

    return wrapper


def _get_ch_config(workspace_root: str = "") -> dict[str, Any]:
    env, _ = _resolve_env(workspace_root)
    if not _is_techlog_enabled(env):
        raise TechlogNotConfiguredError(
            "disabled",
            "Модуль ClickHouse ТЖ (techlog_ch) отключён (TECHLOG_CH_ENABLED=false).",
        )
    base_url = (env.get("TECHLOG_CH_URL") or "").strip().rstrip("/")
    if not base_url:
        raise TechlogNotConfiguredError(
            "not_configured",
            "Не задан TECHLOG_CH_URL. Укажите адрес ClickHouse (например, http://127.0.0.1:8123) "
            "в .env проекта или в Центре управления 1C-AGY.",
        )

    user = (env.get("TECHLOG_CH_USER") or "default").strip()
    password = env.get("TECHLOG_CH_PASSWORD") or ""
    database = (env.get("TECHLOG_CH_DATABASE") or "techlog").strip()
    if not DB_IDENT_RE.match(database):
        raise ValueError(f"Недопустимое имя базы данных TECHLOG_CH_DATABASE: {database!r}")

    try:
        timeout = int(env.get("TECHLOG_CH_TIMEOUT") or "15")
    except ValueError:
        timeout = 15
    timeout = max(3, min(timeout, 120))

    return {
        "base_url": base_url,
        "user": user,
        "password": password,
        "database": database,
        "timeout": timeout,
    }


def _execute_clickhouse(sql: str, params: dict[str, Any] | None = None, workspace_root: str = "") -> dict[str, Any]:
    cfg = _get_ch_config(workspace_root)

    query_params: dict[str, str] = {
        "database": cfg["database"],
        "default_format": "JSON",
        "readonly": "1",
        "max_execution_time": str(cfg["timeout"]),
    }
    if params:
        for k, v in params.items():
            query_params[f"param_{k}"] = str(v)

    url = f"{cfg['base_url']}/?{urllib.parse.urlencode(query_params)}"
    headers = {
        "Content-Type": "text/plain; charset=utf-8",
        "Accept": "application/json",
    }
    if cfg["user"]:
        headers["X-ClickHouse-User"] = cfg["user"]
        if cfg["password"]:
            headers["X-ClickHouse-Key"] = cfg["password"]
        else:
            token = base64.b64encode(f"{cfg['user']}:{cfg['password']}".encode("utf-8")).decode("ascii")
            headers["Authorization"] = f"Basic {token}"

    req = urllib.request.Request(url, data=sql.encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=cfg["timeout"] + 2) as resp:
            raw_body = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"ClickHouse HTTP {e.code}: {err_body}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"Ошибка подключения к ClickHouse ({cfg['base_url']}): {e.reason}") from e

    try:
        parsed = json.loads(raw_body)
    except json.JSONDecodeError:
        return {"raw": raw_body}

    return {
        "rows": parsed.get("rows", len(parsed.get("data", []))),
        "rows_before_limit_at_least": parsed.get("rows_before_limit_at_least"),
        "statistics": parsed.get("statistics", {}),
        "data": parsed.get("data", []),
    }


def _clamp_int(value: int, low: int, high: int) -> int:
    return max(low, min(int(value), high))


def _noise_filter_sql(exclude_noise: bool, alias: str = "") -> str:
    if not exclude_noise:
        return ""
    col = f"{alias}.process_name" if alias else "process_name"
    cond = (
        f"({col} IN ('unknown', 'ServerJobExecutorContext', '') "
        f"OR {col} LIKE 'test_gilev%')"
    )
    return f"AND NOT {cond}"


@mcp.tool()
@_safe_techlog_tool
def techlog_summary(
    hours: int = 24,
    host: str = "",
    process_name: str = "",
    group_by: str = "host_base",
    include_previous: bool = True,
    exclude_noise: bool = False,
    workspace_root: str = "",
) -> str:
    """
    Сводка по событиям ТЖ 1С за указанное окно в часах.
    group_by:
      - 'host_base' (по умолчанию): матрица (host, process_name) с категорией prod/service,
        счётчиками TTIMEOUT, TDEADLOCK, TLOCK, DBMSSQL/DBPOSTGRS, CALL, EXCP и сравнением с предыдущим периодом.
      - 'base': агрегация по process_name (для окон > 48 ч без host использует hourly_stats).
      - 'host': агрегация по серверам host.
      - 'event': агрегация по типам событий.
    """
    hours = _clamp_int(hours, 1, 24 * 90)
    mode = (group_by or "host_base").strip().lower()
    if mode not in {"host_base", "base", "host", "event"}:
        raise ValueError("group_by должен быть одним из: host_base, base, host, event.")

    db = _get_ch_config(workspace_root)["database"]
    noise_sql = _noise_filter_sql(exclude_noise)
    params: dict[str, Any] = {
        "hours": hours,
        "prev_hours": hours * 2,
        "host": host.strip(),
        "process_name": process_name.strip(),
    }

    if mode in {"host_base", "base", "host"}:
        if mode == "base" and hours > 48 and not host.strip():
            sql = f"""
            SELECT
                process_name AS base,
                if({SERVICE_PROCESS_COND}, 'service', 'prod') AS category,
                sumIf(cnt, event = 'TTIMEOUT') AS ttimeout_cnt,
                sumIf(cnt, event = 'TDEADLOCK') AS tdeadlock_cnt,
                sumIf(cnt, event = 'TLOCK') AS tlock_cnt,
                round(sumIf(sum_dur_us, event = 'TLOCK') / 1e6, 2) AS tlock_sec,
                sumIf(cnt, event IN ('DBMSSQL', 'DBPOSTGRS')) AS sql_cnt,
                round(sumIf(sum_dur_us, event IN ('DBMSSQL', 'DBPOSTGRS')) / 1e6, 2) AS sql_sec,
                round(maxIf(max_dur_us, event IN ('DBMSSQL', 'DBPOSTGRS')) / 1e6, 2) AS sql_max_sec,
                sumIf(cnt, event IN ('CALL', 'SCALL')) AS call_cnt,
                round(sumIf(sum_dur_us, event IN ('CALL', 'SCALL')) / 1e6, 2) AS call_sec,
                sumIf(cnt, event = 'EXCP') AS excp_cnt,
                sum(cnt) AS total_events
            FROM {db}.hourly_stats
            WHERE hour_ts >= now() - INTERVAL {{hours:UInt32}} HOUR
              AND ({{process_name:String}} = '' OR process_name = {{process_name:String}})
              {noise_sql}
            GROUP BY process_name
            ORDER BY category ASC, tdeadlock_cnt DESC, ttimeout_cnt DESC, sql_sec DESC, total_events DESC
            LIMIT 100
            """
            res = _execute_clickhouse(sql, params, workspace_root=workspace_root)
            res["source_table"] = f"{db}.hourly_stats"
            res["group_by"] = mode
            return json.dumps(res, ensure_ascii=False, indent=2)

        group_cols = {
            "host_base": "host, process_name",
            "base": "process_name",
            "host": "host",
        }[mode]
        select_prefix = {
            "host_base": f"host, process_name AS base, if({SERVICE_PROCESS_COND}, 'service', 'prod') AS category,",
            "base": f"process_name AS base, if({SERVICE_PROCESS_COND}, 'service', 'prod') AS category,",
            "host": "host,",
        }[mode]
        order_prefix = "category ASC, " if mode in {"host_base", "base"} else ""

        prev_cols = ""
        time_filter = "ts >= now() - INTERVAL {hours:UInt32} HOUR"
        if include_previous:
            time_filter = "ts >= now() - INTERVAL {prev_hours:UInt32} HOUR"
            prev_cols = """
            , countIf(event = 'TTIMEOUT' AND ts < now() - INTERVAL {hours:UInt32} HOUR) AS prev_ttimeout_cnt
            , countIf(event = 'TDEADLOCK' AND ts < now() - INTERVAL {hours:UInt32} HOUR) AS prev_tdeadlock_cnt
            , countIf(event = 'EXCP' AND ts < now() - INTERVAL {hours:UInt32} HOUR) AS prev_excp_cnt
            , round(sumIf(duration_us, event IN ('DBMSSQL', 'DBPOSTGRS') AND ts < now() - INTERVAL {hours:UInt32} HOUR) / 1e6, 2) AS prev_sql_sec
            , round(sumIf(duration_us, event IN ('CALL', 'SCALL') AND ts < now() - INTERVAL {hours:UInt32} HOUR) / 1e6, 2) AS prev_call_sec
            """

        cur_cond = "AND ts >= now() - INTERVAL {hours:UInt32} HOUR" if include_previous else ""
        sql = f"""
        SELECT
            {select_prefix}
            countIf(event = 'TTIMEOUT' {cur_cond}) AS ttimeout_cnt,
            countIf(event = 'TDEADLOCK' {cur_cond}) AS tdeadlock_cnt,
            countIf(event = 'TLOCK' {cur_cond}) AS tlock_cnt,
            round(sumIf(duration_us, event = 'TLOCK' {cur_cond}) / 1e6, 2) AS tlock_sec,
            countIf(event IN ('DBMSSQL', 'DBPOSTGRS') {cur_cond}) AS sql_cnt,
            round(sumIf(duration_us, event IN ('DBMSSQL', 'DBPOSTGRS') {cur_cond}) / 1e6, 2) AS sql_sec,
            round(maxIf(duration_us, event IN ('DBMSSQL', 'DBPOSTGRS') {cur_cond}) / 1e6, 2) AS sql_max_sec,
            countIf(event IN ('CALL', 'SCALL') {cur_cond}) AS call_cnt,
            round(sumIf(duration_us, event IN ('CALL', 'SCALL') {cur_cond}) / 1e6, 2) AS call_sec,
            round(maxIf(duration_us, event IN ('CALL', 'SCALL') {cur_cond}) / 1e6, 2) AS call_max_sec,
            countIf(event = 'EXCP' {cur_cond}) AS excp_cnt,
            countIf(1 = 1 {cur_cond}) AS total_events
            {prev_cols}
        FROM {db}.events
        WHERE {time_filter}
          AND ({{host:String}} = '' OR host = {{host:String}})
          AND ({{process_name:String}} = '' OR process_name = {{process_name:String}})
          {noise_sql}
        GROUP BY {group_cols}
        HAVING total_events > 0
        ORDER BY {order_prefix}tdeadlock_cnt DESC, ttimeout_cnt DESC, sql_sec DESC, total_events DESC
        LIMIT 100
        """
        res = _execute_clickhouse(sql, params, workspace_root=workspace_root)
        res["source_table"] = f"{db}.events"
        res["group_by"] = mode
        res["include_previous"] = include_previous
        return json.dumps(res, ensure_ascii=False, indent=2)

    sql = f"""
    SELECT
        event,
        count() AS cnt,
        round(sum(duration_us) / 1e6, 2) AS total_sec,
        round(max(duration_us) / 1e6, 3) AS max_sec,
        round(avg(duration_us) / 1e6, 3) AS avg_sec
    FROM {db}.events
    WHERE ts >= now() - INTERVAL {{hours:UInt32}} HOUR
      AND ({{host:String}} = '' OR host = {{host:String}})
      AND ({{process_name:String}} = '' OR process_name = {{process_name:String}})
      {noise_sql}
    GROUP BY event
    ORDER BY cnt DESC
    LIMIT 50
    """
    res = _execute_clickhouse(sql, params, workspace_root=workspace_root)
    res["source_table"] = f"{db}.events"
    res["group_by"] = "event"
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_techlog_tool
def techlog_ttimeout_culprits(
    hours: int = 24,
    host: str = "",
    process_name: str = "",
    exclude_noise: bool = False,
    limit: int = 50,
    workspace_root: str = "",
) -> str:
    """
    Выборка событий TTIMEOUT с поиском виновника по WaitConnections
    в окне [v.ts - 45s, v.ts + 5s] по событиям DBMSSQL/DBPOSTGRS/TLOCK.
    """
    hours = _clamp_int(hours, 1, 24 * 30)
    limit = _clamp_int(limit, 1, 200)
    db = _get_ch_config(workspace_root)["database"]
    noise_sql = _noise_filter_sql(exclude_noise, alias="v")

    sql = f"""
    SELECT
        v.ts AS time,
        v.host AS host,
        v.process_name AS base,
        v.usr AS victim_usr,
        v.connect_id AS victim_cid,
        v.wait_connections AS culprit_cid,
        v.context AS victim_context,
        c.usr AS culprit_usr,
        c.event AS culprit_event,
        round(c.duration_us / 1e6, 2) AS culprit_sec,
        c.table_name AS culprit_table,
        c.sql AS culprit_sql,
        c.context AS culprit_context,
        c.props AS culprit_props
    FROM {db}.events AS v
    LEFT JOIN {db}.events AS c
        ON v.process_name = c.process_name
        AND has(splitByChar(',', v.wait_connections), c.connect_id)
        AND c.ts BETWEEN v.ts - INTERVAL 45 SECOND AND v.ts + INTERVAL 5 SECOND
        AND c.event IN ('DBMSSQL', 'DBPOSTGRS', 'TLOCK')
    WHERE v.event = 'TTIMEOUT'
      AND v.ts >= now() - INTERVAL {{hours:UInt32}} HOUR
      AND ({{host:String}} = '' OR v.host = {{host:String}})
      AND ({{process_name:String}} = '' OR v.process_name = {{process_name:String}})
      {noise_sql}
    ORDER BY v.ts DESC
    LIMIT {{limit:UInt32}}
    """
    res = _execute_clickhouse(sql, {
        "hours": hours,
        "host": host.strip(),
        "process_name": process_name.strip(),
        "limit": limit,
    }, workspace_root=workspace_root)
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_techlog_tool
def techlog_slow_sql(
    hours: int = 24,
    host: str = "",
    process_name: str = "",
    min_sec: float = 5.0,
    exclude_noise: bool = False,
    limit: int = 30,
    workspace_root: str = "",
) -> str:
    """
    Топ медленных SQL-запросов (DBMSSQL / DBPOSTGRS), сгруппированных по host, process_name, table_name и sql_norm.
    """
    hours = _clamp_int(hours, 1, 24 * 30)
    limit = _clamp_int(limit, 1, 200)
    min_dur_us = max(0, int(float(min_sec) * 1_000_000))
    db = _get_ch_config(workspace_root)["database"]
    noise_sql = _noise_filter_sql(exclude_noise)

    sql = f"""
    SELECT
        host,
        process_name AS base,
        event,
        table_name,
        count() AS exec_count,
        round(sum(duration_us) / 1e6, 2) AS total_sec,
        round(max(duration_us) / 1e6, 2) AS max_sec,
        round(avg(duration_us) / 1e6, 2) AS avg_sec,
        max(rows_affected) AS max_rows_affected,
        any(sql_norm) AS sample_sql_norm,
        any(context) AS sample_context,
        any(props) AS sample_props
    FROM {db}.events
    WHERE event IN ('DBMSSQL', 'DBPOSTGRS')
      AND ts >= now() - INTERVAL {{hours:UInt32}} HOUR
      AND duration_us >= {{min_dur_us:UInt64}}
      AND ({{host:String}} = '' OR host = {{host:String}})
      AND ({{process_name:String}} = '' OR process_name = {{process_name:String}})
      {noise_sql}
    GROUP BY host, process_name, event, table_name, sql_norm
    ORDER BY total_sec DESC
    LIMIT {{limit:UInt32}}
    """
    res = _execute_clickhouse(sql, {
        "hours": hours,
        "min_dur_us": min_dur_us,
        "host": host.strip(),
        "process_name": process_name.strip(),
        "limit": limit,
    }, workspace_root=workspace_root)
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_techlog_tool
def techlog_slow_calls(
    hours: int = 24,
    host: str = "",
    process_name: str = "",
    min_sec: float = 5.0,
    exclude_noise: bool = False,
    limit: int = 30,
    workspace_root: str = "",
) -> str:
    """
    Топ долгих серверных вызовов (CALL / SCALL), сгруппированных по host, process_name и context.
    """
    hours = _clamp_int(hours, 1, 24 * 30)
    limit = _clamp_int(limit, 1, 200)
    min_dur_us = max(0, int(float(min_sec) * 1_000_000))
    db = _get_ch_config(workspace_root)["database"]
    noise_sql = _noise_filter_sql(exclude_noise)

    sql = f"""
    SELECT
        host,
        process_name AS base,
        event,
        count() AS exec_count,
        round(sum(duration_us) / 1e6, 2) AS total_sec,
        round(max(duration_us) / 1e6, 2) AS max_sec,
        round(avg(duration_us) / 1e6, 2) AS avg_sec,
        any(props['Module']) AS module,
        any(props['Method']) AS method,
        context,
        any(props) AS sample_props
    FROM {db}.events
    WHERE event IN ('CALL', 'SCALL')
      AND ts >= now() - INTERVAL {{hours:UInt32}} HOUR
      AND duration_us >= {{min_dur_us:UInt64}}
      AND ({{host:String}} = '' OR host = {{host:String}})
      AND ({{process_name:String}} = '' OR process_name = {{process_name:String}})
      {noise_sql}
    GROUP BY host, process_name, event, context
    ORDER BY total_sec DESC
    LIMIT {{limit:UInt32}}
    """
    res = _execute_clickhouse(sql, {
        "hours": hours,
        "min_dur_us": min_dur_us,
        "host": host.strip(),
        "process_name": process_name.strip(),
        "limit": limit,
    }, workspace_root=workspace_root)
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_techlog_tool
def techlog_deadlocks(
    hours: int = 24,
    host: str = "",
    process_name: str = "",
    exclude_noise: bool = False,
    limit: int = 30,
    workspace_root: str = "",
) -> str:
    """
    Последние события взаимоблокировок TDEADLOCK с полями locks, context и props.
    """
    hours = _clamp_int(hours, 1, 24 * 30)
    limit = _clamp_int(limit, 1, 200)
    db = _get_ch_config(workspace_root)["database"]
    noise_sql = _noise_filter_sql(exclude_noise)

    sql = f"""
    SELECT
        ts,
        host,
        process_name AS base,
        rphost,
        usr,
        connect_id,
        wait_connections,
        session_id,
        round(duration_us / 1e6, 3) AS duration_sec,
        locks,
        context,
        props
    FROM {db}.events
    WHERE event = 'TDEADLOCK'
      AND ts >= now() - INTERVAL {{hours:UInt32}} HOUR
      AND ({{host:String}} = '' OR host = {{host:String}})
      AND ({{process_name:String}} = '' OR process_name = {{process_name:String}})
      {noise_sql}
    ORDER BY ts DESC
    LIMIT {{limit:UInt32}}
    """
    res = _execute_clickhouse(sql, {
        "hours": hours,
        "host": host.strip(),
        "process_name": process_name.strip(),
        "limit": limit,
    }, workspace_root=workspace_root)
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_techlog_tool
def techlog_exceptions_top(
    hours: int = 24,
    host: str = "",
    process_name: str = "",
    exclude_noise: bool = False,
    limit: int = 30,
    workspace_root: str = "",
) -> str:
    """
    Топ повторяющихся исключений EXCP, сгруппированных по host, process_name и нормализованному тексту ошибки.
    """
    hours = _clamp_int(hours, 1, 24 * 30)
    limit = _clamp_int(limit, 1, 200)
    db = _get_ch_config(workspace_root)["database"]
    noise_sql = _noise_filter_sql(exclude_noise)

    sql = f"""
    SELECT
        host,
        process_name AS base,
        if({SERVICE_PROCESS_COND}, 'service', 'prod') AS category,
        replaceRegexpAll(
            replaceRegexpAll(exception, '[0-9a-fA-F]{{8}}-[0-9a-fA-F]{{4}}-[0-9a-fA-F]{{4}}-[0-9a-fA-F]{{4}}-[0-9a-fA-F]{{12}}', '<GUID>'),
            '\\b\\d{{4,}}\\b',
            '<NUM>'
        ) AS exception_norm,
        count() AS cnt,
        min(ts) AS first_ts,
        max(ts) AS last_ts,
        any(exception) AS sample_exception,
        any(context) AS sample_context
    FROM {db}.events
    WHERE event = 'EXCP'
      AND ts >= now() - INTERVAL {{hours:UInt32}} HOUR
      AND ({{host:String}} = '' OR host = {{host:String}})
      AND ({{process_name:String}} = '' OR process_name = {{process_name:String}})
      {noise_sql}
    GROUP BY host, process_name, exception_norm
    ORDER BY cnt DESC
    LIMIT {{limit:UInt32}}
    """
    res = _execute_clickhouse(sql, {
        "hours": hours,
        "host": host.strip(),
        "process_name": process_name.strip(),
        "limit": limit,
    }, workspace_root=workspace_root)
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_techlog_tool
def techlog_exceptions(
    hours: int = 24,
    host: str = "",
    process_name: str = "",
    exclude_noise: bool = False,
    limit: int = 30,
    workspace_root: str = "",
) -> str:
    """
    Последние сырые исключения EXCP (для точечной отладки; для обзора используйте techlog_exceptions_top).
    """
    hours = _clamp_int(hours, 1, 24 * 30)
    limit = _clamp_int(limit, 1, 200)
    db = _get_ch_config(workspace_root)["database"]
    noise_sql = _noise_filter_sql(exclude_noise)

    sql = f"""
    SELECT
        ts,
        host,
        process_name AS base,
        rphost,
        usr,
        connect_id,
        session_id,
        exception,
        context,
        props
    FROM {db}.events
    WHERE event = 'EXCP'
      AND ts >= now() - INTERVAL {{hours:UInt32}} HOUR
      AND ({{host:String}} = '' OR host = {{host:String}})
      AND ({{process_name:String}} = '' OR process_name = {{process_name:String}})
      {noise_sql}
    ORDER BY ts DESC
    LIMIT {{limit:UInt32}}
    """
    res = _execute_clickhouse(sql, {
        "hours": hours,
        "host": host.strip(),
        "process_name": process_name.strip(),
        "limit": limit,
    }, workspace_root=workspace_root)
    return json.dumps(res, ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_techlog_tool
def techlog_run_readonly_query(sql: str, workspace_root: str = "") -> str:
    """
    Выполняет произвольный строго read-only диагностический запрос в ClickHouse (SELECT / WITH / SHOW / DESCRIBE / EXPLAIN).
    Автоматически ограничивает выборку LIMIT 200, если LIMIT не указан.
    """
    safe_sql = validate_readonly_sql(sql, default_limit=200)
    res = _execute_clickhouse(safe_sql, workspace_root=workspace_root)
    return json.dumps(res, ensure_ascii=False, indent=2)


def _get_project_root(loaded_env_path: Path | None = None, workspace_root: str = "") -> Path:
    ws = (workspace_root or "").strip()
    if ws:
        return Path(ws).expanduser().resolve()
    if loaded_env_path is not None:
        return loaded_env_path.parent
    if _LOADED_ENV_PATH is not None:
        return _LOADED_ENV_PATH.parent
    return Path.cwd().resolve()


def _resolve_report_dir(
    env_var: str,
    default_rel: str = "",
    env: dict[str, str] | None = None,
    loaded_env_path: Path | None = None,
    workspace_root: str = "",
) -> Path | None:
    if env is None:
        env, loaded_env_path = _resolve_env(workspace_root)
    raw = (env.get(env_var) or "").strip()
    if not raw:
        raw = default_rel.strip()
    if not raw:
        return None
    p = Path(raw)
    if not p.is_absolute():
        p = (_get_project_root(loaded_env_path, workspace_root) / p).resolve()
    return p


@mcp.tool()
def techlog_get_scope_config(workspace_root: str = "") -> str:
    """
    Возвращает настройки области аудита из .env проекта:
    доступность ClickHouse (enabled/configured), идентификатор кластера (TECHLOG_CH_CLUSTER_ID),
    имя базы в ClickHouse (TECHLOG_CH_PROCESS_NAME),
    папку отчётов проекта (TECHLOG_REPORTS_DIR) и общую папку отчётов (TECHLOG_ALL_REPORTS_DIR).
    """
    env, env_path = _resolve_env(workspace_root)
    enabled = _is_techlog_enabled(env)
    configured = bool((env.get("TECHLOG_CH_URL") or "").strip())
    cluster_id = (env.get("TECHLOG_CH_CLUSTER_ID") or "").strip()
    process_name = (env.get("TECHLOG_CH_PROCESS_NAME") or "").strip()
    proj_dir = _resolve_report_dir("TECHLOG_REPORTS_DIR", "./reports/techlog", env=env, loaded_env_path=env_path, workspace_root=workspace_root)
    all_dir = _resolve_report_dir("TECHLOG_ALL_REPORTS_DIR", "", env=env, loaded_env_path=env_path, workspace_root=workspace_root)
    return json.dumps(
        {
            "ok": True,
            "enabled": enabled,
            "configured": configured,
            "status": "disabled" if not enabled else ("active" if configured else "not_configured"),
            "project_root": str(_get_project_root(env_path, workspace_root)),
            "env_path": str(env_path) if env_path else "",
            "cluster_id": cluster_id,
            "process_name": process_name,
            "reports_dir": str(proj_dir) if proj_dir else "",
            "all_reports_dir": str(all_dir) if all_dir else "",
        },
        ensure_ascii=False,
        indent=2,
    )


@mcp.tool()
@_safe_techlog_tool
def techlog_save_report(content: str, scope: str = "project", filename: str = "", workspace_root: str = "") -> str:
    """
    Безопасно сохраняет полный отчёт ТЖ (.md или .txt) в настроенный каталог:
      - scope='project' -> TECHLOG_REPORTS_DIR (по умолчанию ./reports/techlog)
      - scope='all' -> TECHLOG_ALL_REPORTS_DIR (например, D:\\TechlogReports)
    """
    if not content or not content.strip():
        raise ValueError("Пустой текст отчёта.")

    scope_norm = (scope or "project").strip().lower()
    if scope_norm not in {"project", "all"}:
        raise ValueError("Параметр scope должен быть 'project' или 'all'.")

    env, env_path = _resolve_env(workspace_root)
    if scope_norm == "project":
        target_dir = _resolve_report_dir("TECHLOG_REPORTS_DIR", "./reports/techlog", env=env, loaded_env_path=env_path, workspace_root=workspace_root)
        assert target_dir is not None
    else:
        target_dir = _resolve_report_dir("TECHLOG_ALL_REPORTS_DIR", "", env=env, loaded_env_path=env_path, workspace_root=workspace_root)
        if target_dir is None:
            raise RuntimeError(
                "Не задан TECHLOG_ALL_REPORTS_DIR. Укажите путь к общей папке отчётов в .env или в Центре управления 1C-AGY."
            )

    raw_name = (filename or "").strip()
    if not raw_name:
        today = date.today().isoformat()
        if scope_norm == "project":
            proc = (env.get("TECHLOG_CH_PROCESS_NAME") or "project").strip()
            safe_proc = re.sub(r"[^A-Za-zА-Яа-я0-9_.-]+", "_", proc) or "project"
            raw_name = f"audit_{safe_proc}_{today}.md"
        else:
            cluster_id = (env.get("TECHLOG_CH_CLUSTER_ID") or "").strip()
            safe_cluster = re.sub(r"[^A-Za-zА-Яа-я0-9_.-]+", "_", cluster_id).strip("_.") if cluster_id else ""
            raw_name = f"audit_all_{safe_cluster}_{today}.md" if safe_cluster else f"audit_all_{today}.md"

    if "/" in raw_name or "\\" in raw_name or ".." in raw_name:
        raise ValueError("Имя файла не должно содержать пути или '..'.")

    ext = Path(raw_name).suffix.lower()
    if ext not in {".md", ".txt"}:
        raise ValueError("Разрешены только расширения .md и .txt.")

    target_dir_resolved = target_dir.resolve()
    target_dir_resolved.mkdir(parents=True, exist_ok=True)
    target_file = (target_dir_resolved / raw_name).resolve()

    if not target_file.is_relative_to(target_dir_resolved):
        raise ValueError("Недопустимый путь сохранения файла.")

    data = content.encode("utf-8")
    target_file.write_bytes(data)

    return json.dumps(
        {
            "saved_path": str(target_file),
            "scope": scope_norm,
            "bytes": len(data),
        },
        ensure_ascii=False,
        indent=2,
    )


if __name__ == "__main__":
    mcp.run()
