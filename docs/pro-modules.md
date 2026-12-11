# Pro-модули и поддержка проекта 1C-AGY

**1C-AGY Tools** развивается по модели **Open-Core**: базовое расширение IDE и стартовая экосистема агентов (`1c-agy-plugin`) полностью открыты под лицензией **MIT** на [GitHub](https://github.com/fsdolab/1c-agy-tools).

Для команд и корпоративных внедрений **FSDO LAB** развивает отдельные **коммерческие / Pro-модули**, которые подключаются к открытому расширению через стандартные настройки без доработки ядра.

---

## Что входит в бесплатное Open-Source ядро

- Расширение **1C-AGY Tools** для VS Code и Antigravity IDE (MIT).
- Дизайн-система **`1C-AGY Studio UI`**, `Studio` Навигатор метаданных и 100% нативный TypeScript-движок для 1C:EDT (визуальный редактор форм `Form.form` с УО/КИ/CFE `AdoptedFormEditorPage`, настраиваемая Палитра свойств, Конструктор запросов BSL и `QlDcs`, нативный редактор СКД, права ролей, предопределённые, ER-диаграммы).
- Отладка BSL по RDBG HTTP (`onec-debug-adapter`) и замер производительности.
- Тестирование на Vanessa Automation `1.2.043.1` + `VanessaExt` (`direct` / `element`), YAxUnit, xUnit, интеграция с 1С:СППР.
- Встроенный плагин **`1c-agy-plugin`**: 6 агентов фабрики 1С, скиллы стандартов `v8std`, парсер EDT → Markdown (`full_edt_project_parser.py`), исходники MCP-коннекторов (`rag_1c`, `data_1c`, `techlog_ch`), CFE-коннектор `AGY_DataConnector` и схема БД `init_rag_1c_db.sql`.

---

## Опциональные коммерческие (Pro) модули FSDO LAB

| Модуль | Описание | Как подключается к 1C-AGY Tools |
|---|---|---|
| **1C-KB Studio & Knowledge Packs** | Инструментарий сборки, аудита, стандартизации (`1C-KB Standard v1.0`), визуального обогащения и инкрементального обновления корпоративных баз знаний 1С в PostgreSQL `pgvector` (включая веб-интерфейс и IDE-панель). | Подключается через `.env` (`PGHOST`, `PGPORT`, `PGDATABASE`, `PGPASSWORD`) и `1c-agy-tools.modules.rag.enabled`. |
| **1C-TECHLOG-MONITORING Stack** | Готовый боевой стек централизованного мониторинга ТЖ 1С (конфиги `logcfg.xml`, VRL-парсеры Vector, DDL ClickHouse `events`/`hourly_stats`, дашборды Grafana, скрипты диагностики MS SQL и генерации ежедневных отчётов). | Подключается через `TECHLOG_CH_URL` и `1c-agy-tools.modules.techlogCh.enabled`. |
| **AGY Bot Service (Бот Системы взаимодействия 1С)** | Headless Docker-оркестратор для пользователей 1С (бухгалтеров, финансистов, менеджеров) в чате Системы взаимодействия с доступом к метаданным, RAG и данным ИБ. | Развёртывается на сервере/VPS и взаимодействует с расширением 1С `AGY_DataConnector` (`hs/agydata`). |
| **LLM Anonymizer (Модуль защиты ПДн)** | Выделенный прокси-сервис обезличивания персональных данных, ИНН, расчётных счетов и коммерческих реквизитов (regex + NER) перед отправкой в облачные LLM. | Интегрируется на сетевом уровне перед API LLM-провайдера. |
| **Корпоративное внедрение и сопровождение** | Настройка закрытого контура GitLab CI (`1C-REP`), кастомизация агентов и скиллов под стандарты компании, обучение команд. | Поддержка и консалтинг от команды FSDO LAB. |

---

## Как связаться и поддержать проект

- **По вопросам приобретения Pro-модулей и корпоративного внедрения:** `fsdolab@gmail.com`
- **Поставить звезду и следить за релизами:** [github.com/fsdolab/1c-agy-tools](https://github.com/fsdolab/1c-agy-tools)
- **Обсуждения, идеи и обратная связь:** [GitHub Discussions](https://github.com/fsdolab/1c-agy-tools/discussions)
- **Сообщить об ошибке:** [GitHub Issues](https://github.com/fsdolab/1c-agy-tools/issues)
