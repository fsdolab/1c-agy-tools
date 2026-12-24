/**
 * Чистый Node-сканер раскладки проектов 1С (0 импортов `vscode`, 0 `sync_fs` в `resolveProjectLayout` и `scanOneCProjectsAsync`):
 * - поиск конфигурации, расширений (включая Схему B `cfg/` + `cfe/<slug>/` и тестовые каталоги),
 *   внешних обработок/отчётов (EDT и Конфигуратор) и подпроектов;
 * - кэш `CacheEntry` + `WalkChange` (`readSettledLayout`) + граф сброса `invalidateProjectLayout*`
 *   с аддитивной проверкой `mtimeMs` каталога;
 * - определение вида проекта (`projectKind`), области конфигурации (`configurationScope`),
 *   относительных путей (`projectPaths`, `detectedSourceDirs`), структуры (`PROJECT_STRUCTURE`),
 *   уровня записи настроек (`writesToWorkspaceFolder`) и временного каталога EDT (`edtTemporaryDir`).
 *
 * @module workspace/layoutScanner
 */

import { createHash } from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_PATHS, DEFAULT_TESTING, TESTS_SUBDIRS, testsSubPath } from '../runtime/conventions';
import { AGT_INFOBASE_LINKS_REL_PATH, PROJECT_STATE_DIR } from '../projectStateDir';
import { parseDotEnv } from '../runtime/envConfigStore';

// ---------------------------------------------------------------------------
// Core layout types & constants
// ---------------------------------------------------------------------------

/** Формат исходного кода. */
export type SourceFormat = 'designer' | 'edt';

/** Корень конфигурации или расширения. */
export interface SourceRoot {
	/** Каталог, который передаётся инструментам (rootProject, сборка, EDT). */
	dir: string;
	format: SourceFormat;
	/** Имя из метаданных; у конфигурации может быть пустым. */
	name: string;
	/** Свойство Version из заголовка; пусто, если его там нет. */
	version?: string;
	/** Расширение конфигурации, а не сама конфигурация. */
	isExtension: boolean;
}

/** Вид внешнего объекта. */
export type ExternalKind = 'processor' | 'report';

/** Корень внешней обработки или отчёта. */
export interface ExternalRoot {
	/**
	 * Каталог, который передаётся инструментам: у выгрузки конфигуратора каталог
	 * объекта с `<Имя>.xml` в корне, у EDT каталог проекта.
	 */
	dir: string;
	format: SourceFormat;
	kind: ExternalKind;
	/** Имя объекта: у выгрузки конфигуратора имя каталога. */
	name: string;
	/** Имя описания без расширения: в выгрузке конфигуратора оно бывает названо не как каталог. */
	file: string;
}

/** Раскладка рабочей области. */
export interface ProjectLayout {
	configuration?: SourceRoot;
	/** Расширения решения: все, что не под каталогом тестов, вместе с расширениями подпроектов. */
	extensions: SourceRoot[];
	/** Тестовые расширения: под каталогом `tests`. */
	testExtensions: SourceRoot[];
	/** Прочие конфигурации рабочей области: мультирут и соседние проекты в формате EDT. */
	others: SourceRoot[];
	/** Внешние обработки решения. */
	processors: ExternalRoot[];
	/** Внешние отчёты решения. */
	reports: ExternalRoot[];
	/** Тестовые обработки и отчёты: под каталогом `tests`. */
	testProcessors: ExternalRoot[];
	/** Каталоги проектов EDT с внешними обработками и отчётами. */
	externals: string[];
	/** Подпроекты ниже корня в порядке обхода. */
	subProjects: string[];
}

/** Файл-маркер формата конфигуратора. */
const DESIGNER_MARKER = 'Configuration.xml';

/** Файл-маркер формата EDT относительно корня проекта. */
const EDT_MARKER = path.join('src', 'Configuration', 'Configuration.mdo');

/** Каталоги внешних обработок и отчётов в проекте EDT. */
export const EDT_EXTERNAL_DIRECTORIES: Readonly<Record<ExternalKind, string>> = {
	processor: 'ExternalDataProcessors',
	report: 'ExternalReports',
};

/** Каталоги, в которые обход не заходит: пакеты и результаты сборок; скрытые каталоги пропускаются все. */
const SKIP_DIRECTORIES = new Set(['node_modules', 'oscript_modules', 'Ext', 'out', 'dist', 'target', 'coverage']);

/** Размер читаемого заголовка файла метаданных. */
const HEAD_SIZE = 16384;

/** Официальные природы проектов 1C:EDT из `.project`. */
export const EDT_V8_NATURES = [
	'com._1c.g5.v8.dt.core.V8ConfigurationNature',
	'com._1c.g5.v8.dt.core.V8ExtensionNature',
	'com._1c.g5.v8.dt.core.V8ExternalObjectsNature',
] as const;

export type EdtProjectNature = 'configuration' | 'extension' | 'externalObjects';

/** Сведения о проекте 1C:EDT из `.project` и `DT-INF/PROJECT.PMF`. */
export interface EdtProjectMetadata {
	readonly projectName?: string;
	readonly natures: readonly EdtProjectNature[];
	readonly runtimeVersion?: string;
	readonly baseProject?: string;
	readonly hasEdtNature: boolean;
	readonly hasManifest: boolean;
}

const PMF_REL_PATH = path.join('DT-INF', 'PROJECT.PMF');

function mapEdtNature(raw: string): EdtProjectNature | undefined {
	const trimmed = raw.trim();
	if (trimmed === 'com._1c.g5.v8.dt.core.V8ConfigurationNature' || trimmed === 'V8ConfigurationNature') {
		return 'configuration';
	}
	if (trimmed === 'com._1c.g5.v8.dt.core.V8ExtensionNature' || trimmed === 'V8ExtensionNature') {
		return 'extension';
	}
	if (trimmed === 'com._1c.g5.v8.dt.core.V8ExternalObjectsNature' || trimmed === 'V8ExternalObjectsNature') {
		return 'externalObjects';
	}
	return undefined;
}

/** Разбирает `.project` (Eclipse / 1C:EDT) и извлекает имя проекта и природы V8. */
export function parseDotProjectXml(xml: string): {
	readonly projectName?: string;
	readonly natures: readonly EdtProjectNature[];
	readonly hasEdtNature: boolean;
} {
	const nameMatch =
		xml.match(/<projectDescription\b[^>]*>[\s\S]*?<name>([^<]+)<\/name>/i) ?? xml.match(/<name>([^<]+)<\/name>/i);
	const projectName = nameMatch?.[1]?.trim() || undefined;
	const natures: EdtProjectNature[] = [];
	const seen = new Set<EdtProjectNature>();
	for (const match of xml.matchAll(/<nature>([^<]+)<\/nature>/gi)) {
		const mapped = mapEdtNature(match[1] ?? '');
		if (mapped && !seen.has(mapped)) {
			seen.add(mapped);
			natures.push(mapped);
		}
	}
	return { projectName, natures, hasEdtNature: natures.length > 0 };
}

/** Разбирает `DT-INF/PROJECT.PMF` и извлекает `Runtime-Version` и `Base-Project`. */
export function parseProjectPmf(pmf: string): {
	readonly runtimeVersion?: string;
	readonly baseProject?: string;
} {
	let runtimeVersion: string | undefined;
	let baseProject: string | undefined;
	for (const rawLine of pmf.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) {
			continue;
		}
		const colon = line.indexOf(':');
		if (colon <= 0) {
			continue;
		}
		const key = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		if (!value) {
			continue;
		}
		if (key === 'runtime-version') {
			runtimeVersion = value;
		} else if (key === 'base-project') {
			baseProject = value;
		}
	}
	return { runtimeVersion, baseProject };
}

async function fileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

