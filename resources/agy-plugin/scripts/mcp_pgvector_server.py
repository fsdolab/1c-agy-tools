import json
import os
import re
from pathlib import Path
try:
    from mcp.server.mcpserver import MCPServer as FastMCP
except ImportError:
    from mcp.server.fastmcp import FastMCP


_LOADED_ENV_PATH: Path | None = None
_DOTENV_INJECTED_VALUES: dict[str, str] = {}


def _set_dotenv_env(key: str, val: str) -> None:
    if key not in os.environ or key in _DOTENV_INJECTED_VALUES:
        _DOTENV_INJECTED_VALUES[key] = val
    os.environ[key] = val


def _parse_dotenv_lines(path: Path) -> list[tuple[str, str]]:
    """Читает пары key=value из .env / env с поддержкой utf-8-sig, кавычек и inline-#."""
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


def _sync_kb_root_alias(key: str, val: str, primary_keys: set[str], is_primary: bool, override: bool) -> None:
    if key == "KB_1C_ROOT":
        if is_primary:
            if override or not os.environ.get("1C_KB_ROOT"):
                _set_dotenv_env("1C_KB_ROOT", val)
            primary_keys.add("1C_KB_ROOT")
        elif "1C_KB_ROOT" not in primary_keys and not os.environ.get("1C_KB_ROOT"):
            _set_dotenv_env("1C_KB_ROOT", val)
    elif key == "1C_KB_ROOT":
        if "KB_1C_ROOT" not in primary_keys and not os.environ.get("KB_1C_ROOT"):
            _set_dotenv_env("KB_1C_ROOT", val)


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


