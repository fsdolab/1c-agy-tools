/**
 * High-speed DAP evaluation, stack, variable, paging, and mutation engine:
 * - Per-thread `stopEpoch` generation cache (auto-evicts handles on resume -> zero leaks!)
 * - Synchronous fast-path (`calcWaitingTime = 300ms`) + bounded async ping fallback
 * - Micro-batching `evalExpr` (5ms coalesce window, up to 32 expressions per HTTP POST)
 * - Native 8.3.21+ collection paging (`startIndex`/`pageSize`/`collectionSize`)
 * - Inline row pre-caching (`CalculationResultEnumAndColPropertyInfo` -> 1 HTTP per 200-row ValueTable!)
 * - Cross-tier Client ↔ Server call stack merging by `seanceId`
 * - Direct in-memory snapshot fast-path for `DebugSnapshotManager`
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module evaluationEngine
 */

import { randomUUID } from 'node:crypto';
import type { RdbgHttpClient } from '../rdbg/rdbgHttpClient';
import {
	NULL_UUID,
	isServerTargetType,
	type RdbgBaseValueInfo,
	type RdbgCalcPathItem,
	type RdbgCalcResult,
	type RdbgCalcSourceData,
	type RdbgContextPropInfo,
	type RdbgStackItem,
	type RdbgViewInterface,
} from '../rdbg/rdbgTypes';
import type { LazyModuleResolver } from '../metadata/lazyModuleResolver';
import type { TargetRegistry } from '../runtime/targetRegistry';
import { isNamingCollectionType } from './debugNamingCollections';

export interface DapStackFrameDto {
	id: number;
	name: string;
	line: number;
	column: number;
	source?: { name?: string; path?: string };
	presentationHint?: 'normal' | 'label' | 'subtle';
}

export interface DapVariableDto {
	name: string;
	value: string;
	type: string;
	variablesReference: number;
	evaluateName?: string;
	indexedVariables?: number;
	namedVariables?: number;
}

export interface DapScopeDto {
	name: string;
	variablesReference: number;
	expensive: boolean;
}

export interface CachedStopSnapshot {
	readonly threadId: number;
	readonly frames: readonly DapStackFrameDto[];
	readonly variables: readonly DapVariableDto[];
}

interface FrameHandle {
	readonly threadId: number;
	readonly targetId: string;
	readonly stackLevel: number;
	readonly epoch: number;
	readonly isClientOverlay: boolean;
}

interface VarHandle {
	readonly threadId: number;
	readonly targetId: string;
	readonly frameId: number;
	readonly stackLevel: number;
	readonly epoch: number;
	readonly path: readonly RdbgCalcPathItem[];
	readonly viewInterface: RdbgViewInterface;
	readonly isLocalsScope: boolean;
	readonly isCollection: boolean;
	readonly isWritable?: boolean;
	readonly rawName?: string;
	readonly typeName?: string;
	readonly evaluateName?: string;
	readonly collectionSize?: number;
	readonly preloadedChildren?: readonly DapVariableDto[];
	readonly cachedSlice?: ReadonlyMap<string, readonly DapVariableDto[]>;
}

interface PendingAsyncEval {
	readonly threadId: number;
	readonly resolve: (result: RdbgCalcResult) => void;
	readonly reject: (err: Error) => void;
	readonly timer: NodeJS.Timeout;
}

interface BatchedEvalItem {
	readonly threadId: number;
	readonly targetId: string;
	readonly source: RdbgCalcSourceData;
	readonly resolve: (result: RdbgCalcResult) => void;
	readonly reject: (err: Error) => void;
}

export interface EvaluationEngineOptions {
	readonly client: RdbgHttpClient;
	readonly resolver: LazyModuleResolver;
	readonly targets: TargetRegistry;
	readonly wakePing: () => void;
	readonly calcWaitingTimeMs?: number;
	readonly mergeClientServerCallStack?: boolean;
	readonly onLog?: (msg: string) => void;
}

