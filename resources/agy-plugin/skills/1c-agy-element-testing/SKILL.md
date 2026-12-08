---
name: 1c-agy-element-testing
description: >-
  Автоматизация 1C:EDT на Языке 1С:Элемент Скрипт (.sbsl / executor), запуск BDD-тестирования
  на базе Vanessa Automation 1.2.043.1 + VanessaExt и интеграция с 1С:СППР на Windows 11 и Ubuntu 24.04+.
---

# Автоматизация (1С:Элемент Скрипт), Vanessa Automation 1.2.043.1 + VanessaExt и 1С:СППР

## 1. Автоматизация процессов на Языке 1С:Элемент Скрипт (`*.sbsl`)
Для оркестрации сборки, валидации 1C:EDT, запуска тестов и обмена с 1С:СППР используются кроссплатформенные скрипты `.sbsl` (`executor`):
- `scripts/sbsl/edt_automation.sbsl` — команды `validate` и `export` через `1cedtcli`.
- `scripts/sbsl/vanessa_runner.sbsl` — запуск `Vanessa Automation 1.2.043.1` с поддержкой `xvfb-run` на Ubuntu 24.04+.
- `scripts/sbsl/sppr_bridge.sbsl` — синхронизация `.feature` и отчётов между `SPPR_EXCHANGE_DIR` и проектом 1C:EDT.

Синтаксис вызова `executor`:
```bash
executor scripts/sbsl/edt_automation.sbsl::ПроверитьПроект <ПутьКПроекту> <WorkspaceEDT>
```

## 2. Тестирование 1С 8.3: Vanessa Automation 1.2.043.1 + VanessaExt
- Используется релиз `Pr-Mex/vanessa-automation` **1.2.043.1** (`vanessa-automation-single.epf`) и нативная внешняя компонента `lintest/VanessaExt`.
- В `VAParams.json` автоматически активируется `VanessaExt` (быстрый парсер Gherkin, скриншоты при ошибках, управление окнами) и выгрузка отчётов в формате JUnit / Allure / СППР.
- На Ubuntu 24.04+ при отсутствии графической сессии клиент запускается под `xvfb-run -a`.

## 3. Интеграция с 1С:СППР
- **Импорт в EDT:** `.feature`-сценарии и спецификации требований из `SPPR_EXCHANGE_DIR` переносятся в `features/sppr/` и индексируются в `${EDT_OUTPUT_DIR}/SPPR_Requirements.md`.
- **Шаги:** JSON-словарь шагов Vanessa Automation `1.2.043.1` выгружается в `SPPR_EXCHANGE_DIR/va_steps.json` для загрузки в справочник «Шаги сценариев пользователя» СППР.
- **Отчёты:** После прогона тестов `Vanessa Automation` записывает результаты прохождения сценариев в каталог отчётов СППР (`spprreport`).
