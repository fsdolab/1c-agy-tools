/**
 * Host-side панель ER-студии (`<canvas>` + нативный Sugiyama layout).
 *
 * Одна панель на окно: повторный вызов открывает её же, для другого проекта с его графом.
 * Строгий CSP без inline-скриптов и inline-стилей: `er-studio.html` + `er-studio.css` + `er-studio.js`.
 *
 * @module erStudioPanel
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	agyUiThemeHtmlAttrs,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { logger } from '../../shared/runtime/structuredLogger';
import { notifyQuiet } from '../../shared/runtime/structuredLogger';
import { detectedSourceDirs } from '../../shared/workspace/layoutScanner';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import { sameProjectRoot } from '../../shared/workspace/projectDiscovery';
import {
	EDGE_ACCENTS,
	OBJECT_TYPE_LABELS,
	RELATION_GROUPS,
	RELATION_LABELS,
	TYPE_ACCENTS,
	buildSubgraph,
	listObjectTypes,
	listRelationKinds,
	type ErCatalogEntry,
	type ErExportFormat,
	type ErGraph,
	type ErLayoutResult,
	type ErNodeLabelOptions,
	type ErScope,
	type ErSubgraph,
} from './erModel';
import { buildErGraphFromIndex, detectErProjectFormats } from './erGraphBuilder';
import { computeErSugiyamaLayout, type ErLayoutOptions } from './erSugiyamaLayout';
import { exportErDiagram, isHostExportFormat, supportedErFormats } from './erExporters';
import {
	cacheFilePath,
	readCachedEntry,
	runtimeSalt,
	sourceFingerprint,
	writeCached,
} from './metadataCache';
import { openQueryBuilderSession } from './queryBuilderHost';
import { getOrCreateWorkspaceMetadataIndex } from './workspaceMetadataIndexHost';

const log = logger.scope('er');

/**
 * Жёсткий лимит количества узлов для отрисовки.
 * При превышении поэтапно уменьшаем hops, иначе показываем только seeds.
 */
const MAX_RENDER_NODES = 500;

/** Загрузка графа метаданных проекта. */
export type ErGraphLoader = (context: vscode.ExtensionContext, root: string) => Promise<ErGraph>;

export interface OpenErCanvasParams {
	readonly context: vscode.ExtensionContext;
	readonly workspaceRoot: string;
	readonly initialScope: ErScope;
	/** По умолчанию граф строит нативный построитель по WorkspaceMetadataIndex с кэшем. */
	readonly loadGraph?: ErGraphLoader;
}

interface OpenObjectPayload {
	readonly key?: string;
	readonly sourceId?: string;
	readonly relativePath?: string;
}

interface ExportContentPayload {
	readonly format: ErExportFormat;
	readonly fileExtension: string;
	readonly scopeLabel: string;
	readonly content: string;
	readonly base64: boolean;
}

interface InboundMessage {
	readonly type?: string;
	readonly payload?: unknown;
	readonly format?: ErExportFormat;
	readonly direction?: 'LR' | 'TB';
	readonly scope?: ErScope;
}

interface CanvasInstance {
	readonly panel: vscode.WebviewPanel;
	readonly context: vscode.ExtensionContext;
	readonly loadGraph: ErGraphLoader;
	defaultFormat: ErExportFormat;
	readonly exportDirRel: string;
	/** Проект, чей граф в панели. */
	root: string;
	graph: ErGraph;
	/** Граф проекта {@link root} загружается, загружен или не загрузился. */
	graphState: 'loading' | 'loaded' | 'failed';
	loadErrorMessage?: string;
	scope: ErScope;
	currentSubgraph: ErSubgraph;
	currentLayout: ErLayoutResult;
	truncated: boolean;
	fullNodeCount: number;
	layoutDirection: 'LR' | 'TB';
	labelOptions: ErNodeLabelOptions;
	webviewReady: boolean;
}

/** Сообщения webview о графе на экране: до загрузки графа проекта панели они относятся к прежнему. */
const GRAPH_MESSAGES = new Set([
	'openObject',
	'openXml',
	'openInQueryBuilder',
	'exportContent',
	'requestExport',
	'requestScope',
	'pickAndAddObject',
	'relayout',
]);

let activeCanvas: CanvasInstance | undefined;