const DEFAULT_CALC_WAIT_MS = 300;
const ASYNC_EVAL_TIMEOUT_MS = 15_000;
const BATCH_WINDOW_MS = 5;
const MAX_BATCH_SIZE = 32;
const TREE_MAX_TEXT_SIZE = 512;

export class EvaluationEngine {
	private nextFrameId = 1;
	private nextVarRef = 1;
	private readonly threadEpochs = new Map<number, number>();
	private readonly rawStacks = new Map<number, RdbgStackItem[]>();
	private readonly clientOverlayStacks = new Map<number, RdbgStackItem[]>();
	private readonly cachedFrames = new Map<number, DapStackFrameDto[]>();
	private readonly frameHandles = new Map<number, FrameHandle>();
	private readonly varHandles = new Map<number, VarHandle>();
	private readonly threadFrameIds = new Map<number, number[]>();
	private readonly threadVarRefs = new Map<number, number[]>();
	private readonly localsCache = new Map<number, readonly DapVariableDto[]>();
	private readonly evalCache = new Map<string, RdbgCalcResult>();
	private readonly pendingAsync = new Map<string, PendingAsyncEval>();
	private readonly batchQueue = new Map<string, BatchedEvalItem[]>();
	private readonly batchTimers = new Map<string, NodeJS.Timeout>();
	private readonly calcWaitingTimeMs: number;
	private readonly mergeClientServerCallStack: boolean;

	constructor(private readonly options: EvaluationEngineOptions) {
		this.calcWaitingTimeMs = Math.max(25, Math.min(5000, options.calcWaitingTimeMs ?? DEFAULT_CALC_WAIT_MS));
		this.mergeClientServerCallStack = options.mergeClientServerCallStack !== false;
	}

	/** Bumps `stopEpoch` for `threadId` and frees all old handles, caches, and pending evals. */
	invalidateThread(threadId: number): void {
		const nextEpoch = (this.threadEpochs.get(threadId) ?? 0) + 1;
		this.threadEpochs.set(threadId, nextEpoch);
		this.rawStacks.delete(threadId);
		this.clientOverlayStacks.delete(threadId);
		this.cachedFrames.delete(threadId);

		const oldFrames = this.threadFrameIds.get(threadId);
		if (oldFrames) {
			for (const fid of oldFrames) {
				this.frameHandles.delete(fid);
				this.localsCache.delete(fid);
			}
			this.threadFrameIds.delete(threadId);
		}
		const oldVars = this.threadVarRefs.get(threadId);
		if (oldVars) {
			for (const ref of oldVars) {
				this.varHandles.delete(ref);
			}
			this.threadVarRefs.delete(threadId);
		}

		const cachePrefix = `${threadId}|`;
		for (const key of this.evalCache.keys()) {
			if (key.startsWith(cachePrefix)) {
				this.evalCache.delete(key);
			}
		}

		for (const [resId, pending] of this.pendingAsync.entries()) {
			if (pending.threadId === threadId) {
				clearTimeout(pending.timer);
				this.pendingAsync.delete(resId);
				pending.reject(new Error('Выполнение потока возобновлено'));
			}
		}
	}

	/** Stores raw wire stack (bottom-to-top) reversed into DAP top-to-bottom order. */
	setCallStack(threadId: number, wireStack: readonly RdbgStackItem[]): void {
		const reversed = [...wireStack].reverse();
		this.rawStacks.set(threadId, reversed);
		this.cachedFrames.delete(threadId);
	}

	/** Resolves an async `exprEvaluated` result delivered by `pingDebugUIParams`. */
	resolveAsyncEvaluation(result: RdbgCalcResult): void {
		if (!result.expressionResultID) {
			return;
		}
		const pending = this.pendingAsync.get(result.expressionResultID);
		if (!pending) {
			return;
		}
		clearTimeout(pending.timer);
		this.pendingAsync.delete(result.expressionResultID);
		pending.resolve(result);
	}

