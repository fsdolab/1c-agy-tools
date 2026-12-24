/**
 * Чистый Node-локатор платформы 1С:Предприятие и списка информационных баз (`ibases.v8i`, `1cestart.cfg`).
 * (0 импортов `vscode`).
 *
 * Содержит:
 * - поиск установленных версий и бинарей платформы (`1cv8`, `1cv8c`, `ibcmd`, `ibsrv`, `rac`, `ras`);
 * - 30-секундный TTL-кэш сканирования каталогов и `1cestart.cfg` (с обходом при override-опциях и сбросом `resetPlatformLocatorCache`);
 * - чтение и разбор `ibases.v8i` / `1cestart.cfg` (UTF-8 BOM, UTF-16LE BOM, Windows-1251);
 * - Scheme B чтение `Runtime-Version` из `DT-INF/PROJECT.PMF` (корень и `cfg/*`).
 *
 * @module runtime/platformLocator
 */

import * as fsSync from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { quoteFileIbConnection } from './conventions';
import { scanUtf8 } from './processExecutor';

/** Время жизни кэша сканирования каталогов установки платформы, мс. */
export const PLATFORM_LOCATOR_CACHE_TTL_MS = 30_000;

interface CacheSlot<T> {
	readonly value: T;
	readonly expiresAt: number;
}

let cachedDefaultRoots: CacheSlot<string[]> | undefined;
let cachedCestartDefaultVersion: CacheSlot<string | undefined> | undefined;
const cachedDirBinaries = new Map<string, CacheSlot<Map<string, string>>>();
const cachedDirVersions = new Map<string, CacheSlot<string[]>>();

/** Сбрасывает все TTL-кэши локатора платформы (для модульных тестов и принудительного пересканирования). */
export function resetPlatformLocatorCache(): void {
	cachedDefaultRoots = undefined;
	cachedCestartDefaultVersion = undefined;
	cachedDirBinaries.clear();
	cachedDirVersions.clear();
}

function getFresh<T>(slot: CacheSlot<T> | undefined, now = Date.now()): { hit: true; value: T } | { hit: false } {
	if (slot !== undefined && now < slot.expiresAt) {
		return { hit: true, value: slot.value };
	}
	return { hit: false };
}

// ---------------------------------------------------------------------------
// Shared filesystem & path helpers (replaces installPaths.ts)
// ---------------------------------------------------------------------------

/**
 * Синхронно возвращает имена подкаталогов (включая симлинки и junction на каталоги).
 */
export function subdirectoryNames(directory: string): string[] {
	let entries: fsSync.Dirent[];
	try {
		entries = fsSync.readdirSync(directory, { withFileTypes: true });
	} catch {
		return [];
	}
	return entries
		.filter((entry) => {
			if (entry.isDirectory()) {
				return true;
			}
			if (!entry.isSymbolicLink()) {
				return false;
			}
			try {
				return fsSync.statSync(path.join(directory, entry.name)).isDirectory();
			} catch {
				return false;
			}
		})
		.map((entry) => entry.name);
}

/**
 * Асинхронно возвращает имена подкаталогов, включая симлинки и junction (0 `sync_fs`).
 */
export async function subdirectoryNamesAsync(directory: string): Promise<string[]> {
	let entries: fsSync.Dirent[];
	try {
		entries = await fsp.readdir(directory, { withFileTypes: true });
	} catch {
		return [];
	}
	const out: string[] = [];
	for (const entry of entries) {
		if (entry.isDirectory()) {
			out.push(entry.name);
			continue;
		}
		if (!entry.isSymbolicLink()) {
			continue;
		}
		try {
			if ((await fsp.stat(path.join(directory, entry.name))).isDirectory()) {
				out.push(entry.name);
			}
		} catch {
			// битая ссылка пропускается
		}
	}
	return out;
}

/**
 * Значение переменной окружения без учёта регистра имени.
 */
export function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
	const wanted = name.toLowerCase();
	const key = Object.keys(env).find((item) => item.toLowerCase() === wanted);
	const value = key === undefined ? undefined : env[key]?.trim();
	return value ? value : undefined;
}

/**
 * Убирает дубликаты путей с учётом правил ОС (на Windows — без учёта регистра и вида слэша).
 */
export function uniquePaths(paths: readonly string[], platform: NodeJS.Platform): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of paths) {
		const trimmed = item.trim().replace(/(.)[\\/]+$/, '$1');
		const key = platform === 'win32' ? trimmed.replace(/\//g, '\\').toLowerCase() : trimmed;
		if (trimmed && !seen.has(key)) {
			seen.add(key);
			out.push(trimmed);
		}
	}
	return out;
}

// ---------------------------------------------------------------------------
// Infobase list (ibases.v8i & 1cestart.cfg)
// ---------------------------------------------------------------------------

/** Запись списка информационных баз платформы. */
export interface InfobaseEntry {
	readonly name: string;
	readonly connect: string;
	readonly folder: string;
	readonly orderInList: number;
	readonly orderInTree: number;
	readonly id?: string;
	readonly version?: string;
}

