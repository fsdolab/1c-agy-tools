/**
 * Чистые Node-парсеры отчётов прогонов и синтаксического контроля:
 * - jUnit / xUnit / YAxUnit XML (`fast-xml-parser`),
 * - Cucumber JSON (Vanessa Automation),
 * - извлечение пар expected/actual для diff,
 * - сводка прогона (`readRunSummary`, `formatRunSummary`, `0 sync_fs`).
 *
 * @module testing/core/reportParsers
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { TestRunStats } from '../../../shared/runtime/executionContracts';

// ---------------------------------------------------------------------------
// Expected / Actual extraction
// ---------------------------------------------------------------------------

/** Пара значений для diff-представления падения. */
export interface ExpectedActual {
	/** Ожидаемое значение. */
	expected: string;
	/** Фактическое значение. */
	actual: string;
}

const EXPECTED = '(?:ожидаемое(?:\\s+значение)?|ожидаемый(?:\\s+результат)?|ожида(?:ется|ем|ли)|expected)';
const ACTUAL_STRONG =
	'(?:фактическое(?:\\s+значение)?|фактический(?:\\s+результат)?|фактически|получено|получили|but\\s+was|but\\s+got|actual(?:\\s+value)?)';
const ACTUAL_ANY = `(?:${ACTUAL_STRONG}|was|got)`;

const EXPECTED_ACTUAL_PATTERNS: RegExp[] = [
	new RegExp(`${EXPECTED}\\s*:?\\s*<([\\s\\S]*?)>\\s*${ACTUAL_ANY}\\s*:?\\s*<([\\s\\S]*?)>`, 'i'),
	new RegExp(`${EXPECTED}\\s*:?\\s*([\\s\\S]+?)\\s*[\\r\\n;,.]+\\s*${ACTUAL_ANY}\\s*:?\\s*([\\s\\S]+)`, 'i'),
	new RegExp(`${EXPECTED}\\s*:?\\s*([\\s\\S]+?)\\s+${ACTUAL_STRONG}\\s*:?\\s*([\\s\\S]+)`, 'i'),
];

function cleanDiffValue(value: string): string {
	const trimmed = value.trim();
	const wrapped = /^<([\s\S]*)>$|^"([\s\S]*)"$|^'([\s\S]*)'$|^«([\s\S]*)»$/.exec(trimmed);
	if (wrapped) {
		return (wrapped[1] ?? wrapped[2] ?? wrapped[3] ?? wrapped[4]).trim();
	}
	return trimmed;
}

/**
 * Пытается извлечь пару «ожидаемое/фактическое» из переданных текстов падения.
 */
export function extractExpectedActual(...texts: (string | undefined)[]): ExpectedActual | undefined {
	for (const text of texts) {
		if (!text) {
			continue;
		}
		for (const pattern of EXPECTED_ACTUAL_PATTERNS) {
			const match = pattern.exec(text);
			if (!match) {
				continue;
			}
			const expected = cleanDiffValue(match[1]);
			const actual = cleanDiffValue(match[2]);
			if (expected === actual || (expected === '' && actual === '')) {
				continue;
			}
			return { expected, actual };
		}
	}
	return undefined;
}

// ---------------------------------------------------------------------------
// JUnit / xUnit / YAxUnit XML parser (fast-xml-parser)
// ---------------------------------------------------------------------------

/**
 * Разбивает числовые сущности перевода строки (`&#xA;`, `&#10;`, CR/LF),
 * которые `fast-xml-parser` оставляет нераскрытыми в атрибутах.
 */
export const LINE_BREAK_PATTERN = /&#x0*a;|&#0*10;|&#x0*d;|&#0*13;|\r\n|\r|\n/gi;

