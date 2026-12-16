# Журнал изменений

Все заметные изменения в проекте **1C-AGY Tools** документируются в этом файле.

Формат основан на [Keep a Changelog](https://keepachangelog.com/ru/1.0.0/),
и проект придерживается [Semantic Versioning](https://semver.org/lang/ru/).

## [0.9.83] - 2026-12-16

### Изменения и улучшения
- **Независимая рекомендуемая версия `BSL Pro-Pack` (`PUBLIC_MIT` + `PRIVATE_GITLAB_ONLY`):**
  - В `src/shared/proPackCore.ts` добавлена константа `BSL_PRO_RECOMMENDED_VERSION = '0.9.83'`, а в `BslProHostContext` (`src/app/bslProLoader.ts`) — поле `recommendedProPackVersion`.
  - Сравнение актуальности Pro-пакета при загрузке и в tooltip статусной строки (`src/private/bsl/index.ts`) отвязано от версии публичного `.vsix` и использует `BSL_PRO_RECOMMENDED_VERSION`; скрипт `scripts/build-bsl-pro-pack.mjs` также читает эту константу для `pro-manifest.json` и имени архива.
- **Удаление UI, тестов, зависимостей и настроек OneScript (`PUBLIC_MIT`):**
  - Из дерева «1С: Инструменты», панели тестирования, палитры команд, шаблонов цепочек и настроек удалены группы `[OS] Пакет` и `[OS] Зависимости`, адаптеры `OneScriptAdapter` и `OneBddAdapter`, мутационное тестирование `Mutatos`, `Задачи (oscript)`, компонент `ovm` и 9 настроек OneScript (`components.path.oscript`, `components.path.ovm`, `components.autoload.ovm`, `test.path.onescriptRunner`, `test.path.onebdd`, `test.path.onescriptTests`, `test.onescriptRunner`, `test.frameworks.onescript`, `test.frameworks.onebdd`).
  - Три команды управления внешними компонентами (`1c-agy-tools.components.update`, `1c-agy-tools.components.setGithubToken`, `1c-agy-tools.components.forgetGithubToken`) перенесены в группу **«Фабрика AGY & СППР»**.
  - Сохранены нативные `YAxUnit`, `Vanessa Automation`, `Отчёт Allure`, `Проверка проекта EDT`, `Задачи (workspace)`, команды инициализации проектов (`src/commands/projectSetupCommands.ts`) и минимальный маркер `packagedef.ts` для мультипроектного обнаружения (`DEMOAI27`, `KDM`).
- **Новая иконка «1С: Инструменты» в Activity Bar (`PUBLIC_MIT`):**
  - Иконка `resources/activitybar-tools.svg` обновлена в едином линейном стиле с `resources/activitybar-metadata.svg` (`24×24`, `stroke-width="1.7"`, `#808080`).
- **Панель тестирования VS Code (`Testing`):**
  - Корневой контроллер тестирования расширения сохраняет русскоязычный заголовок **«1С: Тесты»**; сама вкладка `Testing` (иконка колбы и системный заголовок `Testing`) принадлежит ядру VS Code (`workbench.view.testing`) и оставлена без изменений в рамках стандартного VS Code Extension API.

## [0.9.82] - 2026-12-15

### Удалено и заменено на нативный запуск (отказ от `vanessa-runner` / `vrunner`)
- **Полный отказ от `vanessa-runner` (`vrunner`) и Docker-vrunner (`PUBLIC_MIT`):**
  - Удалены все фоновые и командные запуски `vrunner --version`, `vrunner version`, `executeVRunner*`, `watchVRunnerInstallation`, `vrunnerCli/*`, `vrunnerLink.ts`, `edtBridgeService.ts`, `dockerRun.ts`, `dockerPaths.ts`, настройки `1c-agy-tools.docker.*` и `1c-agy-tools.vrunner.path.initSettings`, а также устаревшие vrunner-команды (инвентаризация legacy-функционала для последующей нативной переработки сохранена в `SRC/LEGACY_TOOLS_PANEL_INVENTORY.md`).
  - Задачи и запуск переведены на `src/features/tasks/platformTask.ts` (`PLATFORM_TASK_TYPE = '1c-platform'`, `PLATFORM_TASK_SOURCE = '1C-AGY Tools'`).
- **Нативный запуск платформы и тестов (`PUBLIC_MIT`):**
  - Команды `1c-agy-tools.run.enterprise` и `1c-agy-tools.run.designer` (`src/commands/runCommandsCore.ts`, `src/commands/runCommands.ts`) запускают `1cv8c` / `1cv8` напрямую через `buildNative1cRunCall` и `runCancellableCommand` с защитой от запуска в сервисной базе `DEMOAI27-STR`.
  - Панель тестирования VS Code (`Testing`): `VanessaAdapter` и `YaxunitAdapter` работают исключительно напрямую через `1cv8c` / `1cv8` / `1С:Элемент`, `XUnitAdapter` и `vrunner` в раннерах удалены, из дерева панели тестирования убрана надпись `профиль: Нет файла настроек`.
  - Обновлены поставляемые шаблоны цепочек (`resources/templates/pipelines.template.json`), `commandNames.ts` и `metadata-navigator.js`, а также добавлены unit-тесты `src/test/commands/nativeRunCommands.node.ts`.

## [0.9.81] - 2026-12-15

### Исправления и улучшения
- **Видимая версия `BSL Pro-Pack` в интерфейсе (`PUBLIC_MIT` + `PRIVATE_GITLAB_ONLY`):**
  - В `src/shared/proPackCore.ts` добавлены `compareSemverVersions` и `isProPackOutdated`.
  - В `src/app/bslProLoader.ts` и `src/private/bsl/index.ts` загруженная версия и источник (`shared` / `extension` / `setting`) отображаются в tooltip статусной строки (`1C-AGY BSL Pro v0.9.81 (shared): ...`), а при отставании версии Pro-пакета от версии расширения в Output `1C-AGY Tools` выводится явное предупреждение.
- **Семантическая подсветка методов и неявных локальных переменных (`PRIVATE_GITLAB_ONLY` + TextMate):**
  - В `src/private/bsl/providers/bslProviderCore.ts` исправлена разметка ключевых слов и встроенных функций сразу после точки (`Запрос.Выполнить()` теперь `method`, `Документ.Дата` — `property`, а самостоятельный `Выполнить(...)` остаётся `keyword`), а также добавлено в `resources/bsl/syntaxes/bsl.tmLanguage.json` исключение точки в lookbehind для `#keywords`.
  - В `syncMethodAtOffset` в `activeMethodLocals` добавлены простые неявные присваивания `m.assignments`, благодаря чему `Запрос.Текст`, `РезультатЗапроса.Выбрать()` и `ВыборкаДетальныеЗаписи.Следующий()` подсвечиваются как `variable` вместо `namespace`.
- **Отключение фонового опроса `vrunner` на старте IDE (`PUBLIC_MIT`):**
  - В `src/features/tools/registerMainTreeView.ts` убран безусловный прогрев `getVRunnerVersion()` при активации расширения (панель не тратит старт на запуск `vrunner --version` / `vrunner version`), а в `src/shared/vrunnerManager.ts` сообщение об отсутствии `vrunner` переведено в `debug`.

## [0.9.80] - 2026-12-15

### Семантический анализ запросов SDBL внутри BSL (`BSL Pro-Pack` / `PRIVATE_GITLAB_ONLY`)
- **Анализатор SDBL в строках BSL ([`src/private/bsl/bslSdblAnalyzer.ts`](src/private/bsl/bslSdblAnalyzer.ts)):**
  - **Семантическая подсветка поверх BSL:** `computeSemanticTokens` теперь детализирует SDBL-запросы внутри одиночных и многострочных строковых литералов (`|///...`, `|ВЫБРАТЬ ...`, `|ПОМЕСТИТЬ ВТ...`), не перекрывая их сплошным цветом строки (`keyword`, `function`, `parameter`, `namespace`, `class`, `property`, `variable`, `comment`, `string`, `number`, `operator`, `decorator` для `{}`). Порог защиты: `200 000` символов, 0 дискового I/O.
  - **Контекстное автодополнение (`computeCompletions`):**
    - параметры `&Имя` из вызовов `УстановитьПараметр(...)` / `Параметры.Вставить(...)` текущего метода (исправлен конфликт с директивами компиляции `&НаСервере` внутри строк запроса);
    - префиксы таблиц (`Справочник`, `Документ`, `РегистрНакопления`, …), объекты метаданных из `BslMetadataBridge`, табличные части и виртуальные таблицы (`.СрезПоследних`, `.Остатки`, `.Обороты`, `.ОстаткиИОбороты`, `.Изменения` и др.);
    - поля таблиц и алиасов (включая производные ресурсы виртуальных таблиц вроде `<Ресурс>Остаток`), колонки временных таблиц `ПОМЕСТИТЬ ВТ...` с учётом `УНИЧТОЖИТЬ`, подзапросы и многоуровневое разыменование ссылок через точку (до 5 уровней).
  - **Навигация по `Ctrl+Click` / `F12` (`computeDefinition`) и Hover (`computeHover`):**
    - переход на `<Объект>.mdo` и конкретный реквизит/измерение/ресурс/ТЧ внутри `.mdo`;
    - переход на объявление временной таблицы `ПОМЕСТИТЬ ВТ...`, на псевдоним `КАК Алиас` и на вызов `УстановитьПараметр("Имя", ...)`.
- **Расширение моста метаданных (`bslMetadataBridge.ts`):** добавлены единственные русские префиксы запросов (`Справочник`, `Документ`, `РегистрНакопления` и др.).
- **Тесты:** добавлен набор [`src/private/bsl/tests/bslSdbl.node.ts`](src/private/bsl/tests/bslSdbl.node.ts) для `npm run test:pro`.

## [0.9.79] - 2026-12-15

### Улучшения подсветки запросов (SDBL)
- **Вложенная подсветка запросов SDBL в многострочных строках BSL (`PUBLIC_MIT`):**
  - В `resources/bsl/syntaxes/bsl.tmLanguage.json` правило `#strings` дополнено блоком `meta.embedded.block.sdbl`, который распознаёт начало запроса с новой строки (`|ВЫБРАТЬ`, `|SELECT`, `|УНИЧТОЖИТЬ`, `|DROP`), даже если перед ним в той же строке идут `|///` или пустые строки-продолжения.
  - В `resources/bsl/syntaxes/sdbl.tmLanguage.json` добавлен репозиторий `#embedded` с корректной обработкой экранированных кавычек `""...""`, дат, комментариев `//` до закрывающей кавычки, фигурных скобок СКД `{}` и расширенного набора функций/ключевых слов SDBL.
- **Легковесная подсветка SDBL в Конструкторе запросов и Редакторе СКД (`PUBLIC_MIT`):**
  - В `resources/webview/query-builder.js`, `query-builder.css` и `dcs-editor.js` добавлен однопроходный backdrop-лексер `highlightSdblHtml` / `attachSdblHighlight` (без тяжёлых редакторов вроде Monaco/CodeMirror и без inline `style=`, совместимый со строгим CSP и Light/Dark/High-Contrast темами VS Code) для `#qbFullQueryText`, `#qbPreviewText` и `#dcsQueryTextarea`.
  - Для защиты от лагов на сверхдлинных текстах предусмотрено автоматическое переключение в plain-режим (`.is-plain`) при объёме текста свыше `80 000` символов и rAF-коалесцирование свыше `20 000` символов.
- **Регрессионные тесты (`PUBLIC_MIT`):**
  - Добавлен набор `src/test/metadata/sdblHighlight.node.ts` с проверкой грамматик BSL/SDBL, токенизации, защиты от XSS, порога 80 КБ, производительности и соблюдения CSP.

## [0.9.78] - 2026-12-15

### Исправления и оптимизация
- **Studio-навигатор и дерево метаданных (`PUBLIC_MIT`):**
  - Исправлена обрезка списков >100 объектов (документы, справочники и др.) при строгом CSP `style-src {{CSP_SOURCE}};`: виртуальный скроллер в `metadata-navigator.js` / `metadata-navigator.css` переведён на 2-слойную CSSOM-структуру (`.nav-virtual-canvas` / `.nav-virtual-viewport`) без inline `style="..."` в `innerHTML`.
  - Убраны все inline `style="..."` из `metadata-navigator.js` (отступы вложенных подсистем в `renderSubsystemRow` переведены на `.nav-indent-guides`), добавлен индикатор загрузки (`Загрузка метаданных проекта…`) и сброс `scrollTop = 0` при смене фильтра/категории и `collapseAll`.
  - Оптимизированы `metadataTreeView.ts` и `metadataNavigatorView.ts`: добавлены кэши иконок, вложенных подсистем и типов макетов (`metadataSvgIconCache`, `nestedSubsystemChildrenCache`, `templateMenuTokenCache`), убран дублирующий вызов `syncTreeState()`, добавлен `whenInitialRefreshDone()`.
- **Иконка Activity Bar (`resources/activitybar-metadata.svg`):**
  - Иконка контейнера «1С: Метаданные» заменена на иерархическое дерево конфигурации в едином стиле соседних иконок (`24×24`, `stroke-width="1.7"`).
- **Развязка старта BSL-индексации и обновление `1C-AGY BSL Pro` (`0.9.78`):**
  - Добавлена настройка `1c-agy-tools.bsl.indexOnStartup` (`"deferred"` по умолчанию | `"onBslOpen"` | `"immediate"`) и интеграция `BslProHostContext` с 3-уровневым индексом `.agt/metadata-index/v1/`.
  - В локальном Pro-Pack `1c-agy-bsl-pro-0.9.78.zip` внедрён компактный бинарный формат кэша `BSLS` v3 (исключены `regions`, `importedNames`, `doc` неэкспортных методов — снижение размера `symbols.json.gz` на ~50%), кооперативное асинхронное декодирование, debounced async сохранение (`saveCacheAsync`), смягчённый обход ФС и чтение метаданных через `WorkspaceMetadataIndex` с кэшем глобальных общих модулей.

## [0.9.77] - 2026-12-14

### Безопасное подключение `1C-AGY BSL Pro` через внешний верифицируемый Pro-Pack

- **Чистый публичный VSIX (`PUBLIC_MIT`, `hasPrivate = 0`):** закрытый код `1C-AGY BSL Pro` (`out/private/bsl/**`, `resources/private/bsl/**`) никогда не включается в публичный `.vsix` и не может попасть в GitHub-контур, а распространяется отдельным локальным пакетом `1c-agy-bsl-pro-<version>.zip` (`scripts/build-bsl-pro-pack.mjs` → `runtime/pro-packs/`).
- **Безопасный загрузчик (`src/shared/proPackCore.ts`, `src/app/bslProLoader.ts`):**
  - Добавлена глобальная настройка `1c-agy-tools.bsl.path.proModule` со строгим `"scope": "application"` и включением в `restrictedConfigurations` (читается только через `inspect(...).globalValue`, что защищает от подмены через `.vscode/settings.json` недоверенного репозитория).
  - Добавлены команды палитры `1С: BSL Pro: Подключить локальный пакет (.zip)…` (`1c-agy-tools.bsl.installProPack`) и `1С: BSL Pro: Отключить локальный пакет BSL Pro` (`1c-agy-tools.bsl.removeProPack`) с распаковкой в изолированный staging-каталог, обязательной проверкой `pro-manifest.json` (SHA-256 всех файлов, защита от path traversal) и установкой в `~/.1c-agy-tools/pro-modules/bsl/`.
  - Подключённый Pro-Pack сохраняется между обновлениями публичного `1c-agy-tools.vsix`.

## [0.9.76] - 2026-12-14

### Исправления
- **Ускорение повторного открытия (`Developer: Reload Window`) на крупных проектах без Git:**
  - В `workspaceMetadataIndex.ts` декодирование `support.v1.bin` перенесено из критического пути загрузки L2-индекса в ленивую подгрузку по первому обращению (`getSupportRules()` / `applyDelta()`), так как `catalog.v1.json.gz` уже содержит состояние поддержки каждого объекта.
  - Фоновая ревалидация SWR отложена (`SWR_BACKGROUND_DELAY_MS = 2 500`, `SWR_THROTTLE_MS = 30 000`) и в режиме `deep: false` не запускает фоновый `stat`-обход >2 000 `.mdo` при отсутствии `.git` (актуальность поддерживает `FileSystemWatcher`, а полная перепроверка выполняется по команде обновления).
- **Устойчивость жизненного цикла `WebviewView` навигатора метаданных:**
  - В `metadataNavigatorView.ts` подписки `onDidReceiveMessage`, `onDidChangeVisibility` и `onDidDispose` регистрируются до установки `view.webview.html`, а первичная синхронизация дерева запускается асинхронно без блокировки `resolveWebviewView`.

## [0.9.75] - 2026-12-14

### Новые возможности и улучшения
- **3-уровневый индекс метаданных `.agt/metadata-index/v1/` (pure Node + `node:worker_threads`, ADR-017):**
  - Добавлен единый контракт [metadataIndexContract.ts](src/shared/metadataIndexContract.ts) (`IMetadataIndexStore`, `IMetadataIndexReader`, `ObjectStructureSummary` с привязками для `BSL Pro`), асинхронный сканер шапок `.mdo` (`edtFastScanner.ts` + `edtScannerWorker.ts`), шардированное хранилище `localShardedIndexStore.ts` (`catalog.v1.json.gz`, бинарный `support.v1.bin` `AGYSUP01`, `commands.v1.json.gz`, `shards/<Kind>.v1.json.gz` с атомарной записью) и SWR-фасад `workspaceMetadataIndex.ts` / `workspaceMetadataIndexHost.ts`.
  - Хранилище индекса переведено на `<projectRoot>/.agt/metadata-index/v1/` (с автоматическим fallback в `storageUri` для недоверенных/read-only каталогов) и исключено в `resources/templates/gitignore.template`.
- **Ускорение открытия и редактирования управляемых форм 1С:EDT:**
  - В `edtSupportRules.ts` добавлены L1-кэш в памяти и бинарный кодек `AGYSUP01`; в `edtFormParser.ts` и `edtFormPropertyMutator.ts` — однопроходный разбор свойств инспектора (`O(N)` вместо `O(N²)`) и переиспользование одного буфера `formXml`.
  - Из критического пути `formViewerPanel.ts` удалены блокирующие полные сканы конфигурации; каталоги типов, глобальные команды и доступные команды командного интерфейса подгружаются лениво из индекса (`form-viewer.js`).
- **Оптимизация дерева метаданных и Studio-навигатора:**
  - `loadProjectMetadataTree` переведён на `WorkspaceMetadataIndexHost` (Stale-While-Revalidate) без двойного полного обхода `sourceFingerprint`.
  - В `metadataNavigatorView.ts` и `metadata-navigator.js` реализованы ленивая подгрузка листьев по группам, поиск на стороне Extension Host и оконный виртуальный скроллинг.
- **Унификация каталога `.agt/` (Hard Cut, ADR-015) и базовые ресурсы BSL:**
  - Служебные пути проекта, хуки, пайплайны, блокировки ИБ и временные каталоги унифицированы в `.agt/` (`src/shared/projectStateDir.ts`).
  - В открытую поставку добавлены декларативные грамматики/сниппеты BSL (`resources/bsl/`) и безопасный динамический загрузчик `bslProLoader.ts` с условной сборкой в `esbuild.config.mjs`.

## [0.9.74] - 2026-12-14

### Новые возможности и улучшения
- **Единая панель свойств объектов 1С:EDT и удаление внешней Палитры свойств:**
  - Все дочерние узлы метаданных (`form`, `template`, `attribute`, `tabularSection`, `command`, `dimension`, `resource`, `enumValue`, `column`, `accountingFlag`, `recalculation`, `addressingAttribute`, `operation`, `urlTemplate`, `channel`, `table`, `cube`, `function`) в команде `1c-agy-tools.metadata.openProperties` направляются напрямую в `StudioObjectEditorPanel` с автовыделением нужной вкладки и элемента (`navigateTarget` / `selectChild`) и быстрым открытием форм и макетов.
  - Из редактора форм (`formViewerPanel.ts`, `form-viewer.js`) убрана двойная синхронизация с внешней палитрой; чистые DTO-типы инспектора вынесены в `formInspectorTypes.ts`.
  - Полностью удалены внешняя панель `1c-agy-tools-properties-palette`, `src/features/properties/`, `registerPropertiesFlow.ts`, настройка `1c-agy-tools.ui.propertyPaletteMode` и команды `1c-agy-tools.properties.*`.
- **Авто-тема редактора форм и глобальная защита светлой/тёмной темы во всех Webview:**
  - Из редактора форм (`form-viewer.{html,js}`) удалён ручной переключатель `#themeTaxi` / `#themeVscode` и хранение `previewTheme`; классы `.pane-preview.is-theme-taxi` / `.is-theme-taxi-dark` автоматически синхронизируются с активной темой VS Code (`agyThemeChanged`).
  - Во всех Webview-панелях и сайдбарах (`agy-studio-ui.css`, `studio-object-editor.css`, `dcs-editor.css`, `predefined-editor.css`, `role-rights.css`, `metadata-navigator.css`, `metadata-filters.html`, `metadata-search.html`, `spreadsheetEditorProvider.ts`) явно заданы `background-color` и `color-scheme: light` / `dark`, что исключает просачивание системной тёмной темы на светлую тему VS Code (закреплено в `themeCoverage.node.ts`).
- **Волна 4D — Полный отказ от `md-sparrow` и `Portable JRE` (100% Zero-Java для 1C:EDT):**
  - Удалены все файлы Java-моста (`mdSparrow*`, `portableJre.ts`, `jarJavaVersion.ts`, `dumpFormatPick.ts`, `dumpValidationDiagnostics.ts`), а также настройки `components.autoload.metadataJar`, `components.path.metadataJar`, `components.autoload.java` и записи реестра `metadataTree` / `jre` (`components.path.java` сохранён только для Allure CLI).
  - Реализован нативный Clean-Room парсер и точечный XML-мутатор табличных документов 1C:EDT `Template.mxlx` (`src/features/spreadsheet/edtMxlxParser.ts` + `edtMxlxParser.node.ts`); для двоичных `.mxl` выводится понятное информационное сообщение.
  - Добавлена нативная генерация пустой конфигурации 1C:EDT `initEmptyEdtConfiguration` (`edtMdoMutator.ts`, `edtCommands.ts`) и выделен чистый кэш метаданных `metadataCache.ts` (`metadataCache.node.ts`); все потребители (дерево метаданных, ER-граф, HTTP/Web-сервисы) переведены на нативные `edt*`-модули.

## [0.9.73] - 2026-12-14

### Новые возможности и улучшения
- **Волна 4B — Единый нативный `1C-AGY Studio` редактор свойств объектов МД и конфигурации (`100% 1C:EDT-first`, ADR-013):**
  - Новое чистое ядро 1C:EDT без зависимости от `vscode` (`edtObjectFieldTypes.ts`, `edtObjectRegistry.ts`, `edtObjectSchema.ts`, `edtObjectRules.ts`, `edtObjectAdapter.ts`), а также расширение `edtMdoParser.ts` и `edtMdoMutator.ts` (`<extension>` `propertyStates`, `standardAttributes`, CFE-поля `Configuration.mdo`, вложенные коллекции).
  - Единая панель `studioObjectEditorPanel.ts` + Webview-ресурсы `studio-object-editor.{html,css,js}` и `studio-object-widgets.js` (0 `innerHTML`, строгий CSP `nonce`, Workbench Header с бейджем `⚡ · Native EDT · <X> мс · Без JRE`, Undo/Redo, живой поиск, CFE-фильтр «Только изменённые», Master-Detail состава, TypePicker, LocalString, пикеры ссылок/матриц, пилюли `MdPropertyState`).
  - Палитра свойств (`src/features/properties/*`) и все потребители переведены на `edtObject*`, удалена legacy-ветка `md-sparrow` из `metadataPaletteSource.ts`.
  - Панели `dcsEditorPanel.ts`, `predefinedEditorPanel.ts`, `roleRightsPanel.ts` переведены на `agy-studio-ui.css`; удалены 11 устаревших донорских файлов (`metadataObjectEditSpec.ts`, `metadataObjectPropertiesPanel.ts`, `metadataSourcePropertiesPanel.ts`, `metadataObjectSectionProfiles.ts`, `metadataObjectPropertyProfiles.ts`, `metadata-object.*`, `metadata-source-properties.*`), доля собственного продакшн-кода выросла с `45.7%` до `52.4%`.
- **Сквозная поддержка светлой, тёмной и High Contrast тем VS Code во всём интерфейсе (`agyUiThemeCore.ts`, `agyUiTheme.ts`, `agy-studio-ui.css` + все 24 Webview-хоста):**
  - Живое переключение при смене темы VS Code (`onDidChangeActiveColorTheme`) без переоткрытия панелей для всех редакторов и представлений (свойства объекта/конфигурации, Навигатор метаданных, Палитра свойств, редактор форм, СКД, конструктор запросов, права ролей, предопределённые, ER-диаграммы, AGY Control Center, кластер, отладка, MXL и др.) + автотест `themeCoverage.node.ts`.

## [0.9.72] - 2026-12-11

### Новые возможности и улучшения
- **Единый Studio Webview-навигатор метаданных (`metadataNavigatorCore.ts`, `metadataNavigatorView.ts`, `metadata-navigator.*`, `agyUiThemeCore.ts`, `package.json`):**
  - Добавлена настройка `1c-agy-tools.metadata.navigatorMode` (`studio` по умолчанию | `native`) и команда быстрого переключения `1c-agy-tools.metadata.toggleNavigatorMode` в заголовке панели **«1С: Метаданные»**.
  - Реализован компактный Webview-навигатор `1C-AGY Studio` поверх `MetadataTreeDataProvider` (без дублирования парсеров и с ленивой подгрузкой узлов): всегда видимый поиск (`Ctrl+F`/`Esc`), быстрые фильтры-чипы по категориям (`Все`, `Справочники`, `Документы`, `Регистры`, `Отчёты и обработки`, `Общие`, `Расширения (CFE)`), встроенная выдвижная панель подсистем, цветные векторные SVG-иконки, hover-действия, контекстное меню, клавиатурная навигация и `Ctrl+Alt+T` (`revealInTree`).
  - В классическом режиме `native` панели поиска и фильтров (`metadata-search.html`, `metadata-filters.html`) приведены к единому стилю `agy-studio-ui.css` с живой синхронизацией темы.
- **Настраиваемая внешняя палитра свойств (`registerPropertiesFlow.ts`, `propertyPaletteView.ts`, `property-palette.html`, `metadataPaletteSource.ts`, `formViewerPanel.ts`):**
  - Добавлена настройка `1c-agy-tools.ui.propertyPaletteMode` (`beside` по умолчанию | `sidebar` | `disabled`) с условным отображением контейнера в Activity Bar.
  - Исправлен жизненный цикл `openBeside()` (`visible`, `Ctrl+S` через `registerFocusedSave`, `PROPERTY_PALETTE_FOCUSED`, `_onDidChangeVisibility`, заголовок панели) и добавлены `headerActions` («Открыть форму», «Открыть макет / СКД») в шапке палитры для форм и макетов.
  - В режиме `disabled` фоновое чтение отключено, а команда «Свойства» открывает визуальный редактор формы/макета или свойства объекта-владельца.
- **Свойства `<forms>` и `<templates>` в формате 1C:EDT (`.mdo`) (`edtMdoParser.ts`, `edtMdoMutator.ts`, `edtEnumCatalog.ts`, `metadataObjectPropertiesPanel.ts`, `childNodePropertiesSpec.ts`):**
  - Добавлены чтение и точечная мутация свойств форм (`formType`, `usePurposes`, `includeHelpInContents`, `extendedPresentation`, `explanation`) и макетов (`templateType`) прямо в `.mdo` объекта-владельца с сохранением `uuid`, `<help>` и без навязывания значений по умолчанию.

## [0.9.71] - 2026-12-11

### Новые возможности и улучшения
- **Дизайн-система `1C-AGY Studio UI` и живое переключение тем (`agyUiThemeCore.ts`, `agyUiTheme.ts`, `agy-studio-ui.css`, `package.json`):**
  - Введён единый слой визуального оформления `1C-AGY Studio UI` с поддержкой тёмной, светлой и высококонтрастной тем VS Code и live-обновлением панелей (`agyThemeChanged`) без переоткрытия.
  - Добавлены 3 настройки в раздел параметров расширения: `1c-agy-tools.ui.visualStyle` (`agy-studio` | `classic`), `1c-agy-tools.ui.accentTheme` (`teal-indigo` — Изумрудно-бирюзовый / Техно-индиго по умолчанию | `amber-1c` — 1С-Янтарный) и `1c-agy-tools.formEditor.layoutPreset` (`studio` | `edt-classic`).
- **Редактор форм `Studio` и Палитра свойств (`formViewerPanel.ts`, `form-viewer.*`, `propertyPaletteView.ts`, `property-palette.html`):**
  - Новая 4-колоночная раскладка `studio` по умолчанию: левый 52px док-рейл (`#studioDockRail`), перестраиваемый левый док со сплиттером (`--studio-dock-w`) и spring-loaded Drag & Drop на вкладке элементов, центральный холст Такси и правая Палитра свойств — с переключением в `edt-classic` в 1 клик (`#layoutPresetBtn`).
  - Добавлены живой телеметрический бейдж и поповер `⚡ · Native EDT · <X> мс · Без JRE` (`#engineBadge`/`#enginePopover`), строка навигации (`#formBreadcrumbs`), нижняя статус-панель (`#formStatusBar`) и фильтры инспектора (`All`/`Modified`/`Events`) при 100% сохранении существующих DOM `#id` и классов `pv-*`.
- **Единый Workbench Header и Studio UI во всех визуальных редакторах:**
  - Обновлены Редактор СКД (`dcsEditorPanel.ts`, `dcs-editor.*`), Конструктор запросов (`queryBuilderHost.ts`, `query-builder.*`), Свойства объекта метаданных с адаптивной вертикальной навигацией `.mo-workspace` 220px (`metadataObjectPropertiesPanel.ts`, `metadata-object.*`), Редактор прав ролей (`roleRightsPanel.ts`, `role-rights.*`) и Редактор предопределённых элементов (`predefinedEditorPanel.ts`, `predefined-editor.*`).

## [0.9.70] - 2026-12-11

### Новые возможности и улучшения
- **Визуальный редактор условного оформления и настроек динамического списка (Wave 3A — `edtConditionalAppearance.ts`, `edtDynamicListSettings.ts`, `formViewerPanel.ts`, `form-viewer.*`):**
  - Нативные TypeScript-парсеры, сериализаторы и мутаторы для `ConditionalAppearance.dcssca` (`<conditionalAppearance>`) и `Attributes/<Name>/ExtInfo/ListSettings.dcss` (`<listSettings>`).
  - Вкладки в редакторе формы для редактирования правил условного оформления (отбор, оформляемые параметры `BackColor`/`TextColor`/`Font`/`Format`/`Visible`/`Enabled`/`ReadOnly`/`Title`/`MarkIncomplete`/`MarkNegatives`/`Show`, область применения) и настроек динамического списка (выбор полей, отбор, сортировка, группировки) с живым предпросмотром на канве Такси и в колонках списка.
- **Командный интерфейс формы (Wave 3B — `edtCommandInterface.ts`, `formViewerPanel.ts`, `form-viewer.*`):**
  - Нативный парсер и мутатор секции `<commandInterface>` (`navigationPanel`, `commandBar`, стандартные и пользовательские группы «Перейти» / «Создать на основании» / «Отчёты» / «Сервис», ролевая видимость `<userVisible>`/`<for>`).
  - Отдельная вкладка «Командный интерфейс» в редакторе формы с управлением видимостью, автопозиционированием, группировкой, параметрами команд, Drag & Drop и отображением командного интерфейса на превью Такси.
- **Редактор заимствованных форм расширений CFE `AdoptedFormEditorPage` (Wave 3C — `edtCfeFormEngine.ts`, `formViewerPanel.ts`, `form-viewer.*`):**
  - Детектор заимствованных CFE-форм (`detectCfeExtensionForm` для `BaseForm/Form.form`, `<baseForm>` и `.mdo` `objectBelonging=Adopted` без ложных срабатываний на собственные формы расширений) и diff-движок `computeCfeFormDiff` по элементам, реквизитам, командам, параметрам и событиям.
  - Интерактивное заимствование (`borrowEntity`), сброс (`resetEntity`), удаление из расширения (`unadoptEntity`) и атомарная синхронизация перехватов `<callType>` (`Before` / `After` / `Override` / `ChangeAndValidate`) между `Form.form` и `Module.bsl`.
- **Полный нативный TypeScript-движок 1C:EDT без Java / `md-sparrow` (Wave 3D — `edtFormParser.ts`, `edtFormPropertyDict.ts`, `edtMdoParser.ts`, `edtMdoMutator.ts`, `edtMetadataTree.ts`, `edtSupportRules.ts`, `edtEnumCatalog.ts`, `edtSubsystemCmi.ts`, `edtErGraph.ts`):**
  - Нативный Clean-Room парсер `Form.form` (`parseEdtFormFile`), словарь свойств элементов формы, парсер/мутатор `.mdo`, индексатор дерева метаданных (`buildEdtProjectMetadataTree`), правила поддержки `Configuration.distr`, каталог перечислений, редактор командного интерфейса подсистем `CommandInterface.cmi` и построитель ER-графа (`buildEdtErGraph`).
  - Для проектов в формате 1C:EDT зависимость от Java/JRE и `md-sparrow` полностью устранена; `md-sparrow` сохранён только как fallback для legacy-проектов Конфигуратора (`Configuration.xml`, `Ext/Form.xml`) и табличных документов `.mxl`.

## [0.9.69] - 2026-12-11

### Новые возможности и улучшения
- **Нативный редактор СКД и `QlDcs` (`edtDcsModel.ts`, `edtQueryBuilder.ts`, `dcsEditorPanel.ts`, `dcs-editor.*`):**
  - Полный отказ от Java-донора `md-sparrow` в редакторе СКД: нативный TypeScript-парсер, валидатор и точечный XML-мутатор для `Template.dcs` и `Ext/Template.xml` с поддержкой `DataSetQuery`, `DataSetObject`, `DataSetUnion`, CRUD связей наборов, вычисляемых полей, ресурсов и параметров.
  - Встроенный Конструктор запросов с поддержкой `QlDcs` (`{ВЫБРАТЬ}`, `{ГДЕ}`, `{ХАРАКТЕРИСТИКИ}`, `{ЛЕВОЕ СОЕДИНЕНИЕ}`, параметры ВТ `{...}`, `ДОБАВИТЬ`/`ADD`, `ГРУППИРУЮЩИМ НАБОРАМ`, `ИНДЕКСИРОВАТЬ ПО НАБОРАМ`) и автозаполнением полей из запроса.
- **Модальный и вкладочный режимы Конструктора запросов (`queryBuilderHost.ts`, `queryBuilderPanel.ts`, `package.json`):**
  - Добавлена настройка `1c-agy-tools.queryBuilder.openMode` (`"modal"` по умолчанию, `"tab"`, `"beside"`).
  - Реализованы полноэкранный модальный оверлей в СКД и Динамических списках, сфокусированная модальная вкладка с возвратом фокуса из `.bsl`, кнопка «Открыть во вкладке» и общий фрагмент `query-builder-body.html`.
- **Команды, кнопки и Drag & Drop в Визуальном редакторе форм (`edtFormItemMutator.ts`, `edtFormCommandMutator.ts`, `edtFormPropertyMutator.ts`, `edtFormCommandsCatalog.ts`, `formViewerPanel.ts`, `form-viewer.*`):**
  - Исправлен обход `AutoCommandBar` и дочерних кнопок (`AUX_CONTAINER_TAGS`): кнопки и группы внутри командных панелей теперь полноценно редактируются, перемещаются и удаляются.
  - Добавлены пикеры `CommandName` и `Picture`, захват `Shortcut`, редактирование `FunctionalOptions` на командах, каскадное переименование `Form.Command.*`, фикс вложенного `<picture>`, перенос команды на кнопку и Drag & Drop команд из всех 3 подвкладок на дерево элементов и холст Такси с валидацией контейнеров.
- **EDT-диалог создания обработчиков команд и событий (`bslRegionInserter.ts`, `edtFormEventMutator.ts`, `formViewerPanel.ts`):**
  - Быстрый диалог создания обработчиков (`1`/`2`/`3` + `Enter`) с режимами `&НаКлиенте`, `&НаКлиенте` + `&НаСервереБезКонтекста`, `&НаКлиенте` + `&НаСервере`, поддержкой CFE `callType`, умной вставкой в стандартные `#Область ... #КонецОбласти` и исправлением маршрутизации `extInfo`-событий и самозакрывающегося `<extInfo/>`.
- **Палитра свойств и UX Визуального редактора (`propertyPaletteView.ts`, `property-palette.html`, `edtFormValidator.ts`):**
  - Обеспечен паритет внешней и встроенной палитр (16 типов контролов, многоязычный `LocalString` без потери других языков, `Color`/`Font`/`Format`/`ChoiceParameters`/`TypeRestriction`, `Ctrl+S`, двусторонняя синхронизация `paletteApplied`).
  - Добавлены живой валидатор форм (`edtFormValidator.ts`), D&D элементов/реквизитов на холсте Такси, стек Undo/Redo (до 50 шагов), горячие клавиши (`Del`, `F2`, `F12`, `Insert`, `Alt+Up/Down`, `Ctrl+F`) и исправлен преждевременный возврат при `!supportEnabled()`.

## [0.9.68] - 2026-12-10

### Улучшения
- **межредакторное хранилище / Antigravity IDE (`sharedStorageCore.ts`, `githubReleaseLoader.ts`, `mdSparrowBootstrap.ts`, `agyControlCenterProvider.ts`):**
  - Введён единый каталог компонентов `~/.1c-agy-tools` (`~/.1c-agy-tools/components` и `~/.1c-agy-tools/agy-venv`) для совместного использования между VS Code, Antigravity IDE, Cursor и другими форками (с изоляцией в `ExtensionMode.Test`).
  - Добавлен автоподхват уже созданного Python `.venv` и кэша компонентов (`Vanessa Automation`, `VanessaExt`, `Portable JRE`, `md-sparrow`, `onec-debug-adapter`, `ovm`, `allure`) из соседних IDE (`Code`, `Antigravity`, `Antigravity IDE`, `Cursor`, `VSCodium`) на месте, без повторного скачивания.
  - В карточке статуса `Vanessa / VanessaExt` в AGY Control Center учитываются также пути из `.env` (`VANESSA_AUTOMATION_EPF`, `VANESSA_EXT_PATH`) и настроек `1c-agy-tools.components.path.*`.
  - Добавлены модульные тесты `sharedStorageCore.node.ts`.

## [0.9.67] - 2026-12-10

### Исправления
- **совместимость / Antigravity IDE (`package.json`, `package-lock.json`):**
  - Минимальная версия движка `engines.vscode` понижена с `^1.125.0` до `^1.107.0`, а `@types/vscode` синхронно зафиксирован на `1.107.0` — устранена ошибка установки `.vsix` в Antigravity IDE (`VS Code 1.107.0`).
  - Добавлен регрессионный тест `manifestCompat.node.ts`, проверяющий совместимость `engines.vscode` с Antigravity IDE (`1.107.0`) и соответствие `@types/vscode <= engines.vscode`.

## [0.9.66] - 2026-12-10

### Исправления
- **mcp / `runtime_1c` (`mcp_1c_runtime_server.py`):**
  - В декораторе `_safe_runtime_tool` исправлены `wrapper.__annotations__["return"] = str` и `wrapper.__signature__` (сброс `return_annotation=str` поверх `__wrapped__`), что устраняет `pydantic_core.ValidationError` в `MCPServer` SDK v2 при вызове любого из 9 инструментов `runtime_1c`.

### Улучшения
- **agy / установщик Python `.venv` (`agyCore.ts`, `agyControlCenterProvider.ts`, `INSTRUCTIONS.md`):**
  - Введена модульная установка Python-зависимостей через `resolvePythonVenvPackages()`: базово устанавливается официальный MCP SDK с фиксацией мажорной версии `mcp>=1.2,<3`, пакеты `psycopg2-binary` и `sentence-transformers` ставятся только при включённом модуле `rag_1c` (или явной настройке RAG), а `natasha` — только при включённых `data_1c` и `DATA_IB_ANONYMIZE_NER`.
  - В `resources/agy-plugin/INSTRUCTIONS.md` убрано ошибочное упоминание стороннего `fastmcp` и документирована модульная установка зависимостей.

## [0.9.65] - 2026-12-10

### Исправления
- **mcp / `runtime_1c` (`mcp_1c_runtime_server.py`):**
  - Добавлена поддержка импорта `mcp.server.mcpserver.MCPServer` (MCP SDK v2, используемый в изолированном `.venv` расширения `1c-agy-tools`) с плавным fallback на `mcp.server.fastmcp.FastMCP` и оффлайн-стаб для юнит-тестов.

## [0.9.64] - 2026-12-10

### Исправления
- **mcp / `runtime_1c` (`mcp_1c_runtime_server.py`):**
  - В `_quote_edt_arg()` добавлена принудительная нормализация `\` → `/` для объектов `Path` / `PurePath` и на POSIX/Linux (`ubuntu-latest`), устранена несовместимость `PosixPath.as_posix()` при проверке Windows-путей в `test_mcp_1c_runtime_server.py`.

## [0.9.63] - 2026-12-10

### Исправления
- **mcp / `runtime_1c` (`mcp_1c_runtime_server.py`):**
  - Исправлен `runtime_1c_validate_edt()`: передаётся несуществующий до запуска путь отчёта `.tsv`, используется `--project-name-list` после идемпотентного импорта проекта (и базовой конфигурации для CFE), добавлены детектирование ошибок `1cedtcli` в persistent-сессии (`EdtSessionManager`), проверка `exit_code` + наличия `.tsv` (устранён ложноположительный `ok: true`) и исправлено экранирование в `_quote_edt_arg()`.
  - Исправлен `runtime_1c_run_vanessa()`: структура `VAParams.json` синхронизирована с `vanessaConfigBuilder.ts` (`ДелатьОтчетВФорматеjUnit`, вложенный `ОтчетJUnit.КаталогВыгрузкиJUnit`, `ДелатьЛогВыполненияСценариевВТекстовыйФайл`, `ИмяФайлаЛогВыполненияСценариев`, `ПутьКВнешнейКомпоненте`, `ИспользоватьКомпонентуVanessaExt`, `КлиентТестирования`, флаг `/TESTMANAGER`).
  - Исправлен `runtime_1c_load_changes()`: добавлено автообнаружение multi-repo корней (`DEMOAI27/cfg`, `DEMOAI27/cfe/osn`), `-c core.quotepath=false` + декодирование октальных UTF-8 путей для кириллицы, реальное чтение `.1cpt/changed-files.txt` в режиме `changed_list`, поддержка CFE staging-экспорта, сохранение git-статусов (`A`/`??`), унифицированный формат `-listFile` (UTF-8 BOM, CRLF) и полный маппинг EDT → XML (`CommonForms`, модули `Configuration`, `Roles/Rights.rights`, `Predefined.xml`, `Templates`).
  - Исправлены `FileLock` (ограниченный retry-цикл и проверка `(pid, host, startedAt)` при снятии блокировки), `RUNTIME_1C_ALLOWED_DBS` по `canonical_ib_key` и разбор файловых путей Windows/UNC/POSIX в `parse_ib_connection_args()`.
- **configuration & testing (TS):**
  - В `repoSyncCore.ts` (`parseIbConnectionArgs`) и `incrementalSyncCore.ts` (`canonicalConnectionKey`, `parseAllowedDbs`, `assertSafeDevIbConnection`, `isStandaloneEditableModulePath`) обеспечен 100% паритет с `mcp_1c_runtime_server.py`.
  - В `incrementalSync.ts`, `edtBridgeRunner.ts` и `edtRunner.ts` обновлена таблица маппинга EDT → XML, добавлено сохранение git-статуса для EDT-групп, поддержка `EDT_CLI_PATH` из `.env` при автоэкспорте и эскалация `SIGKILL` на Linux (`killSpawnTree` / `cancellableProcess.ts`).
  - В `yaxunitDirectCore.ts`, `yaxunitAdapter.ts`, `testController.ts` и `testCommands.ts` подключены межпроцессная блокировка `.1cpt/locks/` и `RUNTIME_1C_ALLOWED_DBS`, очистка устаревшего `exitCodePath`, чтение `readYaxunitExitCode` при отсутствии отчёта и расширенное маскирование секретов.
- **ci & tests:**
  - В `.github/workflows/ci.yml` добавлен автоматический прогон Python-тестов `mcp_1c_runtime_server.py` на `ubuntu-latest` и `windows-latest`, включая кросс-языковой тест паритета TS ↔ Python.

## [0.9.62] - 2026-12-10

### Исправления
- **mcp / `runtime_1c` (`mcp_1c_runtime_server.py`):**
  - Исправлено чтение `.env` через `AGY_PROJECT_ENV` / `ENV_FILE` / `ENV_PATH` в `resolve_project_root()` и динамической загрузке `load_local_dotenv(root)` (убрано залипание глобального `_DOTENV_CACHE` при смене `.env` или `workspace_root`, параметр `root` передаётся во все 9 инструментов).
  - В `_parse_dotenv_file()` добавлено чтение `utf-8-sig` (срез BOM), однопроходное разэкранирование `\\`, `\"`, `\n`, `\r`, `\t` для строк подключения 1С и Windows-путей в двойных кавычках, а также отсечение inline `#`-комментариев.
  - В `runtime_1c_run_vanessa()` исправлен `NameError` (`ordinary_app`, `thin` → `client_bin`) и добавлен `_resolve_vanessa_epf()` для автопоиска `vanessa-automation*.epf` / `*.epf`, когда в `VANESSA_AUTOMATION_EPF` указан каталог кэша.
  - В `runtime_1c_status()` добавлены диагностические поля `env_file` и `resolved_vanessa_epf`.
- **agy / AGY Control Center и `.env` (`agyCore.ts`, `agyControlCenterProvider.ts`, `agy-control-center.html`):**
  - Исправлен критичный баг в `readProjectEnv()`: теперь читаются все 9 ключей `runtime_1c` (`DEV_IB_CONNECTION`, `DEV_IB_USER`, `DEV_IB_PASSWORD`, `ONEC_BIN_PATH`, `EDT_CLI_PATH`, `PROTECTED_IB_PATTERNS`, `RUNTIME_1C_ALLOWED_DBS`, `RUNTIME_1C_EDT_PERSISTENT`, `YAXUNIT_CONFIG_PATH`), что исключает их затирание при сохранении или установке плагина и корректно активирует `runtime_1c` в режиме `auto`.
  - Убрана гонка при нажатии «Установить / обновить `1c-agy-plugin` в 1 клик»: настройки `.env`, параметры VS Code/Antigravity (`settings`) и установка плагина выполняются последовательно в одном сообщении.
  - Добавлены поля `RUNTIME_1C_ALLOWED_DBS`, `RUNTIME_1C_EDT_PERSISTENT` и кнопка **«Проверить runtime_1c (статус и ИБ)»** на вкладку плагина.
- **ci / Исправление инвариантов манифеста и кроссплатформенных тестов:**
  - Настройка `1c-agy-tools.test.yaxunit.configPath` приведена к единому стандарту именования путей `1c-agy-tools.test.path.yaxunitConfig` (`package.json`, `testCommands.ts`, `yaxunitAdapter.ts`, `docs/testing.md`).
  - Настройка `1c-agy-tools.incrementalSync.autoExportEdt` добавлена в `capabilities.untrustedWorkspaces.restrictedConfigurations`; у команды `1c-agy-tools.debug.copyAgentSnapshot` убран повтор слова категории в заголовке (`«Скопировать стек для агента»`).
  - В `identifiers.test.ts` добавлен домен `configuration`, в `metadataTreeView.test.ts` обновлены ожидаемые токены `mdHasPredefined` и `mdRoleRights`, `cfeAdoptCore.node.ts` переведён на кроссплатформенный путь `os.tmpdir()`, а `predefinedSpec.node.ts` отвязан от внешнего каталога `DEMOAI27`.

## [0.9.61] - 2026-12-10

### Новые возможности и надёжность промышленного уровня
- **mcp / Новый оригинальный MIT Clean-Room MCP-сервер `runtime_1c` (`mcp_1c_runtime_server.py`):**
  - Добавлен опциональный MCP-сервер `runtime_1c` в составе `1c-agy-plugin` с 9 инструментами: `runtime_1c_status`, `runtime_1c_check_connection`, `runtime_1c_validate_edt`, `runtime_1c_check_syntax` (`/CheckConfig`), `runtime_1c_load_changes` (`-partial -listFile -Format Hierarchical`), `runtime_1c_run_yaxunit`, `runtime_1c_run_vanessa`, `runtime_1c_build_artifact` (`.cf`/`.cfe` в изолированной ИБ с SHA-256) и `runtime_1c_read_debug_snapshot`.
  - Реализованы кросс-платформенные межпроцессные блокировки `.1cpt/locks/`, отслеживание поколения `/GetConfigGenerationID` в `.1cpt/ib-state/`, постоянная интерактивная сессия `1cedtcli` (`RUNTIME_1C_EDT_PERSISTENT`), жёсткий белый список/блокировки `*-STR` / `SYNC_IB_CONNECTION` / `PROTECTED_IB_PATTERNS` / `RUNTIME_1C_ALLOWED_DBS`, принудительное завершение дерева процессов по таймауту, маскирование секретов, JSONL-аудит логов и полная поддержка headless Linux через `xvfb-run -a`.
  - Интеграция с `moduleAvailability.ts`, `agyCore.ts`, `collectEnvironmentSummary.ts`, настройкой `1c-agy-tools.modules.runtime.enabled` и панелью **«1C: AGY Фабрика & Настройка»**.
- **testing / Нативный прямой (`direct`) запуск YAxUnit без `vrunner` и OneScript (`yaxunitAdapter.ts`, `yaxunitDirectCore.ts`, `testCommands.ts`):**
  - Значение `1c-agy-tools.test.yaxunit.runner` по умолчанию переведено на `"direct"`: запуск напрямую через `1cv8c` / `1cv8` (или `xvfb-run -a` на headless Linux) с автогенерацией JSON-конфига `/C RunUnitTests=...`, считыванием `exitCode`, принудительным таймаутом дерева процессов и выводом хвостов `yaxunit.log` / `/Out` при отсутствии отчёта (режим `"vrunner"` сохранён как явный fallback).
  - Добавлены настройки `1c-agy-tools.test.yaxunit.configPath`, `ordinaryApp` и `timeoutSeconds`.
- **configuration / Усиление инкрементальной синхронизации и межпроцессной защиты ИБ (`ibExecutionGuard.ts`, `incrementalSyncCore.ts`, `incrementalSync.ts`):**
  - Перевод частичной загрузки на официальный формат 8.3.27 `/LoadConfigFromFiles <dir> -partial -listFile <file> -Format Hierarchical` (UTF-8 BOM), отключение `-updateConfigDumpInfo` по умолчанию (`1c-agy-tools.incrementalSync.updateConfigDumpInfo`), разделение загрузки XML и `/UpdateDBCfg -Dynamic-` в два отдельных процесса, поддержка `PROTECTED_IB_PATTERNS`, автоэкспорт изменённых проектов 1C:EDT в staging-каталог, подтверждение при удалениях, контроль `GetConfigGenerationID` и завершение дерева дочерних процессов по таймауту или отмене.

## [0.9.60] - 2026-12-09

### Новые возможности
- **metadata / Визуальный редактор прав ролей (`Rights.rights` / `Ext/Rights.xml`) и RLS (`1c-agy-tools.metadata.openRoleRights`):**
  - Реализована полная матрица 70 прав платформы 8.3.27 по всем видам объектов метаданных с порядком отображения и каскадными зависимостями (`roleRightsSpec.ts`), lossless XML парсер/сериализатор с поддержкой ограничений доступа RLS и шаблонов ограничений (`roleRightsXml.ts`) и двухпанельная Webview-панель с поиском, фильтрами «Только с правами» / «Только с RLS», массовыми операциями, встроенным редактором условий/полей RLS и сохранением по `Ctrl+S`.
- **metadata / Полиморфный редактор предопределённых элементов (`1c-agy-tools.metadata.openPredefined`):**
  - Поддержка Справочников, Планов видов характеристик, Планов счетов (вид счёта, забалансовый, порядок, признаки учёта, виды субконто, подсчета) и Планов видов расчёта в форматах 1C:EDT (точечная lossless-мутация блока `<predefined>` в `.mdo`) и XML-выгрузки Конфигуратора (`Ext/Predefined.xml`) с live-валидацией имён, кодов, уникальности и глубины иерархии.
- **extensions / Нативное заимствование объектов с выбором модулей и генератор перехвата методов BSL (`1c-agy-tools.cfe.adoptObjectWithModules`, `1c-agy-tools.cfe.interceptMethod`):**
  - Идемпотентное нативное заимствование объектов основной конфигурации (включая формы `BaseForm/Form.form`) в CFE-расширение 1C:EDT с выбором модулей и сохранением `Checked`/`Extended`-свойств без обязательного `md-sparrow`.
  - Контекстный генератор перехвата процедур и функций BSL (`&Перед`, `&После`, `&Вместо` с `ПродолжитьВызов` / `Ждать ПродолжитьВызов`, `&ИзменениеИКонтроль` с копией тела и `#Вставка`/`#КонецВставки`), с проверкой запрета `&Перед`/`&После` для функций, разрешением коллизий имён и автозаимствованием объекта/модуля.
- **debug / Инспектор коллекций, «Рассчитать значение» (`Ctrl+Alt+E`), вкладка «Процедуры» в замере и автоснимок стека:**
  - Расширен просмотр переменных отладки (`1c-agy-tools.debug.showVariableInWindow`) и добавлено окно `1c-agy-tools.debug.evaluateExpression` (`Ctrl+Alt+E`) с табличным инспектором `ТаблицаЗначений`, `ДеревоЗначений`, `Структура`, `Соответствие`, `Массив`, `СписокЗначений`, `МенеджерВременныхТаблиц`, историей выражений, выбором кадра стека, пагинацией по 200 строк, хлебными крошками и экспортом в CSV / JSON / Markdown.
  - В панель результатов замера производительности (`measureResultsPanel.ts`, `measure-results.html`) добавлена вкладка **«Процедуры»** с агрегацией по методам BSL и строгим CSP nonce без `innerHTML`.
  - Добавлен автоматический файловый снимок стека и переменных верхнего кадра при останове (`.1cpt/debug-snapshot.json` и `%TEMP%/1c-agy-debug-snapshot.json`) и команда `1c-agy-tools.debug.copyAgentSnapshot` для передачи контекста отладки AI-агентам без открытия локальных MCP-портов.
- **editors / Улучшения Дизайнера форм, Конструктора запросов и закладки BSL:**
  - В Дизайнер форм (`form-viewer`) добавлены пресеты разрешения экрана (`1280×1024`, `1366×768`, `1920×1080`, `1024×768`, мобильный `390×844`) и масштабирование (`75%`–`150%`) с сохранением состояния.
  - В Конструктор запросов (`edtQueryBuilder`, `queryBuilderPanel`) добавлены пакеты запросов (`ПОМЕСТИТЬ` / `УНИЧТОЖИТЬ` с подстановкой ВТ предыдущих пакетов в дерево БД), вкладки «Объединения», «Индексы», «Итоги», «Пакет запросов» и справочник функций языка запросов со вставкой по двойному клику.
  - Добавлены закладки в BSL-редакторе (`Alt+F2` переключить, `F2` / `Shift+F2` навигация, очистка) с SVG-маркером в gutter, сохранением в `workspaceState` и автоматическим сдвигом при редактировании текста.
- **configuration / Инкрементальная загрузка изменённых файлов по Git diff / `.1cpt/changed-files.txt` (`1c-agy-tools.configuration.loadChangedFiles`, `showChangedFiles`, `clearChangedFilesList`):**
  - Нативный сбор изменённых 1С-файлов из `git status` / `git diff` (с корректным декодированием октальных UTF-8 путей) и списка `.1cpt/changed-files.txt`, загрузка через `1cv8 DESIGNER /LoadConfigFromFiles -files` без `vrunner`/`oscript`, с жёсткой защитой от подключения к сервисным базам Хранилища (`*-STR` / `SYNC_IB_CONNECTION`) и маскированием паролей в логах.
- **docs / Актуализация документации под `v0.9.60` и Open-Source Attribution:**
  - Обновлены `README.md`, страницы `docs/` и шаблон GitHub Release notes под все новые возможности `v0.9.60`; в `README.md` добавлен раздел «Происхождение и благодарности (Open-Source Attribution)» с указанием исходного проекта `yellow-hammer/vscode-1c-platform-tools` (MIT) и open-source компонентов экосистемы 1С.

## [0.9.59] - 2026-12-08

### Исправления, безопасность и CI
- **ci / Сохранение POSIX-бита исполняемости (`100755`) при публикации в GitHub:** в `scripts/publish-github.mjs` добавлено восстановление режима `100755` (`git update-index --chmod=+x`) для исполняемых файлов индекса при сборке дерева с Windows; в `executableLookup.node.ts` добавлена страховка прав `0o755` на POSIX.
- **security / Workspace Trust (`restrictedConfigurations`):** усилены ограничения в недоверенных рабочих областях для настроек `components.path.vanessaAutomation`, `components.path.vanessaExt`, `test.vanessa.runner`, `element.path` и `modules.agyPlugin.path`; удалена устаревшая запись `vrunner.path.executable`.
- **manifest / Согласование ключей настроек, категорий и walkthrough:** настройка `1c-agy-tools.sppr.exchangePath` переименована в `1c-agy-tools.sppr.path.exchange` по стандарту `.path.<name>`, категория команд `1С: AGY-DEV` приведена к единому кириллическому префиксу `1С: `, уточнён заголовок `properties.openBeside`, добавлен скриншот `walkthrough/images/step17.png` для шага 17 и актуализированы инвариантные тесты Extension Host.

## [0.9.58] - 2026-12-08

### Очистка и гигиена публикации
- **hygiene / Разделение публичных и локальных правил проверки:** локальные проектные правила сканера вынесены в `.hygiene-local.json` (исключён из GitHub и `.vsix`), а `scripts/check-public-hygiene.mjs` очищен от внутренних маркеров и дополнен проверкой на технические ссылки в комментариях и документации.
- **cleanup / Приведение комментариев, переменных окружения и документации к единому стандарту `1C-AGY Tools`:** очищены устаревшие переменные окружения токена (оставлена `AGY_GITHUB_TOKEN`), технические комментарии исходников, `README.md`, `CHANGELOG.md` и `docs/form-editor.md`.

## [0.9.57] - 2026-12-07

### Документация, визуальные гайды и публикация релизов
- **docs / Флагманские визуальные руководства и Zero-OneScript акцент:**
  - Добавлены подробные иллюстрированные руководства по [Редактору управляемых форм `Form.form` и палитре свойств EDT](docs/form-editor.md) (темы 1С:Такси, Drag & Drop, 14 типов элементов, 4-вкладочный «Динамический список», редактор типов, права по ролям и 24 события корня `Форма`) и [6-вкладочному Конструктору запросов в `.bsl` и формах](docs/query-builder.md) (`Ctrl+Alt+Q`, `CodeAction`, `CodeLens`, виртуальные таблицы и обработка результата).
  - Полностью переработаны `README.md`, `docs/index.md`, `docs/getting-started.md`, `docs/metadata.md`, `docs/components.md`, `docs/testing.md`, `docs/tools.md` и остальные страницы `docs/` + `walkthrough/`: убран акцент на обязательный OneScript / OVM / `vrunner` (legacy-режим вынесен в краткие опциональные примечания).
  - Добавлено 22 актуальных скриншота (1920×1080) и 6 анимированных GIF-демонстраций в `docs/images/`, полностью заменены устаревшие скриншоты в `walkthrough/images/step1..16.png`, `resources/treeview-screenshot.png` и `docs/images/keyboard-shortcuts.png` (удалена неиспользуемая папка `resources/badges/`).
- **release / Автоматизация публикации `.vsix` в GitHub Releases и `AGY_GITHUB_TOKEN`:**
  - Добавлен скрипт `scripts/publish-github-release.mjs` и npm-команда `npm run release:github` для автоматической публикации тегов и прикрепления собранного `1c-agy-tools-<version>.vsix` с SHA-256 и описанием из `CHANGELOG.md` в GitHub Releases без зависимости от `gh` CLI.
  - В `src/shared/githubToken.ts` и `src/shared/githubReleaseLoader.ts` переведён выбор токена из окружения на `AGY_GITHUB_TOKEN`.

## [0.9.56] - 2026-12-07

### Новые возможности
- **modularity / Управляемая модульность и graceful degradation:**
  - Добавлены настройки `1c-agy-tools.modules.rag.enabled`, `1c-agy-tools.modules.techlogCh.enabled`, `1c-agy-tools.modules.dataConnector.enabled`, `1c-agy-tools.modules.repoSync.enabled` (режимы `"auto"` | `"enabled"` | `"disabled"`) и `1c-agy-tools.modules.agyPlugin.path` для подключения расширенных/Pro-версий плагина.
  - В Центре управления AGY (`agyControlCenterProvider`) и `agyCore` добавлены статусные карточки модулей, условная регистрация MCP-серверов (`rag_1c`, `data_1c`, `techlog_ch`) с автоматическим удалением отключённых секций и генерация случайного `PGPASSWORD` вместо жёсткого значения.
  - Все 3 MCP-сервера (`mcp_pgvector_server.py`, `mcp_techlog_ch_server.py`, `mcp_1c_data_server.py`) и промпты агентов (`AGENTS.md`, `1c-functional-architect`, `1c-expert-tech`, `rag-search`) переведены на безопасный режим деградации: при отсутствии конфигурации или зависимостей возвращается структурированный JSON (`not_configured` / `disabled` / `unavailable`) без падения агентов; добавлены инструменты `rag_1c_status` и `onec_data_status`.
- **components / Публичный режим по умолчанию:**
  - `1c-agy-tools.components.source` по умолчанию переключён на `"github"`, `1c-agy-tools.components.gitlabBaseUrl` очищен (`""`) с поддержкой переменных окружения `AGY_COMPONENTS_SOURCE` / `AGY_GITLAB_BASE_URL` и автоматическим откатом на GitHub при пустом URL GitLab (режим корпоративного GitLab полностью сохранён).
- **docs / Новая документация и панель «Помощь и поддержка»:**
  - Все ссылки панели «Помощь и поддержка» переведены на `https://github.com/fsdolab/1c-agy-tools`; пункт «Стать спонсором» переименован в «Pro-модули / Поддержка проекта».
  - Переписаны `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` и сайт документации VitePress (`docs/getting-started.md`, `docs/modules-architecture.md`, `docs/pro-modules.md`, `docs/ai-mcp.md`, `docs/security-and-env.md`, `docs/repo-sync.md`, `docs/components.md`).
  - В «Скопировать сводку окружения» добавлены версия `1c-agy-plugin` и безопасный статус опциональных модулей (без секретов).
- **ci / Гигиена и двойная публикация (GitLab + GitHub):**
  - Добавлены сканер `scripts/check-public-hygiene.mjs` (проверка секретов, `.env` и внутренних данных), список исключений `.github-exclude.json` и скрипт безопасной публикации чистого среза `scripts/publish-github.mjs` (`github-public` → `github/main`).
  - Обновлены воркфлоу `.github/workflows/ci.yml`, `docs.yml`, `release.yml` (добавлен гейт `npm run check:hygiene -- --public`), удалён устаревший `platform-odata.yml`.

### Исправления и очистка
- **branding / Унификация идентификаторов и ресурсов `1C-AGY Tools`:** исправлены устаревшие идентификаторы команд, контекстов и представлений (`1c-agy-tools-*`, `agyTools.*`, `AgyToolsApi`), удалены неиспользуемые шаблоны `FUNDING.yml`, `.cursor/`, `resources/brand/`, `docs/external-docs.json`, `scripts/sync-docs.mjs` и устаревшие команды `skills.*`.
- **security / Санитизация:** удалены жёсткие упоминания внутренних IP-адресов, баз и локальных путей из шаблонов, тестов и документации; `edtFormAttributeMutator.node.ts` переведён на самодостаточную временную фикстуру.

## [0.9.55] - 2026-12-05

### Изменения и улучшения
- **components / Переход на собственный GitLab (с сохранением режима GitHub):**
  - В настройки добавлены `1c-agy-tools.components.source` (`"gitlab"` | `"github"`), `1c-agy-tools.components.gitlabBaseUrl` и `1c-agy-tools.components.gitlabProjects`.
  - В `githubReleaseLoader` и `componentSourceCore` реализована поддержка GitLab Releases API v4 (с опциональным `AGY_GITLAB_TOKEN` / `GITLAB_TOKEN`) для всех 7 компонентов реестра (`onec-debug-adapter`, `md-sparrow`, `Portable JRE`, `Vanessa Automation`, `VanessaExt`, `Allure`, `OVM`) и `YAxUnit`.
  - Режим `github` (GitHub Releases + Adoptium) полностью сохранён для переключения через настройки и будущей публикации на GitHub.
- **skills / Очистка устаревших команд AI-скиллов:**
  - Удалены все 6 команд категории «1С: Навыки для AI» (`1c-agy-tools.skills.*`), `skillsCommands.ts` и неиспользуемая папка `resources/skills/` (проект использует встроенную фабрику агентов `1c-agy-plugin`).

## [0.9.54] - 2026-12-05

### Исправления и улучшения
- **metadata / Подключение расширений к 1С:EDT и каталог `cfe/`:**
  - В контекстное меню расширения в дереве «1С: Метаданные» добавлена команда **`Подключить к рабочей области 1С:EDT`** (`1c-agy-tools.metadata.registerEdtProject`), а в предупреждении о занятой рабочей области появилась кнопка **`Повторить подключение`**.
  - В `extensionProjectDir()` добавлена проверка папки `cfe/` наряду с `src/cfe` — новые расширения в рабочей области с папкой `cfe/` создаются в `cfe/<БазовыйПроект>.<Имя>`, а не внутри `cfg/`.

## [0.9.53] - 2026-12-05

### Исправления
- **branding / Задачи и терминалы:** приведено к единому названию `1C-AGY Tools` имя источника задач, терминалов и логов (`VRUNNER_TASK_SOURCE`, `buildPipelineTask`, `vrunnerManager`, `activate`, `getStartedView`).

## [0.9.52] - 2026-12-05

### Исправления и улучшения
- **metadata / Регистрация расширений EDT в рабочей области `.metadata`:**
  - При создании нового расширения CFE (`1c-agy-tools.metadata.initEmptyCfe`) в рабочей области 1C:EDT (`.metadata`) теперь автоматически вызывается `ensureProjectRegistered` (`1cedtcli -command import --project`), чтобы новое расширение сразу отображалось в Навигаторе 1C:EDT (а если 1C:EDT открыта и держит `.metadata/.lock`, выводится понятная подсказка по ручному импорту).
  - Улучшено определение каталога нового расширения (`extensionProjectDir`): если в рабочей области существует папка `cfe/` (или настроен `extensionsContainer`), а базовая конфигурация лежит в подкаталоге (например, `cfg/MyProject`), расширение создаётся в `cfe/<БазовыйПроект>.<Имя>`, не загрязняя репозиторий основной конфигурации.
  - При удалении расширения (`1c-agy-tools.metadata.deleteExtension`) выполняется `detachProject` из `.metadata` рабочей области 1C:EDT.
- **metadata / CLI:** учтены форматы CLI-команд 1C:EDT 2026.2 при импорте и регистрации проектов в рабочей области.

## [0.9.51] - 2026-12-04

### Новые возможности
- **bslQueryWizard / Конструктор запросов в модуле формы и BSL-модулях (как в 1C:EDT):**
  - Добавлены команды `1c-agy-tools.bsl.queryWizard` («Конструктор запроса...», хоткей `Ctrl+Alt+Q`) и `1c-agy-tools.bsl.queryWizardWithResult` («Конструктор запроса с обработкой результата...») в контекстное меню `.bsl`-редакторов (включая `Module.bsl`, открываемый из вкладки «Модуль» редактора формы).
  - Реализован модуль `bslQueryWizard.ts` (в стиле 1C:EDT): извлечение и форматирование однострочных и многострочных строковых литералов с `|` и экранированием кавычек `""`, сохранением отступа, а также парсинг и генерация блоков `//{{КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА ... //}}...` с автоподстановкой `Запрос.УстановитьПараметр(...)`, обходом выборки или выгрузкой в ТаблицуЗначений.
  - UI конструктора запросов вынесен в общий переиспользуемый компонент (`query-builder.js`, `query-builder.css`, `query-builder.html`) и подключён как в standalone-панели `QueryBuilderPanel` для BSL, так и в модальном окне редактора формы; добавлено редактируемое поле текста запроса с кнопкой «Применить в конструктор».
  - Добавлены `CodeLens` над блоками `//{{КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА` («Открыть в конструкторе запроса») и `CodeAction` на строковых литералах с `ВЫБРАТЬ` / `SELECT`.

## [0.9.50] - 2026-12-04

### Новые возможности
- **formViewer / Полноценный 4-вкладочный диалог «Динамический список» и встроенный «Конструктор запроса» (`edtQueryBuilder`):**
  - Модальное окно динамического списка (`#dynamicListModal`) приведено к интерфейсу 1C:EDT: 4 вкладки (`Запрос`, `Вычисляемые поля`, `Параметры`, `Настройки`), редактируемая таблица `Поля:` с ограничениями СКД (`useRestrictionField/Condition/Group/Order` -> `schema:DataCompositionSchemaDataSetField`), извлечение `&Параметр` из запроса и сводка `<listSettings>`.
  - Реализована модель EDT необязательности `Основной таблицы`: при пустой `Основной таблице` и заданном произвольном запросе `Динамическое считывание данных` отключается (`false`), а `Вид ключа` и `Поля ключа` (`#keyFieldsModal`) становятся доступными для выбора; при выборе `Основной таблицы` ключ сбрасывается в `Auto`. Выпадающий список `Основная таблица` автоматически наполняется из таблиц запроса с возможностью выбора из каталога (`...`) и очистки (`×`).
  - Добавлен 6-вкладочный **Конструктор запроса** (`#queryBuilderModal`): `Таблицы и поля` (3 панели `База данных` с ленивой загрузкой полей, табличных частей и виртуальных таблиц регистров -> `Таблицы` с псевдонимами и параметрами виртуальных таблиц -> `Поля`), `Связи`, `Группировка`, `Условия`, `Дополнительно` (`РАЗЛИЧНЫЕ`, `РАЗРЕШЕННЫЕ`, `ПЕРВЫЕ N`), `Порядок`, плюс кнопка предпросмотра `Запрос` и двусторонний парсер/генератор запросов 1С.
- **formViewer / Диалог «Тип элемента» (14 типов EDT) и автодобавление колонок таблицы:**
  - Кнопки `+ Поле`/`+ Группа` заменены на единую кнопку `+ Добавить` и пункт контекстного меню **«Добавить элемент...»**, открывающие диалог **«Тип элемента»** (`#addItemTypeModal`) с контекстной фильтрацией по выбранному контейнеру (`Form`, `UsualGroup`, `Pages`, `Page`, `CommandBar`, `Popup`, `ButtonGroup`, `Table`, `ColumnGroup`), поиском и клавиатурной навигацией (`edtFormItemSpec`).
  - При привязке `DataPath` к элементу `Table` (через выбор пути или сохранение палитры), а также по пункту контекстного меню **«Добавить колонки таблицы...»** автоматически открывается диалог подтверждения **«Добавление колонок»** (`#addTableColumnsModal`), формирующий колонки таблицы из полей `DynamicList` (запроса / основной таблицы), `ValueTable`/`ValueTree` или табличной части (`Объект.<ТЧ>`).
  - Добавлен **Drag&Drop** реквизитов, колонок и табличных частей из дерева `Данные / Реквизиты` в дерево `Элементы`: табличные источники автоматически создают `Таблица` с предложением добавить колонки, скалярные — `Поле` с типом по умолчанию.
- **queryBuilder / 1C:EDT:** синхронизированы правила построения и сериализации запросов по спецификации Конструктора запросов 1C:EDT 2026.2.

### Исправления
- **formViewer / Вложенные модальные окна:** добавлен единый стек `z-index` для всех модальных диалогов (`showModal`/`hideModal`) — вложенные диалоги (`Основная таблица`, `Конструктор запроса`, `Поля ключа`) больше не перекрываются родительским окном `Динамический список`.
- **formViewer / Сканирование элементов XML:** исправлен `scanEdtFormItems` в `edtFormItemMutator` — элементы командных панелей (`<autoCommandBar>`, `<contextMenu>`, `<extendedTooltip>`, `*Addition`) исключены из перечня обычных дочерних элементов формы.

## [0.9.49] - 2026-12-04

### Новые возможности
- **formViewer / Карта типов и полный жизненный цикл `<extInfo>` (`edtFormAttributeSpec`):** добавлена единая спецификация профилей всех типов из диалога «Редактирование типа данных» 1C:EDT (`DynamicList`, `ValueList`, `SpreadsheetDocument`, `Chart`, `GanttChart`, `Dendrogram`, `GeographicalSchema`, `GraphicalSchema` → `form:GraphicalSchemeExtInfo`, `Planner`), точный 33-типовой стоп-лист `Проверка заполнения` для реквизитов (и расширенный для колонок), правила `Основной реквизит` (`canBeMainAttribute`), автоочистка `<columns>` при смене типа и автосоздание/синхронизация `<extInfo>` при добавлении и редактировании реквизитов (`edtFormAttributeMutator`).
- **formViewer / Идеальный `ДинамическийСписок`:**
  - Дерево выбора **«Основная таблица»** (`#mainTableModal`) по объектам и табличным частям конфигурации с поиском и кнопкой очистки `×`.
  - Диалог **«Настройка динамического списка»** (`#dynamicListModal`) с многострочным редактором запроса, автогенерацией `ВЫБРАТЬ ... ИЗ <Таблица>` по полям `.mdo`, флагами `Динамическое считывание данных` / `Автозаполнение доступных полей`, `Вид ключа` и `Поля ключа`.
  - Точная условная секция `Объект` (переключение набора свойств по `Произвольный запрос`) и видимая секция `Использование` (`Функциональные опции`, `Просмотр`, `Редактировать` с точным скрытием только `Сохраняемые данные` и `Проверка заполнения`).
  - Точные 6 подчинённых узлов (`Порядок`, `Отбор`, `Группировка` с типом `ПоляГруппировкиКомпоновкиДанных`, `УсловноеОформление`, `Параметры`, `КомпоновщикНастроек`), `СтандартнаяКартинка` и поля выбранной таблицы/запроса (доступны также в `#dataPathModal` для колонок таблицы).
  - Предупреждения `⚠` в дереве реквизитов, диагностический баннер при незаданном источнике данных и 1-клик авто-ремонт `DynamicList` без `<extInfo>` (**«Исправить структуру XML»**).
- **formViewer / Права по ролям, Функциональные опции и `СписокЗначений`:** добавлены мини-диалог настройки доступа `Просмотр` / `Редактировать` по ролям из `src/Roles` (3 состояния: `По умолч.` / `Да` / `Нет` + `Общее`), мультивыбор `Функциональные опции` из `src/FunctionalOptions` и настройка `Тип значения` (`itemValueType`) с 6 подчинёнными узлами для `СписокЗначений` (`ValueListExtInfo`).
- **formViewer / `Table` → `DynamicListTableExtInfo`:** автоматическое добавление/удаление `<extInfo xsi:type="form:DynamicListTableExtInfo">` при привязке/отвязке `DataPath` таблицы к `ДинамическийСписок` и условная видимость 11 специфических свойств таблицы списка (и `UsualGroup` по `Поведение`/`Отображение`).
- **formViewer / 1C:EDT:** синхронизированы правила доступности и сериализации свойств редактора форм по спецификации 1C:EDT 2026.2.

### Исправления
- **formViewer:** устранено дублирование обработчиков кнопок тулбара элементов в `syncDataToolbar()` (`form-viewer.js`), а также исправлено распознавание EDT-типа `DynamicList` без префикса `cfg:` в `tableDataKinds()`.

## [0.9.48] - 2026-12-04

### Новые возможности
- **formViewer / Сворачиваемые группы свойств:** во встроенной палитре свойств и в боковой панели `1С: Свойства` (`property-palette.html`) заголовки групп (`Основные`, `Использование`, `Оформление`, `Расположение`, `Данные`, `События`, `Объект`) стали сворачиваемыми (`▸`/`▾`) с сохранением состояния между элементами и автоматическим раскрытием при поиске.
- **formViewer / Выбор пути к данным (`#dataPathModal`):** для свойств `DataPath`, `TitleDataPath`, `FooterDataPath`, `RowPictureDataPath` и др. добавлен редактор `dataPath` с кнопкой `...`, открывающий дерево реквизитов формы, колонок и вложенных ссылочных полей (с ленивым раскрытием и поиском).

### Исправления
- **formViewer / Нативное редактирование свойств элементов 1C:EDT (`edtFormPropertyMutator`):** устранены ошибка `У вида элемента InputField нет свойства DataPath`, невозможность переименования элементов (`name`) и сброс `Title`/`Group`/свойств при нажатии «Записать» за счёт нативного чтения и записи тегов `<items>`, `<dataPath>`, `<title>`, `<userVisible>` и `<extInfo>` в `Form.form`, а также немедленной активации кнопки «Записать» по событию `input`.

## [0.9.47] - 2026-12-04

### Новые возможности
- **formViewer / ДинамическийСписок (`DynamicListExtInfo`):** реализованы чтение и запись секции `<extInfo xsi:type="form:DynamicListExtInfo">` (группа свойств `Объект`: `Произвольный запрос`, `Динамическое считывание данных`, `Автоматическое заполнение доступных полей`, `Получение представлений для невидимых полей`, `Основная таблица`, `Автоматическое сохранение пользовательских настроек`, `Запрос`), скрытие неприменимых свойств `Использование` и дерево подчинённых узлов (`Порядок`, `Отбор`, `УсловноеОформление`, `Группировка` + поля `mainTable`).
- **formViewer / Перемещение и группировка элементов:** добавлена панель действий над деревом `Элементы` (`+ Поле`, `+ Группа`, `↑`, `↓`, `Удалить`) и перетаскивание (`Drag & Drop`) элементов для перестановки и переноса в группы/из групп (`edtFormItemMutator`).
- **formViewer / Ленивая иерархия ссылок:** добавлено ленивое дозагружаемое раскрытие многоуровневых ссылочных реквизитов (с кэшированием `.mdo` без замедления открытия формы).

### Исправления
- **formViewer / Полная русификация:** переведены стандартные реквизиты (`Дата`, `Номер`, `Проведен`, `ПометкаУдаления`, `Ссылка`, `НомерСтроки`, `Движения`, `Родитель`, `Владелец`, `Код`, `Наименование`), типы полей в дереве `Реквизиты` (устранены `CatalogRef.*`, `EnumRef.*`, `Number`, `Date`) и дополнительные свойства/перечисления в `formItemPropertySpec` по локализации 1C:EDT.

## [0.9.46] - 2026-12-04

### Новые возможности
- **formViewer / Палитра свойств:** добавлены встроенная сворачиваемая панель свойств, переключение светлой/тёмной темы превью 1С:Такси, команда `1c-agy-tools.properties.openBeside`, полный русский перевод свойств формы по локализации 1C:EDT и интерактивное редактирование событий с созданием обработчиков в `Module.bsl`.
- **formViewer / Реквизиты и диалог типов:** реализовано создание, редактирование и удаление реквизитов формы и колонок `ТаблицаЗначений`/`ДеревоЗначений`, модальный диалог **«Редактирование типа данных»** (составные типы, поиск, квалификаторы `Строка`/`Число`/`Дата`), а также раскрытие вложенных полей ссылочных реквизитов (`EnumRef`, `CatalogRef`, `DocumentRef`, `Объект`).
- **formViewer / Команды, параметры и корень «Форма»:** добавлен корневой узел `Форма` (свойства и все 24 события формы), редактирование `<formCommands>` и `<parameters>`, а также 3 подвкладки области команд (**Команды формы**, **Стандартные команды** с переключением `excludedCommands`, **Глобальные команды**).
- **diagnostics / metadata:** добавлены локальная диагностика запросов и аннотаций CFE в `.bsl` и проверка незаимствованных ссылок в `.mdo` расширений CFE, валидатор выражений СКД (`dcsExpressionValidator`) и автозаполнение значений по умолчанию при создании объектов EDT (`Initializer`).

### Исправления
- **formViewer:** исправлено распознавание типов `v8:ValueTable` / `v8:ValueTree` для разблокировки кнопок `+ Колонка` и `Удалить` (включая удаление колонок) и русское отображение типов `xs:*`/`v8:*`/`cfg:*` в дереве реквизитов.

## [0.9.45] - 2026-11-27

### Новые возможности
- **techlog_ch / plugin:** добавлена маршрутизация отчётов между базой проекта (`TECHLOG_CH_PROCESS_NAME` + `TECHLOG_REPORTS_DIR`) и общим каталогом по всем базам (`TECHLOG_ALL_REPORTS_DIR`), а также MCP-инструменты `techlog_get_scope_config` и `techlog_save_report` (безопасная запись отчётов во внешние папки без ограничений песочницы).
- **agyControlCenter:** в карточку `techlog_ch` добавлены поля `TECHLOG_CH_PROCESS_NAME` и `TECHLOG_ALL_REPORTS_DIR` с проверкой наличия событий по выбранной базе в ClickHouse.

## [0.9.44] - 2026-11-27

### Новые возможности
- **techlog_ch:** добавлена мультисерверная и мультибазовая группировка в `techlog_summary` (`group_by="host_base"`, категория `prod`/`service`, сравнение с предыдущим периодом `include_previous`), фильтр `host` во всех инструментах, а также новые инструменты `techlog_exceptions_top` и `techlog_slow_calls`.
- **1c-expert-tech:** добавлен регламент ежедневного мультибазового аудита (боевые базы с триадой «Проблема → Причина → Как исправить», сохранение полных необрезанных стеков/SQL в `TECHLOG_REPORTS_DIR` и отдельный блок для служебных/тестовых процессов).
- **agyControlCenter:** при установке плагина в Antigravity передаётся `projectEnvFile` (`AGY_PROJECT_ENV`), чтобы MCP-серверы (`techlog_ch`, `data_1c`, `rag_1c`) стабильно находили `.env` проекта.

## [0.9.43] - 2026-11-27

### Новые возможности
- **techlog_ch / plugin:** добавлен read-only MCP-сервер `techlog_ch` (`mcp_techlog_ch_server.py`) для анализа централизованного ТЖ 1С в ClickHouse (`techlog.events`, `techlog.hourly_stats`) через HTTP без внешних pip-зависимостей и без хардкода настроек.
- **plugin / 1c-expert-tech:** агент и навык `1c-expert-tech` обновлены под домен RAG `platform_admin_8_3_27`, исправлено пространство имён `xmlns="http://v8.1c.ru/v8/tech-log"`, добавлены `references/techlog_reference.md` и сквозная локализация проблем из ТЖ в проекте 1C:EDT.
- **agyControlCenter:** добавлена регистрация `techlog_ch` в `installBundledAgyPlugin()`, поля `TECHLOG_CH_*` (сохранение в `.env`) и кнопка проверки связи с ClickHouse.

## [0.9.42] - 2026-11-23

### Новые возможности
- **formViewer:** добавлена светлая тема превью **«1С:Такси»** (активна по умолчанию, переключение с темой VS Code сохраняется).
- **formViewer:** заменены точки `•` на встроенные чёткие SVG-иконки для стандартных и picture-only кнопок командных панелей и формы, улучшена отрисовка `CheckBoxField` и `RadioButtonField` с заголовками и выравниванием.
- **formViewer / properties:** добавлено контекстное меню по ПКМ в дереве и превью формы («Свойства», «Перейти к модулю», «Скопировать имя»), а также пункт «Свойства» (`1c-agy-tools.properties.openForEditor`) в контекстном меню редактора, вкладки и проводника для файлов 1С.

### Исправления
- **formViewer:** добавлена рекурсивная нормализация `normalizeFormContent` для форм формата **1C:EDT** (перенос `Group`, `Representation`, `ShowTitle`, `TitleLocation`, `Width`, `Height`, `HorizontalStretch`, `VerticalStretch`, `Visible`, `Enabled`, `ReadOnly` из `item.properties`), а также корректное растяжение элементов с одновременными `Width` и `HorizontalStretch=true`.

## [0.9.41] - 2026-11-23

### Исправления
- **metadata:** при создании `COMMON_FORM` в 1C:EDT теперь создаются файлы `Form.form` и `Module.bsl`, а для `COMMON_TEMPLATE` — `Template.txt`.
- **metadata:** пункт меню «Добавить объект в расширение» теперь отображается только для объектов основной конфигурации (`mdMainSource`), а не внутри расширений.
- **properties:** в панели свойств объектов для формата 1C:EDT (`Configuration.mdo`) добавлено чтение списков `CommonForm` и других объектов, чтобы в константах и других объектах можно было выбирать основную форму из общих форм.

## [0.9.40] - 2026-11-23

### Новые возможности
- **metadata:** реализовано универсальное создание **всех** типов объектов метаданных в формате **1C:EDT** (`Configuration.mdo` + `.mdo`, включая `Module.bsl` для модульных объектов и автоматический `namePrefix`) — как в основной конфигурации, так и в расширениях CFE.
- **metadata:** кнопка `+` (`mdCanAdd`) добавлена ко всем недостающим группам и подгруппам дерева (Бизнес-процессы, Журналы документов, Последовательности, Боты, HTTP/Web-сервисы, Подписки на события, Регламентные задания, Определяемые типы, Функциональные опции, Общие команды/формы/макеты и др.).

## [0.9.39] - 2026-11-23

### Новые возможности
- **metadata:** добавлено создание регистров сведений, накопления, бухгалтерии и расчёта в дереве метаданных для проектов и расширений формата **1C:EDT** (`Configuration.mdo` + `.mdo`) с автоматическим учётом `namePrefix`.

## [0.9.38] - 2026-11-23

### Новые возможности
- **metadata:** добавлена поддержка модуля `Module.bsl` для объектов типа **Бот** (`Bot` / `Bots`: открытие по клику и пункт меню «Открыть модуль»).
- **metadata:** под шаблонами URL HTTP-сервисов (`HTTPService`) теперь отображаются методы (`GET`, `POST` и др.) с именем обработчика и переходом в `Module.bsl` к соответствующей процедуре/функции.

## [0.9.37] - 2026-11-23

### Исправления
- **repoSync / debug:** исправлена ошибка в `1C-AGY-DEV` (`updateDevIbFromEdt`), из-за которой после сбоя `/UpdateDBCfg` (например, при блокировке ИБ фоновыми заданиями) повторный запуск отладки считал XML неизменившимися, пропускал обновление БД и запускал 1С со старой конфигурацией. Теперь отслеживаются реально применённые хэши (`.applied-hashes.json`), а ошибки блокировки из `load-dev-ib.log` блокируют запуск отладки с выводом деталей.

## [0.9.36] - 2026-11-23

### Изменения
- **features / settings:** все legacy-настройки `OneScript`, `vrunner`, `ovm` и `onebdd` помечены префиксом `[Legacy / OneScript]`; из описаний `artifacts.exclude`, `todo.exclude`, `test.exclude` убраны примеры `oscript_modules` (при сохранении `packagedef` для панели «1С: Проекты»).
- **walkthrough:** в `step1-project` уточнена роль `packagedef` для панели «1С: Проекты».

## [0.9.35] - 2026-11-23

### Изменения
- **features:** удалена регистрация `onescript-package-file` (`.ospx`) из `languages` и `customEditors`; отладчик переименован в `1C-AGY: Отладчик 1С:Предприятие`; убрано упоминание `vrunner` из описания настройки `useTasks`.
- **docs:** `CHANGELOG.md` актуализирован историей релизов `1C-AGY Tools` (`0.9.26–0.9.35`).

## [0.9.34] - 2026-11-23

### Документация
- **walkthrough:** актуализированы шаги `step1-project`, `step7-debug` (отладка через `launch.json` и `.env` `DEV_IB_*` без `vrunner`), `step16-ai` (`data_1c` MCP, `vanessa_automation`) и добавлен `step17-repo-sync` (Хранилище 1С и GitLab CI `1C-REP`).

## [0.9.33] - 2026-11-23

### Новые возможности
- **rag:** добавлен домен `vanessa_automation` (документация Vanessa Automation `1.2.043.1`), автоматическое расширение `ENUM` в PostgreSQL `pgvector`, миграция старых записей на `#hash` без повторной векторизации, батчевая векторизация (`batch_size=8`) и небуферизованный вывод (`python -u`).

### Документация
- **readme:** убран битый локальный тег иконки в `README.md`, актуализированы 6 вкладок, добавлены инструкция по GitLab CI/CD (`1C-REP`) и Mermaid-диаграммы архитектуры и сквозного процесса разработки/тестирования.

## [0.9.30] - 2026-11-20

### Новые возможности
- **data_1c / bot:** добавлен HTTP-коннектор CFE, MCP-сервер `data_1c` с опциональным анонимайзером (защита от ложных срабатываний на номерах документов 1С) и `agy-bot-service` с контекстом обсуждений 1С.
- **plugin:** удалены дублирующие агенты (`1c-architect`, `1c-developer`) в пользу конвейера фабрики `1c-agy-plugin`.

## [0.9.28] - 2026-11-19

### Новые возможности
- **testing:** в `direct`-раннере Vanessa Automation включена поддержка `VanessaExt` (`Win64`) и режима скриншотов.
- **repoSync:** добавлено безопасное хранение GitLab-токена в `SecretStorage` и префиксы `[OS]` для устаревших групп команд; обновлена справка `AGY_COMMANDS_REFERENCE.md`.

## [0.9.27] - 2026-11-18

### Исправления
- **testing:** исправлены каталог скриншотов, поля `TestClient` и разбор строки подключения `/S` в Vanessa `direct`-раннере.

## [0.9.26] - 2026-11-18

### Новые возможности
- **repoSync / debug:** разделены подключения `DEV_IB_CONNECTION` (разработка и отладка) и `SYNC_IB_CONNECTION` (синхронизация с Хранилищем 1С); добавлена команда `1C-AGY-DEV` для синхронизации `DEV_IB` из 1C:EDT и генератор `.gitlab-ci.yml` для `1C-REP` (`1c-windows`).
- **testing:** отказ от обязательного `vrunner` / OneScript, переход на `direct`-раннер Vanessa по умолчанию, исправление ключей `jUnit` и ожидания перезапуска `1cv8c.exe`.