/** Синхронно читает `.project` и `DT-INF/PROJECT.PMF` каталога проекта 1C:EDT. */
export function readEdtProjectMetadataSync(directory: string): EdtProjectMetadata | undefined {
	let dotProjectRaw: string | undefined;
	let pmfRaw: string | undefined;
	try {
		dotProjectRaw = fssync.readFileSync(path.join(directory, '.project'), 'utf8');
	} catch {
		dotProjectRaw = undefined;
	}
	try {
		pmfRaw = fssync.readFileSync(path.join(directory, PMF_REL_PATH), 'utf8');
	} catch {
		pmfRaw = undefined;
	}
	if (dotProjectRaw === undefined && pmfRaw === undefined) {
		return undefined;
	}
	const dot = dotProjectRaw !== undefined ? parseDotProjectXml(dotProjectRaw) : { natures: [], hasEdtNature: false };
	const pmf = pmfRaw !== undefined ? parseProjectPmf(pmfRaw) : {};
	return {
		...(dot.projectName ? { projectName: dot.projectName } : {}),
		natures: dot.natures,
		...(pmf.runtimeVersion ? { runtimeVersion: pmf.runtimeVersion } : {}),
		...(pmf.baseProject ? { baseProject: pmf.baseProject } : {}),
		hasEdtNature: dot.hasEdtNature,
		hasManifest: pmfRaw !== undefined,
	};
}

/** Асинхронно читает `.project` и `DT-INF/PROJECT.PMF` каталога проекта 1C:EDT (0 `sync_fs`). */
export async function readEdtProjectMetadata(directory: string): Promise<EdtProjectMetadata | undefined> {
	const [dotProjectRaw, pmfRaw] = await Promise.all([
		fs.readFile(path.join(directory, '.project'), 'utf8').catch(() => undefined),
		fs.readFile(path.join(directory, PMF_REL_PATH), 'utf8').catch(() => undefined),
	]);
	if (dotProjectRaw === undefined && pmfRaw === undefined) {
		return undefined;
	}
	const dot = dotProjectRaw !== undefined ? parseDotProjectXml(dotProjectRaw) : { natures: [], hasEdtNature: false };
	const pmf = pmfRaw !== undefined ? parseProjectPmf(pmfRaw) : {};
	return {
		...(dot.projectName ? { projectName: dot.projectName } : {}),
		natures: dot.natures,
		...(pmf.runtimeVersion ? { runtimeVersion: pmf.runtimeVersion } : {}),
		...(pmf.baseProject ? { baseProject: pmf.baseProject } : {}),
		hasEdtNature: dot.hasEdtNature,
		hasManifest: pmfRaw !== undefined,
	};
}

/** Есть ли в каталоге явные проектные файлы EDT (`DT-INF/PROJECT.PMF` или `.project` с V8-природой). */
export function hasEdtProjectFilesSync(directory: string): boolean {
	if (fssync.existsSync(path.join(directory, PMF_REL_PATH))) {
		return true;
	}
	try {
		const raw = fssync.readFileSync(path.join(directory, '.project'), 'utf8');
		return parseDotProjectXml(raw).hasEdtNature;
	} catch {
		return false;
	}
}

/** Асинхронно проверяет наличие проектных файлов EDT (`DT-INF/PROJECT.PMF` или `.project` с V8-природой, 0 `sync_fs`). */
export async function hasEdtProjectFiles(directory: string): Promise<boolean> {
	if (await fileExistsAsync(path.join(directory, PMF_REL_PATH))) {
		return true;
	}
	try {
		const raw = await fs.readFile(path.join(directory, '.project'), 'utf8');
		return parseDotProjectXml(raw).hasEdtNature;
	} catch {
		return false;
	}
}

/** Есть ли в каталоге исходники 1C:EDT (`src/Configuration/Configuration.mdo` или `src/ExternalDataProcessors|ExternalReports`). */
export function hasEdtSourceMarkersSync(directory: string): boolean {
	if (fssync.existsSync(path.join(directory, EDT_MARKER))) {
		return true;
	}
	return Object.values(EDT_EXTERNAL_DIRECTORIES).some((kindDirectory) => {
		const objects = path.join(directory, 'src', kindDirectory);
		try {
			return fssync
				.readdirSync(objects, { withFileTypes: true })
				.some((entry) => entry.isDirectory() && fssync.existsSync(path.join(objects, entry.name, `${entry.name}.mdo`)));
		} catch {
			return false;
		}
	});
}

/** Асинхронно проверяет наличие исходников 1C:EDT (`src/Configuration/Configuration.mdo` или `src/ExternalDataProcessors|ExternalReports`, 0 `sync_fs`). */
export async function hasEdtSourceMarkers(directory: string): Promise<boolean> {
	if (await fileExistsAsync(path.join(directory, EDT_MARKER))) {
		return true;
	}
	for (const kindDirectory of Object.values(EDT_EXTERNAL_DIRECTORIES)) {
		const objects = path.join(directory, 'src', kindDirectory);
		let entries: fssync.Dirent[];
		try {
			entries = await fs.readdir(objects, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!entry.isDirectory()) {
				continue;
			}
			if (await fileExistsAsync(path.join(objects, entry.name, `${entry.name}.mdo`))) {
				return true;
			}
		}
	}
	return false;
}

// ---------------------------------------------------------------------------
// Layout cache & configuration hooks
// ---------------------------------------------------------------------------

/** Имя каталога тестов из настроек. */
let testsDirectory: (root?: string) => string = () => DEFAULT_TESTING.directoryName;

/** Задаёт источник имени каталога тестов. */
export function setTestsDirectory(provider: (root?: string) => string): void {
	testsDirectory = provider;
	cache.clear();
}

/** Имя каталога тестов: пустая настройка значит имя по умолчанию. */
export function testsDirectoryName(root?: string): string {
	const name = testsDirectory(root).trim();
	return name.length > 0 ? name : DEFAULT_TESTING.directoryName;
}

/** Каталоги, которые обход пропускает сверх встроенных: каталог сборки и исключения артефактов. */
let extraExclusions: (root: string) => readonly string[] = () => [];

/** Задаёт источник дополнительных исключений обхода. */
export function setLayoutExclusions(provider: (root: string) => readonly string[]): void {
	extraExclusions = provider;
	cache.clear();
}

/** Каталоги вне обхода корня: вложенные папки рабочей области. */
let boundaries: (root: string) => readonly string[] = () => [];

/** Задаёт источник границ обхода. */
export function setLayoutBoundaries(provider: (root: string) => readonly string[]): void {
	boundaries = provider;
	cache.clear();
}

/** Ключ каталога для сравнения и кэшей: абсолютный путь, на Windows без учёта регистра. */
export function directoryKey(directory: string): string {
	const resolved = path.resolve(directory);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Есть ли в относительном пути сегмент, в который обход не заходит. */
function hasSkippedSegment(relative: string, skip: ReadonlySet<string>): boolean {
	return relative.split(/[\\/]/).some((segment) => segment.startsWith('.') || SKIP_DIRECTORIES.has(segment) || skip.has(segment));
}

/**
 * Лежит ли каталог там, куда обход корня не заходит: вне корня, в скрытом или
 * пропускаемом каталоге, в исключении из настроек, за границей обхода.
 */
export function isExcludedFromLayout(root: string, directory: string): boolean {
	const top = path.resolve(root);
	const relative = path.relative(top, path.resolve(directory));
	if (relative === '') {
		return false;
	}
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return true;
	}
	if (hasSkippedSegment(relative, new Set(extraExclusions(top)))) {
		return true;
	}
	const rootKey = directoryKey(top);
	return boundaries(top).some((boundary) => directoryKey(boundary) !== rootKey && sameOrUnder(directory, boundary));
}

const AGY_ENV_PROJECT_KEYS = ['EDT_PROJECT_SRC', 'DEV_IB_CONNECTION', 'SYNC_CFG_EDT_DIR', 'SYNC_EXT_EDT_DIR'] as const;

function dotEnvHasProjectKey(raw: string): boolean {
	const parsed = parseDotEnv(raw);
	return AGY_ENV_PROJECT_KEYS.some((key) => {
		const value = parsed.get(key);
		return value !== undefined && value.trim().length > 0;
	});
}

