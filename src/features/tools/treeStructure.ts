/**
 * Единый источник данных для дерева команд и списка избранного.
 * Добавление новой команды: добавить запись в соответствующую группу ниже.
 */

import {
	getRunEnterpriseCommandName,
	getRunDesignerCommandName,
	getEdtImportCommandName,
	getEdtExportCommandName,
	getEdtValidateCommandName,
	getEdtFormatCommandName,
	getEdtSortCommandName,
	getEdtProjectInfoCommandName,
	getRunEdtCommandName,
	getConvertSourcesCommandName,
	getConvertExtensionSourcesCommandName,
	getVanessaTestsCommandName,
	getAllureReportCommandName,
	getYAxUnitTestsCommandName
} from './commandNames';
import type { ProjectKind } from '../../shared/projectKind';

/** Формат исходников активной конфигурации: выгрузка конфигуратора или проект 1С:EDT. */
export type TreeSourceFormat = 'designer' | 'edt';

/**
 * Черта проекта, от которой зависит состав дерева: проект 1С, проект OneScript
 * или пакет OneScript. Пакетом собирается проект OneScript и проект 1С, чей
 * `packagedef` объявляет классы, модули или исполняемый файл.
 */
export type TreeProjectTrait = 'onec' | 'onescript' | 'package';

/** Только у проекта 1С. */
const ONEC: readonly TreeProjectTrait[] = ['onec'];

/** У проекта любого вида. */
const ANY: readonly TreeProjectTrait[] = ['onec', 'onescript'];

/** Элемент команды в группе (одна строка в дереве и в списке избранного) */
export interface TreeCommandEntry {
	command: string;
	title: string;
	/** Подпись в дереве (с эмодзи) */
	treeLabel: string;
	/** Форматы исходников, у которых команда есть в дереве; без ограничения показывается всегда */
	formats?: readonly TreeSourceFormat[];
	/** Черты проекта, у которых команда есть в дереве; без ограничения как у группы */
	projects?: readonly TreeProjectTrait[];
	/** Иконка для дерева (codicon, например 'comment-discussion') — опционально */
	icon?: string;
}

/** Состояние сворачивания группы по умолчанию */
export type TreeGroupCollapsibleState = 'collapsed' | 'expanded';

/** Группа команд (корневой узел дерева и раздел в настройке избранного) */
export interface TreeGroup {
	groupLabel: string;
	sectionType: string;
	/** Состояние сворачивания группы при отображении */
	defaultCollapsibleState: TreeGroupCollapsibleState;
	/** Черты проекта, у которых группа есть в дереве */
	projects: readonly TreeProjectTrait[];
	commands: TreeCommandEntry[];
}

/**
 * Единый список групп и команд для дерева команд и окна настройки избранного.
 * Добавление новой команды: добавить объект в commands нужной группы.
 */