function isErGraph(value: unknown): value is ErGraph {
	const graph = value as Partial<ErGraph> | null;
	return graph !== null && typeof graph === 'object' && Array.isArray(graph.nodes) && Array.isArray(graph.edges);
}

const loadProjectGraph: ErGraphLoader = async (context, root) => {
	const { hasDesigner, hasEdt } = await detectErProjectFormats(root);
	if (!hasEdt) {
		if (hasDesigner) {
			log.info('ER: построение графа поддерживается только для формата 1C:EDT (.mdo)');
		}
		return emptyGraph(root);
	}

	const cacheFile = cacheFilePath(context, 'er-graph-v2', root);
	const graphDirs = await detectedSourceDirs(root);
	const salt = ['cf-md-graph-edt-native-v2', await runtimeSalt(), JSON.stringify(graphDirs)];
	const entry = await readCachedEntry(cacheFile, isErGraph);
	if (entry && (await sourceFingerprint(root, salt)) === entry.fingerprint) {
		log.debug(`кэш найден: ${cacheFile}`);
		return entry.payload;
	}

	const fpPromise = sourceFingerprint(root, salt);
	const index = await getOrCreateWorkspaceMetadataIndex(context, root);
	const graph = await buildErGraphFromIndex(index, { projectRoot: root });
	const fp = await fpPromise;
	await writeCached(cacheFile, fp, graph);
	return graph;
};

function emptyLayout(): ErLayoutResult {
	return { nodes: [], edges: [], bounds: { minX: 0, minY: 0, width: 0, height: 0 }, durationMs: 0 };
}

function emptyGraph(projectRoot: string): ErGraph {
	return {
		projectRoot,
		mainSchemaVersion: '',
		mainSchemaVersionFlag: '',
		nodeCount: 0,
		edgeCount: 0,
		nodes: [],
		edges: [],
	};
}

function toTypeAccentsDict(): Record<string, string> {
	if (!Array.isArray(TYPE_ACCENTS)) {
		return { ...(TYPE_ACCENTS as Record<string, string>) };
	}
	const out: Record<string, string> = {};
	for (const entry of TYPE_ACCENTS) {
		if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
			out[entry[0]] = entry[1];
		}
	}
	return out;
}

function toEdgeAccentsDict(): Record<string, { readonly color: string; readonly style?: string; readonly arrow?: string; readonly width?: number }> {
	if (!Array.isArray(EDGE_ACCENTS)) {
		const record = EDGE_ACCENTS as Record<string, unknown>;
		const out: Record<string, { readonly color: string; readonly style?: string; readonly arrow?: string; readonly width?: number }> = {};
		for (const [k, v] of Object.entries(record)) {
			if (typeof v === 'string') {
				out[k] = { color: v };
			} else if (v && typeof v === 'object') {
				const rec = v as Record<string, unknown>;
				const rawColor = rec.accent ?? rec.color ?? '';
				out[k] = {
					color: typeof rawColor === 'string' ? rawColor : '',
					style: typeof rec.lineStyle === 'string' ? rec.lineStyle : typeof rec.style === 'string' ? rec.style : typeof rec['line-style'] === 'string' ? String(rec['line-style']) : undefined,
					arrow: typeof rec.arrowShape === 'string' ? rec.arrowShape : typeof rec.arrow === 'string' ? rec.arrow : typeof rec['target-arrow-shape'] === 'string' ? String(rec['target-arrow-shape']) : undefined,
					width: typeof rec.width === 'number' ? rec.width : undefined,
				};
			}
		}
		return out;
	}
	const out: Record<string, { readonly color: string; readonly style?: string; readonly arrow?: string; readonly width?: number }> = {};
	for (const entry of EDGE_ACCENTS) {
		if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') {
			continue;
		}
		const extra = (entry[2] && typeof entry[2] === 'object' ? entry[2] : {}) as Record<string, unknown>;
		const info = {
			color: entry[1],
			style: typeof extra['line-style'] === 'string' ? String(extra['line-style']) : typeof extra.style === 'string' ? String(extra.style) : undefined,
			arrow: typeof extra['target-arrow-shape'] === 'string' ? String(extra['target-arrow-shape']) : typeof extra.arrow === 'string' ? String(extra.arrow) : undefined,
			width: typeof extra.width === 'number' ? extra.width : undefined,
		};
		for (const rawSel of entry[0].split(',')) {
			const kind = rawSel.trim().replace(/^edge\./, '');
			if (kind) {
				out[kind] = info;
			}
		}
	}
	return out;
}

