/**
 * Быстрый однопроходный структурный парсер BSL-модулей (секции EDT),
 * построчный Myers diff, 3-стороннее слияние `diff3` и внутристрочный word/char inline diff.
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module bslStructuralCompare
 */

import type {
	BslComparedSection,
	BslDiffHunk,
	BslHunkKind,
	BslInlineDiffToken,
	BslInlineLineDiff,
	BslParsedSection,
	BslSectionType,
	BslStructuralCompareResult,
	CompareNodeStatus,
	MergeRule,
} from './compareTypes';

const IDENT_TAIL_GUARD = '(?![A-Za-zА-Яа-яЁё0-9_])';
const PROC_START_RE = /^(?:процедура|procedure)\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*\(/i;
const FUNC_START_RE = /^(?:функция|function)\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*\(/i;
const PROC_END_RE = new RegExp(`^(?:конецпроцедуры|endprocedure)${IDENT_TAIL_GUARD}`, 'i');
const FUNC_END_RE = new RegExp(`^(?:конецфункции|endfunction)${IDENT_TAIL_GUARD}`, 'i');
const REGION_START_RE = /^#(?:область|region)\s+([^\r\n/]+)/i;
const REGION_END_RE = new RegExp(`^#(?:конецобласти|endregion)${IDENT_TAIL_GUARD}`, 'i');
const IF_START_RE = new RegExp(`^#(?:если|if)${IDENT_TAIL_GUARD}`, 'i');
const IF_END_RE = new RegExp(`^#(?:конецесли|endif)${IDENT_TAIL_GUARD}`, 'i');
const VAR_DECL_RE = new RegExp(`^(?:перем|var)${IDENT_TAIL_GUARD}`, 'i');
const DIRECTIVE_OR_COMMENT_RE = /^(?:&|\/\/|$)/;

const MAX_MYERS_EDIT_DISTANCE = 4000;

export function normalizeBslLines(text: string): string[] {
	const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	if (!cleaned) {
		return [];
	}
	return cleaned.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

/**
 * Удаляет строковые литералы и хвостовой комментарий из одной строки BSL
 * для быстрого однопроходного определения границ секций без ложных срабатываний.
 */
function stripBslStringsAndComment(line: string, inMultilineString: boolean): {
	readonly code: string;
	readonly nextMultilineString: boolean;
} {
	const trimmed = line.trimStart();
	if (inMultilineString) {
		// В BSL многострочная строка продолжается на следующей строке, если та начинается с '|'
		if (!trimmed.startsWith('|')) {
			// Многострочный литерал завершился на предыдущей строке — разбираем текущую строку заново
			return stripBslStringsAndComment(line, false);
		}
	}

	let out = '';
	let inStr = inMultilineString && trimmed.startsWith('|');
	let i = 0;
	if (inStr) {
		i = line.indexOf('|') + 1;
	}

	while (i < line.length) {
		const ch = line[i];
		if (inStr) {
			if (ch === '"') {
				if (i + 1 < line.length && line[i + 1] === '"') {
					i += 2;
					continue;
				}
				inStr = false;
			}
			i += 1;
			continue;
		}
		if (ch === '"') {
			inStr = true;
			i += 1;
			continue;
		}
		if (ch === '/' && i + 1 < line.length && line[i + 1] === '/') {
			break;
		}
		out += ch;
		i += 1;
	}

	return {
		code: out.trim(),
		nextMultilineString: inStr,
	};
}

/**
 * Быстрый однопроходный парсер BSL-модуля по секциям 1C:EDT:
 * `DECLARATION`, `REGION_PREPROCESSOR`, `IF_PREPROCESSOR`, `PROCEDURE`, `FUNCTION`, `MAIN`.
 */
export function parseBslSections(text: string): BslParsedSection[] {
	const lines = normalizeBslLines(text);
	if (lines.length === 0) {
		return [];
	}

	const sections: BslParsedSection[] = [];
	const pushSection = (type: BslSectionType, name: string, startLine: number, endLine: number): void => {
		if (endLine <= startLine) {
			return;
		}
		const slice = lines.slice(startLine, endLine);
		if (slice.every((l) => l.trim() === '')) {
			return;
		}
		sections.push({
			type,
			name,
			startLine,
			endLine,
			text: slice.join('\n'),
			lines: slice,
		});
	};

	let mode: 'TOP' | 'PROC' | 'FUNC' | 'REGION' | 'IF' = 'TOP';
	let activeStart = 0;
	let activeName = '';
	let regionDepth = 0;
	let ifDepth = 0;
	let inMultilineStr = false;
	let seenMethodOrBody = false;
	let topBlockStart = 0;
	let topBlockKind: 'DECLARATION' | 'MAIN' | undefined;
	let pendingTriviaStart: number | undefined;

	const flushTopBlock = (endLine: number): void => {
		if (topBlockKind !== undefined) {
			pushSection(topBlockKind, topBlockKind === 'DECLARATION' ? 'Объявления' : 'ОсновнойРаздел', topBlockStart, endLine);
			topBlockKind = undefined;
		} else if (pendingTriviaStart !== undefined && endLine > pendingTriviaStart) {
			const kind = seenMethodOrBody ? 'MAIN' : 'DECLARATION';
			pushSection(kind, kind === 'DECLARATION' ? 'Объявления' : 'ОсновнойРаздел', pendingTriviaStart, endLine);
		}
		pendingTriviaStart = undefined;
	};

	for (let i = 0; i < lines.length; i += 1) {
		const rawLine = lines[i];
		const stripped = stripBslStringsAndComment(rawLine, inMultilineStr);
		inMultilineStr = stripped.nextMultilineString;
		const code = stripped.code;
		const trimmedRaw = rawLine.trim();

		if (mode === 'REGION') {
			if (REGION_START_RE.test(code)) {
				regionDepth += 1;
			} else if (REGION_END_RE.test(code)) {
				regionDepth -= 1;
				if (regionDepth <= 0) {
					pushSection('REGION_PREPROCESSOR', activeName, activeStart, i + 1);
					mode = 'TOP';
					seenMethodOrBody = true;
					topBlockStart = i + 1;
					pendingTriviaStart = undefined;
				}
			}
			continue;
		}

		if (mode === 'IF') {
			if (IF_START_RE.test(code)) {
				ifDepth += 1;
			} else if (IF_END_RE.test(code)) {
				ifDepth -= 1;
				if (ifDepth <= 0) {
					pushSection('IF_PREPROCESSOR', activeName, activeStart, i + 1);
					mode = 'TOP';
					topBlockStart = i + 1;
					pendingTriviaStart = undefined;
				}
			}
			continue;
		}

		if (mode === 'PROC') {
			if (PROC_END_RE.test(code)) {
				pushSection('PROCEDURE', activeName, activeStart, i + 1);
				mode = 'TOP';
				seenMethodOrBody = true;
				topBlockStart = i + 1;
				pendingTriviaStart = undefined;
			}
			continue;
		}

		if (mode === 'FUNC') {
			if (FUNC_END_RE.test(code)) {
				pushSection('FUNCTION', activeName, activeStart, i + 1);
				mode = 'TOP';
				seenMethodOrBody = true;
				topBlockStart = i + 1;
				pendingTriviaStart = undefined;
			}
			continue;
		}

		// mode === 'TOP'
		const regionMatch = REGION_START_RE.exec(code);
		if (regionMatch) {
			flushTopBlock(i);
			mode = 'REGION';
			regionDepth = 1;
			activeStart = i;
			activeName = regionMatch[1].trim();
			continue;
		}

		if (IF_START_RE.test(code)) {
			const condText = code.replace(/^#(?:если|if)\s+/i, '').replace(/\s+(?:тогда|then)\s*$/i, '').trim() || `If_${i + 1}`;
			flushTopBlock(i);
			mode = 'IF';
			ifDepth = 1;
			activeStart = i;
			activeName = condText;
			continue;
		}

		const procMatch = PROC_START_RE.exec(code);
		if (procMatch) {
			const attachStart = pendingTriviaStart ?? i;
			if (topBlockKind !== undefined) {
				pushSection(
					topBlockKind,
					topBlockKind === 'DECLARATION' ? 'Объявления' : 'ОсновнойРаздел',
					topBlockStart,
					attachStart
				);
				topBlockKind = undefined;
			}
			pendingTriviaStart = undefined;
			mode = 'PROC';
			activeStart = attachStart;
			activeName = procMatch[1];
			continue;
		}

		const funcMatch = FUNC_START_RE.exec(code);
		if (funcMatch) {
			const attachStart = pendingTriviaStart ?? i;
			if (topBlockKind !== undefined) {
				pushSection(
					topBlockKind,
					topBlockKind === 'DECLARATION' ? 'Объявления' : 'ОсновнойРаздел',
					topBlockStart,
					attachStart
				);
				topBlockKind = undefined;
			}
			pendingTriviaStart = undefined;
			mode = 'FUNC';
			activeStart = attachStart;
			activeName = funcMatch[1];
			continue;
		}

		if (DIRECTIVE_OR_COMMENT_RE.test(trimmedRaw)) {
			if (trimmedRaw !== '' && pendingTriviaStart === undefined) {
				pendingTriviaStart = i;
			}
			continue;
		}

		// Обычный оператор на верхнем уровне: Перем -> DECLARATION, иначе MAIN
		if (VAR_DECL_RE.test(code)) {
			if (topBlockKind === undefined) {
				topBlockKind = 'DECLARATION';
				topBlockStart = pendingTriviaStart ?? topBlockStart;
			}
			pendingTriviaStart = undefined;
		} else if (code !== '') {
			if (topBlockKind === 'DECLARATION') {
				flushTopBlock(pendingTriviaStart ?? i);
				topBlockStart = pendingTriviaStart ?? i;
			}
			if (topBlockKind === undefined) {
				topBlockKind = 'MAIN';
				topBlockStart = pendingTriviaStart ?? topBlockStart;
			}
			pendingTriviaStart = undefined;
		}
	}

	// Незакрытая секция или хвостовой блок
	if (mode === 'PROC') {
		pushSection('PROCEDURE', activeName, activeStart, lines.length);
	} else if (mode === 'FUNC') {
		pushSection('FUNCTION', activeName, activeStart, lines.length);
	} else if (mode === 'REGION') {
		pushSection('REGION_PREPROCESSOR', activeName, activeStart, lines.length);
	} else if (mode === 'IF') {
		pushSection('IF_PREPROCESSOR', activeName, activeStart, lines.length);
	} else {
		flushTopBlock(lines.length);
	}

	return sections;
}

export interface MyersEditOp {
	readonly kind: 'equal' | 'delete' | 'insert';
	readonly aStart: number;
	readonly aEnd: number;
	readonly bStart: number;
	readonly bEnd: number;
}

/**
 * Вычисляет минимальный скрипт правок по алгоритму Майерса (Myers O(ND)).
 * При превышении порога редактирования безопасно переключается на якоря по совпадающим строкам.
 */
export function computeMyersDiff<T>(
	a: readonly T[],
	b: readonly T[],
	equals: (x: T, y: T) => boolean = (x, y) => x === y
): MyersEditOp[] {
	const n = a.length;
	const m = b.length;

	// Быстрая обрезка общего префикса и суффикса
	let prefix = 0;
	while (prefix < n && prefix < m && equals(a[prefix], b[prefix])) {
		prefix += 1;
	}
	let suffix = 0;
	while (suffix < n - prefix && suffix < m - prefix && equals(a[n - 1 - suffix], b[m - 1 - suffix])) {
		suffix += 1;
	}

	const ops: MyersEditOp[] = [];
	if (prefix > 0) {
		ops.push({ kind: 'equal', aStart: 0, aEnd: prefix, bStart: 0, bEnd: prefix });
	}

	const midA = a.slice(prefix, n - suffix);
	const midB = b.slice(prefix, m - suffix);
	const midOps = myersCore(midA, midB, equals);
	for (const op of midOps) {
		ops.push({
			kind: op.kind,
			aStart: op.aStart + prefix,
			aEnd: op.aEnd + prefix,
			bStart: op.bStart + prefix,
			bEnd: op.bEnd + prefix,
		});
	}

	if (suffix > 0) {
		ops.push({
			kind: 'equal',
			aStart: n - suffix,
			aEnd: n,
			bStart: m - suffix,
			bEnd: m,
		});
	}

	return coalesceMyersOps(ops);
}

function coalesceMyersOps(ops: readonly MyersEditOp[]): MyersEditOp[] {
	const merged: MyersEditOp[] = [];
	for (const op of ops) {
		if (op.aStart === op.aEnd && op.bStart === op.bEnd) {
			continue;
		}
		const prev = merged[merged.length - 1];
		if (prev && prev.kind === op.kind && prev.aEnd === op.aStart && prev.bEnd === op.bStart) {
			merged[merged.length - 1] = {
				kind: prev.kind,
				aStart: prev.aStart,
				aEnd: op.aEnd,
				bStart: prev.bStart,
				bEnd: op.bEnd,
			};
		} else {
			merged.push(op);
		}
	}
	return merged;
}

function myersCore<T>(
	a: readonly T[],
	b: readonly T[],
	equals: (x: T, y: T) => boolean
): MyersEditOp[] {
	const n = a.length;
	const m = b.length;
	if (n === 0 && m === 0) {
		return [];
	}
	if (n === 0) {
		return [{ kind: 'insert', aStart: 0, aEnd: 0, bStart: 0, bEnd: m }];
	}
	if (m === 0) {
		return [{ kind: 'delete', aStart: 0, aEnd: n, bStart: 0, bEnd: 0 }];
	}

	const maxD = Math.min(n + m, MAX_MYERS_EDIT_DISTANCE);
	const offset = maxD;
	const v = new Int32Array(2 * maxD + 1);
	v.fill(-1);
	v[offset + 1] = 0;

	const trace: Int32Array[] = [];

	for (let d = 0; d <= maxD; d += 1) {
		trace.push(v.slice());
		for (let k = -d; k <= d; k += 2) {
			const kIdx = k + offset;
			let x: number;
			if (k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])) {
				x = v[kIdx + 1];
			} else {
				x = v[kIdx - 1] + 1;
			}
			let y = x - k;
			while (x < n && y < m && equals(a[x], b[y])) {
				x += 1;
				y += 1;
			}
			v[kIdx] = x;
			if (x >= n && y >= m) {
				return backtrackMyers(trace, offset, n, m);
			}
		}
	}

	// Защитный fallback при экстремально большом числе правок
	return [
		{ kind: 'delete', aStart: 0, aEnd: n, bStart: 0, bEnd: 0 },
		{ kind: 'insert', aStart: n, aEnd: n, bStart: 0, bEnd: m },
	];
}

function backtrackMyers(trace: readonly Int32Array[], offset: number, n: number, m: number): MyersEditOp[] {
	const reversed: MyersEditOp[] = [];
	let x = n;
	let y = m;

	for (let d = trace.length - 1; d >= 0; d -= 1) {
		const v = trace[d];
		const k = x - y;
		const kIdx = k + offset;

		let prevK: number;
		if (k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])) {
			prevK = k + 1;
		} else {
			prevK = k - 1;
		}
		const prevX = v[prevK + offset];
		const prevY = prevX - prevK;

		while (x > prevX && y > prevY) {
			reversed.push({ kind: 'equal', aStart: x - 1, aEnd: x, bStart: y - 1, bEnd: y });
			x -= 1;
			y -= 1;
		}

		if (d > 0) {
			if (x === prevX) {
				reversed.push({ kind: 'insert', aStart: prevX, aEnd: prevX, bStart: prevY, bEnd: y });
			} else {
				reversed.push({ kind: 'delete', aStart: prevX, aEnd: x, bStart: prevY, bEnd: prevY });
			}
		}
		x = prevX;
		y = prevY;
	}

	reversed.reverse();
	return coalesceMyersOps(reversed);
}

