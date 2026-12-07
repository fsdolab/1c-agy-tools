# Шаг 1: Откройте проект 1C:EDT

![Скриншот](images/step1.png)

OneScript **не требуется** — панель **«1С: Проекты»** распознаёт проекты по маркеру `packagedef`, а центр управления **AGY Фабрика & Настройки** работает по структуре **1C:EDT** (`Configuration/Configuration.mdo`, `DT-INF/PROJECT.PMF`) и файлу `.env` (`EDT_PROJECT_SRC`).

**С чего начать?**

* **Откройте папку** вашего проекта 1C:EDT в VS Code или Antigravity IDE (при работе с несколькими проектами открывайте каждый в отдельном окне, чтобы использовался его собственный `.env`).
* Нажмите на иконку **1C-AGY Tools** в левой панели (**Activity Bar**) и откройте **«AGY Фабрика & Настройки»** — там задаются `.env` (`EDT_PROJECT_SRC`, `EDT_OUTPUT_DIR`, `PROJECT_PREFIX`, `KB_1C_ROOT`), Python `.venv` и Docker RAG.
* Встроенный плагин мультиагентной фабрики **`1c-agy-plugin`** устанавливается в один клик прямо из панели `1C-AGY Tools`.
