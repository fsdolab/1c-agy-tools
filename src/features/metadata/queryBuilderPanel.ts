/**
 * Standalone Webview-панель Конструктора запросов для BSL-модулей (включая модули форм).
 * Переиспользует общий UI `query-builder.js` и backend `edtQueryBuilder` / `edtFormTypeCatalog`.
 * @module queryBuilderPanel
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	extractBslStringLiteralAt,
	extractQueryWithResultBlockAt,
	formatQueryForBslLiteral,
	generateQueryWithResultCode,
	resolveEdtSrcRootForBslFile,
	type BslQueryResultKind,
	type BslQueryTarget,
	type BslQueryWizardMode,
} from './bslQueryWizard';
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

function createNonce(): string {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	let nonce = '';
	for (let i = 0; i < 32; i += 1) {
		nonce += alphabet[Math.floor(Math.random() * alphabet.length)];
	}
	return nonce;
}

function escapeHtml(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

async function resolveFallbackWorkspaceEdtSrcRoot(): Promise<string | undefined> {
	for (const folder of vscode.workspace.workspaceFolders ?? []) {
		const root = folder.uri.fsPath;
		for (const candidate of [root, path.join(root, 'src'), path.join(root, 'cfg', 'src')]) {
			try {
				await fs.access(path.join(candidate, 'Configuration', 'Configuration.mdo'));
				return candidate;
			} catch {
				/* не найдено */
			}
		}
	}
	return undefined;
}

async function loadQueryBuilderHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	initData: {
		title: string;
		subtitle: string;
		queryText: string;
		mode: BslQueryWizardMode;
		resultKind: BslQueryResultKind;
		queryVarName: string;
	}
): Promise<string> {
	const templatePath = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.html');
	const template = await fs.readFile(templatePath.fsPath, 'utf8');
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.css'));
	const qbJsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.js'));
	const nonce = createNonce();
	const initialJson = JSON.stringify({
		queryText: initData.queryText,
		mode: initData.mode,
		resultKind: initData.resultKind,
		queryVarName: initData.queryVarName,
		qlFunctions: QUERY_LANGUAGE_FUNCTIONS,
	}).replaceAll('<', String.raw`\u003c`);

	return template
		.replaceAll('{{CSP_SOURCE}}', () => webview.cspSource)
		.replaceAll('{{NONCE}}', () => nonce)
		.replaceAll('{{QB_CSS_URI}}', () => cssUri.toString())
		.replaceAll('{{QB_JS_URI}}', () => qbJsUri.toString())
		.replaceAll('{{QB_TITLE}}', () => escapeHtml(initData.title))
		.replaceAll('{{QB_SUBTITLE}}', () => escapeHtml(initData.subtitle))
		.replaceAll('{{INITIAL_JSON}}', () => initialJson);
}

/**
 * Открывает Конструктор запросов для активного `.bsl`-редактора (модуля формы, модуля объекта и т.д.).
 */