/**
 * Токенизирует строку для внутристрочного word/char inline diff (кириллица, латиница, цифры, пробелы, знаки).
 */
export function tokenizeForInlineDiff(line: string): string[] {
	const tokens: string[] = [];
	const re = /[A-Za-zА-Яа-яЁё0-9_]+|\s+|[^\sA-Za-zА-Яа-яЁё0-9_]/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(line)) !== null) {
		tokens.push(m[0]);
	}
	return tokens;
}

/**
 * Строит внутристрочный word/char diff между двумя строками.
 */
export function computeInlineDiff(
	oldLine: string,
	newLine: string
): {
	readonly oldTokens: readonly BslInlineDiffToken[];
	readonly newTokens: readonly BslInlineDiffToken[];
} {
	const a = tokenizeForInlineDiff(oldLine);
	const b = tokenizeForInlineDiff(newLine);
	const ops = computeMyersDiff(a, b);

	const oldTokens: BslInlineDiffToken[] = [];
	const newTokens: BslInlineDiffToken[] = [];

	const pushToken = (list: BslInlineDiffToken[], kind: BslInlineDiffToken['kind'], text: string): void => {
		if (!text) {
			return;
		}
		const prev = list[list.length - 1];
		if (prev && prev.kind === kind) {
			list[list.length - 1] = { kind, text: prev.text + text };
		} else {
			list.push({ kind, text });
		}
	};

	for (const op of ops) {
		if (op.kind === 'equal') {
			const txt = a.slice(op.aStart, op.aEnd).join('');
			pushToken(oldTokens, 'equal', txt);
			pushToken(newTokens, 'equal', txt);
		} else if (op.kind === 'delete') {
			pushToken(oldTokens, 'removed', a.slice(op.aStart, op.aEnd).join(''));
		} else {
			pushToken(newTokens, 'added', b.slice(op.bStart, op.bEnd).join(''));
		}
	}

	return { oldTokens, newTokens };
}

