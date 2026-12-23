# Шаг 6: 1С: Служебные файлы

![Скриншот](images/step6.png)

Панель **«1С: Служебные файлы»** собирает вспомогательные файлы проекта 1C:EDT: переменные окружения `.env`, привязки к информационным базам `.agt/infobase-links.json`, конфигурации отладки `.vscode/launch.json`, исключения Git, пайплайны и хуки `.agt`, а также параметры тестов.

Для работы в **1C-AGY Tools** достаточно файла **`.env`** (`DEV_IB_CONNECTION`, `EDT_PROJECT_SRC`, `EDT_OUTPUT_DIR`, `PROJECT_PREFIX`), **`.agt/infobase-links.json`** и `.gitignore` / `.gitattributes`. Щелчок по отсутствующей строке создаёт файл из шаблона, щелчок по существующей — открывает встроенный редактор или текст.

Для отладки RDBG пресеты **`.vscode/launch.json`** автоматически определяют раскладку Схемы Б (`cfg/` + `cfe/<slug>/`), а для тестов Vanessa Automation (`direct`) `tools/VAParams.json` формируется автоматически.
