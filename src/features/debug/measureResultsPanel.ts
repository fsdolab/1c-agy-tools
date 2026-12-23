import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { MeasureResults } from './measure';
import {
	aggregateMeasureByProcedures,
	type MeasureLineInput,
	type MeasureProcedureRow,
} from './measureProcedures';
import { agyUiCssUri, agyUiThemeHtmlAttrs, onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/webviewTemplate';

interface MeasureRow {
	path: string;
	module: string;
	line: number;
	code: string;
	count: number;
	ms: number;
	ownMs: number;
	percent: number;
	server: boolean;
}

interface BuiltMeasureData {
	rows: MeasureRow[];
	procedures: MeasureProcedureRow[];
}

let panel: vscode.WebviewPanel | undefined;
let themeSubscription: vscode.Disposable | undefined;

/**
 * Таблица результатов замера производительности: вкладки «Строки» и «Процедуры»,
 * фильтр, сортировка по колонкам. Двойной клик открывает модуль на нужной позиции.
 */
export async function showMeasureResultsPanel(results: MeasureResults, extensionUri: vscode.Uri): Promise<void> {
	const built = await buildMeasureData(results);

	if (!panel) {
		panel = vscode.window.createWebviewPanel(
			'1c-agy-tools.measureResults',
			'Замер производительности',
			{ viewColumn: vscode.ViewColumn.Active, preserveFocus: true },
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'resources', 'webview')],
			}
		);
		themeSubscription?.dispose();
		themeSubscription = onDidChangeAnyTheme((uiTheme) => {
			void panel?.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		});
		panel.onDidDispose(() => {
			themeSubscription?.dispose();
			themeSubscription = undefined;
			panel = undefined;
		});
		panel.webview.onDidReceiveMessage(async (msg: { path?: string; line?: number }) => {
			if (!msg.path || !msg.line) {
				return;
			}
			try {
				const doc = await vscode.workspace.openTextDocument(msg.path);
				const editor = await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.One });
				const position = new vscode.Position(Math.max(0, msg.line - 1), 0);
				editor.selection = new vscode.Selection(position, position);
				editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
			} catch {
				void vscode.window.showWarningMessage(`Не удалось открыть модуль: ${msg.path}`);
			}
		});
	}

	panel.webview.html = await renderHtml(panel.webview, extensionUri, results.totalSeconds, built.rows, built.procedures);
	panel.reveal(undefined, true);
}

export function disposeMeasureResultsPanel(): void {
	themeSubscription?.dispose();
	themeSubscription = undefined;
	panel?.dispose();
	panel = undefined;
}

async function buildMeasureData(results: MeasureResults): Promise<BuiltMeasureData> {
	const rows: MeasureRow[] = [];
	const lineInputs: MeasureLineInput[] = [];
	const moduleTexts = new Map<string, string>();
	const total = results.totalSeconds;

	for (const module of results.modules) {
		let doc: vscode.TextDocument | undefined;
		try {
			doc = await vscode.workspace.openTextDocument(module.path);
			moduleTexts.set(module.path, doc.getText());
		} catch {
			// Модуль вне рабочей области — строки покажем без текста кода и границ процедур.
		}
		const relative = vscode.workspace.asRelativePath(module.path);

		for (const line of module.lines) {
			rows.push({
				path: module.path,
				module: relative,
				line: line.line,
				code: doc && line.line >= 1 && line.line <= doc.lineCount ? doc.lineAt(line.line - 1).text.trim() : '',
				count: line.count,
				ms: line.seconds * 1000,
				ownMs: line.ownSeconds * 1000,
				percent: total > 0 ? (line.seconds / total) * 100 : 0,
				server: line.serverCall,
			});
			lineInputs.push({
				path: module.path,
				module: relative,
				line: line.line,
				count: line.count,
				seconds: line.seconds,
				ownSeconds: line.ownSeconds,
				serverCall: line.serverCall,
			});
		}
	}

	const procedures = aggregateMeasureByProcedures(lineInputs, moduleTexts, total);
	return { rows, procedures };
}

async function renderHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	totalSeconds: number,
	rows: MeasureRow[],
	procedures: MeasureProcedureRow[]
): Promise<string> {
	// «</script>» внутри данных не должен разрывать встроенный скрипт.
	const data = JSON.stringify(rows).replace(/</g, '\\u003c');
	const proceduresData = JSON.stringify(procedures).replace(/</g, '\\u003c');
	const total = totalSeconds >= 1 ? `${totalSeconds.toFixed(2)} с` : `${(totalSeconds * 1000).toFixed(1)} мс`;
	const nonce = randomUUID();
	const template = await loadWebviewTemplate(extensionUri, 'measure-results.html');
	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyUiCssUri(webview, extensionUri),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(readAgyUiThemeConfig()),
		TOTAL: total,
		DATA: data,
		PROCEDURES_DATA: proceduresData,
	});
}
