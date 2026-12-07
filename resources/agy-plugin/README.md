# 1C-DEVELOPER (Фабрика агентов 1С для Google Antigravity)

Переносимый плагин и центр управления для сквозной разработки, архитектурного анализа, аудита производительности СУБД и автоматизированного тестирования решений в **1С:КА 2.5 / 1С:ERP 2.5** (строго формат **1C:EDT**, без устаревшего Cursor MCP). Поддерживает **Windows 11** и **Ubuntu 24.04+**.

## Возможности и стек
- **GUI Центр управления (`1C: AGY Фабрика & Настройка`)**: встроенный интерфейс в расширении Antigravity IDE / VS Code (`1c-agy-tools.agy.openControlCenter`) для настройки `.env`, запуска парсера EDT, управления Docker `pgvector` и Python `.venv` (PEP 668 safe), генерации `.antigravityignore` / `.geminiignore` и установки плагина в `~/.gemini/config/plugins/1c-agy-plugin` в 1 клик.
- **Тестирование**: `Vanessa Automation 1.2.043.1` (`Pr-Mex/vanessa-automation`) + нативная компонента `VanessaExt` (`lintest/VanessaExt`), поддержка безголового запуска (`xvfb-run -a` на Ubuntu 24.04).
- **Автоматизация на Языке 1С:Элемент Скрипт (`executor` / `*.sbsl`)**: кроссплатформенные сценарии валидации/экспорта EDT (`edt_automation.sbsl`), запуска Vanessa (`vanessa_runner.sbsl`) и синхронизации 1С:СППР (`sppr_bridge.sbsl`) с автоматическим откатом при отсутствии `executor`.
- **Интеграция с 1С:СППР**: импорт `.feature` и требований в `${EDT_OUTPUT_DIR}/SPPR_Requirements.md`, выгрузка шагов Vanessa (`va_steps.json`) и отчётов `spprreport`.

## Архитектура фабрики агентов (`agents/`)

Плагин реализует 5-этапный производственный конвейер:
1. `@1c-functional-architect` — проверяет возможность решения задачи типовым функционалом без кодирования.
2. `@1c-technical-architect` — проектирует архитектуру метаданных (прямая правка объектов `${PROJECT_PREFIX}` или CFE) и формирует строгое ТЗ.
3. Разработчики:
   - `@1c-senior-developer-core` — серверное ядро, проведение, алгоритмы, кастомные модули.
   - `@1c-senior-developer-ext` — расширения CFE (&ИзменениеИКонтроль) и формы Такси.
4. `@1c-expert-tech` — эксперт по тех. вопросам (ЭТВ): аудит блокировок, планов PostgreSQL и ТЖ.
5. `@1c-qa-automation` — сценарии Vanessa Automation (Gherkin BDD) и BSL Unit-тесты с откатом транзакций.

## Настройка проекта через `.env` (каталог `env-agy`)

В корне открываемого проекта (например, `<папка_проекта>/.env`) задаются относительные пути и настройки окружения (готовый шаблон находится в `env-agy/.env.example`):
```env
PROJECT_PREFIX=преф
EDT_PROJECT_SRC=./cfg/src
EDT_OUTPUT_DIR=./docs/metadata
EDT_EXT_SRC=./cfe/MyExt/src
EDT_EXT_OUTPUT_DIR=./docs/metadata_ext
# Опционально: локальная база знаний RAG (pgvector)
KB_1C_ROOT=./knowledge_base
1C_KB_ROOT=./knowledge_base
PGHOST=localhost
PGPORT=5433
PGDATABASE=rag_1c_db
PGUSER=postgres
PGPASSWORD=CHANGE_ME
```

## Документация и пошаговые инструкции

Подробное руководство по развертыванию Docker pgvector, наполнению RAG-базы, установке плагина и регламенту работы с агентами доступно в файле:
- [ИНСТРУКЦИЯ ПО РАЗВЕРТЫВАНИЮ (INSTRUCTIONS.md)](./INSTRUCTIONS.md) (также продублирована в папке [`env-agy/INSTRUCTIONS.md`](./env-agy/INSTRUCTIONS.md)).

## Установка и запуск

```powershell
# 1. Валидация структуры плагина
agy plugin validate --strict ./1c-agy-plugin

# 2. Установка в Antigravity
agy plugin install ./1c-agy-plugin

# 3. Список установленных плагинов
agy plugin list
```