export async function openBslQueryBuilderPanel(
	context: vscode.ExtensionContext,
	editor: vscode.TextEditor,
	requestedMode: BslQueryWizardMode,
	overrideOffset?: number
): Promise<void> {
	const document = editor.document;
	const text = document.getText();
	const offset = overrideOffset ?? document.offsetAt(editor.selection.active);

	let target: BslQueryTarget;
	if (requestedMode === 'withResult') {
		const blockTarget = extractQueryWithResultBlockAt(text, offset);
		if (blockTarget) {
			target = blockTarget;
		} else {
			const lit = extractBslStringLiteralAt(text, offset);
			target = {
				mode: 'withResult',
				queryText: lit.queryText,
				rangeStart: lit.rangeStart,
				rangeEnd: lit.rangeEnd,
				lineIndent: lit.lineIndent,
				resultKind: 'iteration',
				queryVarName: 'Запрос',
			};
		}
	} else {
		target = extractBslStringLiteralAt(text, offset);
	}

	const edtSrcRoot =
		(await resolveEdtSrcRootForBslFile(document.uri.fsPath)) ??
		(await resolveFallbackWorkspaceEdtSrcRoot());

	if (!edtSrcRoot) {
		void vscode.window.showWarningMessage(
			'Корень EDT-проекта (Configuration.mdo) не найден: дерево базы данных в конструкторе будет пустым.'
		);
	}

	const fileLabel = path.basename(document.uri.fsPath);
	const parentLabel = path.basename(path.dirname(document.uri.fsPath));
	const title =
		target.mode === 'withResult'
			? 'Конструктор запроса с обработкой результата'
			: 'Конструктор запроса';
	const subtitle = `${parentLabel}/${fileLabel}`;

	const panel = vscode.window.createWebviewPanel(
		'1c-agy-tools.queryBuilder',
		title,
		vscode.ViewColumn.Beside,
		{
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview')],
		}
	);

	panel.webview.html = await loadQueryBuilderHtml(panel.webview, context.extensionUri, {
		title,
		subtitle,
		queryText: target.queryText,
		mode: target.mode,
		resultKind: target.resultKind ?? 'iteration',
		queryVarName: target.queryVarName ?? 'Запрос',
	});

	const disposables: vscode.Disposable[] = [];
	panel.onDidDispose(
		() => {
			for (const d of disposables) {
				d.dispose();
			}
		},
		undefined,
		disposables
	);

	panel.webview.onDidReceiveMessage(
		async (message: {
			type?: string;
			queryTable?: string;
			queryModel?: QueryBuilderModel;
			batches?: QueryBuilderModel[];
			queryText?: string;
			resultKind?: BslQueryResultKind;
			queryVarName?: string;
		}) => {
			if (!message || typeof message.type !== 'string') {
				return;
			}
			if (message.type === 'loadQueryDbCatalog') {
				const catalog: EdtQueryDbCategory[] = edtSrcRoot ? await listEdtQueryDbCatalog(edtSrcRoot) : [];
				void panel.webview.postMessage({ type: 'queryDbCatalogLoaded', catalog });
				return;
			}
			if (message.type === 'queryDbExpandTable' && message.queryTable) {
				const fields = edtSrcRoot ? await readEdtQueryTableFields(edtSrcRoot, message.queryTable) : [];
				void panel.webview.postMessage({
					type: 'queryDbTableFieldsLoaded',
					queryTable: message.queryTable,
					fields,
				});
				return;
			}
			if (message.type === 'buildQueryFromAst' && message.queryModel) {
				const queryText = generateQueryText(message.queryModel);
				void panel.webview.postMessage({
					type: 'queryTextBuiltFromAst',
					queryText,
					sourceTables: extractQuerySourceTables(queryText),
					extractedParams: extractQueryParameters(queryText),
				});
				return;
			}
			if (message.type === 'parseQueryToAst') {
				const queryText = message.queryText ?? '';
				const queryModel = parseQueryTextToModel(queryText);
				void panel.webview.postMessage({
					type: 'queryAstParsed',
					queryModel,
					sourceTables: extractQuerySourceTables(queryText),
					extractedParams: extractQueryParameters(queryText),
				});
				return;
			}
			if (message.type === 'buildQueryBatchesFromAst' && Array.isArray(message.batches)) {
				const queryText = generateQueryBatchesText(message.batches);
				void panel.webview.postMessage({
					type: 'queryTextBuiltFromAst',
					queryText,
					sourceTables: extractQuerySourceTables(queryText),
					extractedParams: extractQueryParameters(queryText),
				});
				return;
			}
			if (message.type === 'parseQueryBatchesToAst') {
				const queryText = message.queryText ?? '';
				const batches = parseQueryBatches(queryText);
				void panel.webview.postMessage({
					type: 'queryBatchesParsed',
					batches,
					queryText,
					sourceTables: extractQuerySourceTables(queryText),
					extractedParams: extractQueryParameters(queryText),
				});
				return;
			}
			if (message.type === 'cancelQueryBuilder') {
				panel.dispose();
				return;
			}
			if (message.type === 'applyQueryBuilderResult') {
				const qText = message.queryText ?? '';
				const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
				const replacement =
					target.mode === 'withResult'
						? generateQueryWithResultCode({
								queryText: qText,
								lineIndent: target.lineIndent,
								eol,
								resultKind: message.resultKind ?? target.resultKind ?? 'iteration',
								queryVarName: message.queryVarName ?? target.queryVarName ?? 'Запрос',
							})
						: formatQueryForBslLiteral(qText, target.lineIndent, eol);

				const startPos = document.positionAt(target.rangeStart);
				const endPos = document.positionAt(target.rangeEnd);
				const edit = new vscode.WorkspaceEdit();
				edit.replace(document.uri, new vscode.Range(startPos, endPos), replacement);
				const applied = await vscode.workspace.applyEdit(edit);
				panel.dispose();

				if (applied) {
					const targetEditor = await vscode.window.showTextDocument(document, {
						viewColumn: editor.viewColumn,
						preserveFocus: false,
					});
					const insertedEndPos = document.positionAt(target.rangeStart + replacement.length);
					targetEditor.selection = new vscode.Selection(startPos, insertedEndPos);
					targetEditor.revealRange(new vscode.Range(startPos, insertedEndPos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
				}
			}
		},
		undefined,
		disposables
	);
}
