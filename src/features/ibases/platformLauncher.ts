/**
 * Единый модуль поиска и запуска платформенных стартеров:
 * - `1cedtstart` (асинхронный поиск без `execFileSync` с кэшированием пути и helper-функциями INI/Java);
 * - `1cestart` (штатный стартер 1С:Предприятия и Конфигуратора);
 * - прямой запуск бинарников клиента `1cv8` / `1cv8c`.
 *
 * @module platformLauncher
 */

import { execFile, spawn, type SpawnOptions } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { edtComponentRoots, edtStartDataDirectory, fileUrlToPath } from '../../shared/runtime/edtInstallLocator';
import { subdirectoryNames } from '../../shared/runtime/platformLocator';
import { PLATFORM_PATH_SETTING_TITLE, platformInstallRoots } from '../../shared/runtime/platformLocator';
import { untrustedWorkspaceBlocks, WORKSPACE_TRUST_REQUIRED } from '../../shared/workspace/projectContextAdapter';

const execFileAsync = promisify(execFile);

/** Кэшированный путь к `1cedtstart` (`null` — отрицательный кэш, `undefined` — кэш пуст). */
let cachedEdtStartPath: string | null | undefined;

/** Сбрасывает кэш пути к `1cedtstart` (используется в модульных тестах и при пересканировании). */
export function resetPlatformLauncherCache(): void {
	cachedEdtStartPath = undefined;
}

/** Имя исполняемого файла стартера `1cedtstart`. */
export function edtStartFileName(platform: NodeJS.Platform = process.platform): string {
	return platform === 'win32' ? '1cedtstart.exe' : '1cedtstart';
}

function javaBinaryName(platform: NodeJS.Platform, consoleMode: boolean): string {
	if (platform !== 'win32') {
		return 'java';
	}
	return consoleMode ? 'java.exe' : 'javaw.exe';
}

/**
 * Извлекает требуемую мажорную версию Java из `-Dosgi.requiredJavaVersion` в `1cedt.ini`.
 */
export function requiredJavaFeature(ini: string): number | undefined {
	const match = ini.match(/-Dosgi\.requiredJavaVersion=(\d+)/);
	if (!match) {
		return undefined;
	}
	const feature = Number.parseInt(match[1], 10);
	return Number.isFinite(feature) ? feature : undefined;
}

/**
 * Извлекает путь к `1cedtstart.exe` из вывода команды `reg query HKCR\e1cedt\shell\open\command /ve`.
 */
export function edtStartFromRegistryOutput(output: string): string | undefined {
	const match = output.match(/REG_SZ\s+"([^"]+1cedtstart\.exe)"/i);
	return match?.[1];
}

/**
 * Ищет `1cedtstart` в каталогах компонентов `1c-edt-start-<версия>` (от старшей версии к младшей).
 */
export function edtStartInComponents(
	roots: readonly string[],
	platform: NodeJS.Platform = process.platform,
	exists: (filePath: string) => boolean = fs.existsSync
): string[] {
	const found: string[] = [];
	const exeName = edtStartFileName(platform);
	for (const root of roots) {
		const candidates = subdirectoryNames(root)
			.filter((name) => name.startsWith('1c-edt-start-'))
			.map((name) => path.join(root, name, exeName))
			.filter((candidate) => exists(candidate))
			.sort((left, right) => right.localeCompare(left, 'en'));
		found.push(...candidates);
	}
	return found;
}

async function listSubdirectoriesAsync(directory: string): Promise<string[]> {
	let entries: fs.Dirent[];
	try {
		entries = await fs.promises.readdir(directory, { withFileTypes: true });
	} catch {
		return [];
	}
	const names: string[] = [];
	for (const entry of entries) {
		if (entry.isDirectory()) {
			names.push(entry.name);
		} else if (entry.isSymbolicLink()) {
			try {
				const stat = await fs.promises.stat(path.join(directory, entry.name));
				if (stat.isDirectory()) {
					names.push(entry.name);
				}
			} catch {
				// ignore broken symlink
			}
		}
	}
	return names;
}

async function findEdtStartInComponentsAsync(
	roots: readonly string[],
	platform: NodeJS.Platform,
	existsAsync: (filePath: string) => Promise<boolean>
): Promise<string | undefined> {
	const exeName = edtStartFileName(platform);
	for (const root of roots) {
		const dirs = await listSubdirectoriesAsync(root);
		const candidates = dirs
			.filter((name) => name.startsWith('1c-edt-start-'))
			.map((name) => path.join(root, name, exeName))
			.sort((left, right) => right.localeCompare(left, 'en'));
		for (const candidate of candidates) {
			if (await existsAsync(candidate)) {
				return candidate;
			}
		}
	}
	return undefined;
}