function buildMetadataDictionaries() {
	return {
		objectTypeLabels: OBJECT_TYPE_LABELS,
		relationLabels: RELATION_LABELS,
		relationGroups: RELATION_GROUPS,
		typeAccents: toTypeAccentsDict(),
		edgeAccents: toEdgeAccentsDict(),
	};
}

function buildInitPayload(instance: CanvasInstance) {
	return {
		subgraph: { nodes: [], edges: [] } as ErSubgraph,
		layout: emptyLayout(),
		scope: instance.scope,
		truncated: false,
		fullNodeCount: 0,
		availableObjectTypes: [] as readonly string[],
		availableRelationKinds: [] as readonly string[],
		catalog: [] as readonly ErCatalogEntry[],
		availableFormats: supportedErFormats(),
		defaultFormat: instance.defaultFormat,
		defaultExportDirRel: instance.exportDirRel,
		...buildMetadataDictionaries(),
	};
}

/**
 * Открывает панель ER-студии; если уже открыта, переиспользует её: для того же проекта
 * обновляет scope, для другого загружает его граф.
 */
export async function openErCanvasPanel(params: OpenErCanvasParams): Promise<void> {
	const { context, workspaceRoot, initialScope } = params;
	const loadGraph = params.loadGraph ?? loadProjectGraph;
	if (activeCanvas) {
		const instance = activeCanvas;
		instance.panel.reveal(vscode.ViewColumn.Active);
		if (sameProjectRoot(instance.root, workspaceRoot) && instance.graphState !== 'failed') {
			if (instance.graphState === 'loaded') {
				await postScopeChange(instance, initialScope);
			} else {
				instance.scope = initialScope;
			}
			return;
		}
		instance.root = workspaceRoot;
		instance.graph = emptyGraph(workspaceRoot);
		instance.graphState = 'loading';
		instance.loadErrorMessage = undefined;
		instance.scope = initialScope;
		instance.currentSubgraph = { nodes: [], edges: [] };
		instance.currentLayout = emptyLayout();
		instance.truncated = false;
		instance.fullNodeCount = 0;
		await instance.panel.webview.postMessage({
			type: 'init',
			payload: buildInitPayload(instance),
		});
		void loadAndInitCanvas(instance, context, loadGraph);
		return;
	}

	const cfg = vscode.workspace.getConfiguration('1c-agy-tools');
	const defaultFormat = (cfg.get<string>('metadata.er.defaultExportFormat', 'mermaid') as ErExportFormat) || 'mermaid';
	const exportDirRel = (cfg.get<string>('metadata.er.path.export', 'docs/schemas') || 'docs/schemas').trim();

	const webviewRoot = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview');
	const panel = vscode.window.createWebviewPanel(
		'1cMetadataErCanvas',
		'ER: диаграмма',
		vscode.ViewColumn.Active,
		{
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [webviewRoot],
		}
	);
	const instance: CanvasInstance = {
		panel,
		context,
		loadGraph,
		defaultFormat,
		exportDirRel,
		root: workspaceRoot,
		graph: emptyGraph(workspaceRoot),
		graphState: 'loading',
		scope: initialScope,
		currentSubgraph: { nodes: [], edges: [] },
		currentLayout: emptyLayout(),
		truncated: false,
		fullNodeCount: 0,
		layoutDirection: 'LR',
		labelOptions: { showType: false, showName: true, showSynonym: false },
		webviewReady: false,
	};
	activeCanvas = instance;

	const themeSubscription = onDidChangeAnyTheme((uiTheme) => {
		void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
	});

	panel.onDidDispose(() => {
		themeSubscription.dispose();
		if (activeCanvas?.panel === panel) {
			activeCanvas = undefined;
		}
	});

	const nonce = randomUUID();
	panel.webview.html = await loadCanvasHtml(panel.webview, context.extensionUri, nonce);

	panel.webview.onDidReceiveMessage(
		(message: InboundMessage) => {
			void handleMessage(message, instance);
		},
		undefined,
		context.subscriptions
	);

	// Загружаем граф в фоне — не постим init до ready при первом открытии
	void loadAndInitCanvas(instance, context, loadGraph);
}