	async getStackTrace(
		threadId: number,
		startFrame = 0,
		levels = 0
	): Promise<{ stackFrames: DapStackFrameDto[]; totalFrames: number }> {
		let frames = this.cachedFrames.get(threadId);
		if (!frames) {
			frames = await this.buildFramesForThread(threadId);
			this.cachedFrames.set(threadId, frames);
		}
		const start = Math.max(0, startFrame);
		const end = levels > 0 ? start + levels : frames.length;
		return {
			stackFrames: frames.slice(start, end),
			totalFrames: frames.length,
		};
	}

	getScopes(frameId: number): DapScopeDto[] {
		const frame = this.frameHandles.get(frameId);
		if (!frame) {
			return [];
		}
		const ref = this.allocVarHandle({
			threadId: frame.threadId,
			targetId: frame.targetId,
			frameId,
			stackLevel: frame.stackLevel,
			epoch: frame.epoch,
			path: [],
			viewInterface: 'context',
			isLocalsScope: true,
			isCollection: false,
		});
		return [{ name: 'Локальные', variablesReference: ref, expensive: false }];
	}

	async getVariables(
		variablesReference: number,
		start?: number,
		count?: number
	): Promise<DapVariableDto[]> {
		const handle = this.varHandles.get(variablesReference);
		if (!handle) {
			return [];
		}
		if (this.options.targets.isResumed(handle.threadId)) {
			return [];
		}
		if (this.threadEpochs.get(handle.threadId) !== handle.epoch) {
			return [];
		}

		// Fast-path: pre-populated inline properties (0 HTTP for ValueTable rows & Map pairs!).
		if (handle.preloadedChildren) {
			const s = start ?? 0;
			const e = count !== undefined && count > 0 ? s + count : handle.preloadedChildren.length;
			return handle.preloadedChildren.slice(s, e);
		}

		if (handle.isLocalsScope) {
			const cached = this.localsCache.get(handle.frameId);
			if (cached) {
				const s = start ?? 0;
				const e = count !== undefined && count > 0 ? s + count : cached.length;
				return cached.slice(s, e);
			}
			const locals = await this.fetchLocalVariables(handle);
			if (this.threadEpochs.get(handle.threadId) === handle.epoch) {
				this.localsCache.set(handle.frameId, locals);
			}
			const s = start ?? 0;
			const e = count !== undefined && count > 0 ? s + count : locals.length;
			return locals.slice(s, e);
		}

		const caps = this.options.client.apiCapabilities;
		const usePaging = caps.supportsCollectionPaging && handle.isCollection && start !== undefined && count !== undefined;
		const source: RdbgCalcSourceData = {
			expressionID: randomUUID(),
			expressionResultID: randomUUID(),
			stackLevel: handle.stackLevel,
			path: handle.path,
			interfaces: [handle.viewInterface],
			maxTextSize: TREE_MAX_TEXT_SIZE,
			stopOnFirstEOL: false,
			...(usePaging ? { startIndex: Math.max(0, start), pageSize: Math.max(1, count) } : {}),
		};

		const result = await this.evalCached(handle.threadId, handle.targetId, source, true);
		const vars = this.convertCalcResultToVariables(handle, result);

		if (!usePaging && start !== undefined && count !== undefined && count > 0) {
			return vars.slice(start, start + count);
		}
		return vars;
	}

