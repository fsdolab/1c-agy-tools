/**
 * Чистая (без VS Code API) логика инкрементальной синхронизации и загрузки
 * изменённых файлов 1С (Git diff / `.agt/changed-files.txt`) через `1cv8 DESIGNER`.
 *
 * @module incrementalSyncCore
 */

import * as fssync from 'node:fs';
import * as path from 'node:path';
import { maskSecrets, parseIbConnectionArgs } from '../repoSync/repoSyncCore';
import { PROJECT_STATE_DIR } from '../../shared/projectStateDir';

/** Тип источника исходного кода 1С для инкрементальной загрузки. */
export type IncrementalTargetKind = 'xml-cfg' | 'xml-cfe' | 'edt-cfg' | 'edt-cfe';

/** Запись об изменённом файле из Git. */
export interface GitChangedFileEntry {
	status: string;
	relativePath: string;
	deleted: boolean;
}

/** Описание корня исходников конфигурации или расширения 1С. */
export interface IncrementalSourceRoot {
	kind: IncrementalTargetKind;
	rootPath: string;
	extensionName?: string;
}

/** Файл, отнесённый к конкретному корню исходников 1С. */
export interface IncrementalGroupedFile {
	absolutePath: string;
	relativeToSourceRoot: string;
}

/** Группа изменённых файлов, сгруппированная по корню конфигурации/расширения. */
export interface IncrementalFileGroup {
	targetKind: IncrementalTargetKind;
	sourceRoot: string;
	extensionName?: string;
	files: IncrementalGroupedFile[];
}

/** Параметры формирования командной строки `1cv8 DESIGNER` для частичной загрузки `-partial -listFile`. */
export interface IncrementalLoadDesignerOptions {
	connectionString: string;
	ibUser?: string;
	ibPassword?: string;
	xmlDir: string;
	filesListPath: string;
	extensionName?: string;
	updateConfigDumpInfo?: boolean;
	noCheck?: boolean;
	outLogPath?: string;
}

/** Параметры формирования командной строки `1cv8 DESIGNER /UpdateDBCfg`. */
export interface UpdateDbCfgDesignerOptions {
	connectionString: string;
	ibUser?: string;
	ibPassword?: string;
	extensionName?: string;
	allowDynamic?: boolean;
	serverSide?: boolean;
	sessionTerminate?: 'disable' | 'force';
	outLogPath?: string;
}

/** Элемент планирования частичной XML-загрузки. */
export interface PartialLoadInputEntry {
	relativePath: string;
	status?: string;
	deleted?: boolean;
}

/** Итоговый план частичной загрузки XML в ИБ. */
export interface PartialXmlLoadPlan {
	loadFiles: string[];
	deletedFiles: string[];
	addedDescriptors: string[];
	requiresAttentionForDeletions: boolean;
}

/** Опции группировки файлов по корням 1С. */
export interface GroupChangedFilesOptions {
	pathSeparator?: '/' | '\\';
}

/** Опции форматирования файла `-files`. */
export interface FormatLoadConfigFilesOptions {
	pathSeparator?: '/' | '\\';
	caseInsensitive?: boolean;
}

const C_ESCAPED_BYTES: Readonly<Record<string, number>> = {
	a: 0x07,
	b: 0x08,
	t: 0x09,
	n: 0x0a,
	v: 0x0b,
	f: 0x0c,
	r: 0x0d,
	'"': 0x22,
	'\\': 0x5c,
};

const ALLOWED_1C_EXTENSIONS = new Set([
	'.bsl',
	'.mdo',
	'.xml',
	'.form',
	'.rights',
	'.dcs',
	'.dcss',
	'.mxlx',
	'.cmi',
	'.htmldoc',
	'.txt',
	'.html',
	'.svg',
	'.png',
]);

const EXCLUDED_1C_FILENAMES = new Set([
	'configdumpinfo.xml',
	'.project',
	'project.pmf',
	'.gitlab-ci.yml',
]);

const EXCLUDED_1C_SEGMENTS = new Set([
	'.git',
	PROJECT_STATE_DIR,
	'node_modules',
	'.vscode',
	'.settings',
]);

const OCTAL_BYTE_RE = /^[0-7]{3}/;
const WINDOWS_ABSOLUTE_RE = /^[a-zA-Z]:[/\\]/;

