# Внешние компоненты

> **1C-AGY Tools (`v0.9.104`) работает полностью нативно на TypeScript:** парсинг/редактирование **1C:EDT** (без Java), отладка по **RDBG HTTP** (без `.NET` и внешнего адаптера) и запуск платформы/тестов (без OneScript и сторонних обёрток) встроены в ядро расширения.

Внешние инструменты требуются **только для сценарного BDD-тестирования и отчётности**: [Vanessa Automation 1.2.043.1](https://github.com/Pr-Mex/vanessa-automation), [VanessaExt](https://github.com/lintest/VanessaExt) и опциональные отчёты [Allure](https://github.com/allure-framework/allure2). Они не входят в `.vsix`: расширение загружает их в свой кэш при первом обращении и обновляет автоматически.

По умолчанию используется публичный источник (`1c-agy-tools.components.source = "github"`). Для закрытых корпоративных контуров можно переключить источник на собственный GitLab (`"gitlab"`) и указать `1c-agy-tools.components.gitlabBaseUrl` (см. [Модульная архитектура](modules-architecture.md)).

## Реестр внешних компонентов

| Компонент | Назначение | Что скачать вручную | Путь к своему файлу | Загрузка |
|---|---|---|---|---|
| **Vanessa Automation 1.2.043.1** | Сценарное BDD-тестирование (Gherkin) | Релиз `1.2.043.1` из [Pr-Mex/vanessa-automation](https://github.com/Pr-Mex/vanessa-automation/releases) (`vanessa-automation-single.epf` / архив) | `components.path.vanessaAutomation` | `components.autoload.vanessaAutomation` |
| **VanessaExt** | Нативная внешняя компонента UI-автоматизации для Vanessa Automation | Релиз из [lintest/VanessaExt](https://github.com/lintest/VanessaExt/releases) (`.zip`/`.dll`/`.so`) | `components.path.vanessaExt` | `components.autoload.vanessaExt` |
| **Allure** *(опционально)* | Генерация HTML-отчётов о тестировании | Архив `allure-<версия>.zip` из [релизов](https://github.com/allure-framework/allure2/releases); внутри `bin/allure.bat` | `components.path.allure` | `components.autoload.allure` |
| **Java для Allure CLI** *(опционально)* | Требуется только при запуске Allure CLI (для 1C:EDT и отладки Java не нужна) | Локальная установка JRE/JDK (при отсутствии в `JAVA_HOME` / `PATH`) | `components.path.java` | — |

Настройки лежат в разделе **Внешние компоненты**. Заданный путь в `components.path.*` имеет приоритет над автозагрузкой: расширение берёт указанный файл и не обращается в сеть за этим компонентом.

## Обновление

Расширение использует локально закэшированные компоненты и не чаще раза в восемь минут проверяет свежий релиз. Новая версия заменяет прежнюю только после полной успешной загрузки.

Команда **Обновить внешние компоненты** (`1c-agy-tools.components.update`) в группе **Фабрика AGY & СППР** (или через вкладку **«4. Тестирование»** в центре управления) показывает список компонентов с версиями, статусом локального пути и автозагрузки. Выбранный компонент загружается сразу.

> **Примечание:** при ошибке сети уже загруженные в кэш версии остаются в работе.

## Машина без доступа к интернету

В закрытом контуре без интернета скачайте архивы компонентов на машине с сетью, распакуйте их в удобный каталог (права администратора не требуются) и укажите пути в `1c-agy-tools.components.path.*`.

Чтобы отключить сетевые проверки обновлений, выключите `components.autoload.vanessaAutomation`, `components.autoload.vanessaExt` и `components.autoload.allure` — расширение продолжит работать с локальными путями и кэшем.

## Токен GitHub и корпоративный GitLab

При частых обращениях к GitHub с общего корпоративного IP может сработать анонимный лимит (`API rate limit exceeded`). Если вы авторизованы в GitHub в VS Code, расширение использует эту сессию автоматически.

| Команда | Действие |
|---|---|
| **1С: Внешние компоненты: Указать токен GitHub** | Запрашивает классический PAT (без галочек scope — нужен только для снятия rate limit) и сохраняет его в `SecretStorage` |
| **1С: Внешние компоненты: Забыть токен GitHub** | Удаляет сохранённый токен из `SecretStorage` |

Токен также можно задать переменной окружения `AGY_GITHUB_TOKEN` (с перезапуском IDE). Приоритет источников: токен из `SecretStorage` → `AGY_GITHUB_TOKEN` → сессия GitHub редактора.

Для корпоративного GitLab задайте:
- `1c-agy-tools.components.source = "gitlab"`
- `1c-agy-tools.components.gitlabBaseUrl` (или `AGY_GITLAB_BASE_URL`)
- `1c-agy-tools.components.gitlabProjects` — карта переопределения путей проектов для ключей `vanessaAutomation`, `vanessaExt`, `allure`, `yaxunit`.