/**
 * Читает значение `-vm` до секции `-vmargs` в Eclipse `.ini`.
 */
export function vmFromIni(ini: string): string | undefined {
	const lines = ini.split(/\r?\n/);
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index].trim();
		if (line === '-vmargs') {
			return undefined;
		}
		if (line === '-vm') {
			const next = lines[index + 1]?.trim();
			return next && !next.startsWith('-') ? next : undefined;
		}
		if (line.startsWith('-vm ')) {
			const value = line.slice('-vm '.length).trim();
			return value.length > 0 ? value : undefined;
		}
	}
	return undefined;
}

function insertVmBlock(ini: string, bin: string): string {
	const nl = ini.includes('\r\n') ? '\r\n' : '\n';
	const block = `-vm${nl}${bin}${nl}`;
	const at = ini.search(/^-vmargs[ \t]*$/m);
	if (at < 0) {
		return ini.endsWith('\n') ? ini + block : `${ini}${nl}${block}`;
	}
	return ini.slice(0, at) + block + ini.slice(at);
}

/**
 * Добавляет `-vm` перед `-vmargs`, если параметр ещё не задан.
 */
export function iniWithVm(ini: string, bin: string): string {
	if (vmFromIni(ini)) {
		return ini;
	}
	return insertVmBlock(ini, bin);
}

/**
 * Устанавливает или заменяет `-vm` в тексте Eclipse `.ini`.
 */
export function iniSetVm(ini: string, bin: string): string {
	const nl = ini.includes('\r\n') ? '\r\n' : '\n';
	const lines = ini.split(/\r?\n/);
	const vmargsIdx = lines.findIndex((line) => line.trim() === '-vmargs');
	const limit = vmargsIdx < 0 ? lines.length : vmargsIdx;
	for (let index = 0; index < limit; index += 1) {
		const line = lines[index].trim();
		if (line === '-vm') {
			const next = lines[index + 1];
			if (next !== undefined && !next.trim().startsWith('-')) {
				lines[index + 1] = bin;
			} else {
				lines.splice(index + 1, 0, bin);
			}
			return lines.join(nl);
		}
		if (line.startsWith('-vm ')) {
			lines.splice(index, 1, '-vm', bin);
			return lines.join(nl);
		}
	}
	return insertVmBlock(ini, bin);
}

/**
 * Преобразует путь из `-vm` или настроек стартера в путь к исполняемому файлу Java.
 */
export function javaExecutable(
	vmPath: string,
	platform: NodeJS.Platform = process.platform,
	consoleMode = true
): string {
	const joiner = platform === 'win32' ? path.win32 : path.posix;
	const base = joiner.basename(vmPath).toLowerCase();
	if (base === 'java' || base === 'java.exe' || base === 'javaw.exe') {
		return vmPath;
	}
	return joiner.join(vmPath, javaBinaryName(platform, consoleMode));
}

function parseJvmInfo(preferencesJson: string): Record<string, unknown> | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(preferencesJson);
	} catch {
		return undefined;
	}
	const info = (parsed as { jvmInfo?: unknown } | null)?.jvmInfo;
	if (typeof info !== 'object' || info === null) {
		return undefined;
	}
	return info as Record<string, unknown>;
}

function collectJvmCandidates(
	info: Record<string, unknown>,
	platform: NodeJS.Platform,
	consoleMode: boolean
): Array<{ feature: number; paths: string[] }> {
	const joiner = platform === 'win32' ? path.win32 : path.posix;
	const names =
		platform === 'win32' && consoleMode
			? [javaBinaryName(platform, true), javaBinaryName(platform, false)]
			: [javaBinaryName(platform, consoleMode)];
	const candidates: Array<{ feature: number; paths: string[] }> = [];
	for (const [key, value] of Object.entries(info)) {
		const jvmPath = (value as { jvmPath?: unknown } | null)?.jvmPath;
		if (typeof jvmPath !== 'string') {
			continue;
		}
		const bin = fileUrlToPath(jvmPath, platform);
		candidates.push({
			feature: Number.parseInt(key, 10) || 0,
			paths: names.map((name) => joiner.join(bin, name)),
		});
	}
	candidates.sort((left, right) => right.feature - left.feature);
	return candidates;
}

