/**
 * Чистое Node-ядро планирования прогонов, стабильных ID, раскладки дерева,
 * конфигурации отчётов, преамбулы запуска и проверки связей профиля (`0` импортов `vscode`,
 * `0 sync_fs`).
 *
 * @module testing/core/testPlanScheduler
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { ProgramCall } from '../../../shared/runtime/processExecutor';
import { DEFAULT_PATHS } from '../../../shared/runtime/conventions';
import { environmentLabel, parseDotEnv } from '../../../shared/runtime/envConfigStore';
import { AGT_INFOBASE_LINKS_REL_PATH, infobaseLinksFilePath } from '../../../shared/projectStateDir';
import type { DiscoveredCase, DiscoveredFile } from './bslTestScanner';
import type { JUnitCase } from './reportParsers';

// ---------------------------------------------------------------------------
// Structural URI & framework adapter contract (0 vscode imports)
// ---------------------------------------------------------------------------

/** Минимальный структурный контракт URI, совместимый с `vscode.Uri`. */
export interface UriLike {
	readonly fsPath: string;
	toString(): string;
}

/** Идентификаторы поддерживаемых тестовых фреймворков 1С. */
export type TestFrameworkId = 'vanessa' | 'yaxunit';

/** Цель отчёта прогона: где и в каком формате искать результаты. */
export interface ReportTarget {
	/** Формат отчёта. */
	format: 'junit' | 'cucumber';
	/** Абсолютный путь к файлу или каталогу отчёта. */
	path: string;
}

/** Единица запуска: файл целиком либо файл с подмножеством кейсов. */
export interface RunUnit<TUri extends UriLike = UriLike> {
	/** URI тестового файла. */
	fileUri: TUri;
	/** Имена выбранных кейсов; undefined — весь файл. */
	caseNames?: string[];
	/** Теги OneUnit: прогоняются только тесты хотя бы с одним из них; undefined — все. */
	tags?: string[];
}

/** Подготовительный шаг плана запуска (например, сборка тестовой обработки). */
export interface AdapterRunStep {
	/** Исполнитель: произвольная команда оболочки либо действие адаптера. */
	tool: 'shell' | 'action';
	/** Полная команда (для tool: 'shell' — args[0]). */
	args: string[];
	/** Действие шага для tool: 'action'; выполняется после предыдущих шагов. */
	run?: () => Promise<void>;
	/** Короткое описание шага для вывода и сообщений об ошибках. */
	title: string;
}

/** План запуска тестов для адаптера. */
export interface AdapterRunPlan {
	/** Исполнитель: команда оболочки или прямой запуск без shell. */
	tool: 'shell' | 'direct';
	/** Полная команда (для tool: 'shell' — args[0]). */
	args: string[];
	/** Прямой вызов исполняемого файла без оболочки (для tool: 'direct'). */
	program?: ProgramCall;
	/** Строка подключения ИБ для эксклюзивной файловой блокировки `.agt/locks/`. */
	ibLockConnection?: string;
	/** Путь к файлу числового кода возврата (например, `exitCode` YAxUnit). */
	exitCodePath?: string;
	/** Секреты (пароль ИБ), которые должны маскироваться в логах и хвосте ошибок. */
	secretsToMask?: readonly string[];
	/** Таймаут выполнения прогона (мс) для tool: 'direct'. */
	timeoutMs?: number;
	/** Пути диагностических журналов (yaxunit.log, /Out) для вывода при отсутствии отчёта. */
	diagnosticLogPaths?: readonly string[];
	/** Подготовительные шаги перед запуском (выполняются последовательно). */
	prepare?: AdapterRunStep[];
	/** Дополнительные переменные окружения. */
	env?: NodeJS.ProcessEnv;
	/** Где и в каком формате искать отчёт; по умолчанию — *.xml (jUnit) в reportDir. */
	reportTarget?: ReportTarget;
	/** Подсказка пользователю, если прогон завершился без отчёта. */
	noReportHint?: string;
}

/** Положение файла в дереве тестов. */
export interface FileTreeLocation {
	/** Сегменты каталогов между корнем фреймворка и файлом. */
	segments: string[];
	/** Отображаемое имя файла; не задано — берётся из разбора или имени файла. */
	label?: string;
}

