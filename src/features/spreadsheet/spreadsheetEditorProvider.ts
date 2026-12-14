/**
 * Просмотр файла табличного документа по двойному щелчку.
 *
 * Нативно разбирает `*.mxlx` (1C:EDT) и XML табличного документа; для двоичного `*.mxl`
 * показывает информативную страницу с рекомендацией внешнего редактора 1С.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { agyUiCssUri, agyUiThemeHtmlAttrs, onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { isBinaryMxlContent, parseMxlxDocument } from './edtMxlxParser';
import { renderSpreadsheetHtml, spreadsheetWebviewDir, type SpreadsheetDto } from './spreadsheetHtml';
import { saveSpreadsheetCell } from './saveSpreadsheetCell';

export const SPREADSHEET_VIEW_TYPE = '1c-agy-tools.spreadsheet';

export class SpreadsheetEditorProvider implements vscode.CustomReadonlyEditorProvider {
	private constructor(private readonly context: vscode.ExtensionContext) {}

	static register(context: vscode.ExtensionContext): vscode.Disposable {
		return vscode.window.registerCustomEditorProvider(
			SPREADSHEET_VIEW_TYPE,
			new SpreadsheetEditorProvider(context),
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
		const themeSubscription = onDidChangeAnyTheme((uiTheme) => {
			void webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		});
		webviewPanel.onDidDispose(() => {
			themeSubscription.dispose();
		});
		const title = path.basename(document.uri.fsPath);
		const filePath = document.uri.fsPath;
		const show = async (): Promise<void> => {
			const nonce = Math.random().toString(36).slice(2);
			const uiTheme = readAgyUiThemeConfig();
			try {
				const sheet = await readSpreadsheet(filePath);
				webview.html = renderSpreadsheetHtml(sheet, title, nonce, spreadsheetWebviewDir(this.context.extensionUri.fsPath), {
					uiTheme,
					agyUiCssUri: agyUiCssUri(webview, this.context.extensionUri),
					cspSource: webview.cspSource,
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : 'Табличный документ не прочитан.';
				webview.html = messageHtml(title, message, nonce, uiTheme);
			}
		};
		webview.onDidReceiveMessage(async (message: { type?: string; row?: number; column?: number; text?: string; parameter?: boolean }) => {
			if (message.type !== 'setText' || message.row === undefined || message.column === undefined) {
				return;
			}
			const error = await saveSpreadsheetCell(
				this.context,
				filePath,
				{
					row: message.row,
					column: message.column,
					text: message.text ?? '',
					parameter: message.parameter === true,
				}
			);
			if (error) {
				void vscode.window.showErrorMessage(error);
				return;
			}
			await show();
		});
		await show();
	}
}

async function readSpreadsheet(filePath: string): Promise<SpreadsheetDto> {
	const buf = await fs.readFile(filePath);
	if (isBinaryMxlContent(filePath, buf)) {
		throw new Error(
			'Двоичный табличный документ (.mxl) не поддерживается встроенным просмотрщиком. Откройте его во внешнем редакторе 1С:Предприятия или используйте формат 1C:EDT (.mxlx).'
		);
	}
	return parseMxlxDocument(buf.toString('utf8'));
}

function messageHtml(title: string, message: string, nonce: string, uiTheme = readAgyUiThemeConfig()): string {
	const text = message.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
	const heading = title.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
	return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>${heading}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background-color:var(--vscode-editor-background);padding:24px;}
body.vscode-light,body.vscode-high-contrast-light{color-scheme:light;}
body.vscode-dark,body.vscode-high-contrast:not(.vscode-high-contrast-light){color-scheme:dark;}
</style>
</head><body ${agyUiThemeHtmlAttrs(uiTheme)}><p>${text}</p></body></html>`;
}
