import argparse
import json
import os
import re
from pathlib import Path
import psycopg2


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


def get_db_config() -> dict:
    password = os.getenv("PGPASSWORD")
    if not password:
        raise ValueError("Ошибка: переменная PGPASSWORD не задана в .env файле!")
    return {
        "dbname": os.getenv("PGDATABASE", "rag_1c_db"),
        "user": os.getenv("PGUSER", "postgres"),
        "password": password,
        "host": os.getenv("PGHOST", "localhost"),
        "port": int(os.getenv("PGPORT", "5433"))
    }


def _load_embedding_model():
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    try:
        from transformers.utils import logging as hf_logging  # type: ignore
        hf_logging.disable_progress_bar()
    except Exception:
        pass
    from sentence_transformers import SentenceTransformer

    model_name = (os.getenv("RAG_EMBEDDING_MODEL") or "intfloat/multilingual-e5-large").strip()
    if not model_name:
        model_name = "intfloat/multilingual-e5-large"
    offline_only = (os.getenv("HF_HUB_OFFLINE") or "").strip().lower() in {"1", "true", "yes"}
    try:
        return SentenceTransformer(model_name, local_files_only=True)
    except Exception:
        if offline_only:
            raise
        return SentenceTransformer(model_name)


def get_embedding(text: str) -> list[float]:
    try:
        if not hasattr(get_embedding, "_model"):
            get_embedding._model = _load_embedding_model()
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


def query_rag(query_text: str, domains: list[str] | None = None, top_k: int = 5):
    conn = psycopg2.connect(**get_db_config())
    cur = conn.cursor()
    cur.execute("SET search_path TO rag_1c, public;")

    target_domains, available_domains = resolve_domains(cur, domains)
    if not target_domains:
        cur.close()
        conn.close()
        raise ValueError(f"Не найдено ни одного допустимого домена из {domains}. Доступные домены: {available_domains}")

    emb = get_embedding(f"query: {query_text}")
    exact_terms = sorted(set(IDENTIFIER_RE.findall(query_text)))

    cur.execute("""
        SELECT chunk_id, domain, book_title, file_name, heading_path, content, rrf_score
        FROM rag_1c.hybrid_search(
            p_query_text := %s,
            p_query_embedding := %s::vector,
            p_domains := %s::rag_1c.knowledge_domain[],
            p_exact_terms := %s::text[],
            p_top_k := %s
        );
    """, (query_text, emb, target_domains, exact_terms, top_k))

    results = []
    for row in cur.fetchall():
        results.append({
            "chunk_id": row[0],
            "domain": row[1],
            "book_title": row[2],
            "file_name": row[3],
            "heading_path": row[4],
            "content": row[5],
            "score": row[6]
        })
    cur.close()
    conn.close()
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Поиск по RAG базе знаний 1С")
    parser.add_argument("--query", "-q", required=True, help="Текст поискового запроса")
    parser.add_argument("--top-k", "-k", type=int, default=5, help="Количество результатов")
    parser.add_argument("--domains", "-d", nargs="*", default=None, help="Список доменов для фильтрации")
    args = parser.parse_args()

    res = query_rag(args.query, domains=args.domains, top_k=args.top_k)
    print(json.dumps(res, ensure_ascii=False, indent=2))
