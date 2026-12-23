# Шаг 1: Откройте проект 1C:EDT

![Скриншот](images/step1.png)

Расширение автоматически распознаёт проекты **1C:EDT** по структуре метаданных (`Configuration/Configuration.mdo`, `DT-INF/PROJECT.PMF`, раскладке **Схемы Б** `cfg/` + `cfe/<slug>/` и **Схемы А**) и файлу `.env` (`EDT_PROJECT_SRC`), а также поддерживает выгрузки Конфигуратора (`Configuration.xml`).

**С чего начать?**

* **Откройте папку** вашего проекта 1C:EDT в VS Code или Antigravity IDE (или создайте проект прямо из ИБ/GitLab через панель **«1С: Проекты»**).
* Нажмите на иконку **1C-AGY Tools** в левой панели (**Activity Bar**) и откройте **«1C: AGY Фабрика & Настройка»** — там задаются раскладка проекта (`PROJECT_LAYOUT`), `.env` (`DEV_IB_CONNECTION`, `EDT_PROJECT_SRC`, `EDT_OUTPUT_DIR`, `PROJECT_PREFIX`, `KB_1C_ROOT`), Python `.venv`, Docker RAG и GitLab CI.
* Встроенный плагин мультиагентной фабрики **`1c-agy-plugin`** устанавливается в один клик прямо из панели `1C-AGY Tools`.
