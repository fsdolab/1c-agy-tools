import base64
import functools
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

try:
    from mcp.server.mcpserver import MCPServer as FastMCP
except ImportError:
    from mcp.server.fastmcp import FastMCP


_LOADED_ENV_PATH: Path | None = None
_DOTENV_INJECTED_VALUES: dict[str, str] = {}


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


def _set_dotenv_env(key: str, val: str) -> None:
    if key not in os.environ or key in _DOTENV_INJECTED_VALUES:
        _DOTENV_INJECTED_VALUES[key] = val
    os.environ[key] = val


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
        else:
            for key, val in entries:
                if key not in primary_keys and key not in os.environ:
                    _set_dotenv_env(key, val)

mcp = FastMCP("1c-data-connector")


# ---------------------------------------------------------------------------
# Опциональный анонимайзер ПДн (на базе паттернов llm-anonymizer + типов 1С)
# ---------------------------------------------------------------------------

class AnonymizationSession:
    """Хранит двустороннее соответствие <TAG_N> <-> оригинальное значение в памяти MCP."""

    def __init__(self) -> None:
        self.tag_to_text: dict[str, str] = {}
        self.tag_to_raw: dict[str, Any] = {}
        self.text_to_tag: dict[str, str] = {}
        self.counters: dict[str, int] = {}
        self.tag_pattern = re.compile(r"<[A-Z_]+_\d+>")

    def get_placeholder(self, label: str, text_val: str, raw_val: Any = None) -> str:
        norm = text_val.strip()
        if not norm:
            return text_val
        key = f"{label}:{norm}"
        if key in self.text_to_tag:
            return self.text_to_tag[key]
        self.counters[label] = self.counters.get(label, 0) + 1
        tag = f"<{label}_{self.counters[label]}>"
        self.text_to_tag[key] = tag
        self.tag_to_text[tag] = norm
        self.tag_to_raw[tag] = raw_val if raw_val is not None else norm
        return tag

    def deanonymize_text(self, text: str) -> str:
        if not self.tag_to_text or "<" not in text:
            return text
        return self.tag_pattern.sub(lambda m: self.tag_to_text.get(m.group(0), m.group(0)), text)

    def resolve_input_value(self, value: Any) -> Any:
        """Подставляет реальное значение (или 1С-ссылку) вместо токена при drill-down запросах."""
        if isinstance(value, str):
            stripped = value.strip()
            if stripped in self.tag_to_raw:
                return self.tag_to_raw[stripped]
            return self.tag_pattern.sub(lambda m: self.tag_to_text.get(m.group(0), m.group(0)), value)
        if isinstance(value, list):
            return [self.resolve_input_value(item) for item in value]
        if isinstance(value, dict):
            return {k: self.resolve_input_value(v) for k, v in value.items()}
        return value