def _collect_env_candidates(workspace_root: str = "") -> tuple[list[Path], list[Path]]:
    plugin_root = Path(__file__).resolve().parent.parent
    primary_raw: list[Path] = []
    fallback_raw: list[Path] = [
        plugin_root / ".env",
        plugin_root / "env",
        plugin_root / "env-agy" / ".env",
        plugin_root / "env-agy" / "env",
        plugin_root.parent / "env-agy" / ".env",
        plugin_root.parent / "env-agy" / "env",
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
        for raw_cand in paths:
            expanded = raw_cand.expanduser()
            try:
                resolved = expanded.resolve()
            except OSError:
                resolved = expanded
            if resolved not in seen:
                seen.add(resolved)
                res.append(resolved)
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
            entries = _parse_dotenv_lines(candidate)
        except Exception:
            continue
        if loaded_path is None:
            loaded_path = candidate
            for key, val in entries:
                primary_keys.add(key)
                merged[key] = val
                if key == "KB_1C_ROOT" and "1C_KB_ROOT" not in merged:
                    merged["1C_KB_ROOT"] = val
                    primary_keys.add("1C_KB_ROOT")
                elif key == "1C_KB_ROOT" and "KB_1C_ROOT" not in merged:
                    merged["KB_1C_ROOT"] = val
                    primary_keys.add("KB_1C_ROOT")
        elif not (workspace_root or "").strip():
            for key, val in entries:
                if key not in primary_keys and key not in merged:
                    merged[key] = val

    for candidate in fallback_cands:
        if not candidate.is_file():
            continue
        try:
            entries = _parse_dotenv_lines(candidate)
        except Exception:
            continue
        if loaded_path is None:
            loaded_path = candidate
        for key, val in entries:
            if key not in primary_keys and key not in merged:
                merged[key] = val

    for key, val in os.environ.items():
        if key in _DOTENV_INJECTED_VALUES and _DOTENV_INJECTED_VALUES[key] == val and key in merged:
            continue
        merged[key] = val

    return merged, loaded_path


def load_local_dotenv(override: bool = True) -> None:
    """Загружает переменные из .env / env с приоритетом AGY_PROJECT_ENV / ENV_FILE / ENV_PATH над CWD и плагином."""
    global _LOADED_ENV_PATH
    _LOADED_ENV_PATH = None
    primary_cands, fallback_cands = _collect_env_candidates("")
    primary_loaded = False
    primary_keys: set[str] = set()
    for candidate in primary_cands + fallback_cands:
        if not candidate.is_file():
            continue
        try:
            entries = _parse_dotenv_lines(candidate)
        except Exception:
            continue

        if not primary_loaded:
            _LOADED_ENV_PATH = candidate
            primary_loaded = True
            for key, val in entries:
                primary_keys.add(key)
                if override or key not in os.environ:
                    _set_dotenv_env(key, val)
                    _sync_kb_root_alias(key, val, primary_keys, is_primary=True, override=override)
        else:
            for key, val in entries:
                if key not in primary_keys and key not in os.environ:
                    _set_dotenv_env(key, val)
                    _sync_kb_root_alias(key, val, primary_keys, is_primary=False, override=False)

mcp = FastMCP("1c-knowledge-rag")


class RagNotConfiguredError(Exception):
    def __init__(self, status: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _is_rag_enabled(env: dict[str, str] | None = None) -> bool:
    src = env if env is not None else os.environ
    raw = (src.get("RAG_1C_ENABLED") or "true").strip().lower()
    return raw not in {"0", "false", "no", "off", "disabled"}


def _import_psycopg2():
    try:
        import psycopg2  # type: ignore
        return psycopg2
    except ImportError as exc:
        raise RagNotConfiguredError(
            "unavailable",
            "Пакет psycopg2 не установлен в текущем Python-окружении. "
            "Настройте .venv в Центре управления 1C-AGY или отключите модуль RAG.",
        ) from exc


def get_db_config(workspace_root: str = "") -> dict:
    env, _ = _resolve_env(workspace_root)
    if not _is_rag_enabled(env):
        raise RagNotConfiguredError(
            "disabled",
            "Модуль базы знаний RAG (rag_1c) отключён (RAG_1C_ENABLED=false).",
        )
    password = (env.get("PGPASSWORD") or "").strip()
    if not password:
        raise RagNotConfiguredError(
            "not_configured",
            "База знаний pgvector не настроена: переменная PGPASSWORD не задана в .env.",
        )
    return {
        "dbname": env.get("PGDATABASE", "rag_1c_db"),
        "user": env.get("PGUSER", "postgres"),
        "password": password,
        "host": env.get("PGHOST", "localhost"),
        "port": int(env.get("PGPORT", "5433")),
    }


def _rag_fallback_response(status: str, message: str) -> str:
    return json.dumps(
        {
            "ok": False,
            "status": status,
            "message": message,
            "fallback_hint": (
                "Модуль RAG pgvector опционален. Продолжайте работу на основе локальной "
                "Markdown-базы метаданных (EDT_OUTPUT_DIR) и исходников проекта без падения."
            ),
        },
        ensure_ascii=False,
        indent=2,
    )


@mcp.tool()
def rag_1c_status(workspace_root: str = "") -> str:
    """
    Проверяет состояние опционального модуля базы знаний 1С в PostgreSQL pgvector (rag_1c).
    Безопасно возвращает статус (active / not_configured / disabled / unavailable) без исключений.
    """
    try:
        _, env_path = _resolve_env(workspace_root)
        cfg = get_db_config(workspace_root)
        psycopg2 = _import_psycopg2()
        conn = psycopg2.connect(**cfg, connect_timeout=3)
        try:
            with conn.cursor() as cur:
                cur.execute("SET search_path TO rag_1c, public;")
                domains = get_available_domains(cur)
        finally:
            conn.close()
        return json.dumps(
            {
                "ok": True,
                "status": "active",
                "env_path": str(env_path) if env_path else None,
                "host": cfg["host"],
                "port": cfg["port"],
                "database": cfg["dbname"],
                "domains": domains,
            },
            ensure_ascii=False,
            indent=2,
        )
    except RagNotConfiguredError as exc:
        return _rag_fallback_response(exc.status, exc.message)
    except Exception as exc:
        return _rag_fallback_response("unavailable", f"PostgreSQL pgvector недоступен: {exc}")


def _load_embedding_model(env: dict[str, str] | None = None):
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    try:
        from transformers.utils import logging as hf_logging  # type: ignore
        hf_logging.disable_progress_bar()
    except Exception:
        pass
    from sentence_transformers import SentenceTransformer

    src = env if env is not None else os.environ
    model_name = (src.get("RAG_EMBEDDING_MODEL") or "intfloat/multilingual-e5-large").strip()
    if not model_name:
        model_name = "intfloat/multilingual-e5-large"
    offline_only = (src.get("HF_HUB_OFFLINE") or "").strip().lower() in {"1", "true", "yes"}
    try:
        return SentenceTransformer(model_name, local_files_only=True)
    except Exception:
        if offline_only:
            raise
        return SentenceTransformer(model_name)


def get_embedding(text: str, env: dict[str, str] | None = None) -> list[float]:
    try:
        if not hasattr(get_embedding, "_model"):
            get_embedding._model = _load_embedding_model(env=env)
        vec = get_embedding._model.encode(text, normalize_embeddings=True, show_progress_bar=False)
        return vec.tolist()
    except Exception:
        import hashlib, math
        h = hashlib.sha256(text.encode("utf-8")).digest()
        raw = [(b / 255.0 - 0.5) for b in (h * 32)[:1024]]
        norm = math.sqrt(sum(x * x for x in raw)) or 1.0
        return [x / norm for x in raw]


IDENTIFIER_RE = re.compile(
    r"(?:(?<!\w)#[a-zA-Z0-9_-]+"
    r"|(?<![\w/:])/[A-Za-zА-Яа-я0-9_-]{3,}(?![\w/])"
    r"|\b[А-Яа-яA-Za-z0-9_]+(?:\.[А-Яа-яA-Za-z0-9_]+)+\b"
    r"|\bv8std:[a-zA-Z0-9_-]+\b)"
)

DOMAIN_ALIASES: dict[str, list[str]] = {
    "bsp": ["bsp", "bsp3112doc", "bsp321doc"],
}


def get_available_domains(cur) -> list[str]:
    cur.execute("""
        SELECT enumlabel FROM pg_enum
        WHERE enumtypid = 'rag_1c.knowledge_domain'::regtype
        ORDER BY enumsortorder;
    """)
    return [row[0] for row in cur.fetchall()]


def resolve_domains(cur, domains: list[str] | None) -> tuple[list[str], list[str]]:
    available = get_available_domains(cur)
    if not domains:
        return available, available

    available_set = set(available)
    resolved: list[str] = []
    seen: set[str] = set()
    for d in domains:
        candidates = DOMAIN_ALIASES.get(d, [d])
        for cand in candidates:
            if cand in available_set and cand not in seen:
                seen.add(cand)
                resolved.append(cand)
    return resolved, available


@mcp.tool()
def search_1c_knowledge_base(
    query: str,
    domains: list[str] | None = None,
    top_k: int = 5,
    workspace_root: str = "",
) -> str:
    """
    Выполняет гибридный поиск (векторный + полнотекстовый RRF) по локальной базе знаний 1С в pgvector.
    Если domains не указан, поиск идёт по всем доменам, зарегистрированным в PostgreSQL.

    Основные домены:
    - 'platform_8_3_27': Руководство разработчика платформы 8.3.27
    - 'platform_admin_8_3_27': Руководство администратора платформы 8.3.27 (клиент-сервер, ключи запуска, ТЖ, кластер)
    - 'edt_2026_2': Руководство 1C:EDT 2026.2
    - 'v8std': Стандарты разработки 1С (v8std)
    - 'ka_2_5_lts': Документация 1С:Комплексная автоматизация 2.5 LTS
    - 'erp_2_5_lts': Документация 1С:ERP 2.5 LTS
    - 'bp_3_0_corp': Документация 1С:Бухгалтерия предприятия КОРП 3.0
    - 'dmc_3_0': Документация 1С:Документооборот КОРП 3.0
    - 'bsp3112doc': Библиотека стандартных подсистем 3.1.12 (актуальная ветка для типовых на базе 3.1)
    - 'bsp321doc': Библиотека стандартных подсистем 3.2.1 (новая ветка БСП 3.2)
    - 'bsp': Алиас обратной совместимости — автоматически раскрывается в ['bsp', 'bsp3112doc', 'bsp321doc']
    - 'sppr2doc': Система проектирования прикладных решений (1С:СППР 2)
    - 'vanessa_automation': Документация Vanessa Automation 1.2.043.1 (BDD-тестирование 1С)
    """
    try:
        env, _ = _resolve_env(workspace_root)
        cfg = get_db_config(workspace_root)
        psycopg2 = _import_psycopg2()
        conn = psycopg2.connect(**cfg, connect_timeout=5)
    except RagNotConfiguredError as exc:
        return _rag_fallback_response(exc.status, exc.message)
    except Exception as exc:
        return _rag_fallback_response("unavailable", f"Не удалось подключиться к базе знаний pgvector: {exc}")

    try:
        cur = conn.cursor()
        cur.execute("SET search_path TO rag_1c, public;")

        target_domains, available_domains = resolve_domains(cur, domains)
        if not target_domains:
            return f"Не найдено ни одного допустимого домена из {domains}. Доступные домены: {', '.join(available_domains)}."

        emb = get_embedding(f"query: {query}", env=env)
        exact_terms = sorted(set(IDENTIFIER_RE.findall(query)))

        cur.execute("""
            SELECT chunk_id, domain, book_title, file_name, heading_path, content, rrf_score
            FROM rag_1c.hybrid_search(
                p_query_text := %s,
                p_query_embedding := %s::vector,
                p_domains := %s::rag_1c.knowledge_domain[],
                p_exact_terms := %s::text[],
                p_top_k := %s
            );
        """, (query, emb, target_domains, exact_terms, top_k))

        rows = cur.fetchall()
    except Exception as exc:
        return _rag_fallback_response("unavailable", f"Ошибка выполнения поиска в pgvector: {exc}")
    finally:
        try:
            conn.close()
        except Exception:
            pass

    if not rows:
        return "Ничего не найдено по вашему запросу."

    output = []
    for r in rows:
        output.append(
            f"### [{r[1]}] {r[2]} ({r[4]})\n"
            f"*Файл:* `{r[3]}` | *Score:* {r[6]:.4f}\n\n"
            f"{r[5]}\n"
            f"---"
        )
    return "\n\n".join(output)


if __name__ == "__main__":
    mcp.run(transport="stdio")
