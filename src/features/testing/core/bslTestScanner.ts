/**
 * Чистый Node-сканер тестовых модулей BSL (xUnit / OneUnit / YAxUnit).
 *
 * Однопроходный потоковый построчный разбор без зависимости от `vscode` и
 * с ограниченным по размеру кэшем по `(mtimeMs, size)` и `(resolvedPath, mode)`.
 *
 * @module testing/core/bslTestScanner
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { METHOD_DECLARATION } from '../../../shared/runtime/conventions';

/** Режим разбора тестового модуля BSL. */
export type BslTestMode = 'xunit' | 'yaxunit';

/** Обнаруженный тестовый кейс (сценарий или тест-метод). */
export interface DiscoveredCase {
	/** Имя сценария / тест-метода (как ожидается в jUnit testcase name). */
	name: string;
	/** Строка объявления, 0-based — для TestItem.range и гуттер-кнопки. */
	line: number;
	/** Теги: Gherkin (@...) без символа @, OneUnit из &Тег у теста и набора. */
	tags?: string[];
	/**
	 * Имя метода-процедуры для точечного запуска, если оно отличается от name.
	 *
	 * У параметризованных тестов name — отображаемое имя набора значений
	 * (напр. «[ibcmd]»), совпадающее с jUnit testcase name, а запускать раннеру
	 * нужно саму процедуру. Для обычных кейсов может не задаваться.
	 */
	methodName?: string;
	/**
	 * Имя группы (контейнера) параметризованного теста — отображаемое имя процедуры.
	 *
	 * В jUnit OneUnit одноимённые наборы значений разных процедур («[ibcmd]») лежат
	 * во вложенных testsuite с этим именем. Для обычных кейсов пусто.
	 */
	groupName?: string;
}

/** Результат разбора тестового файла. */
export interface DiscoveredFile {
	/**
	 * Заголовок файла: имя Функционала, у модуля YAxUnit «Расширение.Модуль»;
	 * пусто — берётся имя файла.
	 */
	label?: string;
	/** Строка заголовка файла, 0-based. */
	labelLine?: number;
	/** Обнаруженные кейсы. */
	cases: DiscoveredCase[];
}

/** Служебные экспортные методы фреймворков, не являющиеся тестами. */
const SERVICE_METHOD_NAMES = new Set(
	[
		'ИсполняемыеСценарии',
		'ЗаполнитьНаборТестов',
		'ПолучитьСписокТестов',
		'Инициализация',
		'ПередЗапускомТеста',
		'ПослеЗапускаТеста',
		'ПередЗапускомНабораТестов',
		'ПослеЗапускаНабораТестов',
		'ПередВсемиТестами',
		'ПослеВсехТестов',
		'УстановитьКонтекст',
	].map((name) => name.toLowerCase())
);

/** Признак экспортности в строке объявления (\b не работает с кириллицей — используем lookahead). */
const EXPORT_REGEX = /\)\s*(?:Экспорт|Export)(?![\wа-яёА-ЯЁ])/i;

/** Вызов регистрации теста YAxUnit: `.Добавить[Серверный|Клиентский]Тест("Имя")`. */
const ADD_TEST_REGEX = /\.\s*Добавить(?:Серверный|Клиентский)?Тест\s*\(\s*"([^"]+)"/gi;

/** Признак модуля с зарегистрированными тестами YAxUnit. */
const HAS_ADD_TEST_REGEX = /\.\s*Добавить(?:Серверный|Клиентский)?Тест\s*\(/i;

/** Признак наличия процедуры/функции `ИсполняемыеСценарии`. */
const EXEC_SCENARIOS_REGEX = /ИсполняемыеСценарии/i;

/** Признак xUnit-модуля по методам регистрации или аннотациям. */
const XUNIT_METHOD_MARKER_REGEX = /ИсполняемыеСценарии|ЗаполнитьНаборТестов|ПолучитьСписокТестов/i;
const XUNIT_ANNOTATION_MARKER_REGEX = /^\s*&(?:Тест|Test|ПараметризованныйТест|ParameterizedTest)(?![\wа-яёА-ЯЁ])/i;

/** Аннотации OneUnit / 1testrunner. */
const TEST_ANNOTATION_REGEX = /^\s*&(?:Тест|Test)\s*(?:\/\/.*)?$/i;
const PARAMETERIZED_ANNOTATION_REGEX =
	/^\s*&(?:ПараметризованныйТест|ParameterizedTest)\s*(?:\(\s*"((?:[^"]|"")*)"\s*\))?\s*(?:\/\/.*)?$/i;
