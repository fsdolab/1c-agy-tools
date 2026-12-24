/**
 * Чистый Node-движок разбора отчётов синтаксического контроля 1С, разрешения
 * путей к модулям метаданных (с O(1)-индексом поверх `CompactCatalogSnapshot`)
 * и позиционирования ошибок в `.bsl`-файлах (`0` импортов `vscode`, `0 sync_fs`).
 *
 * @module diagnostics/syntaxCheckEngine
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
	CompactCatalogItem,
	CompactCatalogSnapshot,
} from '../../shared/metadataIndexContract';
import type { SyntaxCheckError } from '../../shared/runtime/executionContracts';
import type { SourceFormat } from '../../shared/workspace/layoutScanner';
import {
	formModuleFile,
	METADATA_TYPES,
	moduleFile,
	objectDirectory,
	typeDirectory,
	type ModuleKind,
} from '../../shared/workspace/metadataPaths';
import { EDT_COLLECTION_MAPPINGS } from '../metadata/edtFastScanner';
import {
	parseJUnitXml,
	splitReportMessageLines,
	type JUnitCase,
} from '../testing/core/reportParsers';

// ---------------------------------------------------------------------------
// Metadata path resolution & O(1) CompactCatalogSnapshot lookup
// ---------------------------------------------------------------------------

/** Русские типы метаданных, известные маппингу (для разбора текста вывода). */
export const METADATA_TYPE_NAMES: readonly string[] = METADATA_TYPES;

/** Суффикс пути по метаданным → вид модуля объекта. */
const SUFFIX_MODULES: Readonly<Record<string, ModuleKind>> = {
	МодульМенеджера: 'manager',
	МодульОбъекта: 'object',
	МодульНабораЗаписей: 'recordSet',
	МодульЗначения: 'valueManager',
};

/**
 * Типы с единственным модулем.
 *
 * У общей команды файл называется CommandModule.bsl, а не Module.bsl.
 */
const SINGLE_MODULES: Readonly<Record<string, ModuleKind>> = {
	ОбщийМодуль: 'module',
	HTTPСервис: 'module',
	WebСервис: 'module',
	ОбщаяКоманда: 'command',
};

const FOLDER_TO_OBJECT_TYPE: ReadonlyMap<string, string> = new Map(
	EDT_COLLECTION_MAPPINGS.map((mapping) => [mapping.folder, mapping.objectType])
);

/**
 * Строит путь к файлу модуля относительно каталога исходников.
 *
 * @param metadataPath - Значение атрибута testcase name (например `ОбщийМодуль.Имя.Модуль`)
 * @param format - Формат исходников
 * @returns Относительный путь с разделителем `/` (например `CommonModules/Имя/Ext/Module.bsl`)
 *          или `undefined`, если тип/форма не раскладываются в `.bsl`
 */
export function resolveBslPathFromMetadata(
	metadataPath: string,
	format: SourceFormat = 'designer'
): string | undefined {
	const segments = metadataPath.split('.');
	if (segments.length < 3) {
		return undefined;
	}

	const type = segments[0];
	if (!typeDirectory(type)) {
		return undefined;
	}

	const objectName = segments[1];
	const suffix = segments[segments.length - 1];

	// Общая форма: объект сам является формой (ОбщаяФорма.Имя.Форма)
	if (type === 'ОбщаяФорма') {
		return segments.length === 3 && suffix === 'Форма'
			? formModuleFile(format, type, objectName)
			: undefined;
	}

	// Подчинённая форма: Тип.Объект.Форма.ИмяФормы.Форма
	if (segments.length === 5 && segments[2] === 'Форма' && suffix === 'Форма') {
		return formModuleFile(format, type, objectName, segments[3]);
	}

	// Подчинённая команда: Тип.Объект.Команда.ИмяКоманды.МодульКоманды
	if (
		segments.length === 5 &&
		segments[2] === 'Команда' &&
		(suffix === 'МодульКоманды' || suffix === 'Модуль')
	) {
		const objDir = objectDirectory(type, objectName);
		if (!objDir) {
			return undefined;
		}
		return format === 'edt'
			? `${objDir}/Commands/${segments[3]}/CommandModule.bsl`
			: `${objDir}/Commands/${segments[3]}/Ext/CommandModule.bsl`;
	}

	if (segments.length !== 3) {
		return undefined;
	}

	// Модуль менеджера, объекта, набора записей, значения
	const kind = SUFFIX_MODULES[suffix];
	if (kind) {
		return moduleFile(format, type, objectName, kind);
	}

	// Единственный модуль объекта; у общей команды суффикс бывает «МодульКоманды»
	const single = SINGLE_MODULES[type];
	if (single && (suffix === 'Модуль' || suffix === 'МодульКоманды')) {
		return moduleFile(format, type, objectName, single);
	}

	return undefined;
}