function computeLayoutFor(instance: CanvasInstance, subgraph: ErSubgraph, scope: ErScope): ErLayoutResult {
	const opts: ErLayoutOptions = {
		direction: instance.layoutDirection,
		seeds: scope.kind === 'selection' ? scope.seeds : undefined,
		focusDepth: scope.hops,
		labelOptions: instance.labelOptions,
		showVia: scope.kind === 'object' || scope.kind === 'selection',
	};
	return computeErSugiyamaLayout(subgraph, opts);
}

async function loadAndInitCanvas(
	instance: CanvasInstance,
	context: vscode.ExtensionContext,
	loadGraph: ErGraphLoader
): Promise<void> {
	const root = instance.root;
	await instance.panel.webview.postMessage({
		type: 'loading',
		payload: { message: 'Загрузка графа метаданных…' },
	});
	try {
		const graph = await loadGraph(context, root);
		if (!sameProjectRoot(instance.root, root)) {
			return;
		}
		instance.graph = graph;
		instance.graphState = 'loaded';
		instance.loadErrorMessage = undefined;
		const subgraphResult = computeSubgraphForRender(graph, instance.scope);
		const layout = computeLayoutFor(instance, subgraphResult.subgraph, subgraphResult.scope);
		instance.scope = subgraphResult.scope;
		instance.currentSubgraph = subgraphResult.subgraph;
		instance.currentLayout = layout;
		instance.truncated = subgraphResult.truncated;
		instance.fullNodeCount = subgraphResult.fullNodeCount;
		await postGraphReady(instance);
	} catch (e) {
		if (!sameProjectRoot(instance.root, root)) {
			return;
		}
		const message = e instanceof Error ? e.message : String(e);
		log.error(`не удалось загрузить граф: ${message}`);
		instance.loadErrorMessage = message;
		instance.graphState = 'failed';
		await instance.panel.webview.postMessage({
			type: 'loadError',
			payload: { message },
		});
	}
}

async function postGraphReady(instance: CanvasInstance): Promise<void> {
	await instance.panel.webview.postMessage({
		type: 'graphReady',
		payload: {
			subgraph: instance.currentSubgraph,
			layout: instance.currentLayout,
			scope: instance.scope,
			truncated: instance.truncated,
			fullNodeCount: instance.fullNodeCount,
			availableObjectTypes: listObjectTypes(instance.graph),
			availableRelationKinds: listRelationKinds(instance.graph),
			catalog: buildCatalog(instance.graph),
		},
	});
}

/** Считает подграф под scope; если узлов > MAX_RENDER_NODES — поэтапно снижает hops, иначе fallback на seeds. */
function computeSubgraphForRender(
	graph: ErGraph,
	scope: ErScope
): { subgraph: ErSubgraph; scope: ErScope; truncated: boolean; fullNodeCount: number } {
	const subgraph = buildSubgraph(graph, scope);
	if (subgraph.nodes.length <= MAX_RENDER_NODES) {
		return { subgraph, scope, truncated: false, fullNodeCount: subgraph.nodes.length };
	}
	const fullNodeCount = subgraph.nodes.length;

	if (scope.kind === 'selection' && scope.hops > 0) {
		for (let hops = scope.hops - 1; hops >= 0; hops--) {
			const reducedScope = { ...scope, hops };
			const reduced = buildSubgraph(graph, reducedScope);
			if (reduced.nodes.length <= MAX_RENDER_NODES) {
				return { subgraph: reduced, scope: reducedScope, truncated: true, fullNodeCount };
			}
		}
	}

	const seedSet = new Set(scope.seeds);
	const fallbackNodes = subgraph.nodes.filter((n) => seedSet.has(n.key));
	const fallbackKeys = new Set(fallbackNodes.map((n) => n.key));
	const fallbackEdges = subgraph.edges.filter(
		(e) => fallbackKeys.has(e.sourceKey) && fallbackKeys.has(e.targetKey)
	);
	return {
		subgraph: { nodes: fallbackNodes, edges: fallbackEdges },
		scope,
		truncated: true,
		fullNodeCount,
	};
}