/** Есть ли в каталоге нативные маркеры AGY/1C (`.agt/infobase-links.json` или `.env` с `EDT_PROJECT_SRC`/`DEV_IB_CONNECTION`). */
export function hasAgyProjectMarkersSync(directory: string): boolean {
	if (fssync.existsSync(path.join(directory, AGT_INFOBASE_LINKS_REL_PATH))) {
		return true;
	}
	try {
		const raw = fssync.readFileSync(path.join(directory, '.env'), 'utf8');
		return dotEnvHasProjectKey(raw);
	} catch {
		return false;
	}
}

/** Асинхронно проверяет наличие маркеров AGY/1C (`.agt/infobase-links.json` или `.env` с `EDT_PROJECT_SRC`/`DEV_IB_CONNECTION`, 0 `sync_fs`). */
export async function hasAgyProjectMarkers(directory: string): Promise<boolean> {
	if (await fileExistsAsync(path.join(directory, AGT_INFOBASE_LINKS_REL_PATH))) {
		return true;
	}
	try {
		const raw = await fs.readFile(path.join(directory, '.env'), 'utf8');
		return dotEnvHasProjectKey(raw);
	} catch {
		return false;
	}
}

/** Есть ли в каталоге исходники выгрузки Конфигуратора (`Configuration.xml` или `src/cf/Configuration.xml`). */
export function hasDesignerSourceMarkersSync(directory: string): boolean {
	return (
		fssync.existsSync(path.join(directory, DESIGNER_MARKER)) ||
		fssync.existsSync(path.join(directory, 'src', 'cf', DESIGNER_MARKER))
	);
}

/** Асинхронно проверяет наличие исходников выгрузки Конфигуратора (`Configuration.xml` или `src/cf/Configuration.xml`, 0 `sync_fs`). */
export async function hasDesignerSourceMarkers(directory: string): Promise<boolean> {
	if (await fileExistsAsync(path.join(directory, DESIGNER_MARKER))) {
		return true;
	}
	return fileExistsAsync(path.join(directory, 'src', 'cf', DESIGNER_MARKER));
}

function readHeadSync(file: string): string | undefined {
	let handle: number | undefined;
	try {
		handle = fssync.openSync(file, 'r');
		const buffer = Buffer.alloc(HEAD_SIZE);
		const bytesRead = fssync.readSync(handle, buffer, 0, HEAD_SIZE, 0);
		return buffer.subarray(0, bytesRead).toString('utf8');
	} catch {
		return undefined;
	} finally {
		if (handle !== undefined) {
			fssync.closeSync(handle);
		}
	}
}

/** Останавливается ли обход на каталоге (синхронная проверка для watch/reachability). */
export function stopsLayoutWalk(directory: string): boolean {
	const marker = markerIn(directory);
	if (marker && readHeadSync(marker.file) !== undefined) {
		return true;
	}
	let entries: fssync.Dirent[];
	try {
		entries = fssync.readdirSync(directory, { withFileTypes: true });
	} catch {
		return true;
	}
	const descriptions = entries
		.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.xml'))
		.map((entry) => entry.name)
		.filter((file) => externalKindOfHead(readHeadSync(path.join(directory, file)) ?? '') !== undefined);
	if (descriptions.length === 1 || descriptions.includes(`${path.basename(directory)}.xml`)) {
		return true;
	}
	return Object.values(EDT_EXTERNAL_DIRECTORIES).some((kindDirectory) => {
		const objects = path.join(directory, 'src', kindDirectory);
		try {
			return fssync
				.readdirSync(objects, { withFileTypes: true })
				.some((entry) => entry.isDirectory() && fssync.existsSync(path.join(objects, entry.name, `${entry.name}.mdo`)));
		} catch {
			return false;
		}
	});
}

/** Маркер в каталоге; undefined — исходного кода тут нет. */
export function markerIn(directory: string): { format: SourceFormat; file: string } | undefined {
	const designer = path.join(directory, DESIGNER_MARKER);
	if (fssync.existsSync(designer)) {
		return { format: 'designer', file: designer };
	}
	const edt = path.join(directory, EDT_MARKER);
	if (fssync.existsSync(edt)) {
		return { format: 'edt', file: edt };
	}
	return undefined;
}

async function markerInAsync(directory: string): Promise<{ format: SourceFormat; file: string } | undefined> {
	const designer = path.join(directory, DESIGNER_MARKER);
	if (await fileExistsAsync(designer)) {
		return { format: 'designer', file: designer };
	}
	const edt = path.join(directory, EDT_MARKER);
	if (await fileExistsAsync(edt)) {
		return { format: 'edt', file: edt };
	}
	return undefined;
}

/** Имя, версия и признак расширения из заголовка файла метаданных. */
export function describeMarker(head: string, format: SourceFormat): { name: string; version: string; isExtension: boolean } {
	const isExtension =
		format === 'designer'
			? /<ObjectBelonging>/i.test(head)
			: /<objectBelonging>/.test(head) || /namePrefix/.test(head);
	const name =
		format === 'designer'
			? head.match(/<Name>([^<]+)<\/Name>/)?.[1] ?? ''
			: head.match(/<name>([^<]+)<\/name>/)?.[1] ?? '';
	const version =
		format === 'designer'
			? head.match(/<Version>([^<]*)<\/Version>/)?.[1] ?? ''
			: head.match(/<version>([^<]*)<\/version>/)?.[1] ?? '';
	return { name: name.trim(), version: version.trim(), isExtension };
}

/** Вид внешнего объекта по заголовку его описания в выгрузке конфигуратора. */
export function externalKindOfHead(head: string): ExternalKind | undefined {
	if (/<(?:[\w.-]+:)?ExternalDataProcessor[\s>]/.test(head)) {
		return 'processor';
	}
	if (/<(?:[\w.-]+:)?ExternalReport[\s>]/.test(head)) {
		return 'report';
	}
	return undefined;
}

