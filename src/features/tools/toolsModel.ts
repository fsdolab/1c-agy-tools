/**
 * Модель дерева команд «1С: Инструменты», избранного, видимости групп и открытия настроек.
 *
 * Объединяет названия команд, единую структуру групп (`TREE_GROUPS` без секции `helpAndSupport`),
 * хранение избранных команд и видимых групп, а также переход в настройки расширения.
 *
 * @module tools/toolsModel
 */

import * as vscode from 'vscode';
import type { ProjectKind } from '../../shared/workspace/layoutScanner';

export interface CommandNameAndTitle {
	id: string;
	name: string;
	title: string;
}

export function getInitializeProjectStructureCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.dependencies.initializeProjectStructure',
		name: 'Инициализировать структуру проекта',
		title: 'Инициализировать структуру проекта',
	};
}

export function getRunEnterpriseCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.run.enterprise',
		name: '1С:Предприятие',
		title: 'Запустить Предприятие',
	};
}

export function getRunDesignerCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.run.designer',
		name: 'Конфигуратор',
		title: 'Запустить Конфигуратор',
	};
}

export function getConvertSourcesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cf.convert',
		name: 'Конвертировать исходный код',
		title: 'Конвертировать исходный код',
	};
}

export function getConvertExtensionSourcesCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.cfe.convert',
		name: 'Конвертировать исходный код расширения',
		title: 'Конвертировать исходный код расширения',
	};
}

export function getEdtImportCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.import', name: 'Импортировать в проект EDT', title: 'Импортировать в проект EDT' };
}

export function getEdtExportCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.export', name: 'Выгрузить проект EDT в XML', title: 'Выгрузить проект EDT в XML' };
}

export function getEdtValidateCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.validate', name: 'Проверить проект EDT', title: 'Проверить проект EDT' };
}

export function getEdtFormatCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.formatModules', name: 'Форматировать модули', title: 'Форматировать модули' };
}

export function getEdtSortCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.sortProject', name: 'Сортировать объекты', title: 'Сортировать объекты' };
}

export function getEdtProjectInfoCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.edt.projectInfo', name: 'Сведения о проекте EDT', title: 'Сведения о проекте EDT' };
}

export function getRunEdtCommandName(): CommandNameAndTitle {
	return { id: '1c-agy-tools.run.edt', name: 'EDT', title: 'Запустить EDT' };
}

export function getVanessaTestsCommandName(mode: 'normal' | 'currentFile' = 'normal'): CommandNameAndTitle {
	if (mode === 'currentFile') {
		return {
			id: '1c-agy-tools.test.vanessa',
			name: 'Vanessa тесты (текущий файл)',
			title: 'Запустить текущий feature',
		};
	}
	return {
		id: '1c-agy-tools.test.vanessa',
		name: 'Vanessa тесты',
		title: 'Vanessa тесты',
	};
}

export function getAllureReportCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.allure',
		name: 'Отчёт Allure',
		title: 'Отчёт Allure',
	};
}

export function getYAxUnitTestsCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.test.yaxunit',
		name: 'YAxUnit тесты',
		title: 'YAxUnit тесты',
	};
}

export function getOpenPipelineEditorCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.pipelines.openEditor',
		name: 'Открыть редактор пайплайнов',
		title: 'Открыть редактор',
	};
}

export function getOpenHooksEditorCommandName(): CommandNameAndTitle {
	return {
		id: '1c-agy-tools.hooks.openEditor',
		name: 'Открыть редактор хуков',
		title: 'Открыть редактор',
	};
}

/** Формат исходников активной конфигурации: выгрузка конфигуратора или проект 1С:EDT. */
export type TreeSourceFormat = 'designer' | 'edt';

/** Черта проекта, от которой зависит состав дерева. */
export type TreeProjectTrait = 'onec';

const ONEC_LIST: readonly TreeProjectTrait[] = ['onec'];
const ONEC_TRAITS: ReadonlySet<TreeProjectTrait> = new Set(ONEC_LIST);

export interface TreeCommandEntry {
	command: string;
	title: string;
	treeLabel: string;
	formats?: readonly TreeSourceFormat[];
	projects?: readonly TreeProjectTrait[];
	icon?: string;
}

export type TreeGroupCollapsibleState = 'collapsed' | 'expanded';

export interface TreeGroup {
	groupLabel: string;
	sectionType: string;
	defaultCollapsibleState: TreeGroupCollapsibleState;
	projects: readonly TreeProjectTrait[];
	commands: TreeCommandEntry[];
}

