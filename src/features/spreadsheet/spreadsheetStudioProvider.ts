/**
 * Асинхронный `CustomReadonlyEditorProvider` для табличных документов 1С (`.mxlx` / `.mxl`, `0 sync_fs`).
 *
 * @module spreadsheet/spreadsheetStudioProvider
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	agyUiThemeHtmlAttrs,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	type AgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { isBinaryMxlContent, parseMxlxDocument } from './edtMxlxParser';
import { saveSpreadsheetCell } from './spreadsheetDocumentStore';
import {
	renderSpreadsheetHtmlAsync,
	spreadsheetWebviewDir,
	type SpreadsheetDto,
} from './spreadsheetStudioHtml';

export const SPREADSHEET_VIEW_TYPE = '1c-agy-tools.spreadsheet';

export class SpreadsheetStudioProvider implements vscode.CustomReadonlyEditorProvider {
	private constructor(private readonly context: vscode.ExtensionContext) {}

	static register(context: vscode.ExtensionContext): vscode.Disposable {
		return vscode.window.registerCustomEditorProvider(
			SPREADSHEET_VIEW_TYPE,
			new SpreadsheetStudioProvider(context),
			{ supportsMultipleEditorsPerDocument: true }
		);
	}

	openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
		return { uri, dispose: () => undefined };
	}

	async resolveCustomEditor(document: vscode.CustomDocument, webviewPanel: vscode.WebviewPanel): Promise<void> {
		const webview = webviewPanel.webview;
		webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview')],
		};

		const themeSub = onDidChangeAnyTheme((uiTheme) => {
			void webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		});
		webviewPanel.onDidDispose(() => {
			themeSub.dispose();
		});

		const filePath = document.uri.fsPath;
		const title = path.basename(filePath);
		const webviewDir = spreadsheetWebviewDir(this.context.extensionUri.fsPath);

		const paint = async (): Promise<void> => {
			const nonce = Math.random().toString(36).slice(2);
			const uiTheme = readAgyUiThemeConfig();
			const agyCss = agyUiCssUri(webview, this.context.extensionUri);
			const cssUri = webview
				.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'spreadsheet.css'))
				.toString();
			const jsUri = webview
				.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'spreadsheet.js'))
				.toString();

			try {
				const dto = await readSpreadsheetModel(filePath);
				webview.html = await renderSpreadsheetHtmlAsync(dto, title, nonce, webviewDir, {
					uiTheme,
					agyUiCssUri: agyCss,
					cssUri,
					jsUri,
					cspSource: webview.cspSource,
				});
			} catch (error) {
				const text = error instanceof Error ? error.message : 'Табличный документ не прочитан.';
				webview.html = renderNoticeHtml(title, text, nonce, uiTheme, agyCss, cssUri, webview.cspSource);
			}
		};

		webview.onDidReceiveMessage(
			async (msg: { type?: string; row?: number; column?: number; text?: string; parameter?: boolean }) => {
				if (msg?.type !== 'setText' || msg.row === undefined || msg.column === undefined) {
					return;
				}
				const err = await saveSpreadsheetCell(this.context, filePath, {
					row: msg.row,
					column: msg.column,
					text: msg.text ?? '',
					parameter: msg.parameter === true,
				});
				if (err) {
					void vscode.window.showErrorMessage(err);
					return;
				}
				await paint();
			}
		);

		await paint();
	}
}

export const SpreadsheetEditorProvider = SpreadsheetStudioProvider;

async function readSpreadsheetModel(filePath: string): Promise<SpreadsheetDto> {
	const raw = await fs.readFile(filePath);
	if (isBinaryMxlContent(filePath, raw)) {
		throw new Error(
			'Двоичный табличный документ (.mxl) не поддерживается встроенным просмотрщиком. Откройте его во внешнем редакторе 1С:Предприятия или используйте формат 1C:EDT (.mxlx).'
		);
	}
	return parseMxlxDocument(raw.toString('utf8'));
}

function escapeAttr(value: string): string {
	return value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function renderNoticeHtml(
	title: string,
	message: string,
	nonce: string,
	uiTheme: AgyUiThemeConfig = readAgyUiThemeConfig(),
	agyCssUri = '',
	cssUri = '',
	cspSource = ''
): string {
	const links = [
		agyCssUri ? `<link rel="stylesheet" href="${escapeAttr(agyCssUri)}">` : '',
		cssUri ? `<link rel="stylesheet" href="${escapeAttr(cssUri)}">` : '',
	]
		.filter(Boolean)
		.join('\n');

	return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>${escapeAttr(title)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';">
${links}
</head><body class="agy-page-body" ${agyUiThemeHtmlAttrs(uiTheme)}><div class="page"><p>${escapeAttr(message)}</p></div></body></html>`;
}