/** Тот же каталог или каталог внутри него; на Windows регистр не важен. */
export function sameOrUnder(directory: string, root: string): boolean {
	const relative = path.relative(path.resolve(root), path.resolve(directory));
	if (relative === '') {
		return true;
	}
	return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Корень раскладки, которому принадлежит каталог: сам корень или каталог внутри него. */
export function rootOfDirectory(layout: ProjectLayout, directory: string): SourceRoot | undefined {
	const roots = [
		...(layout.configuration ? [layout.configuration] : []),
		...layout.others,
		...layout.extensions,
		...layout.testExtensions,
	];
	let found: SourceRoot | undefined;
	for (const root of roots) {
		if (sameOrUnder(directory, root.dir) && (!found || root.dir.length > found.dir.length)) {
			found = root;
		}
	}
	return found;
}

/** Каталог проекта 1С:EDT: конфигурация, расширение или проект внешних объектов. */
export function isEdtProject(directory: string): boolean {
	return (
		markerIn(directory)?.format === 'edt' ||
		hasEdtProjectFilesSync(directory) ||
		hasEdtSourceMarkersSync(directory) ||
		(fssync.existsSync(path.join(directory, '.project')) &&
			fssync.existsSync(path.join(directory, 'DT-INF', 'PROJECT.PMF')))
	);
}

/** Ближайший проект EDT, внутри которого лежит каталог, не выше корня рабочей области. */
export function enclosingEdtProject(workspaceRoot: string, directory: string): string | undefined {
	const top = path.resolve(workspaceRoot);
	let current = path.resolve(directory);
	while (sameOrUnder(current, top)) {
		if (isEdtProject(current)) {
			return current;
		}
		const parent = path.dirname(current);
		if (parent === current) {
			break;
		}
		current = parent;
	}
	return undefined;
}

/** Файл описания конфигурации или расширения. */
export function sourceEntry(root: SourceRoot): string {
	return path.join(root.dir, root.format === 'designer' ? DESIGNER_MARKER : EDT_MARKER);
}

/** Каталог внешнего объекта: у выгрузки конфигуратора сам корень, у EDT каталог объекта внутри проекта. */
export function externalDirectory(root: ExternalRoot): string {
	return root.format === 'designer'
		? root.dir
		: path.join(root.dir, 'src', EDT_EXTERNAL_DIRECTORIES[root.kind], root.name);
}

/** Файл описания внешнего объекта. */
export function externalEntry(root: ExternalRoot): string {
	return path.join(externalDirectory(root), root.format === 'designer' ? `${root.file}.xml` : `${root.file}.mdo`);
}

async function readHead(file: string): Promise<string | undefined> {
	try {
		const handle = await fs.open(file, 'r');
		try {
			const buffer = Buffer.alloc(HEAD_SIZE);
			const { bytesRead } = await handle.read(buffer, 0, HEAD_SIZE, 0);
			return buffer.subarray(0, bytesRead).toString('utf8');
		} finally {
			await handle.close();
		}
	} catch {
		return undefined;
	}
}

async function readRoot(directory: string): Promise<SourceRoot | undefined> {
	const marker = await markerInAsync(directory);
	if (!marker) {
		return undefined;
	}
	const head = await readHead(marker.file);
	if (head === undefined) {
		return undefined;
	}
	const { name, version, isExtension } = describeMarker(head, marker.format);
	const normalizedVersion = version.trim() || undefined;
	return {
		dir: directory,
		format: marker.format,
		name,
		...(normalizedVersion !== undefined ? { version: normalizedVersion } : {}),
		isExtension,
	};
}

async function designerExternal(
	directory: string,
	name: string,
	entries: readonly fssync.Dirent[]
): Promise<ExternalRoot | undefined> {
	const files = entries
		.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.xml'))
		.map((entry) => entry.name)
		.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
	const found: ExternalRoot[] = [];
	for (const file of files) {
		const kind = externalKindOfHead((await readHead(path.join(directory, file))) ?? '');
		if (!kind) {
			continue;
		}
		const root: ExternalRoot = { dir: directory, format: 'designer', kind, name, file: path.basename(file, '.xml') };
		if (file === `${name}.xml`) {
			return root;
		}
		found.push(root);
	}
	return found.length === 1 ? found[0] : undefined;
}

async function readExternals(directory: string, entries: readonly fssync.Dirent[]): Promise<ExternalRoot[]> {
	const name = path.basename(directory);
	const designer = await designerExternal(directory, name, entries);
	if (designer) {
		return [designer];
	}

	const found: ExternalRoot[] = [];
	for (const kind of Object.keys(EDT_EXTERNAL_DIRECTORIES) as ExternalKind[]) {
		const objects = path.join(directory, 'src', EDT_EXTERNAL_DIRECTORIES[kind]);
		let childEntries: fssync.Dirent[];
		try {
			childEntries = await fs.readdir(objects, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of childEntries) {
			if (entry.isDirectory() && (await fileExistsAsync(path.join(objects, entry.name, `${entry.name}.mdo`)))) {
				found.push({ dir: directory, format: 'edt', kind, name: entry.name, file: entry.name });
			}
		}
	}
	return found;
}

interface FoundSubProject {
	dir: string;
	layout?: ProjectLayout;
}

interface Found {
	project: boolean;
	roots: SourceRoot[];
	externals: ExternalRoot[];
	subProjects: FoundSubProject[];
}

const subProjectLayouts = new WeakMap<ProjectLayout, readonly Required<FoundSubProject>[]>();

function subProjectContaining(layout: ProjectLayout, directory: string): Required<FoundSubProject> | undefined {
	return subProjectLayouts.get(layout)?.find((item) => sameOrUnder(directory, item.dir));
}

const subProjectDecisions = new Map<string, boolean>();

/** Забывает решение о каталоге с маркером проекта. */
export function forgetSubProjectDecision(directory: string): void {
	subProjectDecisions.delete(directoryKey(directory));
}

function forgetSubProjectDecisionsForRemoval(removed: string): void {
	const normalized = removed.replace(/\\/g, '/');
	const agyLinksSuffix = `/${AGT_INFOBASE_LINKS_REL_PATH.replace(/\\/g, '/')}`;
	if (normalized.endsWith(agyLinksSuffix)) {
		forgetSubProjectDecision(path.dirname(path.dirname(removed)));
	} else if (path.basename(removed) === '.env' || path.basename(removed) === PROJECT_STATE_DIR) {
		forgetSubProjectDecision(path.dirname(removed));
	}
	const key = directoryKey(removed);
	for (const dir of [...subProjectDecisions.keys()]) {
		if (sameOrUnder(dir, key)) {
			subProjectDecisions.delete(dir);
		}
	}
}

async function walkProjectDirectory(
	root: string,
	skip: ReadonlySet<string>,
	stops: ReadonlySet<string>,
	found: Found
): Promise<void> {
	if (!found.project) {
		found.subProjects.push({ dir: root });
		return;
	}
	const inner: Found = { project: true, roots: [], externals: [], subProjects: [] };
	await walk(root, skip, stops, inner);
	const key = directoryKey(root);
	let isSubProject = subProjectDecisions.get(key);
	if (isSubProject !== true) {
		const hasConfiguration = inner.roots.some((item) => !item.isExtension);
		const isDirectExtension = !hasConfiguration && inner.roots.some((item) => item.isExtension && directoryKey(item.dir) === key);
		const isDirectExternal = !hasConfiguration && inner.externals.some((item) => directoryKey(item.dir) === key);
		isSubProject = hasConfiguration || (!isDirectExtension && !isDirectExternal);
		subProjectDecisions.set(key, isSubProject);
	}
	if (isSubProject) {
		const layout = layoutOfFound(root, inner);
		found.subProjects.push({ dir: root, layout });
		found.roots.push(...layout.extensions);
		return;
	}
	found.roots.push(...inner.roots);
	found.externals.push(...inner.externals);
	found.subProjects.push(...inner.subProjects);
}

function testsInsideConfiguration(root: SourceRoot): string | undefined {
	return root.isExtension ? undefined : path.join(root.dir, testsDirectoryName(root.dir));
}

async function walk(
	root: string,
	skip: ReadonlySet<string>,
	stops: ReadonlySet<string>,
	found: Found,
	top = true
): Promise<void> {
	if (!top && stops.size > 0 && stops.has(directoryKey(root))) {
		return;
	}
	if (!top && (await hasAgyProjectMarkers(root))) {
		await walkProjectDirectory(root, skip, stops, found);
		return;
	}
	const here = await readRoot(root);
	if (here) {
		found.roots.push(here);
		const tests = top ? testsInsideConfiguration(here) : undefined;
		if (tests !== undefined && (await fileExistsAsync(tests))) {
			await walk(tests, skip, stops, found, false);
		}
		if (top) {
			await walkEdtExternalProjects(here.dir, skip, stops, found);
		}
		return;
	}
	let entries: fssync.Dirent[];
	try {
		entries = await fs.readdir(root, { withFileTypes: true });
	} catch {
		return;
	}

	const externals = await readExternals(root, entries);
	if (externals.length > 0) {
		found.externals.push(...externals);
		return;
	}
	entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
	for (const entry of entries) {
		if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRECTORIES.has(entry.name) || skip.has(entry.name)) {
			continue;
		}
		await walk(path.join(root, entry.name), skip, stops, found, false);
	}
}

async function walkEdtExternalProjects(
	projectDir: string,
	skip: ReadonlySet<string>,
	stops: ReadonlySet<string>,
	found: Found
): Promise<void> {
	let entries: fssync.Dirent[];
	try {
		entries = await fs.readdir(projectDir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRECTORIES.has(entry.name) || skip.has(entry.name)) {
			continue;
		}
		const child = path.join(projectDir, entry.name);
		let external = false;
		for (const kindDirectory of Object.values(EDT_EXTERNAL_DIRECTORIES)) {
			if (await fileExistsAsync(path.join(child, 'src', kindDirectory))) {
				external = true;
				break;
			}
		}
		if (external) {
			await walk(child, skip, stops, found, false);
		}
	}
}

/** Лежит ли каталог под каталогом тестов рабочей области. */
export function isTestPath(workspaceRoot: string, directory: string): boolean {
	const relative = path.relative(workspaceRoot, directory);
	if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
		return false;
	}
	const name = testsDirectoryName(workspaceRoot).toLowerCase();
	return relative
		.split(/[\\/]/)
		.slice(0, -1)
		.some((segment) => segment.toLowerCase() === name);
}

