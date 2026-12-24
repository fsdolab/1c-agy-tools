/**
 * Чистый Node-коррелятор результатов jUnit/Cucumber отчётов с элементами дерева тестов
 * и маршрутизатор кейсов батч-прогона по файлам (`0` импортов `vscode`).
 *
 * @module testing/core/testResultCorrelator
 */

import * as path from 'node:path';
import type { JUnitCase } from './reportParsers';
import { normalizeTestName } from './testPlanScheduler';

// ---------------------------------------------------------------------------
// Result mapping (report cases -> known tree cases)
// ---------------------------------------------------------------------------

/** Описание известного кейса дерева для сопоставления. */
export interface KnownCase {
	/** ID элемента TestItem. */
	id: string;
	/** Имя кейса из исходника. */
	caseName: string;
	/**
	 * Имя группы (контейнера) для различения одноимённых кейсов.
	 * Для обычных кейсов не задаётся.
	 */
	suiteName?: string;
}

/** Сообщение о падении одного testcase. */
export interface FailureMessage {
	/** Текст сообщения (message + details). */
	text: string;
	/** Ожидаемое значение для diff (только вместе с actual). */
	expected?: string;
	/** Фактическое значение для diff (только вместе с expected). */
	actual?: string;
}

/** Агрегированный результат одного элемента дерева. */
export interface MappedResult {
	/** Итоговый статус: error > failed > passed; skipped — если все пропущены. */
	status: 'passed' | 'failed' | 'error' | 'skipped';
	/** Суммарная длительность, мс (undefined, если ни один testcase не содержал time). */
	durationMs?: number;
	/** Сообщения падений (message + details), в порядке встречаемости. */
	messages: FailureMessage[];
}

/** Результат сопоставления отчёта с деревом. */
export interface MappingOutcome {
	/** Результаты по ID элементов. */
	results: Map<string, MappedResult>;
	/** testcase, которые не удалось привязать ни к одному кейсу. */
	unmatched: JUnitCase[];
}

function suiteNameKey(suiteName: string, normalizedName: string): string {
	return `${normalizeTestName(suiteName)}\u0000${normalizedName}`;
}

const KNOWN_PREFIXES = [/^сценарий:\s*/i, /^scenario:\s*/i, /^структура сценария:\s*/i];
const LEADING_NUMBER_REGEX = /^\d+\s*[.)\-—]\s*/;

function stripDecorations(name: string): string {
	let result = name.replace(LEADING_NUMBER_REGEX, '');
	for (const prefix of KNOWN_PREFIXES) {
		result = result.replace(prefix, '');
	}
	return result.trim();
}

function findMatch(
	junitCase: JUnitCase,
	exact: Map<string, string>,
	caseInsensitive: Map<string, string>,
	bySuiteAndName: Map<string, string>,
	known: { id: string; normalized: string; lower: string }[]
): string | undefined {
	const normalized = normalizeTestName(junitCase.name);

	if (junitCase.suiteName) {
		const suiteHit = bySuiteAndName.get(suiteNameKey(junitCase.suiteName, normalized));
		if (suiteHit !== undefined) {
			return suiteHit;
		}
	}

	const exactHit = exact.get(normalized);
	if (exactHit !== undefined) {
		return exactHit;
	}

	const lower = normalized.toLowerCase();
	const ciHit = caseInsensitive.get(lower);
	if (ciHit !== undefined) {
		return ciHit;
	}

	const stripped = stripDecorations(normalized).toLowerCase();
	if (stripped.length > 0) {
		const strippedHit = caseInsensitive.get(stripped);
		if (strippedHit !== undefined) {
			return strippedHit;
		}
	}

	const candidates = known.filter(
		(candidate) =>
			candidate.lower.length >= 3 &&
			(lower.includes(candidate.lower) || candidate.lower.includes(lower))
	);
	return candidates.length === 1 ? candidates[0].id : undefined;
}

function aggregate(bucket: JUnitCase[]): MappedResult {
	let status: MappedResult['status'] = 'skipped';
	let durationMs: number | undefined;
	const messages: FailureMessage[] = [];

	const hasError = bucket.some((c) => c.status === 'error');
	const hasFailed = bucket.some((c) => c.status === 'failed');
	const hasPassed = bucket.some((c) => c.status === 'passed');

	if (hasError) {
		status = 'error';
	} else if (hasFailed) {
		status = 'failed';
	} else if (hasPassed) {
		status = 'passed';
	}

	for (const junitCase of bucket) {
		if (junitCase.timeMs !== undefined) {
			durationMs = (durationMs ?? 0) + junitCase.timeMs;
		}
		if (junitCase.status === 'failed' || junitCase.status === 'error') {
			const parts = [junitCase.message, junitCase.details].filter(
				(part): part is string => typeof part === 'string' && part.length > 0
			);
			const message: FailureMessage = {
				text: parts.length > 0 ? parts.join('\n') : 'Тест не пройден (без подробностей в отчёте)',
			};
			if (junitCase.expected !== undefined && junitCase.actual !== undefined) {
				message.expected = junitCase.expected;
				message.actual = junitCase.actual;
			}
			messages.push(message);
		}
	}

	return { status, durationMs, messages };
}

/**
 * Сопоставляет testcase из jUnit-отчёта с известными кейсами дерева.
 */