export const TREE_GROUPS: TreeGroup[] = [
	{
		groupLabel: '1C-AGY-DEV',
		sectionType: 'agyDev',
		defaultCollapsibleState: 'expanded',
		projects: ONEC_LIST,
		commands: [
			{ command: '1c-agy-tools.repoSync.updateDevIbFromEdt', title: '1C-AGY-DEV: Обновить ИБ', treeLabel: '🔄 Обновить ИБ' },
			{ command: '1c-agy-tools.odata.openConsole', title: '1C-AGY-DEV: OData Studio Console', treeLabel: '🌐 OData Studio Console' },
			{ command: '1c-agy-tools.repoSync.triggerGitlabCi', title: '1C-AGY-DEV: Запустить синхронизацию 1C-REP в GitLab CI', treeLabel: '🚀 Запустить синхронизацию 1C-REP в GitLab CI' },
			{ command: '1c-agy-tools.repoSync.setGitlabToken', title: '1C-AGY-DEV: Задать токен GitLab CI (SecretStorage)', treeLabel: '🔑 Задать токен GitLab CI' },
		],
	},
	{
		groupLabel: 'Конфигурация',
		sectionType: 'configuration',
		defaultCollapsibleState: 'collapsed',
		projects: ONEC_LIST,
		commands: [
			{ command: '1c-agy-tools.cf.convert', title: getConvertSourcesCommandName().title, treeLabel: '🔀 Конвертировать исходный код (EDT ↔ конфигуратор)' },
		],
	},
	{
		groupLabel: 'Расширения',
		sectionType: 'extension',
		defaultCollapsibleState: 'collapsed',
		projects: ONEC_LIST,
		commands: [
			{ command: '1c-agy-tools.cfe.convert', title: getConvertExtensionSourcesCommandName().title, treeLabel: '🔀 Конвертировать исходный код (EDT ↔ конфигуратор)' },
		],
	},
	{
		groupLabel: 'EDT',
		sectionType: 'edt',
		defaultCollapsibleState: 'collapsed',
		projects: ONEC_LIST,
		commands: [
			{ command: '1c-agy-tools.edt.import', title: getEdtImportCommandName().title, treeLabel: '📥 Импортировать в проект EDT', formats: ['designer'] },
			{ command: '1c-agy-tools.edt.export', title: getEdtExportCommandName().title, treeLabel: '📤 Выгрузить проект EDT в XML', formats: ['edt'] },
			{ command: '1c-agy-tools.edt.formatModules', title: getEdtFormatCommandName().title, treeLabel: '🧹 Форматировать модули', formats: ['edt'] },
			{ command: '1c-agy-tools.edt.sortProject', title: getEdtSortCommandName().title, treeLabel: '🔤 Сортировать объекты', formats: ['edt'] },
			{ command: '1c-agy-tools.edt.projectInfo', title: getEdtProjectInfoCommandName().title, treeLabel: 'ℹ️ Сведения о проекте', formats: ['edt'] },
		],
	},
	{
		groupLabel: 'Запуск',
		sectionType: 'run',
		defaultCollapsibleState: 'collapsed',
		projects: ONEC_LIST,
		commands: [
			{ command: '1c-agy-tools.run.enterprise', title: getRunEnterpriseCommandName().title, treeLabel: '▶️ Запустить Предприятие' },
			{ command: '1c-agy-tools.run.designer', title: getRunDesignerCommandName().title, treeLabel: '▶️ Запустить Конфигуратор' },
			{ command: '1c-agy-tools.run.edt', title: getRunEdtCommandName().title, treeLabel: '▶️ Запустить EDT', formats: ['edt'] },
		],
	},
	{
		groupLabel: 'Тестирование',
		sectionType: 'test',
		defaultCollapsibleState: 'collapsed',
		projects: ONEC_LIST,
		commands: [
			{ command: '1c-agy-tools.edt.validate', title: getEdtValidateCommandName().title, treeLabel: '🧪 Проверка проекта EDT', formats: ['edt'] },
			{ command: '1c-agy-tools.test.vanessa', title: getVanessaTestsCommandName('normal').title, treeLabel: '🧪 Vanessa тесты' },
			{ command: '1c-agy-tools.test.yaxunit', title: getYAxUnitTestsCommandName().title, treeLabel: '🧪 YAxUnit тесты' },
			{ command: '1c-agy-tools.test.allure', title: getAllureReportCommandName().title, treeLabel: '📊 Отчёт Allure' },
		],
	},
	{
		groupLabel: 'Фабрика AGY & СППР',
		sectionType: 'agy',
		defaultCollapsibleState: 'expanded',
		projects: ONEC_LIST,
		commands: [
			{ command: '1c-agy-tools.agy.openControlCenter', title: 'Открыть AGY Фабрику & Настройки', treeLabel: '🎛️ Открыть AGY Фабрику & Настройки' },
			{ command: '1c-agy-tools.agy.installPlugin', title: 'Установить 1c-agy-plugin в Antigravity', treeLabel: '🚀 Установить 1c-agy-plugin в Antigravity' },
			{ command: '1c-agy-tools.agy.syncEdtDocs', title: 'Обновить Markdown-базу EDT', treeLabel: '📚 Обновить Markdown-базу EDT' },
			{ command: '1c-agy-tools.agy.setupPythonEnv', title: 'Настроить Python .venv для RAG', treeLabel: '🐍 Настроить Python .venv для RAG' },
			{ command: '1c-agy-tools.agy.startRagDocker', title: 'Запустить Docker PostgreSQL pgvector', treeLabel: '🐳 Запустить Docker PostgreSQL pgvector' },
			{ command: '1c-agy-tools.agy.initRagDb', title: 'Инициализировать схему RAG БД', treeLabel: '🗄️ Инициализировать схему RAG БД' },
			{ command: '1c-agy-tools.agy.loadRagKb', title: 'Загрузить базу знаний 1С в RAG', treeLabel: '📥 Загрузить базу знаний 1С в RAG' },
			{ command: '1c-agy-tools.agy.queryRag', title: 'Тестовый поиск по RAG 1С', treeLabel: '🔍 Тестовый поиск по RAG 1С' },
			{ command: '1c-agy-tools.element.runScript', title: 'Выполнить скрипт 1С:Элемент (.sbsl)', treeLabel: '⚡ Выполнить скрипт 1С:Элемент (.sbsl)' },
			{ command: '1c-agy-tools.sppr.importFromSppr', title: 'СППР: Импортировать сценарии и требования', treeLabel: '🔄 СППР: Импортировать сценарии и требования' },
			{ command: '1c-agy-tools.sppr.exportStepsToSppr', title: 'СППР: Выгрузить шаги Vanessa', treeLabel: '📤 СППР: Выгрузить шаги Vanessa' },
			{ command: '1c-agy-tools.sppr.syncAll', title: 'СППР: Полная синхронизация', treeLabel: '🤝 СППР: Полная синхронизация' },
			{ command: '1c-agy-tools.repoSync.syncToGitBranch', title: 'Хранилище: Полная синхронизация → EDT → ветка 1C-REP', treeLabel: '🔁 Хранилище → EDT (ветка 1C-REP)' },
			{ command: '1c-agy-tools.components.update', title: 'Обновить внешние компоненты', treeLabel: '🔄 Обновить внешние компоненты' },
			{ command: '1c-agy-tools.components.setGithubToken', title: 'Указать токен GitHub', treeLabel: '🔑 Указать токен GitHub' },
			{ command: '1c-agy-tools.components.forgetGithubToken', title: 'Забыть токен GitHub', treeLabel: '🔓 Забыть токен GitHub' },
		],
	},
];

