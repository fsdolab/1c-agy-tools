# Журнал изменений

Все заметные изменения в проекте **1C-AGY Tools** документируются в этом файле.

Формат основан на [Keep a Changelog](https://keepachangelog.com/ru/1.0.0/),
и проект придерживается [Semantic Versioning](https://semver.org/lang/ru/).

## [0.9.113] - 2026-12-24

### Удалено (`PUBLIC_MIT`)
- **Полное удаление подсистемы ER-диаграмм (`ADR-042`):**
  - Подсистема признана непрактичной на конфигурациях масштаба ERP (тяжёлое чтение всех `.mdo`/`Rights.rights` при холодном старте и мгновенное переполнение лимита узлов на ключевых объектах).
  - Удалены 6 TypeScript-модулей (`src/features/metadata/{edtErGraph,erExporters,erGraphBuilder,erModel,erStudioPanel,erSugiyamaLayout}.ts`), webview-ассеты (`resources/webview/er-studio.{html,css,js}`), 6 тестовых файлов (`src/test/metadata/er*.ts`), фикстура `src/test/fixtures/er/`, документация `docs/er-diagrams.md`, `docs/images/er-diagram.png`, шаг `walkthrough/step9-er.md` и скриншот `walkthrough/images/step9.png`.
  - Убраны команды `1c-agy-tools.metadata.er.openCanvas` и `1c-agy-tools.metadata.er.openForObject`, настройки `1c-agy-tools.metadata.er.path.export` и `1c-agy-tools.metadata.er.defaultExportFormat`, кнопка в заголовке Навигатора, пункт контекстного меню объекта и ссылки в `README.md` / `docs/*` / `scripts/publish-github-release.mjs`.
  - Общий `metadataCache.ts` сохранён без изменений (используется в `metadataCatalogTree.ts`).

## [0.9.112] - 2026-12-24

### Исправлено и улучшено (`PUBLIC_MIT`)
- **Строгая изоляция `.env` между проектами в Python MCP-серверах (`mcp_techlog_ch_server.py`, `mcp_1c_data_server.py`, `mcp_pgvector_server.py`):**
  - Убран стартовый вызов `load_local_dotenv(override=False)` при импорте модуля, который ранее записывал ключи (включая пустые) из `.env` первого активного проекта в глобальный `os.environ` и перетирал настройки других проектов при вызове с параметром `workspace_root`.
  - Добавлено отслеживание `_DOTENV_INJECTED_VALUES` и хелпер `_set_dotenv_env()` для обратной совместимости при явном вызове `load_local_dotenv()`.
  - Настройки `DATA_IB_ANONYMIZE`, `DATA_IB_ANONYMIZE_NER`, `DATA_1C_ENABLED`, `RAG_EMBEDDING_MODEL` и `HF_HUB_OFFLINE` переведены на чтение из per-call словаря `env` вместо глобального `os.environ`.
- **Мультикластерное разделение общих отчётов ТЖ (`mcp_techlog_ch_server.py`):**
  - Добавлена поддержка опциональной переменной `TECHLOG_CH_CLUSTER_ID`: возвращается как поле `cluster_id` в `techlog_get_scope_config()`, а в `techlog_save_report(scope="all")` при пустом `filename` формирует имя `audit_all_<cluster_id>_YYYY-MM-DD.md` (при отсутствии переменной сохраняется прежнее `audit_all_YYYY-MM-DD.md`).
- **Регрессионные тесты (`test_mcp_servers_smoke.py`):**
  - Добавлен тест `test_workspace_root_isolated_after_load_local_dotenv_with_empty_values` без `clear=True`, подтверждающий отсутствие перетекания пустых и заполненных переменных между проектами и генерацию имени отчёта с `cluster_id`.

## [0.9.111] - 2026-12-24

### Изменено и удалено (`PUBLIC_MIT`) — Волны 5–12: полный отказ от донорского кода (`0.0%` остатка, `ADR-034`–`ADR-041`)
- **0.0% остатка донорского кода `1592c38f` в публичном `src/`:** устранены все `56 456` LOC остатков (`294` общих файла) — все `277` публичных производственных файлов (`183 718` LOC) переведены на собственный код AGY (`100.0%`).
- **Сборка и зависимости (`esbuild.config.mjs`, `package.json`, `ADR-034`):** включена минификация prod-сборки (`minify: isProd`, `keepNames: true`); удалены 5 внешних npm-зависимостей (`cytoscape`, `cytoscape-elk`, `elkjs`, `jsonc-parser`, `minimatch`), остатки Cursor MCP (`pipelineCommandCatalog.ts`) и обёртки `uiOnlyHandler`.
- **Нативный ER-движок (`ADR-035`):** удалён старый бандл `out/webviews/metadataErCanvas/index.js` (`−4.53 МБ` JS); реализованы чистый Node ER-движок (`erModel.ts`, `erGraphBuilder.ts`, `erSugiyamaLayout.ts`, `erExporters.ts` для Mermaid / Draw.io / SVG) и лёгкий `<canvas>` Studio Webview `er-studio.{html,css,js}`.
- **Асинхронный фундамент (`ADR-036`):** переписаны `src/shared/workspace/` (`layoutScanner.ts` с `mtimeMs`-кэшем и Схемой Б, `workspaceProjectRegistry.ts`), `src/shared/runtime/` (`processExecutor.ts`, `platformLocator.ts`, `edtInstallLocator.ts`, `componentDownloader.ts`, `envConfigStore.ts`, `gitRefWatcher.ts`, `structuredLogger.ts`), асинхронный запуск `src/app/` (`< 50 мс` критическая фаза + отложенный прогрев) и `platformLauncher.ts` (`0` вызовов `execFileSync`/`execSync`/`spawnSync` в прод-коде `src/`).
- **Метаданные, формы и макеты (`ADR-037`):** удалён legacy-режим `navigatorMode: "native"` (`metadataFilterView`, `metadataSearchView`, `registerMetadataView`); `metadataTreeView.ts` и `registerMetadataFeature.ts` заменены на `metadataNavigatorController.ts` + 5 async-модулей команд, `edtFormPropertySpec.ts` (Clean-Room EDT), CSP-чистые `form-viewer` / `dcs-editor` и async `spreadsheet/` поверх `edtMxlxParser.ts`.
- **Кластеры и OData (`ADR-038`):** `clusters/` переведён на `clusters/engine/` (`racProtocol`, `clusterSchemaRegistry`, `FastRacTransport`, `ClusterSnapshotCache`), разорван импорт `artifacts -> clusters`; `odata/` переведён на Keep-Alive `odataHttpEngine.ts` (потоковый лимит байт, встроенный барьер `DEMOAI27-STR`) и `odataSchemaNavigator.ts` (`fast-xml-parser`).
- **Тестирование и диагностики (`ADR-039`):** `testing/` декомпозирован на `core/` (`bslTestScanner`, `gherkinScanner`, `reportParsers`, `testPlanScheduler`, `testResultCorrelator`), `yaxunitNativeRunner`, `vanessaNativeRunner` и `vscodeTestController`; `diagnostics/` переведён на `syntaxCheckEngine.ts` + `syntaxDiagnosticHost.ts`.
- **EDT CLI и автономный сервер `ibsrv` (`ADR-040`):** `edt/` переписан на `edtCliEngine.ts` + `edtValidationParser.ts` + `edtFeatureCommands.ts` (удалён `edtSourceBridge.ts`); полный функционал `ibsrv` сохранён в конечном автомате `launch/ibsrvCore.ts` + `ibsrvEngine.ts` + `launchEnvironmentHost.ts`.
- **Проекты, команды, пайплайны, хуки и панели (`ADR-041`):** удалены legacy-пикеры `projects/` и 5 дублирующих свёрнутых секций «Помощь и поддержка» (справка оставлена в «AGY Фабрика & Настройка»); переписаны `projectRegistryStore.ts`, `commandExecutor.ts`, `pipelineEngine.ts`, `hooksEngine.ts`, `taskSignalManager.ts`; `measure-studio` и `get-started` переведены на строгий CSP Studio UI (`0` inline `<script>`/`<style>`, `0` `innerHTML`); 4 вспомогательные панели (`Инструменты`, `Служебные файлы`, `Артефакты`, `Список дел / TODO`) оставлены быстрыми нативными `TreeDataProvider` с `AbortController` и `WorkspaceMetadataIndex`.

## [0.9.110] - 2026-12-23

### Исправлено (`PUBLIC_MIT`)
- **Штатное восстановление и отвязка закрытых/осиротевших проектов в `.metadata/` (`ResourceException: Проект "..." не открыт.`) (`projectRemovalCore.ts`, `createProjectFromInfobase.ts`, `edtRunner.ts`, `projectsStudioView.ts`):**
  - В `projectRemovalCore.ts` добавлены чистые хелперы `parseEclipseDotLocation` (чтение `SafeChunkyInputStream` + `DataInputStream.readUTF()` из Eclipse `.location` / `.location.bak`, включая `URI//file:/...` и кириллицу), `resolveRegisteredEdtProjectLocation`, `isClosedEdtProjectDeleteError`, `isEdtProjectMissingError` и `materializeMinimalEdtProjectStub` (автономная минимальная заглушка без `Base-Project`, не перезаписывающая существующие файлы и удаляющая только созданные собой ресурсы).
  - В `detachRegisteredProjectIfNeeded` (`createProjectFromInfobase.ts`) и `detachProjectReliable` (`edtRunner.ts`) добавлено автоматическое восстановление при ошибке `Проект "..." не открыт.`: создаётся временная заглушка по зарегистрированному пути, повторяется `1cedtcli -command delete`, а если проект уже сохранён как закрытый (`M_OPEN=false` в `.root/*.tree`), вызывается `1cedtcli -command clean-up-source --project-name <name>` (открывающий проект и сохраняющий состояние рабочей области), затем повторный `delete` и гарантированная очистка заглушки в `finally`.
  - В `projectsStudioView.ts` (`handleDeleteExtension`) передан `new TaskOutputChain(true)` для тихой отвязки без лишнего шума в терминале.
  - Покрыто unit-тестами в `projectRemovalCore.node.ts` (`15/15 PASS`) и живым воспроизведением на одноразовой временной рабочей области через `1cedtcli.exe` (`delete` → `204 не открыт` → `clean-up-source` `0` → `delete` `0` → повторный `import` по Схеме Б `cfe/fsd/...` `0`).

## [0.9.109] - 2026-12-23

### Добавлено и исправлено (`PUBLIC_MIT`)
- **Удаление расширений CFE из панели «1С: Проекты» и надёжная отвязка от `.metadata/` (`projectRemovalCore.ts`, `edtRunner.ts`, `registerMetadataFeature.ts`, `projectsStudioView.ts`, `projects-studio.js`):**
  - В `projectRemovalCore.ts` добавлены чистые хелперы `findEdtWorkspaceRootForProject`, `resolveEdtExtensionMetadataRegistrationDir`, `resolveEmptySchemeBSlugParent` и `validateExtensionRemovalTarget`.
  - В `edtRunner.ts` добавлена `detachProjectReliable`: штатный `1cedtcli -command delete` с безопасным fallback-очищением каталога регистрации `.metadata/.plugins/org.eclipse.core.resources/.projects/<Проект>`, если запись осталась.
  - Исправлена команда `1c-agy-tools.metadata.deleteExtension`: находит корень решения с `.metadata/` (включая Схему Б `cfg/` + `cfe/<slug>/`), освобождает вотчеры индекса, надёжно отвязывает проект от `.metadata/`, подчищает пустую папку `<slug>` и обновляет панель «1С: Проекты».
  - В Studio-панель «1С: Проекты» (`projectsStudioView.ts`, `projects-studio.js`) добавлены hover-кнопка и пункт контекстного меню **`🗑 Удалить расширение…`** с inline-подтверждением, отвязкой от `.metadata/`, перемещением в корзину ОС (и фоллбеком удаления без корзины), очисткой пустого `<slug>` и обновлением дерева метаданных.
- **Точное предупреждение о конфликте только в `.metadata/` (`infobaseExtensionsCore.ts`):**
  - В `validateImportForm` разделены конфликты на диске и «осиротевшие» регистрации в `.metadata/`: когда папки на диске уже нет, мастер прямо сообщает, что проект зарегистрирован в `.metadata/` (и отвяжется автоматически при включённой перезаписи).

## [0.9.108] - 2026-12-23

### Исправлено и улучшено (`PUBLIC_MIT`)
- **Отдельный импорт расширений в проект Схемы Б (`cfg/` + `cfe/<slug>/`) (`infobaseExtensionsCore.ts`, `infobaseImportPanel.ts`, `createProjectFromInfobase.ts`, `infobase-import.js`):**
  - Добавлены `readProjectLayoutFromEnvFile` и `detectBaseProjectDeploymentLayout`: Схема Б теперь определяется не только по наличию папки `cfe/`, но и по `PROJECT_LAYOUT=grouped` в `.env` и по расположению конфигурации в `cfg/<Проект>`.
  - `resolveExtensionTargetLayout`, `planEdtExtensionsImport`, `classifyExtensionRows`, `reclassifyExtensionRows` и `validateImportForm` учитывают `deploymentLayout: 'grouped'` и размещают/проверяют расширения по пути `cfe/<slug>/<Проект>` (с защитой от двойного `<slug>` при явном выборе вложенного каталога и дедупликацией одинаковых slug).
  - В мастере «Импорт расширений в проект» колонка `Папка (cfe/<slug>)` и подсказки Схемы Б теперь отображаются и в режиме `extensions`.
  - `executeImportExtensionsFromInfobase` автоматически дописывает `EDT_EXT_SRC`, `SYNC_EXT_EDT_DIR`, `SYNC_EXT_GIT_DIR` и `SYNC_REPO_EXT_NAME` в существующий `.env`, если `EDT_EXT_SRC` ещё не задан.
  - В `infobaseExtensionsCore.node.ts` добавлены unit-тесты для Схемы Б без созданной папки `cfe/`.
- **Локальная загрузка модели эмбеддингов RAG без запросов к Hugging Face Hub (`query_rag.py`, `mcp_pgvector_server.py`, `load_knowledge_base_pgvector.py`):**
  - Добавлен общий хелпер `_load_embedding_model()`: приоритетная загрузка `SentenceTransformer(..., local_files_only=True)` с online fallback (если не задан `HF_HUB_OFFLINE=1`), поддержка `RAG_EMBEDDING_MODEL`, отключение прогресс-баров (`HF_HUB_DISABLE_PROGRESS_BARS=1`, `show_progress_bar=False`) и unit-тест в `test_mcp_servers_smoke.py`.

## [0.9.107] - 2026-12-23

### Исправлено и улучшено (`PUBLIC_MIT`)
- **Надёжная выгрузка крупных конфигураций (ERP / КА) в мастере создания проекта из ИБ (`infobaseExtensionsCore.ts`, `infobaseNativeOps.ts`, `createProjectFromInfobase.ts`):**
  - Добавлен `HEAVY_IB_DUMP_TIMEOUT_MS = 3_600_000` (60 мин вместо 10 мин для `DumpConfigToFiles` и `-AllExtensions`; при большем `1c-agy-tools.edt.timeoutSeconds` берётся максимум).
  - Добавлен `resolveStagingBaseDir` и `createShortStagingRoot`: временный XML-стейджинг перенесён из `%TEMP%` (диск `C:`) в короткий каталог `._agytmp_*` рядом с целевой рабочей областью (`c`, `ea`, `e0`, `cfg.log`, `ea.log`), чтобы избежать нехватки места на системном диске и лимита Windows `MAX_PATH` 260 символов (с автоматическим fallback на `os.tmpdir()`).
  - В `runNativeProcess` добавлен `durationMs` и очистка ведущего UTF-8 BOM (`\uFEFF`) при чтении `/Out`-лога (3-байтовый пустой лог больше не маскирует отсутствие текста).
  - Добавлены `formatElapsedDuration`, 5-секундный `onTick` прогресса с прошедшим временем и `formatDumpConfigFailure` (+ `countFilesFast` на сбое): при отмене, таймауте или пустом логе выводится точный код возврата, длительность, бинарник, каталог выгрузки, число успевших выгрузиться файлов и типовые причины для крупных ИБ.
- **Тесты (`PUBLIC_MIT`):** в `infobaseExtensionsCore.node.ts` добавлены проверки `resolveStagingBaseDir`, `formatElapsedDuration` и всех веток `formatDumpConfigFailure`.

## [0.9.106] - 2026-12-23

### Добавлено и исправлено (`PUBLIC_MIT`) — Консоль кластеров 1С: локальный RAS-прокси, нестандартные порты `ragent` и мульти-версионность (8.3 + 8.5)
- **Режим «Локальный RAS-прокси → ragent» (`model.ts`, `rasManager.ts`, `connectionStore.ts`, `clusterValidationCore.ts`):**
  - В `ClusterConnection` добавлены опциональные поля `rasMode` (`'direct' | 'localProxy'`), `ragentHost` и `ragentPort` (100% обратная совместимость со старыми подключениями).
  - Добавлены чистые хелперы маршрутизации и портов (`isLocalHost`, `suggestRasPort`, `inferRagentPort`, `isLikelyRagentPort`, `resolveConnectionEndpoints`, `isSameRagentTarget`, `findFreeLocalRasPort`, `evaluateConnectionRasStatus`).
  - `extractServersFromInfobases` теперь предлагает порт RAS по порту `ragent` (`1540 → 1545`, `1640 → 1645`, `2040 → 2045`).
- **Параллельная работа нескольких локальных RAS и защита от конфликтов портов (`rasManager.ts`):**
  - Поддерживается одновременный запуск и управление несколькими локальными `ras.exe` разных версий (например, 1С 8.3 на `:1545 → :1540`, 1С 8.5 на `:2045 → :2040` и прокси к удалённому `srv-1c:2040` на свободном `:2046`).
  - `RasManager.startLocalRas` больше не переиспользует молча занятый порт для другого `ragentHost:ragentPort` или другой `platformVersion`, а также не подменяет внешнюю локальную службу RAS прокси к удалённому серверу.
  - В `RasPidRecord` и `OwnedRasInfo` сохраняется `platformVersion`; добавлены `getOwnedInfo`, `listOwned`, `getForeignPidInfo` и `findFreeLocalPort`.
- **Исправления хост-логики, диагностики и импорта из `ibases.v8i` (`clusterStudioPanel.ts`, `clusterStudioSidebarView.ts`, `clustersCommands.ts`):**
  - Исправлен жёстко зашитый `ragentPort: 1540` при запуске локального RAS и в шаге 2 диагностики.
  - Исправлен баг в команде `1c-agy-tools.clusters.startLocalRas`, сохранявшей удалённый `host` вместо `127.0.0.1` при запуске локального RAS для удалённого сервера из `ibases.v8i`.
  - В 4-шаговой диагностике добавлены проверка наличия `ras` в режиме `localProxy`, обнаружение конфликтов портов с рекомендацией свободного порта и подсказка, если в режиме `direct` указан порт `ragent` (`1540`, `2040`, …).
  - При импорте из `ibases.v8i` удалённые серверы без открытого удалённого RAS автоматически добавляются в режиме `localProxy` на свободном локальном порту.
- **UI консоли и боковой панели (`cluster-studio.js`, `cluster-studio.css`, `cluster-sidebar.js`):**
  - Во вкладке **«5. Подключения и RAS»** добавлены переключатель режима (`Прямой RAS` / `Локальный RAS-прокси → ragent`), поля `ragentHost`/`ragentPort`, кнопка **`Подобрать`** для выбора свободного локального порта, подсказка с командой `ras cluster --port=...`, отображение конфликтов портов и явный запуск `▶ Локальный RAS-прокси` для удалённых серверов.
  - В боковой панели **«Кластеры»** отображается маршрут прокси (`127.0.0.1:<port> → <ragentHost>:<ragentPort>`), нестандартный порт `ragent` и статус `Конфликт`.
- **Тесты:** расширены `rasManager.node.ts`, `clustersConnectionStore.test.ts`, `clustersConnectionsEditor.test.ts` и `clusterStudioContracts.node.ts`.

## [0.9.105] - 2026-12-23

### Исправлено (`PUBLIC_MIT`) — кроссплатформенная совместимость Linux CI
- **Дедупликация имён расширений и проектов (`src/features/ibases/infobaseExtensionsCore.ts`):** `foldKey` теперь выполняет регистронезависимую нормализацию на всех ОС (имена расширений 1С и проектов EDT регистронезависимы на Linux/macOS/Windows), устранены падения `infobaseExtensionsCore.node.ts` в `ubuntu-latest`.
- **Классификация корней Windows-диска на Linux (`src/features/projects/projectRemovalCore.ts`):** `validateProjectTrashTarget` теперь распознаёт `C:\` и `C:/` как `filesystem_root` (а не `not_absolute`) и на POSIX-платформах.
- **Тестовые фикстуры `workspaceProjects` (`.gitignore`):** добавлены 17 маркеров `src/test/fixtures/workspaceProjects/**/.agt/infobase-links.json`, правила `.gitignore` сужены до `/.agt/` и `resources/**/.agt/`.

## [0.9.104] - 2026-12-23

### Удалено и упрощено (`PUBLIC_MIT`) — 4 волны полной очистки донорского наследия
- **Волна 1 — Полный переход на встроенный нативный TypeScript RDBG-отладчик (`Zero-.NET`, удаление `onec-debug-adapter`):**
  - Удалены `src/features/debug/onecDebugAdapterBootstrap.ts`, ветка `'legacy'` в `registerDebugFeature.ts` (`ensureOnecDebugAdapter`, `vscode.DebugAdapterExecutable`, фоновая проверка обновлений `.NET`-адаптера), а также тесты `onecDebugAdapterBootstrap.test.ts` и `debugAdapterExit.test.ts`.
  - Из `package.json`, `componentsRegistry.ts` и `componentSourceCore.ts` удалены компонент `'adapter'`, настройки `1c-agy-tools.debug.engine`, `1c-agy-tools.components.autoload.adapter`, `1c-agy-tools.components.path.adapter`, устаревшее поле `variablesRetryDelaysMs`, зависимость `@vscode/debugadapter` и правила `.vscodeignore` для `onec-debug-adapter`.
  - Отладка 1С теперь работает исключительно через встроенный TypeScript-движок (`vscode.DebugAdapterInlineImplementation`) без внешних бинарников и без `.NET 8`.
- **Волна 2 — Удаление устаревших `TreeView`-провайдеров панели «1С: Проекты» (`src/features/projects/`):**
  - Удалены 5 legacy-файлов (`providers.ts`, `storageProvider.ts`, `autodetectProvider.ts`, `nodes.ts`, `workspaceProjectsView.ts`), замещённых `ProjectsStudioViewProvider` (`1C-AGY Studio UI`).
  - В `workspaceProjectCommands.ts` встроены экспортируемые типы и хелперы `WorkspaceProjectsNode`, `isWorkspaceProjectsNode`, `nodeRoot`; очищены реэкспорты в `projects/index.ts` и обновлены `projectKinds.test.ts` / `workspaceProjectsView.test.ts`.
- **Волна 3 — Удаление отключённого IPC-канала Cursor MCP (`src/shared/`):**
  - Удалены 7 неиспользуемых модулей (`channelServer.ts`, `windowRegistry.ts`, `windowRegistration.ts`, `agentCommandDescriptions.ts`, `windowChannel.ts`, `channelRequest.ts`, `channelLocation.ts`), 8 наборов тестов и фикстуры `windowRegistry/` и `helpers/channelRequest.ts`.
- **Волна 4 — Удаление недостижимых донорских хелперов и 9 мёртвых ресурсов:**
  - Удалены 13 неиспользуемых модулей (`extensions/{infobaseExtensionsList,extensionPicker,extensionRoots,extensionDumpTargets,extensionNames}.ts`, `metadata/{sourceFormatPick,sourceProperties}.ts`, `testing/yaxunitReleases.ts`, `shared/catalogNameConstraints.ts`, `utils/{configVersionUtils,dateUtils}.ts`, `{clusters,ibases}/index.ts`) и 8 соответствующих тестовых наборов (плюс очистка `extensionSelection.test.ts` и JSDoc в `updateDbDecision.ts`).
  - Удалены 9 мёртвых файлов из `resources/` (`autoAttachDebugTargetsView.html`, 4 SVG в `cluster-icons/`, `reset.css`, `templates/delivery.edf.template`, `treeview-screenshot.png`, `1c-icon.png`) и запись `"cluster-icons"` из манифеста публичных ресурсов.

### Добавлено и улучшено (`PUBLIC_MIT`)
- **Точка входа в OData Studio Console (`src/features/tools/treeStructure.ts`, `package.json`):** в дерево «1С: Инструменты → 1C-AGY-DEV» добавлена кнопка **`🌐 OData Studio Console`** (`1c-agy-tools.odata.openConsole`) и устранён дублирующийся префикс `1С:` в заголовке команды.

### Аудит кодовой базы («ДО vs ПОСЛЕ» относительно `upstream/main` `1592c38f`)
- **Публичный продакшн `src/` (без `src/test/` и `src/private/`):** `471 → 445` файлов (`-26`), `192,096 → 188,476` LOC (`-3,620`), остаток донорского кода `59,910 → 56,498` LOC (**`30.0%` донора / `70.0%` собственного кода AGY**, `+1.2 п.п.`).
- **Полный продакшн `src/` (включая `src/private/`, `39` файлов / `26,566` LOC):** `510 → 484` файлов, `218,662 → 215,042` LOC, доля кода AGY выросла до **`73.7%`** (`26.3%` донора).
- **Ресурсы `resources/` (по Git, `260` текстовых файлов):** удалено `9` мёртвых файлов (`-242` донорские строки: `5,765 → 5,523` LOC, **`8.1%` донора / `91.9%` AGY**).
- **Внешние доноры и рантаймы:** `md-sparrow` (`0%`), `vrunner` / `OneScript` / `OVM` (`0%`), `onec-debug-adapter` / `.NET 8` (`0%`).

### Документация (`PUBLIC_MIT`)
- Синхронизированы `README.md`, `walkthrough/step2-dependencies.md`, `walkthrough/step7-debug.md` и публичные руководства `docs/*.md`: удалены устаревшие инструкции по legacy-инструментам и добавлено описание возможностей `v0.9.84`–`v0.9.104` (нативный RDBG-отладчик, `ProjectsStudioViewProvider`, `ClusterStudioPanel` + `FastRacTransport`, `InfobaseImportStudioPanel`, 2/3-way сравнение и объединение, `Template.mxlx`, 7-вкладочный центр управления).

## [0.9.103] - 2026-12-22

### Исправлено (`PUBLIC_MIT`)
- **Возврат на основную конфигурацию после выбора CFE-расширения текущим проектом в «1С: Проекты» (`projectSolutionsModel.ts`, `commands.ts`, `projects-studio.{js,css}`):**
  - В `projectSolutionsModel.ts` добавлено поле `hasCurrentChild`: выбор дочернего CFE (`ext.isCurrent === true`) больше не выставляет `isCurrent = true` у родительского решения. Решение с активным дочерним расширением по-прежнему поднимается первым в `compareSolutions`, а на карточке основной конфигурации больше не горит ложный бейдж `Активный` и остаётся доступен пункт `✓ Сделать активным`.
  - В `decideProjectOpenAction` добавлена проверка `targetInsideWorkspaceFolder`: если окно открыто прямо на папке дочернего расширения, клик по родительскому решению открывает папку решения, а не оставляет выбранным расширение.
  - В `commands.ts` (`1c-agy-tools.projects.open`) список `windowSolutions` фильтруется только по `solutionRoot`/`configRoot`, реально присутствующим в окне.
  - В `projects-studio.js` / `projects-studio.css`: бейдж `Активный` и зелёный акцент отображаются на строке самого активного расширения; добавлен пункт контекстного меню **`↩ Сделать активной основную конфигурацию`**; авто-разворот ветки работает при `hasCurrentChild === true`; убран лишний блок `if (ext.isCurrent)` из `renderExternalRow` (`EPF`/`ERF`).
- **Тесты (`PUBLIC_MIT`):** добавлены регрессионные проверки в `projectSolutionsModel.node.ts` и `themeCoverage.node.ts`.

## [0.9.102] - 2026-12-22

### Исправлено и улучшено (`PUBLIC_MIT`)
- **Отключена ложная Unicode-подсветка кириллицы в редакторах `[bsl]` и `[sdbl]` (`package.json`):**
  - В `contributes.configurationDefaults` для `"[bsl]"` и `"[sdbl]"` добавлены `"editor.unicodeHighlight.ambiguousCharacters": false` и `"editor.unicodeHighlight.allowedLocales": { "ru": true }`, чтобы жёлтые рамки больше не появлялись на кириллических буквах в смешанных идентификаторах (например, `Команда1`, `Команда1НаСервере`, `HTTPЗапрос`). Реальные невидимые символы (zero-width space и т.п.) по-прежнему подсвечиваются.
- **Тесты (`PUBLIC_MIT`):** в `manifestCompat.node.ts` добавлена проверка `configurationDefaults` для `[bsl]` и `[sdbl]`.

## [0.9.101] - 2026-12-22

### Исправлено и улучшено (`PUBLIC_MIT`)
- **Быстрое автообновление ИБ разработки (`DEV_IB`) перед запуском отладки `F5` (`repoSyncCore.ts`, `repoSyncFeature.ts`, `debugConfigurations.ts`, `package.json`):**
  - Добавлена настройка `1c-agy-tools.debug.updateDevIbBeforeLaunch` (`"off" | "cfg" | "ext" | "both"`, по умолчанию **`"both"`**) и одноимённое переопределение в `launch.json` (для `attach` не выполняется).
  - Добавлены `computeEdtSourceFingerprint` (`stat`: `relPath|size|mtimeMs`, без чтения тел файлов и без спавна JVM) и `isEdtFingerprintMatch` (учитывает смену `DEV_IB_CONNECTION`). При отсутствии изменений в исходниках EDT `updateDevIbFromEdt` мгновенно пропускает `1cedtcli` и `1cv8` (`< 15 мс`, без лишнего уведомления в режиме `silentWhenUnchanged: true`).
- **Переименование кнопки в дереве команд (`treeStructure.ts`, `package.json`, `repoSyncFeature.ts`):**
  - Команда `1c-agy-tools.repoSync.updateDevIbFromEdt` переименована из `Обновить ИБ разработки (DEV_IB) из EDT` в **`Обновить ИБ`** (`🔄 Обновить ИБ`).
- **Фильтр по информационной базе в «Консоли кластеров 1С» (`cluster-studio.html`, `cluster-studio.js`):**
  - На вкладках **`2. Сеансы`** и **`3. Соединения и блокировки`** добавлен выпадающий фильтр по ИБ (`Все базы (N)` / `DEMOAI27 (0)` / `DEMOAI27-STR (2)` / …), чтобы сеансы других баз кластера (например, `DEMOAI27-STR`) не путались с целевой ИБ.
- **Исправление кнопки «Проверить» в разделе `6. Учётные данные и привязки` (`clusterCredentialsCore.ts`, `clusterStudioPanel.ts`):**
  - Добавлена `resolveDraftCredentialPassword`: пустая строка `""` в поле пароля (при подсказке «сохранён, оставьте пустым») больше не перезатирает пароль из `SecretStorage` при нажатии «Проверить». Для роли «Администратор ИБ» проверка выполняется по всем привязанным базам с точным указанием результата по каждой.
- **Тесты (`PUBLIC_MIT`):** расширены `repoSyncCore.node.ts`, `debugConfigurationProfile.test.ts` и `clusterStudioContracts.node.ts`.

## [0.9.100] - 2026-12-22

### Исправлено и улучшено (`PUBLIC_MIT`)
- **Автоповтор `/UpdateDBCfg -SessionTerminate force` при исключительной блокировке БД (`repoSyncCore.ts`, `repoSyncFeature.ts`, `infobaseNativeOps.ts`, `incrementalSync.ts`):**
  - Добавлены `analyzeExclusiveLockFailure` и `buildDesignerUpdateDbOnlyArgs` (опция `sessionTerminate?: 'disable' | 'force'` в `buildDesignerLoadXmlArgs`).
  - При обновлении ИБ из EDT / проекта / инкрементальной загрузке, если `1cv8 DESIGNER /UpdateDBCfg` падает с ошибкой исключительной блокировки и в списке мешающих сеансов **только фоновые задания**, расширение автоматически повторяет обновление БД с ключом `-SessionTerminate force` (без повторной загрузки XML, если сбой произошёл на этапе `/UpdateDBCfg`). Если обнаружены пользовательские сеансы — запрашивается подтверждение (`«Завершить сеансы и обновить БД»` / `«Отмена»`).
- **Единые имена конфигураций отладки в `launch.json` (`package.json`, `debugConfigurations.ts`, `envDefaults.ts`, `envSections.ts`):**
  - Все генераторы и сниппеты `launch.json` унифицированы на **`1C-AGY: Отладка 1С (запуск)`** и **`1C-AGY: Отладка 1С (подключение)`**.
- **Тесты (`PUBLIC_MIT`):** расширены `repoSyncCore.node.ts` (`analyzeExclusiveLockFailure`, `-SessionTerminate force`, `buildDesignerUpdateDbOnlyArgs`), `debugConfigurationProfile.test.ts` и `envSections.test.ts`.

## [0.9.99] - 2026-12-22

### Исправлено и улучшено (`PUBLIC_MIT`)
- **Автозавершение сессии нативного отладчика при закрытии окна 1С (`processOrchestrator.ts`, `onecDebugSessionCore.ts`):**
  - В режиме `launch` `launchOnecClient` возвращает `LaunchedClientHandle` и отслеживает события `exit`/`error` отсоединенного (`detached: true`, `unref()`) процесса `1cv8c`/`1cv8` без его принудительного завершения. При закрытии окна 1С сессия автоматически отправляет DAP-события `exited` и `terminated` (ровно один раз), и панель отладки сразу закрывается вместо зависания в состоянии «Running».
- **Корректное завершение и отключение сессии (`targetRegistry.ts`, `onecDebugSessionCore.ts`):**
  - `getOwnedClientTargetsForTerminate` теперь включает и клиентскую, и парную серверную цели того же `seanceId` (сохраняя защиту от завершения чужих сеансов на общем сервере).
  - Запрос `terminate` отвечает сразу и запускает асинхронное завершение только своих целей с последующей отправкой `terminated`; `disconnect` не вызывает повторно `terminateDbgTarget` для уже вышедшего клиента и автоматически возобновляет (`Continue`) сторонние остановленные потоки перед `detachDebugUI`.
- **Сниппеты `launch.json` (`package.json`):**
  - Одиночный сниппет `1С: Отладка (запуск)` заменён на два шаблона с латинским префиксом `1C-AGY`: `1C-AGY: Отладка 1С (запуск)` и `1C-AGY: Отладка 1С (подключение)` (с `debugServerPort: 1550`).
- **Тесты (`PUBLIC_MIT`):** в `nativeDebugSession.node.ts` добавлены 4 сценария жизненного цикла (автозавершение при закрытии 1С, безопасный `terminate` + `Continue` чужого потока, `attach` при `targetQuit`, реальный `LaunchedClientHandle`).

## [0.9.98] - 2026-12-22

### Исправлено и улучшено (`PUBLIC_MIT`)
- **Запуск отладки 1С без `.vscode/launch.json` (`debugConfigurations.ts`, `registerDebugFeature.ts`):**
  - Исправлен баг, при котором выбор `1C-AGY: Отладчик 1С:Предприятие` в диалоге `Select debugger` (кнопка **Run and Debug** / `F5`) при отсутствии `.vscode/launch.json` ничего не делал: VS Code передаёт пустой объект `{}` в `resolveDebugConfiguration`, а старая проверка `if (config.type !== DEBUG_TYPE) return config` молча возвращала `{}` без запуска и без ошибки. Добавлена проверка `isEmptyDebugConfiguration(config)`, подставляющая стартовую `launch`-конфигурацию (с проверкой `ensureWorkspaceTrusted`) и прогоняющая её через `resolveInProject`.
  - Регистрация `registerDebugConfigurationProvider` добавлена в `context.subscriptions` с явным `vscode.DebugConfigurationProviderTriggerKind.Initial`.
- **Автоопределение Схемы Б (`cfg/` + `cfe/<slug>/`) и отказоустойчивость генератора `launch.json` (`debugConfigurations.ts`, `envJsonBuilder.ts`, `serviceFilesCommands.ts`, `recreate.ts`):**
  - Выделен хелпер `resolveDebugSourceFieldsForFolder`, поднимающий корень до `solutionRoot` через `resolveMetadataSolutionRoot` и находящий `cfg/<Name>` + все расширения `cfe/<slug>/<Ext>` даже при активном подпроекте.
  - `provideDebugConfigurations` защищён `try/catch` (никогда не падает молча), безопасно обрабатывает отсутствие `runtime.getOutPath` и генерирует сразу обе конфигурации (`launch` и `attach`) с явным `debugServerPort: 1550`.
  - Генерация и пересоздание `.vscode/launch.json` из панели «1С: Служебные файлы» теперь также подставляют `rootProject`, `extensions`, `externalFilesSrc` и `externalFilesBuilds` Схемы Б.
- **Тесты (`PUBLIC_MIT`):** расширены `debugConfigurationProfile.test.ts` (пустой `{}`, чужой `type: 'node'`, Схема Б с корня и из подпроекта) и `envSections.test.ts` (`buildVscodeLaunchJson(true, schemeBDir)`).

## [0.9.97] - 2026-12-22

### Изменено и добавлено (`PUBLIC_MIT`)
- **Полная переработка панели «1С: Администрирование» (`1c-agy-tools-admin`, ADR-031):**
  - **Нативное высокопроизводительное ядро (`src/features/clusters/engine/`):**
    - `racRuntimeCache.ts` — TTL 30 с кэш путей `rac`/`ras`, списка установленных версий платформы и таблицы `resolvedVersionByAddress` (`selectFallbackRacVersions`).
    - `clusterTransport.ts` (`FastRacTransport`) — быстрый TCP pre-flight (`400 мс`) до запуска процесса `rac.exe`, negative health cache (`5 с`), singleflight-дедупликация, ограничитель параллелизма `Semaphore(6)` / `mapParallel()` и автопереключение версии `rac` при `version mismatch` (`8.5.1` ↔ `8.3.27`).
    - `clusterSnapshotCache.ts` — SWR-кэш (`TOPOLOGY_CACHE_TTL_MS = 60_000`, `OPERATIONAL_CACHE_TTL_MS = 5_000`) с раздельными `topologyClusters`/`topologyInfobases` и точечной инвалидацией (`invalidateConnection`/`invalidateCluster`/`invalidateInfobase`).
    - `clusterCredentialsCore.ts` («Привязки 2.0») — каскадное разрешение `explicit` > `clusterDefault` > `connectionDefault`, атомарные батч-обновления (`applyBatchInfobaseBindings`, `applyBatchClusterBindings`), сбор кандидатов из SWR-кэша и подсказок `ibases.v8i`, безопасный импорт `DEV_IB_*` из `.env` с жёсткой блокировкой `DEMOAI27-STR`.
    - `clusterValidationCore.ts` — чистая валидация черновиков подключений и наборов учётных данных.
  - **Единая 6-вкладочная консоль «Консоль кластеров 1С» (`clusterStudioPanel.ts`, `resources/webview/cluster-studio.{html,css,js}`):**
    - Вкладки: `Базы`, `Сеансы`, `Соединения и блокировки`, `Инфраструктура`, `Подключения и RAS`, `Учётные данные и привязки`.
    - Мультиселектный **Binding Drawer 2.0** и правый Slide-Over Property Inspector Drawer.
    - Устранение N+1 в `clusterService.ts` (`infobaseRecords` с `onlyWithCredentials`, `concurrency=6`, `onProgress`) и батчевые `terminateSessionsBatch` / `disconnectConnectionsBatch`; в `rasManager.ts` добавлен `getPortStatusesBatch`.
  - **Обе боковые панели переведены на `1C-AGY Studio UI` (`type: "webview"`):**
    - `ClusterStudioSidebarView` (`1c-agy-tools-admin-clusters`, `resources/webview/cluster-sidebar.{html,css,js}`) — заменила 5-уровневое TreeView, живой поиск, inline `▶ Запустить RAS` на офлайн-карточках, SWR-топология.
    - `IbasesStudioViewProvider` (`1c-agy-tools-admin-infobases`, `ibasesStudioModel.ts`, `resources/webview/ibases-studio.{html,css,js}`) — заменила TreeView, закреплённые/основные ИБ, сворачиваемые папки, чипы `Все`/`★ Закрепл.`/`Серверные`/`Файловые`, hover-действия и команда `1c-agy-tools.infobaseList.openInClusterStudio`.
  - Все 3 интерфейса соблюдают строгий CSP (`style-src {{CSP_SOURCE}}; script-src 'nonce-{{NONCE}}';`), безопасный DOM API (0 `innerHTML`/inline `<style>`/`<script>`), Light/Dark/High Contrast и `onDidChangeAnyTheme` → `agyThemeChanged`.
- **Удалены 18 устаревших донорских файлов:** `src/features/clusters/{connectionsEditor,activityPanel,propertiesPanel,clustersProvider,infobaseCredentialsPick,activityRequest,nodes}.ts`, `src/features/ibases/ibasesProvider.ts`, `src/test/features/clustersActivityRequest.test.ts` и `resources/webview/cluster-{connections,activity,properties}.{html,css,js}`.
- **Тесты (`PUBLIC_MIT`):** добавлены `clusterEngine.node.ts`, `clusterStudioContracts.node.ts` и `ibasesStudioModel.node.ts` (включены в `npm run test:node`); обновлены `editorWebviews.test.ts`, `themeCoverage.node.ts` и тесты кластеров.

## [0.9.96] - 2026-12-22

### Изменено и добавлено (`PUBLIC_MIT`)
- **Логический порядок вкладок `6` и `7` в «1C: AGY Фабрика & Настройка» (`agy-control-center.{html,css,js}`):**
  - Вкладки поменяны местами: **`6. Хранилище и 1C-REP`** теперь идёт перед **`7. GitLab и Runner`**, чтобы сервисная ИБ `*-STR`, URL Хранилищ и пароли `SecretStorage` заполнялись до 1-клик разворота GitLab и генерации `.gitlab-ci.yml`.
  - На вкладке `7. GitLab и Runner` добавлен предупреждающий баннер предварительных условий (если `SYNC_IB_CONNECTION` пуст/содержит `MyBase-STR` или не сохранены пароли ИБ/Хранилища) с быстрым переходом на вкладку 6.
- **Мульти-расширения CFE в `6. Хранилище и 1C-REP` (`repoSyncCore.ts`, `repoSyncFeature.ts`, `agy-control-center.{html,js}`):**
  - Вместо одного расширения отображается интерактивная таблица **всех** расширений проекта (`Вкл.` | `Расширение` + бейдж `Основное` | `Хранилище 1С (tcp://...)` | `Git-каталог` | `Проект EDT (без /src)`).
  - Настройки каждого расширения сохраняются в `.env` в отдельных плоских ключах `SYNC_EXT_<SLUG>_REPO_URL` и `SYNC_EXT_<SLUG>_ENABLED`, а основное расширение продолжает зеркалироваться в legacy-ключи `SYNC_REPO_EXT_*` / `SYNC_EXT_*`.
  - `generateGitlabCiFile`, `updateIbFromRepositories`, `dumpAndConvertToEdt` и `syncToGitBranch` теперь обрабатывают все включённые расширения со своими собственными URL Хранилищ, изолированными каталогами XML (`build/xml-sync/ext/<slug>`) и staging-ключами; в каскад `cfg/.gitlab-ci.yml` включаются только активные расширения с `.git`.
- **Чеклист установки Windows GitLab Runner (`agy-control-center.{html,css,js}`):**
  - В карточке `Г. Windows GitLab Runner` добавлена 4-шаговая полоса состояния (`1. gitlab-runner.exe` → `2. Токен glrt-...` → `3. config.toml (concurrent=1)` → `4. Служба Windows`) с живой подсказкой следующего действия.

### Исправлено (`PUBLIC_MIT`)
- **Рассинхрон `SYNC_EXT_GIT_DIR` с основным расширением (`gitlabProvisionService.ts`, `repoSyncFeature.ts`):** авторазворот GitLab больше не перезаписывает `SYNC_EXT_GIT_DIR` первым попавшимся по алфавиту расширением (например, `./cfe/vt` при основном `./cfe/osn/DEMOAI27.ОсновноеРасширение`).
- **Удаление «призрачных» папок рабочей области (`workspaceProjects.ts`, `infobaseImportPanel.ts`, `agyControlCenterProvider.ts`):** при открытии проекта в текущем окне добавлена функция `openFolderInCurrentWindowClean`, очищающая несуществующие папки на диске (или заменяющая окно через `vscode.openFolder`, если удалены все текущие папки) без создания `Untitled (Workspace)`.

## [0.9.95] - 2026-12-22

### Исправлено (`PUBLIC_MIT`)
- **Нормализация и валидация `GITLAB_GROUP_PATH` (`gitlabApiCore.ts`, `gitlabProjectCore.ts`, `gitlabProvisionService.ts`, `agyControlCenterProvider.ts`, `agy-control-center.html`):**
  - Добавлена функция `normalizeGitlabGroupPath`: автоматически извлекает относительный путь группы (например, `demo27/demoai27`) даже при вставке полного HTTP/HTTPS/SSH URL или SCP-строки (`git@host:group/sub.git`), убирая префикс `/groups/`, суффикс `/-/...` и `.git`.
  - В `ensureGroupHierarchy` добавлена валидация каждого сегмента пути с понятным сообщением об ошибке вместо сырого `POST /groups → HTTP 400`.
- **Совместимость `install-runner.ps1` с Windows PowerShell 5.1 и `gitlab-runner.exe` (`gitlabProjectCore.ts`, `gitlabProvisionService.ts`):**
  - В `buildWindowsRunnerInstallScript` комментарии и сообщения `Write-Host` / `Write-Warning` переведены на чистый ASCII (исключён обрыв строк из-за `—` и заглавной `Г` при чтении UTF-8 без BOM в Windows-1251).
  - Скрипт `install-runner.ps1` записывается с UTF-8 BOM (`\uFEFF`), а `config.toml` обновляется в UTF-8 без BOM (`UTF8Encoding($false)`).
- **Тесты (`PUBLIC_MIT`):**
  - В `gitlabApiCore.node.ts` добавлены тесты `normalizeGitlabGroupPath`, обработки полного URL и отклонения невалидного сегмента в `ensureGroupHierarchy`.
  - В `gitlabProjectCore.node.ts` добавлена проверка отсутствия типографских символов, записи `config.toml` без BOM и разбора `Parser::ParseFile` Windows PowerShell 5.1 для обоих вариантов (`bom` и `nobom`).

## [0.9.94] - 2026-12-22

### Исправлено (`PUBLIC_MIT`)
- **Убран дубль подменю `1c-agy-tools.metadata.createMenu` в `view/title` (`package.json`):** обе записи для `1c-agy-tools-metadata-tree` и `1c-agy-tools-metadata-navigator` объединены в одно условие `||`, что устраняет предупреждение `The 1c-agy-tools.metadata.createMenu submenu was already contributed to the view/title menu` при установке/переустановке `.vsix` и возвращает кнопку «Создать» в заголовок Навигатора метаданных.
- **Надёжный мульти-проектный резолв `.env` во всех 4 MCP-серверах (`techlog_ch`, `data_1c`, `rag_1c`, `runtime_1c`, `agyCore.ts`, `agyControlCenterProvider.ts`):**
  - В инструменты `techlog_*`, `onec_data_*`, `rag_1c_*` добавлен опциональный параметр `workspace_root`, а чтение `.env` переведено на изолированное per-call разрешение без перезаписи глобального `os.environ` между разными проектами.
  - При запуске глобального плагина Antigravity из каталога плагина (`cwd` внутри `plugin_root`) серверы больше не принимают заглушку `plugin_root/.env` за `.env` проекта, а используют fallback-указатель активного проекта `~/.1c-agy-tools/active-project-env.json` (без секретов и без записи `AGY_PROJECT_ENV` в глобальный `mcp_config.json`).
  - `agyControlCenterProvider.ts` автоматически обновляет указатель активного проекта при открытии/обновлении панели, сохранении `.env`, установке плагина и смене активного проекта; обновлены рекомендации в правилах/агенте/скилле `1c-expert-tech`.
- **Чистая сборка VSIX:** перед упаковкой `.vsix` очищается `out/`, чтобы исключить остаточные небандленные JS-файлы от `tsc`.

## [0.9.93] - 2026-12-22

### Добавлено и улучшено (`PUBLIC_MIT`)
- **Единый `1C-AGY Studio UI` и 7-вкладочная панель «1C: AGY Фабрика & Настройка» (`agy-control-center.{html,css,js}`, `agyControlCenterProvider.ts`):**
  - Интерфейс переведён на общие токены `--agy-*` (`agy-studio-ui.css`) со строгим CSP (`style-src {{CSP_SOURCE}}; script-src 'nonce-{{NONCE}}';`), без inline-стилей/скриптов и без прямой вставки HTML (исключительно DOM API).
  - В шапку добавлены быстрые действия (`+ Из ИБ`, `⬇ Из GitLab`, `↻ Обновить`), 2 ряда кликабельных карточек статуса и сворачиваемый/копируемый/очищаемый журнал операций.
- **Схема Б (`grouped`: `cfg/` + `cfe/<slug>/`) по умолчанию, реестр CFE и inline-валидация (`projectExtensionsCore.ts`, `edtWorkspaceLayout.ts`, `infobaseExtensionsCore.ts`, `createProjectFromInfobase.ts`, `infobaseImportPanel.ts`):**
  - В мастере импорта из ИБ и на вкладке `1. EDT и .env` добавлен выбор раскладки `PROJECT_LAYOUT`: Схема Б (`grouped`, по умолчанию в UI) и Схема А (`flat`, плоский EDT Workspace), автоподбор `slug` расширений (`suggestExtensionSlug`), а также создание стартового `.env` и файлов `.antigravityignore` / `.geminiignore` без записи паролей.
  - На вкладке `1. EDT и .env` добавлена таблица всех CFE-расширений рабочей области с radio-выбором основного расширения (`EDT_EXT_SRC` синхронизируется с `SYNC_REPO_EXT_NAME`, `SYNC_EXT_EDT_DIR`, `SYNC_EXT_GIT_DIR`), безопасная атомарная миграция А→Б с откатом и inline-подсказки валидации `.env` (`_` в `PROJECT_PREFIX`, `executor.cmd`, одинарный `\` в `RUNTIME_1C_ALLOWED_DBS`, `*-STR` и отсутствие `/src` в `SYNC_*_EDT_DIR`).
- **Новая вкладка `6. GitLab и Runner` (`src/features/gitlab/{gitlabApiCore,gitlabProjectCore,gitlabProvisionService}.ts`, `projectsStudioView.ts`):**
  - Клиент GitLab REST API v4: проверка подключения, 1-клик разворот групп/подгрупп и репозиториев `<group>/cfg` и `<group>/cfe/<slug>`, выпуск `GIT_PUSH_TOKEN` (Group Access Token с fallback на Project Access Token), запись CI/CD-переменных группы, создание токена раннера (`glrt-...`), настройка Pipeline Schedule и статус последнего пайплайна.
  - Протокол Git remote по умолчанию — `SSH` с переключателем на `HTTP / HTTPS`; при 1-клик развороте передаётся `-c http.extraHeader=...` без сохранения токена в `.git/config`.
  - Импорт существующего проекта из GitLab (команда `1c-agy-tools.gitlab.importProject`, кнопка `⬇ GitLab` в «1С: Проекты») с автоопределением Схемы Б/А.
  - Установка Windows GitLab Runner: загрузка `gitlab-runner-windows-amd64.exe` в `C:\GitLab-Runner` с проверкой заголовка `MZ` PE, генерация `install-runner.ps1` (`concurrent = 1`, без `--tag-list` для `glrt-`) и запуск с UAC-подтверждением; блок синхронизации с Хранилищем 1С перенесён на вкладку `7. Хранилище и 1C-REP`.
- **Улучшения `repoSync` (`repoSyncCore.ts`, `repoSyncFeature.ts`):**
  - В `.gitlab-ci.yml` для `$pushUrl` динамически сохраняется схема `http`/`https` из `$env:CI_REPOSITORY_URL`, тег раннера берётся из `GITLAB_RUNNER_TAG`, а в `multiRepo`-режиме автоматически обнаруживаются все `cfe/*/.git` для генерации каскадных триггеров.
- **Тесты (`PUBLIC_MIT`):**
  - Добавлены 3 набора unit-тестов (`projectExtensionsCore.node.ts`, `gitlabApiCore.node.ts`, `gitlabProjectCore.node.ts`) в `scripts.test:node` и зарегистрирован домен `'gitlab'` в `identifiers.test.ts`.

## [0.9.92] - 2026-12-21

### Исправлено и добавлено (`PUBLIC_MIT`)
- **Надёжное удаление проектов в «1С: Проекты» (`workspaceMetadataIndexHost.ts`, `projectRemovalCore.ts`, `projectsStudioView.ts`):**
  - Добавлено точечное освобождение наблюдателей и debounce-таймеров индекса метаданных `disposeWorkspaceMetadataIndexForRoot(targetRoot)` перед удалением каталога с диска.
  - Добавлена функция `classifyTrashDeleteError` для классификации отказов корзины ОС (Windows Shell `Operation was aborted`, длинные пути >260 символов, занятые файлы `.metadata/.lock`, права доступа).
  - При отказе корзины добавлены повторная попытка (через `350 мс`) и интерактивный диалог восстановления: «Повторить в корзину», «Удалить навсегда (без корзины)» (с отдельным модальным подтверждением, через `fs.promises.rm` в обход лимита Windows Shell 260 символов), «Только скрыть из списка» и «Показать в проводнике».
- **Создание внешних отчётов (ERF) и внешних обработок (EPF) из дерева метаданных (`metadataNavigatorCore.ts`, `package.json`, `registerMetadataFeature.ts`):**
  - В контекстное меню корня основной конфигурации (как в Studio-навигаторе, так и в нативном дереве, исключая корни расширений CFE) добавлены пункты «Создать внешний отчёт» и «Создать внешнюю обработку».
  - Команда `addExternalArtifact` теперь определяет корень решения через `resolveMetadataSolutionRoot`, спрашивает имя объекта через `showInputBox` (с проверкой идентификатора 1С и уникальности каталога), подтягивает `Runtime-Version` из `DT-INF/PROJECT.PMF` базового проекта и инвалидирует кэш раскладки решения и конфигурации.
- **Изоляция окружений при работе с несколькими проектами (`agyControlCenterProvider.ts`, `odataStudioPanel.ts`, `debugEvaluatePanel.ts`, `repoSyncFeature.ts`):**
  - Из глобального `mcp_config.json` убрана запись `AGY_PROJECT_ENV`, чтобы разные проекты не перезаписывали окружение друг друга (каждый MCP-сервер читает `.env` из своего рабочего каталога).
  - В `AgyControlCenterProvider.saveExtensionSettings` применён `configurationWriteTarget(root)` (`WorkspaceFolder` в multi-root окне вместо общего `Workspace`), добавлена автоперезагрузка состояния при смене активного проекта (`onDidChangeCurrentProject`), а `detectDefaultEdtSrc` теперь пропускает CFE-расширения при автоопределении основной конфигурации.
  - Состояние `OData Studio Console` (`TARGET_URLS`, `HISTORY`, `SELECTED_TARGET`) и история вычисления выражений отладки (`debugEvaluatePanel`) переведены на per-project `projectMemento`.
  - В `RepoSyncService.getProjectSecret` убран тихий fallback на глобальный ключ при непустом `root`, исключающий утечку секретов между проектами.
- **Тесты (`PUBLIC_MIT`):**
  - Регрессионные Node-тесты обновлены для поддержки стандартной раскладки 1C:EDT Workspace и переменной окружения `DEMOAI27_ROOT`.

## [0.9.91] - 2026-12-21

### Добавлено и ускорено (`PUBLIC_MIT`)
- **Встроенный нативный TypeScript-отладчик 1С (`1C-AGY Native Debug Engine`, `src/features/debug/native/`):**
  - Запущен по умолчанию через `vscode.DebugAdapterInlineImplementation` (настройка `1c-agy-tools.debug.engine`: `"native"` по умолчанию, `"legacy"` оставлен как временный fallback без фоновой автозагрузки `.NET`-адаптера в режиме `"native"`). Zero-IPC, Zero-DotNet, 0 новых npm-зависимостей.
  - **RDBG HTTP транспорт (`rdbg/`):** единый Keep-Alive пул `node:http`/`node:https` (таймаут idle 60 с, пер-командные таймауты и `AbortSignal`), шаблонный XML-кодек с UTF-8 BOM и переиспользуемым `fast-xml-parser` (без динамической генерации `XmlSerializer` и без EMF DOM), матрица возможностей `getRDbgAPIVer` (`8.3.10`–`8.3.27+`, включая точные теги `degugAreaName`, `inacessibleModuleID`, `RDBGSetBreamOnNextStatementRequest`).
  - **Ленивый O(1) резолвер модулей (`metadata/`):** 0 мс скана диска на старте (только 4 КБ шапки `Configuration.mdo`/`.xml`), каноническая таблица всех 12 слотов `propertyID` (вкл. `SettingsStorage.managerModule`, `Bot`, `IntegrationService`, `WebSocketClient`, `ExternalDataSource.*`), опора на горячий L1-кэш `WorkspaceMetadataIndex.tryGetCatalogSnapshot()` (0 дисковых операций), детерминированный обратный резолв по `StackItemViewInfoData.presentation`, поддержка EDT, Designer XML, CFE и внешних EPF/ERF.
  - **RU+EN анализатор BSL (`bslLineAnalyzer.ts`):** кэш анализа по `(path, mtimeMs)`, поддержка `Procedure`/`Function`/`EndProcedure`/`EndFunction`/`Var`/`&Instead`/`&ChangeAndValidate`, точное зеркалирование точек CFE с приведением к исполняемой строке.
  - **Оркестрация процессов и адаптивный опрос (`runtime/`):** deadlock-free запуск локального `dbgs` (`stdio: 'ignore'`, `fs.watch` + 15 мс, IPv6-safe парсинг порта), прямой отвязанный `spawn` `1cv8c`/`1cv8` без второго процесса-прослойки, числовая сортировка версий платформы (`8.3.27 > 8.3.9`), burst-ping (`15 мс` → `200 мс` idle с `wakeNow()`), монотонный генератор `threadId` (фикс коллизии `Count + 1`), безопасный `terminate` на общем кластере.
  - **Ядро вычислений, точек и замера (`core/`):** атомарный `initSettings` на `configurationDone` ДО старта клиента 1С (0 пропущенных стартовых точек!), гарантированные DAP-ответы на `next`/`stepIn`/`stepOut`/`continue`/`pause`, корректные локальные переменные при останове по исключению, `stopEpoch`-кэш (0 утечек handles), синхронный fast-path `calcWaitingTimeMs = 300`, микро-батчинг `evalExpr` (5 мс окно, до 32 выражений за 1 HTTP POST), нативная пагинация 8.3.21+ и предзагрузка inline-колонок строк таблиц (1 HTTP вместо 201+), 8.3.24+ `hitCondition` (`==`/`<=`/`>=`/`%`) и нативные logpoints, многофильтровая `setBreakOnRTE` (вкл. `!исключение`), нативный `modifyValue`, склейка клиент-серверного стека по `seanceId` (`1c-agy-tools.debug.mergeClientServerCallStack`), классификация `DebugNamingCollections`, инкрементальный `MeasureAggregator` (`O(Δ)` + троттлинг 150 мс) и zero-HTTP fast-path для `debugSnapshot.ts`.
  - **Тесты (`PUBLIC_MIT`):** добавлены 4 набора Pure-Node тестов (`rdbgXmlCodec.node.ts`, `lazyModuleResolver.node.ts`, `bslLineAnalyzer.node.ts`, `nativeDebugSession.node.ts` поверх реального loopback mock RDBG HTTP-сервера).

### Исправлено (`PUBLIC_MIT`)
- **Ложное предупреждение о перезаписи в мастере импорта из ИБ (`InfobaseImportStudioPanel`):**
  - Исправлено отображение строки `Перезаписать существующие проекты (...)` во время выполнения импорта и сразу после успешного создания проекта (панель перевалидировала только что созданные самим мастером папки на диске).
  - Флаг `allowOverwrite` и результат `lastResult` теперь сбрасываются при повторном открытии (`reconfigure`, включая сброс `projectName`), смене режима, ИБ, базового проекта, имени проекта, типа/каталога рабочей области и после успешного импорта.
  - Добавлено автообновление списка проектов и перепроверка конфликтов при возврате фокуса на вкладку мастера (`onDidChangeViewState`), чтобы удаление проекта с диска сразу очищало предупреждения.
  - В `infobaseExtensionsCore.ts` добавлена функция `isNonEmptyOrProjectDirectory`: пустые остаточные каталоги больше не считаются конфликтом перезаписи; в тексте предупреждения о реальном конфликте теперь выводится путь каталога на диске.

## [0.9.90] - 2026-12-21

### Добавлено (`PUBLIC_MIT`)
- **Единый Studio UI мастер импорта конфигурации и расширений из ИБ (`1C-AGY Studio UI`):**
  - Добавлена панель `InfobaseImportStudioPanel` (`src/features/ibases/infobaseImportPanel.ts`, `resources/webview/infobase-import.{html,css,js}`) со строгим CSP (`nonce`, `0` `innerHTML`, `0` `'unsafe-inline'`), поддержкой Dark/Light/High Contrast тем (`agy-studio-ui.css`) и двумя режимами в духе 1C:EDT 2026.2.2:
    - **«Конфигурация и расширения»** — замена текстового ввода имён расширений через запятую на живую таблицу с чекбоксами, иконкой `CFE`, редактируемой колонкой `Имя проекта` (`<Проект>.<ИмяРасширения>`), выбором версии платформы (`--version` в `1cedtcli import`), режимом рабочей области (`Новая` / `Существующая`), встроенным вводом учётных данных (`SecretStorage`), чекбоксом привязки ИБ и живым прогрессом/отменой/быстрыми действиями.
    - **«Импорт расширений в проект»** — добавление новых расширений из ИБ в существующий **Базовый проект** (`Base-Project` в `DT-INF/PROJECT.PMF`, раскладка `<solutionRoot>/cfe/<ProjectName>` при наличии `cfe/` или `<workspaceDir>/<ProjectName>` для стандартного EDT Workspace) либо создание независимых проектов расширений (с явным предупреждением «Если не выбрать базовый проект, то будут созданы независимые проекты расширений.»). Строки автоматически размечаются статусами **`Новое в ИБ`**, **`Уже в проекте`** и **`Конфликт`**.
  - Добавлено чистое Node-ядро `src/features/ibases/infobaseExtensionsCore.ts`: получение списка расширений через штатную команду `1cv8 DESIGNER /DumpDBCfgList -AllExtensions` (и быстрый путь `ibcmd extension list` для файловых ИБ) с 5-минутным кэшем, пакетная выгрузка всех расширений `/DumpConfigToFiles -AllExtensions` за один запуск `1cv8` при выборе `>= 2` расширений, пересчёт имён проектов с сохранением ручных правок, раскладка `cfe/` / EDT Workspace / независимых проектов и валидация формы (включая защиту `DEMOAI27-STR`).
  - Добавлена команда **`1c-agy-tools.infobaseList.importExtensions`** («Импортировать расширения из ИБ…») в контекстное меню «1С: Администрирование → Информационные базы» и пункт **`+ Импортировать расширения из ИБ…`** в контекстное меню карточки решения в «1С: Проекты».
  - В `repoSyncCore.ts` (`buildEdtImportArgs`) добавлен необязательный флаг `--version`, в `edtWorkspaceLayout.ts` (`planEdtWorkspaceCreate`) добавлен `extensionSpecs` для кастомных имён проектов расширений.
- **Тесты (`PUBLIC_MIT`):**
  - Добавлен набор `src/test/ibases/infobaseExtensionsCore.node.ts` и расширен `src/test/ibases/createProjectFromInfobaseLayout.node.ts`.

## [0.9.89] - 2026-12-21

### Исправлено и улучшено (`PUBLIC_MIT`)
- **Умный `solutionRoot` для Навигатора метаданных, восстановление CFE и внешних `EPF`/`ERF` (`src/features/metadata/`):**
  - Создан чистый Node-модуль `src/features/metadata/metadataSolutionRoot.ts` (`resolveMetadataSolutionRoot`, `isSameOrUnderSolutionPath`) с реэкспортом и `< 5 мс` memoization в `metadataTreeService.ts` (`clearMetadataSolutionRootCache`): если выбранная основная конфигурация вложена в EDT Workspace или контейнер решения (`DEMO27MRGEDT\DEMO27MRGEDT` → `DEMO27MRGEDT`, `DEMOAI27\cfg\DEMOAI27` → `DEMOAI27`) и в родительском решении ровно одна основная конфигурация плюс соседние CFE и/или `EPF`/`ERF` (при наличии структурных признаков контейнера `.metadata`, `.agt/infobase-links.json`, `.env`, `cfg/`+`cfe/` или `Base-Project`), корень Навигатора автоматически поднимается до `solutionRoot` (`dto.projectRoot`). При явном выборе CFE-расширения или наличии конкурирующих основных конфигураций ложного подъёма не происходит.
  - В `edtFastScanner.ts` добавлен быстрый асинхронный `discoverEdtExternalFoldersAsync` (глубина `0..2`, обход без захода в `src/` и `.agt`), интегрированный в `scanEdtProjectCompactAsync`, а в `discoverEdtSourcesAsync` и `edtMetadataTree.ts` (`discoverEdtSources`) унифицирована классификация CFE-расширений по `ObjectBelonging=Adopted`, `DT-INF/PROJECT.PMF` (`Base-Project`) и `.project` (`V8ExtensionNature`), независимо от наличия `.agt/infobase-links.json` во вложенной конфигурации.
  - В `workspaceMetadataIndex.ts` добавлены самовосстановление устаревшего L2-кэша `.agt/metadata-index/v1/manifest.json` при расхождении набора источников/внешних папок (`ensureLoadedFromL2OrBuild`) и глубокая проверка CFE и `EPF`/`ERF` в `revalidateNow({ deep })` с сохранением no-op подавления.
  - В `metadataTreeView.ts` (`MetadataTreeDataProvider`) привязка `_workspaceRoot`, `rebuildItemCache`, `bindIndexDeltaWatcher` и расчёт `scope`/`externalSignature` переведены на `treeRoot = dto.projectRoot || root`, метод `showsProject(root)` сделан публичным и учитывает `sameProjectRoot(root, this._workspaceRoot) || isSameOrUnderSolutionPath(root, this._workspaceRoot)`; в `registerMetadataFeature.ts` команда `1c-agy-tools.cfe.borrowObject` использует `tree.projectRoot || root`.
- **Приоритет `solutionRoot` при выборе решения и размещение `.agt/infobase-links.json` (`src/features/projects/`, `src/features/ibases/`, `resources/webview/`):**
  - В `projectSolutionsModel.ts` (`decideProjectOpenAction`), `commands.ts` (`windowSolutions`) и `resources/webview/projects-studio.js` при открытии/выборе карточки решения приоритет отдан `solutionRoot` (если зарегистрирован в `windowProjectRoots`, с fallback на `configRoot` для чистых EDT Workspace), тогда как клик по дочернему CFE-расширению по-прежнему фокусируется на выбранном CFE.
  - В `edtWorkspaceLayout.ts` добавлен чистый хелпер `resolveWizardInfobaseLinkTargets`: в режиме `newWorkspace` мастер `createProjectFromInfobase.ts` записывает `.agt/infobase-links.json` и прогревает индекс метаданных строго на уровне `workspaceDir` (не дублируя `.agt` внутрь `<workspaceDir>/<ProjectName>`).
- **Тесты (`PUBLIC_MIT`):**
  - Добавлен набор `src/test/metadata/metadataSolutionRoot.node.ts` (подъём `DEMO27MRGEDT` и `DEMOAI27`, read-only проверка реального `DEMOAI27`, защита от ложного подъёма для CFE и нескольких основных конфигураций, `discoverEdtExternalFoldersAsync`, `showsProject`/`treeRoot`, warm-cache `< 5 мс`, L2 self-heal и `revalidateNow({ deep: true })`), обновлён `src/test/projects/projectSolutionsModel.node.ts` и `src/test/ibases/createProjectFromInfobaseLayout.node.ts`.

## [0.9.88] - 2026-12-21

### Изменено и добавлено (`PUBLIC_MIT`)
- **Единый список в Studio-панели «1С: Проекты» (`projects-studio.{html,css,js}`, `projectsStudioView.ts`):**
  - Убрано разделение и заголовки секций **«В этом окне»** и **«На диске»** — рендерится единый плоский список карточек решений (`allSolutions`) с детерминированной сортировкой: активный проект текущего окна всегда первый сверху (зелёная рамка и бейдж `Активный`), далее остальные открытые в multi-root окне (бейдж `В окне`), затем `★ Избранные` и прочие проекты по алфавиту.
  - В панели фильтров оставлены 3 чипа: **`Все (N)` | `★ Избранные (K)` | `CFE (M)`** (чип `В окне` и inline-кнопка `+` на карточке убраны без нарушения работы `workspaceProjects.ts` для multi-root).
  - Упорядочено 9-пунктовое контекстное меню проекта (`Открыть проект` / `✓ Сделать активным`, `↗ Открыть в новом окне`, `⇄ Сравнить…`, `🔗 Привязать к ИБ…`, `☆/★ Избранное`, `Открыть в 1C:EDT`, `Показать в проводнике`, условный `⚠ Мигрировать плоский EDT-проект` и красный пункт `🗑 Удалить проект…`), без legacy-пунктов `+ В окно` и `Убрать из окна`.
- **Безопасное скрытие и удаление проектов с встроенным подтверждением (`projectRemovalCore.ts`, `projectSolutionsModel.ts`, `oneCLocator.ts`, `projectsStudioView.ts`):**
  - Создан чистый Node-модуль `src/features/projects/projectRemovalCore.ts` (`normalizeHiddenRoots`, `addHiddenRoot`, `removeHiddenRoot`, `isHiddenRoot` и защитная валидация `validateProjectTrashTarget` против удаления корней ФС, `os.homedir()`, системных каталогов и предков других открытых проектов/папок рабочей области).
  - В `projectSolutionsModel.ts` добавлены `hiddenRoots`, `hiddenSolutions`, `hiddenCount` и плоская сортировка `allSolutions` с правилом «явно открытый в окне проект (`inWindow`) не скрывается»; в `oneCLocator.ts` добавлены `removeProjectPath` и `restoreProjectPaths` с синхронизацией `projects_cache_1c.json`.
  - В карточке проекта при выборе `🗑 Удалить проект…` раскрывается компактная встроенная панель подтверждения (без `innerHTML`, с поддержкой `Escape`): по умолчанию чекбокс `☐ Поместить файлы в корзину` снят (скрытие проекта с записью в `1c-agy-tools.projects.hiddenRoots.v1`, очисткой избранного/`OneCLocator` и кнопкой «Отменить»), а при включении чекбокса выполняется удаление строго в **Корзину ОС** (`vscode.workspace.fs.delete(..., { useTrash: true })`) с предварительным освобождением multi-root папок, проверкой доверия и защитой единственной открытой папки.
  - Внизу панели при `hiddenCount > 0` отображается компактная строка `Скрыто проектов: N` с кнопкой **`Восстановить…`** (QuickPick для возврата одного или всех скрытых проектов).

## [0.9.87] - 2026-12-21

### Добавлено и улучшено (`PUBLIC_MIT`)
- **Умное разрешение многопроектных контейнеров в «Сравнении и объединении» (`compare/`):**
  - В `compareSourceResolver.ts` добавлены `listContainerSources` и расширенный `detectSourceDirectoryLayout` (глубина `0..3` с поддержкой прямого `src/`, `.env` `EDT_PROJECT_SRC`/`SYNC_CFG_EDT_DIR`, многопроектных контейнеров и EDT Workspace без захода внутрь `src/`), с приоритетом основной конфигурации (`V8ConfigurationNature`, отсутствие `Base-Project` / `Adopted`) перед CFE-расширениями и дедупликацией кандидатов.
  - В `compareMergePanel.ts` и `resources/webview/compare-merge.{html,css,js}` добавлены авторазрешение контейнеров в `openArgs`, неблокирующие (cache-first + `availableSourcesUpdated`) селекты пресетов источников из окна и с диска (включая отдельные CFE-расширения без добавления в VS Code Workspace), а также исправлена вёрстка карточек источников на узком окне.
- **100% EDT-совместимые Workspace из ИБ и миграция плоских проектов (`ibases/`, `projects/`):**
  - Создан чистый Node-модуль `src/features/ibases/edtWorkspaceLayout.ts` (`planEdtWorkspaceCreate`, `isValidEdtWorkspaceDir`, `inspectFlatEdtProjectSync`, `migrateFlatEdtProjectFiles`) и обновлён мастер `createProjectFromInfobase.ts`: два режима расположения (**«Новая рабочая область EDT»** и **«Добавить в существующую рабочую область EDT»**), прямой вызов `1cedtcli -data <workspaceDir>` (без временного `edt-ws`), отвязка старых регистраций через `detachProject` при перезаписи, структура CFE `<ProjectName>.<ExtName>` (`Base-Project`), запись `.agt/infobase-links.json` в `workspaceDir` и `projectDir`, 4 финальных действия.
  - Добавлена команда **`1c-agy-tools.projects.migrateFlatEdtProject`** (`flatEdtMigrationCommand.ts`) для безопасной миграции плоских EDT-проектов в структуру `<dir>/<ProjectName>/` + `.metadata/` с предварительным бэкапом и защитой/откатом при `EPERM`/`EBUSY` или чужих проектах.
- **Единая модель решений и безопасное переключение/сравнение (`projectSolutionsModel.ts`, `commands.ts`, `workspaceProjectCommands.ts`):**
  - Реализована `buildProjectSolutionsModel` с асинхронным `mtimeMs`-кэшированием, схлопыванием контейнера `A` и единственной основной конфигурации `B` в единый `ProjectSolutionGroup`, группировкой дочерних CFE и внешних `EPF`/`ERF`, а также дедупликацией между окном и диском.
  - Добавлена `decideProjectOpenAction`: переключение на проект текущего окна выполняется мгновенно (без `vscode.openFolder` и ложного диалога *«Do you want to save your workspace configuration as a file?»*), а для несохранённых `Untitled Multi-Root Workspace` предлагается безопасный выбор («Добавить в это окно» / «Открыть в новом окне»). `buildCompareOpenArgs` поддержал 1–3 цели как из окна (`workspaceProject`), так и с диска (`fileSystem`).
- **Единая Studio-панель «1С: Проекты» (`1C-AGY Studio UI`):**
  - Три legacy `TreeView` (`workspace`, `favorites`, `all`) в контейнере `1c-agy-tools-projects` заменены на единую неблокирующую `WebviewView` `1c-agy-tools-projects-studio` (`projectsStudioView.ts`, `resources/webview/projects-studio.{html,css,js}`, `retainContextWhenHidden: true`, строгий CSP без `innerHTML`/`'unsafe-inline'`, Light/Dark/High-Contrast) с живым поиском, чипами `Все | В окне | ★ Избранные | CFE`, чекбоксами для 2-way/3-way сравнения, инлайн-кнопками и контекстным меню (включая «Открыть в 1C:EDT», условную миграцию плоского EDT-проекта и удаление из окна).

## [0.9.86] - 2026-12-20

### Добавлено
- **Wave E1 (Studio UI & Webview Hardening)**: завершено выравнивание всех webview-поверхностей и редакторов под единый **Studio UI** (`agyUiCssUri`, `AGY_UI_ATTRS`, `onDidChangeAnyTheme`), строгий CSP без `'unsafe-inline'` и нулевое использование `innerHTML` / `outerHTML` / `insertAdjacentHTML`; добавлен нативный инспектор `.cf`/`.cfe`/`.epf`/`.erf` (`ArtifactPreviewProvider`), кэшируемый сканер списка дел (`todoScanner`) и production-сборка `esbuild.config.mjs --prod` без `.map` в VSIX.
- **Wave E2 (`ProjectRuntimeContext` & Native 1C Pipeline)**: введён унифицированный контекст проекта `ProjectRuntimeContext` (1C:EDT + `.agt/infobase-links.json` + `.env`), заменены устаревшие абстракции `OneScript` / `vrunner` / `packagedef` / `env.json`.
- **Wave E3 (`OData Studio Console`)**: добавлена интерактивная панель OData Studio (`1c-agy-tools.odata.openConsole`, `ODataStudioPanel`) для обзора сущностей `$metadata`, выполнения `GET/POST/PATCH/DELETE`-запросов, выбора полей (`$select`, `$filter`, `$top`, `$orderby`, `$expand`) и экспорта результатов.
- **Wave E4 (Редактор связей и профилей запуска)**: переработан нативный редактор `.agt/infobase-links.json` (`ProfileEditorProvider`, приоритет `default`) с безопасным редактированием `.env`-переменных и проверкой подключений к ИБ.

### Изменено и удалено
- Удалена устаревшая поддержка `OneScript` / `vanessa-runner` / `packagedef` / `env*.json` из манифеста, команд, деревьев и тестов (`test:node` обновлён под актуальный набор unit-тестов).
- Обновлены JSON-схемы `.agt/hooks.schema.json` и `.agt/pipelines.schema.json`, расширен автоматический гейт `themeCoverage.node.ts` и аудит `.vsix` (`04_vsix_package_audit.py`).

## [0.9.85] - 2026-12-20

### Новые возможности и исправления (`PUBLIC_MIT`)
- **Умный выбор версии платформы 1С, профили запуска ИБ и автоповтор при расхождении версий:**
  - В `src/shared/platformBinary.ts` / `platformSettings.ts` добавлен единый резолвер `resolveEffectivePlatformVersion` (приоритет: профиль ИБ → `v8i` → `1c-agy-tools.platform.version` → `.pmf` проекта → `1cestart.cfg`), `readProjectPmfPlatformVersion` и RU/EN парсер `parseServerVersionMismatch`.
  - В панель «1С: Администрирование → Информационные базы» добавлена команда **«Параметры запуска ИБ…»** (`1c-agy-tools.infobaseList.configureLaunch`), доступная для **всех** баз (включая `ibaseReadOnly` из `CommonInfoBases`), с сохранением в `globalState` и синхронизацией с `.agt/infobase-links.json`; команда редактирования `.v8i` переименована в **«Свойства ИБ (v8i)…»**.
  - Добавлен однократный автоповтор операции на установленном `1cv8.exe` нужной серверной версии при ошибке *«Различаются версии клиента и сервера»* (`CheckConfig`, `UpdateDBCfg`, `DumpCfg`, `LoadCfg`, `DumpIB`, `RestoreIB`, создание EDT-проекта из ИБ и ветка `infobase` в `compareSourceResolver.ts`).
  - `startLocalRas` теперь передаёт `platformVersion ?? projectPlatformVersion()` в `RasManager`.
- **Полноценный Studio-редактор табличных документов (`Template.mxlx`):**
  - `edtTemplateScaffold.ts` генерирует каркас **`10×25`** с полными пространствами имён EDT, `<languageSettings>`, базовым шрифтом Arial 9pt и `<format>`.
  - В `edtMxlxParser.ts` добавлены чистые XML-мутаторы (`updateMxlxCell` с `text`/`parameter`/`template`, `resizeMxlxGrid`, `toggleMxlxMerge`, `applyMxlxFormat`, `upsertMxlxNamedArea`, `deleteMxlxNamedArea`).
  - `spreadsheetHtml.ts` и `openSpreadsheetPanel.ts` гарантируют минимальную сетку **`10×20`**, редактируемость пустых ячеек, 30-шаговый стек Undo, удаление именованных областей и открытие исходного XML.
  - Переработаны `resources/webview/spreadsheet.{html,css,js}` по дизайн-системе `1C-AGY Studio UI` (строгий CSP, без `innerHTML`): 2-рядная панель инструментов, строка формулы, выделение диапазонов, клавиатурная навигация (`Enter`/`Tab`/`F2`/`Delete`/`Ctrl+Z`).
- **Обновлённые иконки Activity Bar и документация:**
  - Перерисованы `resources/activitybar-projects.svg` и `resources/activitybar-admin.svg` в едином контурном стиле `24×24`.
  - Добавлено руководство [`docs/USER_GUIDE_PROJECTS_ADMIN_COMPARE.md`](docs/USER_GUIDE_PROJECTS_ADMIN_COMPARE.md).

## [0.9.84] - 2026-12-19

### Новые возможности и исправления (`PUBLIC_MIT`)
- **Волна A — Полное исправление макетов в дереве метаданных и Studio Object Editor:**
  - Добавлен единый синхронный модуль [`edtTemplateScaffold.ts`](src/features/metadata/edtTemplateScaffold.ts) для всех 10 типов `TemplateType` (`SpreadsheetDocument`, `DataCompositionSchema`, `TextDocument`, `HTMLDocument`, `BinaryData`, `ActiveDocument`, `AddIn`, `GraphicalSchema`, `GeographicalSchema`, `DataCompositionAppearanceTemplate`) с валидной генерацией минимального содержимого (`Template.mxlx`, `Template.dcs`, `Template.htmldoc` + `<lang>.html`, `Template.dcsat`, `Template.grs`, `Template.geo`, `Template.bin`, `Template.txt`), загрузкой файла с диска (`sourceFilePath`) и автоуправлением `<mainDataCompositionSchema>` у Отчётов и Внешних отчётов.
  - Включено создание, переименование и удаление макетов (`mdSectionAdd` / `mdChildEdit` / `mdChildDelete`) у всех 22+ типов владельцев (включая вложенные `ExternalDataSource.{Table,Cube,DimensionTable}`) и Общих макетов (`CommonTemplate`), с немедленным открытием созданного макета и поддержкой `.htmldoc` в `templateContent.ts`.
  - Устранена утечка `#text` / `@_*` в `edtMdoParser.ts` и `studio-object-widgets.js`, синхронизированы значения `UPPER_SNAKE_CASE` ↔ PascalCase для `templateType` и пропуск тега `<templateType>` по умолчанию для `SpreadsheetDocument` (включая откат к нему).
- **Волна B — Переработка вкладок «1С: Проекты» (EDT-first) и «1С: Администрирование» (ИБ + Кластеры/RAS):**
  - **«1С: Проекты»:** автораспознавание проектов 1C:EDT (`DT-INF/PROJECT.PMF`, `.project` natures, `Configuration.mdo`, `ExternalDataProcessors`, `ExternalReports`) и Конфигуратора (`Configuration.xml`) без обязательного `packagedef` (со 100% обратной совместимостью тестов); иерархия «Конфигурация → Расширения CFE» (`Base-Project`), отображение версии платформы, версии конфигурации и привязанной ИБ (`🔗 <ИмяИБ>`); множественный выбор (`canSelectMany: true`) для сравнения 2–3 проектов и полный набор команд проекта.
  - **«1С: Администрирование → Информационные базы»:** безопасный CRUD по `ibases.v8i` (`infobaseV8iMutator.ts`) с сохранением UTF-8 BOM и CRLF и поддержкой `1cv8 CREATEINFOBASE`, привязки `ИБ ↔ Проект` в `.agt/infobase-links.json` (`infobaseLinksStore.ts`) с автодетектом `DEV_IB_CONNECTION` и блокировкой `DEMOAI27-STR`, хранение паролей только в `SecretStorage`, мастер создания EDT-проекта из ИБ (`createProjectFromInfobase.ts`), нативные операции (`infobaseNativeOps.ts`: обновление ИБ, `.cf`/`.cfe`/`.dt`, `/CheckConfig`, отладка RDBG, сравнение ИБ с проектом) и переработанное дерево `IbasesProvider` с поиском/фильтрацией и закреплёнными базами.
  - **«1С: Администрирование → Кластеры»:** добавлен менеджер `RasManager` (`rasManager.ts`) с быстрым TCP-зондом `ragent:1540` / `ras:1545`, извлечением серверов из `ibases.v8i`, безопасным запуском/остановкой локального `ras.exe` (с PID-файлами и автоостановкой в `deactivate()` без вмешательства во внешние процессы), пошаговой диагностикой (`rac` → `1540` → `1545` → `rac cluster list`) и доработанной формой подключений (`cluster-connections.html`).
- **Волна C — Потоковый движок сравнения и объединения (`src/features/compare/`, `PUBLIC_MIT`):**
  - Реализованы 2-way и 3-way сравнение и объединение по 5 источникам (`workspaceProject`, `fileSystem`, `infobase`, `configFile` `.cf`/`.cfe`, `gitRef`), многопоточный индексатор `compareIndexer.ts` + `compareScanWorker.ts` (`node:worker_threads`) с SHA-1 `aggregateHash` и Fast-Path Skip, стратегии сопоставления (`UUID` / `NAME` / `UUID_THEN_NAME`) и ручные соответствия, 3-way классификация `twiceChanged` (конфликты vs совпадающие правки), поддержка `Configuration.distr` и авто-пресет обновления ERP/КА (`applyErpUpgradePreset`).
  - Реализованы однопроходный структурный парсер/сравнение BSL (`bslStructuralCompare.ts`, Myers + `diff3` + inline word/char diff), табличный diff для `.mdo`, `Rights.rights` и `Predefined.xml` (`mdoDiffEngine.ts`), сериализатор XML-настроек EDT `Format_version="2.0"` и Конфигуратора (`mergeSettingsSerializer.ts`), атомарный исполнитель слияния с EXDEV-безопасным откатом и проверкой несохранённых файлов (`mergeExecutor.ts`), а также экспорт отчёта в HTML и Markdown (`compareReportExporter.ts`).
- **Волна D — Единое Studio-окно «Сравнение и объединение проектов» (`CompareMergePanel`):**
  - Реализованы `compareMergePanel.ts` (`registerCompareFeature.ts`) и `resources/webview/compare-merge.{html,css,js}` в стиле `1C-AGY Studio UI` (`agy-studio-ui.css`, строгий CSP без `innerHTML`, живая синхронизация тем Dark/Light/High-Contrast): экран параметров с пресетом «Обновление конфигурации ERP/КА (3-Way)», фильтры обновления со счётчиками, трекер ревью (`Проверено: X / Y`), виртуализированное дерево-таблица (`24px`), Araxis-style 3-панельный визуальный редактор слияния с SVG-лентами Безье, кнопками `→`/`←`/`⇄`/`↺`, автосохранением `CUSTOM_MERGE`, миникартами, навигацией `F7`/`Shift+F7` и табличным diff свойств `.mdo`, `Rights.rights` и `Predefined.xml`.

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