/**
 * Находит путь к Java указанной мажорной версии из `preferences.json` стартера `1cedtstart`.
 */
export function jvmOfFeature(
	preferencesJson: string,
	feature: number,
	platform: NodeJS.Platform = process.platform,
	exists: (filePath: string) => boolean = fs.existsSync,
	consoleMode = true
): string | undefined {
	const info = parseJvmInfo(preferencesJson);
	if (!info) {
		return undefined;
	}
	for (const candidate of collectJvmCandidates(info, platform, consoleMode)) {
		if (candidate.feature !== feature) {
			continue;
		}
		const match = candidate.paths.find((file) => exists(file));
		if (match) {
			return match;
		}
	}
	return undefined;
}

/**
 * Возвращает список мажорных версий Java, зарегистрированных в `preferences.json` (по убыванию).
 */
export function recordedJavaFeatures(preferencesJson: string): number[] {
	const info = parseJvmInfo(preferencesJson);
	if (!info) {
		return [];
	}
	return Object.keys(info)
		.map((key) => Number.parseInt(key, 10))
		.filter((feature) => Number.isFinite(feature))
		.sort((left, right) => right - left);
}

/**
 * Подбирает исполняемый файл Java для лаунчера по `.ini` и `preferences.json`.
 */
export function launcherJava(
	ini: string | undefined,
	preferencesJson: string | undefined,
	consoleMode: boolean,
	platform: NodeJS.Platform = process.platform,
	exists: (filePath: string) => boolean = fs.existsSync
): string | undefined {
	const pinned = ini === undefined ? undefined : vmFromIni(ini);
	if (pinned) {
		const exe = javaExecutable(pinned, platform, consoleMode);
		return exists(exe) ? exe : undefined;
	}
	const required = ini === undefined ? undefined : requiredJavaFeature(ini);
	if (required === undefined || preferencesJson === undefined) {
		return undefined;
	}
	return jvmOfFeature(preferencesJson, required, platform, exists, consoleMode);
}

async function resolveLauncherJavaAsync(
	ini: string | undefined,
	preferencesJson: string | undefined,
	consoleMode: boolean,
	platform: NodeJS.Platform,
	existsAsync: (filePath: string) => Promise<boolean>
): Promise<string | undefined> {
	const pinned = ini === undefined ? undefined : vmFromIni(ini);
	if (pinned) {
		const exe = javaExecutable(pinned, platform, consoleMode);
		return (await existsAsync(exe)) ? exe : undefined;
	}
	const required = ini === undefined ? undefined : requiredJavaFeature(ini);
	if (required === undefined || preferencesJson === undefined) {
		return undefined;
	}
	const info = parseJvmInfo(preferencesJson);
	if (!info) {
		return undefined;
	}
	for (const candidate of collectJvmCandidates(info, platform, consoleMode)) {
		if (candidate.feature !== required) {
			continue;
		}
		for (const file of candidate.paths) {
			if (await existsAsync(file)) {
				return file;
			}
		}
	}
	return undefined;
}

/**
 * Формирует аргументы запуска `1cedtstart`.
 */
export function edtStartArgs(
	url: string | undefined,
	jvm: string | undefined,
	platform: NodeJS.Platform = process.platform
): string[] {
	const quote = (value: string): string => (platform === 'win32' ? `"${value}"` : value);
	return [...(jvm ? ['-vm', quote(jvm)] : []), ...(url ? [quote(url)] : [])];
}

/** Зависимости поиска и запуска `1cedtstart` (подменяются в тестах). */
export interface LaunchEdtStartDeps {
	readonly platform?: NodeJS.Platform;
	readonly registryQuery?: () => string | Promise<string>;
	readonly componentRoots?: readonly string[];
	readonly preferencesPath?: string;
	readonly readFile?: (filePath: string) => string | undefined | Promise<string | undefined>;
	readonly exists?: (filePath: string) => boolean | Promise<boolean>;
	readonly spawn?: (command: string, args: readonly string[]) => void;
}

/** Результат запуска `1cedtstart`. */
export type LaunchEdtStartResult =
	| { readonly ok: true; readonly binary: string; readonly args: readonly string[] }
	| { readonly ok: false; readonly message: string };

async function queryRegistryAsync(): Promise<string> {
	try {
		const { stdout } = await execFileAsync('reg', ['query', 'HKCR\\e1cedt\\shell\\open\\command', '/ve'], {
			encoding: 'utf8',
			windowsHide: true,
			timeout: 5000,
		});
		return stdout;
	} catch {
		return '';
	}
}