/** Корень исходников для адреса находки: каталог относительно корня проекта. */
export interface SyntaxCheckSourceRoot {
	dir: string;
	format: SourceFormat;
}

/** Запись индекса метаданных для O(1)-разрешения пути модуля. */
export interface IndexedMetadataTarget {
	readonly sourceId: string;
	readonly sourceKind: string;
	readonly sourceRoot: SyntaxCheckSourceRoot;
	readonly sourceDirAbs: string;
	readonly item: CompactCatalogItem;
}

/** Предвычисленная O(1)-карта объектов метаданных из `CompactCatalogSnapshot`. */
export class MetadataTargetIndex {
	public readonly projectRoot: string;
	private readonly byObjectKey = new Map<string, IndexedMetadataTarget[]>();

	constructor(snapshot: CompactCatalogSnapshot) {
		this.projectRoot = path.resolve(snapshot.projectRoot);
		for (const source of snapshot.sources) {
			if (source.kind === 'external') {
				continue;
			}
			const sourceDirFromMeta = source.metadataRootRelativePath
				? path.resolve(this.projectRoot, source.metadataRootRelativePath)
				: undefined;
			for (const [objectType, items] of Object.entries(source.itemsByType)) {
				for (const item of items) {
					const sourceDirAbs =
						sourceDirFromMeta ?? deriveSourceDirFromItemRel(this.projectRoot, item.relativePath);
					if (!sourceDirAbs) {
						continue;
					}
					const rootDir =
						path.basename(sourceDirAbs).toLowerCase() === 'src'
							? path.dirname(sourceDirAbs)
							: sourceDirAbs;
					const key = makeTargetIndexKey(objectType, item.name);
					let bucket = this.byObjectKey.get(key);
					if (!bucket) {
						bucket = [];
						this.byObjectKey.set(key, bucket);
					}
					bucket.push({
						sourceId: source.id,
						sourceKind: source.kind,
						sourceRoot: { dir: rootDir, format: 'edt' },
						sourceDirAbs,
						item,
					});
				}
			}
		}
	}

	/** Количество уникальных ключей `(objectType, name)` в индексе. */
	public get size(): number {
		return this.byObjectKey.size;
	}

	/** O(1)-поиск целей по английскому типу объекта (`Catalog`, `CommonModule`, ...) и имени. */
	public lookup(objectType: string, objectName: string): readonly IndexedMetadataTarget[] | undefined {
		return this.byObjectKey.get(makeTargetIndexKey(objectType, objectName));
	}
}

function makeTargetIndexKey(objectType: string, objectName: string): string {
	return `${objectType}\0${objectName.toLowerCase()}`;
}

function deriveSourceDirFromItemRel(projectRoot: string, relativePath: string): string | undefined {
	if (!relativePath) {
		return undefined;
	}
	// relativePath имеет вид <sourceDir>/<Folder>/<Name>/<Name>.mdo
	const absMdo = path.resolve(projectRoot, relativePath);
	return path.dirname(path.dirname(path.dirname(absMdo)));
}

/**
 * Строит O(1)-индекс соответствия `(objectType, objectName) -> модуль/корень EDT`
 * поверх снимка `WorkspaceMetadataIndex`.
 */
export function buildMetadataTargetIndex(snapshot: CompactCatalogSnapshot): MetadataTargetIndex {
	return new MetadataTargetIndex(snapshot);
}