class OneCAnonymizer:
    """Гибридный анонимайзер: типы метаданных 1С + быстрые regex + опциональный Natasha NER."""

    def __init__(self, use_ner: bool = False) -> None:
        self.patterns = {
            "EMAIL": re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
            "PHONE": re.compile(r"(?:\+7|8)[\s\-]?(?:\(?\d{3}\)?[\s\-]?)\d{3}[\s\-]?\d{2}[\s\-]?\d{2}\b"),
            "BANK_ACCOUNT": re.compile(r"\b(?:40702|40817|40802|30101)\d{15}\b|\b\d{20}\b"),
            "BIK": re.compile(r"\b04\d{7}\b"),
            "INN": re.compile(r"\b(?!00)\d{10}\b|\b(?!00)\d{12}\b"),
            "KPP": re.compile(r"\b(?!00)\d{9}\b"),
            "OGRN": re.compile(r"\b[15]\d{12}\b|\b3\d{14}\b"),
            "PASSPORT_RU": re.compile(r"\b\d{2}\s?\d{2}\s+\d{6}\b"),
            "SNILS": re.compile(r"\b\d{3}-\d{3}-\d{3}\s?\d{2}\b|\b\d{11}\b"),
            "CARD": re.compile(r"\b(?:\d{4}[\s\-]?){3}\d{4}\b"),
        }
        self.col_name_hints = [
            (("инн", "inn"), "INN"),
            (("кпп", "kpp"), "KPP"),
            (("снилс", "snils"), "SNILS"),
            (("паспорт", "passport"), "PASSPORT_RU"),
            (("телефон", "phone", "тел"), "PHONE"),
            (("email", "почта", "mail"), "EMAIL"),
            (("адрес", "address"), "ADDRESS"),
            (("фио", "фамилия", "имя", "отчество"), "PERSON"),
        ]
        self._ner_ready = False
        self._ner_failed = False
        self.use_ner = use_ner

    def _ensure_ner(self) -> bool:
        if not self.use_ner or self._ner_failed:
            return False
        if self._ner_ready:
            return True
        try:
            from natasha import AddrExtractor, MorphVocab, NewsEmbedding, NewsNERTagger, Segmenter  # type: ignore

            self._segmenter = Segmenter()
            self._morph_vocab = MorphVocab()
            self._emb = NewsEmbedding()
            self._ner_tagger = NewsNERTagger(self._emb)
            self._addr_extractor = AddrExtractor(self._morph_vocab)
            self._addr_trigger = re.compile(
                r"(?:г\.|город|ул\.|улица|пр-т|проспект|д\.|дом|кв\.|квартира|обл\.|область|р-н|район|ш\.|шоссе|пер\.|переулок|корп\.|стр\.)",
                re.IGNORECASE,
            )
            self._ner_ready = True
            return True
        except Exception:
            self._ner_failed = True
            return False

    def anonymize_text(self, text: str, session: AnonymizationSession) -> str:
        if not text or not isinstance(text, str):
            return text

        result = text
        if self._ensure_ner() and len(result) > 4:
            try:
                from natasha import Doc, LOC, ORG, PER  # type: ignore

                raw_spans: list[tuple[int, int, str]] = []
                if self._addr_trigger.search(result):
                    for m in self._addr_extractor(result):
                        raw_spans.append((m.start, m.stop, "ADDRESS"))
                doc = Doc(result)
                doc.segment(self._segmenter)
                doc.tag_ner(self._ner_tagger)
                for span in doc.spans:
                    if span.type == PER:
                        raw_spans.append((span.start, span.stop, "PERSON"))
                    elif span.type == ORG:
                        raw_spans.append((span.start, span.stop, "ORG"))
                    elif span.type == LOC:
                        raw_spans.append((span.start, span.stop, "LOCATION"))
                raw_spans.sort(key=lambda x: (x[0], -(x[1] - x[0])))
                selected: list[tuple[int, int, str]] = []
                last_stop = -1
                for start, stop, label in raw_spans:
                    if start >= last_stop and (stop - start) > 2:
                        selected.append((start, stop, label))
                        last_stop = stop
                if selected:
                    parts = []
                    idx = 0
                    for start, stop, label in selected:
                        parts.append(result[idx:start])
                        parts.append(session.get_placeholder(label, result[start:stop]))
                        idx = stop
                    parts.append(result[idx:])
                    result = "".join(parts)
            except Exception:
                pass

        for label, pattern in self.patterns.items():
            def _repl(m: re.Match[str], lbl: str = label) -> str:
                val = m.group(0)
                if val.startswith("<") and val.endswith(">"):
                    return val
                return session.get_placeholder(lbl, val)

            result = pattern.sub(_repl, result)

        return result

    def _label_from_column_name(self, col_name: str) -> str:
        low = col_name.lower()
        for tokens, label in self.col_name_hints:
            if any(t in low for t in tokens):
                return label
        return ""

    def anonymize_query_result(self, payload: dict[str, Any], session: AnonymizationSession) -> dict[str, Any]:
        columns = payload.get("columns") or []
        col_pii: dict[str, str] = {}
        for col in columns:
            name = str(col.get("name", ""))
            pii = str(col.get("pii_category", "")) or self._label_from_column_name(name)
            if pii:
                col_pii[name] = pii

        rows = payload.get("rows") or []
        for row in rows:
            if not isinstance(row, dict):
                continue
            for col_name, val in list(row.items()):
                if val is None:
                    continue
                if isinstance(val, dict) and "ref" in val and "presentation" in val:
                    pii_cat = str(val.get("pii") or col_pii.get(col_name, ""))
                    if pii_cat:
                        pres = str(val.get("presentation", ""))
                        if pres:
                            tag = session.get_placeholder(
                                pii_cat,
                                pres,
                                raw_val={"ref": val["ref"], "type": val.get("type", "")},
                            )
                            val["presentation"] = tag
                            val["ref"] = tag
                elif isinstance(val, str):
                    if col_name.lower() in ("номер", "number", "код", "code"):
                        continue
                    pii_cat = col_pii.get(col_name, "")
                    if pii_cat and val.strip():
                        row[col_name] = session.get_placeholder(pii_cat, val)
                    else:
                        stripped = val.strip()
                        matched_tag = ""
                        if stripped:
                            for known_key, tag in session.text_to_tag.items():
                                _, known_val = known_key.split(":", 1)
                                if stripped == known_val:
                                    matched_tag = tag
                                    break
                        row[col_name] = matched_tag if matched_tag else self.anonymize_text(val, session)

        payload["anonymized"] = True
        return payload