/** Адаптер тестового фреймворка 1С для панели тестирования. */
export interface TestFrameworkAdapter<TUri extends UriLike = UriLike> {
	/** Идентификатор фреймворка (используется в ID элементов и TestTag). */
	readonly id: TestFrameworkId;
	/** Отображаемое имя корневого узла в Test Explorer. */
	readonly label: string;
	/** Нужен ли адаптеру временный scratch-каталог прогона. */
	readonly usesReportDir?: boolean;

	/** Преобразует testcase из jUnit-отчёта перед сопоставлением с деревом. */
	transformReportCases?(cases: JUnitCase[]): JUnitCase[];

	/** Включён ли фреймворк настройками (testing.frameworks.*). */
	isEnabled(): Promise<boolean>;

	/** Glob-паттерны файлов тестов относительно корня workspace. */
	getIncludeGlobs(): string[] | Promise<string[]>;

	/** Быстрая проверка по содержимому: является ли файл тестовым. */
	isTestFile?(content: string): boolean;

	/** Определяет положение файла в дереве. */
	describeFileLocation(fileUri: TUri, workspaceRoot: string): FileTreeLocation;

	/** Разбирает содержимое файла. */
	parseFile(content: string, fileUri: TUri): DiscoveredFile | undefined;

	/** Строит план запуска для одной единицы запуска. */
	buildRunPlan(unit: RunUnit<TUri>, reportDir: string): Promise<AdapterRunPlan>;

	/** Строит план батч-прогона: несколько файлов одним процессом, общий отчёт. */
	buildBatchRunPlan?(
		units: RunUnit<TUri>[],
		reportDir: string,
		discovered: readonly TUri[]
	): Promise<AdapterRunPlan | undefined>;

	/** Ключ группировки файлов в один батч-прогон. */
	batchGroupKey?(fileUri: TUri): string;
}

// ---------------------------------------------------------------------------
// Sequential RunQueue
// ---------------------------------------------------------------------------

/**
 * Последовательная очередь прогонов тестов (одна информационная база).
 */
export class RunQueue {
	private tail: Promise<void> = Promise.resolve();

	/**
	 * Ставит задачу в очередь; ошибка задачи не ломает последующие задачи.
	 */
	public enqueue(job: () => Promise<void>): Promise<void> {
		const result = this.tail.then(job);
		this.tail = result.catch(() => undefined);
		return result;
	}
}

// ---------------------------------------------------------------------------
// Deterministic TestItem IDs & tree layout
// ---------------------------------------------------------------------------

/**
 * Нормализует имя теста для использования в ID и сопоставления с отчётом
 * (трим, схлопывание пробелов, NFC).
 */
export function normalizeTestName(name: string): string {
	return name.normalize('NFC').replaceAll(/\s+/g, ' ').trim();
}

/** ID корневого узла фреймворка. */
export function frameworkRootId(adapterId: TestFrameworkId): string {
	return `framework:${adapterId}`;
}

/** ID элемента файла. */
export function fileItemId(adapterId: TestFrameworkId, uriString: string): string {
	return `${adapterId}|${uriString}`;
}

/** ID элемента кейса (сценария / тест-метода). */
export function caseItemId(adapterId: TestFrameworkId, uriString: string, caseName: string): string {
	return `${fileItemId(adapterId, uriString)}#${normalizeTestName(caseName)}`;
}

/** ID узла-каталога в дереве. */
export function directoryNodeId(adapterId: TestFrameworkId, segments: string[]): string {
	return `${adapterId}|dir|${segments.join('/')}`;
}

/** Абсолютный путь каталога-узла дерева на файловой системе. */
export function directoryNodeFsPath(fileFsPath: string, segmentCount: number, index: number): string {
	const fileDirParts = fileFsPath.split(/[\\/]/).slice(0, -1);
	const cut = fileDirParts.length - (segmentCount - 1 - index);
	return fileDirParts.slice(0, cut).join(path.sep);
}

/** Возвращает уникальный ID кейса, разводя дубли имён в одном файле по номеру строки. */
export function dedupedCaseId(baseId: string, line: number, seen: Set<string>): string {
	const id = seen.has(baseId) ? `${baseId}@${line}` : baseId;
	seen.add(id);
	return id;
}

const DIR_SORT_TYPE = '0';
const FILE_SORT_TYPE = '1';

/** Ключ сортировки узла-каталога по его пути от корня фреймворка. */
export function directorySortKey(segments: string[]): string {
	return segments.map((segment) => `${DIR_SORT_TYPE}${segment}`).join('/');
}

