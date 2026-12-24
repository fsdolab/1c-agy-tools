/**
 * Чистое Node-ядро CLI 1С:EDT (`0` импортов `vscode`, `0` `*Sync`):
 * - типы команд/результатов, разбор ошибок и построение аргументов `1cedtcli`;
 * - асинхронное чтение имени проекта и регистраций рабочей области (`.metadata/`);
 * - неразрушающий OS-зонд процессов GUI `1cedt` / `eclipse` с `-data <workspaceDir>`;
 * - помощники манифеста `DT-INF/PROJECT.PMF`, базового проекта и конвертации;
 * - общий стейджинг `._agytmp_*` поверх `resolveStagingBaseDir`.
 *
 * @module edt/edtCliCore
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { EdtInstallation } from '../../shared/runtime/edtInstallLocator';
import { resolveStagingBaseDir } from '../ibases/infobaseExtensionsCore';

/** Тип задачи EDT в списке задач. */
export const EDT_TASK_TYPE = '1c-edt';

/** Ответ, когда 1С:EDT на машине не найдена. */
export const EDT_NOT_FOUND_MESSAGE =
	'1С:EDT не найдена. Установите её через 1cedtstart или укажите каталог в настройке «Каталог установки 1С:EDT».';

/** Ответ, когда графическая EDT держит рабочую область команды. */
export const EDT_WORKSPACE_BUSY_MESSAGE =
	'1С:EDT открыта на рабочей области проекта, а 1cedtcli с занятой рабочей областью не работает. Закройте EDT и повторите команду.';

/** Каталог в каталоге сборки, куда по умолчанию конвертируется конфигурация из выгрузки конфигуратора. */
export const CONVERTED_CONFIGURATION_DIR = 'cf-edt';

/** Сколько последнего вывода команды хранится для объяснения ошибки. */
const OUTPUT_TAIL_LIMIT = 64_000;

/** Таймаут OS-зонда процессов GUI EDT, мс. */
const GUI_PROBE_TIMEOUT_MS = 8_000;

/** Сколько процессов в `/proc` читать параллельно на Linux. */
const LINUX_PROC_BATCH_SIZE = 32;

/** Настройки раздела «1С:EDT». */
export interface EdtSettings {
	/** Каталог установки или каталог со списком версий. */
	path: string;
	/** Версия при нескольких установленных. */
	version: string;
	/** Каталог рабочей области. */
	workspace: string;
	/** Таймаут команды в секундах. */
	timeoutSeconds: number;
	/** Дополнительные аргументы JVM. */
	vmargs: string[];
	/** Путь к java.exe. Пусто: Java из установки EDT. */
	java: string;
}

/** Структурное представление цепочки вывода шагов без зависимости от `vscode`. */
export interface TaskOutputChainLike {
	readonly background?: boolean;
	append?: () => boolean;
}

/** Описание запускаемой команды `1cedtcli`. */
export interface EdtCommand {
	/** Имя команды `1cedtcli`: import, export, validate. */
	command: string;
	/** Аргументы команды. */
	args: string[];
	/** Название задачи для панели терминала. */
	title: string;
	/** Каталог рабочей области EDT. */
	workspaceDir: string;
	/** Каталог запуска процесса. */
	cwd: string;
	/** Вывод шагов команды: общий терминал или фон; без него задача очищает терминал. */
	output?: TaskOutputChainLike;
	/** Установка этого запуска. Без неё берётся `edt.version` проекта. */
	installation?: EdtInstallation;
}

/** Итог команды EDT. */
export interface EdtRunResult {
	/** Код возврата процесса. */
	exitCode: number;
	/** Причина неудачи для пользователя; у успешной и остановленной команды её нет. */
	error?: string;
}

/** Ошибка шага, за которым стоит команда 1cedtcli: несёт её код возврата. */
export class EdtCommandError extends Error {
	constructor(
		message: string,
		public readonly exitCode: number
	) {
		super(message);
		this.name = 'EdtCommandError';
	}
}

/**
 * Строки, которые 1cedtcli печатает и при успешной команде. Строки с отступом
 * сразу после них относятся к ним же.
 */
const EDT_NOISE = [
	/^\[Fatal Error\] :1:1: Premature end of file\./,
	/com\.e1c\.edt\.ai\.ui/,
	/weaving hook/i,
	/class file major version/i,
];

