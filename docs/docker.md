# Docker, RAG pgvector и автономная работа в Linux

> **В 1C-AGY Tools команды 1С и 1C:EDT выполняются нативно** — через установленные бинарники платформы 1С (`1cv8`, `1cv8c`, `ibcmd`, `ibsrv`, `rac`, `ras`) и `1cedtcli`. На headless Linux (Ubuntu 24.04+ и dev-контейнеры) графические запуски тестирования и платформы автоматически оборачиваются в `xvfb-run -a`.

## 1. Docker для базы знаний RAG (`pg-rag-18`)

В расширении встроена поддержка контейнера PostgreSQL с расширением `pgvector` (`pg-rag-18`) для локальной базы знаний 1С (MCP `rag_1c`):

- Управление осуществляется на вкладке **«3. RAG pgvector»** панели **«1C: AGY Фабрика & Настройка»** или командами группы **Фабрика AGY & СППР** (`Запустить Docker PostgreSQL pgvector`, `Инициализировать схему RAG БД`, `Загрузить базу знаний 1С в RAG`).
- При режиме `1c-agy-tools.modules.rag.enabled = "auto"` и незаполненных параметрах `PGHOST`/`PGPASSWORD` в `.env` Docker не опрашивается.

## 2. Работа в Linux-контейнерах и Codespaces

Если вы разрабатываете в dev-контейнере или GitHub Codespaces с установленной платформой 1С:Предприятие 8.3:

- Пакетные операции (`1cv8 DESIGNER`, `ibcmd`, `ibsrv`, `rac`) и MCP `runtime_1c` работают нативно внутри контейнера.
- Для интерактивных запусков тестирования (Vanessa Automation, YAxUnit) при отсутствии `DISPLAY` расширение автоматически использует `xvfb-run -a`.
- Для загрузки внешних компонентов тестирования (`Vanessa Automation`, `VanessaExt`, `Allure`) в Codespaces автоматически используется авторизованная сессия GitHub (см. [Токен GitHub](components.md#токен-github-и-корпоративный-gitlab)).
