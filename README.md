# 1C-AGY Tools

**1C-AGY Tools** (`fsdolab.1c-agy-tools`) — open-source расширение для **Visual Studio Code** и **Antigravity IDE** для полноценной разработки на **1С:Предприятии 8** (формат **1C:EDT** и Конфигуратора) под **Windows 11** и **Ubuntu 24.04+**.

> **Полностью без OneScript и `vrunner`:** визуальный редактор управляемых форм `Form.form`, палитра свойств как в 1C:EDT, 6-вкладочный Конструктор запросов в `.bsl`, редактор СКД, ER-диаграммы, отладка BSL по RDBG HTTP, тестирование Vanessa Automation (`direct`/`element`), синхронизация Хранилища 1С (`1C-REP`) и AI-фабрика AGY работают **нативно из коробки**.

[![Скачать .vsix](https://img.shields.io/badge/Download-.vsix%20(GitHub%20Releases)-2ea44f?style=for-the-badge)](https://github.com/fsdolab/1c-agy-tools/releases/latest)
[![Документация](https://img.shields.io/badge/Docs-1C--AGY%20Tools-0969da?style=for-the-badge)](docs/README.md)
[![Лицензия MIT](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)](LICENSE)
[![Статья на Инфостарт](https://infostart.ru/bitrix/templates/sandbox_empty/assets/tpl/abo/img/logo.svg)](https://infostart.ru/public/2869225/)

![Общий вид 1C-AGY Tools: дерево метаданных 1C:EDT, редактор управляемой формы и палитра свойств](docs/images/hero-overview.png)

---

## Почему без OneScript и `vrunner`

| Задача | Классический стек с OneScript | Как работает в **1C-AGY Tools** |
|---|---|---|
| **Отладка BSL** | OneScript + `vrunner` + `env.json` | Нативный **RDBG HTTP** (`onec-debug-adapter`), `.vscode/launch.json` и `.env` (`DEV_IB_*`), замер производительности |
| **Редактор форм и свойства** | Запуск тяжёлого 1C:EDT / Конфигуратора | Встроенный визуальный редактор **`Form.form`** (тема 1С:Такси, **Drag & Drop**, 14 типов элементов) + **Палитра свойств как в EDT** |
| **Конструктор запросов** | Только внутри EDT / Конфигуратора | **6-вкладочный Конструктор запросов** прямо в `.bsl` (`Ctrl+Alt+Q`, `CodeLens`) и в 4-вкладочном `Динамическом списке` |
| **Тестирование BDD** | `oscript` + `opm` + `vanessa-runner` | Нативный режим **`direct`** (`Vanessa Automation 1.2.043.1` + `VanessaExt`) или **1С:Элемент Скрипт (`*.sbsl`)** + обмен с **1С:СППР** |
| **Синхронизация Хранилища 1С** | Цепочка скриптов OneScript / `gitsync` | Нативные `1cv8` + `1cedtcli` (включая GitLab CI `1C-REP` и команду `1C-AGY-DEV` с контролем хэшей) |

*(Опциональная совместимость со сторонними legacy-проектами OneScript сохранена и не требуется для работы с 1C:EDT.)*

---

## Ключевые возможности

### 1. Визуальный редактор форм `Form.form` и Палитра свойств как в 1C:EDT
- **Светлая тема «1С:Такси» и Тёмная тема VS Code** с чёткими SVG-иконками стандартных кнопок.
- **Drag & Drop:** перестановка элементов, перенос между группами, перетаскивание реквизитов и табличных частей из дерева «Реквизиты» в «Элементы» с автосозданием поля/таблицы и диалогом **«Добавление колонок таблицы»**.
- **14 типов элементов EDT**, модальный диалог **«Редактирование типа данных»** (составные типы, квалификаторы `Строка`/`Число`/`Дата`, 33-типовой стоп-лист «Проверка заполнения», `СписокЗначений`), выбор `Путь к данным` (`...`), права по ролям и функциональные опции.
- **4-вкладочный «Динамический список» (`DynamicListExtInfo`):** `Запрос`, `Вычисляемые поля`, `Параметры`, `Настройки`, необязательность основной таблицы (произвольный запрос + `Поля ключа`), диагностика и авто-ремонт XML.
- **Сворачиваемая Палитра свойств** (`Основные`, `Использование`, `Расположение`, `Оформление`, `Данные`, `События`, `Объект`), поиск, режим `А-Я`, полный русский перевод свойств 1C:EDT, переход и генерация обработчиков в `Module.bsl`, точечная запись XML с чистым Git diff.

![Drag & Drop элементов и реквизитов в редакторе форм](docs/images/demo-form-drag-drop.gif)

![Переключение темы 1С:Такси и редактирование свойств в палитре EDT](docs/images/demo-taxi-theme-properties.gif)

Подробное руководство: **[Редактор форм и Палитра свойств](docs/form-editor.md)**.

### 2. 6-вкладочный Конструктор запросов 1С в `.bsl` и Динамическом списке
- **4 способа запуска:** `Ctrl+Alt+Q` / `Cmd+Alt+Q`, контекстное меню `.bsl`, `CodeAction` на строках с `ВЫБРАТЬ`/`SELECT`, `CodeLens` **«Открыть в конструкторе запроса»** над блоком `//{{КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА`, а также прямо внутри `Динамического списка`.
- **6 вкладок:** `Таблицы и поля` (3 панели с ленивой загрузкой полей, ТЧ и виртуальных таблиц регистров + параметры ВТ), `Связи`, `Группировка`, `Условия`, `Дополнительно` (`РАЗЛИЧНЫЕ`, `РАЗРЕШЕННЫЕ`, `ПЕРВЫЕ N`), `Порядок` и двусторонний предпросмотр `Запрос`.
- **Обработка результата:** автоматическая генерация `Запрос.УстановитьПараметр(...)`, обхода `Выборка` (включая `ИТОГИ ПО`) или выгрузки в `ТаблицаЗначений` с возможностью повторного открытия в конструкторе.

![Конструктор запроса рядом с Module.bsl](docs/images/query-builder-bsl-main.png)

![Демонстрация работы Конструктора запросов в BSL](docs/images/demo-query-builder-bsl.gif)

Подробное руководство с примерами BSL До/После: **[Конструктор запросов 1С](docs/query-builder.md)**.

### 3. Метаданные 1C:EDT, расширения CFE, диагностика, СКД и ER-диаграммы
- Универсальное создание **всех типов объектов 1C:EDT** (регистры, общие формы/макеты, боты с `Module.bsl`, HTTP-сервисы с методами `GET`/`POST`, автозаполнение по умолчанию и `namePrefix`).
- Создание расширений CFE в `cfe/<БазовыйПроект>.<Имя>` с **авторегистрацией в `.metadata` рабочей области 1C:EDT** (`1cedtcli`).
- Локальная диагностика незаимствованных ссылок CFE в `.mdo`, синтаксиса запросов и аннотаций в `.bsl`, валидатор выражений СКД.
- Визуальный **редактор СКД (`.dcs`)** и интерактивные **ER-диаграммы** с экспортом в Draw.io / SVG / PNG.

Подробные руководства: **[Метаданные, расширения и СКД](docs/metadata.md)** и **[ER-диаграммы](docs/er-diagrams.md)**.

### 4. Отладка BSL, Тестирование Vanessa / СППР и Модульная AI-фабрика AGY
- **Отладка по RDBG HTTP** (`onec-debug-adapter`) и замер производительности без OneScript — см. [1С: Отладка](docs/debug.md).
- **Тестирование Vanessa Automation `1.2.043.1` + `VanessaExt`** (`direct` и `element` на `*.sbsl`), YAxUnit и 1С:СППР — см. [Тестирование](docs/testing.md).
- **Встроенный плагин `1c-agy-plugin`** (6 ролей агентов, стандарты `v8std`, парсер EDT → Markdown) и опциональные MCP-серверы (`rag_1c`, `data_1c`, `techlog_ch`) с режимами `auto` / `enabled` / `disabled` и полной отказоустойчивостью (**graceful degradation**) — см. [AI-фабрика AGY и MCP](docs/ai-mcp.md).

![Центр управления AGY и модульность](docs/images/agy-control-center-modules.png)

---

## Быстрый старт за 3 минуты

1. **Скачайте готовый `.vsix`** со страницы **[GitHub Releases](https://github.com/fsdolab/1c-agy-tools/releases/latest)** (или соберите из исходников: `npm ci && npm run compile && npx @vscode/vsce package`).
2. В **VS Code** или **Antigravity IDE** откройте расширения (`Ctrl+Shift+X`) → меню **`...`** → **Install from VSIX…** и выберите `1c-agy-tools-*.vsix`.
3. Откройте папку вашего проекта **1C:EDT** (`File → Open Folder…`).
4. Нажмите иконку **`1C-AGY Tools`** на левой боковой панели (**Activity Bar**) → **«Открыть AGY Фабрику & Настройка»** (или `Ctrl+Shift+P` → `Welcome: Open Walkthrough…` → **`Начало работы с 1C-AGY Tools`**).
5. Опциональные модули (`rag_1c`, `data_1c`, `techlog_ch`, `repoSync`) работают в режиме **`auto`**: если вы не используете PostgreSQL pgvector, ClickHouse или HTTP-сервис 1С, расширение и агенты работают стабильно без них и без ошибок.

---

## Модульная архитектура

```mermaid
flowchart TB
    subgraph CORE["Open-Source ядро (1C-AGY Tools)"]
        EDT["1C:EDT: Метаданные, Form.form + Drag&Drop, Палитра свойств, Конструктор запросов, СКД, ER"]
        DBG["Нативная отладка RDBG и Тестирование (Vanessa direct/element, YAxUnit, СППР) без OneScript"]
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

- Подробнее о модулях и переключении источника компонентов (`github` / корпоративный `gitlab`): [docs/modules-architecture.md](docs/modules-architecture.md) и [docs/components.md](docs/components.md).
- Обзор расширенных корпоративных **Pro-модулей** (`1C-KB Studio` + БЗ, стек мониторинга ТЖ `1C-TECHLOG-MONITORING`, серверный бот Системы взаимодействия, анонимайзер ПДн): [docs/pro-modules.md](docs/pro-modules.md).
- Безопасность и работа с `.env` / `SecretStorage`: [SECURITY.md](SECURITY.md) и [docs/security-and-env.md](docs/security-and-env.md).

---

[![Статья на Инфостарт](https://infostart.ru/bitrix/templates/sandbox_empty/assets/tpl/abo/img/logo.svg)](https://infostart.ru/public/2869225/)

---

## Совместимость и лицензия

- **ОС:** Windows 11, Ubuntu 24.04+ (headless-тесты автоматически используют `xvfb-run -a`).
- **Редакторы:** Visual Studio Code (`^1.125.0`), Antigravity IDE.
- **Платформа 1С:** 8.3.24+ / 8.3.27+, 1C:EDT 2024–2026.
- **Лицензия:** **MIT** — см. [LICENSE](LICENSE).