/** Строки стека Java. */
const JAVA_STACK_LINE = /^(?:at \S|\.\.\. \d+ more|Caused by: |Suppressed: )/;

const WORKSPACE_BUSY_PATTERN =
	/рабочая область '[^']*' уже используется другим приложением|workspace .* is currently in use by another application/i;

/** Известные ответы 1cedtcli: русский и английский текст одного и того же отказа. */
const EDT_FAILURES: readonly { pattern: RegExp; explain: (match: RegExpMatchArray) => string }[] = [
	{
		pattern: WORKSPACE_BUSY_PATTERN,
		explain: () =>
			'Рабочая область 1С:EDT занята: её держит открытая EDT или другой процесс 1cedtcli. Закройте EDT на этой рабочей области и повторите команду.',
	},
	{
		pattern: /Проект с именем (.+?) уже существует в рабочей области|project (?:with name )?'?(.+?)'? already exists in the workspace|Workspace project with name (.+?) already exist/i,
		explain: (match) => `Проект ${match[1] ?? match[2] ?? match[3]} уже подключён к рабочей области 1С:EDT.`,
	},
	{
		pattern: /Project not found: (.+)|Не найдено проекта с именем (.+?) в рабочей области|Workspace project with name (.+?) does not exist/i,
		explain: (match) => `Проекта ${(match[1] ?? match[2] ?? match[3]).trim()} нет в рабочей области 1С:EDT.`,
	},
];

/**
 * Проверяет, сообщает ли вывод `1cedtcli` о занятой рабочей области (`.metadata/.lock`).
 */
export function isEdtWorkspaceBusyOutput(output: string): boolean {
	return WORKSPACE_BUSY_PATTERN.test(output);
}

/**
 * Причина неудачной команды по выводу 1cedtcli.
 *
 * @param output - Вывод команды
 * @returns Объяснение для пользователя либо undefined, если отказ не распознан
 */
export function explainEdtFailure(output: string): string | undefined {
	for (const failure of EDT_FAILURES) {
		const match = output.match(failure.pattern);
		if (match) {
			return failure.explain(match);
		}
	}
	return undefined;
}

/**
 * Строка вывода, которой 1cedtcli сообщает об отказе.
 *
 * @param output - Вывод команды
 * @returns Строка как есть либо undefined, если в выводе нет ничего, кроме шума
 */
export function edtErrorLine(output: string): string | undefined {
	let noiseBlock = false;
	for (const line of output.split(/\r?\n/)) {
		const text = line.trim();
		if (text === '') {
			noiseBlock = false;
		} else if (EDT_NOISE.some((noise) => noise.test(text))) {
			noiseBlock = true;
		} else if (!JAVA_STACK_LINE.test(text) && !(noiseBlock && /^\s/.test(line))) {
			return text;
		}
	}
	return undefined;
}

/**
 * Сообщение о коде возврата 1cedtcli.
 */
export function edtExitMessage(exitCode: number, line?: string): string {
	return line === undefined
		? `Команда 1С:EDT завершилась с кодом ${exitCode}.`
		: `Команда 1С:EDT завершилась с кодом ${exitCode}: ${line}`;
}

/**
 * Причина неудачной команды 1cedtcli для ответа вызывающему.
 */
export function describeEdtFailure(output: string, exitCode: number): string {
	return explainEdtFailure(output) ?? edtExitMessage(exitCode, edtErrorLine(output));
}

/**
 * Итог завершившейся команды: у успешной и остановленной причины нет.
 */
export function edtRunResult(exitCode: number, output: string, cancelled: boolean): EdtRunResult {
	return exitCode === 0 || cancelled ? { exitCode } : { exitCode, error: describeEdtFailure(output, exitCode) };
}

/**
 * Сообщение о неудавшемся шаге вместе с причиной от 1cedtcli.
 */
export function edtFailureMessage(summary: string, result: EdtRunResult): string {
	return result.error === undefined ? summary : `${summary} ${result.error}`;
}

/**
 * Хвост вывода не длиннее предела, начиная с целой строки.
 */
export function outputTail(output: string, limit = OUTPUT_TAIL_LIMIT): string {
	if (output.length <= limit) {
		return output;
	}
	const start = output.length - limit;
	const lineEnd = output.indexOf('\n', start - 1);
	return lineEnd < 0 ? output.slice(start) : output.slice(lineEnd + 1);
}