/** Запись списка баз с указанием файла-источника и признаком «только чтение». */
export interface InfobaseEntryWithOrigin extends InfobaseEntry {
	readonly sourceFile: string;
	readonly readOnly: boolean;
}

/** Разобранный адрес серверной информационной базы из `Connect`. */
export interface InfobaseServerAddress {
	readonly host: string;
	readonly port?: number;
	readonly ref: string;
}

function decodePlatformBuffer(raw: Buffer): string {
	if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
		return raw.subarray(2).toString('utf16le');
	}
	if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
		return raw.subarray(3).toString('utf8');
	}
	if (scanUtf8(raw) === 'invalid') {
		return new TextDecoder('windows-1251').decode(raw);
	}
	return raw.toString('utf8');
}

/**
 * Разбирает содержимое `ibases.v8i` (снимает возможный UTF-8 BOM).
 */
export function parseInfobaseList(text: string): InfobaseEntry[] {
	const out: InfobaseEntry[] = [];
	let name: string | undefined;
	let connect = '';
	let folder = '/';
	let orderInList = 0;
	let orderInTree = 0;
	let id = '';
	let version = '';

	const flush = (): void => {
		if (name && connect) {
			out.push({
				name,
				connect,
				folder,
				orderInList,
				orderInTree,
				...(id ? { id } : {}),
				...(version ? { version } : {}),
			});
		}
	};

	for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
		const line = raw.trim();
		if (line.startsWith('[') && line.endsWith(']')) {
			flush();
			name = line.slice(1, -1);
			connect = '';
			folder = '/';
			orderInList = 0;
			orderInTree = 0;
			id = '';
			version = '';
			continue;
		}
		const eq = line.indexOf('=');
		if (eq < 0 || !name) {
			continue;
		}
		const key = line.slice(0, eq).trim().toLowerCase();
		const value = line.slice(eq + 1).trim();
		if (key === 'connect') {
			connect = value;
		} else if (key === 'folder') {
			folder = normalizeFolder(value);
		} else if (key === 'orderinlist') {
			orderInList = parseOrder(value);
		} else if (key === 'orderintree') {
			orderInTree = parseOrder(value);
		} else if (key === 'id') {
			id = value;
		} else if (key === 'version') {
			version = value;
		}
	}
	flush();
	return out;
}

/** Нормализует папку списка `ibases.v8i` к каноническому виду `/...`. */
export function normalizeFolder(value: string): string {
	const trimmed = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
	if (trimmed === '' || trimmed === '/') {
		return '/';
	}
	return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function parseOrder(value: string): number {
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) ? parsed : 0;
}

/** Строка подключения формата `/F...` или `/S...` из `Connect=...` файла `ibases.v8i`. */
export function infobaseConnectionString(connect: string): string | undefined {
	const file = /File\s*=\s*"([^"]*)"/i.exec(connect);
	if (file) {
		return file[1] ? quoteFileIbConnection(`/F${file[1]}`) : undefined;
	}
	const server = /Srvr\s*=\s*"([^"]*)"/i.exec(connect);
	const ref = /Ref\s*=\s*"([^"]*)"/i.exec(connect);
	if (server && ref && server[1] && ref[1]) {
		return `/S${server[1]}\\${ref[1]}`;
	}
	return undefined;
}

/** Каталог данных стартера 1С (`1CEStart` / `.1C/1cestart`). */
export function startupDirectory(
	platform: NodeJS.Platform = process.platform,
	home = os.homedir(),
	env: NodeJS.ProcessEnv = process.env
): string {
	if (platform === 'win32') {
		const appData = env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
		return path.join(appData, '1C', '1CEStart');
	}
	return path.join(home, '.1C', '1cestart');
}

/** Синхронно читает текст файла платформы (`ibases.v8i` / `1cestart.cfg`: UTF-16LE BOM, UTF-8 BOM, UTF-8, CP1251). */
export function readPlatformText(filePath: string): string | undefined {
	try {
		return decodePlatformBuffer(fsSync.readFileSync(filePath));
	} catch {
		return undefined;
	}
}

/** Асинхронно читает текст файла платформы (0 `sync_fs`). */
export async function readPlatformTextAsync(filePath: string): Promise<string | undefined> {
	try {
		return decodePlatformBuffer(await fsp.readFile(filePath));
	} catch {
		return undefined;
	}
}

/** Извлекает значения повторяющегося параметра `1cestart.cfg`. */
export function cestartConfigValues(text: string, key: string): string[] {
	const wanted = key.toLowerCase();
	const out: string[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		const eq = line.indexOf('=');
		if (eq > 0 && line.slice(0, eq).trim().toLowerCase() === wanted) {
			const value = line.slice(eq + 1).trim();
			if (value) {
				out.push(value);
			}
		}
	}
	return out;
}

