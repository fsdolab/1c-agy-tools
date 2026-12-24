/**
 * Чистое Node-ядро автономного сервера 1С `ibsrv` (`0` импортов `vscode`, `0` `*Sync`):
 * - генерация/парсинг YAML-конфига публикации и построение URL (`OData`, `/hs/<root>`);
 * - разбор и проверка блокировки `lock.pid` (`findDataDirHolder`);
 * - детерминированный конечный автомат жизненного цикла `IbsrvFsm`;
 * - построение аргументов `ibsrv`, извлечение публикуемых сервисов и чтение `RootURL`,
 *   условия видимости строки состояния и подсказки переменных `.env`.
 *
 * @module launch/ibsrvCore
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { processAlive } from '../../shared/runtime/processExecutor';
import { isOneCProjectKind, type ProjectKind } from '../../shared/workspace/layoutScanner';
import { DEBUG_TYPE } from '../debug/debugConstants';

// ---------------------------------------------------------------------------
// YAML Publication & URLs
// ---------------------------------------------------------------------------

/** Публикуемый сервис: имя объекта метаданных и его корневой URL. */
export interface PublishedService {
	/** Имя объекта метаданных. */
	name: string;
	/** Корневой URL сервиса: по нему ibsrv публикует путь `/hs/<root>`. */
	root?: string;
}

/**
 * Выбор публикации для категории сервисов (Web- или HTTP-сервисы).
 *
 * `publishByDefault: true` — публикуются все сервисы категории; список `services`
 * при этом игнорируется. Иначе публикуются только перечисленные в `services`
 * (пустой список — не публикуется ничего).
 */
export interface ServiceSelection {
	/** Публиковать все сервисы категории, включая сервисы расширений. */
	publishByDefault: boolean;
	/** Конкретные сервисы (когда publishByDefault = false). */
	services: readonly PublishedService[];
}

/** Что публиковать автономным сервером. */
export interface PublicationOptions {
	/** Публиковать стандартный интерфейс OData. */
	odata: boolean;
	/** Публикация Web-сервисов (SOAP). */
	webServices: ServiceSelection;
	/** Публикация HTTP-сервисов. */
	httpServices: ServiceSelection;
}

/** Параметры генерации конфигурации автономного сервера. */
export interface ServerConfigOptions {
	/** Сетевой интерфейс (localhost/any/IP). */
	host: string;
	/** HTTP-порт. */
	port: number;
	/** Абсолютный путь к каталогу файловой ИБ. */
	dbPath: string;
	/** Имя информационной базы автономного сервера. */
	infobaseName: string;
	/** Разрешить выдачу клиентских лицензий. */
	distributeLicenses: boolean;
	/** Базовый путь публикации (нормализуется). */
	base: string;
	/** Что публиковать. */
	publication: PublicationOptions;
}

/** Параметры сервера, прочитанные из существующего конфига публикации. */
export interface ParsedServerParams {
	/** Сетевой интерфейс (server.address). */
	host?: string;
	/** HTTP-порт (server.port). */
	port?: number;
	/** Каталог файловой базы (database.path). */
	dbPath?: string;
	/** Базовый путь публикации (http[].base). */
	base?: string;
	/** Выдача лицензий (infobase.distribute-licenses). */
	distributeLicenses?: boolean;
	/** Публикация стандартного интерфейса OData (http[].odata.publish). */
	odata?: boolean;
}

/** Адреса опубликованной информационной базы. */
export interface ServerUrls {
	/** Корень публикации, например http://localhost:8314/ib/ */
	root: string;
	/** OData $metadata. */
	odataMetadata: string;
}