/**
 * Декодирует C-экранированные пути из `git status --porcelain` / `git diff`
 * (включая октальные UTF-8 последовательности `\NNN`, `\"`, `\\`, `\t`, `\n`).
 */
export function decodeGitQuotedPath(rawPath: string): string {
	if (rawPath.length < 2 || !rawPath.startsWith('"') || !rawPath.endsWith('"')) {
		return rawPath;
	}

	const inner = rawPath.slice(1, -1);
	const bytes: number[] = [];

	for (let i = 0; i < inner.length; ) {
		const ch = inner[i];
		if (ch === '\\' && i + 1 < inner.length) {
			const octalMatch = OCTAL_BYTE_RE.exec(inner.slice(i + 1, i + 4));
			if (octalMatch) {
				bytes.push(Number.parseInt(octalMatch[0], 8));
				i += 4;
				continue;
			}
			const nextChar = inner[i + 1];
			const mapped = C_ESCAPED_BYTES[nextChar];
			if (mapped !== undefined) {
				bytes.push(mapped);
				i += 2;
				continue;
			}
			for (const byte of Buffer.from(nextChar, 'utf8')) {
				bytes.push(byte);
			}
			i += 2;
			continue;
		}

		const codePoint = inner.codePointAt(i);
		if (codePoint === undefined) {
			break;
		}
		const symbol = String.fromCodePoint(codePoint);
		for (const byte of Buffer.from(symbol, 'utf8')) {
			bytes.push(byte);
		}
		i += symbol.length;
	}

	return Buffer.from(bytes).toString('utf8');
}

/**
 * Извлекает целевой путь из записи переименования/копирования `old -> new` в `git status --porcelain`.
 */
function extractRenameTarget(rawPathPart: string): string {
	if (rawPathPart.startsWith('"')) {
		let inEscape = false;
		for (let i = 1; i < rawPathPart.length; i++) {
			const ch = rawPathPart[i];
			if (inEscape) {
				inEscape = false;
				continue;
			}
			if (ch === '\\') {
				inEscape = true;
				continue;
			}
			if (ch === '"') {
				const rest = rawPathPart.slice(i + 1);
				const arrowIdx = rest.indexOf('->');
				if (arrowIdx >= 0) {
					return decodeGitQuotedPath(rest.slice(arrowIdx + 2).trim());
				}
				break;
			}
		}
	}

	const arrowIdx = rawPathPart.indexOf(' -> ');
	if (arrowIdx >= 0) {
		return decodeGitQuotedPath(rawPathPart.slice(arrowIdx + 4).trim());
	}
	return decodeGitQuotedPath(rawPathPart.trim());
}

/**
 * Разбирает вывод `git status --porcelain=v1` (включая `M`, `??`, `D`, `R old -> new`, октальный UTF-8).
 */
export function parseGitPorcelainStatus(stdout: string): GitChangedFileEntry[] {
	const entries: GitChangedFileEntry[] = [];
	const lines = stdout.replace(/^\uFEFF/, '').split(/\r?\n/);

	for (const line of lines) {
		if (line.length < 4) {
			continue;
		}
		const rawXy = line.slice(0, 2);
		const status = rawXy.trim();
		if (!status) {
			continue;
		}
		if (line[2] !== ' ') {
			continue;
		}
		const rawPathPart = line.slice(3);
		if (!rawPathPart) {
			continue;
		}

		const isRenameOrCopy = rawXy[0] === 'R' || rawXy[0] === 'C' || rawXy[1] === 'R' || rawXy[1] === 'C';
		const relativePath = isRenameOrCopy
			? extractRenameTarget(rawPathPart)
			: decodeGitQuotedPath(rawPathPart);

		if (!relativePath) {
			continue;
		}

		entries.push({
			status,
			relativePath,
			deleted: rawXy.includes('D'),
		});
	}

	return entries;
}

/**
 * Разбирает вывод `git diff --name-status` (включая переименования `R100\told\tnew` и октальный UTF-8).
 */
