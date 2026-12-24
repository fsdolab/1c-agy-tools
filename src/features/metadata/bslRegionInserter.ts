/**
 * Вставка обработчиков событий и команд управляемых форм в `Module.bsl` по стандартам 1C:EDT.
 *
 * Поддерживает сбалансированный разбор областей (`#Область`/`#Region` .. `#КонецОбласти`/`#EndRegion`),
 * 3 клиентских и 2 серверных режима генерации (`atClient`, `atClientAndServerNoContext`,
 * `atClientAndServer`, `atServer`, `atServerNoContext`), дедупликацию `*НаСервере`-помощников,
 * директивы расширений CFE (`&После`, `&Перед`, `&Вместо`, `&ИзменениеИКонтроль`) и точные
 * координаты строки `// TODO: Вставить содержимое обработчика` для выделения в редакторе.
 *
 * @module bslRegionInserter
 */

import { declaresMethod } from '../../shared/runtime/conventions';

export type BslHandlerExecutionMode =
	| 'atClient'
	| 'atClientAndServerNoContext'
	| 'atClientAndServer'
	| 'atServer'
	| 'atServerNoContext';

export type BslCfeCallType = 'After' | 'Before' | 'Override' | 'ChangeAndValidate';

export type BslRegionKey =
	| 'ОбработчикиСобытийФормы'
	| 'ОбработчикиСобытийЭлементовШапкиФормы'
	| `ОбработчикиСобытийЭлементовТаблицыФормы${string}`
	| 'ОбработчикиКомандФормы'
	| 'СлужебныеПроцедурыИФункции';

export interface BslRegionInfo {
	readonly name: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly depth: number;
}

export interface InsertBslHandlerOptions {
	readonly handlerName: string;
	readonly params: readonly string[];
	readonly executionMode: BslHandlerExecutionMode;
	readonly targetRegion: BslRegionKey;
	readonly cfeCallType?: BslCfeCallType;
	readonly baseHandlerName?: string;
	readonly commentHint?: string;
}

export interface InsertBslHandlerResult {
	readonly updated: string;
	readonly created: boolean;
	readonly serverHelperCreated: boolean;
	readonly lineIndex: number;
	readonly todoLine: number;
	readonly todoStartColumn: number;
	readonly todoEndColumn: number;
	readonly regionName: string;
}

const TODO_MARKER = '// TODO: Вставить содержимое обработчика';

const REGION_OPEN_RE = /^\s*#(?:Область|Region)\s+([^\r\n]+?)\s*$/i;
const REGION_CLOSE_RE = /^\s*#(?:КонецОбласти|EndRegion)(?=$|\s|\/\/)/i;
const END_PROC_RE = /^\s*(?:КонецПроцедуры|КонецФункции|EndProcedure|EndFunction)(?=$|\s|;|\/\/)/i;

const CFE_DIRECTIVE_RU: Readonly<Record<BslCfeCallType, string>> = {
	After: 'После',
	Before: 'Перед',
	Override: 'Вместо',
	ChangeAndValidate: 'ИзменениеИКонтроль',
};

function detectLineEnding(text: string): '\r\n' | '\n' {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

function splitLines(text: string): string[] {
	if (text === '') {
		return [];
	}
	return text.split(/\r?\n/);
}

function cleanRegionName(raw: string): string {
	return raw.replace(/\/\/.*$/, '').trim();
}

/**
 * Сбалансированный разбор областей `#Область`/`#Region` .. `#КонецОбласти`/`#EndRegion`
 * в модуле BSL с поддержкой вложенности.
 */
export function parseBslRegions(moduleText: string): BslRegionInfo[] {
	const lines = splitLines(moduleText);
	const stack: Array<{ name: string; startLine: number; depth: number; order: number }> = [];
	const results: Array<BslRegionInfo & { order: number }> = [];
	let orderCounter = 0;

	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		const openMatch = REGION_OPEN_RE.exec(line);
		if (openMatch) {
			const name = cleanRegionName(openMatch[1]);
			if (name) {
				stack.push({
					name,
					startLine: i,
					depth: stack.length,
					order: orderCounter++,
				});
			}
			continue;
		}
		if (REGION_CLOSE_RE.test(line) && stack.length > 0) {
			const opened = stack.pop()!;
			results.push({
				name: opened.name,
				startLine: opened.startLine,
				endLine: i,
				depth: opened.depth,
				order: opened.order,
			});
		}
	}

	results.sort((a, b) => a.order - b.order);
	return results.map(({ name, startLine, endLine, depth }) => ({
		name,
		startLine,
		endLine,
		depth,
	}));
}

/**
 * Выбирает стандартную область модуля формы для обработчика события или команды по правилам 1C:EDT.
 */
export function selectFormHandlerRegion(context: {
	kind: 'formEvent' | 'command' | 'itemEvent';
	itemType?: string;
	tableName?: string;
}): BslRegionKey {
	if (context.kind === 'formEvent') {
		return 'ОбработчикиСобытийФормы';
	}
	if (context.kind === 'command') {
		return 'ОбработчикиКомандФормы';
	}
	const tableName = context.tableName?.trim();
	if (tableName) {
		return `ОбработчикиСобытийЭлементовТаблицыФормы${tableName}`;
	}
	return 'ОбработчикиСобытийЭлементовШапкиФормы';
}