function parseYamlScalar(raw: string | undefined): string | undefined {
	if (raw === undefined) {
		return undefined;
	}
	const trimmed = raw.trim();
	if (trimmed === '') {
		return undefined;
	}
	if (trimmed.startsWith('"')) {
		let value = '';
		let closed = false;
		for (let i = 1; i < trimmed.length; i++) {
			const ch = trimmed[i];
			if (ch === '\\' && i + 1 < trimmed.length) {
				const next = trimmed[i + 1];
				if (next === '"' || next === '\\') {
					value += next;
					i++;
					continue;
				}
				value += ch;
				continue;
			}
			if (ch === '"') {
				closed = true;
				break;
			}
			value += ch;
		}
		if (closed) {
			return value.trim() || undefined;
		}
	}
	if (trimmed.startsWith("'")) {
		let value = '';
		let closed = false;
		for (let i = 1; i < trimmed.length; i++) {
			const ch = trimmed[i];
			if (ch === "'") {
				if (i + 1 < trimmed.length && trimmed[i + 1] === "'") {
					value += "'";
					i++;
					continue;
				}
				closed = true;
				break;
			}
			value += ch;
		}
		if (closed) {
			return value.trim() || undefined;
		}
	}
	const withoutComment = trimmed.replace(/\s+#.*$/, '').trim();
	return withoutComment || undefined;
}

function parseYamlBoolean(value: string | undefined): boolean | undefined {
	if (value === undefined) {
		return undefined;
	}
	const lower = value.toLowerCase();
	if (lower === 'yes' || lower === 'true') {
		return true;
	}
	if (lower === 'no' || lower === 'false') {
		return false;
	}
	return undefined;
}

/**
 * Извлекает параметры сервера из YAML-конфига публикации.
 *
 * @param yaml - Содержимое конфигурационного файла
 * @returns Найденные параметры (отсутствующие — undefined)
 */
export function parseServerConfigParams(yaml: string): ParsedServerParams {
	const host = parseYamlScalar(yaml.match(/^[ \t]*address:[ \t]*(.+?)[ \t]*\r?$/m)?.[1]);
	const portRaw = parseYamlScalar(yaml.match(/^[ \t]*port:[ \t]*(.+?)[ \t]*\r?$/m)?.[1]);
	const dbPath = parseYamlScalar(yaml.match(/^database:[ \t]*\r?\n[ \t]+path:[ \t]*(.+?)[ \t]*\r?$/m)?.[1]);
	const base = parseYamlScalar(yaml.match(/^[ \t]*-[ \t]*base:[ \t]*(.+?)[ \t]*\r?$/m)?.[1]);
	const licRaw = parseYamlScalar(yaml.match(/^[ \t]*distribute-licenses:[ \t]*(.+?)[ \t]*\r?$/m)?.[1]);
	const odataRaw = parseYamlScalar(yaml.match(/^[ \t]*odata:[ \t]*\r?\n[ \t]+publish:[ \t]*(.+?)[ \t]*\r?$/m)?.[1]);
	return {
		host,
		port: portRaw !== undefined && /^\d+$/.test(portRaw) ? Number(portRaw) : undefined,
		dbPath,
		base,
		distributeLicenses: parseYamlBoolean(licRaw),
		odata: parseYamlBoolean(odataRaw),
	};
}

/**
 * Приводит базовый путь публикации к каноничному виду без ведущих/замыкающих `/`.
 */
export function normalizeHttpBase(base: string | undefined): string {
	if (!base) {
		return '';
	}
	return base.trim().replace(/^\/+/, '').replace(/\/+$/, '');
}

function yamlBool(value: boolean): string {
	return value ? 'yes' : 'no';
}

function serviceSectionLines(key: string, selection: ServiceSelection): string[] {
	const lines = [
		`    ${key}:`,
		`      publish-by-default: ${yamlBool(selection.publishByDefault)}`,
		`      publish-extensions-by-default: ${yamlBool(selection.publishByDefault)}`,
	];
	if (!selection.publishByDefault && selection.services.length > 0) {
		lines.push('      service:');
		for (const service of selection.services) {
			lines.push(`        - name: ${service.name}`);
			if (service.root) {
				lines.push(`          root: ${service.root}`);
			}
			lines.push('          publish: yes');
		}
	}
	return lines;
}

/**
 * Строит полный YAML-конфиг автономного сервера для `ibsrv --config`.
 */
export function buildServerConfigYaml(options: ServerConfigOptions): string {
	const segment = normalizeHttpBase(options.base);
	const base = segment ? '/' + segment : '/';
	const lines = [
		'server:',
		`  address: ${options.host}`,
		`  port: ${options.port}`,
		'database:',
		`  path: ${options.dbPath}`,
		'infobase:',
		`  name: ${options.infobaseName}`,
		`  distribute-licenses: ${yamlBool(options.distributeLicenses)}`,
		'http:',
		`  - base: ${base}`,
		'    odata:',
		`      publish: ${yamlBool(options.publication.odata)}`,
		...serviceSectionLines('web-services', options.publication.webServices),
		...serviceSectionLines('http-services', options.publication.httpServices),
	];
	return lines.join('\n') + '\n';
}

/**
 * Строит адреса опубликованной ИБ.
 */
export function buildServerUrls(host: string, port: number, base: string | undefined): ServerUrls {
	const segment = normalizeHttpBase(base);
	const root = `http://${host}:${port}/${segment ? segment + '/' : ''}`;
	return {
		root,
		odataMetadata: `${root}odata/standard.odata/$metadata`,
	};
}

/**
 * Строит URL конкретного HTTP-сервиса по его корневому пути.
 */
export function buildHttpServiceUrl(urls: ServerUrls, serviceRoot: string): string {
	return `${urls.root}hs/${serviceRoot.replace(/^\/+/, '')}`;
}

// ---------------------------------------------------------------------------
// Data Lock (0 sync_fs)
// ---------------------------------------------------------------------------

/** Файл блокировки в каталоге данных сервера. */
export const DATA_LOCK_FILE = 'lock.pid';

/**
 * Pid из содержимого `lock.pid`.
 */
export function parseLockPid(text: string): number | undefined {
	const value = text.replace(/^\uFEFF/, '').trim();
	if (!/^\d+$/.test(value)) {
		return undefined;
	}
	const pid = Number(value);
	return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

function hasArgument(commandLine: string, argument: string): boolean {
	for (let index = commandLine.indexOf(argument); index !== -1; index = commandLine.indexOf(argument, index + 1)) {
		const before = index === 0 ? ' ' : commandLine[index - 1];
		const after = commandLine[index + argument.length] ?? ' ';
		if (/\s/.test(before) && /\s/.test(after)) {
			return true;
		}
	}
	return false;
}

function tokenizeCommandArgs(commandLine: string): string[] {
	const tokens: string[] = [];
	let current = '';
	let quote: '"' | "'" | undefined;
	let hasToken = false;

	for (let i = 0; i < commandLine.length; i++) {
		const ch = commandLine[i];
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			hasToken = true;
			continue;
		}
		if (/\s/.test(ch)) {
			if (hasToken) {
				tokens.push(current);
				current = '';
				hasToken = false;
			}
			continue;
		}
		current += ch;
		hasToken = true;
	}
	if (hasToken) {
		tokens.push(current);
	}
	return tokens;
}

function normalizeDataDirForCompare(rawPath: string): string {
	const trimmed = rawPath.trim();
	const isWinPath = process.platform === 'win32' || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.includes('\\');
	if (isWinPath) {
		let normalized = trimmed.replace(/\//g, '\\');
		if (/^[A-Za-z]:\\$/.test(normalized)) {
			return normalized.toLowerCase();
		}
		normalized = normalized.replace(/\\+$/, '');
		if (/^[A-Za-z]:$/.test(normalized)) {
			normalized += '\\';
		}
		return normalized.toLowerCase();
	}
	if (trimmed === '/') {
		return '/';
	}
	return trimmed.replace(/\/+$/, '');
}

/**
 * Запущен ли процесс как ibsrv с этим каталогом данных.
 */
export function isIbsrvCommandFor(commandLine: string, dataDir: string): boolean {
	const tokens = tokenizeCommandArgs(commandLine);
	if (tokens.length === 0) {
		return false;
	}
	const isIbsrvExec = (candidate: string): boolean => /(?:^|[\\/])ibsrv(?:\.exe)?$/i.test(candidate);
	const unquotedPrefix = commandLine.split(' --', 1)[0].trim().replace(/^"(.*)"$/, '$1');
	const executableMatches = isIbsrvExec(tokens[0]) || (!/\s-[A-Za-z]/.test(unquotedPrefix) && isIbsrvExec(unquotedPrefix));
	if (!executableMatches) {
		return false;
	}

	const expected = normalizeDataDirForCompare(dataDir);
	for (let i = 1; i < tokens.length; i++) {
		const token = tokens[i];
		if (token.startsWith('--data=')) {
			if (normalizeDataDirForCompare(token.slice('--data='.length)) === expected) {
				return true;
			}
			continue;
		}
		if (token === '--data' && i + 1 < tokens.length) {
			if (normalizeDataDirForCompare(tokens[i + 1]) === expected) {
				return true;
			}
			i++;
		}
	}

	// Fallback для POSIX /proc/cmdline и `ps`: аргументы склеены пробелом без кавычек
	return hasArgument(commandLine, `--data=${dataDir}`);
}

function readWindowsProcessCommandLineOnce(
	pid: number,
	timeoutMs: number
): Promise<{ ok: true; line: string | undefined } | { ok: false }> {
	return new Promise((resolve) => {
		execFile(
			'powershell.exe',
			[
				'-NoProfile',
				'-NonInteractive',
				'-Command',
				`(Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = ${pid}").CommandLine`,
			],
			{ encoding: 'utf8', windowsHide: true, timeout: timeoutMs },
			(error, stdout) => {
				if (error) {
					resolve({ ok: false });
					return;
				}
				const line = stdout.trim();
				resolve({ ok: true, line: line === '' ? undefined : line });
			}
		);
	});
}

async function readWindowsProcessCommandLine(pid: number): Promise<string | undefined> {
	const timeouts = [45_000, 20_000];
	for (let attempt = 0; attempt < timeouts.length; attempt++) {
		if (attempt > 0) {
			await new Promise((resolve) => setTimeout(resolve, 500));
		}
		const result = await readWindowsProcessCommandLineOnce(pid, timeouts[attempt]);
		if (result.ok) {
			return result.line;
		}
	}
	return undefined;
}

/**
 * Командная строка процесса (Linux `/proc`, macOS `ps`, Windows CIM).
 */
export async function readProcessCommandLine(pid: number): Promise<string | undefined> {
	if (process.platform === 'linux') {
		const raw = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
		const args = raw.split('\0').filter((arg) => arg !== '');
		return args.length === 0 ? undefined : args.join(' ');
	}
	if (process.platform === 'win32') {
		return readWindowsProcessCommandLine(pid);
	}
	return new Promise((resolve) => {
		execFile('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }, (error, stdout) => {
			const line = stdout.trim();
			resolve(error || line === '' ? undefined : line);
		});
	});
}

/**
 * Процесс ibsrv, который держит каталог данных сервера (`lock.pid`).
 */
export async function findDataDirHolder(dataDir: string): Promise<number | undefined> {
	const text = await fs.readFile(path.join(dataDir, DATA_LOCK_FILE), 'utf8').catch(() => undefined);
	const pid = text === undefined ? undefined : parseLockPid(text);
	if (pid === undefined || pid === process.pid || !processAlive(pid)) {
		return undefined;
	}
	const commandLine = await readProcessCommandLine(pid);
	return commandLine !== undefined && isIbsrvCommandFor(commandLine, dataDir) ? pid : undefined;
}

// ---------------------------------------------------------------------------
// Finite-State Machine (IbsrvFsm)
// ---------------------------------------------------------------------------

/** Публичное состояние автономного сервера. */
export type ServerState = 'stopped' | 'starting' | 'running' | 'error';

/** Внутренняя фаза конечного автомата `ibsrv`. */
export type IbsrvPhase = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

/** Параметры сетевой публикации, с которыми поднят процесс. */
export interface IbsrvActiveConfig {
	readonly host: string;
	readonly port: number;
	readonly base: string;
}

/** Иммутабельный снимок состояния конечного автомата `ibsrv`. */
export interface IbsrvFsmSnapshot {
	readonly phase: IbsrvPhase;
	readonly state: ServerState;
	readonly ownerRoot: string | undefined;
	readonly runningIbPath: string | undefined;
	readonly urls: ServerUrls | undefined;
	readonly activeConfig: IbsrvActiveConfig | undefined;
	readonly activeODataPublished: boolean;
	readonly debugPort: number | undefined;
	readonly lastError: string | undefined;
}

/** События конечного автомата `ibsrv`. */
export type IbsrvFsmEvent =
	| {
			readonly type: 'BEGIN_START';
			readonly ownerRoot: string;
			readonly runningIbPath: string;
	  }
	| {
			readonly type: 'CONFIG_LOADED';
			readonly urls: ServerUrls;
			readonly activeConfig: IbsrvActiveConfig;
			readonly activeODataPublished: boolean;
			readonly debugPort?: number;
	  }
	| { readonly type: 'READY' }
	| { readonly type: 'START_FAILED'; readonly error: string }
	| {
			readonly type: 'PROCESS_EXIT';
			readonly code?: number | null;
			readonly signal?: string | null;
			readonly error?: string;
	  }
	| { readonly type: 'BEGIN_STOP' }
	| { readonly type: 'STOP_COMPLETE' }
	| { readonly type: 'STOP_FAILED'; readonly error?: string };

/**
 * Создаёт начальный снимок конечного автомата (`stopped`).
 */
export function createInitialIbsrvFsmSnapshot(): IbsrvFsmSnapshot {
	return {
		phase: 'stopped',
		state: 'stopped',
		ownerRoot: undefined,
		runningIbPath: undefined,
		urls: undefined,
		activeConfig: undefined,
		activeODataPublished: false,
		debugPort: undefined,
		lastError: undefined,
	};
}

/**
 * Публичный владелец проекта: скрывает `ownerRoot`, когда состояние `'stopped'` или `'error'`.
 */
export function fsmOwnerRoot(snapshot: IbsrvFsmSnapshot): string | undefined {
	return snapshot.state === 'running' || snapshot.state === 'starting' ? snapshot.ownerRoot : undefined;
}

/**
 * Чистый редьюсер конечного автомата жизненного цикла автономного сервера `ibsrv`.
 */
export function transitionIbsrvFsm(snapshot: IbsrvFsmSnapshot, event: IbsrvFsmEvent): IbsrvFsmSnapshot {
	switch (event.type) {
		case 'BEGIN_START':
			if (snapshot.phase !== 'stopped' && snapshot.phase !== 'error') {
				return snapshot;
			}
			return {
				phase: 'starting',
				state: 'starting',
				ownerRoot: event.ownerRoot,
				runningIbPath: event.runningIbPath,
				urls: undefined,
				activeConfig: undefined,
				activeODataPublished: false,
				debugPort: undefined,
				lastError: undefined,
			};

		case 'CONFIG_LOADED':
			if (snapshot.phase !== 'starting') {
				return snapshot;
			}
			return {
				...snapshot,
				urls: event.urls,
				activeConfig: event.activeConfig,
				activeODataPublished: event.activeODataPublished,
				debugPort: event.debugPort,
			};

		case 'READY':
			if (snapshot.phase !== 'starting') {
				return snapshot;
			}
			return {
				...snapshot,
				phase: 'running',
				state: 'running',
			};

		case 'START_FAILED':
			if (snapshot.phase !== 'starting') {
				return snapshot;
			}
			return {
				phase: 'error',
				state: 'error',
				ownerRoot: undefined,
				runningIbPath: undefined,
				urls: undefined,
				activeConfig: undefined,
				activeODataPublished: false,
				debugPort: undefined,
				lastError: event.error,
			};

		case 'PROCESS_EXIT':
			if (snapshot.phase === 'starting') {
				return {
					phase: 'error',
					state: 'error',
					ownerRoot: undefined,
					runningIbPath: undefined,
					urls: undefined,
					activeConfig: undefined,
					activeODataPublished: false,
					debugPort: undefined,
					lastError: event.error ?? 'ibsrv завершился до готовности.',
				};
			}
			if (snapshot.phase === 'running' || snapshot.phase === 'stopping') {
				return createInitialIbsrvFsmSnapshot();
			}
			return snapshot;

		case 'BEGIN_STOP':
			if (snapshot.phase !== 'running' && snapshot.phase !== 'starting' && snapshot.phase !== 'error') {
				return snapshot;
			}
			return {
				...snapshot,
				phase: 'stopping',
				state: 'stopped',
				ownerRoot: undefined,
				urls: undefined,
			};

		case 'STOP_COMPLETE':
			if (snapshot.phase === 'stopped') {
				return snapshot;
			}
			return createInitialIbsrvFsmSnapshot();

		case 'STOP_FAILED':
			if (snapshot.phase !== 'stopping') {
				return snapshot;
			}
			return {
				phase: 'error',
				state: 'error',
				ownerRoot: undefined,
				runningIbPath: undefined,
				urls: undefined,
				activeConfig: undefined,
				activeODataPublished: false,
				debugPort: undefined,
				lastError: event.error ?? 'Не удалось остановить автономный сервер.',
			};
	}
}

// ---------------------------------------------------------------------------
// Args, Prompts, Services, Scope & Env Hints
// ---------------------------------------------------------------------------

/**
 * Сохранённый выбор публикации (состояние проекта).
 */
export interface PublicationSelection {
	odata: boolean;
	webAll: boolean;
	web: string[];
	httpAll: boolean;
	/** HTTP-сервисы с корневыми URL: по ним ibsrv публикует пути `/hs/<root>`. */
	http: PublishedService[];
}

/**
 * Настройки, влияющие на аргументы командной строки ibsrv.
 */
export interface ServerArgsSettings {
	debug: boolean;
	debugPort: number;
	directRegPort: string;
	directRange: string;
}

/**
 * Собирает аргументы запуска `ibsrv`.
 */
export function buildServerArgs(
	dataDir: string,
	configPath: string,
	settings: ServerArgsSettings
): string[] {
	const args = [`--data=${dataDir}`, `--config=${configPath}`];
	if (settings.directRegPort) {
		args.push(`--direct-regport=${settings.directRegPort}`);
	}
	if (settings.directRange) {
		args.push(`--direct-range=${settings.directRange}`);
	}
	if (settings.debug) {
		args.push('--debug=http', `--debug-port=${settings.debugPort}`);
	}
	return args;
}

/** Кнопка перезапуска сервера для другого проекта. */
export const SWITCH_SERVER_PROJECT_ACTION = 'Остановить и запустить';

/**
 * Вопрос перед запуском сервера, когда он уже работает для другого проекта.
 */
export function serverProjectSwitchQuestion(owner: string, target: string): string {
	return `Автономный сервер проекта ${owner} запущен. Остановить его и запустить для ${target}?`;
}

/** Кнопка завершения ibsrv, который держит каталог данных сервера. */
export const STOP_DATA_DIR_HOLDER_ACTION = 'Завершить и запустить';

/**
 * Вопрос перед запуском сервера, когда его каталог данных держит другой процесс ibsrv.
 */
export function dataDirHolderQuestion(pid: number): string {
	return `Каталог данных автономного сервера занят процессом ibsrv (pid ${pid}). Завершить его и запустить сервер?`;
}

/**
 * Сообщение, когда процесс сервера не завершился.
 */
export function serverStopFailedMessage(pid: number | undefined): string {
	return `Автономный сервер не остановился: процесс ibsrv${pid === undefined ? '' : ` (pid ${pid})`} не завершается. Подробности в журнале сервера.`;
}

const HTTP_SERVICE_TYPE = 'HTTPService';
const WEB_SERVICE_TYPE = 'WebService';

/** Сервис проекта и место его описания: пути от корня проекта. */
export interface PublishableService {
	/** Имя объекта метаданных. */
	readonly name: string;
	/** XML/MDO объекта. */
	readonly objectXml: string;
	/** Каталог метаданных источника: рабочий каталог чтения свойств. */
	readonly metadataRoot: string;
	/** Configuration.xml источника: по нему известна версия выгрузки. */
	readonly configurationXml: string;
}

/** Публикуемые сервисы по категориям. */
export interface PublishableServices {
	/** Web-сервисы (SOAP). */
	web: PublishableService[];
	/** HTTP-сервисы. */
	http: PublishableService[];
}

/** Структурный срез дерева метаданных (совместим с `ProjectMetadataTreeDto` без импорта `vscode`). */
export interface PublishableMetadataTreeLike {
	readonly sources?: readonly {
		readonly configurationXmlRelativePath: string;
		readonly metadataRootRelativePath: string;
		readonly groups?: readonly {
			readonly items?: readonly {
				readonly objectType: string;
				readonly name: string;
				readonly relativePath: string;
			}[];
			readonly subgroups?: readonly {
				readonly items?: readonly {
					readonly objectType: string;
					readonly name: string;
					readonly relativePath: string;
				}[];
			}[];
		}[];
	}[];
}

/**
 * Собирает HTTP- и Web-сервисы из дерева метаданных.
 */
export function extractPublishableServices(tree: PublishableMetadataTreeLike): PublishableServices {
	const web = new Map<string, PublishableService>();
	const http = new Map<string, PublishableService>();

	const visitItems = (
		source: { readonly configurationXmlRelativePath: string; readonly metadataRootRelativePath: string },
		items: readonly { readonly objectType: string; readonly name: string; readonly relativePath: string }[] | undefined
	): void => {
		if (!items) {
			return;
		}
		for (const item of items) {
			const target =
				item.objectType === WEB_SERVICE_TYPE
					? web
					: item.objectType === HTTP_SERVICE_TYPE
						? http
						: undefined;
			if (!target || target.has(item.name)) {
				continue;
			}
			target.set(item.name, {
				name: item.name,
				objectXml: item.relativePath,
				metadataRoot: source.metadataRootRelativePath,
				configurationXml: source.configurationXmlRelativePath,
			});
		}
	};

	for (const source of tree.sources ?? []) {
		for (const group of source.groups ?? []) {
			visitItems(source, group.items);
			for (const subgroup of group.subgroups ?? []) {
				visitItems(source, subgroup.items);
			}
		}
	}

	const sorted = (services: Map<string, PublishableService>): PublishableService[] =>
		[...services.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
	return { web: sorted(web), http: sorted(http) };
}

const mdoRootUrlParser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	parseTagValue: false,
	trimValues: false,
});