/** Самый глубокий общий каталог корней. */
export function commonParent(roots: ReadonlyArray<{ dir: string }>): string | undefined {
	const parents = roots.map((root) => path.normalize(path.dirname(root.dir)).split(path.sep));
	if (parents.length === 0) {
		return undefined;
	}
	const common = parents.reduce((shared, parts) => {
		let length = 0;
		while (length < shared.length && length < parts.length && shared[length] === parts[length]) {
			length += 1;
		}
		return shared.slice(0, length);
	});
	const joined = common.join(path.sep);
	return joined.length > 0 ? joined : undefined;
}

type WalkChange = { removed: string } | { file: string };

const MAX_WALKS = 5;

const EXTERNAL_DESCRIPTION_DEPTH: Readonly<Record<SourceFormat, number>> = { edt: 3, designer: 0 };

interface CacheEntry {
	root: string;
	key: string;
	skip: ReadonlySet<string>;
	stops: ReadonlySet<string>;
	layout: Promise<ProjectLayout>;
	resolved?: ProjectLayout;
	/** Аддитивная подсказка: mtimeMs корневого каталога на момент обхода. */
	rootMtimeMs?: number;
	changes?: WalkChange[];
	stale?: boolean;
}

const cache = new Map<string, CacheEntry>();

/** Забывает разобранную раскладку. */
export function invalidateProjectLayout(workspaceRoot?: string): void {
	if (workspaceRoot === undefined) {
		cache.clear();
		return;
	}
	cache.delete(directoryKey(workspaceRoot));
}

/** Забывает раскладки корней, внутри которых лежит путь. */
export function invalidateProjectLayoutsContaining(target: string): boolean {
	let forgotten = false;
	for (const [key, entry] of [...cache]) {
		if (sameOrUnder(target, entry.root)) {
			cache.delete(key);
			forgotten = true;
		}
	}
	return forgotten;
}

function excludedFromEntry(entry: CacheEntry, directory: string): boolean {
	const relative = path.relative(entry.root, path.resolve(directory));
	if (relative === '') {
		return false;
	}
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return true;
	}
	return hasSkippedSegment(relative, entry.skip) || [...entry.stops].some((stop) => sameOrUnder(directory, stop));
}

function externalDirectoriesOf(layout: ProjectLayout): string[] {
	return externalObjectsOf(layout).map((item) => item.dir);
}

function externalObjectsOf(layout: ProjectLayout): Array<{ dir: string; format: SourceFormat }> {
	return [
		...[...layout.processors, ...layout.reports, ...layout.testProcessors].map((root) => ({ dir: root.dir, format: root.format })),
		...layout.externals.map((dir) => ({ dir, format: 'edt' as const })),
	];
}

function layoutSeesFile(layout: ProjectLayout, file: string): boolean {
	const directory = path.dirname(file);
	const subProject = subProjectContaining(layout, directory);
	if (subProject) {
		return layoutSeesFile(subProject.layout, file);
	}
	if (layout.subProjects.some((dir) => sameOrUnder(directory, dir))) {
		return false;
	}
	const root = rootOfDirectory(layout, directory);
	const tests = root === undefined ? undefined : testsInsideConfiguration(root);
	if (root && !(tests !== undefined && sameOrUnder(directory, tests))) {
		const key = directoryKey(file);
		return key === directoryKey(path.join(root.dir, DESIGNER_MARKER)) || key === directoryKey(path.join(root.dir, EDT_MARKER));
	}
	const external = externalObjectsOf(layout).find((item) => sameOrUnder(directory, item.dir));
	return (
		external === undefined ||
		path.relative(external.dir, directory).split(/[\\/]/).filter((segment) => segment.length > 0).length <=
			EXTERNAL_DESCRIPTION_DEPTH[external.format]
	);
}

function removalImpact(layout: ProjectLayout, target: string): { affected: boolean; projects: boolean } {
	const subProject = subProjectContaining(layout, target);
	if (subProject && directoryKey(subProject.dir) !== directoryKey(target)) {
		return removalImpact(subProject.layout, target);
	}
	const inside = (dir: string) => sameOrUnder(dir, target);
	const configurations = [...(layout.configuration ? [layout.configuration] : []), ...layout.others].map((root) => root.dir);
	const projects = [...configurations, ...layout.subProjects].some(inside);
	const objects = [...layout.extensions, ...layout.testExtensions].map((root) => root.dir);
	return { affected: projects || [...objects, ...externalDirectoriesOf(layout)].some(inside), projects };
}

function walkChangeAffects(layout: ProjectLayout, change: WalkChange): boolean {
	return 'removed' in change ? removalImpact(layout, change.removed).affected : layoutSeesFile(layout, change.file);
}

/** Забывает раскладки корней, обход которых видит файл описания. */
export function invalidateProjectLayoutsForFile(file: string): boolean {
	const resolvedFile = path.resolve(file);
	const directory = path.dirname(resolvedFile);
	let forgotten = false;
	for (const [key, entry] of [...cache]) {
		if (!sameOrUnder(directory, entry.root) || excludedFromEntry(entry, directory)) {
			continue;
		}
		if (!entry.resolved) {
			entry.changes?.push({ file: resolvedFile });
			continue;
		}
		if (layoutSeesFile(entry.resolved, resolvedFile)) {
			cache.delete(key);
			forgotten = true;
		}
	}
	return forgotten;
}

/** Что забыто после удаления или переименования. */
export interface LayoutInvalidation {
	forgotten: boolean;
	projects: boolean;
}

/** Забывает раскладки, которые затронуло удаление или переименование пути. */
export function invalidateProjectLayoutsForRemoval(target: string): LayoutInvalidation {
	const removed = path.resolve(target);
	forgetSubProjectDecisionsForRemoval(removed);
	const result: LayoutInvalidation = { forgotten: false, projects: false };
	for (const [key, entry] of [...cache]) {
		let impact: { affected: boolean; projects: boolean };
		if (sameOrUnder(entry.root, removed)) {
			impact = { affected: true, projects: true };
		} else if (!sameOrUnder(removed, entry.root) || excludedFromEntry(entry, removed)) {
			continue;
		} else if (!entry.resolved) {
			entry.changes?.push({ removed });
			continue;
		} else {
			impact = removalImpact(entry.resolved, removed);
		}
		if (impact.affected) {
			cache.delete(key);
			result.forgotten = true;
			result.projects ||= impact.projects;
		}
	}
	return result;
}

/** То же, что {@link invalidateProjectLayoutsForRemoval}. */
export function invalidateProjectLayoutsAffectedBy(target: string): boolean {
	return invalidateProjectLayoutsForRemoval(target).forgotten;
}

async function readSettledLayout(entry: CacheEntry): Promise<ProjectLayout> {
	for (let walkIndex = 1; ; walkIndex += 1) {
		const changes: WalkChange[] = [];
		entry.changes = changes;
		const [layout, rootStat] = await Promise.all([
			readLayout(entry.root, entry.skip, entry.stops),
			fs.stat(entry.root).catch(() => undefined),
		]);
		entry.changes = undefined;
		const affected = changes.some((change) => walkChangeAffects(layout, change));
		if (!affected || walkIndex === MAX_WALKS) {
			entry.stale = affected;
			entry.resolved = layout;
			entry.rootMtimeMs = rootStat?.mtimeMs;
			return layout;
		}
	}
}

/**
 * Раскладка корня (0 `sync_fs`); повторные вызовы отдают разобранную.
 * Проверяет `mtimeMs` корня как аддитивную подсказку при совпадении ключа.
 */