/** Извлекает пути `CommonInfoBases` из текста `1cestart.cfg`. */
export function commonListPaths(text: string): string[] {
	return cestartConfigValues(text, 'CommonInfoBases').flatMap((value) =>
		value.split(';').map((part) => part.trim()).filter(Boolean)
	);
}

/** Путь к личному списку информационных баз (`ibases.v8i`). */
export function personalInfobaseListPath(directory = startupDirectory()): string {
	return path.join(directory, 'ibases.v8i');
}

/** Синхронно возвращает абсолютные пути к общим спискам баз (`CommonInfoBases`). */
export function commonInfobaseListPaths(directory = startupDirectory()): string[] {
	const config = readPlatformText(path.join(directory, '1cestart.cfg'));
	if (!config) {
		return [];
	}
	return commonListPaths(config).map((file) => path.resolve(directory, file));
}

/** Асинхронно возвращает абсолютные пути к общим спискам баз (0 `sync_fs`). */
export async function commonInfobaseListPathsAsync(directory = startupDirectory()): Promise<string[]> {
	const config = await readPlatformTextAsync(path.join(directory, '1cestart.cfg'));
	if (!config) {
		return [];
	}
	return commonListPaths(config).map((file) => path.resolve(directory, file));
}

function collectInfobasesFromTexts(
	sources: ReadonlyArray<{ file: string; readOnly: boolean; text: string | undefined }>
): InfobaseEntryWithOrigin[] {
	const seen = new Set<string>();
	const out: InfobaseEntryWithOrigin[] = [];
	for (const source of sources) {
		if (!source.text) {
			continue;
		}
		for (const entry of parseInfobaseList(source.text)) {
			const key = `${entry.name}|${entry.connect}`;
			if (!seen.has(key)) {
				seen.add(key);
				out.push({
					...entry,
					sourceFile: source.file,
					readOnly: source.readOnly,
				});
			}
		}
	}
	return out;
}

/** Синхронно читает все базы пользователя (личный список + общие списки). */
export function readInfobases(directory = startupDirectory()): InfobaseEntry[] {
	return readInfobasesWithOrigin(directory).map(({ sourceFile: _sourceFile, readOnly: _readOnly, ...entry }) => entry);
}

/** Асинхронно читает все базы пользователя (0 `sync_fs`). */
export async function readInfobasesAsync(directory = startupDirectory()): Promise<InfobaseEntry[]> {
	const entries = await readInfobasesWithOriginAsync(directory);
	return entries.map(({ sourceFile: _sourceFile, readOnly: _readOnly, ...entry }) => entry);
}

/** Синхронно читает все базы пользователя с файлом-источником и флагом `readOnly`. */
export function readInfobasesWithOrigin(directory = startupDirectory()): InfobaseEntryWithOrigin[] {
	const sources = [
		{ file: personalInfobaseListPath(directory), readOnly: false },
		...commonInfobaseListPaths(directory).map((file) => ({ file, readOnly: true })),
	];
	return collectInfobasesFromTexts(sources.map((s) => ({ ...s, text: readPlatformText(s.file) })));
}

/** Асинхронно читает все базы пользователя с файлом-источником и флагом `readOnly` (0 `sync_fs`). */
export async function readInfobasesWithOriginAsync(directory = startupDirectory()): Promise<InfobaseEntryWithOrigin[]> {
	const common = await commonInfobaseListPathsAsync(directory);
	const sources = [
		{ file: personalInfobaseListPath(directory), readOnly: false },
		...common.map((file) => ({ file, readOnly: true })),
	];
	const texts = await Promise.all(sources.map((s) => readPlatformTextAsync(s.file)));
	return collectInfobasesFromTexts(sources.map((s, idx) => ({ ...s, text: texts[idx] })));
}

/** Извлекает хост, порт и имя базы `Ref` из строки подключения `Connect`. */
export function parseServerConnectAddress(connect: string): InfobaseServerAddress | undefined {
	const serverMatch = /Srvr\s*=\s*"([^"]*)"/i.exec(connect);
	const refMatch = /Ref\s*=\s*"([^"]*)"/i.exec(connect);
	if (!serverMatch?.[1] || !refMatch?.[1]) {
		return undefined;
	}
	const rawServer = serverMatch[1].trim();
	const ref = refMatch[1].trim();
	if (!rawServer || !ref) {
		return undefined;
	}
	const ipv6Match = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(rawServer);
	if (ipv6Match) {
		const port = ipv6Match[2] ? Number.parseInt(ipv6Match[2], 10) : undefined;
		return {
			host: ipv6Match[1],
			...(port !== undefined && port >= 1 && port <= 65535 ? { port } : {}),
			ref,
		};
	}
	const hostPortMatch = /^([^:]+?)(?::(\d{1,5}))?$/.exec(rawServer);
	if (!hostPortMatch) {
		return { host: rawServer, ref };
	}
	const host = hostPortMatch[1].trim();
	if (!host) {
		return undefined;
	}
	const port = hostPortMatch[2] ? Number.parseInt(hostPortMatch[2], 10) : undefined;
	return {
		host,
		...(port !== undefined && port >= 1 && port <= 65535 ? { port } : {}),
		ref,
	};
}

