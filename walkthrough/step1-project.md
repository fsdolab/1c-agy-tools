# Шаг 1: Откройте проект 1C:EDT

![Скриншот](images/step1.png)

OneScript, OVM и `vrunner` **не требуются** — расширение автоматически распознаёт проекты **1C:EDT** по структуре метаданных (`Configuration/Configuration.mdo`, `DT-INF/PROJECT.PMF`) и файлу `.env` (`EDT_PROJECT_SRC`), а также поддерживает опциональный маркер `packagedef` для мультипроектных репозиториев.

**С чего начать?**

* **Откройте папку** вашего проекта 1C:EDT в VS Code или Antigravity IDE (при работе с несколькими проектами открывайте каждый в отдельном окне, чтобы использовался его собственный `.env`).
* Нажмите на иконку **1C-AGY Tools** в левой панели (**Activity Bar**) и откройте **«AGY Фабрика & Настройки»** — там задаются `.env` (`DEV_IB_CONNECTION`, `EDT_PROJECT_SRC`, `EDT_OUTPUT_DIR`, `PROJECT_PREFIX`, `KB_1C_ROOT`), Python `.venv` и Docker RAG.
* Встроенный плагин мультиагентной фабрики **`1c-agy-plugin`** устанавливается в один клик прямо из панели `1C-AGY Tools`.