/**
 * Что сказать, когда у 1С:EDT нет той Java, которую требует её `1cedt.ini`.
 */
export function edtJavaRequiredMessage(edtVersion: string, required: number, found: readonly number[] = []): string {
	const version = edtVersion.trim() === '' ? '' : ` ${edtVersion.trim()}`;
	const available = found.length > 0 ? ` На машине есть Java ${found.join(' и ')}.` : '';
	return `1С:EDT${version} нужна Java ${required}.${available}`;
}

/**
 * Собирает аргументы запуска `1cedtcli`.
 */
export function buildEdtArgs(request: EdtCommand, settings: EdtSettings, iniFile?: string): string[] {
	const args = [
		...(iniFile ? ['-ini-file', iniFile] : []),
		'-data',
		request.workspaceDir,
		'-timeout',
		String(settings.timeoutSeconds),
	];
	if (settings.vmargs.length > 0) {
		args.push('-vmargs', ...settings.vmargs);
	}
	args.push('-command', request.command, ...request.args);
	return args;
}

/**
 * Асинхронно читает имя проекта EDT из `.project` (`<name>...</name>`),
 * при отсутствии или ошибке чтения возвращает `path.basename(projectDir)`.
 */
export async function edtProjectName(projectDir: string): Promise<string> {
	try {
		const description = await fs.readFile(path.join(projectDir, '.project'), 'utf-8');
		const name = description.match(/<name>([^<]+)<\/name>/)?.[1]?.trim();
		if (name) {
			return name;
		}
	} catch {
		// Файла нет или он нечитаем: имя каталога — разумное приближение
	}
	return path.basename(projectDir);
}

/**
 * Асинхронно проверяет, подключён ли проект к рабочей области EDT (`.metadata/.plugins/.../.projects/<name>`).
 */
export async function isProjectRegistered(workspaceDir: string, projectName: string): Promise<boolean> {
	try {
		await fs.access(
			path.join(workspaceDir, '.metadata', '.plugins', 'org.eclipse.core.resources', '.projects', projectName)
		);
		return true;
	} catch {
		return false;
	}
}

/**
 * Асинхронно возвращает множество имён проектов, зарегистрированных в `.metadata/` рабочей области EDT.
 */