export function parseGitDiffNameStatus(stdout: string): GitChangedFileEntry[] {
	const entries: GitChangedFileEntry[] = [];
	const lines = stdout.replace(/^\uFEFF/, '').split(/\r?\n/);

	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) {
			continue;
		}
		const parts = line.split('\t');
		if (parts.length < 2) {
			continue;
		}
		const rawStatus = parts[0].trim();
		if (!rawStatus) {
			continue;
		}
		const isRenameOrCopy = rawStatus.startsWith('R') || rawStatus.startsWith('C');
		const rawPath = isRenameOrCopy ? parts[2] ?? parts[1] : parts[1];
		if (!rawPath) {
			continue;
		}
		const relativePath = decodeGitQuotedPath(rawPath.trim());
		if (!relativePath) {
			continue;
		}

		entries.push({
			status: isRenameOrCopy ? rawStatus[0] : rawStatus,
			relativePath,
			deleted: rawStatus.startsWith('D'),
		});
	}

	return entries;
}

/**
 * Разбирает содержимое `.agt/changed-files.txt`: игнорирует пустые строки и `#`-комментарии,
 * нормализует слэши и дедуплицирует (на Windows без учёта регистра).
 */
export function parseChangedFilesListText(
	text: string,
	caseInsensitive: boolean = process.platform === 'win32'
): string[] {
	const result: string[] = [];
	const seen = new Set<string>();
	const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);

	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) {
			continue;
		}
		const unquoted = decodeGitQuotedPath(trimmed);
		const normalized = unquoted.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
		if (!normalized) {
			continue;
		}
		const key = caseInsensitive ? normalized.toLowerCase() : normalized;
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		result.push(normalized);
	}

	return result;
}

/**
 * Проверяет, относится ли файл к исходникам метаданных/кода 1С.
 */
export function is1CMetadataSourceFile(filePath: string): boolean {
	const trimmed = filePath.trim();
	if (!trimmed) {
		return false;
	}
	const normalized = trimmed.replace(/\\/g, '/');
	const segments = normalized.split('/').filter(Boolean);
	if (segments.length === 0) {
		return false;
	}

	const fileName = segments[segments.length - 1].toLowerCase();
	if (EXCLUDED_1C_FILENAMES.has(fileName)) {
		return false;
	}

	for (let i = 0; i < segments.length - 1; i++) {
		if (EXCLUDED_1C_SEGMENTS.has(segments[i].toLowerCase())) {
			return false;
		}
	}

	const ext = path.posix.extname(fileName).toLowerCase();
	return ALLOWED_1C_EXTENSIONS.has(ext);
}

/**
 * Определяет, является ли путь Windows-путём (буква диска или UNC).
 */
function isWindowsPathStyle(p: string): boolean {
	return WINDOWS_ABSOLUTE_RE.test(p) || p.startsWith('\\\\');
}

/**
 * Нормализует путь для сравнения корней и вычисления относительного пути.
 */
function normalizePathForGrouping(p: string, useWin32: boolean): string {
	return useWin32 ? path.win32.normalize(p) : path.posix.normalize(p.replace(/\\/g, '/'));
}

/**
 * Преобразует относительный путь в формат разделителей платформы (`\` на Windows для `1cv8`).
 */
