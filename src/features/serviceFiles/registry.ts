/**
 * Реестр служебных файлов проекта 1С:EDT / AGY.
 *
 * Единый источник: какие файлы расширение создаёт и открывает в дереве служебных файлов.
 */

import {
	AGT_HOOKS_REL_PATH,
	AGT_INFOBASE_LINKS_REL_PATH,
	AGT_PIPELINES_REL_PATH,
} from '../../shared/projectStateDir';

/** Описание служебного файла */
export interface ServiceFileSpec {
	/** Стабильный идентификатор */
	id: string;
	/** Путь относительно корня проекта (например '.gitignore', 'tools/VAParams.json') */
	relPath: string;
	/** Имя шаблона в resources/templates (может содержать подкаталог). Отсутствует, если файл генерируется из кода */
	templateName?: string;
	/** Подпись для UI */
	label: string;
	/** Пояснение для UI */
	description: string;
	/** Входит в «рекомендованный набор» (создаётся скопом) */
	recommended: boolean;
}

/** Все известные служебные файлы */
export const SERVICE_FILES: ServiceFileSpec[] = [
	{
		id: 'gitignore',
		relPath: '.gitignore',
		templateName: 'gitignore.template',
		label: '.gitignore',
		description: 'исключения для проекта 1С/EDT',
		recommended: true,
	},
	{
		id: 'gitattributes',
		relPath: '.gitattributes',
		templateName: 'gitattributes.template',
		label: '.gitattributes',
		description: 'текст/бинарь для файлов 1С/EDT',
		recommended: true,
	},
	{
		id: 'infobaseLinks',
		relPath: AGT_INFOBASE_LINKS_REL_PATH,
		label: 'Привязки ИБ',
		description: '.agt/infobase-links.json — привязки информационных баз и подключения',
		recommended: true,
	},
	{
		id: 'environment',
		relPath: '.env',
		label: 'Осн. настройка окружения',
		description: 'переменные настроек окружения, файл .env',
		recommended: true,
	},
	{
		id: 'vscodeLaunch',
		relPath: '.vscode/launch.json',
		label: 'Отладка (launch.json)',
		description: '.vscode/launch.json — конфигурации запуска и отладки RDBG',
		recommended: false,
	},
	{
		id: 'edtProject',
		relPath: 'DT-INF/PROJECT.PMF',
		label: 'Манифест EDT (PROJECT.PMF)',
		description: 'DT-INF/PROJECT.PMF — метаданные проекта 1C:EDT',
		recommended: false,
	},
	{
		id: 'defaultVrd',
		relPath: 'default.vrd',
		label: 'Публикация HTTP (default.vrd)',
		description: 'default.vrd — дескриптор публикации веб-сервисов и OData 1С',
		recommended: false,
	},
	{
		id: 'hooks',
		relPath: AGT_HOOKS_REL_PATH,
		label: 'agt: hooks',
		description: '.agt/hooks.json — хуки pre/post/onError на команды расширения',
		recommended: false,
	},
	{
		id: 'pipelines',
		relPath: AGT_PIPELINES_REL_PATH,
		label: 'agt: pipelines',
		description: '.agt/pipelines.json — графы шагов: команды, оболочка, паузы',
		recommended: false,
	},
	{
		id: 'vaParams',
		relPath: 'tools/VAParams.json',
		templateName: 'tools/VAParams.json.template',
		label: 'Прогон тестов',
		description: 'tools/VAParams.json — параметры Vanessa Automation для прогона тестов',
		recommended: false,
	},
	{
		id: 'vaParamsInit',
		relPath: 'tools/VAParams.init.json',
		templateName: 'tools/VAParams.init.json.template',
		label: 'Инициализация данных',
		description: 'tools/VAParams.init.json — параметры Vanessa Automation для инициализации данных',
		recommended: false,
	},
	{
		id: 'yaxunit',
		relPath: 'tools/yaxunit.json',
		templateName: 'tools/yaxunit.json.template',
		label: 'Прогон тестов',
		description: 'tools/yaxunit.json — конфигурация YAxUnit',
		recommended: false,
	},
	{
		id: 'syntaxExcludes',
		relPath: 'tools/syntax-check-excludes.txt',
		templateName: 'tools/syntax-check-excludes.txt.template',
		label: 'Исключения',
		description: 'tools/syntax-check-excludes.txt — исключения синтаксического контроля',
		recommended: false,
	},
];

/**
 * Возвращает описание служебного файла по id
 *
 * @param id - Идентификатор файла
 * @returns Описание или undefined
 */
export function getServiceFileSpec(id: string): ServiceFileSpec | undefined {
	return SERVICE_FILES.find((spec) => spec.id === id);
}

/** Подпись файла в панели и в строке состояния. */
export function serviceFileLabel(relPath: string): string {
	const name = relPath.split('/').pop() ?? relPath;
	if (name === 'pipelines.json') {
		return 'agt: пайплайны';
	}
	if (name === '.project') {
		return 'Проект EDT (.project)';
	}
	const role = parameterRole(name);
	if (role === 'run') {
		return 'Прогон тестов';
	}
	if (role === 'init') {
		return 'Инициализация данных';
	}
	if (name === 'syntax-check-excludes.txt' || name === 'syntax-check-exception-file.txt') {
		return 'Исключения';
	}
	const spec = SERVICE_FILES.find((item) => (item.relPath.split('/').pop() ?? item.relPath) === name);
	if (spec) {
		return spec.label;
	}
	const id = /^(?:VAParams|yaxunit)\.([A-Za-z0-9_.-]+)\.json$/i.exec(name)?.[1];
	return id ?? name.replace(/\.json$/i, '');
}

/** Общая роль файла параметров. Своё имя варианта сюда не попадает. */
function parameterRole(name: string): 'run' | 'init' | undefined {
	if (/^(?:VAParams|yaxunit)\.init\.json$/i.test(name)) {
		return 'init';
	}
	if (/^(?:VAParams|yaxunit)(?:\.ci)?\.json$/i.test(name)) {
		return 'run';
	}
	return undefined;
}