const VALUE_SOURCE_ANNOTATION_REGEX = /^\s*&(?:ИсточникЗначение|ValueSource)\s*\((.*)\)\s*(?:\/\/.*)?$/i;
const DISPLAY_NAME_ANNOTATION_REGEX =
	/^\s*&(?:ОтображаемоеИмя|DisplayName)\s*\(\s*"((?:[^"]|"")*)"\s*\)\s*(?:\/\/.*)?$/i;
const TAG_ANNOTATION_REGEX = /^\s*&Тег\s*\(\s*"((?:[^"]|"")*)"\s*\)\s*(?:\/\/.*)?$/i;
const SUITE_ANNOTATION_REGEX = /^\s*&ТестовыйНабор\s*(?:\(.*\))?\s*(?:\/\/.*)?$/i;
const ANY_ANNOTATION_REGEX = /^\s*&/;

const DEFAULT_PARAM_NAME_TEMPLATE = '{Параметры}';
const MAX_YAXUNIT_CARRY_CHARS = 512;
const MAX_CACHE_ENTRIES = 512;

interface BslCacheEntry {
	mtimeMs: number;
	size: number;
	value: DiscoveredFile | undefined;
}

const bslFileCache = new Map<string, BslCacheEntry>();

function normalizeCachePath(filePath: string): string {
	const resolved = path.resolve(filePath);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function cacheKey(filePath: string, mode: BslTestMode): string {
	return `${normalizeCachePath(filePath)}\u0000${mode}`;
}

function setBoundedCache(key: string, entry: BslCacheEntry): void {
	if (bslFileCache.has(key)) {
		bslFileCache.delete(key);
	} else if (bslFileCache.size >= MAX_CACHE_ENTRIES) {
		const oldest = bslFileCache.keys().next().value;
		if (oldest !== undefined) {
			bslFileCache.delete(oldest);
		}
	}
	bslFileCache.set(key, entry);
}

/**
 * Сбрасывает запись кэша сканера BSL-тестов для файла или весь кэш целиком.
 */
export function invalidateBslTestScannerCache(filePath?: string): void {
	if (filePath === undefined) {
		bslFileCache.clear();
		return;
	}
	bslFileCache.delete(cacheKey(filePath, 'xunit'));
	bslFileCache.delete(cacheKey(filePath, 'yaxunit'));
}

/**
 * Полностью очищает кэш сканера BSL-тестов.
 */
export function clearBslTestScannerCache(): void {
	bslFileCache.clear();
}

/**
 * Потоково перебирает строки текста без выделения массива под весь файл.
 * Поддерживает `\r\n`, `\n` и `\r` аналогично `split(/\r\n|\r|\n/)`.
 */
function forEachLine(text: string, visit: (line: string, lineIndex: number) => boolean | void): void {
	let lineIndex = 0;
	let start = 0;
	const len = text.length;
	for (let i = 0; i < len; i++) {
		const ch = text.charCodeAt(i);
		if (ch === 13 /* \r */ || ch === 10 /* \n */) {
			if (visit(text.slice(start, i), lineIndex++) === false) {
				return;
			}
			if (ch === 13 && i + 1 < len && text.charCodeAt(i + 1) === 10) {
				i++;
			}
			start = i + 1;
		}
	}
	visit(text.slice(start), lineIndex);
}

/**
 * Удаляет однострочный комментарий `//...` с учётом строковых литералов `"..."`
 * (включая экранированные двойные кавычки `""`).
 */
function stripLineComment(line: string): string {
	let inString = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === '"') {
			inString = !inString;
			continue;
		}
		if (!inString && ch === '/' && line[i + 1] === '/') {
			return line.slice(0, i);
		}
	}
	return line;
}