function hasCustomLookupOverride(deps: LaunchEdtStartDeps): boolean {
	return (
		deps.platform !== undefined ||
		deps.registryQuery !== undefined ||
		deps.componentRoots !== undefined ||
		deps.exists !== undefined ||
		deps.readFile !== undefined
	);
}

/**
 * Асинхронно находит исполняемый файл `1cedtstart` (реестр Windows или каталоги компонентов).
 * Результат кэшируется в памяти при вызове без пользовательских override-зависимостей.
 */
export async function findEdtStart(deps: LaunchEdtStartDeps = {}): Promise<string | undefined> {
	const lookupOverride = hasCustomLookupOverride(deps);
	if (!lookupOverride && cachedEdtStartPath !== undefined) {
		return cachedEdtStartPath ?? undefined;
	}

	const platform = deps.platform ?? process.platform;
	const existsAsync = deps.exists
		? async (filePath: string): Promise<boolean> => Promise.resolve(deps.exists!(filePath))
		: async (filePath: string): Promise<boolean> => fs.promises.access(filePath).then(() => true, () => false);

	let resolved: string | undefined;
	if (platform !== 'darwin') {
		if (platform === 'win32') {
			const regOutput = deps.registryQuery
				? await Promise.resolve(deps.registryQuery())
				: await queryRegistryAsync();
			const fromRegistry = edtStartFromRegistryOutput(regOutput);
			if (fromRegistry && (await existsAsync(fromRegistry))) {
				resolved = fromRegistry;
			}
		}
		if (!resolved) {
			const roots = deps.componentRoots ?? edtComponentRoots(platform);
			resolved = await findEdtStartInComponentsAsync(roots, platform, existsAsync);
		}
	}

	if (!lookupOverride) {
		cachedEdtStartPath = resolved ?? null;
	}
	return resolved;
}

/**
 * Асинхронно запускает `1cedtstart` по ссылке `e1cedt://` или открывает окно стартера.
 */
export async function launchEdtStart(url?: string, deps: LaunchEdtStartDeps = {}): Promise<LaunchEdtStartResult> {
	if (untrustedWorkspaceBlocks('окно 1C:EDT Start')) {
		return { ok: false, message: WORKSPACE_TRUST_REQUIRED };
	}

	const platform = deps.platform ?? process.platform;
	const existsAsync = deps.exists
		? async (filePath: string): Promise<boolean> => Promise.resolve(deps.exists!(filePath))
		: async (filePath: string): Promise<boolean> => fs.promises.access(filePath).then(() => true, () => false);

	const binary = await findEdtStart(deps);
	if (!binary) {
		return {
			ok: false,
			message:
				platform === 'darwin'
					? 'На macOS расширение не открывает 1C:EDT Start: запустите его сами.'
					: '1cedtstart не найден: установите 1С:EDT через него.',
		};
	}

	const readAsync = deps.readFile
		? async (filePath: string): Promise<string | undefined> => Promise.resolve(deps.readFile!(filePath))
		: async (filePath: string): Promise<string | undefined> =>
				fs.promises.readFile(filePath, 'utf8').catch(() => undefined);

	const [iniText, prefsText] = await Promise.all([
		readAsync(path.join(path.dirname(binary), '1cedtstart.ini')),
		readAsync(deps.preferencesPath ?? path.join(edtStartDataDirectory(platform), 'preferences.json')),
	]);
	const jvm = await resolveLauncherJavaAsync(iniText, prefsText, false, platform, existsAsync);
	const args = edtStartArgs(url, jvm, platform);
	const spawnRunner = deps.spawn ?? ((command, spawnArgs) => spawnDetached(command, spawnArgs, undefined, platform));
	spawnRunner(binary, args);
	return { ok: true, binary, args };
}

/** Режим запуска стартера `1cestart`. */
export type CestartMode = 'ENTERPRISE' | 'DESIGNER';

/** Результат поиска `1cestart`. */
export interface CestartLookup {
	readonly binary?: string;
	readonly bases: readonly string[];
}

/** Опции поиска `1cestart`. */
export interface FindCestartOptions {
	readonly roots?: readonly string[];
	readonly platform?: NodeJS.Platform;
	readonly exists?: (filePath: string) => boolean;
}

