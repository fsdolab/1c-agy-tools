/**
 * Единое межредакторное хранилище для компонентов 1C-AGY Tools и Python .venv
 * (~/.1c-agy-tools) с автоподхватом уже установленных артефактов из VS Code,
 * Antigravity IDE, Cursor и других форков.
 * Не зависит от VS Code API и покрывается тестами Node.js.
 * @module sharedStorageCore
 */

import * as fssync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const SHARED_STORAGE_DIR_NAME = '.1c-agy-tools';
export const SHARED_COMPONENTS_SUBDIR = 'components';
export const AGY_VENV_SUBDIR = 'agy-venv';
export const EXTENSION_STORAGE_ID = 'fsdolab.1c-agy-tools';

export const SIBLING_IDE_STORAGE_DIRS = [
	'Code',
	'Code - Insiders',
	'Antigravity',
	'Antigravity IDE',
	'Cursor',
	'VSCodium',
] as const;

export interface SharedStoragePathOptions {
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
	homeDir?: string;
}

/**
 * Нормализует путь для сравнения и дедупликации (без учёта регистра на Windows).
 */
export function normalizeStoragePath(targetPath: string, platform: NodeJS.Platform = process.platform): string {
	const resolved = path.resolve(targetPath);
	return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Корневой общий каталог 1C-AGY Tools (`~/.1c-agy-tools` или `AGY_SHARED_STORAGE_DIR`).
 */
export function resolveSharedStorageRoot(options?: SharedStoragePathOptions): string {
	const env = options?.env ?? process.env;
	const override = env.AGY_SHARED_STORAGE_DIR?.trim();
	if (override) {
		return path.resolve(override);
	}
	const home = options?.homeDir ?? os.homedir();
	return path.join(home, SHARED_STORAGE_DIR_NAME);
}

/**
 * Общий каталог кэша загружаемых компонентов (`~/.1c-agy-tools/components`).
 */
export function resolveSharedComponentsDir(options?: SharedStoragePathOptions): string {
	return path.join(resolveSharedStorageRoot(options), SHARED_COMPONENTS_SUBDIR);
}

/**
 * Возвращает каталоги globalStorage расширения в соседних IDE (VS Code, Antigravity IDE, Cursor и др.).
 */
export function listSiblingIdeGlobalStorageDirs(
	options?: SharedStoragePathOptions & { excludeDir?: string }
): string[] {
	const platform = options?.platform ?? process.platform;
	const env = options?.env ?? process.env;
	const home = options?.homeDir ?? os.homedir();

	let configBase: string;
	if (platform === 'win32') {
		configBase = env.APPDATA?.trim() || path.join(home, 'AppData', 'Roaming');
	} else if (platform === 'darwin') {
		configBase = path.join(home, 'Library', 'Application Support');
	} else {
		configBase = env.XDG_CONFIG_HOME?.trim() || path.join(home, '.config');
	}

	const excluded = options?.excludeDir ? normalizeStoragePath(options.excludeDir, platform) : undefined;
	const seen = new Set<string>();
	const result: string[] = [];

	for (const ideName of SIBLING_IDE_STORAGE_DIRS) {
		const candidate = path.join(configBase, ideName, 'User', 'globalStorage', EXTENSION_STORAGE_ID);
		const key = normalizeStoragePath(candidate, platform);
		if (excluded && key === excluded) {
			continue;
		}
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		result.push(candidate);
	}

	return result;
}

/**
 * Проверяет, является ли `baseDir` общим каталогом компонентов (`~/.1c-agy-tools/components`).
 */
export function isSharedComponentsBaseDir(baseDir: string, options?: SharedStoragePathOptions): boolean {
	const platform = options?.platform ?? process.platform;
	return (
		normalizeStoragePath(baseDir, platform) ===
		normalizeStoragePath(resolveSharedComponentsDir(options), platform)
	);
}

/**
 * Список каталогов поиска уже загруженного компонента в порядке приоритета.
 * Для тестовых/произвольных `baseDir` возвращает строго `[baseDir]`, сохраняя полную изоляцию тестов.
 */
export function listComponentSearchDirs(
	baseDir: string,
	options?: SharedStoragePathOptions & { currentGlobalStorageDir?: string }
): string[] {
	if (!isSharedComponentsBaseDir(baseDir, options)) {
		return [baseDir];
	}

	const platform = options?.platform ?? process.platform;
	const seen = new Set<string>([normalizeStoragePath(baseDir, platform)]);
	const result: string[] = [baseDir];

	const extras: string[] = [];
	if (options?.currentGlobalStorageDir?.trim()) {
		extras.push(options.currentGlobalStorageDir.trim());
	}
	extras.push(...listSiblingIdeGlobalStorageDirs({ ...options, excludeDir: options?.currentGlobalStorageDir }));

	for (const dir of extras) {
		const key = normalizeStoragePath(dir, platform);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		result.push(dir);
	}

	return result;
}

function venvPythonBinary(venvDir: string, platform: NodeJS.Platform): string {
	return platform === 'win32'
		? path.join(venvDir, 'Scripts', 'python.exe')
		: path.join(venvDir, 'bin', 'python');
}

/**
 * Определяет каталог Python `.venv` для AGY MCP:
 * 1. В тестовом режиме — строго внутри `currentGlobalStorageDir/agy-venv`.
 * 2. При заданном `AGY_VENV_DIR` — использует указанный путь.
 * 3. Иначе ищет готовое `.venv` (на месте, без переноса):
 *    `~/.1c-agy-tools/agy-venv` -> `currentGlobalStorageDir/agy-venv` -> соседние IDE.
 * 4. Если нигде не создано — возвращает `~/.1c-agy-tools/agy-venv` для совместного использования.
 */
export function resolveAgyVenvDir(
	currentGlobalStorageDir: string,
	options?: SharedStoragePathOptions & {
		isTestMode?: boolean;
		existsSync?: (targetPath: string) => boolean;
	}
): string {
	if (options?.isTestMode) {
		return path.join(currentGlobalStorageDir, AGY_VENV_SUBDIR);
	}

	const env = options?.env ?? process.env;
	const explicit = env.AGY_VENV_DIR?.trim();
	if (explicit) {
		return path.resolve(explicit);
	}

	const platform = options?.platform ?? process.platform;
	const exists = options?.existsSync ?? fssync.existsSync;

	const sharedVenv = path.join(resolveSharedStorageRoot(options), AGY_VENV_SUBDIR);
	const localVenv = path.join(currentGlobalStorageDir, AGY_VENV_SUBDIR);
	const siblingVenvs = listSiblingIdeGlobalStorageDirs({
		...options,
		excludeDir: currentGlobalStorageDir,
	}).map((dir) => path.join(dir, AGY_VENV_SUBDIR));

	const seen = new Set<string>();
	const candidates: string[] = [];
	for (const candidate of [sharedVenv, localVenv, ...siblingVenvs]) {
		const key = normalizeStoragePath(candidate, platform);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		candidates.push(candidate);
	}

	for (const candidate of candidates) {
		if (exists(venvPythonBinary(candidate, platform))) {
			return candidate;
		}
	}

	return sharedVenv;
}

/**
 * Проверяет существование файла или каталога из настройки / переменной `.env`
 * (с разворачиванием относительных путей от `projectRoot`).
 */
export function resolveConfiguredFileOrDir(
	rawPath: string | undefined,
	projectRoot: string | undefined,
	existsSync: (targetPath: string) => boolean = fssync.existsSync
): string | undefined {
	const trimmed = rawPath?.trim().replace(/^"(.*)"$/, '$1').trim();
	if (!trimmed) {
		return undefined;
	}
	if (trimmed.includes('${')) {
		return undefined;
	}
	const resolved = path.isAbsolute(trimmed)
		? trimmed
		: (projectRoot ? path.resolve(projectRoot, trimmed) : path.resolve(trimmed));
	return existsSync(resolved) ? resolved : undefined;
}
