---
layout: home
title: 1C-AGY Tools
titleTemplate: Разработка на 1С:Предприятии (1C:EDT) в VS Code и Antigravity IDE

hero:
  name: 1C-AGY Tools
  text: Профессиональная разработка 1С:EDT в VS Code и Antigravity
  tagline: Визуальный редактор форм Form.form, 10-вкладочный Конструктор запросов BSL, редакторы прав ролей + RLS и предопределённых, перехваты CFE, отладка RDBG с инспектором коллекций, тесты Vanessa/СППР без OneScript и AI-фабрика AGY.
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
    details: Превью «1С:Такси» (Светлая/Тёмная), пресеты экрана и масштаб, 14 типов элементов EDT, Drag & Drop реквизитов, 4-вкладочный Динамический список, 24 события формы и Палитра свойств с чистым Git diff.
    link: /form-editor
  - title: 10-вкладочный Конструктор запросов 1С
    details: Запуск по Ctrl+Alt+Q в BSL, через CodeAction/CodeLens и в Динамическом списке. Пакеты (ПОМЕСТИТЬ/УНИЧТОЖИТЬ), виртуальные таблицы, связи, объединения, индексы, итоги, функции и двусторонний парсер.
    link: /query-builder
  - title: Метаданные 1C:EDT, права, CFE, СКД и ER
    details: Создание всех объектов EDT, редакторы прав ролей (Rights.rights + RLS) и предопределённых, нативное заимствование CFE и перехваты BSL, закладки BSL, редактор СКД, ER-диаграммы и локальные диагностики.
    link: /metadata
  - title: Отладка, загрузка и тесты без OneScript
    details: Нативная отладка RDBG с инспектором коллекций, Ctrl+Alt+E, замером (Строки + Процедуры) и файловым снимком стека для AI, инкрементальная загрузка по git diff, Vanessa Automation (direct/element) и 1С:СППР.
    link: /testing
  - title: Модульная AI-фабрика AGY и MCP
    details: Встроенный плагин 1c-agy-plugin (агенты конвейера 1С, скиллы v8std, парсер EDT) и опциональные MCP-серверы (rag_1c, data_1c, techlog_ch) с автоматическим graceful degradation.
    link: /ai-mcp
  - title: Безопасность и Хранилище 1С (1C-REP)
    details: Хранение секретов в SecretStorage, переключение загрузки компонентов между публичным GitHub и локальным GitLab, нативная синхронизация Хранилища 1С → 1C:EDT → Git.
    link: /repo-sync
---
