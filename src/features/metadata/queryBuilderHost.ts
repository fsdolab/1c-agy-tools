/**
 * Единый хост Конструктора запросов 1С: управляет режимами открытия (`modal` / `tab` / `beside`),
 * переиспользуемым HTML-шаблоном, протоколом сообщений и переносом черновика «Открыть во вкладке».
 * @module queryBuilderHost
 */

import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { agyUiCssUri, onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { fillWebviewTemplate, loadWebviewTemplateWithFragments } from '../../shared/studio/webviewTemplate';
import { type BslQueryResultKind, type BslQueryWizardMode } from './bslQueryWizard';
import { listEdtQueryDbCatalog, readEdtQueryTableFields, type EdtQueryDbCategory } from './edtFormTypeCatalog';
import {
	QUERY_LANGUAGE_FUNCTIONS,
	extractQueryParameters,
	extractQuerySourceTables,
	generateQueryBatchesText,
	generateQueryText,
	parseQueryBatches,
	parseQueryTextToModel,
	type QueryBuilderModel,
} from './edtQueryBuilder';

export type QueryBuilderOpenMode = 'modal' | 'tab' | 'beside';
export type QueryBuilderSourceKind = 'bsl' | 'dcs' | 'dynamicList';

export interface QueryBuilderApplyResult {
	readonly queryText: string;
	readonly sourceTables: ReturnType<typeof extractQuerySourceTables>;
	readonly extractedParams: string[];
	readonly resultKind?: BslQueryResultKind;
	readonly queryVarName?: string;
}

export interface QueryBuilderHostOpenRequest {
	readonly sourceKind: QueryBuilderSourceKind;
	readonly title: string;
	readonly subtitle?: string;
	readonly queryText: string;
	readonly edtSrcRoot?: string;
	readonly isDcsMode?: boolean;
	readonly supportsBatches?: boolean;
	readonly mode?: BslQueryWizardMode;
	readonly resultKind?: BslQueryResultKind;
	readonly queryVarName?: string;
	readonly ownerKey?: string;
	readonly sourceEditor?: vscode.TextEditor;
	readonly sourceSelection?: vscode.Selection;
	readonly sourceColumn?: vscode.ViewColumn;
	readonly forceMode?: QueryBuilderOpenMode;
	readonly onApply: (result: QueryBuilderApplyResult) => void | Promise<void>;
	readonly onCancel?: () => void | Promise<void>;
}

interface QbIncomingMessage {
	type?: string;
	queryTable?: string;
	queryModel?: QueryBuilderModel;
	batches?: QueryBuilderModel[];
	queryText?: string;
	isDcsMode?: boolean;
	resultKind?: BslQueryResultKind;
	queryVarName?: string;
	mode?: BslQueryWizardMode;
	payload?: {
		queryText?: string;
		isDcsMode?: boolean;
		mode?: BslQueryWizardMode;
		resultKind?: BslQueryResultKind;
		queryVarName?: string;
	};
}

const modalPanelsByOwner = new Map<string, vscode.WebviewPanel>();

function createNonce(): string {
	return randomBytes(16).toString('hex');
}

function escapeHtml(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

/**
 * Читает настройку `1c-agy-tools.queryBuilder.openMode` (`modal` | `tab` | `beside`).
 */
export function getQueryBuilderOpenMode(): QueryBuilderOpenMode {
	const raw = vscode.workspace
		.getConfiguration('1c-agy-tools')
		.get<string>('queryBuilder.openMode', 'modal');
	if (raw === 'tab' || raw === 'beside' || raw === 'modal') {
		return raw;
	}
	return 'modal';
}

/**
 * Обрабатывает стандартные сообщения Конструктора запросов для любого Webview (standalone или встроенного).
 * Возвращает `true`, если сообщение обработано.
 */
export async function wireQueryBuilderWebviewMessages(
	webview: vscode.Webview,
	edtSrcRoot: string | undefined,
	message: unknown,
	options?: { isDcsMode?: boolean }
): Promise<boolean> {
	if (!message || typeof message !== 'object') {
		return false;
	}
	const msg = message as QbIncomingMessage;
	if (typeof msg.type !== 'string') {
		return false;
	}
	const effectiveDcsMode = Boolean(msg.isDcsMode ?? options?.isDcsMode);

	if (msg.type === 'loadQueryDbCatalog') {
		const catalog: EdtQueryDbCategory[] = edtSrcRoot ? await listEdtQueryDbCatalog(edtSrcRoot) : [];
		void webview.postMessage({ type: 'queryDbCatalogLoaded', catalog });
		return true;
	}
	if (msg.type === 'queryDbExpandTable' && msg.queryTable) {
		const fields = edtSrcRoot ? await readEdtQueryTableFields(edtSrcRoot, msg.queryTable) : [];
		void webview.postMessage({
			type: 'queryDbTableFieldsLoaded',
			queryTable: msg.queryTable,
			fields,
		});
		return true;
	}
	if (msg.type === 'parseQueryToAst') {
		const queryText = msg.queryText ?? '';
		const queryModel = parseQueryTextToModel(queryText, { isDcsMode: effectiveDcsMode });
		void webview.postMessage({
			type: 'queryAstParsed',
			queryModel,
			sourceTables: extractQuerySourceTables(queryText),
			extractedParams: extractQueryParameters(queryText),
		});
		return true;
	}
	if (msg.type === 'parseQueryBatchesToAst') {
		const queryText = msg.queryText ?? '';
		const batches = parseQueryBatches(queryText, { isDcsMode: effectiveDcsMode });
		void webview.postMessage({
			type: 'queryBatchesParsed',
			batches,
			queryText,
			sourceTables: extractQuerySourceTables(queryText),
			extractedParams: extractQueryParameters(queryText),
		});
		return true;
	}
	if (msg.type === 'buildQueryFromAst' && msg.queryModel) {
		const queryText = generateQueryText(msg.queryModel);
		void webview.postMessage({
			type: 'queryTextBuiltFromAst',
			queryText,
			sourceTables: extractQuerySourceTables(queryText),
			extractedParams: extractQueryParameters(queryText),
		});
		return true;
	}
	if (msg.type === 'buildQueryBatchesFromAst' && Array.isArray(msg.batches)) {
		const queryText = generateQueryBatchesText(msg.batches);
		void webview.postMessage({
			type: 'queryTextBuiltFromAst',
			queryText,
			sourceTables: extractQuerySourceTables(queryText),
			extractedParams: extractQueryParameters(queryText),
		});
		return true;
	}

	return false;
}

async function renderStandaloneQueryBuilderHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	presentation: 'modal-frame' | 'standalone',
	request: QueryBuilderHostOpenRequest
): Promise<string> {
	const template = await loadWebviewTemplateWithFragments(extensionUri, 'query-builder.html');
	const agyCssUri = agyUiCssUri(webview, extensionUri);
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.css'));
	const qbJsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.js'));
	const nonce = createNonce();
	const uiTheme = readAgyUiThemeConfig();
	const isDcsMode = Boolean(request.isDcsMode || request.sourceKind === 'dcs');
	const initialJson = JSON.stringify({
		queryText: request.queryText,
		mode: request.mode ?? 'literal',
		resultKind: request.resultKind ?? 'iteration',
		queryVarName: request.queryVarName ?? 'Запрос',
		isDcsMode,
		supportsBatches: request.supportsBatches !== false,
		presentation,
		showOpenInTab: presentation === 'modal-frame',
		qlFunctions: QUERY_LANGUAGE_FUNCTIONS,
		uiTheme,
	}).replaceAll('<', String.raw`\u003c`);

	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyCssUri,
		AGY_UI_STYLE: uiTheme.visualStyle,
		AGY_UI_ACCENT: uiTheme.accentTheme,
		AGY_UI_COLOR_KIND: uiTheme.colorThemeKind ?? '',
		QB_CSS_URI: cssUri.toString(),
		QB_JS_URI: qbJsUri.toString(),
		QB_TITLE: escapeHtml(request.title),
		QB_SUBTITLE: escapeHtml(request.subtitle ?? ''),
		INITIAL_JSON: initialJson,
	});
}