function regionCanonicalRank(regionName: string): number {
	const lower = regionName.toLowerCase();
	if (lower === 'обработчикисобытийформы') {
		return 0;
	}
	if (lower === 'обработчикисобытийэлементовшапкиформы') {
		return 1;
	}
	if (lower.startsWith('обработчикисобытийэлементовтаблицыформы')) {
		return 2;
	}
	if (lower === 'обработчикикомандформы') {
		return 3;
	}
	if (lower === 'служебныепроцедурыифункции') {
		return 4;
	}
	return -1;
}

function findMethodLine(lines: readonly string[], methodName: string): number {
	return lines.findIndex((line) => declaresMethod(line, methodName));
}

function findTodoInMethod(
	lines: readonly string[],
	declLine: number
): { line: number; startColumn: number; endColumn: number } {
	for (let i = declLine + 1; i < lines.length; i += 1) {
		const line = lines[i];
		const todoIdx = line.search(/\/\/\s*TODO\b/i);
		if (todoIdx !== -1) {
			return {
				line: i,
				startColumn: todoIdx,
				endColumn: line.length,
			};
		}
		if (END_PROC_RE.test(line)) {
			break;
		}
	}
	return {
		line: declLine,
		startColumn: 0,
		endColumn: lines[declLine]?.length ?? 0,
	};
}

function formatCfeDirectiveLine(options: InsertBslHandlerOptions): string | undefined {
	if (!options.cfeCallType) {
		return undefined;
	}
	const ruCallType = CFE_DIRECTIVE_RU[options.cfeCallType];
	const baseName = (options.baseHandlerName || options.handlerName).trim();
	if (!ruCallType || !baseName) {
		return undefined;
	}
	return `&${ruCallType}("${baseName}")`;
}

function buildProcedureLines(config: {
	readonly handlerName: string;
	readonly params: readonly string[];
	readonly directive: string;
	readonly bodyLines: readonly string[];
	readonly cfeDirective?: string;
}): string[] {
	const out: string[] = [];
	if (config.cfeDirective) {
		out.push(config.cfeDirective);
	}
	out.push(config.directive);
	out.push(`Процедура ${config.handlerName}(${config.params.join(', ')})`);
	for (const bodyLine of config.bodyLines) {
		out.push(bodyLine);
	}
	out.push('КонецПроцедуры');
	return out;
}

function insertBlockIntoLines(
	lines: string[],
	regionName: BslRegionKey,
	procLines: readonly string[]
): void {
	const text = lines.join('\n');
	const regions = parseBslRegions(text);
	const targetLower = regionName.toLowerCase();
	const existing = regions.find((r) => r.name.toLowerCase() === targetLower);

	if (existing) {
		const insertAt = existing.endLine;
		const beforeLines: string[] = [];
		const afterLines: string[] = [];
		const prevNonEmpty = insertAt > existing.startLine + 1 && lines[insertAt - 1].trim() !== '';
		const prevIsHeader = insertAt - 1 === existing.startLine;
		if (prevNonEmpty || prevIsHeader) {
			beforeLines.push('');
		}
		afterLines.push('');
		lines.splice(insertAt, 0, ...beforeLines, ...procLines, ...afterLines);
		return;
	}

	// Создаём отсутствующую область в каноническом порядке
	const newRank = regionCanonicalRank(regionName);
	const topLevelRegions = regions.filter((r) => r.depth === 0);
	let insertAt = lines.length;

	if (newRank >= 0) {
		const nextRanked = topLevelRegions.find((r) => {
			const rank = regionCanonicalRank(r.name);
			return rank > newRank;
		});
		if (nextRanked) {
			insertAt = nextRanked.startLine;
		} else {
			let lastCanonicalEnd = -1;
			for (const r of topLevelRegions) {
				if (regionCanonicalRank(r.name) >= 0) {
					lastCanonicalEnd = r.endLine;
				}
			}
			if (lastCanonicalEnd !== -1) {
				insertAt = lastCanonicalEnd + 1;
			}
		}
	}

	const newRegionBlock = [
		`#Область ${regionName}`,
		'',
		...procLines,
		'',
		'#КонецОбласти',
	];

	const prefixBlank = insertAt > 0 && lines[insertAt - 1].trim() !== '' ? [''] : [];
	const suffixBlank = insertAt < lines.length && lines[insertAt].trim() !== '' ? [''] : [];
	lines.splice(insertAt, 0, ...prefixBlank, ...newRegionBlock, ...suffixBlank);
}

function finalizeTrailingNewline(
	lines: readonly string[],
	eol: '\r\n' | '\n',
	hadTrailingNewline: boolean,
	wasEmpty: boolean
): string {
	const joined = lines.join(eol);
	if (wasEmpty || hadTrailingNewline) {
		return joined.endsWith(eol) ? joined : `${joined}${eol}`;
	}
	return joined;
}