export function formatRelativePathFor1cv8(
	relativePath: string,
	targetPlatform: NodeJS.Platform = process.platform
): string {
	const trimmed = relativePath.trim().replace(/^(?:\.[\\/])+/, '');
	return targetPlatform === 'win32' ? trimmed.replace(/\//g, '\\') : trimmed.replace(/\\/g, '/');
}

/**
 * Группирует изменённые файлы по найденным корням конфигураций/расширений 1С.
 * Побеждает самый глубокий подходящий корень; по умолчанию `relativeToSourceRoot` использует `/`.
 */
export function groupChangedFilesBy1CSource(
	absoluteFiles: readonly string[],
	sourceRoots: readonly IncrementalSourceRoot[],
	options: GroupChangedFilesOptions = {}
): IncrementalFileGroup[] {
	if (absoluteFiles.length === 0 || sourceRoots.length === 0) {
		return [];
	}

	const separator = options.pathSeparator ?? '/';
	const preparedRoots = sourceRoots.map((root, index) => {
		const winStyle = isWindowsPathStyle(root.rootPath) || process.platform === 'win32';
		const normalizedRoot = normalizePathForGrouping(root.rootPath, winStyle);
		const compareRoot = (winStyle ? normalizedRoot.toLowerCase() : normalizedRoot).replace(/[\\/]+$/, '');
		return {
			index,
			root,
			winStyle,
			normalizedRoot,
			depth: compareRoot.split(/[\\/]/).filter(Boolean).length,
			compareLength: compareRoot.length,
		};
	});

	// Самый глубокий (и более длинный) корень проверяется первым
	preparedRoots.sort((a, b) => {
		if (b.depth !== a.depth) {
			return b.depth - a.depth;
		}
		return b.compareLength - a.compareLength;
	});

	const groupsByIndex = new Map<number, IncrementalFileGroup>();
	const seenPerGroup = new Map<number, Set<string>>();

	for (const rawFile of absoluteFiles) {
		if (!rawFile.trim()) {
			continue;
		}

		for (const candidate of preparedRoots) {
			const useWin32 = candidate.winStyle || isWindowsPathStyle(rawFile);
			const pathApi = useWin32 ? path.win32 : path.posix;
			const normalizedFile = normalizePathForGrouping(rawFile, useWin32);
			const normalizedRoot = normalizePathForGrouping(candidate.root.rootPath, useWin32);

			const relRaw = useWin32
				? pathApi.relative(normalizedRoot.toLowerCase(), normalizedFile.toLowerCase())
				: pathApi.relative(normalizedRoot, normalizedFile);

			if (!relRaw || relRaw === '.' || relRaw.startsWith('..') || pathApi.isAbsolute(relRaw)) {
				continue;
			}

			// Восстанавливаем оригинальный регистр имён файлов из normalizedFile
			const originalRel = pathApi.relative(normalizedRoot, normalizedFile);
			const formattedRel = separator === '\\'
				? originalRel.replace(/\//g, '\\')
				: originalRel.replace(/\\/g, '/');

			let group = groupsByIndex.get(candidate.index);
			let seen = seenPerGroup.get(candidate.index);
			if (!group || !seen) {
				group = {
					targetKind: candidate.root.kind,
					sourceRoot: candidate.root.rootPath,
					...(candidate.root.extensionName ? { extensionName: candidate.root.extensionName } : {}),
					files: [],
				};
				seen = new Set<string>();
				groupsByIndex.set(candidate.index, group);
				seenPerGroup.set(candidate.index, seen);
			}

			const dedupeKey = useWin32 ? formattedRel.toLowerCase() : formattedRel;
			if (!seen.has(dedupeKey)) {
				seen.add(dedupeKey);
				group.files.push({
					absolutePath: rawFile,
					relativeToSourceRoot: formattedRel,
				});
			}
			break;
		}
	}

	return sourceRoots
		.map((_root, index) => groupsByIndex.get(index))
		.filter((group): group is IncrementalFileGroup => group !== undefined && group.files.length > 0);
}

/**
 * Формирует содержимое файла `-files` для `1cv8 DESIGNER /LoadConfigFromFiles`:
 * один относительный путь на строку, CRLF (`\r\n`), без дубликатов.
 */
export function formatLoadConfigFilesList(
	relativePaths: readonly string[],
	options: FormatLoadConfigFilesOptions = {}
): string {
	const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';
	const unique: string[] = [];
	const seen = new Set<string>();

	for (const raw of relativePaths) {
		const trimmed = raw.trim().replace(/^(?:\.[\\/])+/, '');
		if (!trimmed) {
			continue;
		}
		const normalized = options.pathSeparator === '\\'
			? trimmed.replace(/\//g, '\\')
			: options.pathSeparator === '/'
				? trimmed.replace(/\\/g, '/')
				: trimmed;
		const key = caseInsensitive ? normalized.replace(/\\/g, '/').toLowerCase() : normalized.replace(/\\/g, '/');
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		unique.push(normalized);
	}

	return unique.join('\r\n');
}

/**
 * Извлекает имя ИБ/каталога из строки подключения для проверки безопасности.
 */
function extractInfobaseTargetName(connectionString: string): string {
	const refMatch = /(?:^|;)\s*Ref\s*=\s*"?([^";]+)"?/i.exec(connectionString);
	if (refMatch?.[1]) {
		return refMatch[1].trim();
	}
	const args = parseIbConnectionArgs(connectionString);
	if (args.length >= 2) {
		const target = args[1].trim().replace(/[\\/]+$/, '');
		const parts = target.split(/[\\/]/).filter(Boolean);
		return parts[parts.length - 1] ?? target;
	}
	return '';
}

/**
 * Нормализует строку подключения к каноническому виду `[flag, target]` (с `/` вместо `\`) для сравнения.
 */
function canonicalConnectionKey(connectionString: string): string {
	const args = parseIbConnectionArgs(connectionString);
	if (args.length >= 2) {
		const normalizedTarget = args[1]
			.trim()
			.replace(/[\\/]+$/, '')
			.replace(/\\/g, '/')
			.toLowerCase();
		return `${args[0].toUpperCase()}:${normalizedTarget}`;
	}
	return connectionString.trim().toLowerCase();
}

/**
 * Разбирает строку шаблонов защищённых ИБ (`PROTECTED_IB_PATTERNS`, через `,` или `;`).
 */
export function parseProtectedIbPatterns(raw?: string): string[] {
	if (!raw) {
		return [];
	}
	return raw
		.split(/[,;]/)
		.map((part) => part.trim())
		.filter(Boolean);
}

/**
 * Разбирает белый список разрешённых ИБ (`RUNTIME_1C_ALLOWED_DBS`, через `,` или `;`).
 */
export function parseAllowedDbs(raw?: string): string[] {
	return parseProtectedIbPatterns(raw);
}

function matchesProtectedPattern(pattern: string, candidate: string, exactWildcard: boolean): boolean {
	if (!candidate) {
		return false;
	}
	const trimmed = pattern.trim();
	if (!trimmed) {
		return false;
	}
	if (!trimmed.includes('*')) {
		return candidate.toLowerCase().includes(trimmed.toLowerCase());
	}
	const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
	const rx = new RegExp(exactWildcard ? `^${escaped}$` : escaped, 'i');
	return rx.test(candidate);
}

/**
 * Жёсткая защита от случайной загрузки изменений в сервисную ИБ Хранилища (`*-STR`, `SYNC_IB_CONNECTION`)
 * или в защищённые продовые/эталонные ИБ из `PROTECTED_IB_PATTERNS`.
 */
export function assertSafeDevIbConnection(
	connectionString: string,
	forbiddenSyncConnection?: string,
	protectedPatterns: readonly string[] = [],
	allowedDbs: readonly string[] = []
): void {
	const trimmed = connectionString.trim();
	if (!trimmed) {
		throw new Error('Не задана строка подключения к ИБ разработки (DEV_IB_CONNECTION).');
	}

	const strPatternMatch = /(?:^|[\\/="'])([^\s\\/";']+-STR)(?=$|[\\/";'\s])/i.exec(trimmed);
	if (strPatternMatch) {
		throw new Error(
			`Загрузка заблокирована: строка подключения указывает на сервисную базу Хранилища (${strPatternMatch[1]}, шаблон *-STR).`
		);
	}

	const targetName = extractInfobaseTargetName(trimmed);
	if (targetName.toUpperCase().endsWith('-STR')) {
		throw new Error(
			`Загрузка заблокирована: база «${targetName}» является сервисной базой Хранилища (*-STR).`
		);
	}

	const forbiddenTrimmed = forbiddenSyncConnection?.trim();
	if (forbiddenTrimmed) {
		if (
			trimmed.toLowerCase() === forbiddenTrimmed.toLowerCase() ||
			canonicalConnectionKey(trimmed) === canonicalConnectionKey(forbiddenTrimmed)
		) {
			throw new Error(
				'Загрузка заблокирована: DEV_IB_CONNECTION совпадает с сервисной базой синхронизации SYNC_IB_CONNECTION.'
			);
		}
	}

	for (const pattern of protectedPatterns) {
		if (
			matchesProtectedPattern(pattern, targetName, true) ||
			matchesProtectedPattern(pattern, trimmed, false)
		) {
			throw new Error(
				`Операция заблокирована: база «${targetName || trimmed}» попадает под правило защиты PROTECTED_IB_PATTERNS («${pattern}»).`
			);
		}
	}

	if (allowedDbs.length > 0) {
		const targetSlash = targetName.replace(/\\/g, '/').toLowerCase();
		const trimmedSlash = trimmed.replace(/\\/g, '/').toLowerCase();
		const connKey = canonicalConnectionKey(trimmed);
		const matched = allowedDbs.some((allowed) => {
			const clean = allowed.trim();
			if (!clean) {
				return false;
			}
			const cleanSlash = clean.replace(/\\/g, '/').toLowerCase();
			if (clean.includes('*')) {
				return (
					matchesProtectedPattern(cleanSlash, targetSlash, true) ||
					matchesProtectedPattern(cleanSlash, trimmedSlash, false)
				);
			}
			return (
				cleanSlash === targetSlash ||
				cleanSlash === trimmedSlash ||
				canonicalConnectionKey(clean) === connKey ||
				targetSlash.endsWith(`/${cleanSlash}`)
			);
		});
		if (!matched) {
			throw new Error(
				`Операция заблокирована: база «${targetName || trimmed}» отсутствует в белом списке RUNTIME_1C_ALLOWED_DBS.`
			);
		}
	}
}

/**
 * Кодирует содержимое файла `-listFile` в UTF-8 с BOM (`\xEF\xBB\xBF`) и CRLF без пустых строк
 * согласно требованиям `1cv8 DESIGNER /LoadConfigFromFiles -partial -listFile`.
 */
export function encodeListFileUtf8Bom(content: string): Buffer {
	const cleanLines = content
		.replace(/^\uFEFF/, '')
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const body = cleanLines.join('\r\n');
	return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]);
}