// ---------------------------------------------------------------------------
// Platform binaries & versions
// ---------------------------------------------------------------------------

/** Инструмент платформы, который ищем. */
export type PlatformTool = 'ibsrv' | 'ibcmd' | 'rac' | 'ras' | '1cv8' | '1cv8c';

/** Настройка `platform.path` в сообщениях. */
export const PLATFORM_PATH_SETTING_TITLE = '«Каталог установки платформы 1С»';

const INSTALLATION_MARKERS: readonly PlatformTool[] = ['1cv8', '1cv8c', 'ibcmd', 'ibsrv', 'rac', 'ras'];
const VERSION_DIR_RE = /^\d+\.\d+\.\d+\.\d+$/;

export function is1cVersionDir(name: string): boolean {
	return VERSION_DIR_RE.test(name);
}

export function compare1cVersions(a: string, b: string): number {
	const pa = a.split('.').map(Number);
	const pb = b.split('.').map(Number);
	const len = Math.max(pa.length, pb.length);
	for (let i = 0; i < len; i++) {
		const da = pa[i] ?? 0;
		const db = pb[i] ?? 0;
		if (da !== db) {
			return da < db ? -1 : 1;
		}
	}
	return 0;
}

export function platformBinaryFileName(tool: PlatformTool, platform: NodeJS.Platform): string {
	return platform === 'win32' ? `${tool}.exe` : tool;
}

export function pickPlatformVersion(versions: string[], requested?: string): string | undefined {
	const valid = versions.filter(is1cVersionDir);
	if (valid.length === 0) {
		return undefined;
	}
	const sortedDesc = [...valid].sort((a, b) => compare1cVersions(b, a));
	if (requested && requested.trim()) {
		const target = requested.trim();
		if (sortedDesc.includes(target)) {
			return target;
		}
		const prefix = target.endsWith('.') ? target : `${target}.`;
		return sortedDesc.find((v) => v.startsWith(prefix));
	}
	return sortedDesc[0];
}

export function expandEnvPlaceholders(dir: string): string {
	return dir.replace(/\$\{env:([^}]+)\}/g, (_match, name: string) => process.env[name] ?? '');
}

export function resolvePlatformVersion(baseDir: string, requested?: string): string | undefined {
	return pickPlatformVersion(subdirectoryNames(expandEnvPlaceholders(baseDir)), requested);
}

export async function resolvePlatformVersionAsync(baseDir: string, requested?: string): Promise<string | undefined> {
	return pickPlatformVersion(await subdirectoryNamesAsync(expandEnvPlaceholders(baseDir)), requested);
}

export function platformArchDir(arch: string): string {
	if (arch === 'arm64') {
		return 'arm64';
	}
	if (arch === 'ia32' || arch === 'x86') {
		return 'i386';
	}
	return 'x86_64';
}

export function defaultPlatformBasePaths(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
	env: NodeJS.ProcessEnv = process.env
): string[] {
	if (platform === 'win32') {
		const programFiles = envValue(env, 'ProgramFiles') ?? 'C:\\Program Files';
		const programFilesX86 = envValue(env, 'ProgramFiles(x86)');
		const userProfile = envValue(env, 'USERPROFILE');
		const localAppData =
			envValue(env, 'LOCALAPPDATA') ?? (userProfile ? path.join(userProfile, 'AppData', 'Local') : undefined);
		const candidates = [path.join(programFiles, '1cv8')];
		if (programFilesX86) {
			candidates.push(path.join(programFilesX86, '1cv8'));
		}
		if (localAppData) {
			candidates.push(path.join(localAppData, 'Programs', '1cv8_x64'), path.join(localAppData, 'Programs', '1cv8'));
		}
		return uniquePaths(candidates, platform);
	}
	const archDir = platformArchDir(arch);
	return [
		...new Set([
			`/opt/1cv8/${archDir}`,
			'/opt/1cv8/x86_64',
			`/opt/1C/v8.3/${archDir}`,
			'/opt/1C/v8.3/x86_64',
		]),
	];
}

export function cestartConfigFiles(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	home: string = os.homedir()
): string[] {
	const own = path.join(startupDirectory(platform, home, env), '1cestart.cfg');
	if (platform !== 'win32') {
		return [own];
	}
	const allUsers = envValue(env, 'ALLUSERSPROFILE') ?? envValue(env, 'ProgramData');
	return allUsers ? [path.join(allUsers, '1C', '1CEStart', '1cestart.cfg'), own] : [own];
}

/** Откуда брать каталоги установки платформы. */
export interface PlatformRootsOptions {
	readonly configured?: string;
	readonly platform?: NodeJS.Platform;
	readonly arch?: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly home?: string;
}

function hasRootsOverride(options: PlatformRootsOptions): boolean {
	return (
		Boolean(options.configured?.trim()) ||
		options.platform !== undefined ||
		options.arch !== undefined ||
		options.env !== undefined ||
		options.home !== undefined
	);
}

