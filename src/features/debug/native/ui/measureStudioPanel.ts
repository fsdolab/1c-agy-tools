/**
 * Studio-панель результатов замера производительности 1С (`1C-AGY Studio UI`).
 *
 * Строгий CSP без inline-скриптов и inline-стилей: HTML-шаблон `measure-studio.html`
 * подключает `agy-studio-ui.css`, `measure-studio.css` и `measure-studio.js`, а данные
 * передаются через `ready` → `state` и реактивное обновление темы `agyThemeChanged`.
 *
 * @module measureStudioPanel
 */

import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { MeasureResults } from './debugMeasureSession';
import {
	aggregateMeasureByProcedures,
	type MeasureLineInput,
	type MeasureProcedureRow,
} from '../../measureProcedures';
import {
	agyUiCssUri,
	agyUiThemeHtmlAttrs,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	type AgyUiThemeConfig,
} from '../../../../shared/agyUiTheme';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../../../shared/studio/webviewTemplate';

export const MEASURE_RESULTS_VIEW_TYPE = '1c-agy-tools.measureResults';

export interface MeasureRowDto {
	readonly path: string;
	readonly module: string;
	readonly line: number;
	readonly code: string;
	readonly count: number;
	readonly ms: number;
	readonly ownMs: number;
	readonly percent: number;
	readonly server: boolean;
}

interface MeasureStudioStatePayload {
	readonly total: string;
	readonly totalSeconds: number;
	readonly rows: MeasureRowDto[];
	readonly procedures: MeasureProcedureRow[];
	readonly uiTheme: AgyUiThemeConfig;
}

interface MeasureWebviewMessage {
	readonly type?: string;
	readonly path?: string;
	readonly line?: number;
}

let activePanel: vscode.WebviewPanel | undefined;
let themeSubscription: vscode.Disposable | undefined;
let webviewReady = false;
let latestState: MeasureStudioStatePayload | undefined;

function formatTotalDuration(totalSeconds: number): string {
	return totalSeconds >= 1
		? `${totalSeconds.toFixed(2)} с`
		: `${(totalSeconds * 1000).toFixed(1)} мс`;
}

async function openBslLocation(filePath: string, line: number): Promise<void> {
	try {
		const doc = await vscode.workspace.openTextDocument(filePath);
		const editor = await vscode.window.showTextDocument(doc, {
			preview: true,
			viewColumn: vscode.ViewColumn.One,
		});
		const pos = new vscode.Position(Math.max(0, line - 1), 0);
		editor.selection = new vscode.Selection(pos, pos);
		editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
	} catch {
		void vscode.window.showWarningMessage(`Не удалось открыть модуль: ${filePath}`);
	}
}

async function buildMeasureState(results: MeasureResults): Promise<MeasureStudioStatePayload> {
	const rows: MeasureRowDto[] = [];
	const lineInputs: MeasureLineInput[] = [];
	const moduleTexts = new Map<string, string>();
	const totalSeconds = results.totalSeconds;

	for (const mod of results.modules) {
		let doc: vscode.TextDocument | undefined;
		try {
			doc = await vscode.workspace.openTextDocument(mod.path);
			moduleTexts.set(mod.path, doc.getText());
		} catch {
			// Модуль вне рабочей области — показываем строки без текста кода и границ процедур.
		}
		const relative = vscode.workspace.asRelativePath(mod.path);

		for (const item of mod.lines) {
			const code =
				doc && item.line >= 1 && item.line <= doc.lineCount
					? doc.lineAt(item.line - 1).text.trim()
					: '';
			rows.push({
				path: mod.path,
				module: relative,
				line: item.line,
				code,
				count: item.count,
				ms: item.seconds * 1000,
				ownMs: item.ownSeconds * 1000,
				percent: totalSeconds > 0 ? (item.seconds / totalSeconds) * 100 : 0,
				server: item.serverCall,
			});
			lineInputs.push({
				path: mod.path,
				module: relative,
				line: item.line,
				count: item.count,
				seconds: item.seconds,
				ownSeconds: item.ownSeconds,
				serverCall: item.serverCall,
			});
		}
	}

	const procedures = aggregateMeasureByProcedures(lineInputs, moduleTexts, totalSeconds);
	return {
		total: formatTotalDuration(totalSeconds),
		totalSeconds,
		rows,
		procedures,
		uiTheme: readAgyUiThemeConfig(),
	};
}

function postStateToPanel(): void {
	if (!activePanel || !latestState) {
		return;
	}
	void activePanel.webview.postMessage({
		type: 'state',
		total: latestState.total,
		totalSeconds: latestState.totalSeconds,
		rows: latestState.rows,
		procedures: latestState.procedures,
		uiTheme: latestState.uiTheme,
	});
}

async function renderMeasureHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri
): Promise<string> {
	const nonce = randomUUID();
	const template = await loadWebviewTemplate(extensionUri, 'measure-studio.html');
	const cssUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'measure-studio.css')
	);
	const jsUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'measure-studio.js')
	);
	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyUiCssUri(webview, extensionUri),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(readAgyUiThemeConfig()),
		CSS_URI: cssUri.toString(),
		JS_URI: jsUri.toString(),
	});
}

/**
 * Открывает или обновляет Studio-панель результатов замера производительности.
 * Вкладки «Строки» и «Процедуры», сортировка по колонкам, фильтрация,
 * переход в модуль по двойному клику.
 */
export async function showMeasureResultsPanel(
	results: MeasureResults,
	extensionUri: vscode.Uri
): Promise<void> {
	latestState = await buildMeasureState(results);

	if (!activePanel) {
		webviewReady = false;
		activePanel = vscode.window.createWebviewPanel(
			MEASURE_RESULTS_VIEW_TYPE,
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
			if (latestState) {
				latestState = { ...latestState, uiTheme };
			}
			void activePanel?.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		});

		activePanel.onDidDispose(() => {
			themeSubscription?.dispose();
			themeSubscription = undefined;
			activePanel = undefined;
			webviewReady = false;
		});

		activePanel.webview.onDidReceiveMessage((msg: MeasureWebviewMessage) => {
			if (msg?.type === 'ready') {
				webviewReady = true;
				postStateToPanel();
				return;
			}
			if (
				(msg?.type === 'openLocation' || !msg?.type) &&
				typeof msg?.path === 'string' &&
				msg.path.length > 0 &&
				typeof msg?.line === 'number' &&
				msg.line > 0
			) {
				void openBslLocation(msg.path, msg.line);
			}
		});

		activePanel.webview.html = await renderMeasureHtml(activePanel.webview, extensionUri);
	} else if (webviewReady) {
		postStateToPanel();
	}

	activePanel.reveal(undefined, true);
}

/** Закрывает панель результатов замера производительности и освобождает подписки. */
export function disposeMeasureResultsPanel(): void {
	themeSubscription?.dispose();
	themeSubscription = undefined;
	activePanel?.dispose();
	activePanel = undefined;
	webviewReady = false;
	latestState = undefined;
}