function restoreBslEditorFocus(request: QueryBuilderHostOpenRequest): void {
	const editor = request.sourceEditor;
	if (!editor || editor.document.isClosed) {
		return;
	}
	void vscode.window
		.showTextDocument(editor.document, {
			viewColumn: request.sourceColumn ?? editor.viewColumn,
			preserveFocus: false,
		})
		.then(
			(restored) => {
				if (request.sourceSelection) {
					restored.selection = request.sourceSelection;
					restored.revealRange(
						request.sourceSelection,
						vscode.TextEditorRevealType.InCenterIfOutsideViewport
					);
				}
			},
			() => undefined
		);
}

/**
 * Открывает Конструктор запросов в отдельной Webview-панели (`modal-frame` или `standalone`).
 */
export async function openQueryBuilderStandalonePanel(
	extensionUri: vscode.Uri,
	viewColumn: vscode.ViewColumn,
	presentation: 'modal-frame' | 'standalone',
	request: QueryBuilderHostOpenRequest
): Promise<vscode.WebviewPanel> {
	const panel = vscode.window.createWebviewPanel('1c-agy-tools.queryBuilder', request.title, viewColumn, {
		enableScripts: true,
		retainContextWhenHidden: true,
		localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'resources', 'webview')],
	});

	panel.webview.html = await renderStandaloneQueryBuilderHtml(panel.webview, extensionUri, presentation, request);

	let settled = false;
	let transferredToTab = false;
	const disposables: vscode.Disposable[] = [];
	disposables.push(
		onDidChangeAnyTheme((nextTheme) => {
			void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme: nextTheme });
		})
	);

	panel.onDidDispose(
		() => {
			for (const d of disposables) {
				d.dispose();
			}
			if (!settled && !transferredToTab) {
				if (request.onCancel) {
					void Promise.resolve(request.onCancel()).catch(() => undefined);
				}
				if (presentation === 'modal-frame') {
					restoreBslEditorFocus(request);
				}
			}
		},
		undefined,
		disposables
	);

	panel.webview.onDidReceiveMessage(
		async (message: unknown) => {
			if (!message || typeof message !== 'object') {
				return;
			}
			const msg = message as QbIncomingMessage;
			if (typeof msg.type !== 'string') {
				return;
			}

			if (
				await wireQueryBuilderWebviewMessages(panel.webview, request.edtSrcRoot, msg, {
					isDcsMode: Boolean(request.isDcsMode || request.sourceKind === 'dcs'),
				})
			) {
				return;
			}

			if (msg.type === 'cancelQueryBuilder') {
				panel.dispose();
				return;
			}

			if (msg.type === 'openQueryBuilderInTab') {
				const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : msg;
				const nextQueryText = typeof payload.queryText === 'string' ? payload.queryText : request.queryText;
				const nextIsDcsMode =
					typeof payload.isDcsMode === 'boolean'
						? payload.isDcsMode
						: Boolean(request.isDcsMode || request.sourceKind === 'dcs');
				const nextMode = payload.mode ?? request.mode;
				const nextResultKind = payload.resultKind ?? request.resultKind;
				const nextQueryVarName = payload.queryVarName ?? request.queryVarName;

				transferredToTab = true;
				panel.dispose();

				await openQueryBuilderStandalonePanel(extensionUri, vscode.ViewColumn.Active, 'standalone', {
					...request,
					queryText: nextQueryText,
					isDcsMode: nextIsDcsMode,
					mode: nextMode,
					resultKind: nextResultKind,
					queryVarName: nextQueryVarName,
					forceMode: 'tab',
				});
				return;
			}

			if (msg.type === 'applyQueryBuilderResult') {
				settled = true;
				const qText = msg.queryText ?? '';
				const result: QueryBuilderApplyResult = {
					queryText: qText,
					sourceTables: extractQuerySourceTables(qText),
					extractedParams: extractQueryParameters(qText),
					resultKind: msg.resultKind ?? request.resultKind,
					queryVarName: msg.queryVarName ?? request.queryVarName,
				};
				try {
					await request.onApply(result);
				} finally {
					panel.dispose();
				}
			}
		},
		undefined,
		disposables
	);

	return panel;
}