/**
 * Каталоги установки платформы по порядку проверки (кэш 30с без override-опций).
 */
export function platformInstallRoots(options: PlatformRootsOptions = {}): string[] {
	const configured = options.configured?.trim();
	if (configured) {
		return [configured];
	}
	const useCache = !hasRootsOverride(options);
	if (useCache) {
		const hit = getFresh(cachedDefaultRoots);
		if (hit.hit) {
			return [...hit.value];
		}
	}
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const fromStarter = cestartConfigFiles(platform, env, options.home ?? os.homedir()).flatMap((file) => {
		const text = readPlatformText(file);
		return text === undefined ? [] : cestartConfigValues(text, 'InstalledLocation');
	});
	const result = uniquePaths(
		[...fromStarter, ...defaultPlatformBasePaths(platform, options.arch ?? process.arch, env)],
		platform
	);
	if (useCache) {
		cachedDefaultRoots = { value: [...result], expiresAt: Date.now() + PLATFORM_LOCATOR_CACHE_TTL_MS };
	}
	return result;
}

/**
 * Асинхронно возвращает каталоги установки платформы (0 `sync_fs`, кэш 30с без override-опций).
 */
export async function platformInstallRootsAsync(options: PlatformRootsOptions = {}): Promise<string[]> {
	const configured = options.configured?.trim();
	if (configured) {
		return [configured];
	}
	const useCache = !hasRootsOverride(options);
	if (useCache) {
		const hit = getFresh(cachedDefaultRoots);
		if (hit.hit) {
			return [...hit.value];
		}
	}
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const files = cestartConfigFiles(platform, env, options.home ?? os.homedir());
	const texts = await Promise.all(files.map((file) => readPlatformTextAsync(file)));
	const fromStarter = texts.flatMap((text) => (text === undefined ? [] : cestartConfigValues(text, 'InstalledLocation')));
	const result = uniquePaths(
		[...fromStarter, ...defaultPlatformBasePaths(platform, options.arch ?? process.arch, env)],
		platform
	);
	if (useCache) {
		cachedDefaultRoots = { value: [...result], expiresAt: Date.now() + PLATFORM_LOCATOR_CACHE_TTL_MS };
	}
	return result;
}

