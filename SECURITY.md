# Политика безопасности 1C-AGY Tools

## Поддерживаемые версии

Рекомендуется использовать последнюю стабильную версию **1C-AGY Tools** из [GitHub Releases](https://github.com/fsdolab/1c-agy-tools/releases).

## Как сообщить об уязвимости

Не публикуйте детали уязвимостей в открытых Issues. Используйте один из защищённых каналов:

- **Email:** `fsdolab@gmail.com` (тема письма: `[SECURITY] 1c-agy-tools`)
- **GitHub Security Advisories:** [создать приватное сообщение](https://github.com/fsdolab/1c-agy-tools/security/advisories/new)

Пожалуйста, приложите:
- версию расширения и редактора (команда **«Скопировать сводку окружения»** — она не включает пароли и токены);
- шаги для воспроизведения;
- оценку влияния проблемы.

## Защита секретов пользователей

- Расширение хранит токены GitHub/GitLab и пароли синхронизации Хранилища 1С в системном **VS Code `SecretStorage`**.
- Локальный файл `.env` проекта предназначен исключительно для локальной машины разработчика и должен оставаться в `.gitignore`.
- MCP-сервер `data_1c` поддерживает встроенную обратимую анонимизацию ПДн (`DATA_IB_ANONYMIZE=true`) перед передачей данных в LLM.

Обычные ошибки и предложения отправляйте в [GitHub Issues](https://github.com/fsdolab/1c-agy-tools/issues) или [Discussions](https://github.com/fsdolab/1c-agy-tools/discussions).
