# Шаг 2: Настройте окружение AGY и компоненты

![Скриншот](images/step2.png)

Для сборки, отладки и тестирования **1C:EDT** в **1C-AGY Tools** не требуются OneScript, OVM, `opm` и `vrunner`. Внешние компоненты (`onec-debug-adapter`, `md-sparrow`, Portable JRE, Vanessa Automation `1.2.043.1`, VanessaExt, Allure) загружаются расширением автоматически, а AI-стек настраивается через центр управления **«AGY Фабрика & Настройки»**:

* **Python `.venv` и RAG `pgvector`** — изолированное виртуальное окружение (совместимое с PEP 668 на Ubuntu 24.04+) и контейнер PostgreSQL `pg-rag-18` для поиска по документации и стандартам 1С.
* **Vanessa Automation `1.2.043.1` + VanessaExt** — загружаются автоматически и работают без OneScript в режимах `direct` или `element` (`*.sbsl`).
* **1С:Элемент Скрипт (`executor`)** — при наличии движка на машине используется для автоматизации (`edt_automation.sbsl`, `vanessa_runner.sbsl`, `sppr_bridge.sbsl`).

При работе в закрытой сети укажите локальные пути к платформе 1С, EDT, `executor` и компонентам в настройках `1c-agy-tools.*`.