function binaryInDirSync(dir: string, fileName: string): string | undefined {
	const withBin = path.join(dir, 'bin', fileName);
	if (fsSync.existsSync(withBin)) {
		return withBin;
	}
	const direct = path.join(dir, fileName);
	if (fsSync.existsSync(direct)) {
		return direct;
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

async function binaryInDirAsync(dir: string, fileName: string): Promise<string | undefined> {
	const withBin = path.join(dir, 'bin', fileName);
	if (await fileExistsAsync(withBin)) {
		return withBin;
	}
	const direct = path.join(dir, fileName);
	if (await fileExistsAsync(direct)) {
		return direct;
	}
	return undefined;
}

function versionBinariesSync(baseDir: string, fileName: string, bypassCache: boolean): Map<string, string> {
	const cacheKey = `${path.resolve(baseDir)}|${fileName}`;
	if (!bypassCache) {
		const hit = getFresh(cachedDirBinaries.get(cacheKey));
		if (hit.hit) {
			return hit.value;
		}
	}
	const byVersion = new Map<string, string>();
	for (const name of subdirectoryNames(baseDir).filter(is1cVersionDir)) {
		const found = binaryInDirSync(path.join(baseDir, name), fileName);
		if (found) {
			byVersion.set(name, found);
		}
	}
	if (!bypassCache) {
		cachedDirBinaries.set(cacheKey, { value: byVersion, expiresAt: Date.now() + PLATFORM_LOCATOR_CACHE_TTL_MS });
	}
	return byVersion;
}

async function versionBinariesAsync(
	baseDir: string,
	fileName: string,
	bypassCache: boolean
): Promise<Map<string, string>> {
	const cacheKey = `${path.resolve(baseDir)}|${fileName}`;
	if (!bypassCache) {
		const hit = getFresh(cachedDirBinaries.get(cacheKey));
		if (hit.hit) {
			return hit.value;
		}
	}
	const names = (await subdirectoryNamesAsync(baseDir)).filter(is1cVersionDir);
	const foundList = await Promise.all(
		names.map(async (name) => ({ name, found: await binaryInDirAsync(path.join(baseDir, name), fileName) }))
	);
	const byVersion = new Map<string, string>();
	for (const item of foundList) {
		if (item.found) {
			byVersion.set(item.name, item.found);
		}
	}
	if (!bypassCache) {
		cachedDirBinaries.set(cacheKey, { value: byVersion, expiresAt: Date.now() + PLATFORM_LOCATOR_CACHE_TTL_MS });
	}
	return byVersion;
}

export function listPlatformVersions(
	baseDir: string,
	tool: PlatformTool,
	platform: NodeJS.Platform = process.platform
): string[] {
	const bypassCache = platform !== process.platform;
	return [...versionBinariesSync(baseDir, platformBinaryFileName(tool, platform), bypassCache).keys()].sort((a, b) =>
		compare1cVersions(b, a)
	);
}

export async function listPlatformVersionsAsync(
	baseDir: string,
	tool: PlatformTool,
	platform: NodeJS.Platform = process.platform
): Promise<string[]> {
	const bypassCache = platform !== process.platform;
	const map = await versionBinariesAsync(baseDir, platformBinaryFileName(tool, platform), bypassCache);
	return [...map.keys()].sort((a, b) => compare1cVersions(b, a));
}

export function listPlatformVersionsInRoots(
	roots: readonly string[],
	tool: PlatformTool,
	platform: NodeJS.Platform = process.platform
): string[] {
	const versions = new Set(roots.flatMap((root) => listPlatformVersions(root, tool, platform)));
	return [...versions].sort((a, b) => compare1cVersions(b, a));
}

export async function listPlatformVersionsInRootsAsync(
	roots: readonly string[],
	tool: PlatformTool,
	platform: NodeJS.Platform = process.platform
): Promise<string[]> {
	const lists = await Promise.all(roots.map((root) => listPlatformVersionsAsync(root, tool, platform)));
	return [...new Set(lists.flat())].sort((a, b) => compare1cVersions(b, a));
}

/** Опции поиска бинаря платформы. */
export interface ResolvePlatformBinaryOptions {
	requestedVersion?: string;
	platform?: NodeJS.Platform;
}

export function resolvePlatformBinaryInRoots(
	roots: readonly string[],
	tool: PlatformTool,
	options: ResolvePlatformBinaryOptions = {}
): string | undefined {
	const platform = options.platform ?? process.platform;
	const bypassCache = options.platform !== undefined;
	const fileName = platformBinaryFileName(tool, platform);
	const byVersion = new Map<string, string>();
	for (const root of roots) {
		for (const [version, binary] of versionBinariesSync(root, fileName, bypassCache)) {
			if (!byVersion.has(version)) {
				byVersion.set(version, binary);
			}
		}
	}
	const version = pickPlatformVersion([...byVersion.keys()], options.requestedVersion);
	if (version) {
		return byVersion.get(version);
	}
	for (const root of roots) {
		const direct = binaryInDirSync(root, fileName);
		if (direct) {
			return direct;
		}
	}
	return undefined;
}

export async function resolvePlatformBinaryInRootsAsync(
	roots: readonly string[],
	tool: PlatformTool,
	options: ResolvePlatformBinaryOptions = {}
): Promise<string | undefined> {
	const platform = options.platform ?? process.platform;
	const bypassCache = options.platform !== undefined;
	const fileName = platformBinaryFileName(tool, platform);
	const maps = await Promise.all(roots.map((root) => versionBinariesAsync(root, fileName, bypassCache)));
	const byVersion = new Map<string, string>();
	for (const map of maps) {
		for (const [version, binary] of map) {
			if (!byVersion.has(version)) {
				byVersion.set(version, binary);
			}
		}
	}
	const version = pickPlatformVersion([...byVersion.keys()], options.requestedVersion);
	if (version) {
		return byVersion.get(version);
	}
	for (const root of roots) {
		const direct = await binaryInDirAsync(root, fileName);
		if (direct) {
			return direct;
		}
	}
	return undefined;
}

/** Выбранная версия и каталог установки, в котором она лежит. */
export interface PlatformVersionLocation {
	readonly root: string;
	readonly version: string;
}

function listDirVersionsCached(root: string): string[] {
	const key = path.resolve(root);
	const hit = getFresh(cachedDirVersions.get(key));
	if (hit.hit) {
		return hit.value;
	}
	const versions = subdirectoryNames(root).filter(is1cVersionDir);
	cachedDirVersions.set(key, { value: versions, expiresAt: Date.now() + PLATFORM_LOCATOR_CACHE_TTL_MS });
	return versions;
}

async function listDirVersionsCachedAsync(root: string): Promise<string[]> {
	const key = path.resolve(root);
	const hit = getFresh(cachedDirVersions.get(key));
	if (hit.hit) {
		return hit.value;
	}
	const versions = (await subdirectoryNamesAsync(root)).filter(is1cVersionDir);
	cachedDirVersions.set(key, { value: versions, expiresAt: Date.now() + PLATFORM_LOCATOR_CACHE_TTL_MS });
	return versions;
}

export function resolvePlatformVersionInRoots(
	roots: readonly string[],
	requested?: string
): PlatformVersionLocation | undefined {
	const rootByVersion = new Map<string, string>();
	for (const root of roots) {
		for (const name of listDirVersionsCached(root)) {
			if (!rootByVersion.has(name)) {
				rootByVersion.set(name, root);
			}
		}
	}
	const version = pickPlatformVersion([...rootByVersion.keys()], requested);
	const root = version === undefined ? undefined : rootByVersion.get(version);
	return version === undefined || root === undefined ? undefined : { root, version };
}

export async function resolvePlatformVersionInRootsAsync(
	roots: readonly string[],
	requested?: string
): Promise<PlatformVersionLocation | undefined> {
	const lists = await Promise.all(roots.map((root) => listDirVersionsCachedAsync(root)));
	const rootByVersion = new Map<string, string>();
	for (let i = 0; i < roots.length; i++) {
		for (const name of lists[i]) {
			if (!rootByVersion.has(name)) {
				rootByVersion.set(name, roots[i]);
			}
		}
	}
	const version = pickPlatformVersion([...rootByVersion.keys()], requested);
	const root = version === undefined ? undefined : rootByVersion.get(version);
	return version === undefined || root === undefined ? undefined : { root, version };
}

/** Найденная установка платформы для сводки. */
export interface PlatformInstallation {
	readonly root: string;
	readonly versions: string[];
}

export function describePlatformInstallations(
	roots: readonly string[],
	platform: NodeJS.Platform = process.platform
): PlatformInstallation[] {
	const out: PlatformInstallation[] = [];
	for (const root of roots) {
		const versions = new Set(INSTALLATION_MARKERS.flatMap((tool) => listPlatformVersions(root, tool, platform)));
		if (versions.size > 0) {
			out.push({ root, versions: [...versions].sort((a, b) => compare1cVersions(b, a)) });
		} else if (INSTALLATION_MARKERS.some((tool) => binaryInDirSync(root, platformBinaryFileName(tool, platform)))) {
			out.push({ root, versions: [] });
		}
	}
	return out;
}

export async function describePlatformInstallationsAsync(
	roots: readonly string[],
	platform: NodeJS.Platform = process.platform
): Promise<PlatformInstallation[]> {
	const out: PlatformInstallation[] = [];
	for (const root of roots) {
		const versionLists = await Promise.all(
			INSTALLATION_MARKERS.map((tool) => listPlatformVersionsAsync(root, tool, platform))
		);
		const versions = new Set(versionLists.flat());
		if (versions.size > 0) {
			out.push({ root, versions: [...versions].sort((a, b) => compare1cVersions(b, a)) });
			continue;
		}
		const directChecks = await Promise.all(
			INSTALLATION_MARKERS.map((tool) => binaryInDirAsync(root, platformBinaryFileName(tool, platform)))
		);
		if (directChecks.some(Boolean)) {
			out.push({ root, versions: [] });
		}
	}
	return out;
}

export function resolvePlatformBinary(
	baseDir: string,
	tool: PlatformTool,
	options: ResolvePlatformBinaryOptions = {}
): string | undefined {
	return resolvePlatformBinaryInRoots([baseDir], tool, options);
}

export async function resolvePlatformBinaryAsync(
	baseDir: string,
	tool: PlatformTool,
	options: ResolvePlatformBinaryOptions = {}
): Promise<string | undefined> {
	return resolvePlatformBinaryInRootsAsync([baseDir], tool, options);
}

/** Входные данные для детерминированного выбора версии платформы 1С. */
export interface EffectivePlatformVersionInput {
	readonly ibLaunchVersion?: string;
	readonly v8iVersion?: string;
	readonly settingVersion?: string;
	readonly projectPmfVersion?: string;
	readonly cestartDefaultVersion?: string;
}

/**
 * Эффективная версия платформы по строгому приоритету:
 * `ibLaunchVersion` → `v8iVersion` → `settingVersion` → `projectPmfVersion` → `cestartDefaultVersion`.
 */
export function resolveEffectivePlatformVersion(input: EffectivePlatformVersionInput): string | undefined {
	const candidates = [
		input.ibLaunchVersion,
		input.v8iVersion,
		input.settingVersion,
		input.projectPmfVersion,
		input.cestartDefaultVersion,
	];
	for (const candidate of candidates) {
		const trimmed = candidate?.trim();
		if (trimmed) {
			return trimmed;
		}
	}
	return undefined;
}

function extractDefaultVersionFromCfg(texts: readonly (string | undefined)[]): string | undefined {
	for (const text of [...texts].reverse()) {
		if (!text) {
			continue;
		}
		const values = cestartConfigValues(text, 'DefaultVersion');
		const picked = values.find((v) => v.trim().length > 0)?.trim();
		if (picked) {
			return picked;
		}
	}
	return undefined;
}

/**
 * Извлекает `DefaultVersion=` из файлов `1cestart.cfg` (кэш 30с без override-аргументов).
 */
export function readCestartDefaultVersion(
	platform?: NodeJS.Platform,
	env?: NodeJS.ProcessEnv,
	home?: string
): string | undefined {
	const useCache = platform === undefined && env === undefined && home === undefined;
	if (useCache) {
		const hit = getFresh(cachedCestartDefaultVersion);
		if (hit.hit) {
			return hit.value;
		}
	}
	const files = cestartConfigFiles(platform ?? process.platform, env ?? process.env, home ?? os.homedir());
	const picked = extractDefaultVersionFromCfg(files.map((file) => readPlatformText(file)));
	if (useCache) {
		cachedCestartDefaultVersion = { value: picked, expiresAt: Date.now() + PLATFORM_LOCATOR_CACHE_TTL_MS };
	}
	return picked;
}

/**
 * Асинхронно извлекает `DefaultVersion=` из `1cestart.cfg` (0 `sync_fs`, кэш 30с без override-аргументов).
 */
export async function readCestartDefaultVersionAsync(
	platform?: NodeJS.Platform,
	env?: NodeJS.ProcessEnv,
	home?: string
): Promise<string | undefined> {
	const useCache = platform === undefined && env === undefined && home === undefined;
	if (useCache) {
		const hit = getFresh(cachedCestartDefaultVersion);
		if (hit.hit) {
			return hit.value;
		}
	}
	const files = cestartConfigFiles(platform ?? process.platform, env ?? process.env, home ?? os.homedir());
	const texts = await Promise.all(files.map((file) => readPlatformTextAsync(file)));
	const picked = extractDefaultVersionFromCfg(texts);
	if (useCache) {
		cachedCestartDefaultVersion = { value: picked, expiresAt: Date.now() + PLATFORM_LOCATOR_CACHE_TTL_MS };
	}
	return picked;
}

/** Результат разбора ошибки несоответствия версий клиента и сервера 1С. */
export interface ServerVersionMismatch {
	readonly clientVersion: string;
	readonly serverVersion: string;
}

const SERVER_VERSION_MISMATCH_RU_RE =
	/Различаются версии клиента и сервера\s*\(\s*(\d+\.\d+\.\d+\.\d+)\s*[-–—]\s*(\d+\.\d+\.\d+\.\d+)\s*\)/i;
const SERVER_VERSION_MISMATCH_EN_RE =
	/Client and server versions differ\s*\(\s*(\d+\.\d+\.\d+\.\d+)\s*[-–—]\s*(\d+\.\d+\.\d+\.\d+)\s*\)/i;

export function parseServerVersionMismatch(output: string): ServerVersionMismatch | undefined {
	if (!output) {
		return undefined;
	}
	const match = SERVER_VERSION_MISMATCH_RU_RE.exec(output) ?? SERVER_VERSION_MISMATCH_EN_RE.exec(output);
	if (!match) {
		return undefined;
	}
	return { clientVersion: match[1], serverVersion: match[2] };
}

// ---------------------------------------------------------------------------
// DT-INF/PROJECT.PMF Runtime-Version scan (including Scheme B cfg/*)
// ---------------------------------------------------------------------------

const PMF_REL_PATH = path.join('DT-INF', 'PROJECT.PMF');

function parseRuntimeVersionFromPmf(raw: string): string | undefined {
	const match = /^Runtime-Version:\s*(.+)$/im.exec(raw.replace(/^\uFEFF/, ''));
	const version = match?.[1]?.trim();
	return version || undefined;
}

/** Синхронно читает `Runtime-Version` из `DT-INF/PROJECT.PMF` каталога проекта. */
export function readPmfRuntimeVersion(projectDir: string): string | undefined {
	try {
		return parseRuntimeVersionFromPmf(fsSync.readFileSync(path.join(projectDir, PMF_REL_PATH), 'utf8'));
	} catch {
		return undefined;
	}
}

/** Асинхронно читает `Runtime-Version` из `DT-INF/PROJECT.PMF` каталога проекта (0 `sync_fs`). */
export async function readPmfRuntimeVersionAsync(projectDir: string): Promise<string | undefined> {
	try {
		return parseRuntimeVersionFromPmf(await fsp.readFile(path.join(projectDir, PMF_REL_PATH), 'utf8'));
	} catch {
		return undefined;
	}
}

/**
 * Синхронно читает `Runtime-Version` из `DT-INF/PROJECT.PMF` корня или подпапок `cfg/*` (Scheme B).
 */
export function readProjectPmfPlatformVersionInDir(root: string | undefined): string | undefined {
	if (!root) {
		return undefined;
	}
	const direct = readPmfRuntimeVersion(root);
	if (direct) {
		return direct;
	}
	const cfgDir = path.join(root, 'cfg');
	for (const name of subdirectoryNames(cfgDir)) {
		const nested = readPmfRuntimeVersion(path.join(cfgDir, name));
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

/**
 * Асинхронно читает `Runtime-Version` из `DT-INF/PROJECT.PMF` корня или подпапок `cfg/*` (Scheme B, 0 `sync_fs`).
 */
export async function readProjectPmfPlatformVersionInDirAsync(root: string | undefined): Promise<string | undefined> {
	if (!root) {
		return undefined;
	}
	const direct = await readPmfRuntimeVersionAsync(root);
	if (direct) {
		return direct;
	}
	const cfgDir = path.join(root, 'cfg');
	for (const name of await subdirectoryNamesAsync(cfgDir)) {
		const nested = await readPmfRuntimeVersionAsync(path.join(cfgDir, name));
		if (nested) {
			return nested;
		}
	}
	return undefined;
}