function buildCatalog(graph: ErGraph): ErCatalogEntry[] {
	return graph.nodes
		.map((node) => ({
			key: node.key,
			objectType: node.objectType,
			name: node.name,
			synonym: node.synonym,
		}))
		.sort((a, b) => a.key.localeCompare(b.key, 'ru'));
}

async function postScopeChange(instance: CanvasInstance, scope: ErScope): Promise<void> {
	const result = computeSubgraphForRender(instance.graph, scope);
	const layout = computeLayoutFor(instance, result.subgraph, result.scope);
	instance.scope = result.scope;
	instance.currentSubgraph = result.subgraph;
	instance.currentLayout = layout;
	instance.truncated = result.truncated;
	instance.fullNodeCount = result.fullNodeCount;
	await instance.panel.webview.postMessage({
		type: 'setSubgraph',
		payload: {
			subgraph: result.subgraph,
			layout,
			scope: result.scope,
			truncated: result.truncated,
			fullNodeCount: result.fullNodeCount,
		},
	});
}

async function handleReady(instance: CanvasInstance): Promise<void> {
	instance.webviewReady = true;
	await instance.panel.webview.postMessage({
		type: 'agyThemeChanged',
		uiTheme: readAgyUiThemeConfig(),
	});
	await instance.panel.webview.postMessage({
		type: 'init',
		payload: buildInitPayload(instance),
	});
	if (instance.graphState === 'loaded') {
		await postGraphReady(instance);
	} else if (instance.graphState === 'failed') {
		await instance.panel.webview.postMessage({
			type: 'loadError',
			payload: { message: instance.loadErrorMessage ?? 'Ошибка загрузки графа' },
		});
	} else {
		await instance.panel.webview.postMessage({
			type: 'loading',
			payload: { message: 'Загрузка графа метаданных…' },
		});
	}
}

async function openObjectFile(instance: CanvasInstance, payload: OpenObjectPayload | undefined): Promise<void> {
	let relativePath = payload?.relativePath;
	if (!relativePath && payload?.key) {
		relativePath = instance.graph.nodes.find((n) => n.key === payload.key)?.relativePath;
	}
	if (!relativePath) {
		void vscode.window.showInformationMessage(`Файл объекта не найден для ${payload?.key ?? ''}.`);
		return;
	}
	const abs = path.resolve(instance.root, relativePath);
	try {
		const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
		await vscode.window.showTextDocument(doc, { preview: true });
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		void vscode.window.showErrorMessage(`Не удалось открыть ${relativePath}: ${msg}`);
	}
}

async function findEdtSrcRoot(workspaceRoot: string): Promise<string | undefined> {
	for (const candidate of [workspaceRoot, path.join(workspaceRoot, 'src'), path.join(workspaceRoot, 'cfg', 'src')]) {
		try {
			await fs.access(path.join(candidate, 'Configuration', 'Configuration.mdo'));
			return candidate;
		} catch {
			// continue
		}
	}
	return undefined;
}

const QUERYABLE_OBJECT_TYPES = new Set([
	'Catalog',
	'Document',
	'DocumentJournal',
	'Enum',
	'ChartOfCharacteristicTypes',
	'ChartOfAccounts',
	'ChartOfCalculationTypes',
	'ExchangePlan',
	'InformationRegister',
	'AccumulationRegister',
	'AccountingRegister',
	'CalculationRegister',
	'BusinessProcess',
	'Task',
	'Constant',
	'ExternalDataSource',
]);

async function handleOpenInQueryBuilder(instance: CanvasInstance, key: string | undefined): Promise<void> {
	if (!key) {
		return;
	}
	const node = instance.graph.nodes.find((n) => n.key === key);
	const dot = key.indexOf('.');
	const objectType = node?.objectType ?? (dot > 0 ? key.slice(0, dot) : '');
	const objectName = node?.name ?? (dot > 0 ? key.slice(dot + 1) : key);
	const tableExpr = QUERYABLE_OBJECT_TYPES.has(objectType) ? `${objectType}.${objectName}` : 'Справочник.Номенклатура';
	const edtSrcRoot = await findEdtSrcRoot(instance.root);
	await openQueryBuilderSession(instance.context, {
		sourceKind: 'bsl',
		title: `Конструктор запроса: ${objectName}`,
		queryText: `ВЫБРАТЬ\n\t*\nИЗ\n\t${tableExpr} КАК ${objectName}`,
		edtSrcRoot,
		forceMode: 'tab',
		onApply: async (result) => {
			const doc = await vscode.workspace.openTextDocument({ language: 'bsl', content: result.queryText });
			await vscode.window.showTextDocument(doc, { preview: false });
		},
	});
}