async function canAccessFile(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

/**
 * Разрешает путь по метаданным в существующий `.bsl`-файл за O(1) по `MetadataTargetIndex`
 * с единичной проверкой `fs.access` на кандидата.
 *
 * Возвращает `undefined`, если индекс не знает объект или файл не найден на диске,
 * чтобы хост мог безболезненно откатиться к `resolveMetadataInRoots`.
 */
export async function resolveMetadataFromIndex(
	metadataPath: string,
	index: MetadataTargetIndex
): Promise<string | undefined> {
	const segments = metadataPath.split('.');
	if (segments.length < 3) {
		return undefined;
	}

	const folder = typeDirectory(segments[0]);
	if (!folder) {
		return undefined;
	}

	const objectType = FOLDER_TO_OBJECT_TYPE.get(folder);
	if (!objectType) {
		return undefined;
	}

	const targets = index.lookup(objectType, segments[1]);
	if (!targets || targets.length === 0) {
		return undefined;
	}

	const relativeBsl = resolveBslPathFromMetadata(metadataPath, 'edt');
	if (!relativeBsl) {
		return undefined;
	}

	const expectedFileName = path.posix.basename(relativeBsl);
	const checked = new Set<string>();

	for (const target of targets) {
		const canonicalMetadataPath = [segments[0], target.item.name, ...segments.slice(2)].join('.');
		const canonicalRelativeBsl =
			resolveBslPathFromMetadata(canonicalMetadataPath, 'edt') ?? relativeBsl;

		let candidate: string;
		if (
			segments.length === 3 &&
			target.item.moduleRelPath &&
			path.posix.basename(target.item.moduleRelPath) === expectedFileName
		) {
			candidate = path.resolve(index.projectRoot, target.item.moduleRelPath);
		} else {
			candidate = path.join(target.sourceDirAbs, ...canonicalRelativeBsl.split('/'));
		}

		const dedupKey = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
		if (checked.has(dedupKey)) {
			continue;
		}
		checked.add(dedupKey);

		if (await canAccessFile(candidate)) {
			return candidate;
		}
	}

	return undefined;
}

// ---------------------------------------------------------------------------
// Syntax check JUnit parsing & finding projection
// ---------------------------------------------------------------------------

/** Уровень находки синтаксического контроля. */
export type SyntaxCheckSeverity = 'error' | 'warning';

/** Одна ошибка синтаксического контроля. */
export interface SyntaxCheckFinding {
	/** Путь по метаданным из testcase name (`ОбщийМодуль.Имя.Модуль`). */
	metadataPath: string;
	/** Текст одной ошибки (одна строка исходного message). */
	message: string;
	/** Уровень для DiagnosticSeverity. */
	severity: SyntaxCheckSeverity;
}

function severityFromCase(testCase: JUnitCase): SyntaxCheckSeverity {
	const marker = testCase.className.toLowerCase();
	if (marker.includes('предупрежд') || marker.includes('warning')) {
		return 'warning';
	}
	return 'error';
}

function looksLikeMetadataPath(token: string): boolean {
	return token.split('.').length >= 3;
}

function splitCaseName(name: string): { metadataPath: string; rest: string } {
	const trimmed = (name ?? '').trim();
	const spaceAt = trimmed.search(/\s/);
	if (spaceAt <= 0) {
		return { metadataPath: trimmed, rest: '' };
	}
	const head = trimmed.slice(0, spaceAt);
	if (!looksLikeMetadataPath(head)) {
		return { metadataPath: trimmed, rest: '' };
	}
	return { metadataPath: head, rest: trimmed.slice(spaceAt + 1).trim() };
}

function stripMetadataPrefix(line: string, metadataPath: string): string {
	const trimmed = line.trim();
	return trimmed.startsWith(`${metadataPath} `)
		? trimmed.slice(metadataPath.length + 1).trim()
		: trimmed;
}

/**
 * Разбирает XML jUnit-отчёта синтаксического контроля в плоский список находок.
 * Поддерживает форматы `CheckConfig.*` и `syntax-check` 2.x/3.x, а также
 * разбиение многострочных атрибутов (`&#xA;`, `&#10;`, CR/LF).
 *
 * @param xml - Содержимое junit.xml
 * @returns Плоский список находок (по одной на строку ошибки)
 * @throws {Error} Если XML повреждён или не содержит `testsuite`/`testsuites`
 */
export function parseSyntaxCheckFindings(xml: string): SyntaxCheckFinding[] {
	const cases = parseJUnitXml(xml);
	const findings: SyntaxCheckFinding[] = [];

	for (const testCase of cases) {
		if (testCase.status !== 'failed' && testCase.status !== 'error') {
			continue;
		}
		const { metadataPath, rest } = splitCaseName(testCase.name);
		if (!metadataPath) {
			continue;
		}
		const severity = severityFromCase(testCase);
		const lines = splitReportMessageLines(testCase.message ?? testCase.details)
			.map((line) => stripMetadataPrefix(line, metadataPath))
			.filter((line) => line.length > 0);
		if (lines.length === 0 && rest) {
			lines.push(rest);
		}
		const messages = lines.length > 0 ? lines : ['Ошибка синтаксического контроля'];
		for (const message of messages) {
			findings.push({ metadataPath, message, severity });
		}
	}

	return findings;
}

/**
 * Адреса модулей, найденных на диске, относительно корня проекта.
 * Поиск идёт по каждому уникальному пути метаданных один раз.
 */
export async function locateSyntaxCheckFiles(
	findings: readonly SyntaxCheckFinding[],
	locate: (metadataPath: string) => Promise<string | undefined>,
	workspaceRoot: string
): Promise<Map<string, string>> {
	const located = new Map<string, string>();
	for (const metadataPath of new Set(findings.map((finding) => finding.metadataPath))) {
		const absolute = await locate(metadataPath);
		if (absolute) {
			located.set(metadataPath, path.relative(workspaceRoot, absolute).split(path.sep).join('/'));
		}
	}
	return located;
}

/**
 * Переводит находки в ошибки для структурированного ответа команды.
 */
export function toSyntaxCheckErrors(
	findings: SyntaxCheckFinding[],
	located: ReadonlyMap<string, string>,
	configuration: SyntaxCheckSourceRoot
): SyntaxCheckError[] {
	return findings.map((finding) => ({
		filepath:
			located.get(finding.metadataPath) ??
			expectedModulePath(finding.metadataPath, configuration) ??
			finding.metadataPath,
		metadataPath: finding.metadataPath,
		severity: finding.severity,
		message: finding.message,
	}));
}

function expectedModulePath(metadataPath: string, root: SyntaxCheckSourceRoot): string | undefined {
	const relative = resolveBslPathFromMetadata(metadataPath, root.format);
	if (!relative) {
		return undefined;
	}
	const dir = root.dir.split('\\').join('/');
	return path.posix.join(dir === '.' ? '' : dir, root.format === 'edt' ? 'src' : '', relative);
}

// ---------------------------------------------------------------------------
// BSL error position locator
// ---------------------------------------------------------------------------

/** Позиция в тексте (0-based, как `vscode.Position`). */
export interface TextPosition {
	line: number;
	character: number;
}

const IDENTIFIER_CHAR = /[A-Za-zА-Яа-яЁё0-9_]/;

/**
 * Извлекает идентификатор в прямых кавычках или ёлочках «» из текста ошибки.
 */
export function extractQuotedIdentifier(message: string): string | undefined {
	const match = /"([^"]+)"|«([^»]+)»/.exec(message);
	if (!match) {
		return undefined;
	}
	const value = (match[1] ?? match[2] ?? '').trim();
	return value.length > 0 ? value : undefined;
}