function buildPairedInlineDiffs(
	baseLines: readonly string[],
	targetLines: readonly string[]
): BslInlineLineDiff[] | undefined {
	if (baseLines.length === 0 || targetLines.length === 0) {
		return undefined;
	}
	const count = Math.min(baseLines.length, targetLines.length, 64);
	const out: BslInlineLineDiff[] = [];
	for (let i = 0; i < count; i += 1) {
		if (baseLines[i] === targetLines[i]) {
			continue;
		}
		const inline = computeInlineDiff(baseLines[i], targetLines[i]);
		out.push({
			lineOffset: i,
			oldTokens: inline.oldTokens,
			newTokens: inline.newTokens,
		});
	}
	return out.length > 0 ? out : undefined;
}

export interface Diff3Region {
	readonly kind: 'equal' | 'mainOnly' | 'otherOnly' | 'bothSame' | 'conflict';
	readonly mainStart: number;
	readonly mainEnd: number;
	readonly ancestorStart: number;
	readonly ancestorEnd: number;
	readonly otherStart: number;
	readonly otherEnd: number;
}

interface AncestorPatch {
	readonly ancStart: number;
	readonly ancEnd: number;
	readonly sideStart: number;
	readonly sideEnd: number;
}

function extractPatchesFromMyers(ops: readonly MyersEditOp[]): AncestorPatch[] {
	const patches: AncestorPatch[] = [];
	let cur: { ancStart: number; ancEnd: number; sideStart: number; sideEnd: number } | undefined;

	for (const op of ops) {
		if (op.kind === 'equal') {
			if (cur) {
				patches.push(cur);
				cur = undefined;
			}
			continue;
		}
		if (!cur) {
			cur = {
				ancStart: op.aStart,
				ancEnd: op.aEnd,
				sideStart: op.bStart,
				sideEnd: op.bEnd,
			};
		} else {
			cur = {
				ancStart: cur.ancStart,
				ancEnd: op.aEnd,
				sideStart: cur.sideStart,
				sideEnd: op.bEnd,
			};
		}
	}
	if (cur) {
		patches.push(cur);
	}
	return patches;
}