/** Ключ сортировки узла-файла по его пути от корня фреймворка. */
export function fileSortKey(dirSegments: string[], fileName: string): string {
	const dirKeys = dirSegments.map((segment) => `${DIR_SORT_TYPE}${segment}`);
	return [...dirKeys, `${FILE_SORT_TYPE}${fileName}`].join('/');
}

/** Ключ сортировки кейса: ключ файла-родителя плюс локальный ключ кейса. */
export function caseSortKey(fileKey: string, caseKey: string): string {
	return `${fileKey}/${caseKey}`;
}

/** Описание дочернего кейса для создания TestItem. */
export interface CaseDescriptor {
	id: string;
	name: string;
	line: number;
	sortText: string;
	tags?: string[];
	methodName?: string;
	groupName?: string;
}

/** Строит описания дочерних кейсов файла для ленивого резолвера. */
export function buildCaseDescriptors(
	adapterId: TestFrameworkId,
	uriString: string,
	cases: DiscoveredCase[]
): CaseDescriptor[] {
	const descriptors: CaseDescriptor[] = [];
	const seenIds = new Set<string>();

	for (const testCase of cases) {
		const baseId = caseItemId(adapterId, uriString, testCase.name);
		const id = dedupedCaseId(baseId, testCase.line, seenIds);
		descriptors.push({
			id,
			name: testCase.name,
			line: testCase.line,
			sortText: String(testCase.line).padStart(6, '0'),
			tags: testCase.tags,
			methodName: testCase.methodName,
			groupName: testCase.groupName,
		});
	}

	return descriptors;
}

// ---------------------------------------------------------------------------
// Project test config (VAParams / resolveConfigPath)
// ---------------------------------------------------------------------------

/** Подставляет `$workspaceRoot` и разрешает относительный путь от корня workspace. */
export function resolveConfigPath(value: string, workspaceRoot: string): string {
	let result = value.trim().replace(/^\$workspaceRoot[\\/]?/, '');
	if (!path.isAbsolute(result)) {
		result = path.join(workspaceRoot, result);
	}
	return path.normalize(result);
}

/** Истина в терминах настроек VA: булево `true` либо строки «Истина»/«True». */
export function vaFlagOn(value: unknown): boolean {
	if (typeof value === 'boolean') {
		return value;
	}
	if (typeof value === 'string') {
		const lowered = value.trim().toLowerCase();
		return lowered === 'истина' || lowered === 'true';
	}
	return false;
}

function vaReportDir(
	vaParams: Record<string, unknown>,
	flatKeys: string[],
	sections: [string, string][]
): string | undefined {
	for (const key of flatKeys) {
		const value = vaParams[key];
		if (typeof value === 'string' && value.length > 0) {
			return value;
		}
	}
	for (const [section, key] of sections) {
		const sectionValue = vaParams[section];
		if (typeof sectionValue === 'object' && sectionValue !== null) {
			const value = (sectionValue as Record<string, unknown>)[key];
			if (typeof value === 'string' && value.length > 0) {
				return value;
			}
		}
	}
	return undefined;
}

/** Отчёт VA, который прогон читает: сначала jUnit, затем Cucumber JSON. */
export function vanessaReportSpec(
	vaParams: Record<string, unknown>
): { format: 'junit' | 'cucumber'; path: string } | undefined {
	if (vaFlagOn(vaParams['ДелатьОтчетВФорматеjUnit'])) {
		const dir = vaReportDir(
			vaParams,
			['КаталогВыгрузкиJUnit', 'КаталогВыгрузкиjUnit', 'КаталогОтчетаJUnit'],
			[
				['ОтчетJUnit', 'КаталогВыгрузкиJUnit'],
				['ОтчетjUnit', 'КаталогВыгрузкиjUnit'],
			]
		);
		if (dir) {
			return { format: 'junit', path: dir };
		}
	}
	if (vaFlagOn(vaParams['ДелатьОтчетВФорматеCucumberJson'])) {
		const dir = vaReportDir(
			vaParams,
			['КаталогВыгрузкиCucumberJson'],
			[['ОтчетCucumber', 'КаталогВыгрузкиCucumberJson']]
		);
		if (dir) {
			return { format: 'cucumber', path: dir };
		}
	}
	return undefined;
}

/** Абсолютный каталог отчёта VA, который прогон читает. */
export function vanessaReportTarget(
	vaParams: Record<string, unknown>,
	workspaceRoot: string
): ReportTarget | undefined {
	const spec = vanessaReportSpec(vaParams);
	return spec === undefined ? undefined : { format: spec.format, path: resolveConfigPath(spec.path, workspaceRoot) };
}

