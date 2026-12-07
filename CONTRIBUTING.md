# Участие в разработке 1C-AGY Tools

Спасибо за интерес к **1C-AGY Tools** (`fsdolab/1c-agy-tools`)!

## Быстрая настройка окружения разработчика

Требования: Node.js `>= 20`, npm, Git.

```bash
npm ci
npm run compile
npm run typecheck
npm run lint
npm run test:node
npm run check:hygiene
```

Для отладки расширения нажмите `F5` в VS Code / Antigravity (конфигурация `Run Extension (1C-AGY Tools)`).

## Правила и стандарты кода

- **Без обязательного `vrunner` / OneScript:** новые функции должны работать нативно с 1C:EDT, платформой 1С и `1С:Элемент`, используя `vrunner` только как опциональный fallback.
- **Модульность и graceful degradation:** любые опциональные интеграции (RAG pgvector, ClickHouse ТЖ, HTTP-сервис 1С, GitLab CI, СППР) не должны падать при отсутствии настроек или внешних сервисов.
- **Чистая логика отдельно от VS Code API:** выносите парсеры, спецификации и генераторы в чистые модули (`*Core.ts`) и покрывайте их быстрыми тестами `*.node.ts` (`node --test`).
- **Журналирование:** пишите логи в общий канал Output **`1C-AGY Tools`** через `logger.scope('<модуль>')`.
- **Настройки:** открывайте настройки с фильтром `@ext:fsdolab.1c-agy-tools`.
- **Гигиена и секреты:** перед коммитом и PR обязательно запускайте `npm run check:hygiene` — в репозиторий запрещено коммитить `.env`, пароли, API-токены, внутренние IP-адреса и проприетарные материалы.

## Обратная связь и контакты

- Баги и предложения: [GitHub Issues](https://github.com/fsdolab/1c-agy-tools/issues)
- Обсуждения и идеи: [GitHub Discussions](https://github.com/fsdolab/1c-agy-tools/discussions)
- Почта проекта: `fsdolab@gmail.com`
