/**
 * Breakpoint and runtime-exception filter coordinator:
 * - Coalesces initial `setBreakpoints` + `setExceptionBreakpoints` into memory before `configurationDone`
 *   so ALL startup breakpoints are sent in ONE atomic `initSettings` call BEFORE `1cv8c` starts!
 * - Debounces runtime updates (10ms) and caches BSL analysis by `mtimeMs`
 * - Supports 8.3.24+ extended breakpoints (`hitCondition`: `5`, `>=5`, `<=5`, `%5`; native logpoints)
 * - Supports RU+EN CFE extension mirroring via `LazyModuleResolver` + `BslLineAnalyzer`
 * - Supports multi-filter `setBreakOnRTE` (include + `!exclude`)
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module breakpointCoordinator
 */

import type {
	RdbgApiCapabilities,
	RdbgBreakpointInfo,
	RdbgHitCountVariant,
	RdbgModuleBpInfo,
	RdbgModuleId,
	RdbgRteFilter,
	RdbgRteFilterItem,
} from '../rdbg/rdbgTypes';
import type { LazyModuleResolver } from '../metadata/lazyModuleResolver';
import type { BslLineAnalyzer } from '../metadata/bslLineAnalyzer';

export interface DapSourceBreakpointInput {
	readonly line: number;
	readonly condition?: string;
	readonly hitCondition?: string;
	readonly logMessage?: string;
}

export interface DapBreakpointResult {
	readonly verified: boolean;
	readonly line: number;
	readonly message?: string;
}

interface StoredFileBreakpoints {
	readonly sourcePath: string;
	readonly moduleID: RdbgModuleId;
	readonly breakpoints: RdbgBreakpointInfo[];
}

export interface BreakpointCoordinatorOptions {
	readonly resolver: LazyModuleResolver;
	readonly analyzer: BslLineAnalyzer;
	readonly getCapabilities: () => RdbgApiCapabilities;
	readonly pushBreakpoints: (workspace: RdbgModuleBpInfo[]) => Promise<void>;
	readonly pushRteFilter: (filter: RdbgRteFilter) => Promise<void>;
	readonly onLog?: (msg: string) => void;
}

/**
 * Parses DAP `hitCondition` into RDBG `(hitCount, hitCountVariant)`:
 * - `"5"` or `"==5"` or `"=5"` -> variant `0` (EQUALS)
 * - `"<=5"` -> variant `1` (EQUAL_OR_LESS)
 * - `">=5"` -> variant `2` (EQUAL_OR_HIGHER)
 * - `"%5"` -> variant `3` (MULTIPLIER)
 */
export function parseHitCondition(raw: string | undefined): { hitCount: number; variant: RdbgHitCountVariant } | undefined {
	const text = (raw ?? '').trim();
	if (!text) {
		return undefined;
	}
	const match = /^(==|=|<=|>=|%)?\s*(\d+)$/.exec(text);
	if (!match) {
		return undefined;
	}
	const hitCount = Number(match[2]);
	if (!Number.isInteger(hitCount) || hitCount <= 0) {
		return undefined;
	}
	const op = match[1] ?? '';
	let variant: RdbgHitCountVariant = 0;
	if (op === '<=') {
		variant = 1;
	} else if (op === '>=') {
		variant = 2;
	} else if (op === '%') {
		variant = 3;
	}
	return { hitCount, variant };
}

/**
 * Translates a VS Code logpoint template (`"Сумма = {Сумма}, всего {Кол * 2}"`)
 * into a valid 1C BSL string concatenation expression.
 */
export function buildBslLogExpression(logMessage: string): string {
	const parts: string[] = [];
	const re = /\{([^}]+)\}/g;
	let lastIndex = 0;
	let match: RegExpExecArray | null;
	let startsWithExpr = false;

	while ((match = re.exec(logMessage)) !== null) {
		if (match.index > lastIndex) {
			const literal = logMessage.slice(lastIndex, match.index).replaceAll('"', '""');
			parts.push(`"${literal}"`);
		}
		const expr = match[1].trim();
		if (expr) {
			if (parts.length === 0) {
				startsWithExpr = true;
			}
			parts.push(`(${expr})`);
		}
		lastIndex = match.index + match[0].length;
	}
	if (lastIndex < logMessage.length) {
		const literal = logMessage.slice(lastIndex).replaceAll('"', '""');
		parts.push(`"${literal}"`);
	}
	if (parts.length === 0) {
		return '""';
	}
	if (startsWithExpr) {
		parts.unshift('""');
	}
	return parts.join(' + ');
}