/**
 * Вставляет обработчик события или команды формы в нужную область `Module.bsl`.
 *
 * Идемпотентен по имени процедуры (`declaresMethod`): если процедура уже объявлена,
 * возвращает исходный текст модуля и координаты существующей строки TODO/объявления.
 */
export function insertBslHandlerInRegion(
	moduleText: string,
	options: InsertBslHandlerOptions
): InsertBslHandlerResult {
	const handlerName = options.handlerName.trim();
	if (!handlerName) {
		throw new Error('Имя обработчика BSL не может быть пустым.');
	}

	const eol = detectLineEnding(moduleText);
	const wasEmpty = moduleText === '';
	const hadTrailingNewline = moduleText.endsWith('\n');
	const lines = splitLines(moduleText);

	const existingDeclLine = findMethodLine(lines, handlerName);
	if (existingDeclLine !== -1) {
		const regions = parseBslRegions(moduleText);
		const containing = [...regions]
			.reverse()
			.find((r) => existingDeclLine >= r.startLine && existingDeclLine <= r.endLine);
		const todo = findTodoInMethod(lines, existingDeclLine);
		return {
			updated: moduleText,
			created: false,
			serverHelperCreated: false,
			lineIndex: existingDeclLine,
			todoLine: todo.line,
			todoStartColumn: todo.startColumn,
			todoEndColumn: todo.endColumn,
			regionName: containing?.name ?? options.targetRegion,
		};
	}

	const cfeDirective = formatCfeDirectiveLine(options);
	const commentLine = options.commentHint?.trim()
		? `\t// ${options.commentHint.trim().replace(/^\/\/\s*/, '')}`
		: undefined;

	let serverHelperCreated = false;
	const serverHelperName = `${handlerName}НаСервере`;
	const isSplitClientServer =
		options.executionMode === 'atClientAndServerNoContext' ||
		options.executionMode === 'atClientAndServer';

	if (options.executionMode === 'atClient') {
		const body = [...(commentLine ? [commentLine] : []), `\t${TODO_MARKER}`];
		const procLines = buildProcedureLines({
			handlerName,
			params: options.params,
			directive: '&НаКлиенте',
			bodyLines: body,
			cfeDirective,
		});
		insertBlockIntoLines(lines, options.targetRegion, procLines);
	} else if (options.executionMode === 'atServer' || options.executionMode === 'atServerNoContext') {
		const directive = options.executionMode === 'atServerNoContext' ? '&НаСервереБезКонтекста' : '&НаСервере';
		const body = [...(commentLine ? [commentLine] : []), `\t${TODO_MARKER}`];
		const procLines = buildProcedureLines({
			handlerName,
			params: options.params,
			directive,
			bodyLines: body,
			cfeDirective,
		});
		insertBlockIntoLines(lines, options.targetRegion, procLines);
	} else {
		const clientProcLines = buildProcedureLines({
			handlerName,
			params: options.params,
			directive: '&НаКлиенте',
			bodyLines: [`\t${serverHelperName}();`],
			cfeDirective,
		});
		insertBlockIntoLines(lines, options.targetRegion, clientProcLines);

		const existingHelperLine = findMethodLine(lines, serverHelperName);
		if (existingHelperLine === -1) {
			const serverDirective =
				options.executionMode === 'atClientAndServerNoContext' ? '&НаСервереБезКонтекста' : '&НаСервере';
			const helperBody = [...(commentLine ? [commentLine] : []), `\t${TODO_MARKER}`];
			const helperProcLines = buildProcedureLines({
				handlerName: serverHelperName,
				params: [],
				directive: serverDirective,
				bodyLines: helperBody,
			});
			insertBlockIntoLines(lines, 'СлужебныеПроцедурыИФункции', helperProcLines);
			serverHelperCreated = true;
		}
	}

	const updated = finalizeTrailingNewline(lines, eol, hadTrailingNewline, wasEmpty);
	const finalLines = splitLines(updated);
	const mainDeclLine = findMethodLine(finalLines, handlerName);

	let todoPos: { line: number; startColumn: number; endColumn: number };
	if (isSplitClientServer) {
		const helperDeclLine = findMethodLine(finalLines, serverHelperName);
		if (helperDeclLine !== -1) {
			const helperTodo = findTodoInMethod(finalLines, helperDeclLine);
			if (helperTodo.line !== helperDeclLine) {
				todoPos = helperTodo;
			} else {
				const callLine = mainDeclLine + 1;
				const callText = finalLines[callLine] ?? '';
				const startCol = Math.max(0, callText.search(/\S/));
				todoPos = {
					line: callLine,
					startColumn: startCol,
					endColumn: callText.length,
				};
			}
		} else {
			todoPos = findTodoInMethod(finalLines, mainDeclLine);
		}
	} else {
		todoPos = findTodoInMethod(finalLines, mainDeclLine);
	}

	return {
		updated,
		created: true,
		serverHelperCreated,
		lineIndex: mainDeclLine,
		todoLine: todoPos.line,
		todoStartColumn: todoPos.startColumn,
		todoEndColumn: todoPos.endColumn,
		regionName: options.targetRegion,
	};
}