function extractMdoRootUrl(xmlText: string): string {
	const parsed = mdoRootUrlParser.parse(xmlText) as Record<string, unknown> | undefined;
	if (!parsed || typeof parsed !== 'object') {
		return '';
	}
	for (const key of Object.keys(parsed)) {
		if (key.startsWith('?xml')) {
			continue;
		}
		const node = parsed[key];
		if (node && typeof node === 'object' && !Array.isArray(node)) {
			const raw = (node as Record<string, unknown>).rootURL;
			return typeof raw === 'string' ? raw.trim() : '';
		}
	}
	return '';
}

/**
 * Асинхронно читает корневые URL HTTP-сервисов из `.mdo` (`0 sync_fs`, `0 vscode`).
 */
export async function readHttpServiceRoots(
	projectRoot: string,
	services: readonly PublishableService[],
	onWarn?: (message: string) => void
): Promise<Map<string, string>> {
	const roots = new Map<string, string>();
	if (services.length === 0) {
		return roots;
	}
	const edtServices = services.filter((s) => s.objectXml.toLowerCase().endsWith('.mdo'));

	for (const service of edtServices) {
		try {
			const xmlText = await fs.readFile(path.join(projectRoot, service.objectXml), 'utf8');
			const root = extractMdoRootUrl(xmlText);
			if (root) {
				roots.set(service.name, root);
			}
		} catch (error) {
			onWarn?.(`Корневой URL сервиса ${service.name} не прочитан: ${(error as Error).message}`);
		}
	}

	return roots;
}

