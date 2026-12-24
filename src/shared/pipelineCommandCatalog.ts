/**
 * Каталог и политика команд расширения для пайплайнов, хуков и программного вызова.
 *
 * Источник — манифест расширения (`package.json`), чтобы каталог не расходился
 * с палитрой команд и схемами `.agt/hooks.json` / `.agt/pipelines.json`.
 * Интерактивные мастера, навигация и служебные команды скрываются, чтобы
 * в схемах и конструкторах оставались только команды для автоматизации.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

/** Префикс идентификаторов команд расширения. */
export const COMMAND_PREFIX = '1c-agy-tools.';

/** Запись каталога команд */
export interface CommandCatalogEntry {
	/** Идентификатор команды */
	id: string;
	/** Заголовок из манифеста */
	title?: string;
	/** Категория из манифеста */
	category?: string;
	/** Команда выполняется синхронно и возвращает результат */
	supportsWait: boolean;
}

const EXTENSION_ID = 'fsdolab.1c-agy-tools';

/**
 * Команды, которые не публикуются в каталоге пайплайнов и хуков:
 * интерактивные мастера, меню, деревья, навигация и справка.
 *
 * Формат записей (`${COMMAND_PREFIX}...`) парсится скриптом
 * `scripts/gen-command-schemas.mjs`.
 */
const HIDDEN_PREFIXES = [
	`${COMMAND_PREFIX}file.`,
	`${COMMAND_PREFIX}clusters.`,
	`${COMMAND_PREFIX}infobaseList.`,
	`${COMMAND_PREFIX}metadata.`,
	`${COMMAND_PREFIX}projects.`,
	`${COMMAND_PREFIX}todo.`,
	`${COMMAND_PREFIX}focus`,
	`${COMMAND_PREFIX}artifacts.`,
	`${COMMAND_PREFIX}tools.`,
	`${COMMAND_PREFIX}skills.`,
	`${COMMAND_PREFIX}agy.`,
	`${COMMAND_PREFIX}repoSync.`,
	`${COMMAND_PREFIX}sppr.`,
	`${COMMAND_PREFIX}element.`,
	`${COMMAND_PREFIX}profile.`,
	`${COMMAND_PREFIX}help.`,
	`${COMMAND_PREFIX}mcp.`,
	`${COMMAND_PREFIX}refresh`,
	`${COMMAND_PREFIX}env.createEnvironment`,
	`${COMMAND_PREFIX}env.openEnvironment`,
	`${COMMAND_PREFIX}env.statusBarRefresh`,
	`${COMMAND_PREFIX}components.setGithubToken`,
	`${COMMAND_PREFIX}components.forgetGithubToken`,
	`${COMMAND_PREFIX}debug.connectTarget`,
	`${COMMAND_PREFIX}server.menu`,
	`${COMMAND_PREFIX}launch.editConfigurations`,
	`${COMMAND_PREFIX}config.env.edit`,
	`${COMMAND_PREFIX}project.createFromWelcome`,
	`${COMMAND_PREFIX}serviceFiles.refresh`,
	`${COMMAND_PREFIX}serviceFiles.checkLinks`,
	`${COMMAND_PREFIX}serviceFiles.open`,
	`${COMMAND_PREFIX}serviceFiles.recreate`,
	`${COMMAND_PREFIX}serviceFiles.revealInTree`,
	`${COMMAND_PREFIX}serviceFiles.baseSetReady`,
	`${COMMAND_PREFIX}serviceFiles.ensure`,
	`${COMMAND_PREFIX}serviceFiles.createBuildFile`,
	`${COMMAND_PREFIX}serviceFiles.addVariant`,
	`${COMMAND_PREFIX}serviceFiles.addVanessa`,
	`${COMMAND_PREFIX}serviceFiles.addYaxunit`,
	`${COMMAND_PREFIX}serviceFiles.row.`,
	`${COMMAND_PREFIX}server.statusBarRefresh`,
];

/**
 * Команды, которые исход операции не возвращают: открывают окна VS Code либо
 * выполняются без структурированного результата.
 */
