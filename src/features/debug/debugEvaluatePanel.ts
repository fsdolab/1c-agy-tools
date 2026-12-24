/**
 * Интерактивная Webview-панель инспектора значений и вычисления выражений BSL:
 * «1С: Рассчитать значение» (`Ctrl+Alt+E`) и расширенный просмотр переменных отладки.
 *
 * Поддерживает выбор кадра стека активной DAP-сессии, историю последних 20 выражений,
 * табличный и текстовый просмотр коллекций 1С (`ТаблицаЗначений`, `ДеревоЗначений`,
 * `Структура`, `Соответствие`, `Массив`, `СписокЗначений`, `МенеджерВременныхТаблиц`),
 * пагинацию по 200 строк, ленивое проваливание с хлебными крошками и экспорт в CSV/JSON/Markdown.
 *
 * @module debugEvaluatePanel
 */

import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { logger } from '../../shared/runtime/structuredLogger';
import { agyUiCssUri, agyUiThemeHtmlAttrs, onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { projectMemento } from '../../shared/workspace/activeProjectState';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import { DEBUG_TYPE } from './debugConstants';
import {
	buildIndexedTable,
	buildKeyValueTable,
	buildValueTableFromRows,
	classifyOnecValueKind,
	exportInspectedTableToCsv,
	exportInspectedTableToJson,
	exportInspectedTableToMarkdown,
	extractIdentifierAtPosition,
	type DapKeyValueChild,
	type DapTableRowInput,
	type DapVariableLike,
	type InspectedCollectionKind,
	type InspectedTableModel,
} from './debugValueInspector';

const log = logger.scope('dap');

const HISTORY_STATE_KEY = '1c-agy-tools.debug.evaluateHistory';
const MAX_HISTORY_ITEMS = 20;
const PAGE_SIZE = 200;
const CHILD_FETCH_CONCURRENCY = 8;

interface StackFrameOption {
	id: number;
	threadId: number;
	label: string;
}

interface BreadcrumbEntry {
	label: string;
	expression: string;
	variablesReference?: number;
	kind: InspectedCollectionKind;
	type: string;
	summary: string;
	fullText: string;
	indexedVariables?: number;
	loadedCount: number;
	rawChildren: DapVariableLike[];
	rawTableRows: DapTableRowInput[];
	rawMapChildren: DapKeyValueChild[];
	model: InspectedTableModel;
}

interface EvaluatePanelStatePayload {
	hasSession: boolean;
	sessionName: string;
	expression: string;
	frames: StackFrameOption[];
	selectedFrameId?: number;
	history: string[];
	breadcrumbs: Array<{ label: string; expression: string }>;
	model?: InspectedTableModel;
	fullText: string;
	defaultViewMode: 'table' | 'text';
	canLoadMore: boolean;
	loading: boolean;
	error?: string;
}

interface WebviewIncomingMessage {
	type?: string;
	expression?: string;
	frameId?: number;
	rowIndex?: number;
	breadcrumbIndex?: number;
	viewMode?: 'table' | 'text';
}

interface DapThread {
	id: number;
	name?: string;
}

interface DapStackFrame {
	id: number;
	name?: string;
	line?: number;
	source?: { name?: string; path?: string };
}

interface DapEvaluateResponse {
	result?: string;
	type?: string;
	variablesReference?: number;
	indexedVariables?: number;
	namedVariables?: number;
}

interface DapVariablesResponse {
	variables?: DapVariableLike[];
}

let activePanel: vscode.WebviewPanel | undefined;
let activeController: DebugEvaluateController | undefined;

function activeOnecSession(): vscode.DebugSession | undefined {
	const session = vscode.debug.activeDebugSession;
	return session && session.type === DEBUG_TYPE ? session : undefined;
}

function getActiveStackIds(): { threadId?: number; frameId?: number } {
	const item = (vscode.debug as { activeStackItem?: { threadId?: number; frameId?: number } }).activeStackItem;
	return {
		threadId: typeof item?.threadId === 'number' ? item.threadId : undefined,
		frameId: typeof item?.frameId === 'number' ? item.frameId : undefined,
	};
}

async function mapWithConcurrency<T, R>(
	items: readonly T[],
	concurrency: number,
	mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const workersCount = Math.min(Math.max(1, concurrency), items.length);

	async function worker(): Promise<void> {
		while (nextIndex < items.length) {
			const idx = nextIndex;
			nextIndex += 1;
			results[idx] = await mapper(items[idx], idx);
		}
	}

	const workers: Array<Promise<void>> = [];
	for (let i = 0; i < workersCount; i += 1) {
		workers.push(worker());
	}
	await Promise.all(workers);
	return results;
}

async function fetchDapVariables(
	session: vscode.DebugSession,
	variablesReference: number,
	options: { filter?: 'indexed' | 'named'; start?: number; count?: number } = {}
): Promise<DapVariableLike[]> {
	if (variablesReference <= 0) {
		return [];
	}
	const args: Record<string, unknown> = { variablesReference };
	if (options.filter) {
		args.filter = options.filter;
	}
	if (typeof options.start === 'number') {
		args.start = options.start;
	}
	if (typeof options.count === 'number') {
		args.count = options.count;
	}
	const res = (await session.customRequest('variables', args)) as DapVariablesResponse | undefined;
	return Array.isArray(res?.variables) ? res.variables : [];
}

async function fetchCollectionSlice(
	session: vscode.DebugSession,
	variablesReference: number,
	preferIndexed: boolean,
	start: number,
	count: number
): Promise<DapVariableLike[]> {
	if (preferIndexed) {
		try {
			const indexed = await fetchDapVariables(session, variablesReference, {
				filter: 'indexed',
				start,
				count,
			});
			if (indexed.length > 0) {
				return indexed;
			}
		} catch {
			// Некоторые DAP-адаптеры не поддерживают filter='indexed' — откатываемся на полный запрос.
		}
	}
	const all = await fetchDapVariables(session, variablesReference, { start, count });
	if (preferIndexed) {
		const onlyIndexed = all.filter((v) => /^\[\d+\]$/.test(v.name.trim()) || /^\d+$/.test(v.name.trim()));
		if (onlyIndexed.length > 0) {
			return onlyIndexed;
		}
	}
	return all;
}

async function fetchStackFrames(session: vscode.DebugSession): Promise<{
	frames: StackFrameOption[];
	selectedFrameId?: number;
}> {
	const activeIds = getActiveStackIds();
	const frames: StackFrameOption[] = [];

	try {
		const threadsRes = (await session.customRequest('threads')) as { threads?: DapThread[] } | undefined;
		const threads = Array.isArray(threadsRes?.threads) ? threadsRes.threads : [];
		const orderedThreads =
			activeIds.threadId !== undefined
				? [
						...threads.filter((t) => t.id === activeIds.threadId),
						...threads.filter((t) => t.id !== activeIds.threadId),
					]
				: threads;

		const targetThread = orderedThreads[0];
		if (targetThread) {
			const stackRes = (await session.customRequest('stackTrace', {
				threadId: targetThread.id,
				startFrame: 0,
				levels: 50,
			})) as { stackFrames?: DapStackFrame[] } | undefined;
			const rawFrames = Array.isArray(stackRes?.stackFrames) ? stackRes.stackFrames : [];
			for (const frame of rawFrames) {
				const sourceName = frame.source?.name || (frame.source?.path ? frame.source.path.split(/[\\/]/).pop() : '');
				const loc = sourceName ? `${sourceName}${typeof frame.line === 'number' ? `:${frame.line}` : ''}` : '';
				const label = loc ? `${frame.name ?? 'Кадр'} (${loc})` : (frame.name ?? `Кадр #${frame.id}`);
				frames.push({
					id: frame.id,
					threadId: targetThread.id,
					label,
				});
			}
		}
	} catch {
		// Сессия может быть не остановлена — оставляем список кадров пустым.
	}

	const selectedFrameId =
		activeIds.frameId !== undefined && frames.some((f) => f.id === activeIds.frameId)
			? activeIds.frameId
			: frames[0]?.id;

	return { frames, selectedFrameId };
}

class DebugEvaluateController implements vscode.Disposable {
	private readonly disposables: vscode.Disposable[] = [];
	private breadcrumbs: BreadcrumbEntry[] = [];
	private frames: StackFrameOption[] = [];
	private selectedFrameId: number | undefined;
	private currentExpression = '';
	private loading = false;
	private lastError: string | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly panel: vscode.WebviewPanel
	) {
		this.disposables.push(
			panel.webview.onDidReceiveMessage((msg: WebviewIncomingMessage) => {
				void this.handleMessage(msg);
			}),
			vscode.debug.onDidChangeActiveDebugSession(() => {
				void this.refreshFramesAndPush();
			}),
			vscode.debug.onDidReceiveDebugSessionCustomEvent((ev) => {
				if (ev.session.type === DEBUG_TYPE && ev.event === 'stopped') {
					void this.refreshFramesAndPush();
				}
			}),
			onDidChangeAnyTheme((uiTheme) => {
				void this.panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
			})
		);
	}

	dispose(): void {
		while (this.disposables.length > 0) {
			this.disposables.pop()?.dispose();
		}
	}

	private stateMemento(): vscode.Memento {
		return projectMemento(currentRoot(), this.context.workspaceState);
	}

	private getHistory(): string[] {
		const raw = this.stateMemento().get<unknown>(HISTORY_STATE_KEY);
		if (!Array.isArray(raw)) {
			return [];
		}
		return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
	}

	private async pushHistory(expression: string): Promise<void> {
		const trimmed = expression.trim();
		if (!trimmed) {
			return;
		}
		const prev = this.getHistory();
		const next = [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, MAX_HISTORY_ITEMS);
		await this.stateMemento().update(HISTORY_STATE_KEY, next);
	}

	async refreshFramesAndPush(): Promise<void> {
		const session = activeOnecSession();
		if (session) {
			const res = await fetchStackFrames(session);
			this.frames = res.frames;
			if (this.selectedFrameId === undefined || !this.frames.some((f) => f.id === this.selectedFrameId)) {
				this.selectedFrameId = res.selectedFrameId;
			}
		} else {
			this.frames = [];
			this.selectedFrameId = undefined;
		}
		this.postState();
	}

	private postState(): void {
		const session = activeOnecSession();
		const current = this.breadcrumbs.at(-1);
		const canLoadMore = Boolean(
			current &&
				current.model.truncated &&
				current.variablesReference !== undefined &&
				current.variablesReference > 0
		);

		const payload: EvaluatePanelStatePayload = {
			hasSession: Boolean(session),
			sessionName: session ? session.name : '',
			expression: this.currentExpression,
			frames: this.frames,
			selectedFrameId: this.selectedFrameId,
			history: this.getHistory(),
			breadcrumbs: this.breadcrumbs.map((b) => ({ label: b.label, expression: b.expression })),
			model: current?.model,
			fullText: current?.fullText ?? '',
			defaultViewMode: current && current.kind === 'Scalar' ? 'text' : 'table',
			canLoadMore,
			loading: this.loading,
			error: this.lastError,
		};
		void this.panel.webview.postMessage({ type: 'state', payload });
	}

	private async ensureFrames(session: vscode.DebugSession): Promise<void> {
		if (this.frames.length > 0 && this.selectedFrameId !== undefined) {
			return;
		}
		const res = await fetchStackFrames(session);
		this.frames = res.frames;
		this.selectedFrameId = res.selectedFrameId;
	}

	async evaluateExpression(expression: string, frameIdOverride?: number): Promise<void> {
		const trimmed = expression.trim();
		this.currentExpression = trimmed;
		this.lastError = undefined;
		if (!trimmed) {
			this.postState();
			return;
		}

		const session = activeOnecSession();
		if (!session) {
			this.lastError = 'Нет активной сессии отладки 1С.';
			this.postState();
			return;
		}

		this.loading = true;
		this.postState();

		try {
			await this.ensureFrames(session);
			if (typeof frameIdOverride === 'number') {
				this.selectedFrameId = frameIdOverride;
			}
			const frameId = this.selectedFrameId;
			await this.pushHistory(trimmed);

			const entry = await this.evaluateToEntry(session, trimmed, trimmed, frameId);
			this.breadcrumbs = [entry];
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			this.lastError = `Не удалось вычислить выражение: ${msg}`;
			log.debug(this.lastError);
		} finally {
			this.loading = false;
			this.postState();
		}
	}

	async inspectVariable(variable: DapVariableLike): Promise<void> {
		const expression = variable.evaluateName?.trim() || variable.name.trim() || 'значение';
		this.currentExpression = expression;
		this.lastError = undefined;

		const session = activeOnecSession();
		if (!session) {
			const kind = classifyOnecValueKind(variable.type, variable.value, variable.variablesReference > 0);
			const fullText = variable.value;
			const model = buildKeyValueTable(
				expression,
				variable.type ?? '',
				variable.value,
				[variable],
				kind === 'Scalar' ? 'Object' : kind
			);
			this.breadcrumbs = [
				{
					label: expression,
					expression,
					kind,
					type: variable.type ?? '',
					summary: variable.value,
					fullText,
					loadedCount: 1,
					rawChildren: [variable],
					rawTableRows: [],
					rawMapChildren: [],
					model,
				},
			];
			this.postState();
			return;
		}

		this.loading = true;
		this.postState();
		try {
			await this.ensureFrames(session);
			const entry = await this.inspectDapValue(
				session,
				expression,
				variable.name || expression,
				variable.type ?? '',
				variable.value,
				variable.variablesReference,
				variable.indexedVariables,
				this.selectedFrameId
			);
			this.breadcrumbs = [entry];
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			this.lastError = `Не удалось раскрыть значение: ${msg}`;
		} finally {
			this.loading = false;
			this.postState();
		}
	}

	private async evaluateToEntry(
		session: vscode.DebugSession,
		expression: string,
		label: string,
		frameId?: number
	): Promise<BreadcrumbEntry> {
		const evalArgs: Record<string, unknown> = {
			expression,
			context: 'watch',
		};
		if (typeof frameId === 'number') {
			evalArgs.frameId = frameId;
		}
		const res = (await session.customRequest('evaluate', evalArgs)) as DapEvaluateResponse | undefined;
		const resultPreview = typeof res?.result === 'string' ? res.result : String(res?.result ?? '');
		const typeName = typeof res?.type === 'string' ? res.type : '';
		const varRef = typeof res?.variablesReference === 'number' ? res.variablesReference : 0;
		const indexedCount = typeof res?.indexedVariables === 'number' ? res.indexedVariables : undefined;

		return this.inspectDapValue(
			session,
			expression,
			label,
			typeName,
			resultPreview,
			varRef,
			indexedCount,
			frameId
		);
	}

	private async inspectDapValue(
		session: vscode.DebugSession,
		expression: string,
		label: string,
		typeName: string,
		summary: string,
		variablesReference: number,
		indexedVariables: number | undefined,
		frameId: number | undefined
	): Promise<BreadcrumbEntry> {
		const hasChildren = variablesReference > 0;
		const kind = classifyOnecValueKind(typeName, summary, hasChildren);

		// Для скаляра запрашиваем полное неусечённое текстовое представление через context='clipboard'.
		let fullText = summary;
		if (!hasChildren && kind === 'Scalar' && expression && typeof frameId === 'number') {
			try {
				const clip = (await session.customRequest('evaluate', {
					expression,
					frameId,
					context: 'clipboard',
				})) as DapEvaluateResponse | undefined;
				if (clip && typeof clip.result === 'string' && clip.result.length > 0) {
					fullText = clip.result;
				}
			} catch {
				// оставляем summary из watch/переменной
			}
		}

		if (kind === 'TempTablesManager') {
			return this.inspectTempTablesManager(session, expression, label, typeName, summary, variablesReference, frameId);
		}

		if (!hasChildren) {
			const model: InspectedTableModel = {
				kind,
				expression,
				type: typeName,
				summary,
				columns: ['Выражение', 'Значение', 'Тип'],
				rows: [
					{
						key: '0',
						cells: {
							'Выражение': expression,
							'Значение': fullText,
							'Тип': typeName,
						},
					},
				],
				truncated: false,
			};
			return {
				label,
				expression,
				kind,
				type: typeName,
				summary,
				fullText,
				loadedCount: 1,
				rawChildren: [],
				rawTableRows: [],
				rawMapChildren: [],
				model,
			};
		}

		if (kind === 'ValueTable' || kind === 'ValueTree') {
			const rowVars = await fetchCollectionSlice(session, variablesReference, true, 0, PAGE_SIZE);
			const rowInputs = await this.fetchTableRowColumns(session, rowVars);
			const model = buildValueTableFromRows(
				expression,
				typeName,
				summary,
				rowInputs,
				PAGE_SIZE,
				kind,
				indexedVariables
			);
			return {
				label,
				expression,
				variablesReference,
				kind,
				type: typeName,
				summary,
				fullText: exportInspectedTableToMarkdown(model),
				indexedVariables,
				loadedCount: rowVars.length,
				rawChildren: rowVars,
				rawTableRows: rowInputs,
				rawMapChildren: [],
				model,
			};
		}

		if (kind === 'Array' || kind === 'ValueList') {
			const items = await fetchCollectionSlice(session, variablesReference, true, 0, PAGE_SIZE);
			const model = buildIndexedTable(expression, typeName, summary, items, kind, PAGE_SIZE, indexedVariables);
			return {
				label,
				expression,
				variablesReference,
				kind,
				type: typeName,
				summary,
				fullText: exportInspectedTableToMarkdown(model),
				indexedVariables,
				loadedCount: items.length,
				rawChildren: items,
				rawTableRows: [],
				rawMapChildren: [],
				model,
			};
		}

		if (kind === 'Map') {
			const items = await fetchCollectionSlice(session, variablesReference, true, 0, PAGE_SIZE);
			const enriched = await this.fetchMapPairs(session, items);
			const model = buildKeyValueTable(expression, typeName, summary, enriched, 'Map', PAGE_SIZE, indexedVariables);
			return {
				label,
				expression,
				variablesReference,
				kind,
				type: typeName,
				summary,
				fullText: exportInspectedTableToMarkdown(model),
				indexedVariables,
				loadedCount: items.length,
				rawChildren: items,
				rawTableRows: [],
				rawMapChildren: enriched,
				model,
			};
		}

		// Structure или составной Object
		const children = await fetchDapVariables(session, variablesReference, { start: 0, count: PAGE_SIZE });
		const model = buildKeyValueTable(expression, typeName, summary, children, kind, PAGE_SIZE, indexedVariables);
		return {
			label,
			expression,
			variablesReference,
			kind,
			type: typeName,
			summary,
			fullText: exportInspectedTableToMarkdown(model),
			indexedVariables,
			loadedCount: children.length,
			rawChildren: children,
			rawTableRows: [],
			rawMapChildren: [],
			model,
		};
	}

	private async inspectTempTablesManager(
		session: vscode.DebugSession,
		expression: string,
		label: string,
		typeName: string,
		summary: string,
		variablesReference: number,
		frameId: number | undefined
	): Promise<BreadcrumbEntry> {
		let tablesRef = 0;
		let tablesTotal: number | undefined;
		let tableItems: DapVariableLike[] = [];

		if (expression) {
			try {
				const evalArgs: Record<string, unknown> = {
					expression: `${expression}.Таблицы`,
					context: 'watch',
				};
				if (typeof frameId === 'number') {
					evalArgs.frameId = frameId;
				}
				const tablesRes = (await session.customRequest('evaluate', evalArgs)) as DapEvaluateResponse | undefined;
				if (typeof tablesRes?.variablesReference === 'number' && tablesRes.variablesReference > 0) {
					tablesRef = tablesRes.variablesReference;
					tablesTotal = typeof tablesRes.indexedVariables === 'number' ? tablesRes.indexedVariables : undefined;
				}
			} catch {
				// Попробуем найти свойство «Таблицы» среди дочерних переменных МВТ.
			}
		}

		if (tablesRef <= 0 && variablesReference > 0) {
			const mgrProps = await fetchDapVariables(session, variablesReference, { start: 0, count: PAGE_SIZE });
			const tablesProp = mgrProps.find((p) => /^(?:таблицы|tables)$/i.test(p.name.trim()));
			if (tablesProp && tablesProp.variablesReference > 0) {
				tablesRef = tablesProp.variablesReference;
				tablesTotal = tablesProp.indexedVariables;
			} else {
				const fallbackModel = buildKeyValueTable(expression, typeName, summary, mgrProps, 'TempTablesManager');
				return {
					label,
					expression,
					variablesReference,
					kind: 'TempTablesManager',
					type: typeName,
					summary,
					fullText: exportInspectedTableToMarkdown(fallbackModel),
					loadedCount: mgrProps.length,
					rawChildren: mgrProps,
					rawTableRows: [],
					rawMapChildren: [],
					model: fallbackModel,
				};
			}
		}

		if (tablesRef > 0) {
			tableItems = await fetchCollectionSlice(session, tablesRef, true, 0, PAGE_SIZE);
		}

		const enrichedTables: DapVariableLike[] = tableItems.map((item, idx) => ({
			...item,
			evaluateName: expression ? `${expression}.Таблицы[${idx}].ПолучитьДанные().Выгрузить()` : item.evaluateName,
		}));

		const model = buildIndexedTable(
			expression,
			typeName,
			summary,
			enrichedTables,
			'TempTablesManager',
			PAGE_SIZE,
			tablesTotal
		);
		return {
			label,
			expression,
			variablesReference: tablesRef > 0 ? tablesRef : variablesReference,
			kind: 'TempTablesManager',
			type: typeName,
			summary,
			fullText: exportInspectedTableToMarkdown(model),
			indexedVariables: tablesTotal,
			loadedCount: tableItems.length,
			rawChildren: enrichedTables,
			rawTableRows: [],
			rawMapChildren: [],
			model,
		};
	}

	private async fetchTableRowColumns(
		session: vscode.DebugSession,
		rowVars: readonly DapVariableLike[]
	): Promise<DapTableRowInput[]> {
		return mapWithConcurrency(rowVars, CHILD_FETCH_CONCURRENCY, async (row) => {
			if (row.variablesReference <= 0) {
				return {
					name: row.name,
					value: row.value,
					variablesReference: row.variablesReference,
					evaluateName: row.evaluateName,
					columns: [],
				};
			}
			try {
				const cols = await fetchDapVariables(session, row.variablesReference);
				return {
					name: row.name,
					value: row.value,
					variablesReference: row.variablesReference,
					evaluateName: row.evaluateName,
					columns: cols,
				};
			} catch {
				return {
					name: row.name,
					value: row.value,
					variablesReference: row.variablesReference,
					evaluateName: row.evaluateName,
					columns: [],
				};
			}
		});
	}

	private async fetchMapPairs(
		session: vscode.DebugSession,
		items: readonly DapVariableLike[]
	): Promise<DapKeyValueChild[]> {
		return mapWithConcurrency(items, CHILD_FETCH_CONCURRENCY, async (item) => {
			if (item.variablesReference <= 0) {
				return item;
			}
			try {
				const sub = await fetchDapVariables(session, item.variablesReference);
				return { ...item, children: sub };
			} catch {
				return item;
			}
		});
	}

	private async loadMoreRows(): Promise<void> {
		const session = activeOnecSession();
		const current = this.breadcrumbs.at(-1);
		if (!session || !current || !current.variablesReference || current.variablesReference <= 0) {
			return;
		}

		this.loading = true;
		this.lastError = undefined;
		this.postState();

		try {
			const start = current.loadedCount;
			const isIndexed =
				current.kind === 'ValueTable' ||
				current.kind === 'ValueTree' ||
				current.kind === 'Array' ||
				current.kind === 'ValueList' ||
				current.kind === 'Map' ||
				current.kind === 'TempTablesManager';
			const nextSlice = await fetchCollectionSlice(session, current.variablesReference, isIndexed, start, PAGE_SIZE);
			const nextLoadedCount = current.loadedCount + nextSlice.length;

			if (current.kind === 'ValueTable' || current.kind === 'ValueTree') {
				const nextRows = await this.fetchTableRowColumns(session, nextSlice);
				current.rawChildren = [...current.rawChildren, ...nextSlice];
				current.rawTableRows = [...current.rawTableRows, ...nextRows];
				current.loadedCount = nextLoadedCount;
				current.model = buildValueTableFromRows(
					current.expression,
					current.type,
					current.summary,
					current.rawTableRows,
					nextLoadedCount,
					current.kind,
					nextSlice.length < PAGE_SIZE ? nextLoadedCount : current.indexedVariables
				);
			} else if (current.kind === 'Map') {
				const nextPairs = await this.fetchMapPairs(session, nextSlice);
				current.rawChildren = [...current.rawChildren, ...nextSlice];
				current.rawMapChildren = [...current.rawMapChildren, ...nextPairs];
				current.loadedCount = nextLoadedCount;
				current.model = buildKeyValueTable(
					current.expression,
					current.type,
					current.summary,
					current.rawMapChildren,
					'Map',
					nextLoadedCount,
					nextSlice.length < PAGE_SIZE ? nextLoadedCount : current.indexedVariables
				);
			} else if (current.kind === 'TempTablesManager') {
				const baseOffset = current.rawChildren.length;
				const enrichedNext = nextSlice.map((item, idx) => ({
					...item,
					evaluateName: current.expression
						? `${current.expression}.Таблицы[${baseOffset + idx}].ПолучитьДанные().Выгрузить()`
						: item.evaluateName,
				}));
				current.rawChildren = [...current.rawChildren, ...enrichedNext];
				current.loadedCount = nextLoadedCount;
				current.model = buildIndexedTable(
					current.expression,
					current.type,
					current.summary,
					current.rawChildren,
					'TempTablesManager',
					nextLoadedCount,
					nextSlice.length < PAGE_SIZE ? nextLoadedCount : current.indexedVariables
				);
			} else if (current.kind === 'Array' || current.kind === 'ValueList') {
				current.rawChildren = [...current.rawChildren, ...nextSlice];
				current.loadedCount = nextLoadedCount;
				current.model = buildIndexedTable(
					current.expression,
					current.type,
					current.summary,
					current.rawChildren,
					current.kind,
					nextLoadedCount,
					nextSlice.length < PAGE_SIZE ? nextLoadedCount : current.indexedVariables
				);
			} else {
				current.rawChildren = [...current.rawChildren, ...nextSlice];
				current.loadedCount = nextLoadedCount;
				current.model = buildKeyValueTable(
					current.expression,
					current.type,
					current.summary,
					current.rawChildren,
					current.kind,
					nextLoadedCount,
					nextSlice.length < PAGE_SIZE ? nextLoadedCount : current.indexedVariables
				);
			}
			current.fullText = exportInspectedTableToMarkdown(current.model);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			this.lastError = `Не удалось догрузить строки: ${msg}`;
		} finally {
			this.loading = false;
			this.postState();
		}
	}

	private async drillDownRow(rowIndex: number): Promise<void> {
		const session = activeOnecSession();
		const current = this.breadcrumbs.at(-1);
		if (!session || !current) {
			return;
		}
		const row = current.model.rows[rowIndex];
		if (!row) {
			return;
		}

		this.loading = true;
		this.lastError = undefined;
		this.postState();

		try {
			await this.ensureFrames(session);
			const frameId = this.selectedFrameId;

			if (current.kind === 'TempTablesManager' && row.evaluateName) {
				const label = row.cells['Индекс'] || `Таблицы[${rowIndex}]`;
				const nextEntry = await this.evaluateToEntry(session, row.evaluateName, label, frameId);
				this.breadcrumbs = [...this.breadcrumbs, nextEntry];
				this.currentExpression = nextEntry.expression;
			} else if (row.childVariablesReference && row.childVariablesReference > 0) {
				const label =
					row.cells['Свойство'] ??
					row.cells['Ключ'] ??
					row.cells['Индекс'] ??
					row.key;
				const nextExpr = row.evaluateName || `${current.expression}.${label}`;
				const typeText = row.cells['Тип'] ?? '';
				const summaryText = row.cells['Значение'] ?? '';
				const nextEntry = await this.inspectDapValue(
					session,
					nextExpr,
					label,
					typeText,
					summaryText,
					row.childVariablesReference,
					undefined,
					frameId
				);
				this.breadcrumbs = [...this.breadcrumbs, nextEntry];
			} else if (row.evaluateName) {
				const label =
					row.cells['Свойство'] ??
					row.cells['Ключ'] ??
					row.cells['Индекс'] ??
					row.key;
				const nextEntry = await this.evaluateToEntry(session, row.evaluateName, label, frameId);
				this.breadcrumbs = [...this.breadcrumbs, nextEntry];
			}
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			this.lastError = `Не удалось раскрыть элемент: ${msg}`;
		} finally {
			this.loading = false;
			this.postState();
		}
	}

	private async handleMessage(msg: WebviewIncomingMessage): Promise<void> {
		switch (msg.type) {
			case 'ready': {
				await this.refreshFramesAndPush();
				break;
			}
			case 'evaluate': {
				await this.evaluateExpression(msg.expression ?? '', msg.frameId);
				break;
			}
			case 'selectFrame': {
				if (typeof msg.frameId === 'number') {
					this.selectedFrameId = msg.frameId;
					this.postState();
				}
				break;
			}
			case 'refreshFrames': {
				await this.refreshFramesAndPush();
				break;
			}
			case 'loadMore': {
				await this.loadMoreRows();
				break;
			}
			case 'drillDown': {
				if (typeof msg.rowIndex === 'number') {
					await this.drillDownRow(msg.rowIndex);
				}
				break;
			}
			case 'navigateBreadcrumb': {
				if (typeof msg.breadcrumbIndex === 'number' && msg.breadcrumbIndex >= 0 && msg.breadcrumbIndex < this.breadcrumbs.length) {
					this.breadcrumbs = this.breadcrumbs.slice(0, msg.breadcrumbIndex + 1);
					const head = this.breadcrumbs.at(-1);
					if (head) {
						this.currentExpression = head.expression;
					}
					this.lastError = undefined;
					this.postState();
				}
				break;
			}
			case 'copyCsv': {
				const current = this.breadcrumbs.at(-1);
				if (current) {
					await vscode.env.clipboard.writeText(exportInspectedTableToCsv(current.model));
					void vscode.window.showInformationMessage('Таблица скопирована в буфер обмена (CSV).');
				}
				break;
			}
			case 'copyJson': {
				const current = this.breadcrumbs.at(-1);
				if (current) {
					await vscode.env.clipboard.writeText(exportInspectedTableToJson(current.model));
					void vscode.window.showInformationMessage('Таблица скопирована в буфер обмена (JSON).');
				}
				break;
			}
			case 'copyMarkdown': {
				const current = this.breadcrumbs.at(-1);
				if (current) {
					const text =
						msg.viewMode === 'text' && current.kind === 'Scalar'
							? current.fullText
							: exportInspectedTableToMarkdown(current.model);
					await vscode.env.clipboard.writeText(text);
					void vscode.window.showInformationMessage('Значение скопировано в буфер обмена (Markdown).');
				}
				break;
			}
			case 'openAsText': {
				const current = this.breadcrumbs.at(-1);
				if (current) {
					const header = current.type ? `// ${current.expression}: ${current.type}\n` : `// ${current.expression}\n`;
					const body =
						msg.viewMode === 'text' || current.kind === 'Scalar'
							? current.fullText
							: exportInspectedTableToMarkdown(current.model);
					const doc = await vscode.workspace.openTextDocument({
						content: header + body,
						language: 'plaintext',
					});
					await vscode.window.showTextDocument(doc, { preview: false });
				}
				break;
			}
			default:
				break;
		}
	}
}