/** Разбирает многострочное сообщение из атрибута отчёта в непустые строки. */
export function splitReportMessageLines(message: string | undefined): string[] {
	if (!message) {
		return [];
	}
	return message
		.split(LINE_BREAK_PATTERN)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

/** Результат одного testcase из jUnit-отчёта. */
export interface JUnitCase {
	/** Имя набора (testsuite name). */
	suiteName: string;
	/** Атрибут package набора (YAxUnit пишет в него имя расширения). */
	suitePackage?: string;
	/** Атрибут classname testcase. */
	className: string;
	/** Атрибут name testcase. */
	name: string;
	/** Атрибут file testcase (путь к файлу теста; OneUnit его проставляет). */
	file?: string;
	/** Статус по дочерним элементам или атрибуту status. */
	status: 'passed' | 'failed' | 'error' | 'skipped';
	/** Длительность в миллисекундах. */
	timeMs?: number;
	/** Краткое сообщение об ошибке (атрибут message). */
	message?: string;
	/** Подробности падения (текст элемента failure/error). */
	details?: string;
	/** Ожидаемое значение (для diff-представления). */
	expected?: string;
	/** Фактическое значение (для diff-представления). */
	actual?: string;
}

function toArray<T>(value: T | T[] | undefined): T[] {
	if (value === undefined || value === null) {
		return [];
	}
	return Array.isArray(value) ? value : [value];
}

function extractFailureInfo(node: unknown): { message?: string; details?: string } {
	if (node === undefined || node === null) {
		return {};
	}
	if (typeof node === 'string') {
		return { details: node.trim() || undefined };
	}
	if (typeof node === 'object') {
		const obj = node as Record<string, unknown>;
		const message = typeof obj['@_message'] === 'string' ? obj['@_message'] : undefined;
		const text = typeof obj['#text'] === 'string' ? obj['#text'].trim() : undefined;
		return { message, details: text || undefined };
	}
	return {};
}

function parseTimeMs(time: unknown): number | undefined {
	if (time === undefined || time === null) {
		return undefined;
	}
	const normalized = String(time).replace(',', '.');
	const seconds = Number.parseFloat(normalized);
	if (Number.isNaN(seconds)) {
		return undefined;
	}
	return Math.round(seconds * 1000);
}

function parseTestCase(
	testcase: Record<string, unknown>,
	suiteName: string,
	suitePackage: string | undefined,
	suiteFile: string | undefined
): JUnitCase {
	const failures = toArray(testcase['failure']);
	const errors = toArray(testcase['error']);
	const skipped = toArray(testcase['skipped']);

	let status: JUnitCase['status'] = 'passed';
	let failureNode: unknown;
	if (failures.length > 0) {
		status = 'failed';
		failureNode = failures[0];
	} else if (errors.length > 0) {
		status = 'error';
		failureNode = errors[0];
	} else if (skipped.length > 0) {
		status = 'skipped';
		failureNode = skipped[0];
	} else {
		const statusAttr = String(testcase['@_status'] ?? '').toLowerCase();
		if (statusAttr === 'skipped' || statusAttr === 'pending' || statusAttr === 'notrun') {
			status = 'skipped';
		} else if (statusAttr === 'failed' || statusAttr === 'broken') {
			status = 'failed';
		} else if (statusAttr === 'error') {
			status = 'error';
		}
	}

	const { message, details } = extractFailureInfo(failureNode);
	const diff = extractExpectedActual(message, details);

	const file = typeof testcase['@_file'] === 'string' ? testcase['@_file'] : suiteFile;
	return {
		suiteName,
		suitePackage,
		className: typeof testcase['@_classname'] === 'string' ? testcase['@_classname'] : '',
		name: typeof testcase['@_name'] === 'string' ? testcase['@_name'] : String(testcase['@_name'] ?? ''),
		file: file && file.length > 0 ? file : undefined,
		status,
		timeMs: parseTimeMs(testcase['@_time']),
		message,
		details,
		expected: diff?.expected,
		actual: diff?.actual,
	};
}

function collectFromSuite(suite: Record<string, unknown>, results: JUnitCase[]): void {
	const suiteName = typeof suite['@_name'] === 'string' ? suite['@_name'] : '';
	const suitePackage =
		typeof suite['@_package'] === 'string' && suite['@_package'].length > 0 ? suite['@_package'] : undefined;
	const suiteFile = typeof suite['@_file'] === 'string' ? suite['@_file'] : undefined;

	for (const testcase of toArray(suite['testcase'])) {
		if (testcase && typeof testcase === 'object') {
			results.push(parseTestCase(testcase as Record<string, unknown>, suiteName, suitePackage, suiteFile));
		}
	}

	for (const nested of toArray(suite['testsuite'])) {
		if (nested && typeof nested === 'object') {
			collectFromSuite(nested as Record<string, unknown>, results);
		}
	}
}

const JUNIT_XML_PARSER = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	parseAttributeValue: false,
	parseTagValue: false,
	trimValues: false,
});