async function handleMessage(message: InboundMessage, instance: CanvasInstance): Promise<void> {
	if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
		return;
	}
	if (message.type === 'ready') {
		await handleReady(instance);
		return;
	}
	if (message.type === 'log') {
		const payload = message.payload as { level?: string; message?: string } | undefined;
		const text = String(payload?.message ?? '');
		if (payload?.level === 'error' || payload?.level === 'warn') {
			log.warn(`webview: ${text}`);
		} else {
			log.debug(`webview: ${text}`);
		}
		return;
	}
	if (message.type === 'setDefaultFormat') {
		const payload = message.payload as { format?: ErExportFormat } | undefined;
		const format = payload?.format ?? message.format;
		if (format && supportedErFormats().includes(format)) {
			instance.defaultFormat = format;
			await vscode.workspace
				.getConfiguration('1c-agy-tools')
				.update('metadata.er.defaultExportFormat', format, vscode.ConfigurationTarget.Global);
		}
		return;
	}
	if (message.type === 'refresh') {
		instance.graphState = 'loading';
		const freshLoader: ErGraphLoader = async (ctx, root) => {
			if (instance.loadGraph !== loadProjectGraph) {
				return instance.loadGraph(ctx, root);
			}
			const { hasEdt } = await detectErProjectFormats(root);
			if (!hasEdt) {
				return emptyGraph(root);
			}
			const index = await getOrCreateWorkspaceMetadataIndex(ctx, root);
			await index.revalidateNow();
			const graph = await buildErGraphFromIndex(index, { projectRoot: root });
			const graphDirs = await detectedSourceDirs(root);
			const salt = ['cf-md-graph-edt-native-v2', await runtimeSalt(), JSON.stringify(graphDirs)];
			const fp = await sourceFingerprint(root, salt);
			await writeCached(cacheFilePath(ctx, 'er-graph-v2', root), fp, graph);
			return graph;
		};
		void loadAndInitCanvas(instance, instance.context, freshLoader);
		return;
	}
	if (instance.graphState !== 'loaded' && GRAPH_MESSAGES.has(message.type)) {
		return;
	}
	if (message.type === 'openObject' || message.type === 'openXml') {
		await openObjectFile(instance, message.payload as OpenObjectPayload | undefined);
		return;
	}
	if (message.type === 'openInQueryBuilder') {
		const payload = message.payload as { key?: string } | undefined;
		await handleOpenInQueryBuilder(instance, payload?.key);
		return;
	}
	if (message.type === 'exportContent') {
		const payload = message.payload as ExportContentPayload | undefined;
		if (!payload) {
			return;
		}
		await saveExport(payload, instance.root, instance.exportDirRel);
		return;
	}
	if (message.type === 'requestExport') {
		const payload = message.payload as { format?: ErExportFormat; direction?: 'LR' | 'TB' } | undefined;
		const format = payload?.format ?? message.format;
		if (!format || !isHostExportFormat(format)) {
			return;
		}
		if (payload?.direction === 'LR' || payload?.direction === 'TB') {
			instance.layoutDirection = payload.direction;
		}
		const layout = computeLayoutFor(instance, instance.currentSubgraph, instance.scope);
		const result = exportErDiagram(
			format,
			{
				subgraph: instance.currentSubgraph,
				scope: instance.scope,
				generatedAtIso: new Date().toISOString(),
			},
			layout
		);
		const content =
			typeof result.content === 'string'
				? result.content
				: Buffer.from(result.content).toString('base64');
		await saveExport(
			{
				format,
				fileExtension: result.fileExtension,
				scopeLabel: instance.scope.label || instance.scope.kind,
				content,
				base64: typeof result.content !== 'string',
			},
			instance.root,
			instance.exportDirRel
		);
		return;
	}
	if (message.type === 'requestScope') {
		const payload = message.payload as { scope?: ErScope } | undefined;
		const scope = payload?.scope ?? message.scope;
		if (scope) {
			await postScopeChange(instance, scope);
		}
		return;
	}
	if (message.type === 'relayout') {
		const payload = message.payload as { direction?: 'LR' | 'TB'; labelOptions?: Partial<ErNodeLabelOptions> } | undefined;
		const dir = payload?.direction ?? message.direction;
		if (dir === 'LR' || dir === 'TB') {
			instance.layoutDirection = dir;
		}
		if (payload?.labelOptions) {
			instance.labelOptions = {
				showType: Boolean(payload.labelOptions.showType),
				showName: payload.labelOptions.showName !== false,
				showSynonym: Boolean(payload.labelOptions.showSynonym),
			};
		}
		const layout = computeLayoutFor(instance, instance.currentSubgraph, instance.scope);
		instance.currentLayout = layout;
		await instance.panel.webview.postMessage({
			type: 'setSubgraph',
			payload: {
				subgraph: instance.currentSubgraph,
				layout,
				scope: instance.scope,
				truncated: instance.truncated,
				fullNodeCount: instance.fullNodeCount,
			},
		});
		return;
	}
	if (message.type === 'pickAndAddObject') {
		await pickAndAddObject(instance);
		return;
	}
}