/**
 * Единая точка открытия Конструктора запросов для BSL, СКД (DCS) и динамических списков:
 * учитывает настройку `1c-agy-tools.queryBuilder.openMode` (`modal` | `tab` | `beside`).
 */
export async function openQueryBuilderSession(
	context: vscode.ExtensionContext,
	request: QueryBuilderHostOpenRequest
): Promise<{ handledInHostModal: boolean; panel?: vscode.WebviewPanel }> {
	const effectiveMode = request.forceMode ?? getQueryBuilderOpenMode();

	if (effectiveMode === 'modal') {
		if (request.sourceKind === 'dcs' || request.sourceKind === 'dynamicList') {
			return { handledInHostModal: true };
		}
		if (request.ownerKey) {
			const existing = modalPanelsByOwner.get(request.ownerKey);
			if (existing) {
				existing.reveal(vscode.ViewColumn.Active, false);
				return { handledInHostModal: false, panel: existing };
			}
		}
		const panel = await openQueryBuilderStandalonePanel(
			context.extensionUri,
			vscode.ViewColumn.Active,
			'modal-frame',
			request
		);
		if (request.ownerKey) {
			const ownerKey = request.ownerKey;
			modalPanelsByOwner.set(ownerKey, panel);
			panel.onDidDispose(() => {
				if (modalPanelsByOwner.get(ownerKey) === panel) {
					modalPanelsByOwner.delete(ownerKey);
				}
			});
		}
		return { handledInHostModal: false, panel };
	}

	const viewColumn = effectiveMode === 'tab' ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside;
	const panel = await openQueryBuilderStandalonePanel(
		context.extensionUri,
		viewColumn,
		'standalone',
		request
	);
	return { handledInHostModal: false, panel };
}