/** Каталоги отчётов VA, которые в файле включены: jUnit, Cucumber JSON и Allure. */
export function vanessaResultDirs(vaParams: Record<string, unknown>, workspaceRoot: string): string[] {
	const dirs: string[] = [];
	const add = (on: boolean, flatKeys: string[], sections: [string, string][]) => {
		if (!on) {
			return;
		}
		const dir = vaReportDir(vaParams, flatKeys, sections);
		if (dir) {
			dirs.push(resolveConfigPath(dir, workspaceRoot));
		}
	};
	add(
		vaFlagOn(vaParams['ДелатьОтчетВФорматеjUnit']),
		['КаталогВыгрузкиJUnit', 'КаталогВыгрузкиjUnit', 'КаталогОтчетаJUnit'],
		[
			['ОтчетJUnit', 'КаталогВыгрузкиJUnit'],
			['ОтчетjUnit', 'КаталогВыгрузкиjUnit'],
		]
	);
	add(
		vaFlagOn(vaParams['ДелатьОтчетВФорматеCucumberJson']),
		['КаталогВыгрузкиCucumberJson'],
		[['ОтчетCucumber', 'КаталогВыгрузкиCucumberJson']]
	);
	add(
		vaFlagOn(vaParams['ДелатьОтчетВФорматеАллюр']),
		['КаталогВыгрузкиAllure'],
		[['ОтчетAllure', 'КаталогВыгрузкиAllure']]
	);
	return dirs;
}

// ---------------------------------------------------------------------------
// Profile links & launch preface (0 sync_fs, optional lazy VS Code settings)
// ---------------------------------------------------------------------------

/** Связь конфигурации тестирования и запуска проекта. */
export interface ProfileLink {
	/** Короткое имя фреймворка / компонента. */
	short: string;
	/** Заголовок в отчёте проверки. */
	title: string;
	/** Связь настроена и готова. */
	ok: boolean;
	/** Строки отчёта проверки. */
	lines: string[];
	/** Относительный или абсолютный путь к файлу настроек, если используется. */
	file?: string;
}

/** Необязательные переопределения настроек проекта для `profileLinks`. */
export interface ProfileLinksSettings {
	vanessaSettings?: string;
	yaxunitConfig?: string;
	syntaxCheckJunitPath?: string;
	outPath?: string;
}

const LINK_ORDER = ['vanessa', 'yaxunit', 'syntax-check'] as const;
const REPORT_FRAMEWORKS = ['vanessa', 'yaxunit', 'syntax-check'] as const;

function readWorkspaceProfileSettings(root: string): ProfileLinksSettings {
	try {
		require('vscode');
		const adapter =
			require('../../../shared/workspace/projectContextAdapter') as typeof import('../../../shared/workspace/projectContextAdapter');
		const config = adapter.projectConfiguration(root);
		return {
			vanessaSettings: config.get<string>('test.path.vanessaSettings', '').trim(),
			yaxunitConfig: config.get<string>('test.path.yaxunitConfig', '').trim(),
			syntaxCheckJunitPath: config.get<string>('test.syntaxCheck.junitPath', '').trim(),
			outPath: config.get<string>('path.out', DEFAULT_PATHS.out),
		};
	} catch {
		return {};
	}
}

