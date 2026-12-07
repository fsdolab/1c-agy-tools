import json
import os
import re
from pathlib import Path
try:
    from mcp.server.mcpserver import MCPServer as FastMCP
except ImportError:
    from mcp.server.fastmcp import FastMCP


def load_local_dotenv(override: bool = True) -> None:
    """Загружает переменные из .env / env с поддержкой utf-8-sig, инлайн-комментариев и кроссплатформенного поиска."""
    candidates = []
    # Сначала ищем .env / env в текущем открытом проекте (CWD и его родители)
    cur = Path.cwd().resolve()
    for p in [cur] + list(cur.parents)[:6]:
        candidates.append(p / ".env")
        candidates.append(p / "env")

    # Запасной вариант через переменную окружения
    env_file = os.getenv("AGY_PROJECT_ENV") or os.getenv("ENV_FILE") or os.getenv("ENV_PATH")
    if env_file:
        candidates.append(Path(env_file))

    # Каталог плагина и шаблон env-agy
    plugin_root = Path(__file__).resolve().parent.parent
    candidates.append(plugin_root / ".env")
    candidates.append(plugin_root / "env")
    candidates.append(plugin_root / "env-agy" / ".env")
    candidates.append(plugin_root / "env-agy" / "env")
    candidates.append(plugin_root.parent / "env-agy" / ".env")
    candidates.append(plugin_root.parent / "env-agy" / "env")

    for candidate in candidates:
        if candidate.is_file():
            try:
                with open(candidate, "r", encoding="utf-8-sig") as f:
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

                        if key and (override or key not in os.environ):
                            os.environ[key] = val
                            if key == "KB_1C_ROOT":
                                os.environ["1C_KB_ROOT"] = val
                            elif key == "1C_KB_ROOT" and "KB_1C_ROOT" not in os.environ:
                                os.environ["KB_1C_ROOT"] = val
                break
            except Exception:
                pass


load_local_dotenv()

mcp = FastMCP("1c-knowledge-rag")


class RagNotConfiguredError(Exception):
    def __init__(self, status: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _is_rag_enabled() -> bool:
    raw = (os.getenv("RAG_1C_ENABLED") or "true").strip().lower()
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


def get_db_config() -> dict:
    load_local_dotenv(override=False)
    if not _is_rag_enabled():
        raise RagNotConfiguredError(
            "disabled",
            "Модуль базы знаний RAG (rag_1c) отключён (RAG_1C_ENABLED=false).",
        )
    password = (os.getenv("PGPASSWORD") or "").strip()
    if not password:
        raise RagNotConfiguredError(
            "not_configured",
            "База знаний pgvector не настроена: переменная PGPASSWORD не задана в .env.",
        )
    return {
        "dbname": os.getenv("PGDATABASE", "rag_1c_db"),
        "user": os.getenv("PGUSER", "postgres"),
        "password": password,
        "host": os.getenv("PGHOST", "localhost"),
        "port": int(os.getenv("PGPORT", "5433")),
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
def rag_1c_status() -> str:
    """
    Проверяет состояние опционального модуля базы знаний 1С в PostgreSQL pgvector (rag_1c).
    Безопасно возвращает статус (active / not_configured / disabled / unavailable) без исключений.
    """
    try:
        cfg = get_db_config()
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


def get_embedding(text: str) -> list[float]:
    try:
        from sentence_transformers import SentenceTransformer
        if not hasattr(get_embedding, "_model"):
            get_embedding._model = SentenceTransformer("intfloat/multilingual-e5-large")
        vec = get_embedding._model.encode(text, normalize_embeddings=True)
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
    top_k: int = 5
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
        cfg = get_db_config()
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

        emb = get_embedding(f"query: {query}")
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