export async function listRegisteredProjects(workspaceDir: string): Promise<Set<string>> {
	const projectsRoot = path.join(workspaceDir, '.metadata', '.plugins', 'org.eclipse.core.resources', '.projects');
	try {
		const entries = await fs.readdir(projectsRoot, { withFileTypes: true });
		const names = new Set<string>();
		for (const entry of entries) {
			if ((entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith('.')) {
				names.add(entry.name);
			}
		}
		return names;
	} catch {
		return new Set<string>();
	}
}

// ---------------------------------------------------------------------------
// Non-destructive GUI EDT process detection
// ---------------------------------------------------------------------------

function normalizeWorkspaceKey(targetPath: string, platform: NodeJS.Platform = process.platform): string {
	const resolved = path.resolve(targetPath);
	const unified = resolved.replace(/[/\\]+$/, '');
	return platform === 'win32' ? unified.toLowerCase() : unified;
}

function tokenizeCommandLine(commandLine: string): string[] {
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

function isGuiEdtExecutableName(candidate: string): boolean {
	const normalized = candidate.replace(/\\/g, '/');
	const slash = normalized.lastIndexOf('/');
	const base = (slash >= 0 ? normalized.slice(slash + 1) : normalized).toLowerCase();
	if (base.startsWith('1cedtcli') || base.startsWith('1cedtstart')) {
		return false;
	}
	return /^(?:1cedtc?|eclipse)(?:\.exe)?$/.test(base);
}

/**
 * Определяет по командной строке процесса, является ли он графической 1C:EDT / Eclipse,
 * открытой с аргументом `-data <workspaceDir>`. Не считает `1cedtcli` и `1cedtstart`.
 */
export function isGuiEdtCommandForWorkspace(
	commandLine: string,
	workspaceDir: string,
	platform: NodeJS.Platform = process.platform
): boolean {
	const trimmed = commandLine.trim();
	if (!trimmed || !workspaceDir.trim()) {
		return false;
	}
	const tokens = tokenizeCommandLine(trimmed);
	if (tokens.length === 0) {
		return false;
	}

	let isGuiEdt = isGuiEdtExecutableName(tokens[0]);
	let dataArg: string | undefined;

	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (token === '-launcher' && i + 1 < tokens.length) {
			if (isGuiEdtExecutableName(tokens[i + 1])) {
				isGuiEdt = true;
			}
			i++;
			continue;
		}
		if (token.startsWith('-launcher=')) {
			if (isGuiEdtExecutableName(token.slice('-launcher='.length))) {
				isGuiEdt = true;
			}
			continue;
		}
		if (token === '-data' && i + 1 < tokens.length) {
			dataArg = tokens[i + 1];
			i++;
			continue;
		}
		if (token.startsWith('-data=')) {
			dataArg = token.slice('-data='.length);
			continue;
		}
	}

	if (!isGuiEdt || !dataArg) {
		return false;
	}
	return normalizeWorkspaceKey(dataArg, platform) === normalizeWorkspaceKey(workspaceDir, platform);
}

function readWindowsGuiEdtCommands(): Promise<string[]> {
	return new Promise((resolve) => {
		execFile(
			'powershell.exe',
			[
				'-NoProfile',
				'-NonInteractive',
				'-Command',
				"Get-CimInstance -ClassName Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine -match '-data' } | Select-Object -ExpandProperty CommandLine",
			],
			{ encoding: 'utf8', windowsHide: true, timeout: GUI_PROBE_TIMEOUT_MS },
			(error, stdout) => {
				if (error || !stdout) {
					resolve([]);
					return;
				}
				resolve(stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
			}
		);
	});
}

async function detectLinuxGuiEdtProcess(workspaceDir: string): Promise<boolean> {
	let entries: string[];
	try {
		entries = await fs.readdir('/proc');
	} catch {
		return false;
	}
	const selfPid = String(process.pid);
	const pids = entries.filter((name) => /^\d+$/.test(name) && name !== selfPid);
	for (let i = 0; i < pids.length; i += LINUX_PROC_BATCH_SIZE) {
		const batch = pids.slice(i, i + LINUX_PROC_BATCH_SIZE);
		const results = await Promise.all(
			batch.map(async (pid) => {
				try {
					const raw = await fs.readFile(`/proc/${pid}/cmdline`, 'utf8');
					const cmd = raw.split('\0').filter(Boolean).join(' ');
					return cmd ? isGuiEdtCommandForWorkspace(cmd, workspaceDir, 'linux') : false;
				} catch {
					return false;
				}
			})
		);
		if (results.some(Boolean)) {
			return true;
		}
	}
	return false;
}

function readMacOsGuiEdtCommands(): Promise<string[]> {
	return new Promise((resolve) => {
		execFile('ps', ['-ww', '-eo', 'pid=,command='], { encoding: 'utf8', timeout: GUI_PROBE_TIMEOUT_MS }, (error, stdout) => {
			if (error || !stdout) {
				resolve([]);
				return;
			}
			const selfPid = String(process.pid);
			const lines: string[] = [];
			for (const rawLine of stdout.split(/\r?\n/)) {
				const trimmed = rawLine.trim();
				if (!trimmed) {
					continue;
				}
				const match = /^(\d+)\s+(.+)$/.exec(trimmed);
				if (!match || match[1] === selfPid) {
					continue;
				}
				lines.push(match[2]);
			}
			resolve(lines);
		});
	});
}

/**
 * Неразрушающе проверяет через процессы ОС, держит ли графическая 1C:EDT / Eclipse
 * рабочую область `workspaceDir` (`-data <workspaceDir>`).
 * Никогда не открывает `.metadata/.lock` на запись (`open('r+')`) и не блокируется
 * при отсутствии каталога или остаточном 0-байтовом lock-файле.
 */
export async function detectGuiEdtProcessForWorkspace(workspaceDir: string): Promise<boolean> {
	if (!workspaceDir.trim()) {
		return false;
	}
	if (process.platform === 'linux') {
		return detectLinuxGuiEdtProcess(workspaceDir);
	}
	const lines =
		process.platform === 'win32'
			? await readWindowsGuiEdtCommands()
			: await readMacOsGuiEdtCommands();
	return lines.some((line) => isGuiEdtCommandForWorkspace(line, workspaceDir));
}

// ---------------------------------------------------------------------------
// Manifest & Base-project helpers (0 sync_fs)
// ---------------------------------------------------------------------------

/** Строка манифеста проекта EDT с именем базового проекта. */
const BASE_PROJECT_LINE = 'Base-Project: ';

/** Манифест проекта EDT относительно его каталога. */
const PROJECT_MANIFEST = path.join('DT-INF', 'PROJECT.PMF');

function normalizePathValue(value: string): string {
	return value.split('\\').join('/').replace(/[/]+$/, '').toLowerCase();
}

function samePath(left: string, right: string | undefined): boolean {
	if (!left || !right) {
		return false;
	}
	return normalizePathValue(left) === normalizePathValue(right);
}

/**
 * Имя базового проекта из манифеста `DT-INF/PROJECT.PMF`.
 *
 * @returns Имя либо undefined, когда базового проекта в манифесте нет
 */
export function baseProjectOfManifest(manifest: string): string | undefined {
	const clean = manifest.replace(/^\uFEFF/, '');
	const line = clean.split(/\r?\n/).find((candidate) => candidate.startsWith(BASE_PROJECT_LINE));
	const name = line?.slice(BASE_PROJECT_LINE.length).trim();
	return name ? name : undefined;
}

/**
 * Манифест проекта с базовым проектом.
 *
 * EDT пишет базовый проект первой строкой; манифест без него получает её сверху,
 * манифест с ним остаётся как есть.
 */
export function withBaseProject(manifest: string, baseProject: string): string {
	const hasBom = manifest.startsWith('\uFEFF');
	const body = hasBom ? manifest.slice(1) : manifest;
	if (body.split(/\r?\n/).some((line) => line.startsWith(BASE_PROJECT_LINE))) {
		return manifest;
	}
	const eol = body.includes('\r\n') ? '\r\n' : '\n';
	return `${hasBom ? '\uFEFF' : ''}${BASE_PROJECT_LINE}${baseProject}${eol}${body}`;
}

/** Где искать базовый проект (синхронный чистый вариант без `fs`). */
export interface EdtBaseLookup {
	/** Абсолютные каталоги проектов конфигураций EDT рабочей области. */
	configurations: readonly string[];
	/** Имя проекта по его каталогу: под ним проект знает рабочая область EDT. */
	projectName?: (projectDir: string) => string;
	/** Предзагруженная карта «каталог -> имя проекта». */
	projectNames?: ReadonlyMap<string, string>;
	/** Абсолютный каталог проекта активной конфигурации: базовый, когда другого не нашлось. */
	active?: string;
}

/** Где искать базовый проект (асинхронный вариант). */
export interface EdtBaseLookupAsync {
	/** Абсолютные каталоги проектов конфигураций EDT рабочей области. */
	configurations: readonly string[];
	/** Имя проекта по его каталогу (синхронно или асинхронно). */
	projectName?: (projectDir: string) => Promise<string> | string;
	/** Предзагруженная карта «каталог -> имя проекта». */
	projectNames?: ReadonlyMap<string, string>;
	/** Абсолютный каталог проекта активной конфигурации: базовый, когда другого не нашлось. */
	active?: string;
}

/**
 * Чистое определение базового проекта без обращений к ФС по уже прочитанному тексту `DT-INF/PROJECT.PMF`.
 */
export function edtBaseProjectOf(manifestText: string, projectDir: string, lookup: EdtBaseLookup): string | undefined {
	if (lookup.configurations.some((dir) => samePath(dir, projectDir))) {
		return undefined;
	}
	const named = baseProjectOfManifest(manifestText);
	if (named !== undefined) {
		const byManifest = lookup.configurations.find((dir) => {
			const resolvedName = lookup.projectNames?.get(dir) ?? lookup.projectName?.(dir) ?? path.basename(dir);
			return resolvedName === named;
		});
		if (byManifest !== undefined) {
			return byManifest;
		}
	}
	const byName = lookup.configurations.find((dir) => path.basename(projectDir).startsWith(`${path.basename(dir)}.`));
	return byName ?? lookup.active;
}

/**
 * Асинхронное определение базового проекта по каталогу проекта (`fs/promises.readFile`).
 */
export async function edtBaseProjectOfAsync(projectDir: string, lookup: EdtBaseLookupAsync): Promise<string | undefined> {
	if (lookup.configurations.some((dir) => samePath(dir, projectDir))) {
		return undefined;
	}
	const manifestText = await fs.readFile(path.join(projectDir, PROJECT_MANIFEST), 'utf8').catch(() => '');
	const named = baseProjectOfManifest(manifestText);
	if (named !== undefined) {
		for (const dir of lookup.configurations) {
			const resolvedName =
				lookup.projectNames?.get(dir) ??
				(lookup.projectName ? await lookup.projectName(dir) : await edtProjectName(dir));
			if (resolvedName === named) {
				return dir;
			}
		}
	}
	const byName = lookup.configurations.find((dir) => path.basename(projectDir).startsWith(`${path.basename(dir)}.`));
	return byName ?? lookup.active;
}

/**
 * Базовый проект EDT для расширения из выгрузки конфигуратора (без sync_fs-умолчания).
 *
 * @param convertedConfiguration - Каталог конвертированной конфигурации по умолчанию
 * @param edtConfigurations - Проекты конфигураций EDT рабочей области
 * @param exists - Проверка существования файла `.project`
 */
export function designerExtensionBase(
	convertedConfiguration: string,
	edtConfigurations: readonly string[],
	exists: (file: string) => boolean
): string | undefined {
	if (exists(path.join(convertedConfiguration, '.project'))) {
		return convertedConfiguration;
	}
	return edtConfigurations.length === 1 ? edtConfigurations[0] : undefined;
}

/**
 * Асинхронный выбор базового проекта EDT для расширения из выгрузки конфигуратора.
 */
export async function designerExtensionBaseAsync(
	convertedConfiguration: string,
	edtConfigurations: readonly string[]
): Promise<string | undefined> {
	const hasProject = await fs
		.access(path.join(convertedConfiguration, '.project'))
		.then(() => true, () => false);
	if (hasProject) {
		return convertedConfiguration;
	}
	return edtConfigurations.length === 1 ? edtConfigurations[0] : undefined;
}

// ---------------------------------------------------------------------------
// Shared ._agytmp_* staging (0 sync_fs)
// ---------------------------------------------------------------------------

const STAGING_DIR_PREFIX = '._agytmp_';
const DEFAULT_STAGING_MAX_AGE_MS = 86_400_000;

/**
 * Создаёт короткий временный каталог `._agytmp_*` рядом с целевой рабочей областью
 * (на том же диске против Windows MAX_PATH 260), с fallback на `os.tmpdir()`.
 */
export async function createEdtStagingDir(
	workspaceDir: string,
	fallbackPrefix = '1c-agy-edt-'
): Promise<string> {
	const preferredBase = resolveStagingBaseDir(workspaceDir, os.tmpdir());
	try {
		await fs.mkdir(preferredBase, { recursive: true });
		return await fs.mkdtemp(path.join(preferredBase, STAGING_DIR_PREFIX));
	} catch {
		return await fs.mkdtemp(path.join(os.tmpdir(), fallbackPrefix));
	}
}

/**
 * Удаляет брошенные временные каталоги `._agytmp_*` в базовом каталоге стейджинга,
 * чей возраст не меньше `maxAgeMs` (по умолчанию 24 часа). Возвращает число удалённых каталогов.
 */
export async function cleanupStaleEdtStagingDirs(
	workspaceDir: string,
	maxAgeMs = DEFAULT_STAGING_MAX_AGE_MS
): Promise<number> {
	const preferredBase = resolveStagingBaseDir(workspaceDir, os.tmpdir());
	let entries;
	try {
		entries = await fs.readdir(preferredBase, { withFileTypes: true });
	} catch {
		return 0;
	}

	const now = Date.now();
	let removed = 0;
	for (const entry of entries) {
		if (!entry.isDirectory() || !entry.name.startsWith(STAGING_DIR_PREFIX)) {
			continue;
		}
		const target = path.join(preferredBase, entry.name);
		try {
			const stat = await fs.stat(target);
			if (now - stat.mtimeMs >= maxAgeMs) {
				await fs.rm(target, { recursive: true, force: true });
				removed++;
			}
		} catch {
			// Игнорируем каталоги, уже удалённые или заблокированные другим процессом
		}
	}
	return removed;
}
