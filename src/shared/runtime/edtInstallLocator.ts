/**
 * Чистый Node-локатор установленных версий 1C:EDT и 1C:EDT Start (0 импортов `vscode`).
 *
 * - 30-секундный TTL-кэш результатов `findEdtInstallations` / `findEdtInstallationsAsync`
 *   (обход при передаче override-опций `platform`/`env`/`home`, сброс через `resetEdtLocatorCache`);
 * - 0 `sync_fs` в `findEdtInstallationsAsync` и `defaultEdtBasePathsAsync`;
 * - синхронная совместимость `findEdtInstallations` для существующих вызывающих.
 *
 * @module runtime/edtInstallLocator
 */

import * as fsSync from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { envValue, subdirectoryNames, subdirectoryNamesAsync, uniquePaths } from './platformLocator';

export { envValue, subdirectoryNames, subdirectoryNamesAsync, uniquePaths };

/** Время жизни кэша поиска установок 1C:EDT, мс. */
export const EDT_LOCATOR_CACHE_TTL_MS = 30_000;

interface CacheSlot<T> {
	readonly value: T;
	readonly expiresAt: number;
}

const edtLookupCache = new Map<string, CacheSlot<EdtLookup>>();

/** Сбрасывает TTL-кэш поиска установок 1C:EDT (для модульных тестов и принудительного обновления). */
export function resetEdtLocatorCache(): void {
	edtLookupCache.clear();
}

/** Найденная установка EDT. */
export interface EdtInstallation {
	version: string;
	directory: string;
	cli: string;
	gui?: string;
}

/** Итог поиска установок EDT. */
export interface EdtLookup {
	installations: EdtInstallation[];
	bases: string[];
}

/** Окружение поиска (в тестах подставляется для изоляции от машины). */
export interface EdtSearchOptions {
	readonly platform?: NodeJS.Platform;
	readonly env?: NodeJS.ProcessEnv;
	readonly home?: string;
}

/** Установка из реестра 1C:EDT Start. */
export interface EdtRegisteredProduct {
	readonly location: string;
	readonly version?: string;
}

function cliFileName(platform: NodeJS.Platform): string {
	return platform === 'win32' ? '1cedtcli.exe' : '1cedtcli';
}

function guiFileName(platform: NodeJS.Platform): string {
	return platform === 'win32' ? '1cedt.exe' : '1cedt';
}

/** Каталог данных 1C:EDT Start (`products.json`, `preferences.json`, `installations`). */
export function edtStartDataDirectory(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	home: string = os.homedir()
): string {
	if (platform === 'win32') {
		const userProfile = envValue(env, 'USERPROFILE') ?? home;
		const localAppData = envValue(env, 'LOCALAPPDATA') ?? path.join(userProfile, 'AppData', 'Local');
		return path.join(localAppData, '1C', '1cedtstart');
	}
	if (platform === 'darwin') {
		return path.join(home, 'Library', 'Application Support', '1C', '1cedtstart');
	}
	return path.join(home, '.local', 'share', '1C', '1cedtstart');
}

/** Каталоги компонентов установщика 1С (`1C/1CE/components`). */
export function edtComponentRoots(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env
): string[] {
	if (platform === 'win32') {
		const programFiles = [envValue(env, 'ProgramW6432'), envValue(env, 'ProgramFiles') ?? 'C:\\Program Files'];
		return uniquePaths(
			programFiles.filter((dir): dir is string => dir !== undefined).map((dir) => path.join(dir, '1C', '1CE', 'components')),
			platform
		);
	}
	if (platform === 'darwin') {
		return ['/Applications/1C/1CE/components'];
	}
	return ['/opt/1C/1CE/components'];
}

/** Пути к реестрам `products.json` 1C:EDT Start. */
export function edtStartRegistries(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	home: string = os.homedir()
): string[] {
	const own = path.join(edtStartDataDirectory(platform, env, home), 'products.json');
	const programData = platform === 'win32' ? envValue(env, 'ProgramData') ?? envValue(env, 'ALLUSERSPROFILE') : undefined;
	return programData ? [own, path.join(programData, '1C', '1CE', '1cedtstart', 'products.json')] : [own];
}

