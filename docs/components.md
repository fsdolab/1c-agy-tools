# Внешние компоненты

> **1C-AGY Tools работает полностью нативно без OneScript, OVM и vrunner.** Обычно расширение загружает нужные компоненты само; когда доступа к сети нет, их можно подключить локально.

Отладчик [onec-debug-adapter](https://github.com/yellow-hammer/onec-debug-adapter), дерево метаданных [md-sparrow](https://github.com/yellow-hammer/md-sparrow) с [Portable JRE](https://adoptium.net/temurin/releases/?package=jre), [Vanessa Automation 1.2.043.1](https://github.com/Pr-Mex/vanessa-automation), [VanessaExt](https://github.com/lintest/VanessaExt) и [Allure](https://github.com/allure-framework/allure2) (опционально) не входят в VSIX: расширение загружает их из релизов в свой кэш при первом обращении и обновляет автоматически.

По умолчанию используется публичный источник (`1c-agy-tools.components.source = "github"`). Для закрытых корпоративных контуров можно переключить источник на собственный GitLab (`"gitlab"`) и указать `1c-agy-tools.components.gitlabBaseUrl` (см. [Модульная архитектура](modules-architecture.md)).

## Что и откуда

| Компонент | Назначение | Что скачать вручную | Путь к своему файлу | Загрузка |
|-----------|------------|---------------------|---------------------|----------|
| **onec-debug-adapter** | Отладка RDBG по HTTP | архив [onec-debug-adapter](https://github.com/yellow-hammer/onec-debug-adapter/releases) для своей системы (`win-x64`, `linux-x64`, `osx-arm64`, `osx-x64`); внутри `OnecDebugAdapter.exe` | `components.path.adapter` | `components.autoload.adapter` |
| **md-sparrow** | Дерево метаданных, формы, СКД и ER-диаграммы для 1C:EDT и Конфигуратора | файл `md-sparrow-*-all.jar` из [релизов](https://github.com/yellow-hammer/md-sparrow/releases) | `components.path.metadataJar` | `components.autoload.metadataJar` |
| **Portable JRE** | Java (Temurin) для `md-sparrow` и Allure | [Temurin JRE](https://adoptium.net/temurin/releases/?package=jre) нужной версии для своей системы; внутри `bin/java` | `components.path.java` | `components.autoload.java` |
| **Vanessa Automation 1.2.043.1** | Сценарное BDD-тестирование (Gherkin) | релиз `1.2.043.1` из [Pr-Mex/vanessa-automation](https://github.com/Pr-Mex/vanessa-automation/releases) | `components.path.vanessaAutomation` | `components.autoload.vanessaAutomation` |
| **VanessaExt** | Внешняя компонента UI-автоматизации для Vanessa Automation | релиз из [lintest/VanessaExt](https://github.com/lintest/VanessaExt/releases) | `components.path.vanessaExt` | `components.autoload.vanessaExt` |
| **Allure** *(опционально)* | Генерация отчётов о тестировании | архив `allure-<версия>.zip` из [релизов](https://github.com/allure-framework/allure2/releases); внутри `bin/allure.bat` | `components.path.allure` | `components.autoload.allure` |

Настройки лежат в разделе **Внешние компоненты**. Заданный путь сильнее автозагрузки: расширение берёт указанный файл и в сеть за этим компонентом не идёт. Отладчик и JRE собраны под конкретную систему, остальные компоненты универсальны.

## Обновление

Расширение работает с тем, что лежит в кэше, и не чаще раза в восемь минут спрашивает у GitHub последний стабильный релиз. Новая версия занимает место прежней, только когда скачается целиком.

Команда **Обновить внешние компоненты** в разделе **Зависимости** дерева **1С: Инструменты** показывает список с версиями: рядом с каждым видно, задан ли свой путь настройкой и не выключена ли автозагрузка. Выбранное загружается сразу, даже если у компонента задан свой путь или выключена автозагрузка.

**Примечание:** Неудачная проверка обновления пишется в журнал и ничего не удаляет: загруженное остаётся в работе. Взять неоткуда только тот компонент, который не загружался ни разу, поэтому на закрытых машинах их приносят заранее.

## Машина без доступа к GitHub

Там, где сети нет или она закрыта политикой, каждый компонент скачивается на машине с интернетом по ссылке из таблицы выше, кладётся в любой каталог и подключается своей настройкой `components.path.*`. Устанавливать ничего не нужно, права администратора не требуются: архивы достаточно распаковать.

Чтобы расширение вовсе не обращалось к GitHub, выключите все `components.autoload.*`. Уже загруженное продолжит работать: с выключенной автозагрузкой берётся то, что лежит в кэше.

## Токен GitHub

Лимит анонимных запросов считается по внешнему адресу, поэтому за общим адресом организации его выбирают чужие запросы, и загрузка падает с `API rate limit exceeded`. С учётной записью или токеном лимит выше.

Если вы вошли в GitHub в самом VS Code, расширение берёт эту сессию само: создавать токен не нужно.

| Команда | Действие |
|---------|----------|
| **1С: Внешние компоненты: Указать токен GitHub** | спрашивает токен и сохраняет его |
| **1С: Внешние компоненты: Забыть токен GitHub** | удаляет сохранённый токен |

Токен нужен, когда сессии GitHub в редакторе нет или загрузка должна идти под другой учётной записью. Берётся на https://github.com/settings/tokens, `Generate new token (classic)`. Права не нужны: ни одной галочки scope ставить не надо, токен только делает запросы именными.

Хранится в SecretStorage: в файлы настроек не попадает и не синхронизируется.

Токен можно задать и переменной окружения `AGY_GITHUB_TOKEN` — тогда нужен перезапуск VS Code, переменные окружения читаются при старте процесса.

Порядок источников: сохранённый командой токен, переменная окружения, сессия GitHub редактора. Что сработало, видно в журнале расширения строкой `Токен GitHub: …`.

## Опциональная совместимость (Legacy OneScript)

Для разработки в 1C:EDT и Конфигураторе OneScript и OVM не требуются. Если вы открыли старый OneScript-проект, можно указать пути к локальным бинарникам в настройках `components.path.ovm` и `components.path.oscript`.
