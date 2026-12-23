# Тестирование и 1С:СППР

> **1C-AGY Tools запускает все тесты нативно через `1cv8c` / `1cv8` и `1С:Элемент`** — без сторонних скриптовых раннеров и обёрток. Прогоны идут последовательно, чтобы не конкурировать за информационную базу.

Расширение интегрирует тесты 1С с нативной панелью **Тестирование** VS Code (Test Explorer): дерево тестов с иерархией каталогов, кнопки запуска в редакторе, зелёные/красные статусы и переход к месту падения.

![Панель тестирования](./images/testing-vanessa-direct.png)

## Основной стек тестирования

| Фреймворк / инструмент | Что в дереве | Как запускается и откуда берутся настройки |
|---|---|---|
| **Vanessa Automation 1.2.043.1 + VanessaExt** | `.feature` → сценарии Gherkin | Режимы `direct` (нативный запуск `1cv8c` с автогенерацией `VAParams.json`) или `element` (скрипт `vanessa_runner.sbsl` на Языке 1С:Элемент); подключение через `.env` (`DEV_IB_*`) или `.agt/infobase-links.json` |
| **YAxUnit (`direct`)** | модули тестового расширения → тесты | Нативный запуск `1cv8c`/`1cv8` с `/C RunUnitTests=<cfg.json>` (Windows и Linux / `xvfb-run -a`), подключением из `.env` (`DEV_IB_*`) или `.agt/infobase-links.json` |
| **1С:СППР** | сценарии `.feature` и `SPPR_Requirements.md` | Двусторонняя синхронизация с 1С:СППР через каталог обмена `SPPR_EXCHANGE_DIR`, выгрузка шагов `va_steps.json` и отчёт `spprreport` |

### Vanessa Automation 1.2.043.1 + VanessaExt (`direct` и `element`)

По умолчанию используется режим **`1c-agy-tools.test.vanessa.runner = "direct"`** — расширение само загружает релиз **Vanessa Automation `1.2.043.1`** (`Pr-Mex/vanessa-automation`) и нативную внешнюю компоненту **VanessaExt** (`lintest/VanessaExt`), формирует `VAParams.json` (с параметрами подключения из `.env` `DEV_IB_CONNECTION` / `DEV_IB_USER` / `DEV_IB_PASSWORD` или `.agt/infobase-links.json`) и запускает тонкий клиент `1cv8c`.

- **Скриншоты и парсер Gherkin:** при включённой настройке `1c-agy-tools.test.vanessa.useVanessaExt` (`true` по умолчанию) автоматически подключается VanessaExt для снятия скриншотов и ускоренного разбора шагов.
- **Headless Linux (Ubuntu 24.04+):** при отсутствии графического дисплея в Linux расширение автоматически запускает клиент через `xvfb-run -a`.
- **Режим `element`:** запуск через движок Языка 1С:Элемент Скрипт (`executor` и `scripts/sbsl/vanessa_runner.sbsl`) с автоматическим откатом на `direct`, если `executor` не установлен.
- **Интеграция с 1С:СППР:** команды в группе **Фабрика AGY & СППР** импортируют требования (`SPPR_Requirements.md`) и `.feature`-сценарии, выгружают доступные шаги Vanessa (`va_steps.json`) и формируют отчёт `spprreport` по итогам прогона.

Точечный запуск отдельного теста поддерживает **YAxUnit**; у **Vanessa Automation** одним сеансом идут весь набор и каталог целиком (или выбранный `.feature`-файл), а статусы всех кейсов обновляются из отчёта jUnit / Cucumber JSON.

## Структура каталогов тестов

```txt
project/
├── build/out/tests/
│   ├── cfe/                # СОБРАННЫЕ тестовые *.cfe (артефакт, не в git)
│   └── epf/                # СОБРАННЫЕ .epf тестов 1С (артефакт, не в git)
├── features/               # Сценарии Gherkin (Vanessa Automation)
└── tests/
    ├── cfe/                # ИСХОДНИКИ тестовых расширений (YAxUnit и тесты)
    └── epf/                # ИСХОДНИКИ тестовых обработок 1С
```

- `features/` — сценарии BDD в формате Gherkin для Vanessa Automation и синхронизации с 1С:СППР;
- `tests/cfe/` — исходники тестовых расширений (YAxUnit и модульные тесты);
- `tests/epf/` — исходники тестовых обработок 1С;
- `build/out/tests/` — собранные артефакты тестов (в Git не попадают).

Имя каталога тестов задаёт `test.directoryName` (по умолчанию `tests`).

## Настройки прогонов и тестирования

| Настройка | По умолчанию | Описание |
|---|---|---|
| `test.panelEnabled` | `true` | Интеграция с панелью тестирования VS Code |
| `test.vanessa.runner` | `direct` | Способ запуска Vanessa Automation: `direct` или `element` |
| `test.vanessa.useVanessaExt` | `true` | Подключать внешнюю компоненту VanessaExt (скриншоты и ускоренный парсер Gherkin) |
| `test.yaxunit.runner` | `direct` | Нативный прямой запуск YAxUnit через `1cv8c` / `1cv8` |
| `test.path.yaxunitConfig` | `""` | Опциональный базовый JSON-конфиг YAxUnit |
| `test.yaxunit.ordinaryApp` | `false` | Запуск YAxUnit в режиме обычного приложения (`/RunModeOrdinaryApplication`) |
| `test.yaxunit.timeoutSeconds` | `300` | Таймаут прогона YAxUnit с принудительным завершением дерева процессов |
| `test.path.features` | `features` | Каталог сценариев Gherkin |
| `test.directoryName` | `tests` | Имя каталога тестов |
| `test.frameworks.*` | включены | Включение фреймворков (`vanessa`, `yaxunit`) |
| `test.exclude` | `["build"]` | Сегменты пути, исключаемые при поиске тестов |

## YAxUnit (`direct`)

Нативный режим **`1c-agy-tools.test.yaxunit.runner = "direct"`** запускает YAxUnit напрямую через `1cv8c` (`1cv8` при `ordinaryApp = true`) с передачей `/C RunUnitTests=<generated.json>` (и через `xvfb-run -a` на headless Linux). Для подключения к ИБ используются `DEV_IB_CONNECTION` / `DEV_IB_USER` / `DEV_IB_PASSWORD` из `.env` или привязка из `.agt/infobase-links.json`; сервисные базы `*-STR`, `SYNC_IB_CONNECTION` и `PROTECTED_IB_PATTERNS` жёстко блокируются.

Список тестовых расширений можно закрепить в настройке `1c-agy-tools.test.cfe.selected`, а каталоги тестовых расширений автоматически передаются встроенному отладчику.

## Проверка проекта EDT и отчёты

- **Проверка проекта EDT** (`1c-agy-tools.edt.validate`) в группе **Тестирование** запускает нативную валидацию проекта 1C:EDT через `1cedtcli` и выводит замечания в панель **Проблемы**.
- **Отчёт Allure** (`1c-agy-tools.test.allure`) собирает результаты прогонов из каталогов отчётов.
- Отмена прогона завершает всё дерево дочерних процессов (`1cv8` / `1cv8c`).