/** Разбирает реестр установленных сред 1C:EDT Start (`products.json`). */
export function edtProductsFromRegistry(text: string): EdtRegisteredProduct[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return [];
	}
	const data = (parsed as { data?: unknown } | null)?.data;
	if (!Array.isArray(data)) {
		return [];
	}
	const out: EdtRegisteredProduct[] = [];
	for (const item of data as unknown[]) {
		const product = item as { location?: unknown; installedVersion?: { label?: unknown; name?: unknown } } | null;
		if (typeof product?.location !== 'string' || product.location.trim() === '') {
			continue;
		}
		const label = product.installedVersion?.label;
		const name = product.installedVersion?.name;
		const version =
			(typeof label === 'string' ? edtVersionFromDirectory(label) : undefined) ??
			(typeof name === 'string' ? edtVersionFromDirectory(name) : undefined);
		out.push({ location: product.location, ...(version ? { version } : {}) });
	}
	return out;
}

/** Читает каталог сред разработки (`productsRoot`) из `preferences.json`. */
export function productsRootFromPreferences(text: string, platform: NodeJS.Platform = process.platform): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return undefined;
	}
	const root = (parsed as { productsRoot?: unknown } | null)?.productsRoot;
	return typeof root === 'string' && root.trim() !== '' ? fileUrlToPath(root.trim(), platform) : undefined;
}

