/**
 * Описания команд для агента.
 *
 * Заголовки команд рассчитаны на палитру и меню, где строка должна быть
 * короткой, а объект действия понятен из категории и места вызова. Агент
 * видит команду вне этого контекста: «Конфигурацию» или «Удалить кэш» ему
 * ничего не говорят. Здесь для таких команд лежит развёрнутое описание,
 * которое подставляется вместо заголовка при выдаче списка инструментов MCP.
 *
 * Команды, у которых заголовок и так самодостаточен, в таблице не нужны.
 */

/** Описание команды для списка инструментов MCP. */
export interface AgentCommandDescription {
	/** Что делает команда: одна фраза, понятная без интерфейса. */
	title: string;
	/** Раздел, к которому команда относится. */
	category: string;
}

const TESTING = '1С: Тестирование';
const LAUNCH = '1С: Запуск';
const ENVIRONMENT = '1С: Окружение';
const PIPELINES = '1С: Пайплайны';
const SERVER = '1С: Автономный сервер';
const PROJECT = '1С: Проект';
const ODATA = '1С: OData';
const EDT = '1С: EDT';
const PROJECTS_CATEGORY = '1С: Проекты';

/** Описания команд, чей заголовок вне интерфейса непонятен. */
export const AGENT_COMMAND_DESCRIPTIONS: Record<string, AgentCommandDescription> = {
	// Команды, которых нет в палитре: заголовка у них нет вовсе
	'1c-agy-tools.env.status': {
		title: 'Показать состояние запуска: активный профиль, файл настроек, строка подключения к ИБ, вид проекта projectKind (designer, edt, onec, onescript), выбранное окружение (.env-файлы и имена переменных без значений), цепочки pipelines (id, name, description)',
		category: ENVIRONMENT,
	},

	// Тестирование: в палитре хватает названия фреймворка, агенту нужно действие
	'1c-agy-tools.test.vanessa': {
		title: 'Запустить сценарии Vanessa Automation; результат берётся из отчёта прогона',
		category: TESTING,
	},
	'1c-agy-tools.test.yaxunit': {
		title: 'Запустить тесты YAxUnit; результат берётся из jUnit-отчёта прогона',
		category: TESTING,
	},
	'1c-agy-tools.test.allure': {
		title: 'Построить отчёт Allure по результатам прогона',
		category: TESTING,
	},
	'1c-agy-tools.edt.validate': {
		title: 'Проверить проект EDT и показать замечания в Problems; таблица в ответ не входит',
		category: EDT,
	},
	'1c-agy-tools.test.configure': {
		title: 'Включить или выключить тестовые фреймворки в панели тестирования (параметр frameworks)',
		category: TESTING,
	},

	// Информационная база

	// Сеансы: подключение к кластеру берётся из профиля запуска, поэтому в
	// описании только параметры разового вызова

	// Конфигурация и расширения: каталоги настраиваются, поэтому в описании
	// говорится о смысле, а не о конкретном пути

	// Внешние файлы


	// Проекты и служебные файлы
	'1c-agy-tools.dependencies.initializePackagedef': {
		title: 'Создать описание пакета packagedef в каталоге projectPath и сделать проект текущим. projectPath обязателен: папка рабочей области или каталог из candidates списка проектов, в том числе внутри проекта; существующий packagedef не перезаписывается',
		category: PROJECTS_CATEGORY,
	},
	'1c-agy-tools.dependencies.initializeProjectStructure': {
		title: 'Создать каталоги проекта',
		category: PROJECTS_CATEGORY,
	},

	// Запуск платформы напрямую через 1cv8c / 1cv8
	'1c-agy-tools.run.enterprise': {
		title: 'Запустить 1С:Предприятие на активном профиле; результат - удалось ли стартовать, окно платформы остаётся у пользователя',
		category: LAUNCH,
	},
	'1c-agy-tools.run.designer': {
		title: 'Запустить Конфигуратор на активном профиле; результат - удалось ли стартовать, окно платформы остаётся у пользователя',
		category: LAUNCH,
	},

	// Пайплайны: цепочки команд из .agt/pipelines.json
	'1c-agy-tools.pipelines.run': {
		title: 'Запустить пайплайн - граф шагов из .agt/pipelines.json; параметр pipeline - идентификатор или название цепочки, без него команда не выполняется; profile и environment - профиль и окружение на этот прогон вместо выбранных в редакторе, заданные в самом пайплайне сильнее; шаги идут по связям, упавший шаг без ветки error останавливает свою ветку, шаг с подтверждением в неинтерактивном запуске завершается ошибкой; возвращается пошаговый отчёт',
		category: PIPELINES,
	},

	// Автономный сервер: заголовки короткие, объект действия виден из категории
	'1c-agy-tools.server.start': {
		title: 'Запустить автономный сервер ibsrv на текущей информационной базе',
		category: SERVER,
	},
	'1c-agy-tools.server.stop': {
		title: 'Остановить автономный сервер ibsrv',
		category: SERVER,
	},
	'1c-agy-tools.server.restart': {
		title: 'Перезапустить автономный сервер ibsrv',
		category: SERVER,
	},
	'1c-agy-tools.server.showLogs': {
		title: 'Показать журнал автономного сервера ibsrv',
		category: SERVER,
	},
	'1c-agy-tools.server.debug': {
		title: 'Запустить отладку через автономный сервер ibsrv',
		category: SERVER,
	},

	// Стандартный интерфейс OData: данные базы и состав интерфейса
	'1c-agy-tools.odata.query': {
		title: 'Запрос к данным информационной базы через стандартный интерфейс OData: resource - набор (Catalog_Номенклатура), элемент (Catalog_Номенклатура(guid\'…\')) или $metadata; method GET (по умолчанию), POST - создание, PATCH - изменение переданных полей, PUT - замена элемента целиком (поля не из body сбрасываются), DELETE; выборка параметрами filter, select, expand, orderby, top, skip; тело записи в body. Адрес - автономный сервер проекта или своя публикация из параметра url, учётная запись - из профиля запуска. POST, PUT, PATCH и DELETE меняют данные: вызывайте их только по явной просьбе пользователя. Возвращается код HTTP, тело ответа и понятная ошибка',
		category: ODATA,
	},

	// Окружение
	'1c-agy-tools.env.selectProfile': {
		title: 'Переключить активный профиль запуска (параметр profile)',
		category: ENVIRONMENT,
	},
	'1c-agy-tools.env.selectEnvironment': {
		title: 'Выбрать окружение запуска — переменные среды из .env.<имя> для всех запусков проекта (параметр environment; пустая строка — по умолчанию, только общие .env и .env.local)',
		category: ENVIRONMENT,
	},
	'1c-agy-tools.env.clearOverrides': {
		title: 'Сбросить временные параметры запуска активного профиля',
		category: ENVIRONMENT,
	},

	// Проекты окна: команды без projectPath выполняются в текущем проекте
	'1c-agy-tools.project.list': {
		title: 'Показать проекты 1С в окне VS Code (каталоги с packagedef и подпроекты): корень, имя, вид проекта (kind: designer или edt по формату исходного кода 1С, onec без исходного кода, onescript), формат и имя конфигурации, именованный профиль и окружение, какой проект текущий; отдельно папки и конфигурации без packagedef. Команды без projectPath выполняются в текущем проекте',
		category: PROJECT,
	},
	'1c-agy-tools.project.select': {
		title: 'Сделать проект текущим: параметр root - корень проекта из списка проектов, неизвестный корень даёт ошибку со списком. Выбор меняется и у пользователя, следующие команды без projectPath выполняются в этом проекте; projectPath у других команд текущий проект не меняет',
		category: PROJECT,
	},
	'1c-agy-tools.project.initialize': {
		title: 'Создать packagedef в каталоге projectPath и сделать проект текущим. Пустой каталог получает описание проекта 1С, каталог с файлами .os или каталогами классов и модулей — описание пакета OneScript. Существующий packagedef не перезаписывается. projectPath обязателен: папка рабочей области или каталог из candidates списка проектов, в том числе внутри проекта',
		category: PROJECT,
	},
};

/**
 * Возвращает описание команды для агента.
 *
 * @param commandId - Идентификатор команды расширения
 * @returns Описание или undefined, если хватает заголовка из package.json
 */
export function agentCommandDescription(commandId: string): AgentCommandDescription | undefined {
	return AGENT_COMMAND_DESCRIPTIONS[commandId];
}