async function fileExists(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function readJsonFile(filePath: string): Promise<Record<string, unknown> | 'missing' | 'bad'> {
	try {
		return JSON.parse(stripBom(await fs.readFile(filePath, 'utf8'))) as Record<string, unknown>;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'bad';
	}
}

async function readDotEnvSafe(root: string): Promise<Map<string, string>> {
	const dotEnvPath = path.join(root, '.env');
	try {
		return parseDotEnv(await fs.readFile(dotEnvPath, 'utf8'), (n) => process.env[n]);
	} catch {
		return new Map();
	}
}

async function infobaseLink(root: string, envMap: Map<string, string>): Promise<ProfileLink> {
	const title = 'Информационная база';
	const linksFile = infobaseLinksFilePath(root);
	const parsedLinks = await readJsonFile(linksFile);
	const linksCount =
		parsedLinks !== 'missing' && parsedLinks !== 'bad' && Array.isArray(parsedLinks['links'])
			? parsedLinks['links'].length
			: 0;
	const envConn =
		envMap.get('DEV_IB_CONNECTION') ?? envMap.get('IB_CONNECTION') ?? envMap.get('ONEC_IB_CONNECTION');
	const lines: string[] = [];
	if (linksCount > 0) {
		lines.push(`файл  ${AGT_INFOBASE_LINKS_REL_PATH} (привязок: ${linksCount})`);
	}
	if (envConn?.trim()) {
		lines.push(`.env  DEV_IB_CONNECTION=${envConn.trim()}`);
	}
	if (lines.length === 0) {
		return {
			short: 'IB',
			title,
			ok: false,
			lines: [`нет привязок в ${AGT_INFOBASE_LINKS_REL_PATH} и DEV_IB_CONNECTION в .env`],
		};
	}
	return {
		short: 'IB',
		title,
		ok: true,
		...(linksCount > 0 ? { file: AGT_INFOBASE_LINKS_REL_PATH } : {}),
		lines,
	};
}

async function vanessaLink(root: string, envMap: Map<string, string>, settingPath: string): Promise<ProfileLink> {
	const title = 'Vanessa';
	const explicit = settingPath || envMap.get('VANESSA_SETTINGS_PATH')?.trim() || '';
	const candidate =
		explicit || ((await fileExists(path.join(root, 'tools', 'VAParams.json'))) ? 'tools/VAParams.json' : '');
	if (!candidate) {
		return {
			short: 'VA',
			title,
			ok: true,
			lines: ['прямой запуск без VAParams.json (конфиг генерируется на лету)'],
		};
	}
	const parsed = await readJsonFile(resolveConfigPath(candidate, root));
	if (parsed === 'missing') {
		return { short: 'VA', title, ok: false, file: candidate, lines: [`файл  ${candidate}`, 'файл не найден'] };
	}
	if (parsed === 'bad') {
		return { short: 'VA', title, ok: false, file: candidate, lines: [`файл  ${candidate}`, 'файл не разобран'] };
	}
	const target = vanessaReportSpec(parsed);
	return target
		? { short: 'VA', title, ok: true, file: candidate, lines: [`файл  ${candidate}`, `отчёт  ${target.path}`] }
		: { short: 'VA', title, ok: true, file: candidate, lines: [`файл  ${candidate}`] };
}

async function yaxunitLink(root: string, envMap: Map<string, string>, settingPath: string): Promise<ProfileLink> {
	const title = 'YAxUnit';
	const explicit = settingPath || envMap.get('YAXUNIT_CONFIG_PATH')?.trim() || '';
	const candidate =
		explicit || ((await fileExists(path.join(root, 'tools', 'yaxunit.json'))) ? 'tools/yaxunit.json' : '');
	if (!candidate) {
		return {
			short: 'YAxUnit',
			title,
			ok: true,
			lines: ['прямой запуск (конфиг и отчёт создаются во временном каталоге прогона)'],
		};
	}
	const parsed = await readJsonFile(resolveConfigPath(candidate, root));
	if (parsed === 'missing') {
		return {
			short: 'YAxUnit',
			title,
			ok: false,
			file: candidate,
			lines: [`файл  ${candidate}`, 'файл не найден'],
		};
	}
	if (parsed === 'bad') {
		return {
			short: 'YAxUnit',
			title,
			ok: false,
			file: candidate,
			lines: [`файл  ${candidate}`, 'файл не разобран'],
		};
	}
	const report =
		typeof parsed['reportPath'] === 'string' && parsed['reportPath'].length > 0 ? parsed['reportPath'] : undefined;
	return {
		short: 'YAxUnit',
		title,
		ok: true,
		file: candidate,
		lines: report ? [`файл  ${candidate}`, `отчёт  ${report}`] : [`файл  ${candidate}`],
	};
}

async function syntaxLink(
	root: string,
	envMap: Map<string, string>,
	settingPath: string,
	outPath: string
): Promise<ProfileLink> {
	const title = 'Синтаксический контроль';
	const configured =
		settingPath || envMap.get('SYNTAX_CHECK_JUNIT_PATH')?.trim() || path.join(outPath, 'syntax-check', 'junit.xml');
	const abs = resolveConfigPath(configured, root);
	const exists = await fileExists(abs);
	return {
		short: 'синтаксис',
		title,
		ok: true,
		lines: [exists ? `отчёт  ${configured}` : `ожидаемый отчёт  ${configured}`],
	};
}

/**
 * Асинхронно проверяет связи конфигурации запуска и тестов проекта (`0 sync_fs`).
 */
export async function profileLinks(root: string, settings?: ProfileLinksSettings): Promise<ProfileLink[]> {
	const envMap = await readDotEnvSafe(root);
	const resolved = settings ?? readWorkspaceProfileSettings(root);
	return [
		await infobaseLink(root, envMap),
		await vanessaLink(root, envMap, resolved.vanessaSettings?.trim() ?? ''),
		await yaxunitLink(root, envMap, resolved.yaxunitConfig?.trim() ?? ''),
		await syntaxLink(
			root,
			envMap,
			resolved.syntaxCheckJunitPath?.trim() ?? '',
			resolved.outPath?.trim() || DEFAULT_PATHS.out
		),
	];
}

function shownProfilePath(file: string): string {
	if (path.isAbsolute(file) || file.startsWith('.') || file.includes('/') || file.includes('\\')) {
		return file;
	}
	return `./${file}`;
}

function yellow(text: string): string {
	return `\u001b[33m${text}\u001b[0m`;
}

function tone(text: string, ok: boolean): string {
	return ok ? text : yellow(text);
}

function paint(ok: boolean): string {
	return ok ? '\u001b[32mесть\u001b[0m' : yellow('нет');
}

function linkBranch(link: ProfileLink, last: boolean): string[] {
	const branch = last ? '  └─ ' : '  ├─ ';
	const pad = last ? '     ' : '  │  ';
	const head = `${tone(`${branch}${link.title}`, link.ok)}  ${paint(link.ok)}`;
	return [
		head,
		...link.lines.map((line, index) => {
			const mark = index === link.lines.length - 1 ? '└─ ' : '├─ ';
			return tone(`${pad}${mark}${line}`, link.ok);
		}),
	];
}

/** Текст проверки связей для терминала задачи. */
export function formatProfileLinks(title: string, links: readonly ProfileLink[]): string {
	const lines = [shownProfilePath(title)];
	for (let index = 0; index < links.length; index++) {
		lines.push(...linkBranch(links[index], index === links.length - 1));
	}
	return lines.join('\n');
}

function shortOf(id: (typeof LINK_ORDER)[number]): string {
	switch (id) {
		case 'vanessa':
			return 'VA';
		case 'yaxunit':
			return 'YAxUnit';
		case 'syntax-check':
			return 'синтаксис';
		default: {
			const unknown: never = id;
			return unknown;
		}
	}
}

/** Служебные файлы фреймворков прогона для первой строки вывода. */
export function serviceFileClauses(links: readonly ProfileLink[], ids: readonly string[]): string[] {
	const wanted = new Set(ids);
	return LINK_ORDER
		.filter((id) => wanted.has(id))
		.map((id) => links.find((link) => link.short === shortOf(id)))
		.filter((link): link is ProfileLink => link !== undefined && link.file !== undefined)
		.map((link) => `${link.title}: ${link.file}`);
}

/** Откуда брать ИБ и окружение для первой строки прогона. */
export interface LaunchPrefaceSource {
	launchSummary(): {
		infobaseName?: string;
		connect?: string;
		envId?: string;
		envFiles: readonly string[];
		platformVersion?: string;
	};
	activeEnvironment(): { id?: string; files: readonly string[]; variables: Record<string, string> };
}

/**
 * Первая строка прогона: выбранная ИБ, служебные файлы фреймворков и окружение.
 */
export async function formatLaunchPreface(
	source: LaunchPrefaceSource,
	root: string,
	ids: readonly string[]
): Promise<string> {
	const watched = ids.filter((id) => (REPORT_FRAMEWORKS as readonly string[]).includes(id));
	const summary = source.launchSummary();
	const environment = source.activeEnvironment();
	const parts: string[] = [];

	const ibDisplay = summary.infobaseName ?? summary.connect;
	if (ibDisplay) {
		parts.push(`ИБ: ${ibDisplay}`);
	}
	if (watched.length > 0) {
		const links = await profileLinks(root);
		parts.push(...serviceFileClauses(links, watched));
	}
	if (environment.files.length > 0) {
		const names = Object.keys(environment.variables);
		const label = environmentLabel(environment.id, [...environment.files]);
		const listed = environment.files.join(', ');
		parts.push(`окружение: ${label} (${listed}${names.length > 0 ? `: ${names.join(', ')}` : ''})`);
	}
	const text = parts.join('; ');
	return text === '' ? '' : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