const STANDALONE_EXT_MODULES = new Set([
	'ObjectModule.bsl',
	'ManagerModule.bsl',
	'RecordSetModule.bsl',
	'ValueManagerModule.bsl',
]);

const STANDALONE_ROOT_MODULES = new Set([
	'ManagedApplicationModule.bsl',
	'OrdinaryApplicationModule.bsl',
	'SessionModule.bsl',
	'ExternalConnectionModule.bsl',
	'ApplicationModule.bsl',
]);

function isStandaloneEditableModulePath(relPosix: string): boolean {
	const parts = relPosix.split('/').filter(Boolean);
	const base = parts[parts.length - 1] ?? '';
	if (parts.length === 2 && parts[0] === 'Ext' && STANDALONE_ROOT_MODULES.has(base)) {
		return true;
	}
	if (parts.length === 4 && parts[0] === 'CommonModules' && parts[2] === 'Ext' && base === 'Module.bsl') {
		return true;
	}
	if (parts.length === 4 && parts[2] === 'Ext' && STANDALONE_EXT_MODULES.has(base)) {
		return true;
	}
	if (
		parts.length === 7 &&
		parts[2] === 'Forms' &&
		parts[4] === 'Ext' &&
		parts[5] === 'Form' &&
		base === 'Module.bsl'
	) {
		return true;
	}
	if (
		parts.length === 5 &&
		parts[0] === 'CommonForms' &&
		parts[2] === 'Ext' &&
		parts[3] === 'Form' &&
		base === 'Module.bsl'
	) {
		return true;
	}
	if (parts.length === 6 && parts[2] === 'Commands' && parts[4] === 'Ext' && base === 'CommandModule.bsl') {
		return true;
	}
	return false;
}