export function resolveProjectLayout(workspaceRoot: string): Promise<ProjectLayout> {
	const root = path.resolve(workspaceRoot);
	const rootKey = directoryKey(root);
	const exclusions = [...extraExclusions(root)];
	const stops = boundaries(root).map(directoryKey).filter((stop) => stop !== rootKey).sort();
	const key = JSON.stringify([exclusions, testsDirectoryName(root), stops]);
	const cached = cache.get(rootKey);
	if (cached?.key === key && !cached.stale) {
		if (cached.resolved !== undefined && cached.rootMtimeMs !== undefined) {
			return fs.stat(root).then(
				(stat) => {
					if (cache.get(rootKey) === cached && !cached.stale && stat.mtimeMs === cached.rootMtimeMs) {
						return cached.resolved!;
					}
					if (cache.get(rootKey) === cached) {
						cache.delete(rootKey);
					}
					return resolveProjectLayout(workspaceRoot);
				},
				() => {
					if (cache.get(rootKey) === cached) {
						cache.delete(rootKey);
					}
					return resolveProjectLayout(workspaceRoot);
				}
			);
		}
		return cached.layout;
	}

	const entry: CacheEntry = {
		root,
		key,
		skip: new Set(exclusions),
		stops: new Set(stops),
		layout: Promise.resolve()
			.then(() => readSettledLayout(entry))
			.catch((error: unknown) => {
				if (cache.get(rootKey) === entry) {
					cache.delete(rootKey);
				}
				throw error;
			}),
	};
	cache.set(rootKey, entry);
	return entry.layout;
}

async function readLayout(workspaceRoot: string, skip: ReadonlySet<string>, stops: ReadonlySet<string>): Promise<ProjectLayout> {
	const [hasEdtFiles, hasEdtSrc, hasAgy] = await Promise.all([
		hasEdtProjectFiles(workspaceRoot),
		hasEdtSourceMarkers(workspaceRoot),
		hasAgyProjectMarkers(workspaceRoot),
	]);
	const project = hasEdtFiles || hasEdtSrc || hasAgy;
	const found: Found = { project, roots: [], externals: [], subProjects: [] };
	await walk(workspaceRoot, skip, stops, found);
	return layoutOfFound(workspaceRoot, found);
}

function layoutOfFound(workspaceRoot: string, found: Found): ProjectLayout {
	const configurations = found.roots.filter((root) => !root.isExtension);
	const extensions = found.roots.filter((root) => root.isExtension);
	const configuration = configurations[0];
	const test = (root: { dir: string }) => isTestPath(workspaceRoot, root.dir);

	const layout: ProjectLayout = {
		configuration,
		extensions: extensions.filter((root) => !test(root)),
		testExtensions: extensions.filter(test),
		others: configurations.filter((root) => root.dir !== configuration?.dir),
		processors: found.externals.filter((root) => root.kind === 'processor' && !test(root)),
		reports: found.externals.filter((root) => root.kind === 'report' && !test(root)),
		testProcessors: found.externals.filter(test),
		externals: [...new Set(found.externals.filter((root) => root.format === 'edt').map((root) => root.dir))],
		subProjects: found.subProjects.map((item) => item.dir),
	};
	subProjectLayouts.set(
		layout,
		found.subProjects.filter((item): item is Required<FoundSubProject> => item.layout !== undefined)
	);
	return layout;
}

// ---------------------------------------------------------------------------
// Async OneC project scanner (0 sync_fs)
// ---------------------------------------------------------------------------

const METADATA_COLLECTION_DIRS = new Set([
	'AccountingFlags',
	'AccountingRegisters',
	'AccumulationRegisters',
	'Bots',
	'BusinessProcesses',
	'CalculationRegisters',
	'Catalogs',
	'ChartsOfAccounts',
	'ChartsOfCalculationTypes',
	'ChartsOfCharacteristicTypes',
	'CommandGroups',
	'CommonAttributes',
	'CommonCommands',
	'CommonForms',
	'CommonModules',
	'CommonPictures',
	'CommonTemplates',
	'Configuration',
	'Constants',
	'DataProcessors',
	'DefinedTypes',
	'DocumentJournals',
	'DocumentNumerators',
	'Documents',
	'DT-INF',
	'Enums',
	'EventSubscriptions',
	'ExchangePlans',
	'Ext',
	'ExtDimensionAccountingFlags',
	'ExternalDataProcessors',
	'ExternalDataSources',
	'ExternalReports',
	'FilterCriteria',
	'Forms',
	'FunctionalOptions',
	'FunctionalOptionsParameters',
	'HTTPServices',
	'InformationRegisters',
	'IntegrationServices',
	'Interfaces',
	'Languages',
	'Reports',
	'Roles',
	'ScheduledJobs',
	'Sequences',
	'SessionParameters',
	'SettingsStorages',
	'StyleItems',
	'Styles',
	'Subsystems',
	'Tasks',
	'Templates',
	'WebServices',
	'WSReferences',
	'XDTOPackages',
]);

function pathSegmentDepth(p: string): number {
	const normalized = path.normalize(p);
	const parts = normalized.split(path.sep).filter((part) => part.length > 0);
	return parts.length;
}

export interface ScanOneCProjectsOptions {
	readonly maxDepth?: number;
	readonly isIgnored?: (folderName: string) => boolean;
}

/**
 * Асинхронный сканер проектов 1С (0 `sync_fs`).
 * Поддерживает Схему B (`cfg/` + `cfe/<slug>/`), EDT (`.project`, `DT-INF/PROJECT.PMF`, `Configuration.mdo`),
 * Конфигуратор (`Configuration.xml`) и нативные маркеры AGY (`.agt/infobase-links.json`, `.env`).
 */
export async function scanOneCProjectsAsync(
	baseDirs: readonly string[],
	options: ScanOneCProjectsOptions = {}
): Promise<string[]> {
	const maxDepth = options.maxDepth ?? 0;
	const isIgnored = options.isIgnored ?? (() => false);
	const results: string[] = [];
	const seen = new Set<string>();

	const record = (dir: string): void => {
		const normalized = path.normalize(dir);
		const key = directoryKey(normalized);
		if (!seen.has(key)) {
			seen.add(key);
			results.push(normalized);
		}
	};

	const scanDir = async (dir: string, initialDepth: number, inConfigSourceRoot: boolean): Promise<void> => {
		let entries: fssync.Dirent[];
		try {
			entries = await fs.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}

		const hasDesignerRootXml = entries.some((e) => !e.isDirectory() && e.name === DESIGNER_MARKER);
		const hasDotProject = entries.some((e) => !e.isDirectory() && e.name === '.project');
		const hasDotEnv = entries.some((e) => !e.isDirectory() && e.name === '.env');
		const hasAgtDir = entries.some((e) => e.isDirectory() && e.name === '.agt');
		const hasDtInf = entries.some((e) => e.isDirectory() && e.name === 'DT-INF');
		const hasSrcDir = entries.some((e) => e.isDirectory() && e.name === 'src');

		let detectedHere = hasDesignerRootXml;
		let hasSrcMarker = false;

		if (!detectedHere && (hasAgtDir || hasDotEnv)) {
			detectedHere = await hasAgyProjectMarkers(dir);
		}
		if (!detectedHere && hasDtInf) {
			detectedHere = await fileExistsAsync(path.join(dir, PMF_REL_PATH));
		}
		if (!detectedHere && hasDotProject) {
			const xml = await fs.readFile(path.join(dir, '.project'), 'utf8').catch(() => '');
			detectedHere = parseDotProjectXml(xml).hasEdtNature;
		}
		if (hasSrcDir) {
			const [hasEdtCfg, hasDesignerSrcCf, hasEdtExt] = await Promise.all([
				fileExistsAsync(path.join(dir, EDT_MARKER)),
				fileExistsAsync(path.join(dir, 'src', 'cf', DESIGNER_MARKER)),
				hasEdtSourceMarkers(dir),
			]);
			if (hasEdtCfg || hasDesignerSrcCf || hasEdtExt) {
				detectedHere = true;
				hasSrcMarker = true;
			}
		}

		if (detectedHere) {
			record(dir);
		}

		const childSourceRoot = inConfigSourceRoot || hasDesignerRootXml;
		for (const entry of entries) {
			if (!entry.isDirectory()) {
				continue;
			}
			if (entry.name.startsWith('.') || SKIP_DIRECTORIES.has(entry.name) || isIgnored(entry.name)) {
				continue;
			}
			if (METADATA_COLLECTION_DIRS.has(entry.name)) {
				continue;
			}
			if (childSourceRoot && entry.name !== 'cfe') {
				continue;
			}
			if (hasSrcMarker && entry.name === 'src') {
				const cfeDir = path.join(dir, 'src', 'cfe');
				if (await fileExistsAsync(cfeDir)) {
					const cfeDepth = pathSegmentDepth(cfeDir);
					if (maxDepth <= 0 || cfeDepth - initialDepth <= maxDepth) {
						await scanDir(cfeDir, initialDepth, false);
					}
				}
				continue;
			}
			const childPath = path.join(dir, entry.name);
			if (maxDepth > 0 && pathSegmentDepth(childPath) - initialDepth > maxDepth) {
				continue;
			}
			await scanDir(childPath, initialDepth, childSourceRoot && entry.name !== 'cfe');
		}
	};

	for (const rawBase of baseDirs) {
		if (!rawBase) {
			continue;
		}
		try {
			const stat = await fs.stat(rawBase);
			if (!stat.isDirectory()) {
				continue;
			}
		} catch {
			continue;
		}
		const initialDepth = pathSegmentDepth(rawBase);
		await scanDir(rawBase, initialDepth, false);
	}

	results.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
	return results;
}