async function ensureEvaluatePanel(context: vscode.ExtensionContext): Promise<DebugEvaluateController> {
	if (activePanel && activeController) {
		activePanel.reveal(vscode.ViewColumn.Beside, false);
		return activeController;
	}

	const panel = vscode.window.createWebviewPanel(
		'1c-agy-tools.debugEvaluate',
		'1С: Рассчитать значение',
		{ viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
		{
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview')],
		}
	);

	const controller = new DebugEvaluateController(context, panel);
	activePanel = panel;
	activeController = controller;

	panel.onDidDispose(() => {
		controller.dispose();
		if (activePanel === panel) {
			activePanel = undefined;
			activeController = undefined;
		}
	});

	panel.webview.html = await renderEvaluateHtml(panel.webview, context.extensionUri);
	return controller;
}

async function renderEvaluateHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
	const templateUri = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'debug-evaluate.html');
	const bytes = await vscode.workspace.fs.readFile(templateUri);
	const template = new TextDecoder('utf-8').decode(bytes);
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'debug-evaluate.css'));
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'debug-evaluate.js'));
	const nonce = randomUUID();

	return template
		.replaceAll('{{CSP_SOURCE}}', () => webview.cspSource)
		.replaceAll('{{NONCE}}', () => nonce)
		.replaceAll('{{AGY_UI_CSS_URI}}', () => agyUiCssUri(webview, extensionUri))
		.replaceAll('{{CSS_URI}}', () => cssUri.toString())
		.replaceAll('{{JS_URI}}', () => jsUri.toString())
		.replaceAll('{{AGY_UI_ATTRS}}', () => agyUiThemeHtmlAttrs(readAgyUiThemeConfig()));
}

