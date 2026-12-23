# Модульная архитектура 1C-AGY Tools

**1C-AGY Tools (`v0.9.104`)** спроектирован по принципу **Open-Core + опциональные модули с отказоустойчивостью (graceful degradation)**. Расширение полноценно работает сразу после установки без развёртывания Docker, PostgreSQL, ClickHouse или корпоративного GitLab — на 100% нативном TypeScript-движке EDT и встроенном нативном TypeScript RDBG-отладчике (`Zero-.NET`, `Zero-Java` для 1C:EDT).

---

## 1. Режимы опциональных модулей (`1c-agy-tools.modules.*`)

В настройках расширения (`Ctrl+,` → `@ext:fsdolab.1c-agy-tools`) и в 7-вкладочной панели **«1C: AGY Фабрика & Настройка»** для каждого внешнего модуля предусмотрены три режима:

| Режим | Поведение |
|---|---|
| `auto` *(по умолчанию)* | Модуль активируется **только если** в `.env` заполнены его обязательные параметры подключения. Если параметры не заданы — соответствующий MCP-сервер не регистрируется в `mcp_config.json`, фоновые проверки (например, Docker) не мешают работе, а агенты работают в автономном режиме без ошибок. |
| `enabled` | Модуль включён принудительно. При установке плагина MCP-сервер регистрируется; если сервер или `.env` временно недоступны, инструменты MCP возвращают структурированный статус `not_configured` / `unavailable` вместо исключения. |
| `disabled` | Модуль полностью отключён: MCP-сервер удаляется из `mcp_config.json`, команды панели выводят информационное предупреждение, Docker не опрашивается. |

### Список модульных настроек

| Настройка | Переменные `.env` для `auto` | Назначение |
|---|---|---|
| `1c-agy-tools.modules.rag.enabled` | `PGHOST` + `PGPASSWORD` | Локальная база знаний 1С в PostgreSQL `pgvector` (`MCP rag_1c`) |
| `1c-agy-tools.modules.dataConnector.enabled` | `DATA_IB_URL` | Read-Only чтение данных опубликованной ИБ 1С (`MCP data_1c` / `hs/agydata`) |
| `1c-agy-tools.modules.techlogCh.enabled` | `TECHLOG_CH_URL` | Централизованный анализ ТЖ 1С в ClickHouse (`MCP techlog_ch`) |
| `1c-agy-tools.modules.repoSync.enabled` | `SYNC_IB_CONNECTION` + `SYNC_REPO_*_URL` | Синхронизация Хранилища 1С → 1C:EDT → GitLab CI (`1C-REP`) |
| `1c-agy-tools.modules.runtime.enabled` | `DEV_IB_CONNECTION` / `ONEC_BIN_PATH` / `EDT_CLI_PATH` | Исполнение 1С/EDT: валидация, инкрементальная загрузка XML, `/CheckConfig`, тесты YAxUnit/Vanessa, сборка `.cf/.cfe`, снимок отладки (`MCP runtime_1c`) |
| `1c-agy-tools.modules.agyPlugin.path` | — | Опциональный путь к внешнему/Pro каталогу плагина `1c-agy-plugin` (переопределяет встроенный) |
| `1c-agy-tools.sppr.enabled` | `SPPR_EXCHANGE_DIR` | Интеграция с 1С:СППР (`.feature`, `SPPR_Requirements.md`, `spprreport`) |

---

## 2. Graceful Degradation в MCP-серверах и агентах

Каждый Python MCP-сервер из `1c-agy-plugin` защищён на трёх уровнях:

1. **Условная регистрация:** `installBundledAgyPlugin` прописывает в `~/.gemini/config/plugins/1c-agy-plugin/mcp_config.json` только активные серверы и передаёт им флаги `RAG_1C_ENABLED`, `DATA_1C_ENABLED`, `TECHLOG_CH_ENABLED`, `RUNTIME_1C_ENABLED` (с изоляцией `.env` по `workspace_root` и указателю `~/.1c-agy-tools/active-project-env.json`).
2. **Безопасный старт без тяжёлых зависимостей:** `mcp_pgvector_server.py` импортирует `psycopg2` лениво, а `mcp_1c_runtime_server.py` опирается на стандартную библиотеку Python и лениво изолирует отсутствие пакета `mcp`, поэтому серверы не падают на старте.
3. **Структурированные ответы вместо traceback:** при отсутствии настроек или недоступности сервера инструменты возвращают JSON со статусом `not_configured` / `disabled` / `unavailable` и `fallback_hint`. Агенты фабрики (`rules/AGENTS.md`) распознают этот статус и продолжают работу по локальной Markdown-базе метаданных (`EDT_OUTPUT_DIR`) и исходникам проекта.

---

## 3. Источники загрузки внешних компонентов (`GitHub` / `GitLab`)

Внешние инструменты тестирования и отчётности (`Vanessa Automation`, `VanessaExt`, `Allure`, `YAxUnit`) поддерживают переключение источника:

- **`1c-agy-tools.components.source = "github"`** *(по умолчанию)* — загрузка из публичных GitHub Releases. Работает «из коробки» на любой машине с выходом в интернет.
- **`1c-agy-tools.components.source = "gitlab"`** — загрузка из вашего корпоративного GitLab (Releases API v4) для закрытых контуров. Необходимо задать `1c-agy-tools.components.gitlabBaseUrl` (например, `https://gitlab.example.com`) или переменную окружения `AGY_GITLAB_BASE_URL` (и опционально `AGY_GITLAB_TOKEN` для приватных проектов).
- Если выбран `gitlab`, но URL сервера не указан, расширение безопасно откатывается на `github`.
- Для полностью офлайн-среды можно указать локальные пути через `1c-agy-tools.components.path.*` и отключить `1c-agy-tools.components.autoload.*`.
