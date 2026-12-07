/**
 * Парсер, форматтер и генератор фрагментов запросов для BSL-модулей (включая модули форм)
 * в стиле 1C:EDT 2026.2.2 (Clean-Room по `BslQueryWizardUtils.java`,
 * `BslStringLiteralUtil.java`, `Parser.java`, `QueryTextResultProcessing.java`).
 * @module bslQueryWizard
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { extractQueryParameters } from './edtQueryBuilder';

export type BslQueryWizardMode = 'literal' | 'withResult';
export type BslQueryResultKind = 'iteration' | 'unloadToTable';

export interface BslQueryTarget {
	readonly mode: BslQueryWizardMode;
	readonly queryText: string;
	readonly rangeStart: number;
	readonly rangeEnd: number;
	readonly lineIndent: string;
	readonly resultKind?: BslQueryResultKind;
	readonly queryVarName?: string;
}

export interface BslQueryBlockRange {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly startLine: number;
}

export interface QueryWithResultOptions {
	readonly queryText: string;
	readonly lineIndent: string;
	readonly eol?: string;
	readonly resultKind: BslQueryResultKind;
	readonly queryVarName?: string;
}

interface ParsedStringLiteral {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly lineIndent: string;
	readonly content: string;
}

const RESULT_BLOCK_START_RU = '//{{КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА';
const RESULT_BLOCK_END_RU = '//}}КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА';

/** Определяет отступ (пробелы и табуляции) в начале строки, содержащей `offset`. */
export function getLineIndentAt(text: string, offset: number): string {
	const safeOffset = Math.max(0, Math.min(offset, text.length));
	const lineStart = text.lastIndexOf('\n', safeOffset > 0 ? safeOffset - 1 : 0) + 1;
	let i = lineStart;
	while (i < text.length && (text[i] === ' ' || text[i] === '\t')) {
		i += 1;
	}
	return text.slice(lineStart, i);
}

/**
 * Сканирует все строковые литералы BSL в тексте (однострочные `"..."` и многострочные с `|`),
 * корректно игнорируя кавычки внутри `//`-комментариев и экранированные `""`.
 */
function scanBslStringLiterals(text: string): ParsedStringLiteral[] {
	const results: ParsedStringLiteral[] = [];
	const n = text.length;
	let i = 0;

	while (i < n) {
		const ch = text[i];

		// Пропускаем однострочные комментарии вне строки
		if (ch === '/' && i + 1 < n && text[i + 1] === '/') {
			while (i < n && text[i] !== '\n') {
				i += 1;
			}
			continue;
		}

		if (ch === '"') {
			const startOffset = i;
			const lineIndent = getLineIndentAt(text, startOffset);
			const contentLines: string[] = [];
			let currentLine = '';
			let closed = false;
			i += 1; // пропустить открывающую кавычку

			while (i < n) {
				const c = text[i];
				if (c === '"') {
					if (i + 1 < n && text[i + 1] === '"') {
						currentLine += '"';
						i += 2;
						continue;
					}
					// Закрывающая кавычка
					i += 1;
					closed = true;
					contentLines.push(currentLine);
					break;
				}
				if (c === '\r') {
					i += 1;
					continue;
				}
				if (c === '\n') {
					contentLines.push(currentLine);
					currentLine = '';
					i += 1;

					// Ищем продолжение многострочной строки (`|`), пропуская пустые строки и `//`-комментарии
					let probe = i;
					let continued = false;
					while (probe < n) {
						while (probe < n && (text[probe] === ' ' || text[probe] === '\t')) {
							probe += 1;
						}
						if (probe < n && text[probe] === '|') {
							i = probe + 1;
							continued = true;
							break;
						}
						if (probe < n && text[probe] === '/' && probe + 1 < n && text[probe + 1] === '/') {
							while (probe < n && text[probe] !== '\n') {
								probe += 1;
							}
							if (probe < n && text[probe] === '\n') {
								probe += 1;
							}
							continue;
						}
						if (probe < n && (text[probe] === '\r' || text[probe] === '\n')) {
							if (text[probe] === '\r') {
								probe += 1;
							}
							if (probe < n && text[probe] === '\n') {
								probe += 1;
							}
							continue;
						}
						break;
					}
					if (!continued) {
						break;
					}
					continue;
				}
				currentLine += c;
				i += 1;
			}

			if (!closed && currentLine.length > 0 && contentLines.length === 0) {
				contentLines.push(currentLine);
			}
			const endOffset = i;
			results.push({
				startOffset,
				endOffset,
				lineIndent,
				content: contentLines.join('\n'),
			});
			continue;
		}

		i += 1;
	}

	return results;
}