const WITHOUT_SYNC_RESULT_PREFIXES = [
	`${COMMAND_PREFIX}file.`,
	`${COMMAND_PREFIX}metadata.`,
	`${COMMAND_PREFIX}projects.`,
	`${COMMAND_PREFIX}todo.`,
	`${COMMAND_PREFIX}focus`,
	`${COMMAND_PREFIX}artifacts.open`,
	`${COMMAND_PREFIX}artifacts.delete`,
	`${COMMAND_PREFIX}server.`,
	`${COMMAND_PREFIX}debug.`,
	`${COMMAND_PREFIX}syntaxCheck.refresh`,
	`${COMMAND_PREFIX}syntaxCheck.clear`,
	`${COMMAND_PREFIX}dependencies.`,
	`${COMMAND_PREFIX}components.update`,
	`${COMMAND_PREFIX}tasks.`,
];

/** Команды, которые исход операции возвращают, хотя их префикс в списке выше. */
const WITH_SYNC_RESULT_EXACT: readonly string[] = [];

/**
 * Служебные команды VS Code для представлений и чисто интерактивные команды,
 * исключённые из каталога пайплайнов и хуков.
 *
 * Формат записей (`${COMMAND_PREFIX}...`) парсится скриптом
 * `scripts/gen-command-schemas.mjs`.
 */
const HIDDEN_EXACT = [
	`${COMMAND_PREFIX}open`,
	`${COMMAND_PREFIX}removeView`,
	`${COMMAND_PREFIX}toggleVisibility`,
	`${COMMAND_PREFIX}resetViewLocation`,
	`${COMMAND_PREFIX}resetViewContainerLocation`,
	`${COMMAND_PREFIX}serviceFiles.create`,
	`${COMMAND_PREFIX}pipelines.openEditor`,
	`${COMMAND_PREFIX}pipelines.addTemplates`,
	`${COMMAND_PREFIX}pipelines.runWith`,
	`${COMMAND_PREFIX}hooks.openEditor`,
	`${COMMAND_PREFIX}editors.save`,
	`${COMMAND_PREFIX}components.update`,
	`${COMMAND_PREFIX}project.makeCurrent`,
	`${COMMAND_PREFIX}project.separateConfiguration`,
	`${COMMAND_PREFIX}project.refresh`,
	`${COMMAND_PREFIX}project.openInNewWindow`,
	`${COMMAND_PREFIX}project.revealInExplorer`,
	`${COMMAND_PREFIX}project.openTerminal`,
	`${COMMAND_PREFIX}project.copyPath`,
	`${COMMAND_PREFIX}tasks.run`,
	`${COMMAND_PREFIX}bsl.toggleBookmark`,
	`${COMMAND_PREFIX}bsl.nextBookmark`,
	`${COMMAND_PREFIX}bsl.prevBookmark`,
	`${COMMAND_PREFIX}bsl.clearBookmarks`,
	`${COMMAND_PREFIX}bsl.clearAllBookmarks`,
	`${COMMAND_PREFIX}bsl.reindex`,
	`${COMMAND_PREFIX}bsl.generateBslLsConfig`,
	`${COMMAND_PREFIX}bsl.runBslLsDiffAnalysis`,
	`${COMMAND_PREFIX}cfe.adoptObjectWithModules`,
	`${COMMAND_PREFIX}cfe.interceptMethod`,
	`${COMMAND_PREFIX}debug.evaluateExpression`,
	`${COMMAND_PREFIX}debug.copyAgentSnapshot`,
	`${COMMAND_PREFIX}configuration.loadChangedFiles`,
	`${COMMAND_PREFIX}configuration.showChangedFiles`,
	`${COMMAND_PREFIX}configuration.clearChangedFilesList`,
	`${COMMAND_PREFIX}odata.openConsole`,
];

/** Ключи объекта опций программного выполнения команды. */
const EXECUTION_OPTION_KEYS = [
	'wait',
	'projectPath',
	'settingsFile',
	'ibConnection',
	'sha',
	'extensions',
	'frameworks',
	'execute',
	'command',
	'resource',
	'include',
	'exclude',
	'packageName',
	'dependencyTarget',
] as const;

/**
 * Определяет, доступна ли команда для пайплайнов и хуков.
 *
 * @param commandId - Идентификатор команды расширения
 * @returns true, если команда включается в каталог автоматизации
 */
export function isCommandExposedToPipeline(commandId: string): boolean {
	return (
		commandId.startsWith(COMMAND_PREFIX) &&
		!HIDDEN_EXACT.includes(commandId) &&
		!HIDDEN_PREFIXES.some((prefix) => commandId.startsWith(prefix))
	);
}

