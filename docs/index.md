---
layout: home
title: 1C-AGY Tools
titleTemplate: Разработка на 1С:Предприятии (1C:EDT) в VS Code и Antigravity IDE

hero:
  name: 1C-AGY Tools
  text: Профессиональная разработка 1С:EDT в VS Code и Antigravity
  tagline: Визуальный редактор форм Form.form, 6-вкладочный Конструктор запросов BSL, Палитра свойств EDT, отладка RDBG, тесты Vanessa/СППР без OneScript и AI-фабрика AGY.
  actions:
    - theme: brand
      text: Скачать .vsix
      link: https://github.com/fsdolab/1c-agy-tools/releases/latest
    - theme: alt
      text: С чего начать
      link: /getting-started
    - theme: alt
      text: Редактор форм
      link: /form-editor
    - theme: alt
      text: Конструктор запросов
      link: /query-builder

features:
  - title: Редактор форм Form.form и Палитра свойств
    details: Превью «1С:Такси» (Светлая/Тёмная), 14 типов элементов EDT, Drag & Drop реквизитов, 4-вкладочный Динамический список, 24 события формы и Палитра свойств с чистым Git diff.
    link: /form-editor
  - title: 6-вкладочный Конструктор запросов 1С
    details: Запуск по Ctrl+Alt+Q в BSL, через CodeAction или CodeLens над блоком обработки результата, а также в Динамическом списке. Виртуальные таблицы, связи, итоги и двусторонний парсер.
    link: /query-builder
  - title: Метаданные 1C:EDT, CFE, СКД и ER-диаграммы
    details: Универсальное создание всех объектов 1C:EDT, подключение расширений CFE в каталог cfe/ и .metadata через 1cedtcli, редактор СКД, ER-диаграммы и мгновенные локальные диагностики.
    link: /metadata
  - title: Отладка и тесты полностью без OneScript
    details: Нативная отладка BSL по RDBG HTTP (onec-debug-adapter), замер производительности, Vanessa Automation 1.2.043.1 + VanessaExt в режимах direct/element и обмен с 1С:СППР без vrunner.
    link: /testing
  - title: Модульная AI-фабрика AGY и MCP
    details: Встроенный плагин 1c-agy-plugin (агенты конвейера 1С, скиллы v8std, парсер EDT) и опциональные MCP-серверы (rag_1c, data_1c, techlog_ch) с автоматическим graceful degradation.
    link: /ai-mcp
  - title: Безопасность и Хранилище 1С (1C-REP)
    details: Хранение секретов в SecretStorage, переключение загрузки компонентов между публичным GitHub и локальным GitLab, нативная синхронизация Хранилища 1С → 1C:EDT → Git.
    link: /repo-sync
---