// ---------------------------------------------------------------------------
// Project kind (absorbed from projectKind.ts)
// ---------------------------------------------------------------------------

/** Вид проекта: формат исходного кода 1С или `onec` без исходного кода. */
export type ProjectKind = SourceFormat | 'onec';

/** Подписи видов проектов. */
export const PROJECT_KIND_LABELS: Readonly<Record<ProjectKind, string>> = {
	designer: 'Конфигуратор',
	edt: 'EDT',
	onec: '1С',
};

/** Все виды проектов. */
export const PROJECT_KINDS: readonly ProjectKind[] = ['designer', 'edt', 'onec'];

/** Проект работает с платформой 1С. */
export function isOneCProjectKind(_kind: ProjectKind): boolean {
	return true;
}

/** Вид проекта по его раскладке. */
export function projectKindOf(layout: ProjectLayout): ProjectKind | undefined {
	const main = [
		...(layout.configuration ? [layout.configuration] : []),
		...layout.extensions,
		...layout.testExtensions,
	];
	if (main.length > 0) {
		return main[0].format;
	}
	const externals = [...layout.processors, ...layout.reports, ...layout.testProcessors];
	if (externals.length > 0) {
		return externals[0].format;
	}
	return undefined;
}

/** Вид проекта в каталоге. */
export async function detectProjectKind(root: string): Promise<ProjectKind | undefined> {
	if (await hasEdtProjectFiles(root)) {
		return 'edt';
	}
	if (await hasEdtSourceMarkers(root)) {
		return 'edt';
	}
	const layout = await resolveProjectLayout(root).catch(() => undefined);
	const fromLayout = layout ? projectKindOf(layout) : undefined;
	if (fromLayout) {
		return fromLayout;
	}
	if (await hasAgyProjectMarkers(root)) {
		return 'onec';
	}
	return undefined;
}

// ---------------------------------------------------------------------------
// Configuration scope (absorbed from activeConfiguration.ts)
// ---------------------------------------------------------------------------

/** Подписи форматов исходного кода. */
export const SOURCE_FORMAT_LABELS: Record<SourceFormat, string> = {
	designer: 'Конфигуратор',
	edt: 'EDT',
};

/** Область работы проекта. */
export interface ConfigurationScope {
	configuration?: SourceRoot;
	extensions: SourceRoot[];
	testExtensions: SourceRoot[];
	extraConfigurations: SourceRoot[];
}

/** Конфигурация проекта, его расширения и лишние конфигурации. */
export async function configurationScope(root: string): Promise<ConfigurationScope> {
	const layout = await resolveProjectLayout(root);
	return {
		configuration: layout.configuration,
		extensions: layout.extensions,
		testExtensions: layout.testExtensions,
		extraConfigurations: layout.others,
	};
}

// ---------------------------------------------------------------------------
// Relative paths & source dirs (absorbed from projectPaths.ts & sourcePaths.ts)
// ---------------------------------------------------------------------------

export const CONVENTIONAL_PATHS = {
	cf: DEFAULT_PATHS.cf,
	cfe: DEFAULT_PATHS.cfe,
	epf: DEFAULT_PATHS.epf,
	erf: DEFAULT_PATHS.erf,
	get tests(): string {
		return testsDirectoryName();
	},
	get testsCfe(): string {
		return testsSubPath(testsDirectoryName(), TESTS_SUBDIRS.cfe);
	},
	get testsEpf(): string {
		return testsSubPath(testsDirectoryName(), TESTS_SUBDIRS.epf);
	},
} as const;

export interface RelativeRoot {
	name: string;
	dir: string;
	format: SourceFormat;
}

export interface RelativeExternal extends RelativeRoot {
	kind: ExternalKind;
	file: string;
}

export interface ProjectPaths {
	configuration?: RelativeRoot;
	extensions: RelativeRoot[];
	testExtensions: RelativeRoot[];
	extensionsContainer?: string;
	testExtensionsContainer?: string;
	processors: RelativeExternal[];
	reports: RelativeExternal[];
	testProcessors: RelativeExternal[];
	processorsContainer?: string;
	reportsContainer?: string;
	testProcessorsContainer?: string;
}

/** Путь в записи раннера: относительно рабочей области, прямые разделители. */
export function runnerPath(workspaceRoot: string, absolute: string): string {
	const relative = path.relative(workspaceRoot, absolute).split(path.sep).join('/');
	return relative.length > 0 ? relative : '.';
}

function insideWorkspace(relative: string): boolean {
	return !relative.startsWith('..') && !path.isAbsolute(relative);
}

function container(workspaceRoot: string, roots: ReadonlyArray<{ dir: string }>): string | undefined {
	const parent = commonParent(roots);
	if (parent === undefined) {
		return undefined;
	}
	const relative = runnerPath(workspaceRoot, parent);
	return relative !== '.' && insideWorkspace(relative) ? relative : undefined;
}

function designerOnly<T extends { format: SourceFormat }>(roots: ReadonlyArray<T>): T[] {
	return roots.filter((root) => root.format === 'designer');
}

function externalContainer(
	workspaceRoot: string,
	roots: ReadonlyArray<{ dir: string; format: SourceFormat }>
): string | undefined {
	const designer = designerOnly(roots);
	if (designer.length > 0) {
		return container(workspaceRoot, designer);
	}
	const parent = commonParent(roots);
	if (parent === undefined) {
		return undefined;
	}
	const relative = runnerPath(workspaceRoot, parent);
	if (insideWorkspace(relative)) {
		return relative;
	}
	const projects = new Set(roots.map((root) => path.resolve(root.dir)));
	return projects.size === 1 ? runnerPath(workspaceRoot, [...projects][0]) : undefined;
}

/** Пути раскладки проекта: его конфигурация, расширения и внешние объекты. */
export async function projectPaths(workspaceRoot: string): Promise<ProjectPaths> {
	const [scope, layout] = await Promise.all([configurationScope(workspaceRoot), resolveProjectLayout(workspaceRoot)]);
	const relative = <T extends { dir: string }>(root: T): T => ({ ...root, dir: runnerPath(workspaceRoot, root.dir) });
	const roots = (items: ReadonlyArray<{ name: string; dir: string; format: SourceFormat }>): RelativeRoot[] =>
		items.map((root) => relative({ name: root.name, dir: root.dir, format: root.format }));
	const externals = (items: typeof layout.processors): RelativeExternal[] =>
		items.map((root) => relative({ name: root.name, dir: root.dir, format: root.format, kind: root.kind, file: root.file }));

	return {
		configuration: scope.configuration
			? relative({ name: scope.configuration.name, dir: scope.configuration.dir, format: scope.configuration.format })
			: undefined,
		extensions: roots(scope.extensions),
		testExtensions: roots(scope.testExtensions),
		extensionsContainer: container(workspaceRoot, designerOnly(scope.extensions)),
		testExtensionsContainer: container(workspaceRoot, designerOnly(scope.testExtensions)),
		processors: externals(layout.processors),
		reports: externals(layout.reports),
		testProcessors: externals(layout.testProcessors),
		processorsContainer: externalContainer(workspaceRoot, layout.processors),
		reportsContainer: externalContainer(workspaceRoot, layout.reports),
		testProcessorsContainer: externalContainer(workspaceRoot, layout.testProcessors),
	};
}

