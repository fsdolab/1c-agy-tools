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
			const agyCss = agyUiCssUri(webview, this.context.extensionUri);
			const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'spreadsheet.css')).toString();
			const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'spreadsheet.js')).toString();
			try {
				const sheet = await readSpreadsheet(filePath);
				webview.html = renderSpreadsheetHtml(sheet, title, nonce, spreadsheetWebviewDir(this.context.extensionUri.fsPath), {
					uiTheme,
					agyUiCssUri: agyCss,
					cssUri,
					jsUri,
					cspSource: webview.cspSource,
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : 'Табличный документ не прочитан.';
				webview.html = messageHtml(title, message, nonce, uiTheme, agyCss, cssUri, webview.cspSource);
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

function escapeAttr(text: string): string {
	return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function messageHtml(
	title: string,
	message: string,
	nonce: string,
	uiTheme = readAgyUiThemeConfig(),
	agyCssUri = '',
	cssUri = '',
	cspSource = ''
): string {
	const text = escapeAttr(message);
	const heading = escapeAttr(title);
	const links = [
		agyCssUri ? `<link rel="stylesheet" href="${escapeAttr(agyCssUri)}">` : '',
		cssUri ? `<link rel="stylesheet" href="${escapeAttr(cssUri)}">` : '',
	].filter(Boolean).join('\n');
	return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><title>${heading}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}';">
${links}
</head><body class="agy-page-body" ${agyUiThemeHtmlAttrs(uiTheme)}><div class="page"><p>${text}</p></div></body></html>`;
}
