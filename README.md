# 1C-AGY Tools

**1C-AGY Tools** (`fsdolab.1c-agy-tools`) — open-source расширение для **Visual Studio Code** и **Antigravity IDE** для разработки на **1С:Предприятии** (формат **1C:EDT** и Конфигуратора) под **Windows 11** и **Ubuntu 24.04+**.

Расширение объединяет:
- **Редактор метаданных 1C:EDT:** дерево объектов, визуальный редактор управляемых форм (`Form.form`), палитра свойств, 6-вкладочный **Конструктор запросов 1С** (для `DynamicList` и `.bsl`-модулей), редактор СКД (`.dcs`) и интерактивные **ER-диаграммы**.
- **Отладку BSL-кода** через RDBG HTTP (`onec-debug-adapter`) с замером производительности.
- **Тестирование без обязательного OneScript:** Vanessa Automation `1.2.043.1` + `VanessaExt` (режимы `direct` и `element`), YAxUnit, xUnit, интеграция с **1С:СППР** (`spprreport`).
- **Автоматизацию на 1С:Элемент Скрипт (`*.sbsl`)** и опциональную синхронизацию **Хранилище 1С → 1C:EDT → Git (`1C-REP`)**.
- **Экосистему ИИ-агентов AGY (`1c-agy-plugin`):** фабрику агентов 1С (архитекторы, разработчики, ЭТВ, QA), скиллы стандартов `v8std` и опциональные MCP-серверы (`rag_1c`, `data_1c`, `techlog_ch`) с полной отказоустойчивостью (**graceful degradation**).

> **Документация:** полные руководства по установке, настройке, модульной архитектуре и функциям находятся в [docs/README.md](docs/README.md).
> **Коммерческие / Pro-модули:** обзор расширенных корпоративных модулей экосистемы (`1C-KB Studio` + БЗ, стек мониторинга ТЖ `1C-TECHLOG-MONITORING`, серверный бот, анонимайзер ПДн) — в [docs/pro-modules.md](docs/pro-modules.md).

---

## Быстрый старт

1. Установите расширение `1c-agy-tools` из `.vsix` (**Extensions → `...` → Install from VSIX…**) или соберите из исходников (`npm ci && npm run compile`).
2. Откройте папку вашего проекта 1C:EDT (`File → Open Folder…`).
3. Откройте панель **`1C-AGY Tools`** на боковой панели **Activity Bar** → **«Открыть AGY Фабрику & Настройка»** (или `Ctrl+Shift+P` → `Welcome: Open Walkthrough…` → **`Начало работы с 1C-AGY Tools`**).
4. Настройте пути исходников в `.env` (вкладка **«1. EDT и .env»**) и запустите **Парсер EDT → Markdown** (вкладка **«2. Парсер EDT»**).
5. **Опциональные модули** (`rag_1c`, `data_1c`, `techlog_ch`, `repoSync`) работают в режиме **`auto`** по умолчанию: если вы не используете PostgreSQL pgvector, ClickHouse или HTTP-сервис 1С, расширение и агенты работают стабильно без них и без ошибок.

---

## Модульная архитектура

```mermaid
flowchart TB
    subgraph CORE["Open-Source ядро (1C-AGY Tools)"]
        EDT["1C:EDT: Метаданные, Form.form, DCS, Конструктор запросов, ER"]
        DBG["Отладка BSL (RDBG) и Тестирование (Vanessa direct/element, YAxUnit, СППР)"]
        HUB["Центр управления AGY и менеджер модулей (1c-agy-tools.modules.*)"]
        PLG["Плагин 1c-agy-plugin: агенты, скиллы v8std, парсер EDT, MCP-коннекторы"]
    end

    subgraph OPT["Опциональные сервисы (подключаются по .env / настройкам)"]
        RAG["PostgreSQL pgvector (MCP rag_1c)"]
        DATA["1С HTTP-сервис hs/agydata (MCP data_1c)"]
        TL["ClickHouse ТЖ 1С (MCP techlog_ch)"]
        SYNC["Хранилище 1С -> EDT -> Git (1C-REP)"]
    end

    HUB -. "auto / enabled / disabled" .-> RAG
    HUB -. "auto / enabled / disabled" .-> DATA
    HUB -. "auto / enabled / disabled" .-> TL
    HUB -. "auto / enabled / disabled" .-> SYNC
    PLG --> HUB
```

Подробнее о настройке режимов модулей (`auto` / `enabled` / `disabled`) и переключении источника внешних компонентов (`github` / корпоративный `gitlab`) см. [docs/modules-architecture.md](docs/modules-architecture.md).

---

## Безопасность

- Все локальные секреты проекта (`.env`, пароли, API-токены) исключены из Git и упаковки `.vsix`.
- Пароли Хранилища 1С, ИБ синхронизации и токены GitLab/GitHub хранятся в системном зашифрованном **VS Code `SecretStorage`**.
- См. также [SECURITY.md](SECURITY.md) и [docs/security-and-env.md](docs/security-and-env.md).

---

## Совместимость

- **ОС:** Windows 11, Ubuntu 24.04+ (headless-тесты автоматически используют `xvfb-run -a`).
- **Редакторы:** Visual Studio Code (`^1.125.0`), Antigravity IDE.
- **Платформа 1С:** 8.3.24+ / 8.3.27+, 1C:EDT 2024–2026.

---

## Лицензия и благодарности

Распространяется по лицензии **MIT** — см. [LICENSE](LICENSE).
Базовая архитектура расширения развивается на основе open-source наработок [vscode-1c-platform-tools](https://github.com/yellow-hammer/vscode-1c-platform-tools) (MIT).
