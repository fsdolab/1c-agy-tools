---
name: 1c-cli-build-deploy
description: Сборка, валидация, упаковка (.cf/.cfe), установка расширений и публикация веб-сервисов 1С:Предприятие 8.3.27+ и 1C:EDT 2026.2+ из командной строки (1cedtcli, ibcmd, 1cv8 DESIGNER, webinst) без OneScript и vrunner на Windows и Linux. Используйте при любых задачах сборки проектов EDT, импорта/экспорта XML, загрузки конфигураций/расширений в ИБ и публикации HTTP/OData-сервисов на Apache/IIS.
---

# 1C CLI Build & Deploy (1cedtcli, ibcmd, 1cv8, webinst)

Руководство по надёжной автоматизации сборки, конвертации и деплоя конфигураций и расширений 1С в формате **1C:EDT** без зависимости от `OneScript` / `vrunner`.

## 1. Подготовка окружения и конвенция структуры проекта

1. **Источники параметров:** перед запуском команд прочитай `.env` и `AGENTS.md` в корне открытого workspace:
   - `ONEC_BIN_PATH` — каталог бинарников платформы (`1cv8`, `ibcmd`, `webinst`).
   - `EDT_CLI_PATH` — путь к `1cedtcli.exe` (Windows) или `1cedtcli` (Linux).
   - `DEV_IB_CONNECTION`, `DEV_IB_USER`, `DEV_IB_PASSWORD` — база разработки/тестирования.
   - **Строгое правило:** никогда не используй сервисную базу синхронизации с Хранилищем (`SYNC_IB_*`, например `*-STR`) для ручной сборки, отладки или экспериментов.
2. **Конвенция каталогов проектов с несколькими расширениями:**
   - Основная конфигурация: `cfg/<ИмяКонфигурации>/`
   - Расширения: `cfe/<короткий_код>/<ИмяКонфигурации>.<ИмяРасширения>/`
   - Внутри расширения в `.project` имя проекта соответствует `<ИмяКонфигурации>.<ИмяРасширения>`, а в `DT-INF/PROJECT.PMF` указывается `Base-Project: <ИмяКонфигурации>` (для привязанных расширений проекта). Универсальные шаблоны расширений хранятся без `Base-Project`.

---

## 2. Работа с 1C:EDT CLI (`1cedtcli`)

- **Правило workspace:** `1cedtcli` работает с проектами внутри Eclipse workspace (`-data <ws_dir>`). Перед `export` или `validate` проект должен быть импортирован в этот workspace:
  ```powershell
  # Импорт основной конфигурации и расширения
  & $edtCli -data $wsDir -command import --project $cfgEdtDir
  & $edtCli -data $wsDir -command import --project $extEdtDir
  ```
- **Валидация проекта:**
  ```powershell
  & $edtCli -data $wsDir -command validate --project-list $projName
  ```
- **Экспорт проекта EDT в XML Конфигуратора:**
  ```powershell
  & $edtCli -data $wsDir -command export --project-name $projName --configuration-files $xmlOutDir
  ```
- **Важно:**
  - `--project-name` принимает **имя проекта из файла `.project`**, а не имя папки на диске.
  - `1cedtcli.exe` не принимает флаг `-vm`; при проблемах с Java (например, Java 25) задавай `JAVA_HOME` и `PATH` до запуска.

---

## 3. Автономная сборка `.cfe` / `.cf` через `ibcmd` + `1cv8`

Чтобы собрать универсальный файл `.cfe` (или `.cf`) из XML без риска для рабочей базы:

1. **Создай временную файловую ИБ и расширение через `ibcmd`:**
   ```powershell
   & $ibcmd infobase create --database-path=$tmpIb
   & $ibcmd extension create --database-path=$tmpIb --name="<ИмяРасширения>" --name-prefix="<префикс_>" --purpose=add-on
   ```
   *(Допустимые `--purpose`: `add-on` — дополнение, `customization` — адаптация, `patch` — исправление.)*
