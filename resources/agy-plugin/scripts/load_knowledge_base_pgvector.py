import argparse
import hashlib
import json
import os
import re
import sys
import uuid
from pathlib import Path
import psycopg2
from psycopg2.extras import Json, execute_values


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


def parse_args():
    parser = argparse.ArgumentParser(description="Загрузка документации 1С в PostgreSQL pgvector")
    parser.add_argument(
        "--kb-root",
        default=os.getenv("KB_1C_ROOT") or os.getenv("1C_KB_ROOT", "./knowledge_base"),
        help="Корневая папка с книгами документации (по умолчанию из KB_1C_ROOT / 1C_KB_ROOT в .env или ./knowledge_base)"
    )
    parser.add_argument(
        "--include-index",
        action="store_true",
        help="Включать корневой служебный файл index.md в индексацию (по умолчанию пропускается)"
    )
    return parser.parse_args()


def get_db_config() -> dict:
    password = os.getenv("PGPASSWORD")
    if not password:
        raise ValueError("Ошибка: переменная PGPASSWORD не задана в .env файле или окружении!")
    return {
        "dbname": os.getenv("PGDATABASE", "rag_1c_db"),
        "user": os.getenv("PGUSER", "postgres"),
        "password": password,
        "host": os.getenv("PGHOST", "localhost"),
        "port": int(os.getenv("PGPORT", "5433"))
    }


DOMAIN_RE = re.compile(r"^[a-z][a-z0-9_]*$")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
FENCE_OPEN_RE = re.compile(r"^\s*(`{3,}|~{3,})(.*)$")
IDENTIFIER_RE = re.compile(
    r"(?:(?<!\w)#[a-zA-Z0-9_-]+"
    r"|(?<![\w/:])/[A-Za-zА-Яа-я0-9_-]{3,}(?![\w/])"
    r"|\b[А-Яа-яA-Za-z0-9_]+(?:\.[А-Яа-яA-Za-z0-9_]+)+\b"
    r"|\bv8std:[a-zA-Z0-9_-]+\b)"
)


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


def _get_embedding_model():
    if not hasattr(_get_embedding_model, "_model"):
        _get_embedding_model._model = _load_embedding_model()
    return _get_embedding_model._model


def get_embeddings_batch(texts: list[str], batch_size: int = 8) -> list[list[float]]:
    if not texts:
        return []
    try:
        model = _get_embedding_model()
        total = len(texts)
        all_vecs: list[list[float]] = []
        for start in range(0, total, batch_size):
            end = min(start + batch_size, total)
            batch = texts[start:end]
            vecs = model.encode(
                batch,
                batch_size=len(batch),
                normalize_embeddings=True,
                show_progress_bar=False,
            )
            all_vecs.extend(vecs.tolist())
            if total > batch_size:
                print(f"    ... {end}/{total} чанков", flush=True)
        return all_vecs
    except Exception:
        import math
        result = []
        for text in texts:
            h = hashlib.sha256(text.encode("utf-8")).digest()
            raw = [(b / 255.0 - 0.5) for b in (h * 32)[:1024]]
            norm = math.sqrt(sum(x * x for x in raw)) or 1.0
            result.append([x / norm for x in raw])
        return result


def get_embedding(text: str) -> list[float]:
    return get_embeddings_batch([text], batch_size=1)[0]


def chunk_markdown(content: str, max_chunk_chars: int = 2500) -> list[dict]:
    lines = content.splitlines()
    chunks = []
    current_headings: list[str] = []
    current_lines: list[str] = []
    in_fence = False
    fence_char = ""
    fence_len = 0
    fence_info = ""

    def flush_chunk():
        if current_lines:
            text = "\n".join(current_lines).strip()
            if text:
                h_path = " > ".join(current_headings) if current_headings else "Введение"
                exact_ids = sorted(set(IDENTIFIER_RE.findall(text)))
                chunks.append({
                    "heading_path": h_path,
                    "content": text,
                    "exact_identifiers": exact_ids
                })
            current_lines.clear()

    for line in lines:
        if not in_fence:
            fence_match = FENCE_OPEN_RE.match(line)
            if fence_match:
                marker = fence_match.group(1)
                in_fence = True
                fence_char = marker[0]
                fence_len = len(marker)
                fence_info = fence_match.group(2).strip()
                current_lines.append(line)
                continue

            heading_match = HEADING_RE.match(line)
            if heading_match:
                level = len(heading_match.group(1))
                title = heading_match.group(2).strip()
                flush_chunk()
                current_headings = current_headings[:level - 1]
                current_headings.append(title)
                current_lines.append(line)
                continue
        else:
            if re.match(rf"^\s*{re.escape(fence_char)}{{{fence_len},}}\s*$", line):
                in_fence = False
                fence_char = ""
                fence_len = 0
                fence_info = ""
                current_lines.append(line)
                if sum(len(l) for l in current_lines) > max_chunk_chars:
                    flush_chunk()
                continue

        current_lines.append(line)
        total_chars = sum(len(l) for l in current_lines)
        if not in_fence and total_chars > max_chunk_chars:
            flush_chunk()
        elif in_fence and total_chars > max_chunk_chars * 3:
            # Аварийное разбиение сверхдлинного блока кода с корректным закрытием/открытием fence
            saved_marker = fence_char * fence_len
            saved_info = fence_info
            current_lines.append(saved_marker)
            flush_chunk()
            current_lines.append(f"{saved_marker}{saved_info}")

    flush_chunk()
    return chunks