/** Отсоединяемый дочерний процесс. */
export interface DetachedChild {
	unref(): void;
}

/** Сигнатура функции запуска процесса в стиле `child_process.spawn`. */
export type SpawnDetachedFn = (
	command: string,
	args: readonly string[],
	options: SpawnOptions
) => DetachedChild;

/**
 * Имя исполняемого файла стартера `1cestart` для указанной ОС.
 */
export function cestartFileName(platform: NodeJS.Platform = process.platform): string {
	return platform === 'win32' ? '1cestart.exe' : '1cestart';
}

/** Дополнительные параметры аргументов `1cestart`. */
export interface CestartArgsOptions {
	readonly connect?: string;
	readonly useIbName?: boolean;
}

/**
 * Экранирует значение параметра командной строки 1С двойными кавычками.
 */
export function quote1cValue(value: string): string {
	return `"${value.replaceAll('"', '""')}"`;
}

/**
 * Формирует параметр `/F` или `/S` из строки подключения `v8i`.
 */
export function cestartConnectionArg(connect: string): string | undefined {
	const fileMatch = /File\s*=\s*"([^"]*)"/i.exec(connect);
	if (fileMatch?.[1]) {
		return `/F${quote1cValue(fileMatch[1])}`;
	}
	const serverMatch = /Srvr\s*=\s*"([^"]*)"/i.exec(connect);
	const refMatch = /Ref\s*=\s*"([^"]*)"/i.exec(connect);
	if (serverMatch?.[1] && refMatch?.[1]) {
		return `/S${quote1cValue(`${serverMatch[1]}\\${refMatch[1]}`)}`;
	}
	return undefined;
}

/**
 * Собирает аргументы запуска `1cestart` (слитный формат ключей `/IBName"..."`).
 */
export function cestartArgs(mode: CestartMode, ibName: string, options: CestartArgsOptions = {}): string[] {
	const connection = options.connect ? cestartConnectionArg(options.connect) : undefined;
	const useIbName = (options.useIbName ?? true) || !connection;
	const args: string[] = [mode];
	if (useIbName && ibName) {
		args.push(`/IBName${quote1cValue(ibName)}`);
	}
	if (connection) {
		args.push(connection);
	}
	args.push('/AppAutoCheckVersion');
	return args;
}

/**
 * Проверяет, безопасно ли передавать `/IBName` (без слешей и дубликатов имени в списке).
 */
export function shouldPassIbName(name: string, names: readonly string[]): boolean {
	if (/[\\/]/.test(name)) {
		return false;
	}
	return names.filter((item) => item === name).length <= 1;
}

/**
 * Перебирает возможные расположения `1cestart` для заданного корня установки или версии.
 */
export function cestartCandidates(root: string, fileName: string): string[] {
	const trimmed = root.trim();
	if (!trimmed) {
		return [];
	}
	const parents = [trimmed, path.dirname(trimmed), path.dirname(path.dirname(trimmed))];
	const candidates: string[] = [];
	const seen = new Set<string>();
	for (const dir of parents) {
		for (const candidate of [path.join(dir, 'common', fileName), path.join(dir, fileName)]) {
			if (seen.has(candidate)) {
				continue;
			}
			seen.add(candidate);
			candidates.push(candidate);
		}
	}
	return candidates;
}

/**
 * Синхронно ищет `1cestart` в корнях установки платформы.
 */
export function findCestart(options: FindCestartOptions = {}): CestartLookup {
	const platform = options.platform ?? process.platform;
	const fileName = cestartFileName(platform);
	const exists = options.exists ?? ((filePath: string) => fs.existsSync(filePath));
	const bases = [...(options.roots ?? platformInstallRoots({ platform }))];
	for (const base of bases) {
		for (const candidate of cestartCandidates(base, fileName)) {
			if (exists(candidate)) {
				return { binary: candidate, bases };
			}
		}
	}
	return { binary: undefined, bases };
}

/**
 * Возвращает путь каталога файловой ИБ из строки подключения, если он отсутствует на диске.
 */
export function missingFileInfobase(
	connect: string | undefined,
	exists?: (filePath: string) => boolean
): string | undefined {
	if (!connect) {
		return undefined;
	}
	const fileMatch = /File\s*=\s*"([^"]*)"/i.exec(connect);
	if (!fileMatch?.[1]) {
		return undefined;
	}
	const present = exists ?? ((filePath: string) => fs.existsSync(filePath));
	return present(fileMatch[1]) ? undefined : fileMatch[1];
}

