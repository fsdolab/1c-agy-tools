/**
 * Агрегация результатов замера производительности 1С по процедурам и функциям BSL
 * (чистый TypeScript без зависимости от vscode).
 *
 * @module measureProcedures
 */

import { declaredMethodName } from '../../shared/runtime/conventions';

/** Имя псевдо-группы для строк замера, находящихся вне процедур и функций (тело модуля). */
export const MODULE_BODY_PROCEDURE_NAME = '<Тело модуля>';

/** Диапазон объявления процедуры или функции BSL (1-based номера строк). */
export interface BslProcedureRange {
	name: string;
	startLine: number;
	endLine: number;
}

/** Входная строка замера производительности для агрегации. */
export interface MeasureLineInput {
	path: string;
	module?: string;
	line: number;
	count: number;
	seconds: number;
	ownSeconds: number;
	serverCall: boolean;
}

/** Агрегированная строка отчёта замера по процедуре/функции или телу модуля. */
export interface MeasureProcedureRow {
	path: string;
	module: string;
	procedure: string;
	line: number;
	count: number;
	ms: number;
	ownMs: number;
	percent: number;
	serverCalls: number;
}

const END_METHOD_RE = /^\s*(?:КонецПроцедуры|КонецФункции|EndProcedure|EndFunction)(?![A-Za-zА-Яа-яЁё0-9_])/i;

/**
 * Находит границы всех процедур и функций в исходном тексте BSL-модуля.
 *
 * Использует {@link declaredMethodName} из `runtime/conventions.ts` (поддерживаются
 * `Процедура`/`Функция`/`Procedure`/`Function`, в том числе `Асинх`/`Async`).
 * Номера строк `startLine` и `endLine` — 1-based и включительные.
 */
export function findBslProcedureRanges(sourceText: string): BslProcedureRange[] {
	if (!sourceText) {
		return [];
	}

	const lines = sourceText.split(/\r?\n/);
	const ranges: BslProcedureRange[] = [];
	let current: { name: string; startLine: number } | undefined;

	for (let i = 0; i < lines.length; i += 1) {
		const lineText = lines[i];
		const lineNumber = i + 1;

		const methodName = declaredMethodName(lineText);
		if (methodName !== undefined) {
			if (current) {
				ranges.push({
					name: current.name,
					startLine: current.startLine,
					endLine: Math.max(current.startLine, lineNumber - 1),
				});
			}
			current = { name: methodName, startLine: lineNumber };
			continue;
		}

		if (current && END_METHOD_RE.test(lineText)) {
			ranges.push({
				name: current.name,
				startLine: current.startLine,
				endLine: lineNumber,
			});
			current = undefined;
		}
	}

	if (current) {
		ranges.push({
			name: current.name,
			startLine: current.startLine,
			endLine: lines.length,
		});
	}

	return ranges;
}

function normalizePathKey(filePath: string): string {
	return filePath.replaceAll('\\', '/').toLowerCase();
}

function findModuleText(moduleTexts: ReadonlyMap<string, string>, filePath: string): string | undefined {
	const direct = moduleTexts.get(filePath);
	if (direct !== undefined) {
		return direct;
	}
	const needle = normalizePathKey(filePath);
	for (const [key, text] of moduleTexts.entries()) {
		if (normalizePathKey(key) === needle) {
			return text;
		}
	}
	return undefined;
}

function findProcedureForLine(ranges: readonly BslProcedureRange[], line: number): BslProcedureRange | undefined {
	for (const range of ranges) {
		if (line >= range.startLine && line <= range.endLine) {
			return range;
		}
	}
	return undefined;
}

interface ProcedureAccumulator {
	path: string;
	module: string;
	procedure: string;
	declarationLine: number;
	firstMeasuredLine: number;
	firstMeasuredCount: number;
	isModuleBody: boolean;
	ms: number;
	ownMs: number;
	secondsSum: number;
	serverCalls: number;
}

/**
 * Группирует измеренные строки замера производительности по процедурам и функциям.
 *
 * Алгоритм агрегации:
 * - Строки в пределах `startLine..endLine` попадают в соответствующую процедуру/функцию,
 *   а строки вне процедур (или при отсутствии исходника модуля) — в `<Тело модуля>`.
 * - `ms` и `ownMs` суммируются по всем строкам процедуры (переводятся из секунд в мс).
 * - `serverCalls` суммирует количество выполнений (`row.count`) по строкам с `serverCall === true`.
 * - `count` (число вызовов процедуры) берётся по первой исполненной строке с наименьшим номером
 *   строки внутри процедуры: это позволяет избежать завышения от циклов внутри тела процедуры.
 * - `percent` рассчитывается от `totalSeconds` (`(sumSeconds / totalSeconds) * 100`).
 */
export function aggregateMeasureByProcedures(
	rows: readonly MeasureLineInput[],
	moduleTexts: ReadonlyMap<string, string>,
	totalSeconds: number
): MeasureProcedureRow[] {
	const rangeCache = new Map<string, BslProcedureRange[]>();
	const groups = new Map<string, ProcedureAccumulator>();

	for (const row of rows) {
		const pathKey = normalizePathKey(row.path);
		let ranges = rangeCache.get(pathKey);
		if (!ranges) {
			const text = findModuleText(moduleTexts, row.path);
			ranges = text !== undefined ? findBslProcedureRanges(text) : [];
			rangeCache.set(pathKey, ranges);
		}

		const foundRange = findProcedureForLine(ranges, row.line);
		const procedure = foundRange ? foundRange.name : MODULE_BODY_PROCEDURE_NAME;
		const isModuleBody = foundRange === undefined;
		const declarationLine = foundRange ? foundRange.startLine : row.line;
		const groupKey = `${pathKey}::${procedure}::${foundRange ? foundRange.startLine : 0}`;
		const moduleLabel = row.module ?? row.path;

		let acc = groups.get(groupKey);
		if (!acc) {
			acc = {
				path: row.path,
				module: moduleLabel,
				procedure,
				declarationLine,
				firstMeasuredLine: row.line,
				firstMeasuredCount: row.count,
				isModuleBody,
				ms: 0,
				ownMs: 0,
				secondsSum: 0,
				serverCalls: 0,
			};
			groups.set(groupKey, acc);
		} else if (row.line < acc.firstMeasuredLine) {
			acc.firstMeasuredLine = row.line;
			acc.firstMeasuredCount = row.count;
			if (acc.isModuleBody) {
				acc.declarationLine = row.line;
			}
		}

		acc.ms += row.seconds * 1000;
		acc.ownMs += row.ownSeconds * 1000;
		acc.secondsSum += row.seconds;
		if (row.serverCall) {
			acc.serverCalls += row.count;
		}
	}

	const result: MeasureProcedureRow[] = [];
	for (const acc of groups.values()) {
		result.push({
			path: acc.path,
			module: acc.module,
			procedure: acc.procedure,
			line: acc.declarationLine,
			count: acc.firstMeasuredCount,
			ms: acc.ms,
			ownMs: acc.ownMs,
			percent: totalSeconds > 0 ? (acc.secondsSum / totalSeconds) * 100 : 0,
			serverCalls: acc.serverCalls,
		});
	}

	result.sort((a, b) => b.ms - a.ms);
	return result;
}
