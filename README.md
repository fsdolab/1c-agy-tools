# 1C-AGY Tools

**1C-AGY Tools** (`fsdolab.1c-agy-tools`) — open-source расширение для **Visual Studio Code** и **Antigravity IDE** для полноценной разработки на **1С:Предприятии 8** (формат **1C:EDT**) под **Windows 11** и **Ubuntu 24.04+**.

> **100% `1C:EDT-first`, Zero-Java (`0% md-sparrow / JRE`) и Zero-OneScript (`0% vrunner`):** новый интерфейс **`1C-AGY Studio UI`** со сквозной поддержкой светлой, тёмной и High Contrast тем VS Code, Studio-навигатор метаданных с цветными SVG-иконками и чипами категорий, единый **Studio-редактор свойств объектов метаданных и конфигурации**, визуальный редактор управляемых форм `Form.form` (Условное оформление, Динамический список, Командный интерфейс, CFE `AdoptedFormEditorPage`), 10-вкладочный Конструктор запросов (`QlDcs`), нативный редактор СКД, табличных документов `Template.mxlx`, прав ролей + RLS и предопределённых, ER-диаграммы, отладка BSL по RDBG HTTP, инкрементальная загрузка в ИБ, тестирование Vanessa Automation (`direct`/`element`), синхронизация Хранилища 1С (`1C-REP`) и AI-фабрика AGY работают **полностью нативно из коробки**.