/**
 * Преобразователь смещения в строку/столбец по предрассчитанным началам строк.
 */
export class LineMap {
	private readonly lineStarts: number[];

	constructor(text: string) {
		this.lineStarts = [0];
		for (let i = 0; i < text.length; i++) {
			if (text[i] === '\n') {
				this.lineStarts.push(i + 1);
			}
		}
	}

	/**
	 * Возвращает строку/столбец для смещения (бинарный поиск по началам строк).
	 */
	public positionAt(offset: number): TextPosition {
		let low = 0;
		let high = this.lineStarts.length - 1;
		while (low < high) {
			const mid = (low + high + 1) >> 1;
			if (this.lineStarts[mid] <= offset) {
				low = mid;
			} else {
				high = mid - 1;
			}
		}
		return { line: low, character: offset - this.lineStarts[low] };
	}
}

/**
 * Находит смещения вхождений идентификатора как отдельного слова (с учётом кириллицы).
 */
export function findIdentifierOffsets(text: string, identifier: string): number[] {
	const offsets: number[] = [];
	if (!identifier) {
		return offsets;
	}
	let from = 0;
	for (;;) {
		const index = text.indexOf(identifier, from);
		if (index < 0) {
			break;
		}
		const before = index > 0 ? text[index - 1] : '';
		const after =
			index + identifier.length < text.length ? text[index + identifier.length] : '';
		if (!IDENTIFIER_CHAR.test(before) && !IDENTIFIER_CHAR.test(after)) {
			offsets.push(index);
		}
		from = index + identifier.length;
	}
	return offsets;
}