/**
 * Планирует частичную XML-загрузку: отделяет удаления, добавляет обязательные XML-дескрипторы
 * объектов/форм/макетов для структурных правок и `Configuration.xml` для новых объектов.
 */
export function planXmlPartialLoad(
	entries: readonly PartialLoadInputEntry[],
	xmlDir: string,
	existingFilesSet?: ReadonlySet<string>
): PartialXmlLoadPlan {
	const normalizedExisting = existingFilesSet
		? new Set([...existingFilesSet].map((p) => p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').toLowerCase()))
		: undefined;

	const fileExists = (relPosix: string): boolean => {
		const clean = relPosix.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
		if (normalizedExisting) {
			return normalizedExisting.has(clean.toLowerCase());
		}
		return fssync.existsSync(path.join(xmlDir, clean));
	};

	const loadFiles: string[] = [];
	const deletedFiles: string[] = [];
	const addedDescriptors: string[] = [];
	const loadSeen = new Set<string>();
	const deletedSeen = new Set<string>();
	const descriptorSeen = new Set<string>();

	const pushLoad = (relPosix: string, asDescriptor = false): void => {
		const clean = relPosix.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
		if (!clean) {
			return;
		}
		const key = clean.toLowerCase();
		if (!loadSeen.has(key)) {
			loadSeen.add(key);
			loadFiles.push(clean);
		}
		if (asDescriptor && !descriptorSeen.has(key)) {
			descriptorSeen.add(key);
			addedDescriptors.push(clean);
		}
	};

	for (const entry of entries) {
		const rel = entry.relativePath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
		if (!rel) {
			continue;
		}
		const status = (entry.status ?? '').trim().toUpperCase();
		if (entry.deleted || status === 'D') {
			const key = rel.toLowerCase();
			if (!deletedSeen.has(key)) {
				deletedSeen.add(key);
				deletedFiles.push(rel);
			}
			continue;
		}

		pushLoad(rel, false);

		const isNewObject = status === 'A' || status === '??';
		const standaloneModule = isStandaloneEditableModulePath(rel);
		if (!isNewObject && standaloneModule) {
			continue;
		}

		const parts = rel.split('/').filter(Boolean);
		if (parts.length >= 2 && parts[0] !== 'Configuration.xml' && parts[0] !== 'Ext') {
			const metaKind = parts[0];
			const objName = parts[1].replace(/\.xml$/i, '');
			const objDescriptor = `${metaKind}/${objName}.xml`;
			if (objDescriptor.toLowerCase() !== rel.toLowerCase() && fileExists(objDescriptor)) {
				pushLoad(objDescriptor, true);
			}
			if (parts[2] === 'Forms' && parts.length >= 4) {
				const formName = parts[3].replace(/\.xml$/i, '');
				const formDescriptor = `${metaKind}/${objName}/Forms/${formName}.xml`;
				if (formDescriptor.toLowerCase() !== rel.toLowerCase() && fileExists(formDescriptor)) {
					pushLoad(formDescriptor, true);
				}
			} else if (parts[2] === 'Templates' && parts.length >= 4) {
				const tplName = parts[3].replace(/\.xml$/i, '');
				const tplDescriptor = `${metaKind}/${objName}/Templates/${tplName}.xml`;
				if (tplDescriptor.toLowerCase() !== rel.toLowerCase() && fileExists(tplDescriptor)) {
					pushLoad(tplDescriptor, true);
				}
			}
		}

		if (isNewObject && fileExists('Configuration.xml')) {
			pushLoad('Configuration.xml', true);
		}
	}

	return {
		loadFiles,
		deletedFiles,
		addedDescriptors,
		requiresAttentionForDeletions: deletedFiles.length > 0,
	};
}

/**
 * Формирует аргументы командной строки `1cv8 DESIGNER` для частичной загрузки файлов
 * через `/LoadConfigFromFiles <xmlDir> -partial -listFile <filesListPath> -Format Hierarchical`.
 * Обновление БД (`/UpdateDBCfg`) намеренно выполняется отдельным запуском `1cv8 DESIGNER`.
 */
export function buildIncrementalLoadDesignerArgs(options: IncrementalLoadDesignerOptions): string[] {
	const args: string[] = [
		'DESIGNER',
		...parseIbConnectionArgs(options.connectionString),
	];

	if (options.ibUser?.trim()) {
		args.push('/N', options.ibUser.trim());
	}
	if (options.ibPassword !== undefined && options.ibPassword !== '') {
		args.push('/P', options.ibPassword);
	}

	args.push('/DisableStartupDialogs', '/DisableStartupMessages', '/DisableSplash');
	args.push(
		'/LoadConfigFromFiles',
		options.xmlDir,
		'-partial',
		'-listFile',
		options.filesListPath,
		'-Format',
		'Hierarchical'
	);

	if (options.updateConfigDumpInfo === true) {
		args.push('-updateConfigDumpInfo');
	}
	if (options.noCheck === true) {
		args.push('-NoCheck');
	}

	const extensionName = options.extensionName?.trim();
	if (extensionName) {
		args.push('-Extension', extensionName);
	}

	if (options.outLogPath?.trim()) {
		args.push('/Out', options.outLogPath.trim());
	}

	return args;
}

/**
 * Формирует аргументы отдельного запуска `1cv8 DESIGNER /UpdateDBCfg`
 * с обязательным `-Dynamic-` по умолчанию (запрет нестабильного динамического обновления).
 */
export function buildUpdateDbCfgDesignerArgs(options: UpdateDbCfgDesignerOptions): string[] {
	const args: string[] = [
		'DESIGNER',
		...parseIbConnectionArgs(options.connectionString),
	];

	if (options.ibUser?.trim()) {
		args.push('/N', options.ibUser.trim());
	}
	if (options.ibPassword !== undefined && options.ibPassword !== '') {
		args.push('/P', options.ibPassword);
	}

	args.push('/DisableStartupDialogs', '/DisableStartupMessages', '/DisableSplash', '/UpdateDBCfg');

	if (options.allowDynamic !== true) {
		args.push('-Dynamic-');
	}
	if (options.serverSide === true) {
		args.push('-Server');
	}

	const extensionName = options.extensionName?.trim();
	if (extensionName) {
		args.push('-Extension', extensionName);
	}

	if (options.sessionTerminate === 'force') {
		args.push('-SessionTerminate', 'force');
	}

	if (options.outLogPath?.trim()) {
		args.push('/Out', options.outLogPath.trim());
	}

	return args;
}

/**
 * Маскирует пароли в массиве аргументов `1cv8 DESIGNER` (значение после `/P`, `/ConfigurationRepositoryP`,
 * слитные формы вида `/Psecret` и `Pwd=...;` в строках).
 */
export function maskDesignerArgsForLog(args: readonly string[], extraSecrets: readonly (string | undefined)[] = []): string[] {
	const masked: string[] = [];
	let maskNext = false;

	for (const arg of args) {
		if (maskNext) {
			masked.push('***');
			maskNext = false;
			continue;
		}

		const upper = arg.toUpperCase();
		if (
			upper === '/P' ||
			upper === '-P' ||
			upper === '/CONFIGURATIONREPOSITORYP' ||
			upper === '-CONFIGURATIONREPOSITORYP'
		) {
			masked.push(arg);
			maskNext = true;
			continue;
		}

		let current = arg;
		if (/^([/-]ConfigurationRepositoryP)(.+)$/i.test(current)) {
			current = current.replace(/^([/-]ConfigurationRepositoryP)(.+)$/i, '$1***');
		} else if (/^([/-]P)(.+)$/i.test(current)) {
			current = current.replace(/^([/-]P)(.+)$/i, '$1***');
		}

		current = current.replace(/(Pwd\s*=\s*")([^"]*)(")/gi, '$1***$3');
		current = current.replace(/(Pwd\s*=\s*)([^;"]+)/gi, '$1***');
		current = maskSecrets(current, extraSecrets);
		masked.push(current);
	}

	return masked;
}

/** Значение настройки поведения после загрузки конфигурации. */
export type UpdateDbAfterLoad = 'ask' | 'always' | 'never';

/** Решение команды загрузки относительно `/UpdateDBCfg`. */
export type UpdateDbDecision = 'update' | 'loadOnly' | 'ask';

/** Ключ настройки VS Code для обновления БД после загрузки исходников. */
export const UPDATE_DB_AFTER_LOAD_SETTING_KEY = 'cf.load.updateDb';

/**
 * Принимает решение о необходимости `/UpdateDBCfg` после загрузки без обращения к UI.
 *
 * Неинтерактивный вызов (агент, шаг цепочки, хук) вопроса не получает:
 * значение `ask` для него означает только загрузку.
 *
 * @param setting - Значение настройки `1c-agy-tools.cf.load.updateDb`
 * @param explicit - Явный флаг из опций вызова, если передан
 * @param interactive - Признак интерактивного запуска из интерфейса
 */
export function resolveUpdateDb(
	setting: UpdateDbAfterLoad,
	explicit: boolean | undefined,
	interactive: boolean
): UpdateDbDecision {
	if (explicit !== undefined) {
		return explicit ? 'update' : 'loadOnly';
	}
	if (setting === 'always') {
		return 'update';
	}
	if (setting === 'never') {
		return 'loadOnly';
	}
	return interactive ? 'ask' : 'loadOnly';
}
