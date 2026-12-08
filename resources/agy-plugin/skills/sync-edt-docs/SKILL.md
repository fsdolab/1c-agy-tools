---
name: sync-edt-docs
description: >-
  Синхронизирует и обновляет базу знаний метаданных 1С в формате Markdown (каталог из EDT_OUTPUT_DIR в .env)
  из исходных кодов проекта 1С:EDT (каталог из EDT_PROJECT_SRC в .env).
---

# Синхронизация базы метаданных EDT

Скрипт автоматически считывает пути `EDT_PROJECT_SRC`, `EDT_OUTPUT_DIR` и префикс `PROJECT_PREFIX` из файла `.env` в корне рабочего пространства.

Запусти команду:
```powershell
python "${PLUGIN_ROOT}/scripts/full_edt_project_parser.py"
```
