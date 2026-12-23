# AI-фабрика AGY и опциональные MCP-серверы

В состав **1C-AGY Tools** входит открытый плагин **`1c-agy-plugin`** для **Antigravity IDE** (и VS Code с расширением Antigravity), реализующий конвейер специализированных ИИ-агентов для разработки на 1С (формат 1C:EDT).

## 1. Конвейер агентов (Фабрика 1С)

1. **`@1c-functional-architect`** — анализ бизнес-требований и требований 1С:СППР, проверка типового решения, опциональный read-only аудит данных ИБ (`data_1c`).
2. **`@1c-technical-architect`** — проектирование изменений метаданных в 1C:EDT и расширений CFE, выдача ТЗ разработчикам.
3. **`@1c-senior-developer-core`** и **`@1c-senior-developer-ext`** — написание BSL-кода по стандартам `v8std` (прямая доработка объектов с префиксом `PROJECT_PREFIX` или CFE-перехваты `&ИзменениеИКонтроль`).
4. **`@1c-expert-tech`** — технический аудит блокировок, SQL-запросов, оффлайн-логов ТЖ и (опционально) онлайн-анализ ТЖ в ClickHouse (`techlog_ch`).
5. **`@1c-qa-automation`** — сценарии Vanessa Automation `1.2.043.1` + `VanessaExt` (Gherkin BDD) и модульные тесты с откатом транзакций.

## 2. Установка плагина в 1 клик

1. Откройте **«1C: AGY Фабрика & Настройка»** → вкладка **«5. Плагин и MCP»**.
2. При необходимости укажите путь к внешнему/Pro каталогу плагина в `1c-agy-tools.modules.agyPlugin.path` (по умолчанию используется встроенный `resources/agy-plugin`).
3. Нажмите **«Установить / обновить `1c-agy-plugin` в 1 клик»**.

Плагин установится в `~/.gemini/config/plugins/1c-agy-plugin`. В `mcp_config.json` регистрируются **только активные** согласно настройкам `1c-agy-tools.modules.*` и `.env` серверы, а выбор нужного проекта при одновременной работе с несколькими проектами передаётся через параметр `workspace_root` и указатель активного проекта `~/.1c-agy-tools/active-project-env.json` без записи секретов.

## 3. Опциональные MCP-серверы

| MCP-сервер | Настройка модуля | Обязательные переменные `.env` | Поведение без настройки |
|---|---|---|---|
| `rag_1c` (`mcp_pgvector_server.py`) | `1c-agy-tools.modules.rag.enabled` | `PGHOST`, `PGPASSWORD` | В режиме `auto` не регистрируется; при вызове возвращает статус `not_configured`, агенты работают по локальным метаданным `EDT_OUTPUT_DIR`. |
| `data_1c` (`mcp_1c_data_server.py`) | `1c-agy-tools.modules.dataConnector.enabled` | `DATA_IB_URL` | В режиме `auto` не регистрируется; при вызове возвращает `not_configured`, архитектор проектирует по метаданным EDT. |
| `techlog_ch` (`mcp_techlog_ch_server.py`) | `1c-agy-tools.modules.techlogCh.enabled` | `TECHLOG_CH_URL` | В режиме `auto` не регистрируется; агент `@1c-expert-tech` работает в оффлайн-режиме (BSL/SQL и `.log`/`.zip`). |
| `runtime_1c` (`mcp_1c_runtime_server.py`) | `1c-agy-tools.modules.runtime.enabled` | `DEV_IB_CONNECTION`, `ONEC_BIN_PATH` или `EDT_CLI_PATH` | В режиме `auto` не регистрируется; разработчики и QA проверяют код статически и используют CLI по скиллу `1c-cli-build-deploy`. |

### Инструменты и защита `runtime_1c`

MCP-сервер `runtime_1c` предоставляет 9 инструментов для замкнутого цикла разработки и верификации нативно на `1cv8c` / `1cv8` / `1cedtcli`:

| Инструмент | Назначение |
|---|---|
| `runtime_1c_status` | Диагностика доступных бинарников 1С/EDT, `.env`, активных блокировок и `ConfigGenerationID`. |
| `runtime_1c_check_connection` | Проверка подключения к ИБ и чтение `/GetConfigGenerationID` без модификации данных. |
| `runtime_1c_validate_edt` | Валидация проекта 1C:EDT через `1cedtcli validate` (`RUNTIME_1C_EDT_PERSISTENT`) с разбором `.tsv`. |
| `runtime_1c_check_syntax` | Синтаксический контроль `/CheckConfig` с белым списком флагов 8.3.27. |
| `runtime_1c_load_changes` | Частичная загрузка XML (`-partial -listFile -Format Hierarchical`) и отдельный шаг `/UpdateDBCfg -Dynamic-`. |
| `runtime_1c_run_yaxunit` | Прямой запуск тестов YAxUnit через `1cv8c` / `xvfb-run -a` с JUnit XML отчётом. |
| `runtime_1c_run_vanessa` | Прямой запуск BDD-сценариев Vanessa Automation + VanessaExt через `1cv8c` и `VAParams.json`. |
| `runtime_1c_build_artifact` | Сборка `.cf` / `.cfe` во временной изолированной файловой ИБ и публикация с SHA-256. |
| `runtime_1c_read_debug_snapshot` | Чтение актуального снимка отладки из `.agt/debug-snapshot.json`. |

Межпроцессная координация с IDE выполняется через эксклюзивные блокировки `.agt/locks/ib-<key>.lock.json`. Доступ к базам ограничен правилами `*-STR`, `SYNC_IB_CONNECTION`, `PROTECTED_IB_PATTERNS` и опциональным белым списком `RUNTIME_1C_ALLOWED_DBS`.

## 4. Подключение собственной базы знаний RAG (опционально)

Исходный открытый репозиторий **не содержит** преднаполненной документации 1С:ИТС. Вы можете:
- самостоятельно наполнить локальную базу знаний вашими Markdown-документами (`KB_1C_ROOT`) через вкладку **«3. RAG pgvector»** (Docker `pg-rag-18` → инициализация `init_rag_1c_db.sql` → `load_knowledge_base_pgvector.py`);
- либо подключить корпоративные инструменты сборки и обновления БЗ из [Pro-модулей](pro-modules.md).
