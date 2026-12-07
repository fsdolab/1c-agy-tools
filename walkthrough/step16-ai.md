# Шаг 16: AI-фабрика AGY и RAG

![Скриншот](images/step16.png)

В состав **1C-AGY Tools** встроен мультиагентный плагин **`1c-agy-plugin`** для **Antigravity IDE** и расширения **Antigravity в VS Code**.

* **Установка в один клик:** из панели **1C-AGY Tools** (Activity Bar) нажмите **«Установить 1c-agy-plugin в Antigravity»** — агенты (`1c-functional-architect`, `1c-technical-architect`, `1c-senior-developer-core`, `1c-senior-developer-ext`, `1c-expert-tech`, `1c-qa-automation`), правила `v8std`, навыки и конфигурация MCP (`rag_1c` и `data_1c`) установятся в `~/.gemini/config/plugins/1c-agy-plugin`.
* **База знаний RAG `pgvector`:** локальный PostgreSQL-контейнер `pg-rag-18` индексирует 8 доменов документации 1С (включая `vanessa_automation`) и Markdown-метаданные вашего проекта 1C:EDT (`EDT_OUTPUT_DIR`, `EDT_EXT_OUTPUT_DIR`).
* **Правило модификации:** собственные объекты с префиксом `PROJECT_PREFIX` дорабатываются напрямую в `EDT_PROJECT_SRC`, а типовые объекты конфигурации — через CFE-расширения в `EDT_EXT_SRC`.