async function pickAndAddObject(instance: CanvasInstance): Promise<void> {
	const items = instance.graph.nodes
		.map((node) => ({
			label: node.name,
			description: node.synonym && node.synonym !== node.name ? `«${node.synonym}»` : '',
			detail: node.relativePath || '',
			filterText: `${node.key} ${node.name} ${node.synonym} ${node.objectType}`,
			key: node.key,
		}))
		.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
	const picked = await vscode.window.showQuickPick(items, {
		title: 'ER: добавить объект на схему',
		placeHolder: 'Начните вводить имя объекта (например, Catalog.Контрагенты)…',
		matchOnDescription: true,
		matchOnDetail: true,
		canPickMany: false,
	});
	if (!picked) {
		return;
	}
	const seeds = uniqueArray([...instance.scope.seeds, picked.key]);
	const nextScope: ErScope = {
		...instance.scope,
		kind: 'selection',
		label: seeds.length === 1 ? seeds[0] : `выбрано: ${seeds.length}`,
		seeds,
		hops: instance.scope.kind === 'selection' ? instance.scope.hops : 0,
	};
	await postScopeChange(instance, nextScope);
}

function uniqueArray(values: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const value of values) {
		if (!seen.has(value)) {
			seen.add(value);
			out.push(value);
		}
	}
	return out;
}

async function saveExport(payload: ExportContentPayload, workspaceRoot: string, defaultExportDirRel: string): Promise<void> {
	const dirAbs = path.resolve(workspaceRoot, defaultExportDirRel);
	await fs.mkdir(dirAbs, { recursive: true });
	const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
	const safeLabel = sanitizeLabel(payload.scopeLabel);
	const fileName = `${stamp}-${safeLabel}.${payload.fileExtension}`;
	const fileAbs = path.join(dirAbs, fileName);
	if (payload.base64) {
		await fs.writeFile(fileAbs, Buffer.from(payload.content, 'base64'));
	} else {
		await fs.writeFile(fileAbs, payload.content, 'utf8');
	}
	const rel = path.relative(workspaceRoot, fileAbs).replaceAll('\\', '/');
	notifyQuiet(`ER: ${payload.format.toUpperCase()} сохранён: ${rel}`);
}

function sanitizeLabel(label: string): string {
	const value = label.trim().replaceAll(/[^A-Za-z0-9А-Яа-я_\-.]+/g, '_');
	return value.length > 0 ? value : 'scope';
}

async function loadCanvasHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	nonce: string
): Promise<string> {
	const template = await loadWebviewTemplate(extensionUri, 'er-studio.html');
	const cssUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'er-studio.css')
	);
	const jsUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'er-studio.js')
	);
	const uiTheme = readAgyUiThemeConfig();
	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyUiCssUri(webview, extensionUri),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(uiTheme),
		CSS_URI: cssUri.toString(),
		JS_URI: jsUri.toString(),
		TITLE: 'ER: диаграмма',
	});
}