function countNewlinesBefore(text: string, limit: number): number {
	let count = 0;
	const end = Math.min(limit, text.length);
	for (let i = 0; i < end; i++) {
		if (text.charCodeAt(i) === 10) {
			count++;
		}
	}
	return count;
}

function trimYaxCarry(rest: string, baseLine: number, chunk: string, offset: number): { text: string; line: number } {
	const dotIdx = rest.lastIndexOf('.');
	const addIdx = rest.toLowerCase().lastIndexOf('добавить');
	const keepFrom = dotIdx >= 0 ? dotIdx : addIdx;
	if (keepFrom >= 0 && rest.length - keepFrom <= MAX_YAXUNIT_CARRY_CHARS) {
		return {
			text: rest.slice(keepFrom),
			line: baseLine + countNewlinesBefore(chunk, offset + keepFrom),
		};
	}
	return { text: '', line: 0 };
}

function splitAnnotationArgs(argsText: string): string[] {
	const args: string[] = [];
	let current = '';
	let quote: '"' | "'" | undefined;

	for (let i = 0; i < argsText.length; i++) {
		const ch = argsText[i];
		if (quote) {
			current += ch;
			if (ch === quote) {
				if (argsText[i + 1] === quote) {
					current += argsText[++i];
				} else {
					quote = undefined;
				}
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			current += ch;
		} else if (ch === ',') {
			args.push(current.trim());
			current = '';
		} else {
			current += ch;
		}
	}
	if (current.trim().length > 0 || args.length > 0) {
		args.push(current.trim());
	}
	return args;
}

function renderParamValue(token: string): string {
	if (token.length >= 2 && token.startsWith('"') && token.endsWith('"')) {
		return token.slice(1, -1).replaceAll('""', '"');
	}
	return token;
}

function renderParameterizedName(template: string, displayName: string, valueTokens: string[]): string {
	const params = `[${valueTokens.map(renderParamValue).join(', ')}]`;
	return template.replaceAll('{ОтображаемоеИмя}', displayName).replaceAll('{Параметры}', params);
}

interface AnnotationBlock {
	isTest: boolean;
	isParameterized: boolean;
	template: string;
	displayName?: string;
	valueSets: string[][];
	tags: string[];
	isSuite: boolean;
}

function createAnnotationBlock(): AnnotationBlock {
	return {
		isTest: false,
		isParameterized: false,
		template: DEFAULT_PARAM_NAME_TEMPLATE,
		valueSets: [],
		tags: [],
		isSuite: false,
	};
}

function applyAnnotationLine(block: AnnotationBlock, line: string): void {
	if (TEST_ANNOTATION_REGEX.test(line)) {
		block.isTest = true;
		return;
	}
	const param = PARAMETERIZED_ANNOTATION_REGEX.exec(line);
	if (param) {
		block.isParameterized = true;
		if (param[1] !== undefined) {
			block.template = param[1].replaceAll('""', '"');
		}
		return;
	}
	const source = VALUE_SOURCE_ANNOTATION_REGEX.exec(line);
	if (source) {
		block.valueSets.push(splitAnnotationArgs(source[1]));
		return;
	}
	const display = DISPLAY_NAME_ANNOTATION_REGEX.exec(line);
	if (display) {
		block.displayName = display[1].replaceAll('""', '"');
		return;
	}
	const tag = TAG_ANNOTATION_REGEX.exec(line);
	if (tag) {
		block.tags.push(tag[1].replaceAll('""', '"'));
		return;
	}
	if (SUITE_ANNOTATION_REGEX.test(line)) {
		block.isSuite = true;
	}
}

function caseTags(own: readonly string[], suite: readonly string[]): string[] | undefined {
	const tags = [...new Set([...own, ...suite].filter((tag) => tag.length > 0))];
	return tags.length > 0 ? tags : undefined;
}

/**
 * Проверяет, является ли содержимое тестовым модулем для заданного режима.
 */
export function isBslTestModule(content: string, mode: BslTestMode): boolean {
	const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;

	if (mode === 'yaxunit') {
		let hasExec = false;
		let hasAdd = false;
		let carryText = '';
		let carryLine = 0;

		forEachLine(text, (line, lineIndex) => {
			if (!hasExec && EXEC_SCENARIOS_REGEX.test(line)) {
				hasExec = true;
			}
			if (!hasAdd) {
				const code = stripLineComment(line);
				if (code.trim().length > 0 || carryText.length > 0) {
					const chunk = carryText.length > 0 ? `${carryText}\n${code}` : code;
					const baseLine = carryText.length > 0 ? carryLine : lineIndex;
					if (HAS_ADD_TEST_REGEX.test(chunk)) {
						hasAdd = true;
					} else {
						const next = trimYaxCarry(chunk, baseLine, chunk, 0);
						carryText = next.text;
						carryLine = next.line;
					}
				}
			}
			if (hasExec && hasAdd) {
				return false;
			}
		});

		return hasExec && hasAdd;
	}

	let found = false;
	forEachLine(text, (line) => {
		if (XUNIT_METHOD_MARKER_REGEX.test(line) || XUNIT_ANNOTATION_MARKER_REGEX.test(line)) {
			found = true;
			return false;
		}
	});
	return found;
}

/**
 * Разбирает тестовый модуль BSL за один потоковый проход.
 *
 * @param content - Содержимое модуля (BOM допустим)
 * @param mode - Режим разбора ('xunit' или 'yaxunit')
 * @returns Структура файла или undefined, если файл не является тестовым модулем
 */
export function parseBslTestModule(content: string, mode: BslTestMode): DiscoveredFile | undefined {
	const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;

	const exportedMethods = new Map<string, { name: string; line: number }>();
	let pendingExport: { name: string; line: number; maxLine: number } | undefined;

	// Состояние режима 'xunit'
	let hasXunitMarker = false;
	let pendingBlock: AnnotationBlock | undefined;
	const annotatedDeclarations: { line: number; methodName: string; block: AnnotationBlock }[] = [];

	// Состояние режима 'yaxunit'
	let hasExecScenarios = false;
	let hasAddTest = false;
	let yaxCarryText = '';
	let yaxCarryLine = 0;
	const seenYax = new Set<string>();
	const registeredTests: { name: string; line: number }[] = [];

	forEachLine(text, (line, lineIndex) => {
		const decl = METHOD_DECLARATION.exec(line);
		if (decl) {
			pendingExport = { name: decl[1], line: lineIndex, maxLine: lineIndex + 3 };
		}

		if (pendingExport && lineIndex <= pendingExport.maxLine) {
			if (EXPORT_REGEX.test(line)) {
				exportedMethods.set(pendingExport.name.toLowerCase(), {
					name: pendingExport.name,
					line: pendingExport.line,
				});
				pendingExport = undefined;
			} else if (lineIndex === pendingExport.maxLine) {
				pendingExport = undefined;
			}
		}

		if (mode === 'yaxunit') {
			if (!hasExecScenarios && EXEC_SCENARIOS_REGEX.test(line)) {
				hasExecScenarios = true;
			}
			const code = stripLineComment(line);
			if (code.trim().length > 0 || yaxCarryText.length > 0) {
				const chunk = yaxCarryText.length > 0 ? `${yaxCarryText}\n${code}` : code;
				const baseLine = yaxCarryText.length > 0 ? yaxCarryLine : lineIndex;
				if (!hasAddTest && HAS_ADD_TEST_REGEX.test(chunk)) {
					hasAddTest = true;
				}
				ADD_TEST_REGEX.lastIndex = 0;
				let lastMatchEnd = 0;
				let match: RegExpExecArray | null;
				while ((match = ADD_TEST_REGEX.exec(chunk)) !== null) {
					const name = match[1].trim();
					const key = name.toLowerCase();
					if (name.length > 0 && !seenYax.has(key)) {
						seenYax.add(key);
						registeredTests.push({
							name,
							line: baseLine + countNewlinesBefore(chunk, match.index),
						});
					}
					lastMatchEnd = ADD_TEST_REGEX.lastIndex;
				}
				const rest = chunk.slice(lastMatchEnd);
				const next = trimYaxCarry(rest, baseLine, chunk, lastMatchEnd);
				yaxCarryText = next.text;
				yaxCarryLine = next.line;
			}
			return;
		}

		// Режим 'xunit'
		if (!hasXunitMarker && (XUNIT_METHOD_MARKER_REGEX.test(line) || XUNIT_ANNOTATION_MARKER_REGEX.test(line))) {
			hasXunitMarker = true;
		}

		if (decl) {
			if (pendingBlock) {
				annotatedDeclarations.push({
					line: lineIndex,
					methodName: decl[1],
					block: pendingBlock,
				});
				pendingBlock = undefined;
			}
			return;
		}

		const trimmed = line.trim();
		if (trimmed.length === 0 || trimmed.startsWith('//')) {
			return;
		}
		if (ANY_ANNOTATION_REGEX.test(line)) {
			pendingBlock ??= createAnnotationBlock();
			applyAnnotationLine(pendingBlock, line);
			return;
		}
		pendingBlock = undefined;
	});

	if (mode === 'yaxunit') {
		if (!hasExecScenarios || !hasAddTest) {
			return undefined;
		}
		const cases: DiscoveredCase[] = registeredTests.map((reg) => {
			const method = exportedMethods.get(reg.name.toLowerCase());
			return {
				name: method?.name ?? reg.name,
				line: method?.line ?? reg.line,
			};
		});
		return cases.length > 0 ? { cases } : undefined;
	}

	if (!hasXunitMarker) {
		return undefined;
	}

	const suiteTags = annotatedDeclarations.find((item) => item.block.isSuite)?.block.tags ?? [];
	const annotatedCases: DiscoveredCase[] = [];
	for (const { line, methodName, block } of annotatedDeclarations) {
		if (!block.isTest && !block.isParameterized) {
			continue;
		}
		const displayName = block.displayName ?? methodName;
		const tags = caseTags(block.tags, suiteTags);
		if (block.isParameterized && block.valueSets.length > 0) {
			for (const valueSet of block.valueSets) {
				annotatedCases.push({
					name: renderParameterizedName(block.template, displayName, valueSet),
					line,
					methodName,
					groupName: displayName,
					...(tags ? { tags } : {}),
				});
			}
			continue;
		}
		annotatedCases.push({ name: displayName, line, methodName, ...(tags ? { tags } : {}) });
	}
	if (annotatedCases.length > 0) {
		return { cases: annotatedCases };
	}

	const cases: DiscoveredCase[] = [];
	for (const { name, line } of exportedMethods.values()) {
		if (!SERVICE_METHOD_NAMES.has(name.toLowerCase())) {
			cases.push({ name, line });
		}
	}
	cases.sort((a, b) => a.line - b.line);
	return cases.length > 0 ? { cases } : undefined;
}

/**
 * Асинхронно читает и разбирает BSL-файл тестов с кэшем по `(resolvedPath, mode)` и `(mtimeMs, size)`.
 */
export async function scanBslTestFile(
	filePath: string,
	mode: BslTestMode
): Promise<DiscoveredFile | undefined> {
	const resolved = path.resolve(filePath);
	const key = cacheKey(resolved, mode);
	const stat = await fs.stat(resolved);
	const cached = bslFileCache.get(key);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
		bslFileCache.delete(key);
		bslFileCache.set(key, cached);
		return cached.value;
	}
	const content = await fs.readFile(resolved, 'utf8');
	const parsed = parseBslTestModule(content, mode);
	setBoundedCache(key, { mtimeMs: stat.mtimeMs, size: stat.size, value: parsed });
	return parsed;
}