def _legacy_docs_domains(kb_root: Path) -> list[dict]:
    return [
        {
            "domain": "ka_2_5_lts",
            "book_title": "1С:Комплексная автоматизация редакция 2.5 LTS",
            "dir_path": kb_root / "1С КА редакция 2.5 LTS" / "md",
            "version_tag": "2.5.27.101",
            "metadata": {},
        },
        {
            "domain": "v8std",
            "book_title": "Стандарты разработки 1С:Предприятие (v8std)",
            "dir_path": kb_root / "1C Standards development" / "md",
            "version_tag": "2026.1",
            "metadata": {},
        },
        {
            "domain": "platform_8_3_27",
            "book_title": "Руководство разработчика 1С:Предприятие 8.3.27",
            "dir_path": kb_root / "1C Enterprise 8.3.27 Developer Guide" / "md",
            "version_tag": "8.3.27",
            "metadata": {},
        },
        {
            "domain": "edt_2026_2",
            "book_title": "Руководство разработчика 1С:EDT 2026.2",
            "dir_path": kb_root / "1C EDT Developer Guide" / "md",
            "version_tag": "2026.2",
            "metadata": {},
        },
        {
            "domain": "erp_2_5_lts",
            "book_title": "Руководство разработчика 1С:ERP 2.5 LTS",
            "dir_path": kb_root / "1С ERP редакция 2.5 LTS" / "md",
            "version_tag": "2.5.27.101",
            "metadata": {},
        },
        {
            "domain": "bp_3_0_corp",
            "book_title": "1С:Бухгалтерия предприятия КОРП 3.0",
            "dir_path": kb_root / "1С ACC CORP 30" / "md",
            "version_tag": "3.0.210.11",
            "metadata": {},
        },
        {
            "domain": "dmc_3_0",
            "book_title": "1С:Документооборот КОРП 3.0",
            "dir_path": kb_root / "1С DMC 3.0" / "md",
            "version_tag": "3.0.21.3",
            "metadata": {},
        },
        {
            "domain": "vanessa_automation",
            "book_title": "Документация Vanessa Automation 1.2.043.1",
            "dir_path": kb_root / "Vanessa Automation" / "md",
            "version_tag": "1.2.043.1",
            "metadata": {},
        },
    ]


def discover_domains(kb_root: Path) -> list[dict]:
    """Обнаруживает базы знаний по манифестам kb.meta.json (1C-KB Standard v1.0) с fallback на legacy-список."""
    discovered: list[dict] = []
    if kb_root.exists():
        for meta_file in sorted(kb_root.glob("*/kb.meta.json")):
            try:
                meta = json.loads(meta_file.read_text(encoding="utf-8-sig"))
            except Exception as e:
                print(f"[ПРЕДУПРЕЖДЕНИЕ] Не удалось прочитать {meta_file}: {e}")
                continue

            domain = str(meta.get("domain", "")).strip()
            if not DOMAIN_RE.fullmatch(domain):
                print(f"[ПРЕДУПРЕЖДЕНИЕ] Некорректный domain '{domain}' в {meta_file}, пропуск.")
                continue

            metadata = {
                k: meta[k]
                for k in ("id", "urls", "source_type", "image_policy", "updated_at", "standard_version")
                if k in meta
            }
            discovered.append({
                "domain": domain,
                "book_title": str(meta.get("name") or meta_file.parent.name),
                "dir_path": meta_file.parent / "md",
                "version_tag": str(meta.get("version_tag") or "1.0"),
                "metadata": metadata,
            })

    if discovered:
        return discovered
    return _legacy_docs_domains(kb_root)


