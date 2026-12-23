/**
 * Pure Node RU+EN BSL line and procedure analyzer for breakpoint adjustment
 * and CFE extension breakpoint mirroring, with `(filePath, mtimeMs)` caching.
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module bslLineAnalyzer
 */

import * as fsSync from 'node:fs';

export type ExtensionAnnotationKind = 'Instead' | 'Before' | 'After' | 'ChangeAndValidate';

export interface BslProcedureInfo {
	readonly name: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly annotationKind?: ExtensionAnnotationKind;
	readonly targetMethodName?: string;
}

interface CachedFileAnalysis {
	readonly mtimeMs: number;
	readonly lines: readonly string[];
	readonly procedures: readonly BslProcedureInfo[];
	readonly byTargetMethod: ReadonlyMap<string, readonly BslProcedureInfo[]>;
}

const VAR_DECLARE_RE = /^(?:Перем|Var)\s/i;
const METHOD_DECL_RE = /^(?:(?:Асинх|Async)\s+)?(?:Процедура|Функция|Procedure|Function)\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*\(/i;
const END_METHOD_RE = /^(?:КонецПроцедуры|КонецФункции|EndProcedure|EndFunction)(?![A-Za-zА-Яа-яЁё0-9_])/i;
const ANNOTATION_RE = /^&(Вместо|Instead|Перед|Before|После|After|ИзменениеИКонтроль|ChangeAndValidate)\s*\(\s*"([^"]+)"\s*\)/i;

function normalizeAnnotationKind(raw: string): ExtensionAnnotationKind {
	const lower = raw.toLowerCase();
	if (lower === 'вместо' || lower === 'instead') {
		return 'Instead';
	}
	if (lower === 'перед' || lower === 'before') {
		return 'Before';
	}
	if (lower === 'после' || lower === 'after') {
		return 'After';
	}
	return 'ChangeAndValidate';
}

/**
 * Returns `true` when a BSL line cannot accept a breakpoint (blank, comment, preprocessor,
 * directive, variable declaration, string continuation, or method signature).
 */
export function isNonBreakableLine(rawLine: string): boolean {
	const t = rawLine.trimStart();
	return (
		t.length === 0 ||
		t.startsWith('//') ||
		t.startsWith('#') ||
		t.startsWith('&') ||
		t.startsWith('|') ||
		VAR_DECLARE_RE.test(t) ||
		METHOD_DECL_RE.test(t)
	);
}

/**
 * Shifts a 1-based breakpoint line downward to the nearest executable BSL line.
 * Returns `undefined` when no executable line exists at or below `line`.
 */
export function adjustExecutableLine(lines: readonly string[], line: number): number | undefined {
	const startIdx = Math.max(0, line - 1);
	for (let i = startIdx; i < lines.length; i += 1) {
		if (!isNonBreakableLine(lines[i])) {
			return i + 1;
		}
	}
	return undefined;
}

/**
 * Parses RU+EN procedure/function boundaries and CFE extension annotations.
 * Properly handles trailing comments on `КонецПроцедуры // ...` and `EndFunction // ...`.
 */
export function parseBslProcedures(lines: readonly string[]): BslProcedureInfo[] {
	const result: BslProcedureInfo[] = [];
	let pendingAnnotation: { kind: ExtensionAnnotationKind; target: string } | undefined;
	let current:
		| {
			name: string;
			startLine: number;
			annotationKind?: ExtensionAnnotationKind;
			targetMethodName?: string;
		}
		| undefined;

	for (let i = 0; i < lines.length; i += 1) {
		const trimmed = lines[i].trimStart();
		const lineNo = i + 1;

		const annMatch = ANNOTATION_RE.exec(trimmed);
		if (annMatch && !current) {
			pendingAnnotation = {
				kind: normalizeAnnotationKind(annMatch[1]),
				target: annMatch[2].trim(),
			};
			continue;
		}

		const declMatch = METHOD_DECL_RE.exec(trimmed);
		if (declMatch) {
			if (current) {
				result.push({ ...current, endLine: Math.max(current.startLine, lineNo - 1) });
			}
			current = {
				name: declMatch[1],
				startLine: lineNo,
				...(pendingAnnotation
					? {
						annotationKind: pendingAnnotation.kind,
						targetMethodName: pendingAnnotation.target,
					}
					: {}),
			};
			pendingAnnotation = undefined;
			continue;
		}

		if (current && END_METHOD_RE.test(trimmed)) {
			result.push({ ...current, endLine: lineNo });
			current = undefined;
		}
	}

	if (current) {
		result.push({ ...current, endLine: lines.length });
	}
	return result;
}