/**
 * Построчное 3-стороннее слияние `diff3` (Main, Ancestor, Other).
 */
export function computeDiff3(
	mainLines: readonly string[],
	ancestorLines: readonly string[],
	otherLines: readonly string[]
): {
	readonly regions: readonly Diff3Region[];
	readonly mergedLines: readonly string[];
	readonly hasConflicts: boolean;
} {
	const ancToMain = computeMyersDiff(ancestorLines, mainLines);
	const ancToOther = computeMyersDiff(ancestorLines, otherLines);

	const mainPatches = extractPatchesFromMyers(ancToMain);
	const otherPatches = extractPatchesFromMyers(ancToOther);

	// Строим соответствие позиций Ancestor -> Main / Other на совпадающих отрезках
	const mapAncPosToSide = (ops: readonly MyersEditOp[], ancLen: number): Int32Array => {
		const map = new Int32Array(ancLen + 1);
		map.fill(-1);
		for (const op of ops) {
			if (op.kind === 'equal') {
				for (let k = 0; k <= op.aEnd - op.aStart; k += 1) {
					map[op.aStart + k] = op.bStart + k;
				}
			}
		}
		return map;
	};

	const mainPosMap = mapAncPosToSide(ancToMain, ancestorLines.length);
	const otherPosMap = mapAncPosToSide(ancToOther, ancestorLines.length);

	// Объединяем пересекающиеся патчи по диапазонам в Ancestor
	interface CombinedEvent {
		ancStart: number;
		ancEnd: number;
		hasMain: boolean;
		hasOther: boolean;
	}
	const rawEvents: CombinedEvent[] = [
		...mainPatches.map((p) => ({ ancStart: p.ancStart, ancEnd: p.ancEnd, hasMain: true, hasOther: false })),
		...otherPatches.map((p) => ({ ancStart: p.ancStart, ancEnd: p.ancEnd, hasMain: false, hasOther: true })),
	];
	rawEvents.sort((a, b) => (a.ancStart !== b.ancStart ? a.ancStart - b.ancStart : a.ancEnd - b.ancEnd));

	const mergedEvents: CombinedEvent[] = [];
	for (const ev of rawEvents) {
		const prev = mergedEvents[mergedEvents.length - 1];
		if (!prev) {
			mergedEvents.push({ ...ev });
			continue;
		}
		const overlaps =
			ev.ancStart < prev.ancEnd ||
			(ev.ancStart === prev.ancEnd && (ev.ancStart === ev.ancEnd || prev.ancStart === prev.ancEnd));
		if (overlaps) {
			prev.ancEnd = Math.max(prev.ancEnd, ev.ancEnd);
			prev.hasMain = prev.hasMain || ev.hasMain;
			prev.hasOther = prev.hasOther || ev.hasOther;
		} else {
			mergedEvents.push({ ...ev });
		}
	}

	const regions: Diff3Region[] = [];
	const mergedLines: string[] = [];
	let hasConflicts = false;

	let ancCur = 0;
	let mainCur = 0;
	let otherCur = 0;

	const sliceEqual = (a: readonly string[], b: readonly string[]): boolean => {
		if (a.length !== b.length) {
			return false;
		}
		for (let i = 0; i < a.length; i += 1) {
			if (a[i] !== b[i]) {
				return false;
			}
		}
		return true;
	};

	for (const ev of mergedEvents) {
		if (ev.ancStart > ancCur) {
			const len = ev.ancStart - ancCur;
			regions.push({
				kind: 'equal',
				mainStart: mainCur,
				mainEnd: mainCur + len,
				ancestorStart: ancCur,
				ancestorEnd: ev.ancStart,
				otherStart: otherCur,
				otherEnd: otherCur + len,
			});
			for (let i = 0; i < len; i += 1) {
				mergedLines.push(ancestorLines[ancCur + i]);
			}
			ancCur = ev.ancStart;
			mainCur += len;
			otherCur += len;
		}

		const mainEnd = mainPosMap[ev.ancEnd] >= 0 ? mainPosMap[ev.ancEnd] : mainLines.length;
		const otherEnd = otherPosMap[ev.ancEnd] >= 0 ? otherPosMap[ev.ancEnd] : otherLines.length;
		const mSlice = mainLines.slice(mainCur, mainEnd);
		const oSlice = otherLines.slice(otherCur, otherEnd);

		let kind: Diff3Region['kind'];
		if (ev.hasMain && !ev.hasOther) {
			kind = 'mainOnly';
			mergedLines.push(...mSlice);
		} else if (!ev.hasMain && ev.hasOther) {
			kind = 'otherOnly';
			mergedLines.push(...oSlice);
		} else if (sliceEqual(mSlice, oSlice)) {
			kind = 'bothSame';
			mergedLines.push(...mSlice);
		} else {
			kind = 'conflict';
			hasConflicts = true;
			mergedLines.push('<<<<<<< Главный', ...mSlice, '=======', ...oSlice, '>>>>>>> Второй');
		}

		regions.push({
			kind,
			mainStart: mainCur,
			mainEnd,
			ancestorStart: ev.ancStart,
			ancestorEnd: ev.ancEnd,
			otherStart: otherCur,
			otherEnd,
		});

		ancCur = ev.ancEnd;
		mainCur = mainEnd;
		otherCur = otherEnd;
	}

	if (ancCur < ancestorLines.length || mainCur < mainLines.length || otherCur < otherLines.length) {
		const mSlice = mainLines.slice(mainCur);
		const oSlice = otherLines.slice(otherCur);
		const aSlice = ancestorLines.slice(ancCur);
		if (sliceEqual(mSlice, oSlice) && sliceEqual(mSlice, aSlice)) {
			regions.push({
				kind: 'equal',
				mainStart: mainCur,
				mainEnd: mainLines.length,
				ancestorStart: ancCur,
				ancestorEnd: ancestorLines.length,
				otherStart: otherCur,
				otherEnd: otherLines.length,
			});
			mergedLines.push(...mSlice);
		} else {
			const sameMO = sliceEqual(mSlice, oSlice);
			const kind: Diff3Region['kind'] = sameMO ? 'bothSame' : 'conflict';
			if (kind === 'conflict') {
				hasConflicts = true;
				mergedLines.push('<<<<<<< Главный', ...mSlice, '=======', ...oSlice, '>>>>>>> Второй');
			} else {
				mergedLines.push(...mSlice);
			}
			regions.push({
				kind,
				mainStart: mainCur,
				mainEnd: mainLines.length,
				ancestorStart: ancCur,
				ancestorEnd: ancestorLines.length,
				otherStart: otherCur,
				otherEnd: otherLines.length,
			});
		}
	}

	return { regions, mergedLines, hasConflicts };
}

