# 1C-AGY Tools

**1C-AGY Tools** (`fsdolab.1c-agy-tools`) — open-source расширение для **Visual Studio Code** и **Antigravity IDE** для полноценной разработки на **1С:Предприятии 8** (формат **1C:EDT** и Конфигуратора) под **Windows 11** и **Ubuntu 24.04+**.

> **Полностью нативный движок 1C:EDT без Java / `md-sparrow` и без OneScript / `vrunner`:** новый интерфейс **`1C-AGY Studio UI`**, Studio-навигатор метаданных с цветными иконками и чипами категорий, визуальный редактор управляемых форм `Form.form` с Условным оформлением, Командным интерфейсом и CFE `AdoptedFormEditorPage`, настраиваемая Палитра свойств EDT, 10-вкладочный Конструктор запросов (модально и во вкладке) с поддержкой `QlDcs`, нативный редактор СКД, редакторы прав ролей + RLS и предопределённых элементов, ER-диаграммы, отладка BSL по RDBG HTTP с инспектором коллекций и замером производительности, инкрементальная загрузка в ИБ, тестирование Vanessa Automation (`direct`/`element`), синхронизация Хранилища 1С (`1C-REP`) и AI-фабрика AGY работают **нативно из коробки**.

[![Скачать .vsix](https://img.shields.io/badge/Download-.vsix%20(GitHub%20Releases)-2ea44f?style=for-the-badge)](https://github.com/fsdolab/1c-agy-tools/releases/latest)
[![Документация](https://img.shields.io/badge/Docs-1C--AGY%20Tools-0969da?style=for-the-badge)](docs/README.md)
[![Лицензия MIT](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)](LICENSE)
[![Статья на Инфостарт](https://infostart.ru/bitrix/templates/sandbox_empty/assets/tpl/abo/img/logo.svg)](https://infostart.ru/public/2869225/)

![Общий вид 1C-AGY Tools: навигатор метаданных 1C:EDT, редактор управляемой формы и палитра свойств](docs/images/hero-overview.png)

---

## Почему нативно без Eclipse, Java/JRE и OneScript

| Задача | Классический стек (Eclipse EDT / OneScript) | Как работает в **1C-AGY Tools (`v0.9.72`)** |
|---|---|---|
| **Парсинг и метаданные 1C:EDT** | Тяжёлая JVM (Eclipse EDT 4–10+ ГБ RAM или внешние Java-утилиты) | **100% нативный TypeScript-движок EDT** без Java / JRE и `0` внешних процессов: открытие формы `<15 мс`, дерево + свойства + ER-граф `<200 мс`, живой бейдж `⚡ · Native EDT · Без JRE` |
| **Навигатор метаданных и свойства** | Базовое серое дерево, закрытие сайдбара при просмотре свойств | **`1C-AGY Studio` Навигатор** (цветные SVG-иконки, всегда открытый поиск `Ctrl+F`, чипы категорий, фильтр подсистем, переключение в классический `TreeView`) + внешняя Палитра свойств `beside` / `sidebar` / `disabled` |
| **Редактор форм `Form.form`** | Запуск тяжёлого 1C:EDT / Конфигуратора | Раскладка **`Studio`** (левый док-рейл, широкий холст Такси, правая палитра, переключение в `edt-classic` в 1 клик), Drag & Drop, **Условное оформление**, **Динамический список**, **Командный интерфейс**, **CFE `AdoptedFormEditorPage`**, EDT-диалог обработчиков `1`/`2`/`3` |
| **Конструктор запросов и СКД** | Только внутри EDT / Конфигуратора | **Нативный редактор СКД + `QlDcs`** и **10-вкладочный Конструктор запросов** (модальный оверлей или вкладка) с пакетами, `ИНДЕКСИРОВАТЬ ПО`, `ОБЪЕДИНИТЬ`, `ИТОГИ ПО` |
| **Отладка BSL** | OneScript + `vrunner` + `env.json` | Нативный **RDBG HTTP**, `.vscode/launch.json` и `.env` (`DEV_IB_*`), инспектор коллекций, `Ctrl+Alt+E`, замер производительности и безопасный файловый снимок стека для AI |
| **Загрузка изменений в ИБ и BDD** | `vrunner` + `env.json` + PowerShell 7 | Нативная **инкрементальная загрузка** по `git diff` через `1cv8` (с защитой `*-STR`), **Vanessa Automation** (`direct` / **1С:Элемент `*.sbsl`**) + **1С:СППР**, синхронизация `1C-REP` |

*(Для legacy XML-выгрузок Конфигуратора, табличных документов `.mxl` и сторонних пакетов OneScript сохранена опциональная совместимость.)*

---

## Ключевые возможности и дизайн-система `1C-AGY Studio UI`

- **Живое переключение стиля и палитры (`1c-agy-tools.ui.*`):**
  - `1c-agy-tools.ui.visualStyle`: `agy-studio` *(по умолчанию)* | `classic`
  - `1c-agy-tools.ui.accentTheme`: `teal-indigo` *(Изумрудно-бирюзовый / Техно-индиго, по умолчанию)* | `amber-1c` *(1С-Янтарный)*
  - `1c-agy-tools.formEditor.layoutPreset`: `studio` *(по умолчанию)* | `edt-classic` *(переключение в 1 клик прямо в шапке редактора)*
  - `1c-agy-tools.metadata.navigatorMode`: `studio` *(новый Webview-навигатор с чипами и подсистемами)* | `native` *(классический VS Code TreeView)*
  - `1c-agy-tools.ui.propertyPaletteMode`: `beside` *(отдельная вкладка справа без перекрытия дерева, иконка из Activity Bar скрыта)* | `sidebar` | `disabled`
  - `1c-agy-tools.queryBuilder.openMode`: `modal` *(по умолчанию в СКД и ДС)* | `tab` | `beside`

### 1. Визуальный редактор форм `Form.form` и Палитра свойств EDT
- **Studio-компоновка 4 колонок + тема «1С:Такси»:** левый 52px док-рейл с переключаемыми вкладками (**Элементы**, **Командный интерфейс**, **Реквизиты**, **Команды**, **Параметры**, **События**) и spring-loaded Drag & Drop, крупный центр с превью Такси, строкой навигации, статус-баром и сворачиваемой правой Палитрой свойств с фильтрами (`Все` / `Изменённые` / `События`).
- **Полный паритет с EDT 2026.2:** все 14 типов элементов, работа с командами и кнопками внутри `AutoCommandBar`, быстрый EDT-диалог создания обработчиков (`&НаКлиенте` / `&НаСервереБезКонтекста` / `&НаСервере`), **Условное оформление (`ConditionalAppearance.dcssca`)**, **Настройки динамического списка (`ListSettings.dcss`)**, **Командный интерфейс (`<commandInterface>`)** и полноценный редактор заимствованных CFE-форм **`AdoptedFormEditorPage`**.
- **Нативные свойства `<forms>` и `<templates>` EDT:** чтение и точечная запись синонима, комментария, `formType`, `usePurposes`, `includeHelpInContents`, `templateType` прямо из `.mdo` владельца без потери `uuid`.

![Drag & Drop элементов и реквизитов в редакторе форм](docs/images/demo-form-drag-drop.gif)

![Переключение темы 1С:Такси и редактирование свойств в палитре EDT](docs/images/demo-taxi-theme-properties.gif)

Подробное руководство: **[Редактор форм и Палитра свойств](docs/form-editor.md)**.

### 2. Нативный редактор СКД и 10-вкладочный Конструктор запросов (`QlDcs`)
- **Нативный TypeScript-редактор СКД (`Template.dcs` / `Ext/Template.xml`):** наборы данных (`DataSetQuery`, `DataSetObject`, `DataSetUnion`), связи наборов, вычисляемые поля, ресурсы, параметры, варианты настроек и проверка выражений **без запуска Java**.
- **Встроенный модальный и вкладочный Конструктор запросов:** работает в `.bsl` (`Ctrl+Alt+Q`, `CodeAction`, `CodeLens`), в Динамическом списке и внутри СКД с поддержкой конструктивных конструкций `QlDcs` (`{ВЫБРАТЬ}`, `{ГДЕ}`, `{ХАРАКТЕРИСТИКИ}`, `ДОБАВИТЬ`, `ИНДЕКСИРОВАТЬ ПО НАБОРАМ`), пакетов временных таблиц, объединений, индексов и итогов.

![Конструктор запроса рядом с Module.bsl](docs/images/query-builder-bsl-main.png)

![Демонстрация работы Конструктора запросов в BSL](docs/images/demo-query-builder-bsl.gif)

Подробное руководство с примерами BSL До/После: **[Конструктор запросов 1С](docs/query-builder.md)**.

### 3. `Studio` Навигатор метаданных, права ролей, предопределённые, CFE и ER-диаграммы
- **Навигатор `1С: Метаданные` (Studio):** фирменные цветные векторные SVG-иконки, всегда открытое поле поиска (`Ctrl+F` / `Esc`), быстрые чипы категорий (`Все`, `Спр`, `Док`, `Рег`, `Отч/Обр`, `Общ`, `CFE`), выдвижная панель отбора по подсистемам, счётчики на группах, hover-кнопки, клавиатурная навигация и мгновенный возврат в классическое дерево.
- **Универсальное создание объектов 1C:EDT и CFE:** справочники, документы, все 4 вида регистров, HTTP-сервисы с методами `GET`/`POST`, боты с `Module.bsl`, автозаполнение по `Initializer` и `namePrefix`, автоматическая регистрация расширений CFE в `.metadata`.
- **Визуальные редакторы с единым Workbench Header:** права ролей (`Rights.rights` + матрица 70 прав + RLS), полиморфный редактор предопределённых элементов, редактор свойств объекта метаданных с адаптивной вертикальной навигацией и интерактивные **ER-диаграммы** (экспорт в Draw.io / SVG / PNG).
- **Закладки BSL (`Alt+F2` / `F2` / `Shift+F2`)** и локальная диагностика незаимствованных ссылок CFE, синтаксиса запросов/аннотаций BSL и выражений СКД.

Подробные руководства: **[Метаданные, расширения и СКД](docs/metadata.md)** и **[ER-диаграммы](docs/er-diagrams.md)**.

### 4. Отладка BSL, Инкрементальная загрузка, Тестирование Vanessa / СППР и AI-фабрика AGY
- **Отладка по RDBG HTTP:** табличный **инспектор коллекций** (`ТаблицаЗначений`, `ДеревоЗначений`, `Структура`, `Соответствие`, `Массив`, `СписокЗначений`, `МенеджерВременныхТаблиц`, экспорт CSV/JSON/Markdown), вычисление выражений **`Ctrl+Alt+E`**, замер производительности (**Строки + Процедуры**) и **безопасный файловый снимок стека для AI** (`.1cpt/debug-snapshot.json`) — см. [1С: Отладка](docs/debug.md).
- **Инкрементальная загрузка в ИБ** по `git diff` / `.1cpt/changed-files.txt` через нативный `1cv8` с защитой от записи в сервисные базы Хранилища (`*-STR`).
- **Тестирование Vanessa Automation `1.2.043.1` + `VanessaExt`** (`direct` и `element` на `*.sbsl`), YAxUnit и 1С:СППР — см. [Тестирование](docs/testing.md).
- **Встроенный плагин `1c-agy-plugin`** (6 ролей агентов, стандарты `v8std`, парсер EDT → Markdown) и опциональные MCP-серверы (`rag_1c`, `data_1c`, `techlog_ch`, `runtime_1c`) с режимами `auto` / `enabled` / `disabled` и отказоустойчивостью (**graceful degradation**) — см. [AI-фабрика AGY и MCP](docs/ai-mcp.md).

![Центр управления AGY и модульность](docs/images/agy-control-center-modules.png)

---

## Быстрый старт за 3 минуты

1. **Скачайте готовый `.vsix`** со страницы **[GitHub Releases](https://github.com/fsdolab/1c-agy-tools/releases/latest)** (или соберите из исходников: `npm ci && npm run compile && npx @vscode/vsce package`).
2. В **VS Code** или **Antigravity IDE** откройте расширения (`Ctrl+Shift+X`) → меню **`...`** → **Install from VSIX…** и выберите `1c-agy-tools-*.vsix`.
3. Откройте папку вашего проекта **1C:EDT** (`File → Open Folder…`).
4. Панель **«1С: Метаданные»** сразу откроет новый **Studio-навигатор** на нативном TypeScript-движке **без установки Java и OneScript**. Для AI-фабрики нажмите иконку **`1C-AGY Tools`** на левой боковой панели → **«Открыть AGY Фабрику & Настройка»** (или `Ctrl+Shift+P` → `Welcome: Open Walkthrough…` → **`Начало работы с 1C-AGY Tools`**).
5. Опциональные модули (`rag_1c`, `data_1c`, `techlog_ch`, `repoSync`) работают в режиме **`auto`**: без PostgreSQL pgvector, ClickHouse или HTTP-сервиса 1С расширение работает автономно и без ошибок.

---

## Модульная архитектура

```mermaid
flowchart TB
    subgraph CORE["Open-Source ядро (1C-AGY Tools)"]
        EDT["Нативный TS-движок 1C:EDT без JRE: Studio Навигатор, Form.form + УО/КИ/CFE, СКД + QlDcs, Конструктор запросов, ER"]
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

## Архитектура, независимость от доноров и лицензия

**1C-AGY Tools** распространяется как свободное программное обеспечение с открытым исходным кодом под лицензией **MIT** (все юридические уведомления бережно сохранены в файле [LICENSE](LICENSE)).

Начиная с версий `v0.9.69`–`v0.9.72`, в проекте проведён **целенаправленный отказ от большей части унаследованного донорского кода и внешней Java-зависимости (`md-sparrow`) для 1C:EDT**:
- парсинг и мутация метаданных `.mdo`, дерево метаданных, редактор управляемых форм `Form.form` (включая Условное оформление, Динамический список, Командный интерфейс и CFE `AdoptedFormEditorPage`), редактор СКД `Template.dcs` + `QlDcs`, Конструктор запросов, права ролей `Rights.rights`, предопределённые, построитель ER-графа и дизайн-система **`1C-AGY Studio UI`** (включая `Studio`-навигатор метаданных) реализованы **нативно на TypeScript** командой **FSDO LAB** по открытым спецификациям 1C:EDT;
- для legacy-проектов в формате выгрузки Конфигуратора (`.xml`) и табличных документов (`.mxl`) сохранена опциональная обратная совместимость;
- автоматизированное тестирование опирается на открытые проекты **[Vanessa Automation](https://github.com/Pr-Mex/vanessa-automation)** (`1.2.043.1`), **VanessaExt**, **[YAxUnit](https://github.com/bia-technologies/yaxunit)** и **Allure**, а ER-диаграммы используют **Cytoscape.js / ELK**.

---

## Совместимость и лицензия

- **ОС:** Windows 11, Ubuntu 24.04+ (headless-тесты автоматически используют `xvfb-run -a`).
- **Редакторы:** Visual Studio Code (`^1.107.0`), Antigravity IDE (`1.107.0+`).
- **Платформа 1С:** 8.3.24+ / 8.3.27+, 1C:EDT 2024–2026.
- **Лицензия:** **MIT** — см. [LICENSE](LICENSE).
