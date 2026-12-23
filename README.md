# 1C-AGY Tools

**1C-AGY Tools** (`fsdolab.1c-agy-tools`) — open-source расширение для **Visual Studio Code** и **Antigravity IDE** для полноценной разработки на **1С:Предприятии 8** (формат **1C:EDT**) под **Windows 11** и **Ubuntu 24.04+**.

> **100% `1C:EDT-first`, Zero-Java (`0% md-sparrow / JRE`), Zero-OneScript (`0% vrunner`) и Zero-.NET (`0% onec-debug-adapter`):** в версии **`v0.9.104`** интерфейс **`1C-AGY Studio UI`** (Проекты, Администрирование и Кластеры, Сравнение/объединение 2-way/3-way, Навигатор и Редактор объектов метаданных, Редактор управляемых форм `Form.form`, СКД, Конструктор запросов `QlDcs`, табличные документы `Template.mxlx`, права ролей + RLS, предопределённые, ER-диаграммы), **встроенный нативный TypeScript RDBG-отладчик**, инкрементальная загрузка в ИБ, тестирование Vanessa Automation (`direct`/`element`), синхронизация Хранилища 1С (`1C-REP`) / GitLab CI и AI-фабрика AGY работают **полностью нативно из коробки**.

[![Скачать .vsix](https://img.shields.io/badge/Download-.vsix%20(GitHub%20Releases)-2ea44f?style=for-the-badge)](https://github.com/fsdolab/1c-agy-tools/releases/latest)
[![Документация](https://img.shields.io/badge/Docs-1C--AGY%20Tools-0969da?style=for-the-badge)](docs/README.md)
[![Лицензия MIT](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)](LICENSE)
[![Статья на Инфостарт](https://infostart.ru/bitrix/templates/sandbox_empty/assets/tpl/abo/img/logo.svg)](https://infostart.ru/public/2869225/)

![Общий вид 1C-AGY Tools: Studio Навигатор метаданных и 4-колоночный редактор управляемой формы в тёмной теме VS Code](docs/images/hero-overview.png)

---

## Сквозная адаптация к светлой, тёмной и High Contrast темам VS Code

Весь интерфейс **1C-AGY Tools** (`v0.9.104`) — Проекты, Администрирование ИБ и Консоль кластеров, Сравнение/объединение, Навигатор метаданных, Редактор управляемых форм (включая превью «1С:Такси»), единый редактор свойств объектов и конфигурации, Редактор СКД, Конструктор запросов, Права ролей, Предопределённые элементы, табличный редактор `Template.mxlx`, AGY Control Center и остальные панели — **автоматически подстраивается под активную тему VS Code** на лету без ручных переключателей.

![Сквозная светлая тема VS Code Light+ в Навигаторе и Редакторе управляемой формы 1C-AGY Tools](docs/images/studio-light-theme.png)

---

## Почему нативно без Eclipse, Java/JRE, OneScript и .NET

| Задача | Классический стек | Как работает в **1C-AGY Tools (`v0.9.104`)** |
|---|---|---|
| **Парсинг и метаданные 1C:EDT** | Тяжёлая JVM (Eclipse EDT 4–10+ ГБ RAM или внешние Java-утилиты) | **100% нативный TypeScript-движок 1C:EDT** без Java / JRE и `0` внешних процессов: 3-уровневый индекс `.agt/metadata-index/v1/`, открытие формы `<15 мс`, живой бейдж `⚡ · Native EDT · Без JRE` |
| **Проекты и Сравнение (2/3-way)** | Разрозненные деревья и внешние утилиты слияния | **`ProjectsStudioViewProvider`** (`Все \| ★ Избранные \| CFE`, Схема Б `cfg/`+`cfe/<slug>/`, вложенность CFE и возврат к основной конфигурации, `⬇ GitLab`, безопасное удаление в корзину), мастер импорта **`InfobaseImportStudioPanel`** и **3-панельный редактор сравнения/объединения** (`workspaceProject`, `fileSystem`, `infobase`, `.cf/.cfe`, `gitRef`, пресет ERP/КА «Изменённые дважды») |
| **Администрирование ИБ и Кластеров** | Медленные вызовы `rac` по одному и устаревшие списки | **`IbasesStudioViewProvider`**, **`ClusterStudioSidebarView`**, 6-вкладочная **`ClusterStudioPanel`** (**Binding Drawer 2.0**, Slide-Over инспектор, фильтры по ИБ, авто-RAS) и движок **`FastRacTransport`** (`400 мс` TCP pre-flight, singleflight, SWR-кэш, автопереключение версии `8.5.1` ↔ `8.3.27`) |
| **Редактор форм `Form.form`** | Запуск тяжёлого 1C:EDT / Конфигуратора | Раскладка **`Studio`** (левый док-рейл, превью Такси, единый правый инспектор **`СВОЙСТВА`**, переключение в `edt-classic` в 1 клик), Drag & Drop, **Условное оформление**, **Динамический список**, **Командный интерфейс**, **CFE `AdoptedFormEditorPage`** |
| **СКД, Запросы и Макеты `MXLX`** | Только внутри EDT / Конфигуратора | **Нативный редактор СКД + `QlDcs`**, **10-вкладочный Конструктор запросов** с пакетами, `ИНДЕКСИРОВАТЬ ПО`, `ОБЪЕДИНИТЬ`, `ИТОГИ ПО` и **Studio-редактор `Template.mxlx`** (сетка `10×25`, формулы, Undo 30 шагов) |
| **Отладка BSL** | Внешний `.NET 8`-адаптер или скрипты-обёртки | **Встроенный нативный TypeScript RDBG-отладчик (`Zero-.NET`)**: HTTP Keep-Alive (`2–3 мс`), `5 мс` батчинг `evalExpr`, пагинация и inline-колонки 8.3.21+, `hitCondition`/logpoints 8.3.24+, склейка клиент-серверного стека, запуск `F5` без `launch.json`, быстрое автообновление `DEV_IB` по EDT-отпечатку (`<15 мс`) |
| **Загрузка в ИБ, CI и BDD** | Сторонние раннеры и ручные скрипты | Нативная **инкрементальная загрузка** по `git diff` через `1cv8` (автоповтор `-SessionTerminate force`, защита `*-STR`), **Vanessa Automation** (`direct` / `element *.sbsl`) + **1С:СППР**, 7-вкладочный Control Center (**`6. Хранилище и 1C-REP`**, **`7. GitLab и Runner`** с мульти-CFE) |

---

## Ключевые возможности и дизайн-система `1C-AGY Studio UI`

- **Настройки интерфейса (`1c-agy-tools.*`):**
  - `1c-agy-tools.ui.visualStyle`: `agy-studio` *(по умолчанию)* | `classic`
  - `1c-agy-tools.ui.accentTheme`: `teal-indigo` *(Изумрудно-бирюзовый / Техно-индиго, по умолчанию)* | `amber-1c` *(1С-Янтарный)*
  - `1c-agy-tools.formEditor.layoutPreset`: `studio` *(по умолчанию)* | `edt-classic` *(переключение в 1 клик прямо в шапке редактора)*
  - `1c-agy-tools.metadata.navigatorMode`: `studio` *(Webview-навигатор с чипами и подсистемами)* | `native` *(классическое дерево метаданных)*
  - `1c-agy-tools.queryBuilder.openMode`: `modal` *(по умолчанию в СКД и ДС)* | `tab` | `beside`

### 1. Проекты 1C:EDT, Администрирование и Сравнение/объединение
- **«1С: Проекты» (`ProjectsStudioViewProvider`):** единый плоский список решений (активный проект всегда сверху), 3 чипа (`Все | ★ Избранные | CFE`), Схема Б (`cfg/` + `cfe/<slug>/`) и Схема А, вложенные CFE с возвратом к основной конфигурации (`↩ Сделать активной основную конфигурацию`), кнопки **`+ Из ИБ`**, **`⬇ GitLab`**, **`+ Новый`**, **`⇄ Сравнить`** (1–3 цели), безопасное удаление в корзину ОС с fallback и панелью восстановления скрытых проектов.
- **«1С: Администрирование»:** боковые Studio-панели **`Информационные базы`** и **`Кластеры`**, 6-вкладочная **`Консоль кластеров 1С`** (`ClusterStudioPanel`) с **Binding Drawer 2.0**, Slide-Over инспектором, фильтрами по ИБ на вкладках «Сеансы» и «Соединения и блокировки» и транспортом **`FastRacTransport`**; мастер **`InfobaseImportStudioPanel`** (2 режима, пакетный `-AllExtensions`); команда **«Параметры запуска ИБ…»** для всех баз (включая `CommonInfoBases`) и автоповтор `1cv8` при расхождении версий клиента и сервера.
- **Сравнение и объединение 2-way / 3-way:** 5 типов источников (`workspaceProject`, `fileSystem`, `infobase`, `.cf`/`.cfe`, `gitRef`), 3-панельный редактор слияния в стиле Araxis Merge, пресет обновления ERP/КА с фильтром «Изменённые дважды» и выгрузкой отчётов.

Подробное руководство: **[Проекты, Администрирование и Сравнение](docs/USER_GUIDE_PROJECTS_ADMIN_COMPARE.md)**.

### 2. Единый `Studio` редактор свойств объекта МД и конфигурации (100% 1C:EDT)
- **Все 50 видов метаданных + `Configuration.mdo` (осн. и CFE) + внешние отчёты/обработки (`EPF`/`ERF` создаются прямо из дерева)** в едином редакторе с левой вертикальной навигацией по вкладкам EDT, поиском по свойствам, Undo/Redo, живой валидацией и динамической доступностью полей.
- **Прямая работа с составом (Master-Detail):** реквизиты, табличные части, измерения, ресурсы, значения перечислений, формы, команды, макеты (все 10 типов `TemplateType` с автогенерацией валидного каркаса), операции, каналы и стандартные реквизиты с конструктором `TypeDescription`, `LocalString` и фильтром **`Только изменённые (CFE)`**.

![Единый Studio редактор свойств документа и конфигурации в тёмной теме](docs/images/studio-object-editor-dark.png)

![Master-Detail редактор реквизитов и типов в Studio редакторе объектов (светлая тема)](docs/images/studio-object-editor-light.png)

### 3. Визуальный редактор управляемых форм `Form.form`
- **Studio-компоновка 4 колонок с авто-темой «1С:Такси»:** левый 52px док-рейл (**Элементы**, **Командный интерфейс**, **Реквизиты**, **Команды**, **Параметры**, **События**) и spring-loaded Drag & Drop, центр с превью Такси, строка навигации, статус-бар и правый инспектор **`СВОЙСТВА`** (`Все` / `Изменённые` / `События`).
- **Полный паритет с EDT:** 14 типов элементов, быстрый EDT-диалог создания обработчиков, **Условное оформление (`ConditionalAppearance.dcssca`)**, **Настройки динамического списка (`ListSettings.dcss`)**, **Командный интерфейс** и редактор заимствованных CFE-форм **`AdoptedFormEditorPage`**.

![Drag & Drop элементов и реквизитов в редакторе форм](docs/images/demo-form-drag-drop.gif)

Подробное руководство: **[Редактор форм `Form.form`](docs/form-editor.md)**.

### 4. Нативный редактор СКД, `Template.mxlx` и 10-вкладочный Конструктор запросов (`QlDcs`)
- **Нативный TypeScript-редактор СКД (`Template.dcs`):** наборы данных, связи, вычисляемые поля, ресурсы, параметры, варианты настроек и проверка выражений **без Java**.
- **Studio-редактор табличных макетов `Template.mxlx`:** сетка от `10×25` / `10×20`, панель инструментов форматирования, строка формулы, именованные области и 30-шаговый Undo.
- **Встроенный модальный и вкладочный Конструктор запросов:** работает в `.bsl` (`Ctrl+Alt+Q`, `CodeAction`, `CodeLens`), в Динамическом списке и внутри СКД с поддержкой `QlDcs`, пакетов, объединений, индексов и итогов, а также вложенной SDBL-подсветкой в `.bsl`.

![Нативный редактор СКД Template.dcs в стиле 1C-AGY Studio UI без Java](docs/images/dcs-editor.png)

![Конструктор запроса рядом с Module.bsl](docs/images/query-builder-bsl-main.png)

Подробное руководство с примерами BSL До/После: **[Конструктор запросов 1С](docs/query-builder.md)**.

### 5. Встроенный нативный отладчик RDBG, Тестирование Vanessa / СППР и AI-фабрика AGY
- **Встроенный TypeScript RDBG-отладчик (`Zero-.NET`):** работает через `vscode.DebugAdapterInlineImplementation` без внешнего процесса и `.NET 8`, поддерживает запуск `F5` без `.vscode/launch.json`, автоопределение Схемы Б, быстрое обновление `DEV_IB` по EDT-отпечатку (`<15 мс`, `updateDevIbBeforeLaunch`), автозавершение сессии при закрытии 1С, склейку клиент-серверного стека (`mergeClientServerCallStack`), табличный инспектор коллекций, `Ctrl+Alt+E`, замер производительности (**Строки + Процедуры**) и `.agt/debug-snapshot.json` — см. [1С: Отладка](docs/debug.md).
- **Инкрементальная загрузка в ИБ и автообновление:** загрузка по `git diff` через нативный `1cv8` с автоповтором `-SessionTerminate force` при блокировке фоновыми заданиями и жёсткой защитой сервисных баз (`*-STR`).
- **Тестирование Vanessa Automation `1.2.043.1` + `VanessaExt`** (`direct` и `element` на `*.sbsl`), **нативный `direct` YAxUnit** и 1С:СППР — см. [Тестирование](docs/testing.md).
- **7-вкладочный центр управления «1C: AGY Фабрика & Настройка»** (`1. EDT и .env`, `2. Парсер EDT`, `3. RAG pgvector`, `4. Тестирование`, `5. Плагин и MCP`, `6. Хранилище и 1C-REP` с таблицей мульти-CFE `SYNC_EXT_<SLUG>_REPO_URL`, `7. GitLab и Runner` с 1-клик разворотом и чеклистом Windows Runner), плагин `1c-agy-plugin` и опциональные MCP-серверы (`rag_1c`, `data_1c`, `techlog_ch`, MIT `runtime_1c`) с **graceful degradation** — см. [AI-фабрика AGY и MCP](docs/ai-mcp.md).

![Центр управления AGY и модульность](docs/images/agy-control-center-modules.png)

---

## Быстрый старт за 3 минуты

1. **Скачайте готовый `.vsix`** со страницы **[GitHub Releases](https://github.com/fsdolab/1c-agy-tools/releases/latest)** (или соберите из исходников: `npm ci && npm run compile && npx @vscode/vsce package`).
2. В **VS Code** или **Antigravity IDE** откройте расширения (`Ctrl+Shift+X`) → меню **`...`** → **Install from VSIX…** и выберите `1c-agy-tools-*.vsix`.
3. Откройте папку вашего проекта **1C:EDT** (`File → Open Folder…`) или импортируйте базу через **«1С: Проекты → + Из ИБ / ⬇ GitLab»**.
4. Панель **«1С: Метаданные»** сразу откроет **Studio-навигатор**, а отладка **`F5`** запустится через встроенный нативный RDBG-движок **без установки Java/JRE, OneScript и .NET 8**. Для настройки AI-фабрики, RAG и GitLab CI откройте иконку **`1C-AGY Tools`** на левой боковой панели → **«Открыть AGY Фабрику & Настройка»** (или `Ctrl+Shift+P` → `Welcome: Open Walkthrough…` → **`Начало работы с 1C-AGY Tools`**).
5. Опциональные модули (`rag_1c`, `data_1c`, `techlog_ch`, `repoSync`, `runtime_1c`) работают в режиме **`auto`**: без внешних БД и сервисов расширение работает автономно и без ошибок.

---

## Модульная архитектура

```mermaid
flowchart TB
    subgraph CORE["Open-Source ядро (1C-AGY Tools · 100% EDT-first · Zero-Java · Zero-.NET)"]
        EDT["Нативный TS-движок 1C:EDT: Studio Навигатор/Редактор объектов, Проекты/Сравнение 2-3 way, Кластеры FastRac, Form.form, СКД + QlDcs, Запросы, MXLX, ER"]
        DBG["Встроенный нативный TypeScript RDBG-отладчик и Тестирование (Vanessa direct/element, direct YAxUnit, СППР) без OneScript и .NET"]
        HUB["7-вкладочный Центр управления AGY и менеджер модулей (1c-agy-tools.modules.*)"]
        PLG["Плагин 1c-agy-plugin: агенты, скиллы v8std, парсер EDT, MCP-коннекторы"]
    end

    subgraph OPT["Опциональные сервисы (подключаются по .env / настройкам)"]
        RAG["PostgreSQL pgvector (MCP rag_1c)"]
        DATA["1С HTTP-сервис hs/agydata (MCP data_1c)"]
        TL["ClickHouse ТЖ 1С (MCP techlog_ch)"]
        SYNC["Хранилище 1С -> EDT -> GitLab CI (1C-REP)"]
    end

    HUB -. "auto / enabled / disabled" .-> RAG
    HUB -. "auto / enabled / disabled" .-> DATA
    HUB -. "auto / enabled / disabled" .-> TL
    HUB -. "auto / enabled / disabled" .-> SYNC
    PLG --> HUB
```

- Подробнее о модулях и переключении источника компонентов (`github` / корпоративный `gitlab`): [docs/modules-architecture.md](docs/modules-architecture.md) и [docs/components.md](docs/components.md).
- Обзор расширенных корпоративных **Pro-модулей** (`1C-KB Studio` + БЗ, стек мониторинга ТЖ `1C-TECHLOG-MONITORING`, серверный бот Системы взаимодействия, анонимайзер ПДн, `1C-AGY BSL Pro`): [docs/pro-modules.md](docs/pro-modules.md).
- Безопасность и работа с `.env` / `SecretStorage`: [SECURITY.md](SECURITY.md) и [docs/security-and-env.md](docs/security-and-env.md).

---

## Архитектура, независимость от доноров и лицензия

**1C-AGY Tools** распространяется как свободное программное обеспечение с открытым исходным кодом под лицензией **MIT** (все юридические уведомления бережно сохранены в файле [LICENSE](LICENSE)).

К релизу **`v0.9.104`** в проекте завершён **полный отказ от внешних донорских рантаймов и мостов** (`0%` `md-sparrow`, `0%` `vrunner` / `OneScript`, `0%` `onec-debug-adapter` / `.NET 8`), а доля собственного продакшн-кода команды **FSDO LAB** достигла:
- **`70.0%` кода AGY** в открытом продакшн-контуре `src/` (`131,977` строк AGY и `56,498` оставшихся строк унаследованного каркаса в `445` файлах);
- **`73.7%` кода AGY** в полном продакшн-контуре `src/` с учётом Pro-модулей (`158,543` из `215,041` LOC в `484` файлах);
- **`92.1%` кода AGY** в ресурсах `resources/` (`64,442` из `69,965` LOC);
- в ключевых подсистемах доля собственного кода составляет **100%** (`compare/`, `gitlab/`, `repoSync/`, `agy/`, `sppr/`), **97.1%** (`configuration/`), **96.0%** (`extensions/`), **91.5%** (`debug/`), **88.2%** (`ibases/`) и **87.3%** (`metadata/`).

Автоматизированное тестирование опирается на открытые проекты **[Vanessa Automation](https://github.com/Pr-Mex/vanessa-automation)** (`1.2.043.1`), **VanessaExt**, **[YAxUnit](https://github.com/bia-technologies/yaxunit)** и **Allure**, а ER-диаграммы используют **Cytoscape.js / ELK**.

---

## Совместимость и лицензия

- **ОС:** Windows 11, Ubuntu 24.04+ (headless-тесты автоматически используют `xvfb-run -a`).
- **Редакторы:** Visual Studio Code (`^1.107.0`), Antigravity IDE (`1.107.0+`).
- **Платформа 1С:** 8.3.24+ / 8.3.27+, 1C:EDT 2024–2026.
- **Лицензия:** **MIT** — см. [LICENSE](LICENSE).