function twoWayLinesToHunks(
	mainLines: readonly string[],
	otherLines: readonly string[],
	mainOffset: number,
	otherOffset: number,
	resultOffset: number,
	sectionId?: string,
	sectionName?: string
): { readonly hunks: BslDiffHunk[]; readonly resultLines: string[]; readonly hasChanges: boolean } {
	const ops = computeMyersDiff(mainLines, otherLines);
	const hunks: BslDiffHunk[] = [];
	const resultLines: string[] = [];
	let hasChanges = false;
	let resCur = resultOffset;

	for (let i = 0; i < ops.length; i += 1) {
		const op = ops[i];
		if (op.kind === 'equal') {
			const slice = mainLines.slice(op.aStart, op.aEnd);
			resultLines.push(...slice);
			resCur += slice.length;
			continue;
		}

		hasChanges = true;
		// Объединяем пару delete + insert в один hunk 'modified'
		if (op.kind === 'delete' && i + 1 < ops.length && ops[i + 1].kind === 'insert') {
			const next = ops[i + 1];
			i += 1;
			const mSlice = mainLines.slice(op.aStart, op.aEnd);
			const oSlice = otherLines.slice(next.bStart, next.bEnd);
			resultLines.push(...mSlice);
			hunks.push({
				id: `${sectionId ?? 'flat'}:${hunks.length}`,
				kind: 'modified',
				...(sectionId ? { sectionId, sectionName } : {}),
				mainStart: mainOffset + op.aStart,
				mainEnd: mainOffset + op.aEnd,
				otherStart: otherOffset + next.bStart,
				otherEnd: otherOffset + next.bEnd,
				ancestorStart: 0,
				ancestorEnd: 0,
				resultStart: resCur,
				resultEnd: resCur + mSlice.length,
				mainLines: mSlice,
				otherLines: oSlice,
				ancestorLines: [],
				resultLines: mSlice,
				inlineMain: buildPairedInlineDiffs(oSlice, mSlice),
				inlineOther: buildPairedInlineDiffs(mSlice, oSlice),
			});
			resCur += mSlice.length;
		} else if (op.kind === 'delete') {
			const mSlice = mainLines.slice(op.aStart, op.aEnd);
			resultLines.push(...mSlice);
			hunks.push({
				id: `${sectionId ?? 'flat'}:${hunks.length}`,
				kind: 'deleted',
				...(sectionId ? { sectionId, sectionName } : {}),
				mainStart: mainOffset + op.aStart,
				mainEnd: mainOffset + op.aEnd,
				otherStart: otherOffset + op.bStart,
				otherEnd: otherOffset + op.bEnd,
				ancestorStart: 0,
				ancestorEnd: 0,
				resultStart: resCur,
				resultEnd: resCur + mSlice.length,
				mainLines: mSlice,
				otherLines: [],
				ancestorLines: [],
				resultLines: mSlice,
			});
			resCur += mSlice.length;
		} else {
			const oSlice = otherLines.slice(op.bStart, op.bEnd);
			hunks.push({
				id: `${sectionId ?? 'flat'}:${hunks.length}`,
				kind: 'added',
				...(sectionId ? { sectionId, sectionName } : {}),
				mainStart: mainOffset + op.aStart,
				mainEnd: mainOffset + op.aEnd,
				otherStart: otherOffset + op.bStart,
				otherEnd: otherOffset + op.bEnd,
				ancestorStart: 0,
				ancestorEnd: 0,
				resultStart: resCur,
				resultEnd: resCur,
				mainLines: [],
				otherLines: oSlice,
				ancestorLines: [],
				resultLines: [],
			});
		}
	}

	return { hunks, resultLines, hasChanges };
}