/**
 * Разбирает jUnit / xUnit / YAxUnit XML отчёт через `fast-xml-parser`.
 *
 * @param xml - Содержимое XML-файла
 * @returns Список testcase
 * @throws {Error} Если XML повреждён или не содержит testsuite/testsuites
 */
export function parseJUnitXml(xml: string): JUnitCase[] {
	const cleanXml = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
	const validation = XMLValidator.validate(cleanXml);
	if (validation !== true) {
		throw new Error(`Не удалось разобрать jUnit XML: ${validation.err.msg}`);
	}

	let parsed: Record<string, unknown>;
	try {
		parsed = JUNIT_XML_PARSER.parse(cleanXml) as Record<string, unknown>;
	} catch (error) {
		throw new Error(`Не удалось разобрать jUnit XML: ${(error as Error).message}`);
	}

	const results: JUnitCase[] = [];
	const hasTestsuites = parsed !== null && typeof parsed === 'object' && Object.prototype.hasOwnProperty.call(parsed, 'testsuites');
	const hasTestsuite = parsed !== null && typeof parsed === 'object' && Object.prototype.hasOwnProperty.call(parsed, 'testsuite');

	if (hasTestsuites) {
		const testsuites = parsed['testsuites'];
		if (testsuites && typeof testsuites === 'object') {
			for (const suite of toArray((testsuites as Record<string, unknown>)['testsuite'])) {
				if (suite && typeof suite === 'object') {
					collectFromSuite(suite as Record<string, unknown>, results);
				}
			}
		}
	} else if (hasTestsuite) {
		const testsuite = parsed['testsuite'];
		if (testsuite && typeof testsuite === 'object') {
			collectFromSuite(testsuite as Record<string, unknown>, results);
		}
	} else {
		throw new Error('jUnit XML не содержит элементов testsuites/testsuite');
	}

	return results;
}

// ---------------------------------------------------------------------------
// Cucumber JSON parser
// ---------------------------------------------------------------------------

interface CucumberStepResult {
	status?: string;
	duration?: number;
	error_message?: string;
}

interface CucumberStep {
	keyword?: string;
	name?: string;
	result?: CucumberStepResult;
}

interface CucumberElement {
	name?: string;
	type?: string;
	keyword?: string;
	steps?: CucumberStep[];
}

interface CucumberFeature {
	name?: string;
	elements?: CucumberElement[];
}

function elementStatus(steps: CucumberStep[]): JUnitCase['status'] {
	let hasPassed = false;
	for (const step of steps) {
		const status = step.result?.status?.toLowerCase();
		if (status === 'failed' || status === 'undefined') {
			return 'failed';
		}
		if (status === 'passed') {
			hasPassed = true;
		}
	}
	return hasPassed ? 'passed' : 'skipped';
}

function firstError(steps: CucumberStep[]): { message?: string; details?: string } {
	for (const step of steps) {
		const status = step.result?.status?.toLowerCase();
		if (status === 'failed' || status === 'undefined') {
			const stepTitle = `${step.keyword ?? ''}${step.name ?? ''}`.trim();
			return {
				message: stepTitle.length > 0 ? `Шаг: ${stepTitle}` : undefined,
				details: step.result?.error_message,
			};
		}
	}
	return {};
}

/**
 * Разбирает отчёт Cucumber JSON (Vanessa Automation) в список `JUnitCase`.
 *
 * @throws {Error} Если JSON повреждён или имеет неожиданную структуру
 */