/**
 * Формирует аргументы `cmd /c start` на Windows для запуска стартера с пробелами и кавычками.
 */
export function windowsStartInvocation(
	exe: string,
	args: readonly string[]
): { readonly command: string; readonly args: string[] } {
	return {
		command: process.env.ComSpec || 'cmd.exe',
		args: ['/c', 'start', '""', `"${exe}"`, ...args],
	};
}

/**
 * Запускает процесс стартера отсоединённо (на Windows — через `cmd /c start`).
 */
export function spawnDetached(
	command: string,
	args: readonly string[],
	spawnFn: SpawnDetachedFn = spawn as SpawnDetachedFn,
	platform: NodeJS.Platform = process.platform
): void {
	if (platform === 'win32') {
		const invocation = windowsStartInvocation(command, args);
		spawnFn(invocation.command, invocation.args, {
			stdio: 'ignore',
			windowsHide: false,
			windowsVerbatimArguments: true,
		});
		return;
	}
	const child = spawnFn(command, [...args], { detached: true, stdio: 'ignore' });
	child.unref();
}

/** Сообщение при отсутствии `1cestart`. */
export const CESTART_NOT_FOUND_MESSAGE = `Не найден 1cestart. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`;

/** Результат запуска информационной базы или окна стартера. */
export type LaunchInfobaseResult =
	| { readonly ok: true; readonly binary: string; readonly args: readonly string[] }
	| { readonly ok: false; readonly message: string };

/** Зависимости запуска базы через `1cestart`. */
export interface LaunchInfobaseDeps {
	readonly roots?: readonly string[];
	readonly find?: (options: FindCestartOptions) => CestartLookup;
	readonly spawn?: (command: string, args: readonly string[]) => void;
	readonly connect?: string;
	readonly useIbName?: boolean;
	readonly exists?: (filePath: string) => boolean;
}

/**
 * Запускает информационную базу через штатный стартер `1cestart`.
 */
export function launchInfobase(
	name: string,
	mode: CestartMode,
	deps: LaunchInfobaseDeps = {}
): LaunchInfobaseResult {
	const ibName = name.trim();
	if (untrustedWorkspaceBlocks(`запуск базы «${ibName}»`)) {
		return { ok: false, message: WORKSPACE_TRUST_REQUIRED };
	}
	if (!ibName) {
		return { ok: false, message: 'Не выбрана информационная база.' };
	}
	const lookup = (deps.find ?? findCestart)({ roots: deps.roots });
	if (!lookup.binary) {
		return { ok: false, message: CESTART_NOT_FOUND_MESSAGE };
	}
	const missingIb = missingFileInfobase(deps.connect, deps.exists);
	if (missingIb) {
		return { ok: false, message: `Каталог базы не найден: ${missingIb}` };
	}
	try {
		const args = cestartArgs(mode, ibName, {
			connect: deps.connect,
			useIbName: deps.useIbName,
		});
		const runner = deps.spawn ?? ((command: string, spawnArgs: readonly string[]) => spawnDetached(command, spawnArgs));
		runner(lookup.binary, args);
		return { ok: true, binary: lookup.binary, args };
	} catch {
		return { ok: false, message: 'Не удалось запустить 1С.' };
	}
}

/**
 * Открывает окно стартера `1cestart` со списком баз без аргументов.
 */
export function launchStartWindow(
	deps: Pick<LaunchInfobaseDeps, 'roots' | 'find' | 'spawn'> = {}
): LaunchInfobaseResult {
	if (untrustedWorkspaceBlocks('окно запуска платформы')) {
		return { ok: false, message: WORKSPACE_TRUST_REQUIRED };
	}
	const lookup = (deps.find ?? findCestart)({ roots: deps.roots });
	if (!lookup.binary) {
		return { ok: false, message: CESTART_NOT_FOUND_MESSAGE };
	}
	const runner = deps.spawn ?? ((command: string, spawnArgs: readonly string[]) => spawnDetached(command, spawnArgs));
	runner(lookup.binary, []);
	return { ok: true, binary: lookup.binary, args: [] };
}

/**
 * Запускает клиент 1С (`1cv8` / `1cv8c`) напрямую в отсоединённом процессе без `1cestart`.
 */
export function launchDirectPlatformClient(binary: string, args: readonly string[]): void {
	const child = spawn(binary, [...args], {
		detached: true,
		stdio: 'ignore',
		windowsHide: false,
	});
	child.unref();
}