/**
 * Parses comma/semicolon/newline-separated RTE filter templates.
 * Prefix `!` marks an exclusion item (`include: false`).
 */
export function parseRteFilterCondition(raw: string | undefined): RdbgRteFilterItem[] {
	if (!raw || !raw.trim()) {
		return [];
	}
	const tokens = raw
		.split(/[\r\n;]+/)
		.map((s) => s.trim())
		.filter(Boolean);
	const items: RdbgRteFilterItem[] = [];
	for (const token of tokens) {
		if (token.startsWith('!') && token.length > 1) {
			items.push({ include: false, str: token.slice(1).trim() });
		} else {
			items.push({ include: true, str: token });
		}
	}
	return items;
}

function moduleKey(mod: RdbgModuleId): string {
	return `${mod.type}|${(mod.extensionName ?? '').toLowerCase()}|${(mod.url ?? '').toLowerCase()}|${mod.objectID.toLowerCase()}|${mod.propertyID.toLowerCase()}`;
}

export class BreakpointCoordinator {
	private readonly files = new Map<string, StoredFileBreakpoints>();
	private readonly moduleKeyToSourcePath = new Map<string, string>();
	private rteFilter: RdbgRteFilter = { stopOnErrors: false, analyzeErrorStr: false, items: [] };
	private configured = false;
	private flushTimer?: NodeJS.Timeout;
	private syncQueue: Promise<void> = Promise.resolve();

	constructor(private readonly options: BreakpointCoordinatorOptions) {}

	/** Switches from startup coalescing mode into live runtime sync mode. */
	markConfigured(): void {
		this.configured = true;
	}

	/** Registers/updates breakpoints for a single `.bsl` file and returns DAP verification results. */
	async setFileBreakpoints(
		sourcePath: string,
		inputs: readonly DapSourceBreakpointInput[]
	): Promise<DapBreakpointResult[]> {
		const normKey = sourcePath.replace(/\\/g, '/').toLowerCase();
		if (inputs.length === 0) {
			const existing = this.files.get(normKey);
			if (existing) {
				this.moduleKeyToSourcePath.delete(moduleKey(existing.moduleID));
				this.files.delete(normKey);
				this.scheduleRuntimeFlush();
			}
			return [];
		}

		const moduleID = this.options.resolver.resolveModuleId(sourcePath);
		if (!moduleID) {
			return inputs.map((bp) => ({
				verified: false,
				line: bp.line,
				message: 'Не удалось сопоставить модуль с объектом метаданных 1С',
			}));
		}

		const caps = this.options.getCapabilities();
		const bpInfos: RdbgBreakpointInfo[] = [];
		const results: DapBreakpointResult[] = [];
		const seenLines = new Set<number>();

		for (const input of inputs) {
			const adjusted = this.options.analyzer.adjustLineInFile(sourcePath, input.line);
			if (adjusted === undefined) {
				results.push({
					verified: false,
					line: input.line,
					message: 'Ниже нет исполняемой строки BSL',
				});
				continue;
			}
			if (seenLines.has(adjusted)) {
				results.push({ verified: true, line: adjusted });
				continue;
			}
			seenLines.add(adjusted);

			const parsedHit = parseHitCondition(input.hitCondition);
			const logMsg = input.logMessage?.trim();
			const cond = input.condition?.trim();

			if (logMsg) {
				const logExpr = buildBslLogExpression(logMsg);
				if (caps.supportsExtendedBreakpoints) {
					bpInfos.push({
						line: adjusted,
						isActive: true,
						breakOnCondition: Boolean(cond),
						condition: cond ?? '',
						breakOnHitCount: Boolean(parsedHit),
						hitCountVariant: parsedHit?.variant ?? 0,
						hitCount: parsedHit?.hitCount ?? 0,
						showOutputMessage: true,
						putDescription: '',
						putExpressionResult: logExpr,
						putStackTrace: false,
						putHitCount: false,
						continueExecution: true,
					});
				} else {
					bpInfos.push({
						line: adjusted,
						isActive: true,
						condition: cond,
					});
				}
			} else {
				bpInfos.push({
					line: adjusted,
					isActive: true,
					...(cond ? { breakOnCondition: true, condition: cond } : { breakOnCondition: false }),
					...(parsedHit
						? {
							breakOnHitCount: true,
							hitCount: parsedHit.hitCount,
							hitCountVariant: parsedHit.variant,
						}
						: {}),
				});
			}
			results.push({ verified: true, line: adjusted });
		}

		this.files.set(normKey, { sourcePath, moduleID, breakpoints: bpInfos });
		this.moduleKeyToSourcePath.set(moduleKey(moduleID), sourcePath);
		this.scheduleRuntimeFlush();
		return results;
	}