/**
 * Корневой URL из JSON-свойств объекта.
 */
export function httpServiceRoot(json: string): string | undefined {
	let dto: unknown;
	try {
		dto = JSON.parse(json.trim());
	} catch {
		return undefined;
	}
	const scalars = (dto as { scalars?: Record<string, unknown> } | null)?.scalars;
	const value = scalars?.RootURL;
	return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

const DEBUG_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Структурное представление конфигурации отладки без импорта `vscode`. */
export interface DebugConfigurationLike {
	readonly type?: unknown;
	readonly request?: unknown;
	readonly debugServerHost?: unknown;
	readonly debugServerPort?: unknown;
}

/**
 * Подключена ли конфигурация отладки к порту отладки запущенного сервера.
 */
export function attachesToServer(
	configuration: DebugConfigurationLike,
	debugPort: number | undefined
): boolean {
	return (
		debugPort !== undefined &&
		configuration.type === DEBUG_TYPE &&
		configuration.request === 'attach' &&
		DEBUG_LOOPBACK_HOSTS.has(String(configuration.debugServerHost ?? '').toLowerCase()) &&
		Number(configuration.debugServerPort) === debugPort
	);
}

/** Проект с видом, известным или ещё нет. */
export interface ProjectKindHint {
	kind?: ProjectKind;
}

/** Где открытый файл: нет файла, вне проектов или в проекте. */
export type ActiveFilePlace = 'none' | 'outside' | ProjectKindHint;

/**
 * Показывать ли автономный сервер в строке состояния.
 */
export function showsServerStatus(
	current: ProjectKindHint | undefined,
	launchReady: boolean,
	activeFile: ActiveFilePlace
): boolean {
	if (!current || !(current.kind ? isOneCProjectKind(current.kind) : launchReady)) {
		return false;
	}
	if (activeFile === 'none') {
		return true;
	}
	return activeFile !== 'outside' && (activeFile.kind === undefined || isOneCProjectKind(activeFile.kind));
}

/**
 * Показывать ли профиль и окружение в строке состояния.
 */
export function showsProjectStatus(current: ProjectKindHint | undefined, activeFile: ActiveFilePlace): boolean {
	return current !== undefined && activeFile !== 'outside';
}

const DEFAULT_DOTENV_VARIABLES: readonly string[] = [
	'DEV_IB_CONNECTION',
	'DEV_IB_USER',
	'DEV_IB_PASSWORD',
	'ONEC_VERSION',
	'ONEC_BIN_PATH',
	'YAXUNIT_CONFIG_PATH',
];

/**
 * Переменные среды, актуальные для конфигурации запусков проекта 1С.
 */
export async function projectEnvironmentVariables(_root: string): Promise<string[]> {
	return [...DEFAULT_DOTENV_VARIABLES].sort((a, b) => a.localeCompare(b));
}