2. **Загрузи XML, обнови БД и выгрузи `.cfe` через `1cv8 DESIGNER` (строго раздельными запусками!):**
   > **Важно:** даже для файловой ИБ нельзя совмещать `/LoadConfigFromFiles`, `/UpdateDBCfg` и `/DumpCfg` в одном вызове `1cv8.exe` — платформа может проигнорировать загрузку XML и выгрузить пустой `.cfe`.
   ```powershell
   # 2.1. Загрузка XML в расширение
   Start-Process -FilePath $v8 -Wait -PassThru -NoNewWindow -ArgumentList @(
     "DESIGNER","/DisableStartupDialogs","/DisableStartupMessages","/DisableSplash",
     "/F",$tmpIb,"/LoadConfigFromFiles",$xmlDir,"-Extension",$extName,"/Out",$logLoad
   )
   # 2.2. Обновление конфигурации БД расширения
   Start-Process -FilePath $v8 -Wait -PassThru -NoNewWindow -ArgumentList @(
     "DESIGNER","/DisableStartupDialogs","/DisableStartupMessages","/DisableSplash",
     "/F",$tmpIb,"/UpdateDBCfg","-Extension",$extName,"/Out",$logUpd
   )
   # 2.3. Выгрузка готового .cfe
   Start-Process -FilePath $v8 -Wait -PassThru -NoNewWindow -ArgumentList @(
     "DESIGNER","/DisableStartupDialogs","/DisableStartupMessages","/DisableSplash",
     "/F",$tmpIb,"/DumpCfg",$outCfe,"-Extension",$extName,"/Out",$logDump
   )
   ```

---

## 4. Загрузка в серверную ИБ (`1cv8 DESIGNER`)

При работе с серверной базой (`/S <Сервер>\<База>`) соблюдай следующие правила:

1. **Обязательные флаги подавления UI:**
   `/DisableStartupDialogs /DisableStartupMessages /DisableSplash /Out <log_file>`
2. **Кодировка логов `/Out` на Windows:** платформа 1С пишет лог `/Out` в кодировке **CP866** (`[System.IO.File]::ReadAllText($log, [System.Text.Encoding]::GetEncoding(866))`).
3. **Правило «одна операция с `-Extension` — один запуск `1cv8.exe`»:**
   Не совмещай `/LoadCfg ... -Extension ...` и `/UpdateDBCfg -Extension ...` в одной командной строке (это вызывает `Ошибка в параметрах командной строки`):
   ```powershell
   # Шаг 1: загрузка .cfe
   Start-Process -FilePath $v8 -Wait -PassThru -NoNewWindow -ArgumentList @(
     "DESIGNER","/DisableStartupDialogs","/DisableStartupMessages","/DisableSplash",
     "/S",$srvRef,"/N",$user,"/P",$pass,
     "/LoadCfg",$cfePath,"-Extension",$extName,"/Out",$logLoad
   )
   # Шаг 2: обновление конфигурации БД расширения
   Start-Process -FilePath $v8 -Wait -PassThru -NoNewWindow -ArgumentList @(
     "DESIGNER","/DisableStartupDialogs","/DisableStartupMessages","/DisableSplash",
     "/S",$srvRef,"/N",$user,"/P",$pass,
     "/UpdateDBCfg","-Extension",$extName,"/Out",$logUpd
   )
   ```
4. **Ограничение `/LoadConfigFromFiles` для нового расширения:** команда `/LoadConfigFromFiles ... -Extension <Имя>` требует, чтобы расширение с таким именем уже существовало в ИБ. Для первичной установки нового расширения используй `/LoadCfg <файл.cfe> -Extension <Имя>`.

---

## 5. Публикация на веб-сервере (`webinst` / Apache 2.4 / IIS)

1. **Права:** публикация в системные каталоги и перезапуск служб Apache/IIS на Windows требует прав **Администратора**.
2. **Публикация через `webinst` (пример для Apache 2.4 и IIS):**
   ```powershell
   # Apache 2.4
   & $webinst -publish -apache24 -wsdir "<ИмяПубликации>" -dir "<ПутьККаталогуПубликации>" `
     -connstr 'Srvr="<Сервер>";Ref="<База>";' -descriptor "default.vrd" -confpath "<ПутьКhttpd.conf>"

   # IIS
   & $webinst -publish -iis -wsdir "<ИмяПубликации>" -dir "C:\inetpub\wwwroot\<ИмяПубликации>" `
     -connstr 'Srvr="<Сервер>";Ref="<База>";' -descriptor "default.vrd"
   ```
3. **Критично для HTTP-сервисов расширений (`default.vrd`):**
   Убедись, что в файле `default.vrd` в корне публикации разрешены HTTP-сервисы расширений:
   ```xml
   <httpServices publishExtensionsByDefault="true"/>
   ```
   Без этого атрибута HTTP-сервисы, добавленные через `.cfe`-расширения (например `hs/agydata`), будут возвращать `404 Not Found`.