/**
 * Извлекает строковый литерал запроса под курсором (`offset`) в BSL-модуле.
 * Если курсор не находится внутри строкового литерала — возвращает пустую цель в точке курсора.
 */
export function extractBslStringLiteralAt(text: string, offset: number): BslQueryTarget {
	const safeOffset = Math.max(0, Math.min(offset, text.length));
	const literals = scanBslStringLiterals(text);
	for (const lit of literals) {
		if (safeOffset >= lit.startOffset && safeOffset <= lit.endOffset) {
			return {
				mode: 'literal',
				queryText: lit.content,
				rangeStart: lit.startOffset,
				rangeEnd: lit.endOffset,
				lineIndent: lit.lineIndent,
			};
		}
	}
	return {
		mode: 'literal',
		queryText: '',
		rangeStart: safeOffset,
		rangeEnd: safeOffset,
		lineIndent: getLineIndentAt(text, safeOffset),
	};
}

/** Проверяет, содержит ли строковый литерал под курсором SQL-запрос 1С (`ВЫБРАТЬ` / `SELECT`). */
export function isQueryStringLiteralAt(text: string, offset: number): boolean {
	const target = extractBslStringLiteralAt(text, offset);
	if (target.rangeStart === target.rangeEnd || !target.queryText.trim()) {
		return false;
	}
	return /(?:^|[\s;(])(?:ВЫБРАТЬ|SELECT)(?:$|[\s*])/i.test(target.queryText);
}

/** Находит все блоки `//{{КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА` ... `//}}...` в BSL-тексте. */
export function findBslQueryResultBlocks(text: string): BslQueryBlockRange[] {
	const blocks: BslQueryBlockRange[] = [];
	const startRe = /(?:\/\/\{\{КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА|\/\/\{\{QUERY_BUILDER_WITH_RESULT_PROCESSING)[^\r\n]*/g;
	const endRe = /(?:\/\/\}\}КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА|\/\/\}\}QUERY_BUILDER_WITH_RESULT_PROCESSING)[^\r\n]*/g;

	let match: RegExpExecArray | null;
	while ((match = startRe.exec(text)) !== null) {
		const lineStart = text.lastIndexOf('\n', match.index) + 1;
		endRe.lastIndex = match.index + match[0].length;
		const endMatch = endRe.exec(text);
		if (!endMatch) {
			break;
		}
		const endOffset = endMatch.index + endMatch[0].length;
		const startLine = text.slice(0, lineStart).split('\n').length - 1;
		blocks.push({
			startOffset: lineStart,
			endOffset,
			startLine,
		});
		startRe.lastIndex = endOffset;
	}
	return blocks;
}

/**
 * Извлекает данные блока `//{{КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА`, охватывающего курсор.
 * Возвращает `undefined`, если курсор находится вне такого блока.
 */
export function extractQueryWithResultBlockAt(text: string, offset: number): BslQueryTarget | undefined {
	const safeOffset = Math.max(0, Math.min(offset, text.length));
	const blocks = findBslQueryResultBlocks(text);
	const block = blocks.find((b) => safeOffset >= b.startOffset && safeOffset <= b.endOffset);
	if (!block) {
		return undefined;
	}

	const blockText = text.slice(block.startOffset, block.endOffset);
	const lineIndent = getLineIndentAt(text, block.startOffset);
	const assignMatch = /([А-Яа-яЁёA-Za-z_][А-Яа-яЁёA-Za-z0-9_]*)\s*\.\s*(?:Текст|Text)\s*=\s*/i.exec(blockText);
	let queryText = '';
	let queryVarName = 'Запрос';
	if (assignMatch) {
		queryVarName = assignMatch[1];
		const afterEqOffset = block.startOffset + assignMatch.index + assignMatch[0].length;
		const lit = extractBslStringLiteralAt(text, afterEqOffset);
		queryText = lit.queryText;
	}
	const isUnload = /\.\s*(?:Выгрузить|Unload)\s*\(/i.test(blockText);
	return {
		mode: 'withResult',
		queryText,
		rangeStart: block.startOffset,
		rangeEnd: block.endOffset,
		lineIndent,
		resultKind: isUnload ? 'unloadToTable' : 'iteration',
		queryVarName,
	};
}

/**
 * Форматирует текст запроса 1С в многострочный строковый литерал BSL по стандарту 1C:EDT.
 * Первая строка начинается с `"`, последующие с `${lineIndent}|`, кавычки внутри удваиваются (`""`).
 */
export function formatQueryForBslLiteral(queryText: string, lineIndent: string, eol = '\n'): string {
	const normalized = String(queryText ?? '')
		.replace(/\r\n/g, '\n')
		.replace(/\r/g, '\n')
		.replace(/"/g, '""');
	const lines = normalized.split('\n');
	if (lines.length === 1) {
		return `"${lines[0]}"`;
	}
	const formatted = lines.map((line, index) => (index === 0 ? `"${line}` : `${lineIndent}|${line}`));
	return `${formatted.join(eol)}"`;
}

/**
 * Генерирует фрагмент BSL-кода с блоком `//{{КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА`
 * (инициализация запроса, текст запроса, установка параметров, выполнение и обработка результата).
 */
export function generateQueryWithResultCode(options: QueryWithResultOptions): string {
	const eol = options.eol ?? '\n';
	const indent = options.lineIndent ?? '';
	const varName = (options.queryVarName || 'Запрос').trim() || 'Запрос';
	const litIndent = `${indent}\t`;
	const formattedLiteral = formatQueryForBslLiteral(options.queryText, litIndent, eol);
	const params = extractQueryParameters(options.queryText);

	const out: string[] = [
		`${indent}${RESULT_BLOCK_START_RU}`,
		`${indent}// Данный фрагмент построен конструктором.`,
		`${indent}// При повторном использовании конструктора, внесенные вручную изменения будут утеряны!`,
		`${indent}`,
		`${indent}${varName} = Новый Запрос;`,
		`${indent}${varName}.Текст =`,
		`${litIndent}${formattedLiteral};`,
	];

	if (params.length > 0) {
		out.push(`${indent}`);
		for (const p of params) {
			out.push(`${indent}${varName}.УстановитьПараметр("${p}", ${p});`);
		}
	}

	out.push(`${indent}`);
	out.push(`${indent}РезультатЗапроса = ${varName}.Выполнить();`);
	out.push(`${indent}`);

	if (options.resultKind === 'unloadToTable') {
		out.push(`${indent}ТаблицаРезультата = РезультатЗапроса.Выгрузить();`);
	} else {
		out.push(`${indent}ВыборкаДетальныеЗаписи = РезультатЗапроса.Выбрать();`);
		out.push(`${indent}`);
		out.push(`${indent}Пока ВыборкаДетальныеЗаписи.Следующий() Цикл`);
		out.push(`${indent}\t// Вставить обработку выборки ВыборкаДетальныеЗаписи`);
		out.push(`${indent}КонецЦикла;`);
	}

	out.push(`${indent}`);
	out.push(`${indent}${RESULT_BLOCK_END_RU}`);
	return out.join(eol);
}

/**
 * Ищет каталог `src` EDT-проекта (содержащий `Configuration/Configuration.mdo`),
 * поднимаясь вверх от указанного `.bsl`-файла.
 */
export async function resolveEdtSrcRootForBslFile(bslFsPath: string): Promise<string | undefined> {
	let current = path.dirname(path.resolve(bslFsPath));
	for (let depth = 0; depth < 14; depth += 1) {
		const directMdo = path.join(current, 'Configuration', 'Configuration.mdo');
		try {
			await fs.access(directMdo);
			return current;
		} catch {
			/* не найден напрямую */
		}
		const nestedSrc = path.join(current, 'src');
		const nestedMdo = path.join(nestedSrc, 'Configuration', 'Configuration.mdo');
		try {
			await fs.access(nestedMdo);
			return nestedSrc;
		} catch {
			/* не найден в src */
		}
		const parent = path.dirname(current);
		if (parent === current) {
			break;
		}
		current = parent;
	}
	return undefined;
}