[![Скачать .vsix](https://img.shields.io/badge/Download-.vsix%20(GitHub%20Releases)-2ea44f?style=for-the-badge)](https://github.com/fsdolab/1c-agy-tools/releases/latest)
[![Документация](https://img.shields.io/badge/Docs-1C--AGY%20Tools-0969da?style=for-the-badge)](docs/README.md)
[![Лицензия MIT](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)](LICENSE)
[![Статья на Инфостарт](https://infostart.ru/bitrix/templates/sandbox_empty/assets/tpl/abo/img/logo.svg)](https://infostart.ru/public/2869225/)

![Общий вид 1C-AGY Tools v0.9.74: Studio Навигатор метаданных и 4-колоночный редактор управляемой формы в тёмной теме VS Code](docs/images/hero-overview.png)

---

## Сквозная адаптация к светлой, тёмной и High Contrast темам VS Code

Весь интерфейс **1C-AGY Tools** (`v0.9.74`) — Навигатор метаданных, Редактор управляемых форм (включая превью «1С:Такси»), единый редактор свойств объектов и конфигурации, Редактор СКД, Конструктор запросов, Права ролей, Предопределённые элементы, AGY Control Center и остальные панели — **автоматически подстраивается под активную тему VS Code** на лету, без ручных переключателей и без конфликтующих вторых панелей свойств.

![Сквозная светлая тема VS Code Light+ в Навигаторе и Редакторе управляемой формы 1C-AGY Tools](docs/images/studio-light-theme.png)

---

## Почему нативно без Eclipse, Java/JRE и OneScript

| Задача | Классический стек (Eclipse EDT / Java / OneScript) | Как работает в **1C-AGY Tools (`v0.9.74`)** |
|---|---|---|
| **Парсинг и метаданные 1C:EDT** | Тяжёлая JVM (Eclipse EDT 4–10+ ГБ RAM или внешние Java-утилиты `md-sparrow` / JRE) | **100% нативный TypeScript-движок 1C:EDT** без Java / JRE и `0` внешних процессов: открытие формы `<15 мс`, дерево + свойства + ER-граф `<200 мс`, живой бейдж `⚡ · Native EDT · Без JRE` |
| **Навигатор метаданных и свойства** | Серое дерево и дублирующие окна палитр свойств | **`1C-AGY Studio` Навигатор** + **единая `Studio`-панель свойств объекта МД / конфигурации / дочерних узлов** (`Master-Detail` состава, `TypePicker`, `LocalString`, CFE `propertyStates`, мгновенная подсветка выбранного реквизита/формы/макета) |
| **Редактор форм `Form.form`** | Запуск тяжёлого 1C:EDT / Конфигуратора | Раскладка **`Studio`** (левый док-рейл, превью Такси, единственный правый инспектор **`СВОЙСТВА`**, переключение в `edt-classic` в 1 клик), Drag & Drop, **Условное оформление**, **Динамический список**, **Командный интерфейс**, **CFE `AdoptedFormEditorPage`**, EDT-диалог обработчиков `1`/`2`/`3` |
| **СКД, Запросы и Макеты `MXLX`** | Только внутри EDT / Конфигуратора | **Нативный редактор СКД + `QlDcs`**, **10-вкладочный Конструктор запросов** (модально и во вкладке) с пакетами, `ИНДЕКСИРОВАТЬ ПО`, `ОБЪЕДИНИТЬ`, `ИТОГИ ПО` и **нативный просмотр/редактирование табличных макетов `Template.mxlx`** без Java |
| **Отладка BSL** | OneScript + `vrunner` + `env.json` | Нативный **RDBG HTTP**, `.vscode/launch.json` и `.env` (`DEV_IB_*`), инспектор коллекций, `Ctrl+Alt+E`, замер производительности и безопасный файловый снимок стека для AI |
| **Загрузка изменений в ИБ и BDD** | `vrunner` + `env.json` + PowerShell 7 | Нативная **инкрементальная загрузка** по `git diff` через `1cv8` (с защитой `*-STR`), **Vanessa Automation** (`direct` / **1С:Элемент `*.sbsl`**) + **1С:СППР**, синхронизация `1C-REP` |

---

## Ключевые возможности и дизайн-система `1C-AGY Studio UI`

- **Настройки интерфейса (`1c-agy-tools.*`):**
  - `1c-agy-tools.ui.visualStyle`: `agy-studio` *(по умолчанию)* | `classic`
  - `1c-agy-tools.ui.accentTheme`: `teal-indigo` *(Изумрудно-бирюзовый / Техно-индиго, по умолчанию)* | `amber-1c` *(1С-Янтарный)*
  - `1c-agy-tools.formEditor.layoutPreset`: `studio` *(по умолчанию)* | `edt-classic` *(переключение в 1 клик прямо в шапке редактора)*
  - `1c-agy-tools.metadata.navigatorMode`: `studio` *(новый Webview-навигатор с чипами и подсистемами)* | `native` *(классический VS Code TreeView)*
  - `1c-agy-tools.queryBuilder.openMode`: `modal` *(по умолчанию в СКД и ДС)* | `tab` | `beside`

### 1. Единый `Studio` редактор свойств объекта МД и конфигурации (100% 1C:EDT)
- **Все 50 видов метаданных + `Configuration.mdo` (осн. и CFE) + внешние отчёты/обработки** в едином редакторе с левой вертикальной навигацией по вкладкам EDT, поиском по свойствам, Undo/Redo, живой валидацией (`MdValidator`, `MdExtensionValidator`, `v8codestyle`) и динамической доступностью полей по правилам EDT.
- **Прямая работа с составом (Master-Detail):** реквизиты, табличные части, измерения, ресурсы, значения перечислений, формы, команды, макеты, шаблоны URL, операции, каналы и стандартные реквизиты с CRUD и переупорядочиванием напрямую в `.mdo`, конструктором составного типа `TypeDescription`, многоязычным редактором `LocalString`, матрицами состава и фильтром **`Только изменённые (CFE)`** со статусами `MdPropertyState`.
- **Единая модель свойств без лишних окон:** свойства дочерних узлов дерева открываются в `Studio`-редакторе с автовыделением нужного элемента, а свойства элементов формы редактируются в одном встроенном инспекторе внутри редактора форм.

![Единый Studio редактор свойств документа и конфигурации в тёмной теме](docs/images/studio-object-editor-dark.png)

![Master-Detail редактор реквизитов и типов в Studio редакторе объектов (светлая тема)](docs/images/studio-object-editor-light.png)

### 2. Визуальный редактор управляемых форм `Form.form`
- **Studio-компоновка 4 колонок с авто-темой «1С:Такси»:** левый 52px док-рейл с переключаемыми вкладками (**Элементы**, **Командный интерфейс**, **Реквизиты**, **Команды**, **Параметры**, **События**) и spring-loaded Drag & Drop, центр с превью Такси (следует за темой VS Code), строка навигации, статус-бар и правый инспектор **`СВОЙСТВА`** (`Все` / `Изменённые` / `События`).
- **Полный паритет с EDT 2026.2:** все 14 типов элементов, работа с командами и кнопками внутри `AutoCommandBar`, быстрый EDT-диалог создания обработчиков (`&НаКлиенте` / `&НаСервереБезКонтекста` / `&НаСервере`), **Условное оформление (`ConditionalAppearance.dcssca`)**, **Настройки динамического списка (`ListSettings.dcss`)**, **Командный интерфейс (`<commandInterface>`)** и полноценный редактор заимствованных CFE-форм **`AdoptedFormEditorPage`**.

![Drag & Drop элементов и реквизитов в редакторе форм](docs/images/demo-form-drag-drop.gif)

Подробное руководство: **[Редактор форм `Form.form`](docs/form-editor.md)**.

### 3. Нативный редактор СКД, `Template.mxlx` и 10-вкладочный Конструктор запросов (`QlDcs`)
- **Нативный TypeScript-редактор СКД (`Template.dcs`):** наборы данных (`DataSetQuery`, `DataSetObject`, `DataSetUnion`), связи наборов, вычисляемые поля, ресурсы, параметры, варианты настроек и проверка выражений **без запуска Java**.
- **Нативный просмотр и правка табличных макетов `Template.mxlx`** прямо в TypeScript поверх спецификации 1C:EDT.
- **Встроенный модальный и вкладочный Конструктор запросов:** работает в `.bsl` (`Ctrl+Alt+Q`, `CodeAction`, `CodeLens`), в Динамическом списке и внутри СКД с поддержкой конструктивных конструкций `QlDcs` (`{ВЫБРАТЬ}`, `{ГДЕ}`, `{ХАРАКТЕРИСТИКИ}`, `ДОБАВИТЬ`, `ИНДЕКСИРОВАТЬ ПО НАБОРАМ`), пакетов временных таблиц, объединений, индексов и итогов.

![Нативный редактор СКД Template.dcs в стиле 1C-AGY Studio UI без Java](docs/images/dcs-editor.png)

![Конструктор запроса рядом с Module.bsl](docs/images/query-builder-bsl-main.png)

![Демонстрация работы Конструктора запросов в BSL](docs/images/demo-query-builder-bsl.gif)

Подробное руководство с примерами BSL До/После: **[Конструктор запросов 1С](docs/query-builder.md)**.

### 4. `Studio` Навигатор метаданных, права ролей, предопределённые, CFE и ER-диаграммы
- **Навигатор `1С: Метаданные` (Studio):** фирменные цветные векторные SVG-иконки, всегда открытое поле поиска (`Ctrl+F` / `Esc`), быстрые чипы категорий (`Все`, `Спр`, `Док`, `Рег`, `Отч/Обр`, `Общ`, `CFE`), выдвижная панель отбора по подсистемам, счётчики на группах, hover-кнопки, клавиатурная навигация и мгновенный возврат в классическое дерево.
- **Универсальное создание объектов 1C:EDT и CFE:** справочники, документы, все 4 вида регистров, HTTP-сервисы с методами `GET`/`POST`, боты с `Module.bsl`, автозаполнение по `Initializer` и `namePrefix`, автоматическая регистрация расширений CFE в `.metadata`.
- **Визуальные редакторы с единым Workbench Header:** права ролей (`Rights.rights` + матрица 70 прав + RLS), полиморфный редактор предопределённых элементов и интерактивные **ER-диаграммы** (экспорт в Draw.io / SVG / PNG).
- **Закладки BSL (`Alt+F2` / `F2` / `Shift+F2`)** и локальная диагностика незаимствованных ссылок CFE, синтаксиса запросов/аннотаций BSL и выражений СКД.

Подробные руководства: **[Метаданные, расширения и СКД](docs/metadata.md)** и **[ER-диаграммы](docs/er-diagrams.md)**.

### 5. Отладка BSL, Инкрементальная загрузка, Тестирование Vanessa / СППР и AI-фабрика AGY
- **Отладка по RDBG HTTP:** табличный **инспектор коллекций** (`ТаблицаЗначений`, `ДеревоЗначений`, `Структура`, `Соответствие`, `Массив`, `СписокЗначений`, `МенеджерВременныхТаблиц`, экспорт CSV/JSON/Markdown), вычисление выражений **`Ctrl+Alt+E`**, замер производительности (**Строки + Процедуры**) и **безопасный файловый снимок стека для AI** (`.1cpt/debug-snapshot.json`) — см. [1С: Отладка](docs/debug.md).
- **Инкрементальная загрузка в ИБ** по `git diff` / `.1cpt/changed-files.txt` через нативный `1cv8` с защитой от записи в сервисные базы Хранилища (`*-STR`).
- **Тестирование Vanessa Automation `1.2.043.1` + `VanessaExt`** (`direct` и `element` на `*.sbsl`), **нативный `direct` YAxUnit** и 1С:СППР — см. [Тестирование](docs/testing.md).
- **Встроенный плагин `1c-agy-plugin`** (роли агентов, стандарты `v8std`, парсер EDT → Markdown) и опциональные MCP-серверы (`rag_1c`, `data_1c`, `techlog_ch`, собственный MIT `runtime_1c` на официальном `mcp` SDK v2) с режимами `auto` / `enabled` / `disabled`, единым кросс-IDE кешем `~/.1c-agy-tools` и отказоустойчивостью (**graceful degradation**) — см. [AI-фабрика AGY и MCP](docs/ai-mcp.md).

![Центр управления AGY и модульность](docs/images/agy-control-center-modules.png)

---

## Быстрый старт за 3 минуты

1. **Скачайте готовый `.vsix`** со страницы **[GitHub Releases](https://github.com/fsdolab/1c-agy-tools/releases/latest)** (или соберите из исходников: `npm ci && npm run compile && npx @vscode/vsce package`).
2. В **VS Code** или **Antigravity IDE** откройте расширения (`Ctrl+Shift+X`) → меню **`...`** → **Install from VSIX…** и выберите `1c-agy-tools-*.vsix`.
3. Откройте папку вашего проекта **1C:EDT** (`File → Open Folder…`).
4. Панель **«1С: Метаданные»** сразу откроет **Studio-навигатор** на нативном TypeScript-движке **без установки Java/JRE и OneScript**. Для AI-фабрики нажмите иконку **`1C-AGY Tools`** на левой боковой панели → **«Открыть AGY Фабрику & Настройка»** (или `Ctrl+Shift+P` → `Welcome: Open Walkthrough…` → **`Начало работы с 1C-AGY Tools`**).
5. Опциональные модули (`rag_1c`, `data_1c`, `techlog_ch`, `repoSync`) работают в режиме **`auto`**: без PostgreSQL pgvector, ClickHouse или HTTP-сервиса 1С расширение работает автономно и без ошибок.

---

## Модульная архитектура

```mermaid
flowchart TB
    subgraph CORE["Open-Source ядро (1C-AGY Tools · 100% EDT-first · Zero-Java)"]
        EDT["Нативный TS-движок 1C:EDT: Studio Навигатор, Studio Редактор объектов/конф., Form.form + УО/КИ/CFE, СКД + QlDcs, Запросы, MXLX, ER"]
        DBG["Нативная отладка RDBG и Тестирование (Vanessa direct/element, direct YAxUnit, СППР) без OneScript"]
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

## Архитектура, независимость от доноров и лицензия

**1C-AGY Tools** распространяется как свободное программное обеспечение с открытым исходным кодом под лицензией **MIT** (все юридические уведомления бережно сохранены в файле [LICENSE](LICENSE)).

Начиная с версий `v0.9.69`–`v0.9.74`, в проекте проведён **полный отказ от Java-зависимости (`md-sparrow` + `Portable JRE`) и последовательная замена большей части унаследованного кода** (доля собственного продакшн-кода превысила **53.6%**, в подсистеме `metadata/` — **84.0%**, в Webview UI — **79.5%**):
- парсинг и мутация метаданных `.mdo`, дерево метаданных, **единый `Studio` редактор свойств объектов и конфигурации**, редактор управляемых форм `Form.form` (включая Условное оформление, Динамический список, Командный интерфейс и CFE `AdoptedFormEditorPage`), редактор СКД `Template.dcs` + `QlDcs`, Конструктор запросов, парсер/мутатор табличных документов `Template.mxlx`, права ролей `Rights.rights`, предопределённые, построитель ER-графа и дизайн-система **`1C-AGY Studio UI`** (включая `Studio`-навигатор метаданных и сквозную светлую/тёмную/HC тему VS Code) реализованы **нативно на TypeScript** командой **FSDO LAB** по спецификациям 1C:EDT в режиме Clean-Room;
- автоматизированное тестирование опирается на открытые проекты **[Vanessa Automation](https://github.com/Pr-Mex/vanessa-automation)** (`1.2.043.1`), **VanessaExt**, **[YAxUnit](https://github.com/bia-technologies/yaxunit)** и **Allure**, а ER-диаграммы используют **Cytoscape.js / ELK**.

---

## Совместимость и лицензия

- **ОС:** Windows 11, Ubuntu 24.04+ (headless-тесты автоматически используют `xvfb-run -a`).
- **Редакторы:** Visual Studio Code (`^1.107.0`), Antigravity IDE (`1.107.0+`).
- **Платформа 1С:** 8.3.24+ / 8.3.27+, 1C:EDT 2024–2026.
- **Лицензия:** **MIT** — см. [LICENSE](LICENSE).
