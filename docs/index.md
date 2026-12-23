---
layout: home
title: 1C-AGY Tools
titleTemplate: Разработка на 1С:Предприятии (1C:EDT) в VS Code и Antigravity IDE

hero:
  name: 1C-AGY Tools
  text: Профессиональная разработка 1С:EDT в VS Code и Antigravity
  tagline: Встроенный нативный RDBG-отладчик (Zero-.NET), Studio-панели Проектов, ИБ, Кластеров (FastRacTransport) и Сравнения 2/3-way, визуальный редактор форм Form.form, 10-вкладочный Конструктор запросов BSL, редакторы прав ролей + RLS, СКД, MXLX и AI-фабрика AGY.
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
  - title: Встроенный RDBG-отладчик (Zero-.NET)
    details: Нативный TypeScript-движок по RDBG HTTP (2–3 мс, Keep-Alive, 5 мс батчинг evalExpr, пагинация 8.3.21+, hitCondition/logpoints 8.3.24+, склейка клиент-серверного стека), запуск по F5 без launch.json и быстрое автообновление DEV_IB (<15 мс).
    link: /debug
  - title: Проекты, Администрирование и Сравнение
    details: Studio-панель проектов (Схема Б, CFE, GitLab), мастер импорта из ИБ (-AllExtensions), 6-вкладочная Консоль кластеров на FastRacTransport (Binding Drawer 2.0, фильтры по ИБ) и 3-панельное сравнение/объединение проектов 2-way/3-way.
    link: /USER_GUIDE_PROJECTS_ADMIN_COMPARE
  - title: Редактор форм Form.form и Свойства
    details: Интерфейс 1C-AGY Studio UI (авто-тема «1С:Такси», раскладка studio/edt-classic), 14 типов элементов EDT, Drag & Drop реквизитов, Условное оформление, Командный интерфейс, CFE AdoptedFormEditorPage и 4-вкладочный Динамический список.
    link: /form-editor
  - title: Конструктор запросов, СКД и MXLX
    details: 10-вкладочный Конструктор запросов в BSL (Ctrl+Alt+Q, CodeAction/CodeLens) и ДС, нативный редактор СКД + QlDcs, Studio-редактор табличных документов Template.mxlx и вложенная SDBL-подсветка.
    link: /query-builder
  - title: Метаданные 1C:EDT, права, CFE и ER
    details: Studio-навигатор с 3-уровневым индексом, единый редактор 50 видов МД, создание EPF/ERF из дерева, редакторы прав ролей (Rights.rights + RLS) и предопределённых, перехваты BSL, закладки и ER-диаграммы.
    link: /metadata
  - title: Тестирование, Хранилище 1С и AI-фабрика AGY
    details: Нативные Vanessa Automation (direct/element), YAxUnit direct и 1С:СППР, 7-вкладочный центр управления (мульти-CFE 1C-REP, GitLab и Windows Runner) и опциональные MCP-серверы (rag_1c, data_1c, techlog_ch, runtime_1c).
    link: /ai-mcp
---