/**
 * Определяет, возвращает ли команда исход операции при `wait: true`.
 *
 * @param commandId - Идентификатор команды расширения
 * @returns true, если команда выполняется синхронно и возвращает результат
 */
export function commandSupportsWait(commandId: string): boolean {
	return (
		WITH_SYNC_RESULT_EXACT.includes(commandId) ||
		!WITHOUT_SYNC_RESULT_PREFIXES.some((prefix) => commandId.startsWith(prefix))
	);
}

function readManifestPackageJsonFromDisk(): Record<string, unknown> | undefined {
	let dir = __dirname;
	while (true) {
		const candidate = path.join(dir, 'package.json');
		if (fs.existsSync(candidate)) {
			try {
				const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Record<string, unknown>;
				const contributes = parsed.contributes as Record<string, unknown> | undefined;
				if (Array.isArray(contributes?.commands)) {
					return parsed;
				}
			} catch {
				// игнорируем нечитаемый файл и поднимаемся выше
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir) {
			return undefined;
		}
		dir = parent;
	}
}

function readContributedCommands(): Array<Record<string, unknown>> | undefined {
	try {
		const vscodeApi = require('vscode') as typeof import('vscode');
		const extension = vscodeApi.extensions?.getExtension?.(EXTENSION_ID);
		const contributed = extension?.packageJSON?.contributes?.commands;
		if (Array.isArray(contributed)) {
			return contributed as Array<Record<string, unknown>>;
		}
	} catch {
		// В чистом Node (node --test) модуль vscode недоступен — читаем манифест с диска
	}
	const pkg = readManifestPackageJsonFromDisk();
	const contributes = pkg?.contributes as Record<string, unknown> | undefined;
	const contributed = contributes?.commands;
	return Array.isArray(contributed) ? (contributed as Array<Record<string, unknown>>) : undefined;
}

/**
 * Читает команды из манифеста расширения.
 *
 * @returns Соответствие «идентификатор - заголовок и категория»
 */
export function readManifestCommands(): Map<string, { title?: string; category?: string }> {
	const titles = new Map<string, { title?: string; category?: string }>();
	const contributed = readContributedCommands();
	if (!contributed) {
		return titles;
	}
	for (const item of contributed) {
		const id = typeof item.command === 'string' ? item.command : undefined;
		if (!id) {
			continue;
		}
		titles.set(id, {
			title: typeof item.title === 'string' ? item.title : undefined,
			category: typeof item.category === 'string' ? item.category : undefined,
		});
	}
	return titles;
}

/**
 * Заголовок команды из манифеста.
 *
 * @param commandId - Идентификатор команды
 * @returns Заголовок или undefined, если команда не объявлена
 */
export function commandTitle(commandId: string): string | undefined {
	return readManifestCommands().get(commandId)?.title;
}

/**
 * Каталог команд, пригодных для шагов пайплайна и хуков.
 *
 * @returns Записи каталога в порядке манифеста
 */
export function readCommandCatalog(): CommandCatalogEntry[] {
	const catalog: CommandCatalogEntry[] = [];
	for (const [id, meta] of readManifestCommands()) {
		if (!isCommandExposedToPipeline(id)) {
			continue;
		}
		catalog.push({ id, ...meta, supportsWait: commandSupportsWait(id) });
	}
	return catalog;
}

/**
 * Простой объект: литерал или результат `JSON.parse`, а не экземпляр класса.
 *
 * @param arg - Проверяемое значение
 */
export function isPlainObject(arg: unknown): arg is Record<string, unknown> {
	if (typeof arg !== 'object' || arg === null) {
		return false;
	}
	const proto = Object.getPrototypeOf(arg);
	return proto === Object.prototype || proto === null;
}

/**
 * Распознаёт объект опций программного вызова команды (включая пустой `{}`).
 *
 * @param arg - Первый аргумент команды
 * @returns true для объекта опций; false для элементов деревьев, undefined, массивов и экземпляров классов
 */
export function isExecutionOptions(arg: unknown): boolean {
	if (!isPlainObject(arg)) {
		return false;
	}
	const keys = Object.keys(arg);
	if (keys.length === 0) {
		return true;
	}
	return EXECUTION_OPTION_KEYS.some((key) => key in arg);
}