/** Преобразует URL `file://...` в путь целевой платформы. */
export function fileUrlToPath(url: string, platform: NodeJS.Platform): string {
	if (!url.startsWith('file:')) {
		return url;
	}
	const decoded = decodeURIComponent(url.replace(/^file:\/\/\/?/, ''));
	if (platform === 'win32') {
		return decoded.replace(/\//g, '\\');
	}
	return `/${decoded.replace(/^\/+/, '')}`;
}

function readTextSync(filePath: string): string | undefined {
	try {
		return fsSync.readFileSync(filePath, 'utf8');
	} catch {
		return undefined;
	}
}

async function readTextAsync(filePath: string): Promise<string | undefined> {
	try {
		return await fsp.readFile(filePath, 'utf8');
	} catch {
		return undefined;
	}
}

function buildDefaultEdtBasePaths(
	preferences: string | undefined,
	dataDirectory: string,
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv
): string[] {
	const productsRoot = preferences === undefined ? undefined : productsRootFromPreferences(preferences, platform);
	return uniquePaths(
		[
			...(productsRoot ? [productsRoot] : []),
			path.join(dataDirectory, 'installations'),
			...edtComponentRoots(platform, env),
		],
		platform
	);
}

/** Каталоги поиска установок EDT по умолчанию. */
export function defaultEdtBasePaths(options: EdtSearchOptions = {}): string[] {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const dataDirectory = edtStartDataDirectory(platform, env, options.home ?? os.homedir());
	const preferences = readTextSync(path.join(dataDirectory, 'preferences.json'));
	return buildDefaultEdtBasePaths(preferences, dataDirectory, platform, env);
}

/** Асинхронно возвращает каталоги поиска установок EDT по умолчанию (0 `sync_fs`). */
export async function defaultEdtBasePathsAsync(options: EdtSearchOptions = {}): Promise<string[]> {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const dataDirectory = edtStartDataDirectory(platform, env, options.home ?? os.homedir());
	const preferences = await readTextAsync(path.join(dataDirectory, 'preferences.json'));
	return buildDefaultEdtBasePaths(preferences, dataDirectory, platform, env);
}

/** Извлекает версию вида `YYYY.R` из имени каталога EDT. */
export function edtVersionFromDirectory(name: string): string | undefined {
	return name.match(/(\d{4})\.(\d+)/)?.slice(1, 3).join('.');
}

function versionFromPath(directory: string): string {
	return edtVersionFromDirectory(path.basename(directory)) ?? edtVersionFromDirectory(path.basename(path.dirname(directory))) ?? '';
}

/** Сравнивает версии EDT (положительное число, если `a` новее `b`). */
export function compareEdtVersions(a: string, b: string): number {
	const [aYear = 0, aRelease = 0] = a.split('.').map((part) => Number(part) || 0);
	const [bYear = 0, bRelease = 0] = b.split('.').map((part) => Number(part) || 0);
	return aYear !== bYear ? aYear - bYear : aRelease - bRelease;
}

function cliInDirectorySync(directory: string, platform: NodeJS.Platform): { cli: string; gui?: string } | undefined {
	for (const candidate of [directory, path.join(directory, '1cedt')]) {
		const cli = path.join(candidate, cliFileName(platform));
		if (!fsSync.existsSync(cli)) {
			continue;
		}
		const gui = path.join(candidate, guiFileName(platform));
		return { cli, gui: fsSync.existsSync(gui) ? gui : undefined };
	}
	return undefined;
}

async function fileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await fsp.access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function cliInDirectoryAsync(
	directory: string,
	platform: NodeJS.Platform
): Promise<{ cli: string; gui?: string } | undefined> {
	for (const candidate of [directory, path.join(directory, '1cedt')]) {
		const cli = path.join(candidate, cliFileName(platform));
		if (!(await fileExistsAsync(cli))) {
			continue;
		}
		const gui = path.join(candidate, guiFileName(platform));
		return { cli, gui: (await fileExistsAsync(gui)) ? gui : undefined };
	}
	return undefined;
}

function hasSearchOverrides(options: EdtSearchOptions): boolean {
	return options.platform !== undefined || options.env !== undefined || options.home !== undefined;
}

function cloneEdtLookup(lookup: EdtLookup): EdtLookup {
	return {
		installations: lookup.installations.map((item) => ({ ...item })),
		bases: [...lookup.bases],
	};
}

/**
 * Синхронно находит установленные версии 1C:EDT (кэш 30с без override-опций).
 */
export function findEdtInstallations(configuredPath = '', options: EdtSearchOptions = {}): EdtLookup {
	const configured = configuredPath.trim();
	const useCache = !hasSearchOverrides(options);
	const cacheKey = `${configured}|${process.platform}`;
	if (useCache) {
		const slot = edtLookupCache.get(cacheKey);
		if (slot && Date.now() < slot.expiresAt) {
			return cloneEdtLookup(slot.value);
		}
	}

	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const home = options.home ?? os.homedir();
	const bases = configured ? [configured] : defaultEdtBasePaths({ platform, env, home });
	const found = new Map<string, EdtInstallation>();
	const add = (installation: EdtInstallation): void => {
		const key = platform === 'win32' ? installation.cli.toLowerCase() : installation.cli;
		if (!found.has(key)) {
			found.set(key, installation);
		}
	};

	const registered = configured
		? []
		: edtStartRegistries(platform, env, home).flatMap((registry) => {
				const text = readTextSync(registry);
				return text === undefined ? [] : edtProductsFromRegistry(text);
			});
	for (const product of registered) {
		const directory = path.dirname(product.location);
		const own = cliInDirectorySync(directory, platform);
		if (own) {
			add({ version: product.version ?? versionFromPath(directory), directory: path.dirname(own.cli), ...own });
		}
	}

	for (const base of bases) {
		const own = cliInDirectorySync(base, platform);
		if (own) {
			add({ version: versionFromPath(path.dirname(own.cli)), directory: path.dirname(own.cli), ...own });
			continue;
		}
		for (const name of subdirectoryNames(base)) {
			const version = edtVersionFromDirectory(name);
			const installation = cliInDirectorySync(path.join(base, name), platform);
			if (version && installation) {
				add({ version, directory: path.dirname(installation.cli), ...installation });
			}
		}
	}

	const result: EdtLookup = {
		installations: [...found.values()].sort((a, b) => compareEdtVersions(b.version, a.version)),
		bases,
	};
	if (useCache) {
		edtLookupCache.set(cacheKey, { value: cloneEdtLookup(result), expiresAt: Date.now() + EDT_LOCATOR_CACHE_TTL_MS });
	}
	return result;
}

/**
 * Асинхронно находит установленные версии 1C:EDT (0 `sync_fs`, кэш 30с без override-опций).
 */
export async function findEdtInstallationsAsync(
	configuredPath = '',
	options: EdtSearchOptions = {}
): Promise<EdtLookup> {
	const configured = configuredPath.trim();
	const useCache = !hasSearchOverrides(options);
	const cacheKey = `${configured}|${process.platform}`;
	if (useCache) {
		const slot = edtLookupCache.get(cacheKey);
		if (slot && Date.now() < slot.expiresAt) {
			return cloneEdtLookup(slot.value);
		}
	}

	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const home = options.home ?? os.homedir();
	const bases = configured ? [configured] : await defaultEdtBasePathsAsync({ platform, env, home });
	const found = new Map<string, EdtInstallation>();
	const add = (installation: EdtInstallation): void => {
		const key = platform === 'win32' ? installation.cli.toLowerCase() : installation.cli;
		if (!found.has(key)) {
			found.set(key, installation);
		}
	};

	if (!configured) {
		const texts = await Promise.all(edtStartRegistries(platform, env, home).map((registry) => readTextAsync(registry)));
		const registered = texts.flatMap((text) => (text === undefined ? [] : edtProductsFromRegistry(text)));
		const resolvedProducts = await Promise.all(
			registered.map(async (product) => {
				const directory = path.dirname(product.location);
				return { product, directory, own: await cliInDirectoryAsync(directory, platform) };
			})
		);
		for (const { product, directory, own } of resolvedProducts) {
			if (own) {
				add({ version: product.version ?? versionFromPath(directory), directory: path.dirname(own.cli), ...own });
			}
		}
	}

	for (const base of bases) {
		const own = await cliInDirectoryAsync(base, platform);
		if (own) {
			add({ version: versionFromPath(path.dirname(own.cli)), directory: path.dirname(own.cli), ...own });
			continue;
		}
		const names = await subdirectoryNamesAsync(base);
		const scanned = await Promise.all(
			names.map(async (name) => {
				const version = edtVersionFromDirectory(name);
				if (!version) {
					return undefined;
				}
				const installation = await cliInDirectoryAsync(path.join(base, name), platform);
				return installation ? { version, installation } : undefined;
			})
		);
		for (const entry of scanned) {
			if (entry) {
				add({
					version: entry.version,
					directory: path.dirname(entry.installation.cli),
					...entry.installation,
				});
			}
		}
	}

	const result: EdtLookup = {
		installations: [...found.values()].sort((a, b) => compareEdtVersions(b.version, a.version)),
		bases,
	};
	if (useCache) {
		edtLookupCache.set(cacheKey, { value: cloneEdtLookup(result), expiresAt: Date.now() + EDT_LOCATOR_CACHE_TTL_MS });
	}
	return result;
}

/** Выбирает установку по префиксу версии или старшую из найденных. */
export function pickEdtInstallation(
	installations: readonly EdtInstallation[],
	requestedVersion?: string
): EdtInstallation | undefined {
	const requested = requestedVersion?.trim();
	if (!requested) {
		return installations[0];
	}
	return installations.find(
		(installation) => installation.version === requested || installation.version.startsWith(`${requested}.`)
	);
}

/** Строка списка выбора версии EDT для QuickPick. */
export type EdtVersionPickRow =
	| { readonly kind: 'separator'; readonly label: string }
	| { readonly kind: 'installation'; readonly installation: EdtInstallation };

/** Строит строки QuickPick с выделенной версией проекта сверху. */
export function edtVersionPickRows(
	installations: readonly EdtInstallation[],
	currentVersion: string
): EdtVersionPickRow[] {
	const found = installations.map((installation): EdtVersionPickRow => ({ kind: 'installation', installation }));
	const requested = currentVersion.trim();
	if (requested === '') {
		return found;
	}
	const project = installations.find(
		(installation) => installation.version === requested || installation.version.startsWith(`${requested}.`)
	);
	if (project === undefined) {
		return found;
	}
	return [
		{ kind: 'separator', label: 'Версия проекта' },
		{ kind: 'installation', installation: project },
		{ kind: 'separator', label: 'Найденные' },
		...found,
	];
}