/**
 * Открывает интерактивную панель «1С: Рассчитать значение» (`Ctrl+Alt+E`).
 * Если передано `initialExpression` или в активном редакторе есть выделение/идентификатор,
 * сразу подставляет и рассчитывает его.
 */
export async function openDebugEvaluatePanel(
	context: vscode.ExtensionContext,
	initialExpression?: string
): Promise<void> {
	let expr = initialExpression?.trim();
	if (!expr) {
		const editor = vscode.window.activeTextEditor;
		if (editor && editor.document.uri.fsPath.toLowerCase().endsWith('.bsl')) {
			if (!editor.selection.isEmpty) {
				expr = editor.document.getText(editor.selection).trim();
			} else {
				const line = editor.document.lineAt(editor.selection.active.line).text;
				expr = extractIdentifierAtPosition(line, editor.selection.active.character);
			}
		}
	}

	const controller = await ensureEvaluatePanel(context);
	if (expr) {
		await controller.evaluateExpression(expr);
	} else {
		await controller.refreshFramesAndPush();
	}
}

function extractVariableFromArg(arg: unknown): DapVariableLike | undefined {
	if (!arg || typeof arg !== 'object') {
		return undefined;
	}
	const container = arg as { variable?: unknown };
	const raw = (container.variable && typeof container.variable === 'object' ? container.variable : arg) as Record<
		string,
		unknown
	>;

	if (typeof raw.name !== 'string' && typeof raw.evaluateName !== 'string' && typeof raw.value !== 'string') {
		return undefined;
	}

	return {
		name: typeof raw.name === 'string' ? raw.name : String(raw.evaluateName ?? 'значение'),
		value: typeof raw.value === 'string' ? raw.value : String(raw.value ?? ''),
		type: typeof raw.type === 'string' ? raw.type : undefined,
		variablesReference: typeof raw.variablesReference === 'number' ? raw.variablesReference : 0,
		evaluateName: typeof raw.evaluateName === 'string' ? raw.evaluateName : undefined,
		indexedVariables: typeof raw.indexedVariables === 'number' ? raw.indexedVariables : undefined,
		namedVariables: typeof raw.namedVariables === 'number' ? raw.namedVariables : undefined,
	};
}

/**
 * Умный инспектор переменной отладки: принимает переменную из контекстного меню
 * (`debug/variables/context`) либо выделение/идентификатор под курсором в `.bsl`-редакторе.
 */
export async function openDebugVariableInspector(
	context: vscode.ExtensionContext,
	arg?: unknown
): Promise<void> {
	const variable = extractVariableFromArg(arg);
	if (variable) {
		const controller = await ensureEvaluatePanel(context);
		await controller.inspectVariable(variable);
		return;
	}

	const editor = vscode.window.activeTextEditor;
	if (editor) {
		const expr = !editor.selection.isEmpty
			? editor.document.getText(editor.selection).trim()
			: extractIdentifierAtPosition(
					editor.document.lineAt(editor.selection.active.line).text,
					editor.selection.active.character
				);
		if (expr) {
			const controller = await ensureEvaluatePanel(context);
			await controller.evaluateExpression(expr);
			return;
		}
	}

	void vscode.window.showWarningMessage('Не удалось определить переменную или выражение отладки.');
}