function threeWayLinesToHunks(
	mainLines: readonly string[],
	ancestorLines: readonly string[],
	otherLines: readonly string[],
	mainOffset: number,
	ancestorOffset: number,
	otherOffset: number,
	resultOffset: number,
	sectionId?: string,
	sectionName?: string
): {
	readonly hunks: BslDiffHunk[];
	readonly resultLines: string[];
	readonly hasConflicts: boolean;
	readonly hasChanges: boolean;
} {
	const d3 = computeDiff3(mainLines, ancestorLines, otherLines);
	const hunks: BslDiffHunk[] = [];
	const resultLines: string[] = [];
	let hasChanges = false;
	let resCur = resultOffset;

	for (const r of d3.regions) {
		const mSlice = mainLines.slice(r.mainStart, r.mainEnd);
		const oSlice = otherLines.slice(r.otherStart, r.otherEnd);
		const aSlice = ancestorLines.slice(r.ancestorStart, r.ancestorEnd);

		if (r.kind === 'equal') {
			resultLines.push(...mSlice);
			resCur += mSlice.length;
			continue;
		}

		hasChanges = true;
		let rSlice: string[];
		if (r.kind === 'mainOnly' || r.kind === 'bothSame') {
			rSlice = [...mSlice];
		} else if (r.kind === 'otherOnly') {
			rSlice = [...oSlice];
		} else {
			rSlice = ['<<<<<<< Главный', ...mSlice, '=======', ...oSlice, '>>>>>>> Второй'];
		}

		const kindMap: Record<Exclude<Diff3Region['kind'], 'equal'>, BslHunkKind> = {
			mainOnly: 'mainOnly',
			otherOnly: 'otherOnly',
			bothSame: 'bothSame',
			conflict: 'conflict',
		};

		hunks.push({
			id: `${sectionId ?? 'flat'}:${hunks.length}`,
			kind: kindMap[r.kind],
			...(sectionId ? { sectionId, sectionName } : {}),
			mainStart: mainOffset + r.mainStart,
			mainEnd: mainOffset + r.mainEnd,
			otherStart: otherOffset + r.otherStart,
			otherEnd: otherOffset + r.otherEnd,
			ancestorStart: ancestorOffset + r.ancestorStart,
			ancestorEnd: ancestorOffset + r.ancestorEnd,
			resultStart: resCur,
			resultEnd: resCur + rSlice.length,
			mainLines: mSlice,
			otherLines: oSlice,
			ancestorLines: aSlice,
			resultLines: rSlice,
			inlineMain: buildPairedInlineDiffs(aSlice, mSlice),
			inlineOther: buildPairedInlineDiffs(aSlice, oSlice),
		});

		resultLines.push(...rSlice);
		resCur += rSlice.length;
	}

	return {
		hunks,
		resultLines,
		hasConflicts: d3.hasConflicts,
		hasChanges,
	};
}

function sectionMatchKey(sec: BslParsedSection): string {
	if (sec.type === 'DECLARATION' || sec.type === 'MAIN') {
		return sec.type;
	}
	if (sec.type === 'PROCEDURE' || sec.type === 'FUNCTION') {
		return `METHOD:${sec.name.toLowerCase()}`;
	}
	return `${sec.type}:${sec.name.toLowerCase()}`;
}