def load_all_domains():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(line_buffering=True)
    args = parse_args()
    kb_root = Path(args.kb_root).resolve()
    db_config = get_db_config()

    docs_domains = discover_domains(kb_root)

    print(f"Подключение к PostgreSQL ({db_config['host']}:{db_config['port']}/{db_config['dbname']})...")
    conn = psycopg2.connect(**db_config)
    # Гарантируем наличие всех доменов в ENUM (до открытия транзакции)
    conn.autocommit = True
    cur = conn.cursor()
    for item in docs_domains:
        domain_val = item["domain"]
        if DOMAIN_RE.fullmatch(domain_val):
            cur.execute(f"ALTER TYPE rag_1c.knowledge_domain ADD VALUE IF NOT EXISTS '{domain_val}';")
    conn.autocommit = False
    cur.execute("SET search_path TO rag_1c, public;")

    for item in docs_domains:
        domain = item["domain"]
        dir_path = Path(item["dir_path"])
        book_title = item["book_title"]
        version_tag = item["version_tag"]
        source_metadata = item.get("metadata") or {}

        if not dir_path.exists():
            print(f"[ПРОПУСК] Каталог не найден: {dir_path}")
            continue

        print(f"\n=== Загрузка домена: {domain} ({book_title}) ===")
        md_files = sorted({p for p in dir_path.rglob("*") if p.is_file() and p.suffix.lower() == ".md"})
        if not args.include_index:
            md_files = [p for p in md_files if p.relative_to(dir_path).as_posix().lower() != "index.md"]
        print(f"Найдено Markdown-файлов: {len(md_files)}")

        cur.execute("""
            SELECT source_id, file_name, version_tag, created_at
            FROM rag_1c.knowledge_sources
            WHERE domain = %s;
        """, (domain,))
        existing_by_name: dict[str, list[tuple[str, str, object]]] = {}
        for src_id, fname, vtag, created_at in cur.fetchall():
            existing_by_name.setdefault(fname, []).append((str(src_id), vtag, created_at))

        seen_files: set[str] = set()
        updated_count = 0
        skipped_count = 0

        total_files = len(md_files)
        for file_idx, md_file in enumerate(md_files, start=1):
            file_name = md_file.relative_to(dir_path).as_posix()
            seen_files.add(file_name)
            try:
                with open(md_file, "r", encoding="utf-8-sig", errors="replace") as f:
                    content = f.read()
            except Exception as e:
                print(f"Ошибка чтения {file_name}: {e}")
                continue

            if not content.strip():
                continue

            content_hash = hashlib.sha256(content.encode("utf-8")).hexdigest()[:12]
            effective_version = f"{version_tag}#e5p#{content_hash}"
            existing_rows = existing_by_name.get(file_name, [])

            if len(existing_rows) == 1:
                _, existing_vtag, _ = existing_rows[0]
                if existing_vtag == effective_version:
                    skipped_count += 1
                    continue

            if existing_rows:
                cur.execute("""
                    DELETE FROM rag_1c.knowledge_sources
                    WHERE domain = %s AND file_name = %s;
                """, (domain, file_name))

            source_id = str(uuid.uuid4())
            cur.execute("""
                INSERT INTO rag_1c.knowledge_sources (source_id, domain, book_title, file_name, version_tag, metadata)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING source_id;
            """, (source_id, domain, book_title, file_name, effective_version, Json(source_metadata)))

            chunks = chunk_markdown(content)
            print(f"  [{file_idx}/{total_files}] Векторизация: {file_name} ({len(chunks)} чанков)...", flush=True)
            passage_texts = [f"passage: {ch['heading_path']}\n{ch['content']}" for ch in chunks]
            embeddings = get_embeddings_batch(passage_texts, batch_size=8)
            chunk_records = [
                (
                    source_id,
                    domain,
                    ch["heading_path"],
                    idx,
                    ch["content"],
                    ch["exact_identifiers"],
                    emb
                )
                for idx, (ch, emb) in enumerate(zip(chunks, embeddings))
            ]

            if chunk_records:
                execute_values(cur, """
                    INSERT INTO rag_1c.knowledge_chunks 
                    (source_id, domain, heading_path, chunk_index, content, exact_identifiers, embedding)
                    VALUES %s;
                """, chunk_records)

            conn.commit()
            updated_count += 1
            print(f"  Обновлён/загружен: {file_name} ({len(chunk_records)} чанков)")

        stale_files = [fname for fname in existing_by_name if fname not in seen_files]
        for stale_name in stale_files:
            cur.execute("""
                DELETE FROM rag_1c.knowledge_sources
                WHERE domain = %s AND file_name = %s;
            """, (domain, stale_name))
        if stale_files:
            conn.commit()

        print(f"  Итог по {domain}: обновлено={updated_count}, пропущено без изменений={skipped_count}, удалено устаревших={len(stale_files)}")

    cur.close()
    conn.close()
    print("\nВсе домены документации успешно загружены в pgvector (rag_1c)!")


if __name__ == "__main__":
    load_all_domains()