function labelWithoutEmoji(treeLabel: string): string {
	return treeLabel.replace(/^[^\p{L}\p{N}.]+/u, '').trim();
}

export function treeTraitsOf(_kind?: ProjectKind): ReadonlySet<TreeProjectTrait> {
	return ONEC_TRAITS;
}

function matchesTraits(projects: readonly TreeProjectTrait[], traits: ReadonlySet<TreeProjectTrait>): boolean {
	return projects.some((trait) => traits.has(trait));
}

export function groupVisibleFor(group: TreeGroup, traits: ReadonlySet<TreeProjectTrait> = ONEC_TRAITS): boolean {
	return matchesTraits(group.projects, traits);
}

export function groupCommandsFor(
	group: TreeGroup,
	format: TreeSourceFormat | undefined,
	traits: ReadonlySet<TreeProjectTrait> = ONEC_TRAITS
): TreeCommandEntry[] {
	return group.commands.filter(
		(entry) => (!format || !entry.formats || entry.formats.includes(format)) && matchesTraits(entry.projects ?? group.projects, traits)
	);
}

export function favoriteVisibleFor(
	command: string,
	sectionType: string | undefined,
	traits: ReadonlySet<TreeProjectTrait>
): boolean {
	const group = TREE_GROUPS.find((item) => item.sectionType === sectionType);
	if (!group) {
		return true;
	}
	const entry = group.commands.find((item) => item.command === command);
	return matchesTraits(entry?.projects ?? group.projects, traits);
}

export function favoriteKey(entry: { command: string; arguments?: unknown[] }): string {
	return `${entry.command}|${JSON.stringify(entry.arguments ?? [])}`;
}

export function favoritesFromElsewhere<T extends { command: string; sectionType?: string; arguments?: unknown[] }>(
	current: readonly T[],
	offered: ReadonlySet<string>,
	traits: ReadonlySet<TreeProjectTrait>
): T[] {
	return current.filter((entry) => favoriteVisibleFor(entry.command, entry.sectionType, traits) && !offered.has(favoriteKey(entry)));
}