export function parseCucumberJson(json: string): JUnitCase[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch (error) {
		throw new Error(`Не удалось разобрать Cucumber JSON: ${(error as Error).message}`);
	}

	if (!Array.isArray(parsed)) {
		throw new Error('Cucumber JSON: ожидался массив фич');
	}

	const results: JUnitCase[] = [];

	for (const feature of parsed as CucumberFeature[]) {
		if (!feature || typeof feature !== 'object') {
			continue;
		}
		const featureName = feature.name ?? '';

		for (const element of feature.elements ?? []) {
			if (!element || typeof element !== 'object') {
				continue;
			}
			if (element.type !== undefined && element.type !== 'scenario') {
				continue;
			}

			const steps = element.steps ?? [];
			const status = elementStatus(steps);
			const { message, details } = firstError(steps);
			const diff = extractExpectedActual(details, message);

			let totalNs = 0;
			let hasDuration = false;
			for (const step of steps) {
				if (typeof step.result?.duration === 'number') {
					totalNs += step.result.duration;
					hasDuration = true;
				}
			}

			results.push({
				suiteName: featureName,
				className: featureName,
				name: element.name ?? '',
				status,
				timeMs: hasDuration ? Math.round(totalNs / 1_000_000) : undefined,
				message,
				details,
				expected: diff?.expected,
				actual: diff?.actual,
			});
		}
	}

	return results;
}

// ---------------------------------------------------------------------------
// Run report summary (async fs/promises)
// ---------------------------------------------------------------------------

const MAX_FAILED_IN_SUMMARY = 20;

/** Формат отчёта прогона. */
export type RunReportFormat = 'junit' | 'cucumber';

async function collectReportFiles(reportPath: string, extension: string): Promise<string[]> {
	try {
		const stat = await fs.stat(reportPath);
		if (stat.isFile()) {
			return [reportPath];
		}
		const entries = await fs.readdir(reportPath, { withFileTypes: true });
		return entries
			.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(extension))
			.map((entry) => path.join(reportPath, entry.name));
	} catch {
		return [];
	}
}

/**
 * Читает отчёт прогона (файл или каталог) новее `notBeforeMs` и строит сводку.
 */
export async function readRunSummary(
	reportPath: string,
	notBeforeMs: number,
	format: RunReportFormat = 'junit'
): Promise<TestRunStats | undefined> {
	const files = await collectReportFiles(reportPath, format === 'cucumber' ? '.json' : '.xml');
	const cases: JUnitCase[] = [];
	let freshFiles = 0;
	for (const file of files) {
		try {
			const stat = await fs.stat(file);
			if (stat.mtimeMs < notBeforeMs) {
				continue;
			}
			const content = await fs.readFile(file, 'utf8');
			cases.push(...(format === 'cucumber' ? parseCucumberJson(content) : parseJUnitXml(content)));
			freshFiles++;
		} catch {
			// нечитаемый или повреждённый файл сводку не пополняет
		}
	}
	if (freshFiles === 0) {
		return undefined;
	}

	return {
		total: cases.length,
		passed: cases.filter((c) => c.status === 'passed').length,
		failed: cases.filter((c) => c.status === 'failed').length,
		errors: cases.filter((c) => c.status === 'error').length,
		skipped: cases.filter((c) => c.status === 'skipped').length,
		reportPath,
		failedTests: cases
			.filter((c) => c.status === 'failed' || c.status === 'error')
			.slice(0, MAX_FAILED_IN_SUMMARY)
			.map((c) => (c.suiteName && c.suiteName !== c.name ? `${c.suiteName}: ${c.name}` : c.name)),
	};
}

/**
 * Текстовая сводка прогона для stdout структурированного результата.
 */
export function formatRunSummary(stats: TestRunStats): string {
	const lines = [
		`Тестов: ${stats.total}, успешно: ${stats.passed}, упало: ${stats.failed}, ошибок: ${stats.errors}, пропущено: ${stats.skipped}`,
		`Отчёт: ${stats.reportPath}`,
	];
	if (stats.failedTests.length > 0) {
		lines.push('Упавшие тесты:');
		for (const name of stats.failedTests) {
			lines.push(`  - ${name}`);
		}
		const hidden = stats.failed + stats.errors - stats.failedTests.length;
		if (hidden > 0) {
			lines.push(`  ... и ещё ${hidden}`);
		}
	}
	return lines.join('\n');
}