	async evaluate(
		expression: string,
		frameId: number | undefined,
		context?: string
	): Promise<{
		result: string;
		type: string;
		variablesReference: number;
		indexedVariables?: number;
	}> {
		const trimmed = expression.trim();
		if (!trimmed) {
			return { result: '', type: '', variablesReference: 0 };
		}
		const frame = frameId !== undefined ? this.frameHandles.get(frameId) : undefined;
		if (!frame) {
			throw new Error('Нет активного кадра стека для вычисления выражения');
		}
		if (this.options.targets.isResumed(frame.threadId)) {
			throw new Error('Поток не приостановлен');
		}

		const isFullText = context === 'clipboard';
		const source: RdbgCalcSourceData = {
			expressionID: randomUUID(),
			expressionResultID: randomUUID(),
			stackLevel: frame.stackLevel,
			path: [{ itemType: 'expression', expression: trimmed }],
			interfaces: ['context', 'collection', 'enum'],
			maxTextSize: isFullText ? 0 : TREE_MAX_TEXT_SIZE,
			stopOnFirstEOL: false,
		};

		const calcResult = await this.evalCached(frame.threadId, frame.targetId, source, context !== 'repl');
		if (calcResult.errorOccurred) {
			throw new Error(calcResult.exceptionStr || 'Ошибка вычисления выражения');
		}
		const info = calcResult.resultValueInfo;
		const displayValue = isFullText
			? info?.valueString ?? info?.presentation ?? ''
			: info?.presentation ?? info?.valueString ?? '';
		const typeName = info?.typeName ?? '';
		const viewInterface = info ? this.chooseViewInterface(info) : undefined;
		let varRef = 0;
		let indexedVariables: number | undefined;

		if (info && viewInterface) {
			const preloaded = this.extractInlineChildren(frame, info, source.path, viewInterface, calcResult, trimmed);
			varRef = this.allocVarHandle({
				threadId: frame.threadId,
				targetId: frame.targetId,
				frameId: frameId!,
				stackLevel: frame.stackLevel,
				epoch: frame.epoch,
				path: source.path,
				viewInterface,
				isLocalsScope: false,
				isCollection: viewInterface === 'collection' || viewInterface === 'enum',
				evaluateName: trimmed,
				collectionSize: info.collectionSize,
				...(preloaded ? { preloadedChildren: preloaded } : {}),
			});
			if (
				viewInterface === 'collection' &&
				this.options.client.apiCapabilities.supportsCollectionPaging &&
				typeof info.collectionSize === 'number'
			) {
				indexedVariables = info.collectionSize;
			}
		}

		return {
			result: displayValue,
			type: typeName,
			variablesReference: varRef,
			...(indexedVariables !== undefined ? { indexedVariables } : {}),
		};
	}

	async setVariable(
		variablesReference: number,
		name: string,
		valueExpression: string
	): Promise<{ value: string; type: string; variablesReference: number }> {
		const handle = this.varHandles.get(variablesReference);
		if (!handle) {
			throw new Error('Ссылка на переменную устарела');
		}
		if (this.options.targets.isResumed(handle.threadId)) {
			throw new Error('Поток не приостановлен');
		}

		// Use clean variable name without trailing ` (Type)` suffix when available.
		const cleanName = name.trim();
		const targetPath: RdbgCalcPathItem[] = handle.isLocalsScope
			? [{ itemType: 'expression', expression: cleanName }]
			: [...handle.path, { itemType: 'property', property: cleanName }];

		const modifySource: RdbgCalcSourceData = {
			expressionID: randomUUID(),
			expressionResultID: randomUUID(),
			stackLevel: handle.stackLevel,
			path: targetPath,
			interfaces: ['none'],
			maxTextSize: TREE_MAX_TEXT_SIZE,
			stopOnFirstEOL: false,
		};

		const modRes = await this.options.client.modifyValue(handle.targetId, modifySource, valueExpression, 10_000);
		if (!modRes.processed) {
			throw new Error(modRes.errorDescr || 'Не удалось изменить значение переменной');
		}

		// Invalidate cached locals/evals for this thread so next read gets fresh values.
		this.localsCache.delete(handle.frameId);
		const prefix = `${handle.threadId}|`;
		for (const key of this.evalCache.keys()) {
			if (key.startsWith(prefix)) {
				this.evalCache.delete(key);
			}
		}

		const updated = modRes.newValueState;
		if (updated) {
			return {
				value: updated.presentation,
				type: updated.typeName,
				variablesReference: 0,
			};
		}
		return {
			value: valueExpression,
			type: '',
			variablesReference: 0,
		};
	}