export function mergeFavorites<T extends { command: string; arguments?: unknown[] }>(
	current: readonly T[],
	chosen: readonly T[],
	offered: ReadonlySet<string>
): T[] {
	const picked = new Map(chosen.map((entry) => [favoriteKey(entry), entry]));
	const merged: T[] = [];
	for (const entry of current) {
		const key = favoriteKey(entry);
		if (!offered.has(key)) {
			merged.push(entry);
			continue;
		}
		const kept = picked.get(key);
		if (kept !== undefined) {
			merged.push(kept);
			picked.delete(key);
		}
	}
	return [...merged, ...picked.values()];
}

export function treeCommandLabel(command: string): string | undefined {
	for (const group of TREE_GROUPS) {
		const entry = group.commands.find((item) => item.command === command);
		if (entry) {
			return labelWithoutEmoji(entry.treeLabel);
		}
	}
	return undefined;
}

// ---------------------------------------------------------------------------
// Favorites storage
// ---------------------------------------------------------------------------

const FAVORITES_STORAGE_KEY = '1c-agy-tools.favorites';

export interface FavoriteEntry {
	command: string;
	title: string;
	arguments?: unknown[];
	groupLabel?: string;
	sectionType?: string;
}

export type PickableCommandInGroup = TreeCommandEntry;
export type PickableCommandGroup = TreeGroup;

export interface PickableCommand {
	command: string;
	title: string;
}

export function getPickableCommandsByGroup(traits?: ReadonlySet<TreeProjectTrait>): PickableCommandGroup[] {
	return TREE_GROUPS.filter((group) => groupVisibleFor(group, traits)).map((group) => ({
		...group,
		commands: groupCommandsFor(group, undefined, traits),
	}));
}

export function getPickableCommands(): PickableCommand[] {
	return TREE_GROUPS.flatMap((group) => group.commands.map((cmd) => ({ command: cmd.command, title: cmd.title })));
}

export function getFavorites(context: vscode.ExtensionContext): FavoriteEntry[] {
	const raw = context.globalState.get<FavoriteEntry[]>(FAVORITES_STORAGE_KEY);
	if (!Array.isArray(raw)) {
		return [];
	}
	return raw.filter(
		(entry): entry is FavoriteEntry =>
			typeof entry === 'object' &&
			entry !== null &&
			typeof entry.command === 'string' &&
			typeof entry.title === 'string'
	);
}

export async function setFavorites(
	context: vscode.ExtensionContext,
	entries: FavoriteEntry[]
): Promise<void> {
	await context.globalState.update(FAVORITES_STORAGE_KEY, entries);
}

// ---------------------------------------------------------------------------
// Group visibility
// ---------------------------------------------------------------------------

const HIDDEN_GROUPS_STORAGE_KEY = '1c-agy-tools.hiddenToolGroups';
const HIDDEN_GROUPS_CONTEXT_KEY = '1c-agy-tools.hasHiddenToolGroups';

export interface HideableToolGroup {
	sectionType: string;
	label: string;
}

export function getHideableToolGroups(traits?: ReadonlySet<TreeProjectTrait>): HideableToolGroup[] {
	const staticGroups = TREE_GROUPS
		.filter((group) => groupVisibleFor(group, traits))
		.map((group) => ({ sectionType: group.sectionType, label: group.groupLabel }));
	return [
		...staticGroups,
		{ sectionType: 'pipelines', label: 'Автоматизация' },
		{ sectionType: 'launch', label: 'Задачи (workspace)' },
	];
}

export function getHiddenToolGroups(context: vscode.ExtensionContext): Set<string> {
	const raw = context.globalState.get<string[]>(HIDDEN_GROUPS_STORAGE_KEY);
	if (!Array.isArray(raw)) {
		return new Set();
	}
	return new Set(raw.filter((id): id is string => typeof id === 'string'));
}

export async function setHiddenToolGroups(
	context: vscode.ExtensionContext,
	sectionTypes: string[]
): Promise<void> {
	await context.globalState.update(HIDDEN_GROUPS_STORAGE_KEY, sectionTypes);
}

export async function syncHiddenToolGroupsContext(
	context: vscode.ExtensionContext
): Promise<void> {
	const hasHidden = getHiddenToolGroups(context).size > 0;
	await vscode.commands.executeCommand('setContext', HIDDEN_GROUPS_CONTEXT_KEY, hasHidden);
}

// ---------------------------------------------------------------------------
// Extension settings navigation
// ---------------------------------------------------------------------------

export const SETTINGS_EXT = '@ext:fsdolab.1c-agy-tools';

export async function openExtensionSettings(): Promise<void> {
	await vscode.commands.executeCommand('workbench.action.openSettings', SETTINGS_EXT);
}