export const TREE_GROUPS: TreeGroup[] = [
	{
		groupLabel: '1C-AGY-DEV',
		sectionType: 'agyDev',
		defaultCollapsibleState: 'expanded',
		projects: ONEC,
		commands: [
			{ command: '1c-agy-tools.repoSync.updateDevIbFromEdt', title: '1C-AGY-DEV: Обновить ИБ разработки (DEV_IB) из EDT', treeLabel: '🔄 Обновить ИБ разработки (DEV_IB) из EDT' },
			{ command: '1c-agy-tools.repoSync.triggerGitlabCi', title: '1C-AGY-DEV: Запустить синхронизацию 1C-REP в GitLab CI', treeLabel: '🚀 Запустить синхронизацию 1C-REP в GitLab CI' },
			{ command: '1c-agy-tools.repoSync.setGitlabToken', title: '1C-AGY-DEV: Задать токен GitLab CI (SecretStorage)', treeLabel: '🔑 Задать токен GitLab CI' },
		],
	},
	{
		groupLabel: 'Конфигурация',
		sectionType: 'configuration',
		defaultCollapsibleState: 'collapsed',
		projects: ONEC,
		commands: [
			{ command: '1c-agy-tools.cf.convert', title: getConvertSourcesCommandName().title, treeLabel: '🔀 Конвертировать исходный код (EDT ↔ конфигуратор)' },
		],
	},
	{
		groupLabel: 'Расширения',
		sectionType: 'extension',
		defaultCollapsibleState: 'collapsed',
		projects: ONEC,
		commands: [
			{ command: '1c-agy-tools.cfe.convert', title: getConvertExtensionSourcesCommandName().title, treeLabel: '🔀 Конвертировать исходный код (EDT ↔ конфигуратор)' },
		],
	},
	{
		groupLabel: 'EDT',
		sectionType: 'edt',
		defaultCollapsibleState: 'collapsed',
		projects: ONEC,
		commands: [
			{ command: '1c-agy-tools.edt.import', title: getEdtImportCommandName().title, treeLabel: '📥 Импортировать в проект EDT' , formats: ['designer']},
			{ command: '1c-agy-tools.edt.export', title: getEdtExportCommandName().title, treeLabel: '📤 Выгрузить проект EDT в XML' , formats: ['edt']},
			{ command: '1c-agy-tools.edt.formatModules', title: getEdtFormatCommandName().title, treeLabel: '🧹 Форматировать модули' , formats: ['edt']},
			{ command: '1c-agy-tools.edt.sortProject', title: getEdtSortCommandName().title, treeLabel: '🔤 Сортировать объекты' , formats: ['edt']},
			{ command: '1c-agy-tools.edt.projectInfo', title: getEdtProjectInfoCommandName().title, treeLabel: 'ℹ️ Сведения о проекте' , formats: ['edt']},
		],
	},
	{
		groupLabel: 'Запуск',
		sectionType: 'run',
		defaultCollapsibleState: 'collapsed',
		projects: ONEC,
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
		projects: ANY,
		commands: [
			{ command: '1c-agy-tools.edt.validate', title: getEdtValidateCommandName().title, treeLabel: '🧪 Проверка проекта EDT', formats: ['edt'], projects: ONEC },
			{ command: '1c-agy-tools.test.vanessa', title: getVanessaTestsCommandName('normal').title, treeLabel: '🧪 Vanessa тесты', projects: ONEC },
			{ command: '1c-agy-tools.test.yaxunit', title: getYAxUnitTestsCommandName().title, treeLabel: '🧪 YAxUnit тесты', projects: ONEC },
			{ command: '1c-agy-tools.test.allure', title: getAllureReportCommandName().title, treeLabel: '📊 Отчёт Allure' },
		],
	},
	{
		groupLabel: 'Фабрика AGY & СППР',
		sectionType: 'agy',
		defaultCollapsibleState: 'expanded',
		projects: ANY,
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
	{
		groupLabel: 'Помощь и поддержка',
		sectionType: 'helpAndSupport',
		defaultCollapsibleState: 'collapsed',
		projects: ANY,
		commands: [
			{ command: '1c-agy-tools.help.openGetStarted', title: 'С чего начать?', treeLabel: 'С чего начать?' },
			{ command: '1c-agy-tools.help.openDocs', title: 'Документация', treeLabel: 'Документация', icon: 'book' },
			{ command: '1c-agy-tools.help.copyEnvironmentSummary', title: 'Скопировать сводку окружения', treeLabel: 'Скопировать сводку окружения', icon: 'copy' },
			{ command: '1c-agy-tools.help.openCreateIssue', title: 'Сообщить о проблемах', treeLabel: 'Сообщить о проблемах', icon: 'comment-discussion' },
			{ command: '1c-agy-tools.help.openWriteReview', title: 'Написать отзыв', treeLabel: 'Написать отзыв', icon: 'feedback' },
			{ command: '1c-agy-tools.help.openSponsor', title: 'Pro-модули / Поддержка проекта', treeLabel: 'Pro-модули / Поддержка проекта', icon: 'sparkle' },
		],
	},
];

/** Подпись команды в дереве без ведущего эмодзи. */
function labelWithoutEmoji(treeLabel: string): string {
	return treeLabel.replace(/^[^\p{L}\p{N}.]+/u, '').trim();
}

/**
 * Черты проекта для дерева.
 *
 * Пока вид проекта не известен, дерево такое же, как у проекта 1С.
 *
 * @param kind - Вид проекта
 * @param isPackage - Проект собирается пакетом OneScript
 */
export function treeTraitsOf(kind: ProjectKind | undefined, isPackage: boolean): ReadonlySet<TreeProjectTrait> {
	if (kind === 'onescript') {
		return new Set<TreeProjectTrait>(['onescript', 'package']);
	}
	return new Set<TreeProjectTrait>(isPackage ? ['onec', 'package'] : ['onec']);
}

/** Черты проекта 1С без пакета: дерево, каким оно было до определения вида. */
const ONEC_TRAITS: ReadonlySet<TreeProjectTrait> = new Set(ONEC);

/** Есть ли что-то из списка у проекта. */
function fits(projects: readonly TreeProjectTrait[], traits: ReadonlySet<TreeProjectTrait>): boolean {
	return projects.some((trait) => traits.has(trait));
}

/**
 * Есть ли группа у проекта.
 *
 * @param group - Группа дерева
 * @param traits - Черты проекта
 */
export function groupVisibleFor(group: TreeGroup, traits: ReadonlySet<TreeProjectTrait> = ONEC_TRAITS): boolean {
	return fits(group.projects, traits);
}

/**
 * Команды группы, которые есть у проекта с исходниками этого формата.
 *
 * @param group - Группа дерева
 * @param format - Формат активной конфигурации; без него состав полный
 * @param traits - Черты проекта; без них как у проекта 1С
 */
export function groupCommandsFor(
	group: TreeGroup,
	format: TreeSourceFormat | undefined,
	traits: ReadonlySet<TreeProjectTrait> = ONEC_TRAITS
): TreeCommandEntry[] {
	return group.commands.filter(
		(entry) => (!format || !entry.formats || entry.formats.includes(format)) && fits(entry.projects ?? group.projects, traits)
	);
}

/**
 * Есть ли избранная команда у проекта: команда группы дерева проверяется как в
 * группе, команды без группы (цепочки, задачи) есть у любого проекта.
 *
 * @param command - Идентификатор команды
 * @param sectionType - Группа, из которой команда добавлена в избранное
 * @param traits - Черты проекта
 */
export function favoriteVisibleFor(command: string, sectionType: string | undefined, traits: ReadonlySet<TreeProjectTrait>): boolean {
	const group = TREE_GROUPS.find((item) => item.sectionType === sectionType);
	if (!group) {
		return true;
	}
	const entry = group.commands.find((item) => item.command === command);
	return fits(entry?.projects ?? group.projects, traits);
}

/**
 * Ключ избранного: команда вместе с аргументами.
 *
 * @param entry - Запись избранного или пункт окна настройки
 */
export function favoriteKey(entry: { command: string; arguments?: unknown[] }): string {
	return `${entry.command}|${JSON.stringify(entry.arguments ?? [])}`;
}

/**
 * Избранное, которое дерево проекта показывает, а окно настройки из проекта не
 * строит: цепочки, задачи и обработки других проектов. Окно показывает их
 * отдельно, иначе их нельзя было бы ни оставить, ни убрать.
 *
 * @param current - Сохранённое избранное
 * @param offered - Ключи {@link favoriteKey} пунктов, построенных окном
 * @param traits - Черты проекта
 */
export function favoritesFromElsewhere<T extends { command: string; sectionType?: string; arguments?: unknown[] }>(
	current: readonly T[],
	offered: ReadonlySet<string>,
	traits: ReadonlySet<TreeProjectTrait>
): T[] {
	return current.filter((entry) => favoriteVisibleFor(entry.command, entry.sectionType, traits) && !offered.has(favoriteKey(entry)));
}

/**
 * Избранное после окна настройки. Избранное общее для всех проектов, а окно
 * показывает не всё: то, чего в окне не было, остаётся как было. Записи стоят
 * на своих местах, снятые убираются, новые отмеченные идут в конец.
 *
 * @param current - Сохранённое избранное
 * @param chosen - Отмеченное в окне
 * @param offered - Ключи {@link favoriteKey} всех пунктов окна
 */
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

/**
 * Подпись команды такая же, как в её группе.
 *
 * Избранное показывает те же команды, что и группы, поэтому подпись берётся из
 * структуры по идентификатору, а не из записи избранного: сохранённая запись
 * несёт заголовок на момент добавления и после переименования команды протухает.
 *
 * @param command Идентификатор команды расширения
 * @returns Подпись без эмодзи либо {@code undefined}, если команды нет в дереве
 */
export function treeCommandLabel(command: string): string | undefined {
	for (const group of TREE_GROUPS) {
		const entry = group.commands.find((item) => item.command === command);
		if (entry) {
			return labelWithoutEmoji(entry.treeLabel);
		}
	}
	return undefined;
}