export function mapResults(junitCases: JUnitCase[], knownCases: KnownCase[]): MappingOutcome {
	const exact = new Map<string, string>();
	const caseInsensitive = new Map<string, string>();
	const bySuiteAndName = new Map<string, string>();
	const searchList: { id: string; normalized: string; lower: string }[] = [];

	for (const known of knownCases) {
		const normalized = normalizeTestName(known.caseName);
		const lower = normalized.toLowerCase();
		if (!exact.has(normalized)) {
			exact.set(normalized, known.id);
		}
		if (!caseInsensitive.has(lower)) {
			caseInsensitive.set(lower, known.id);
		}
		if (known.suiteName) {
			const key = suiteNameKey(known.suiteName, normalized);
			if (!bySuiteAndName.has(key)) {
				bySuiteAndName.set(key, known.id);
			}
		}
		searchList.push({ id: known.id, normalized, lower });
	}

	const grouped = new Map<string, JUnitCase[]>();
	const unmatched: JUnitCase[] = [];

	for (const junitCase of junitCases) {
		const id = findMatch(junitCase, exact, caseInsensitive, bySuiteAndName, searchList);
		if (id === undefined) {
			unmatched.push(junitCase);
			continue;
		}
		const bucket = grouped.get(id);
		if (bucket) {
			bucket.push(junitCase);
		} else {
			grouped.set(id, [junitCase]);
		}
	}

	const results = new Map<string, MappedResult>();
	for (const [id, bucket] of grouped) {
		results.set(id, aggregate(bucket));
	}

	return { results, unmatched };
}

// ---------------------------------------------------------------------------
// Batch routing (report cases -> files)
// ---------------------------------------------------------------------------

/** Файл-цель раскладки батч-отчёта. */
export interface RoutableFile {
	/** ID узла-файла в дереве. */
	id: string;
	/** Абсолютный путь к файлу теста. */
	fsPath: string;
	/** Заголовок файла: имя Функционала (.feature) или «Расширение.Модуль». */
	label?: string;
}

/** Результат раскладки общего отчёта по файлам. */
export interface RouteOutcome {
	/** ID узла-файла → его кейсы из общего отчёта. */
	byFile: Map<string, JUnitCase[]>;
	/** Кейсы, которые не удалось привязать ни к одному файлу. */
	unrouted: JUnitCase[];
}

interface FileKey {
	id: string;
	pathNorm: string;
	base: string;
	stem: string;
	label?: string;
}

function normalizePath(value: string): string {
	return value.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

function endsWithPathSegment(full: string, tail: string): boolean {
	if (full === tail) {
		return true;
	}
	return full.endsWith(tail) && full[full.length - tail.length - 1] === '/';
}

function singleMatch(files: FileKey[], predicate: (file: FileKey) => boolean): FileKey | undefined {
	let found: FileKey | undefined;
	for (const file of files) {
		if (!predicate(file)) {
			continue;
		}
		if (found) {
			return undefined;
		}
		found = file;
	}
	return found;
}

function matchCase(testCase: JUnitCase, files: FileKey[]): FileKey | undefined {
	if (testCase.file) {
		const fileNorm = normalizePath(testCase.file);
		const byPath = singleMatch(files, (file) => endsWithPathSegment(file.pathNorm, fileNorm));
		if (byPath) {
			return byPath;
		}
		const fileBase = path.posix.basename(fileNorm);
		const byBase = singleMatch(files, (file) => file.base === fileBase);
		if (byBase) {
			return byBase;
		}
	}

	for (const suiteKey of [testCase.className, testCase.suiteName]) {
		const key = suiteKey?.trim().toLowerCase();
		if (!key) {
			continue;
		}
		const byStem = singleMatch(files, (file) => file.stem === key);
		if (byStem) {
			return byStem;
		}
		const byLabel = singleMatch(files, (file) => file.label !== undefined && file.label === key);
		if (byLabel) {
			return byLabel;
		}
		const tail = key.slice(key.lastIndexOf('.') + 1).trim();
		if (tail.length > 0 && tail !== key) {
			const byTail = singleMatch(files, (file) => file.label === tail || file.stem === tail);
			if (byTail) {
				return byTail;
			}
		}
	}

	return undefined;
}

/**
 * Раскладывает кейсы общего отчёта по файлам батч-прогона.
 */
export function routeReportCases(cases: JUnitCase[], files: RoutableFile[]): RouteOutcome {
	const keys: FileKey[] = files.map((file) => {
		const pathNorm = normalizePath(file.fsPath);
		const base = path.posix.basename(pathNorm);
		const ext = path.posix.extname(base);
		return {
			id: file.id,
			pathNorm,
			base,
			stem: ext.length > 0 ? base.slice(0, -ext.length) : base,
			label: file.label?.trim().toLowerCase() || undefined,
		};
	});

	const byFile = new Map<string, JUnitCase[]>();
	const unrouted: JUnitCase[] = [];

	for (const testCase of cases) {
		const match = matchCase(testCase, keys);
		if (!match) {
			unrouted.push(testCase);
			continue;
		}
		const bucket = byFile.get(match.id);
		if (bucket) {
			bucket.push(testCase);
		} else {
			byFile.set(match.id, [testCase]);
		}
	}

	return { byFile, unrouted };
}
