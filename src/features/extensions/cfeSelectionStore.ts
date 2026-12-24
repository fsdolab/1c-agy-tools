import type * as vscode from 'vscode';
import { EXTENSION_SELECTION_STATE, TEST_EXTENSION_SELECTION_STATE } from '../../shared/workspace/activeProjectState';

/**
 * Хранилище и фильтрация выбранных расширений CFE проекта (отдельно для расширений
 * решения и тестовых расширений).
 *
 * @module cfeSelectionStore
 */

/** Область выбора расширений: расширения решения или тестовые. */
export type ExtensionScope = 'solution' | 'tests';

/** Имена расширения, по любому из которых его можно выбрать. */
export interface ExtensionNames {
	/** Имя каталога: им назван собранный `*.cfe`. */
	folder: string;
	/** Имя из метаданных: под ним расширение живёт в базе. */
	name: string;
	/** Каталог от корня проекта с прямыми разделителями. */
	dir?: string;
}

function storageKey(scope: ExtensionScope): string {
	return scope === 'tests' ? TEST_EXTENSION_SELECTION_STATE : EXTENSION_SELECTION_STATE;
}

function equalsIgnoreCase(left: string, right: string): boolean {
	return left.toLowerCase() === right.toLowerCase();
}

function normalizePath(value: string): string {
	return value.split('\\').join('/').replace(/\/+$/, '');
}

/**
 * Подходит ли имя расширению по имени каталога, пути к нему или имени из метаданных.
 *
 * @param extension - Расширение
 * @param wanted - Имя из выбора, настройки или параметра
 */
export function matchesExtension(extension: ExtensionNames, wanted: string): boolean {
	const target = normalizePath(wanted.trim());
	if (target.length === 0) {
		return false;
	}
	return (
		equalsIgnoreCase(extension.folder, target) ||
		equalsIgnoreCase(extension.name, target) ||
		(extension.dir !== undefined && equalsIgnoreCase(normalizePath(extension.dir), target))
	);
}

/**
 * Возвращает первое расширение, которому подходит указанное имя.
 *
 * @param extensions - Доступные расширения
 * @param wanted - Имя из выбора, настройки или параметра
 */
export function findExtension<T extends ExtensionNames>(extensions: readonly T[], wanted: string): T | undefined {
	return extensions.find((extension) => matchesExtension(extension, wanted));
}

/**
 * Ключ выбора расширения: имя каталога, а при коллизии имён — путь к нему.
 *
 * @param extension - Расширение
 * @param all - Все расширения списка выбора
 */
export function selectionKey(extension: ExtensionNames, all: readonly ExtensionNames[]): string {
	const hasDuplicateFolder = all.some(
		(other) => other !== extension && equalsIgnoreCase(other.folder, extension.folder)
	);
	return hasDuplicateFolder && extension.dir !== undefined ? extension.dir : extension.folder;
}

/**
 * Возвращает сохранённый выбор расширений из состояния проекта.
 *
 * @param memento - Состояние проекта
 * @param scope - Область выбора
 * @returns Массив ключей выбора или `undefined`, если выбор не задан
 */
export function getStoredExtensionSelection(
	memento: vscode.Memento | undefined,
	scope: ExtensionScope = 'solution'
): string[] | undefined {
	const stored = memento?.get<string[]>(storageKey(scope));
	return Array.isArray(stored) ? stored : undefined;
}

/**
 * Сохраняет выбор расширений в состоянии проекта.
 *
 * @param memento - Состояние проекта
 * @param selection - Список ключей выбора или `undefined` для сброса
 * @param scope - Область выбора
 */
export async function setStoredExtensionSelection(
	memento: vscode.Memento | undefined,
	selection: string[] | undefined,
	scope: ExtensionScope = 'solution'
): Promise<void> {
	await memento?.update(storageKey(scope), selection);
}

/**
 * Оставляет из доступных расширений только выбранные, сохраняя исходный порядок.
 *
 * @param available - Доступные расширения
 * @param selection - Выбранные имена (`undefined` — без фильтрации)
 */
export function filterExtensionsBySelection<T extends ExtensionNames>(
	available: readonly T[],
	selection: readonly string[] | undefined
): T[] {
	if (selection === undefined) {
		return [...available];
	}
	return available.filter((extension) => selection.some((wanted) => matchesExtension(extension, wanted)));
}

/**
 * Приводит значение настройки `cfe.selected` к списку непустых имён.
 *
 * @param raw - Сырое значение настройки
 */
export function normalizeConfiguredExtensions(raw: unknown): string[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	return raw
		.filter((value): value is string => typeof value === 'string')
		.map((value) => value.trim())
		.filter((value) => value.length > 0);
}

/**
 * Возвращает человекочитаемый источник пустого выбора расширений для сообщения об ошибке.
 *
 * @param scope - Область выбора
 * @param opts - Опции вызова команды
 */
export function emptySelectionSource(scope: ExtensionScope, opts?: { extensions?: string[] }): string {
	if (Array.isArray(opts?.extensions) && opts.extensions.length > 0) {
		return 'из переданного списка';
	}
	return `из настройки ${scope === 'tests' ? 'test.cfe.selected' : 'cfe.selected'}`;
}

/**
 * Извлекает имя файла `*.cfe` без расширения и каталога.
 *
 * @param file - Имя или путь файла `.cfe`
 */
export function cfeStem(file: string): string {
	const name = file.split(/[\\/]/).pop() ?? file;
	return name.replace(/\.cfe$/i, '');
}

/**
 * Фильтрует список файлов `*.cfe` по выбранным именам без учёта регистра.
 *
 * @param cfeFiles - Список путей/имён файлов `.cfe`
 * @param stems - Выбранные имена без `.cfe` (`undefined` — без фильтрации)
 */
export function filterCfeFilesBySelection(
	cfeFiles: readonly string[],
	stems: readonly string[] | undefined
): string[] {
	if (stems === undefined) {
		return [...cfeFiles];
	}
	const selected = new Set(stems.map((stem) => stem.toLowerCase()));
	return cfeFiles.filter((file) => selected.has(cfeStem(file).toLowerCase()));
}