_SESSION = AnonymizationSession()


def _is_anonymize_enabled(env: dict[str, str] | None = None) -> bool:
    src = env if env is not None else os.environ
    return (src.get("DATA_IB_ANONYMIZE") or "false").strip().lower() in ("1", "true", "yes", "on")


def _get_anonymizer(env: dict[str, str] | None = None) -> OneCAnonymizer:
    src = env if env is not None else os.environ
    use_ner = (src.get("DATA_IB_ANONYMIZE_NER") or "false").strip().lower() in ("1", "true", "yes", "on")
    if not hasattr(_get_anonymizer, "_inst") or _get_anonymizer._inst.use_ner != use_ner:
        _get_anonymizer._inst = OneCAnonymizer(use_ner=use_ner)
    return _get_anonymizer._inst


# ---------------------------------------------------------------------------
# HTTP-клиент к расширению 1С (hs/agydata)
# ---------------------------------------------------------------------------

class DataConnectorNotConfiguredError(Exception):
    def __init__(self, status: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _is_data_connector_enabled(env: dict[str, str] | None = None) -> bool:
    src = env if env is not None else os.environ
    raw = (src.get("DATA_1C_ENABLED") or "true").strip().lower()
    return raw not in {"0", "false", "no", "off", "disabled"}


def _data_fallback_json(status: str, message: str, env_path: Path | None = None) -> str:
    resolved_env_path = env_path if env_path is not None else _LOADED_ENV_PATH
    return json.dumps(
        {
            "ok": False,
            "status": status,
            "message": message,
            "env_path": str(resolved_env_path) if resolved_env_path else None,
            "fallback_hint": (
                "Модуль 1С:Данные (data_1c) опционален. Продолжайте анализ по локальной "
                "Markdown-базе метаданных (EDT_OUTPUT_DIR) без обращения к живой ИБ."
            ),
        },
        ensure_ascii=False,
        indent=2,
    )


def _safe_data_tool(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except DataConnectorNotConfiguredError as exc:
            return _data_fallback_json(exc.status, exc.message)
        except ValueError as exc:
            return _data_fallback_json("invalid_input", str(exc))
        except Exception as exc:
            return _data_fallback_json("unavailable", str(exc))

    return wrapper


def _get_http_config(workspace_root: str = "") -> tuple[str, dict[str, str], int]:
    env, _ = _resolve_env(workspace_root)
    raw_enabled = (env.get("DATA_1C_ENABLED") or "true").strip().lower()
    if raw_enabled in {"0", "false", "no", "off", "disabled"}:
        raise DataConnectorNotConfiguredError(
            "disabled",
            "Модуль 1С:Данные (data_1c) отключён (DATA_1C_ENABLED=false).",
        )
    base_url = (env.get("DATA_IB_URL") or "").strip().rstrip("/")
    if not base_url:
        raise DataConnectorNotConfiguredError(
            "not_configured",
            "Переменная DATA_IB_URL не задана в .env. "
            "Укажите URL опубликованного HTTP-сервиса, например: http://127.0.0.1:8080/MyBase/hs/agydata",
        )
    user = env.get("DATA_IB_USER", "").strip()
    password = env.get("DATA_IB_PASSWORD", "")
    timeout = int(env.get("DATA_IB_TIMEOUT", "30") or "30")

    headers = {"Accept": "application/json", "Content-Type": "application/json; charset=utf-8"}
    if user:
        token = base64.b64encode(f"{user}:{password}".encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {token}"

    return base_url, headers, timeout


def _call_1c(
    method: str,
    path: str,
    payload: dict[str, Any] | None = None,
    params: dict[str, str] | None = None,
    workspace_root: str = "",
) -> dict[str, Any]:
    base_url, headers, timeout = _get_http_config(workspace_root)
    url = f"{base_url}/{path.lstrip('/')}"
    if params:
        clean_params = {k: v for k, v in params.items() if v}
        if clean_params:
            url = f"{url}?{urllib.parse.urlencode(clean_params)}"

    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())

    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(body)
            msg = err_json.get("error", body)
        except Exception:
            msg = body
        raise RuntimeError(f"HTTP {e.code} от 1С ({path}): {msg}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"Не удалось подключиться к 1С ({url}): {e.reason}") from e


def _maybe_anonymize_result(
    data: dict[str, Any],
    workspace_root: str = "",
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    if env is None:
        env, _ = _resolve_env(workspace_root)
    if not _is_anonymize_enabled(env):
        return data
    anon = _get_anonymizer(env)
    if "rows" in data:
        anon.anonymize_query_result(data, _SESSION)
    if "header" in data and isinstance(data["header"], dict):
        anon.anonymize_query_result(data["header"], _SESSION)
    if "registers" in data and isinstance(data["registers"], dict):
        for reg_data in data["registers"].values():
            if isinstance(reg_data, dict):
                anon.anonymize_query_result(reg_data, _SESSION)
    if "events" in data and isinstance(data["events"], list):
        for ev in data["events"]:
            if isinstance(ev, dict):
                for key in ("user", "data_presentation", "comment"):
                    if isinstance(ev.get(key), str) and ev[key]:
                        if key == "user":
                            ev[key] = _SESSION.get_placeholder("PERSON", ev[key])
                        else:
                            ev[key] = anon.anonymize_text(ev[key], _SESSION)
    return data


# ---------------------------------------------------------------------------
# MCP-инструменты для Функционального архитектора и аудита
# ---------------------------------------------------------------------------

@mcp.tool()
def onec_data_status(workspace_root: str = "") -> str:
    """
    Проверяет состояние опционального модуля 1С:Данные (data_1c / hs/agydata) без падения в ошибку.
    """
    env, env_path = _resolve_env(workspace_root)
    raw_enabled = (env.get("DATA_1C_ENABLED") or "true").strip().lower()
    enabled = raw_enabled not in {"0", "false", "no", "off", "disabled"}
    base_url = (env.get("DATA_IB_URL") or "").strip().rstrip("/")
    if not enabled:
        return _data_fallback_json("disabled", "Модуль data_1c отключён (DATA_1C_ENABLED=false).", env_path=env_path)
    if not base_url:
        return _data_fallback_json("not_configured", "Переменная DATA_IB_URL не задана в .env.", env_path=env_path)
    try:
        ping = _call_1c("GET", "ping", workspace_root=workspace_root)
        return json.dumps(
            {
                "ok": True,
                "status": "active",
                "env_path": str(env_path) if env_path else None,
                "ping": ping,
            },
            ensure_ascii=False,
            indent=2,
        )
    except Exception as exc:
        return _data_fallback_json("unavailable", str(exc), env_path=env_path)


@mcp.tool()
@_safe_data_tool
def onec_data_info(include_options: bool = True, workspace_root: str = "") -> str:
    """
    Возвращает паспорт подключённой базы 1С: имя и версию конфигурации, активные расширения,
    подсистемы верхнего уровня и значения констант/настроек учёта (функциональных опций).
    Используй первым шагом, чтобы понять, какие механизмы реально включены в базе.
    """
    data = _call_1c("GET", "info", params={"options": "1" if include_options else "0"}, workspace_root=workspace_root)
    return json.dumps(data, ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_data_tool
def onec_data_metadata(object_name: str = "", object_type: str = "", filter_text: str = "", workspace_root: str = "") -> str:
    """
    Получает состав метаданных из живой базы 1С в runtime (включая объекты расширений).
    - Если задан object_name (например, 'Документ.РеализацияТоваровУслуг') — возвращает поля, ТЧ и значения перечисления.
    - Иначе возвращает список объектов с опциональной фильтрацией по object_type и filter_text.
    """
    data = _call_1c(
        "GET",
        "metadata",
        params={"object": object_name, "type": object_type, "filter": filter_text},
        workspace_root=workspace_root,
    )
    return json.dumps(data, ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_data_tool
def onec_data_query(
    table: str,
    fields: list[str] | None = None,
    filters: list[dict[str, Any]] | None = None,
    order: str = "",
    period: str = "",
    limit: int = 100,
    offset: int = 0,
    workspace_root: str = "",
) -> str:
    """
    Безопасное чтение одной таблицы 1С без написания языка запросов.
    - table: например 'Справочник.Контрагенты', 'Документ.РеализацияТоваровУслуг',
      'РегистрНакопления.ТоварыНаСкладах.Остатки'.
    - fields: список полей (пусто = все поля).
    - filters: список словарей {"field": "...", "comparison": "equal|notEqual|greater|greaterOrEqual|less|lessOrEqual|contains|notContains|inList|notInList|filled|notFilled", "value": ...}.
    - order: поле сортировки ('Дата' или '-Дата' по убыванию).
    - period: дата среза/остатков в формате YYYY-MM-DD или YYYY-MM-DDTHH:MM:SS.
    """
    resolved_filters = _SESSION.resolve_input_value(filters) if filters else []
    payload = {
        "table": table,
        "fields": fields or [],
        "filters": resolved_filters,
        "order": order,
        "period": period,
        "limit": limit,
        "offset": offset,
    }
    data = _call_1c("POST", "query", payload=payload, workspace_root=workspace_root)
    return json.dumps(_maybe_anonymize_result(data, workspace_root=workspace_root), ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_data_tool
def onec_data_execute_query(
    query: str,
    parameters: dict[str, Any] | None = None,
    limit: int = 100,
    offset: int = 0,
    workspace_root: str = "",
) -> str:
    """
    Выполняет аналитический запрос на языке запросов 1С (только чтение, ВЫБРАТЬ) с параметрами.
    Поддерживает соединения, группировки (СГРУППИРОВАТЬ ПО), агрегаты (СУММА, КОЛИЧЕСТВО) и виртуальные таблицы.
    Токены анонимизации (<ORG_1>, <PERSON_1>) в parameters автоматически подставляются обратно.
    """
    resolved_params = _SESSION.resolve_input_value(parameters) if parameters else {}
    payload = {
        "query": query,
        "parameters": resolved_params,
        "limit": limit,
        "offset": offset,
    }
    data = _call_1c("POST", "execute", payload=payload, workspace_root=workspace_root)
    return json.dumps(_maybe_anonymize_result(data, workspace_root=workspace_root), ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_data_tool
def onec_data_document_movements(
    object_name: str,
    number: str = "",
    uuid: str = "",
    limit: int = 200,
    workspace_root: str = "",
) -> str:
    """
    Аудит конкретного документа: возвращает шапку документа и все его движения по всем регистрам
    (накопления, сведений, бухгалтерии, расчета), где документ выступает регистратором.
    Помогает бухгалтерам и финансистам разобрать проводки и причины расхождений в отчетах.
    """
    payload = {
        "object": object_name,
        "number": number,
        "uuid": uuid,
        "limit": limit,
    }
    data = _call_1c("POST", "movements", payload=payload, workspace_root=workspace_root)
    return json.dumps(_maybe_anonymize_result(data, workspace_root=workspace_root), ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_data_tool
def onec_data_event_log(
    date_from: str = "",
    date_to: str = "",
    level: str = "",
    user: str = "",
    event: str = "",
    text: str = "",
    limit: int = 50,
    workspace_root: str = "",
) -> str:
    """
    Читает журнал регистрации 1С для аудита ошибок проведения, регламентных заданий и действий пользователей.
    level: 'Error' | 'Warning' | 'Info' | 'Note'. Даты в формате YYYY-MM-DD или YYYY-MM-DDTHH:MM:SS.
    """
    payload = {
        "date_from": date_from,
        "date_to": date_to,
        "level": level,
        "user": user,
        "event": event,
        "text": text,
        "limit": limit,
    }
    data = _call_1c("POST", "eventlog", payload=payload, workspace_root=workspace_root)
    return json.dumps(_maybe_anonymize_result(data, workspace_root=workspace_root), ensure_ascii=False, indent=2)


@mcp.tool()
@_safe_data_tool
def onec_data_sessions(workspace_root: str = "") -> str:
    """Возвращает список текущих активных сеансов в информационной базе 1С (если у пользователя есть права)."""
    data = _call_1c("GET", "sessions", workspace_root=workspace_root)
    return json.dumps(data, ensure_ascii=False, indent=2)


@mcp.tool()
def onec_data_reveal(text: str) -> str:
    """
    Расшифровывает токены анонимизации (<ORG_1>, <PERSON_1>, <INN_1> и т.д.) в итоговом тексте ответа
    для пользователя, если в проекте включена опция DATA_IB_ANONYMIZE=true.
    """
    return _SESSION.deanonymize_text(text)


if __name__ == "__main__":
    mcp.run()