function buildTargetMethodIndex(procedures: readonly BslProcedureInfo[]): Map<string, BslProcedureInfo[]> {
	const map = new Map<string, BslProcedureInfo[]>();
	for (const proc of procedures) {
		if (!proc.targetMethodName) {
			continue;
		}
		const key = proc.targetMethodName.toLowerCase();
		let list = map.get(key);
		if (!list) {
			list = [];
			map.set(key, list);
		}
		list.push(proc);
	}
	return map;
}

function normalizeCacheKey(filePath: string): string {
	const normalized = filePath.replace(/\\/g, '/');
	return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/**
 * Cached BSL file analyzer avoiding redundant disk reads and regex passes on `setBreakpoints`.
 */
export class BslLineAnalyzer {
	private readonly cache = new Map<string, CachedFileAnalysis>();

	getAnalysis(filePath: string): CachedFileAnalysis | undefined {
		let mtimeMs: number;
		try {
			mtimeMs = fsSync.statSync(filePath).mtimeMs;
		} catch {
			return undefined;
		}
		const key = normalizeCacheKey(filePath);
		const cached = this.cache.get(key);
		if (cached && cached.mtimeMs === mtimeMs) {
			return cached;
		}
		let content: string;
		try {
			content = fsSync.readFileSync(filePath, 'utf8');
		} catch {
			return undefined;
		}
		const lines = content.split(/\r?\n/);
		const procedures = parseBslProcedures(lines);
		const analysis: CachedFileAnalysis = {
			mtimeMs,
			lines,
			procedures,
			byTargetMethod: buildTargetMethodIndex(procedures),
		};
		this.cache.set(key, analysis);
		return analysis;
	}

	/** Adjusts a 1-based line in a file to the nearest executable BSL line (using cached lines). */
	adjustLineInFile(filePath: string, line: number): number | undefined {
		const analysis = this.getAnalysis(filePath);
		if (!analysis) {
			return line;
		}
		return adjustExecutableLine(analysis.lines, line);
	}

	/**
	 * Maps one or more base-module breakpoint lines into corresponding executable lines
	 * inside a CFE extension module (`&Instead`, `&ChangeAndValidate`, `&Before`, `&After`).
	 */
	mapBaseLinesToExtension(baseFile: string, extFile: string, baseLines: readonly number[]): number[] {
		const baseAnalysis = this.getAnalysis(baseFile);
		const extAnalysis = this.getAnalysis(extFile);
		if (!baseAnalysis || !extAnalysis) {
			return [];
		}

		const mapped = new Set<number>();
		for (const baseLine of baseLines) {
			const baseProc = baseAnalysis.procedures.find(
				(p) => baseLine >= p.startLine && baseLine <= p.endLine
			);
			if (!baseProc) {
				continue;
			}
			const extProcs = extAnalysis.byTargetMethod.get(baseProc.name.toLowerCase());
			if (!extProcs) {
				continue;
			}
			const baseHeight = Math.max(1, baseProc.endLine - baseProc.startLine);
			const relOffset = Math.max(0, Math.min(1, (baseLine - baseProc.startLine) / baseHeight));
			for (const extProc of extProcs) {
				let candidateLine: number;
				if (extProc.annotationKind === 'Before' || extProc.annotationKind === 'After') {
					candidateLine = extProc.startLine + 1;
				} else {
					const extHeight = Math.max(1, extProc.endLine - extProc.startLine);
					candidateLine = extProc.startLine + Math.round(relOffset * extHeight);
				}
				const adjusted = adjustExecutableLine(extAnalysis.lines, Math.min(candidateLine, extProc.endLine));
				if (adjusted !== undefined && adjusted <= extProc.endLine) {
					mapped.add(adjusted);
				}
			}
		}
		return [...mapped].sort((a, b) => a - b);
	}

	clearCache(): void {
		this.cache.clear();
	}
}