/**
 * Выполняет 2-way или 3-way структурное сравнение BSL-модулей.
 */
export function compareBslModules(opts: {
	readonly mainText?: string;
	readonly otherText?: string;
	readonly ancestorText?: string;
	readonly compareWithStructure?: boolean;
}): BslStructuralCompareResult {
	const mode = opts.ancestorText !== undefined ? 'threeWay' : 'twoWay';
	const compareWithStructure = opts.compareWithStructure !== false;
	const mainText = (opts.mainText ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
	const otherText = (opts.otherText ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
	const ancestorText = (opts.ancestorText ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

	const identical =
		mode === 'twoWay'
			? mainText === otherText
			: mainText === otherText && mainText === ancestorText;

	if (identical) {
		return {
			identical: true,
			mode,
			compareWithStructure,
			hasConflicts: false,
			orderChanged: false,
			mainText,
			otherText,
			ancestorText,
			autoMergedText: mainText,
			sections: [],
			hunks: [],
		};
	}

	if (!compareWithStructure) {
		const mLines = normalizeBslLines(mainText);
		const oLines = normalizeBslLines(otherText);
		const aLines = normalizeBslLines(ancestorText);
		if (mode === 'twoWay') {
			const res = twoWayLinesToHunks(mLines, oLines, 0, 0, 0);
			return {
				identical: false,
				mode,
				compareWithStructure: false,
				hasConflicts: res.hasChanges,
				orderChanged: false,
				mainText,
				otherText,
				ancestorText,
				autoMergedText: res.resultLines.join('\n'),
				sections: [],
				hunks: res.hunks,
			};
		}
		const res = threeWayLinesToHunks(mLines, aLines, oLines, 0, 0, 0, 0);
		return {
			identical: false,
			mode,
			compareWithStructure: false,
			hasConflicts: res.hasConflicts,
			orderChanged: false,
			mainText,
			otherText,
			ancestorText,
			autoMergedText: res.resultLines.join('\n'),
			sections: [],
			hunks: res.hunks,
		};
	}

	const mainSecs = parseBslSections(mainText);
	const otherSecs = parseBslSections(otherText);
	const ancSecs = mode === 'threeWay' ? parseBslSections(ancestorText) : [];

	const otherUsed = new Set<number>();
	const ancUsed = new Set<number>();

	const findSectionIdx = (list: readonly BslParsedSection[], used: Set<number>, key: string): number => {
		const idx = list.findIndex((s, i) => !used.has(i) && sectionMatchKey(s) === key);
		return idx;
	};

	interface PairedSection {
		readonly id: string;
		readonly type: BslSectionType;
		readonly name: string;
		readonly main?: BslParsedSection;
		readonly other?: BslParsedSection;
		readonly ancestor?: BslParsedSection;
	}

	const paired: PairedSection[] = [];
	const mainMatchedOtherIdx: number[] = [];

	for (const m of mainSecs) {
		const key = sectionMatchKey(m);
		const oIdx = findSectionIdx(otherSecs, otherUsed, key);
		if (oIdx >= 0) {
			otherUsed.add(oIdx);
			mainMatchedOtherIdx.push(oIdx);
		}
		const aIdx = findSectionIdx(ancSecs, ancUsed, key);
		if (aIdx >= 0) {
			ancUsed.add(aIdx);
		}
		paired.push({
			id: key,
			type: m.type,
			name: m.name,
			main: m,
			other: oIdx >= 0 ? otherSecs[oIdx] : undefined,
			ancestor: aIdx >= 0 ? ancSecs[aIdx] : undefined,
		});
	}

	for (let oIdx = 0; oIdx < otherSecs.length; oIdx += 1) {
		if (otherUsed.has(oIdx)) {
			continue;
		}
		const o = otherSecs[oIdx];
		const key = sectionMatchKey(o);
		const aIdx = findSectionIdx(ancSecs, ancUsed, key);
		if (aIdx >= 0) {
			ancUsed.add(aIdx);
		}
		paired.push({
			id: key,
			type: o.type,
			name: o.name,
			other: o,
			ancestor: aIdx >= 0 ? ancSecs[aIdx] : undefined,
		});
	}

	for (let aIdx = 0; aIdx < ancSecs.length; aIdx += 1) {
		if (ancUsed.has(aIdx)) {
			continue;
		}
		const a = ancSecs[aIdx];
		paired.push({
			id: sectionMatchKey(a),
			type: a.type,
			name: a.name,
			ancestor: a,
		});
	}

	let orderChanged = false;
	for (let i = 1; i < mainMatchedOtherIdx.length; i += 1) {
		if (mainMatchedOtherIdx[i] < mainMatchedOtherIdx[i - 1]) {
			orderChanged = true;
			break;
		}
	}

	const sections: BslComparedSection[] = [];
	const allHunks: BslDiffHunk[] = [];
	const mergedBlocks: string[] = [];
	let resultLineCursor = 0;
	let anyConflicts = false;

	for (const p of paired) {
		const mLines = p.main ? p.main.lines : [];
		const oLines = p.other ? p.other.lines : [];
		const aLines = p.ancestor ? p.ancestor.lines : [];
		const mOffset = p.main ? p.main.startLine : 0;
		const oOffset = p.other ? p.other.startLine : 0;
		const aOffset = p.ancestor ? p.ancestor.startLine : 0;

		const mTxt = p.main?.text ?? '';
		const oTxt = p.other?.text ?? '';
		const aTxt = p.ancestor?.text ?? '';

		let status: CompareNodeStatus = 'IDENTICAL';
		let twiceChanged = false;
		let conflicting = false;
		let mergeRule: MergeRule = 'SKIP';
		let secHunks: BslDiffHunk[] = [];
		let secResultLines: string[] = [];

		if (mode === 'twoWay') {
			if (p.main && p.other) {
				if (mTxt === oTxt) {
					status = 'IDENTICAL';
					mergeRule = 'SKIP';
					secResultLines = [...mLines];
				} else {
					status = 'MODIFIED';
					mergeRule = 'UNDECIDED';
					const res = twoWayLinesToHunks(mLines, oLines, mOffset, oOffset, resultLineCursor, p.id, p.name);
					secHunks = res.hunks;
					secResultLines = res.resultLines;
					anyConflicts = true;
				}
			} else if (p.main && !p.other) {
				status = 'ONLY_MAIN';
				mergeRule = 'TAKE_MAIN';
				secResultLines = [...mLines];
				secHunks = [
					{
						id: `${p.id}:0`,
						kind: 'deleted',
						sectionId: p.id,
						sectionName: p.name,
						mainStart: mOffset,
						mainEnd: mOffset + mLines.length,
						otherStart: 0,
						otherEnd: 0,
						ancestorStart: 0,
						ancestorEnd: 0,
						resultStart: resultLineCursor,
						resultEnd: resultLineCursor + mLines.length,
						mainLines: mLines,
						otherLines: [],
						ancestorLines: [],
						resultLines: mLines,
					},
				];
			} else if (!p.main && p.other) {
				status = 'ONLY_OTHER';
				mergeRule = 'TAKE_OTHER';
				secHunks = [
					{
						id: `${p.id}:0`,
						kind: 'added',
						sectionId: p.id,
						sectionName: p.name,
						mainStart: 0,
						mainEnd: 0,
						otherStart: oOffset,
						otherEnd: oOffset + oLines.length,
						ancestorStart: 0,
						ancestorEnd: 0,
						resultStart: resultLineCursor,
						resultEnd: resultLineCursor,
						mainLines: [],
						otherLines: oLines,
						ancestorLines: [],
						resultLines: [],
					},
				];
			}
		} else {
			// 3-way
			const mainDiffersAnc = (p.main !== undefined) !== (p.ancestor !== undefined) || mTxt !== aTxt;
			const otherDiffersAnc = (p.other !== undefined) !== (p.ancestor !== undefined) || oTxt !== aTxt;
			twiceChanged = mainDiffersAnc && otherDiffersAnc;

			if (!mainDiffersAnc && !otherDiffersAnc) {
				status = 'IDENTICAL';
				mergeRule = 'SKIP';
				secResultLines = [...mLines];
			} else if (!mainDiffersAnc && otherDiffersAnc) {
				status = p.other ? (p.main ? 'MODIFIED' : 'ADDED_IN_OTHER') : 'DELETED_IN_OTHER';
				mergeRule = p.other ? 'TAKE_OTHER' : 'SKIP';
				const res = threeWayLinesToHunks(mLines, aLines, oLines, mOffset, aOffset, oOffset, resultLineCursor, p.id, p.name);
				secHunks = res.hunks;
				secResultLines = res.resultLines;
			} else if (mainDiffersAnc && !otherDiffersAnc) {
				status = p.main ? 'ONLY_MAIN' : 'ONLY_OTHER';
				mergeRule = 'TAKE_MAIN';
				const res = threeWayLinesToHunks(mLines, aLines, oLines, mOffset, aOffset, oOffset, resultLineCursor, p.id, p.name);
				secHunks = res.hunks;
				secResultLines = res.resultLines;
			} else {
				// twiceChanged === true
				if (mTxt === oTxt) {
					status = 'MODIFIED';
					conflicting = false;
					mergeRule = 'TAKE_MAIN';
					const res = threeWayLinesToHunks(mLines, aLines, oLines, mOffset, aOffset, oOffset, resultLineCursor, p.id, p.name);
					secHunks = res.hunks;
					secResultLines = res.resultLines;
				} else {
					const res = threeWayLinesToHunks(mLines, aLines, oLines, mOffset, aOffset, oOffset, resultLineCursor, p.id, p.name);
					secHunks = res.hunks;
					secResultLines = res.resultLines;
					conflicting = res.hasConflicts;
					status = conflicting ? 'CONFLICT' : 'MODIFIED';
					mergeRule = conflicting ? 'UNDECIDED' : 'MERGE';
					if (conflicting) {
						anyConflicts = true;
					}
				}
			}
		}

		for (const h of secHunks) {
			allHunks.push(h);
		}
		if (secResultLines.length > 0) {
			mergedBlocks.push(secResultLines.join('\n'));
			resultLineCursor += secResultLines.length;
		}

		sections.push({
			id: p.id,
			type: p.type,
			name: p.name,
			status,
			twiceChanged,
			conflicting,
			...(p.main ? { mainStartLine: p.main.startLine, mainEndLine: p.main.endLine } : {}),
			...(p.other ? { otherStartLine: p.other.startLine, otherEndLine: p.other.endLine } : {}),
			...(p.ancestor ? { ancestorStartLine: p.ancestor.startLine, ancestorEndLine: p.ancestor.endLine } : {}),
			mainText: mTxt,
			otherText: oTxt,
			ancestorText: aTxt,
			mergedText: secResultLines.join('\n'),
			hunks: secHunks,
			mergeRule,
		});
	}

	return {
		identical: false,
		mode,
		compareWithStructure: true,
		hasConflicts: anyConflicts,
		orderChanged,
		mainText,
		otherText,
		ancestorText,
		autoMergedText: mergedBlocks.join('\n\n'),
		sections,
		hunks: allHunks,
	};
}