	/** Configures runtime exception breakpoints (including `!exclude` templates). */
	async setExceptionBreakpoints(stopOnAll: boolean, rawCondition?: string): Promise<void> {
		const items = parseRteFilterCondition(rawCondition);
		this.rteFilter = {
			stopOnErrors: stopOnAll,
			analyzeErrorStr: items.length > 0,
			items,
		};
		if (this.configured) {
			await this.enqueueSync(() => this.options.pushRteFilter(this.rteFilter));
		}
	}

	/** Builds the full merged `BPWorkspaceInternal` (including CFE-mirrored breakpoints). */
	buildWorkspace(): RdbgModuleBpInfo[] {
		const byModule = new Map<string, RdbgModuleBpInfo>();
		const addBp = (modId: RdbgModuleId, bp: RdbgBreakpointInfo): void => {
			const key = moduleKey(modId);
			let entry = byModule.get(key);
			if (!entry) {
				entry = { id: modId, bpInfo: [] };
				byModule.set(key, entry);
			}
			if (!entry.bpInfo.some((existing) => existing.line === bp.line)) {
				entry.bpInfo.push(bp);
			}
		};

		for (const file of this.files.values()) {
			for (const bp of file.breakpoints) {
				addBp(file.moduleID, bp);
			}
			// Mirror base configuration breakpoints to CFE extension counterparts (O(1) cached stat).
			if (file.moduleID.type === 'ConfigModule' && file.breakpoints.length > 0) {
				const counterparts = this.options.resolver.findExtensionCounterparts(file.sourcePath);
				if (counterparts.length > 0) {
					const baseLines = file.breakpoints.map((b) => b.line);
					for (const extFile of counterparts) {
						const extModId = this.options.resolver.resolveModuleId(extFile);
						if (!extModId) {
							continue;
						}
						const mirroredLines = this.options.analyzer.mapBaseLinesToExtension(
							file.sourcePath,
							extFile,
							baseLines
						);
						for (const mLine of mirroredLines) {
							addBp(extModId, { line: mLine, isActive: true });
						}
					}
				}
			}
		}

		return [...byModule.values()];
	}

	getRteFilter(): RdbgRteFilter {
		return this.rteFilter;
	}

	/** Maps server-corrected breakpoint positions back to local file paths & line numbers. */
	handleCorrectedBreakpoints(
		correctedWorkspace: readonly RdbgModuleBpInfo[]
	): Array<{ sourcePath: string; line: number; verified: boolean }> {
		const changes: Array<{ sourcePath: string; line: number; verified: boolean }> = [];
		for (const mod of correctedWorkspace) {
			const sourcePath = this.moduleKeyToSourcePath.get(moduleKey(mod.id));
			if (!sourcePath) {
				continue;
			}
			for (const bp of mod.bpInfo) {
				changes.push({ sourcePath, line: bp.line, verified: bp.isActive });
			}
		}
		return changes;
	}

	dispose(): void {
		if (this.flushTimer) {
			clearTimeout(this.flushTimer);
			this.flushTimer = undefined;
		}
	}

	private scheduleRuntimeFlush(): void {
		if (!this.configured) {
			return;
		}
		if (this.flushTimer) {
			clearTimeout(this.flushTimer);
		}
		this.flushTimer = setTimeout(() => {
			this.flushTimer = undefined;
			void this.enqueueSync(() => this.options.pushBreakpoints(this.buildWorkspace()));
		}, 10);
	}

	private enqueueSync(task: () => Promise<void>): Promise<void> {
		this.syncQueue = this.syncQueue
			.then(task)
			.catch((err: unknown) => {
				this.options.onLog?.(`Ошибка синхронизации точек останова: ${String(err)}`);
			});
		return this.syncQueue;
	}
}
