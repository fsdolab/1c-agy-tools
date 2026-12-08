# Синхронизация Хранилища 1С → 1C:EDT → Git (`1C-REP`)

Вкладка **«6. Хранилище и 1C-REP»** автоматизирует одностороннюю синхронизацию изменений из классического Хранилища Конфигурации 1С в Git-репозиторий формата **1C:EDT** (ветка `1C-REP`) без `vrunner` и OneScript.

## Архитектура контура

1. **Строгое разделение баз:**
   - **`DEV_IB`** — база разработки и отладки (подключение отладчика RDBG, прогон тестов Vanessa).
   - **`SYNC_IB`** — изолированная сервисная база, используемая **исключительно** для обновления из Хранилища 1С и выгрузки XML. Не подключайте отладчик к `SYNC_IB`.
2. **Конвейер синхронизации:**
   - Обновление `SYNC_IB` из Хранилища 1С (`1cv8 DESIGNER /ConfigurationRepositoryUpdateCfg -force /UpdateDBCfg`).
   - Инкрементальная выгрузка XML (`/DumpConfigToFiles -update -force`). Если XML не изменились — импорт в EDT пропускается.
   - Импорт XML в staging-проект через `1cedtcli -command import` и перенос `src/` + `DT-INF/` в ветку `1C-REP`.
   - Опциональный каскадный `trigger` на дочерний репозиторий расширения CFE с обязательным `forward: { yaml_variables: false, pipeline_variables: false }`.

## Настройка в GitLab CI (Windows PowerShell Runner)

1. Разверните GitLab Runner на Windows с executor `shell` (PowerShell) и тегом `1c-windows`.
2. Заполните параметры на вкладке **«6. Хранилище и 1C-REP»** и нажмите **«Создать `.gitlab-ci.yml`»**.
3. В настройках проекта GitLab (`Settings → CI/CD → Variables`, флаг **Masked**) задайте секреты:
   - `SYNC_IB_PASS` — пароль пользователя `SYNC_IB_USER`;
   - `SYNC_REPO_PASS` — пароль пользователя Хранилища `SYNC_REPO_USER`;
   - `GIT_PUSH_TOKEN` — (опционально) Project Access Token с правом `write_repository`.

## Безопасность

Все пароли на локальной машине сохраняются в **VS Code `SecretStorage`** и никогда не записываются в `.env` или `.gitlab-ci.yml`.