	/**
	 * Direct in-memory snapshot capture for `DebugSnapshotManager`:
	 * reuses the exact same cached stack frames and top-frame locals (0 duplicate HTTP calls!).
	 */
	async captureCachedSnapshot(threadId: number, maxFrames = 50, maxVariables = 100): Promise<CachedStopSnapshot> {
		const stack = await this.getStackTrace(threadId, 0, maxFrames);
		let variables: readonly DapVariableDto[] = [];
		const topFrame = stack.stackFrames[0];
		if (topFrame) {
			const scopes = this.getScopes(topFrame.id);
			const topScope = scopes[0];
			if (topScope) {
				variables = await this.getVariables(topScope.variablesReference, 0, maxVariables);
			}
		}
		return {
			threadId,
			frames: stack.stackFrames,
			variables: variables.slice(0, maxVariables),
		};
	}

	dispose(): void {
		for (const timer of this.batchTimers.values()) {
			clearTimeout(timer);
		}
		this.batchTimers.clear();
		for (const queue of this.batchQueue.values()) {
			for (const item of queue) {
				item.reject(new Error('Сессия отладки завершена'));
			}
		}
		this.batchQueue.clear();
		for (const pending of this.pendingAsync.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Error('Сессия отладки завершена'));
		}
		this.pendingAsync.clear();
		this.frameHandles.clear();
		this.varHandles.clear();
		this.localsCache.clear();
		this.evalCache.clear();
	}

	private async buildFramesForThread(threadId: number): Promise<DapStackFrameDto[]> {
		const thread = this.options.targets.getByThreadId(threadId);
		if (!thread) {
			return [];
		}
		const epoch = this.threadEpochs.get(threadId) ?? 0;
		const serverWire = this.rawStacks.get(threadId) ?? [];
		const frames: DapStackFrameDto[] = [];

		for (let i = 0; i < serverWire.length; i += 1) {
			const item = serverWire[i];
			const frameId = this.allocFrameHandle({
				threadId,
				targetId: thread.target.id,
				stackLevel: i,
				epoch,
				isClientOverlay: false,
			});
			frames.push(await this.mapStackItemToDap(frameId, item, false));
		}

		// Cross-tier Client → Server call stack merge (per `seanceId`).
		if (this.mergeClientServerCallStack && isServerTargetType(thread.target.targetType)) {
			const pairedClient = this.options.targets.findPairedClientTarget(thread.target.id);
			if (pairedClient) {
				let clientWire = this.clientOverlayStacks.get(threadId);
				if (!clientWire) {
					try {
						const rawClient = await this.options.client.getCallStack(pairedClient.id, 600);
						clientWire = [...rawClient].reverse();
						this.clientOverlayStacks.set(threadId, clientWire);
					} catch {
						clientWire = [];
					}
				}
				for (let i = 0; i < clientWire.length; i += 1) {
					const item = clientWire[i];
					const frameId = this.allocFrameHandle({
						threadId,
						targetId: pairedClient.id,
						stackLevel: i,
						epoch,
						isClientOverlay: true,
					});
					frames.push(await this.mapStackItemToDap(frameId, item, true));
				}
			}
		}

		return frames;
	}

	private async mapStackItemToDap(
		frameId: number,
		item: RdbgStackItem,
		isClientOverlay: boolean
	): Promise<DapStackFrameDto> {
		const resolvedPath = await this.options.resolver.resolveSourcePathAsync(item.moduleID, item.presentation);
		const name = item.presentation || 'Кадр стека';
		return {
			id: frameId,
			name: isClientOverlay ? `[Клиент] ${name}` : name,
			line: Math.max(1, item.lineNo),
			column: 1,
			...(resolvedPath ? { source: { name: shortFileName(resolvedPath), path: resolvedPath } } : {}),
			...(isClientOverlay ? { presentationHint: 'subtle' } : {}),
		};
	}

	private async fetchLocalVariables(handle: VarHandle): Promise<DapVariableDto[]> {
		const source: RdbgCalcSourceData = {
			expressionID: NULL_UUID,
			expressionResultID: randomUUID(),
			stackLevel: handle.stackLevel,
			path: [],
			interfaces: ['context'],
			maxTextSize: TREE_MAX_TEXT_SIZE,
			stopOnFirstEOL: false,
		};

		let result = await this.options.client.evalLocalVariables(
			handle.targetId,
			source,
			this.calcWaitingTimeMs
		);
		if (!result) {
			result = await this.waitForAsyncEval(handle.threadId, source.expressionResultID);
		}
		if (result.errorOccurred || result.contextProperties.length === 0) {
			return [];
		}
		return result.contextProperties.map((prop) => this.contextPropToDapVar(handle, prop));
	}

	private evalCached(
		threadId: number,
		targetId: string,
		source: RdbgCalcSourceData,
		allowCache: boolean
	): Promise<RdbgCalcResult> {
		const key = `${threadId}|${source.stackLevel}|${JSON.stringify(source.path)}|${source.interfaces.join(',')}|${source.maxTextSize ?? 0}|${source.startIndex ?? ''}|${source.pageSize ?? ''}`;
		if (allowCache) {
			const hit = this.evalCache.get(key);
			if (hit) {
				return Promise.resolve(hit);
			}
		}
		return this.enqueueBatchedEval(threadId, targetId, source).then((res) => {
			if (allowCache && !res.errorOccurred) {
				this.evalCache.set(key, res);
			}
			return res;
		});
	}

	private enqueueBatchedEval(
		threadId: number,
		targetId: string,
		source: RdbgCalcSourceData
	): Promise<RdbgCalcResult> {
		return new Promise<RdbgCalcResult>((resolve, reject) => {
			const batchKey = `${threadId}|${targetId}`;
			let queue = this.batchQueue.get(batchKey);
			if (!queue) {
				queue = [];
				this.batchQueue.set(batchKey, queue);
			}
			queue.push({ threadId, targetId, source, resolve, reject });

			if (queue.length >= MAX_BATCH_SIZE) {
				this.flushBatch(batchKey);
				return;
			}
			if (!this.batchTimers.has(batchKey)) {
				const timer = setTimeout(() => this.flushBatch(batchKey), BATCH_WINDOW_MS);
				this.batchTimers.set(batchKey, timer);
			}
		});
	}

	private flushBatch(batchKey: string): void {
		const timer = this.batchTimers.get(batchKey);
		if (timer) {
			clearTimeout(timer);
			this.batchTimers.delete(batchKey);
		}
		const items = this.batchQueue.get(batchKey);
		if (!items || items.length === 0) {
			return;
		}
		this.batchQueue.delete(batchKey);

		const targetId = items[0].targetId;
		const sources = items.map((i) => i.source);
		void this.options.client
			.evalExprBatch(targetId, sources, this.calcWaitingTimeMs)
			.then((results) => {
				const byResId = new Map<string, RdbgCalcResult>();
				for (const res of results) {
					if (res.expressionResultID) {
						byResId.set(res.expressionResultID, res);
					}
				}
				for (let i = 0; i < items.length; i += 1) {
					const item = items[i];
					const matched = byResId.get(item.source.expressionResultID) ?? (results.length === items.length ? results[i] : undefined);
					if (matched) {
						item.resolve(matched);
					} else {
						this.waitForAsyncEval(item.threadId, item.source.expressionResultID).then(item.resolve, item.reject);
					}
				}
			})
			.catch((err: unknown) => {
				const error = err instanceof Error ? err : new Error(String(err));
				for (const item of items) {
					item.reject(error);
				}
			});
	}

	private waitForAsyncEval(threadId: number, expressionResultID: string): Promise<RdbgCalcResult> {
		this.options.wakePing();
		return new Promise<RdbgCalcResult>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingAsync.delete(expressionResultID);
				reject(new Error(`Таймаут вычисления выражения (${ASYNC_EVAL_TIMEOUT_MS} мс)`));
			}, ASYNC_EVAL_TIMEOUT_MS);
			this.pendingAsync.set(expressionResultID, { threadId, resolve, reject, timer });
		});
	}

	private chooseViewInterface(info: RdbgBaseValueInfo): RdbgViewInterface | undefined {
		if (!info.isExpandable) {
			return undefined;
		}
		if (info.isContext && isNamingCollectionType(info.typeName)) {
			return 'context';
		}
		if (info.isIndexedCollection) {
			return 'collection';
		}
		if (info.isEnum) {
			return 'enum';
		}
		if (info.isContext) {
			return 'context';
		}
		return undefined;
	}

	private extractInlineChildren(
		frame: FrameHandle,
		info: RdbgBaseValueInfo,
		parentPath: readonly RdbgCalcPathItem[],
		viewInterface: RdbgViewInterface,
		calcResult: RdbgCalcResult,
		evaluateName?: string
	): DapVariableDto[] | undefined {
		const dummyHandle: VarHandle = {
			threadId: frame.threadId,
			targetId: frame.targetId,
			frameId: 0,
			stackLevel: frame.stackLevel,
			epoch: frame.epoch,
			path: parentPath,
			viewInterface,
			isLocalsScope: false,
			isCollection: viewInterface === 'collection' || viewInterface === 'enum',
			evaluateName,
			collectionSize: info.collectionSize,
		};
		if (viewInterface === 'context' && calcResult.contextProperties.length > 0) {
			return calcResult.contextProperties.map((p) => this.contextPropToDapVar(dummyHandle, p));
		}
		if (viewInterface === 'collection' && calcResult.collectionItems.length > 0) {
			const total = info.collectionSize;
			if (total === undefined || calcResult.collectionItems.length >= total) {
				return this.convertCollectionItems(dummyHandle, calcResult.collectionItems);
			}
		}
		if (viewInterface === 'enum' && calcResult.enumItems.length > 0) {
			return this.convertCollectionItems(dummyHandle, calcResult.enumItems);
		}
		return undefined;
	}

	private convertCalcResultToVariables(handle: VarHandle, result: RdbgCalcResult): DapVariableDto[] {
		if (result.errorOccurred) {
			return [{ name: '<ошибка>', value: result.exceptionStr || 'Ошибка получения значений', type: '', variablesReference: 0 }];
		}
		if (handle.viewInterface === 'collection' && result.collectionItems.length > 0) {
			return this.convertCollectionItems(handle, result.collectionItems);
		}
		if (handle.viewInterface === 'enum' && result.enumItems.length > 0) {
			return this.convertCollectionItems(handle, result.enumItems);
		}
		if (result.contextProperties.length > 0) {
			return result.contextProperties.map((p) => this.contextPropToDapVar(handle, p));
		}
		if (result.collectionItems.length > 0) {
			return this.convertCollectionItems(handle, result.collectionItems);
		}
		if (result.enumItems.length > 0) {
			return this.convertCollectionItems(handle, result.enumItems);
		}
		return [];
	}

	private convertCollectionItems(
		parent: VarHandle,
		items: readonly {
			readonly index: number;
			readonly valueInfo: RdbgBaseValueInfo;
			readonly contextProperties?: readonly RdbgContextPropInfo[];
		}[]
	): DapVariableDto[] {
		const caps = this.options.client.apiCapabilities;
		return items.map((item) => {
			const childPath: RdbgCalcPathItem[] = [...parent.path, { itemType: 'index', index: item.index }];
			const childView = this.chooseViewInterface(item.valueInfo);
			const inlineProps = item.contextProperties;
			let varRef = 0;

			// If 1C sent inline row properties (ValueTableRow / Map Key-Value pair),
			// pre-populate the child handle immediately -> 0 HTTP requests on row expand!
			if (inlineProps && inlineProps.length > 0) {
				const rowHandleBase: VarHandle = {
					threadId: parent.threadId,
					targetId: parent.targetId,
					frameId: parent.frameId,
					stackLevel: parent.stackLevel,
					epoch: parent.epoch,
					path: childPath,
					viewInterface: 'context',
					isLocalsScope: false,
					isCollection: false,
					evaluateName: parent.evaluateName ? `${parent.evaluateName}[${item.index}]` : undefined,
				};
				const preloaded = inlineProps.map((prop) => this.contextPropToDapVar(rowHandleBase, prop));
				varRef = this.allocVarHandle({ ...rowHandleBase, preloadedChildren: preloaded });
			} else if (childView) {
				varRef = this.allocVarHandle({
					threadId: parent.threadId,
					targetId: parent.targetId,
					frameId: parent.frameId,
					stackLevel: parent.stackLevel,
					epoch: parent.epoch,
					path: childPath,
					viewInterface: childView,
					isLocalsScope: false,
					isCollection: childView === 'collection' || childView === 'enum',
					collectionSize: item.valueInfo.collectionSize,
					evaluateName: parent.evaluateName ? `${parent.evaluateName}[${item.index}]` : undefined,
				});
			}

			const indexedVariables =
				childView === 'collection' && caps.supportsCollectionPaging && typeof item.valueInfo.collectionSize === 'number'
					? item.valueInfo.collectionSize
					: undefined;
			return {
				name: `[${item.index}]`,
				value: item.valueInfo.errorStr || item.valueInfo.presentation,
				type: item.valueInfo.typeName,
				variablesReference: varRef,
				...(parent.evaluateName ? { evaluateName: `${parent.evaluateName}[${item.index}]` } : {}),
				...(indexedVariables !== undefined ? { indexedVariables } : {}),
			};
		});
	}

	private contextPropToDapVar(parent: VarHandle, prop: RdbgContextPropInfo): DapVariableDto {
		const caps = this.options.client.apiCapabilities;
		const childPath: RdbgCalcPathItem[] = parent.isLocalsScope
			? [{ itemType: 'expression', expression: prop.name }]
			: [...parent.path, { itemType: 'property', property: prop.name }];
		const evalName = parent.isLocalsScope
			? prop.name
			: parent.evaluateName
				? `${parent.evaluateName}.${prop.name}`
				: undefined;
		const childView = this.chooseViewInterface(prop.valueInfo);
		let varRef = 0;
		if (childView) {
			varRef = this.allocVarHandle({
				threadId: parent.threadId,
				targetId: parent.targetId,
				frameId: parent.frameId,
				stackLevel: parent.stackLevel,
				epoch: parent.epoch,
				path: childPath,
				viewInterface: childView,
				isLocalsScope: false,
				isCollection: childView === 'collection' || childView === 'enum',
				isWritable: prop.isWritable,
				rawName: prop.name,
				typeName: prop.valueInfo.typeName,
				evaluateName: evalName,
				collectionSize: prop.valueInfo.collectionSize,
			});
		}
		const indexedVariables =
			childView === 'collection' && caps.supportsCollectionPaging && typeof prop.valueInfo.collectionSize === 'number'
				? prop.valueInfo.collectionSize
				: undefined;
		return {
			name: prop.name,
			value: prop.errorStr || prop.valueInfo.errorStr || prop.valueInfo.presentation,
			type: prop.valueInfo.typeName,
			variablesReference: varRef,
			...(evalName ? { evaluateName: evalName } : {}),
			...(indexedVariables !== undefined ? { indexedVariables } : {}),
		};
	}

	private allocFrameHandle(handle: FrameHandle): number {
		const id = this.nextFrameId;
		this.nextFrameId += 1;
		this.frameHandles.set(id, handle);
		let list = this.threadFrameIds.get(handle.threadId);
		if (!list) {
			list = [];
			this.threadFrameIds.set(handle.threadId, list);
		}
		list.push(id);
		return id;
	}

	private allocVarHandle(handle: VarHandle): number {
		const ref = this.nextVarRef;
		this.nextVarRef += 1;
		this.varHandles.set(ref, handle);
		let list = this.threadVarRefs.get(handle.threadId);
		if (!list) {
			list = [];
			this.threadVarRefs.set(handle.threadId, list);
		}
		list.push(ref);
		return ref;
	}
}

function shortFileName(fullPath: string): string {
	const idx = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
	return idx >= 0 ? fullPath.slice(idx + 1) : fullPath;
}