export interface SourceDirs {
	cf: string;
	cfe: string;
	epf: string;
	erf: string;
	cfeDirs: string[];
	epfDirs: string[];
	erfDirs: string[];
}

function externalObjectDir(external: { dir: string; format: SourceFormat; kind: ExternalKind; name: string }): string {
	if (external.format !== 'edt') {
		return external.dir;
	}
	const folder = external.kind === 'report' ? 'ExternalReports' : 'ExternalDataProcessors';
	return [external.dir, 'src', folder, external.name].join('/');
}

function designerContainer(containerPath: string | undefined): string | undefined {
	return containerPath === undefined || containerPath === '.' ? undefined : containerPath;
}

/** Каталоги исходного кода, которые обходят проект целиком. */
export async function detectedSourceDirs(workspaceRoot: string): Promise<SourceDirs> {
	const paths = await projectPaths(workspaceRoot);
	const externals = [...paths.processors, ...paths.reports, ...paths.testProcessors];
	return {
		cf: paths.configuration?.dir ?? CONVENTIONAL_PATHS.cf,
		cfe: paths.extensionsContainer ?? CONVENTIONAL_PATHS.cfe,
		epf: designerContainer(paths.processorsContainer) ?? CONVENTIONAL_PATHS.epf,
		erf: designerContainer(paths.reportsContainer) ?? CONVENTIONAL_PATHS.erf,
		cfeDirs: [...paths.extensions, ...paths.testExtensions].map((extension) => extension.dir),
		epfDirs: externals.filter((external) => external.kind === 'processor').map(externalObjectDir),
		erfDirs: externals.filter((external) => external.kind === 'report').map(externalObjectDir),
	};
}

// ---------------------------------------------------------------------------
// Project directory structure, workspace scope & EDT staging
// ---------------------------------------------------------------------------

export interface ProjectStructureItem {
	path: string;
	readmeContent: string;
}

export const PROJECT_STRUCTURE: ProjectStructureItem[] = [
	{ path: 'docs', readmeContent: '# Документация\n\nПредназначен для хранения файлов документации в формате Markdown.\nПользовательские инструкции хранятся в WiKi проекта.\n' },
	{ path: 'examples', readmeContent: '# Примеры\n\nПредназначен для хранения примеров кода c расширением bsl и текстовых описаний на языках Gherkin и Markdown.\n' },
	{ path: 'features', readmeContent: '# Сценарные тесты (Vanessa, Gherkin)\n\nКомпоненты, функциональность продукта и автоматизированные сценарии проверки структурированные по подсистемам и объектам продукта.\n' },
	{ path: 'fixtures', readmeContent: '# Фикстуры\n\nТестовые данные, макеты, настройки, используемые при выполнении автоматических тестов (сценариев поведения).\n' },
	{ path: 'lib', readmeContent: '# Библиотеки\n\nПредназначен для хранения правил конвертации и других обработок необходимых для работы продукта, разработанных в рамках создания продукта и не являющихся сторонними разработками.\n' },
	{ path: 'src', readmeContent: '# Исходный код\n\nПредназначен для хранения исходных текстов решения созданных на платформе 1С:Предприятие. Код конфигурации (cf), расширений (cfe), обработок (epf) и отчётов (erf).\n' },
	{ path: 'src/cf', readmeContent: '# Код конфигурации\n\nПредназначен для хранения исходных текстов решения созданных на платформе 1С:Предприятие.\n' },
	{ path: 'src/cfe', readmeContent: '# Код расширений\n\nПредназначен для хранения исходных текстов расширений конфигурации, созданных на платформе 1С:Предприятие.\nНа каждое расширение создается отдельный подкаталог с именем расширения. Внутри каталога выкладываются исходники этого расширения.\n' },
	{ path: 'src/epf', readmeContent: '# Код внешних обработок\n\nПредназначен для хранения исходных текстов внешних обработок, созданных на платформе 1С:Предприятие.\nНа каждую обработку создается отдельный подкаталог с именем внешней обработки. Внутри каталога выкладываются исходники этой внешней обработки.\n' },
	{ path: 'src/erf', readmeContent: '# Код внешних отчётов\n\nПредназначен для хранения исходных текстов внешних отчётов, созданных на платформе 1С:Предприятие.\nНа каждый отчет создается отдельный подкаталог с именем внешнего отчета. Внутри каталога выкладываются исходники этого внешнего отчета.\n' },
	{ path: 'tasks', readmeContent: '# Задачи\n\nСкрипты и определения задач для сборки и автоматизации (`.sbsl`, PowerShell, bash).\n' },
	{ path: 'tests', readmeContent: '# Тесты\n\nВсё, что нужно только для прогона тестов и не входит в поставку: исходники тестовых расширений в cfe, исходники тестовых обработок в epf.\nВ src хранится поставляемое решение.\n' },
	{ path: 'tests/cfe', readmeContent: '# Тестовые расширения\n\nИсходники расширений, нужных только для прогона тестов: сам YAxUnit и расширение с тестами.\nНа каждое расширение создается отдельный подкаталог с именем расширения.\nYAxUnit удобно подключить сюда сабмодулем.\n' },
	{ path: 'tests/epf', readmeContent: '# Код тестовых обработок\n\nПредназначен для хранения исходных текстов тестовых обработок (Vanessa Automation).\nНа каждую тестовую обработку создается отдельный подкаталог с именем обработки.\nСобранные .epf здесь не хранятся: это артефакт сборки.\n' },
	{ path: 'tools', readmeContent: '# Инструменты\n\nПредназначен для хранения вспомогательных настроек проекта и тестирования.\n\n* `*.json` — файлы настроек запуска Vanessa Automation и YAxUnit\n* `*.cmd` / `*.sh` — скрипты настройки git для Windows и Unix\n* `syntax-check-excludes.txt` — файл настроек исключений для синтаксического контроля\n' },
	{ path: 'vendor', readmeContent: '# Сторонние компоненты\n\nПредназначен для хранения внешних зависимостей - библиотек, конфигураций и т.д.\n' },
];

const DESIGNER_DUMP_PATHS = new Set([
	'src',
	'src/cf',
	'src/cfe',
	'src/epf',
	'src/erf',
	'tests',
	'tests/cfe',
	'tests/epf',
]);

export function projectStructureItems(format: 'designer' | 'edt'): readonly ProjectStructureItem[] {
	if (format === 'designer') {
		return PROJECT_STRUCTURE;
	}
	return PROJECT_STRUCTURE.filter((item) => !DESIGNER_DUMP_PATHS.has(item.path));
}

export function projectStructureDirectories(kind: ProjectKind | undefined): readonly string[] {
	return projectStructureItems(kind === 'designer' ? 'designer' : 'edt').map((item) => item.path);
}

/** Писать ли настройку в папку рабочей области, а не в `.code-workspace`. */
export function writesToWorkspaceFolder(openFolderCount: number, rootLiesInFolder: boolean): boolean {
	return openFolderCount > 1 && rootLiesInFolder;
}

/** Временный каталог проекта 1С:EDT, открытого как рабочая область. */
export function edtTemporaryDir(workspaceRoot: string): string {
	const key = createHash('sha1').update(path.resolve(workspaceRoot)).digest('hex').slice(0, 8);
	return path.join(os.tmpdir(), '1c-agy-tools', `${path.basename(workspaceRoot)}-${key}`);
}
