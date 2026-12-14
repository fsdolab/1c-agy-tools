/**
 * Вкладка табличного документа: нативный движок 1C:EDT (`Template.mxlx`).
 */

import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { agyUiCssUri, onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { beginOpenPanel, endOpenPanel, revealOpenPanel, trackOpenPanel } from '../editors/openPanels';
import { isBinaryMxlContent, parseMxlxDocument } from './edtMxlxParser';
import { renderSpreadsheetHtml, spreadsheetWebviewDir, type SpreadsheetDto } from './spreadsheetHtml';
import { saveSpreadsheetCell } from './saveSpreadsheetCell';

export interface SpreadsheetPanelInput {
	templateXmlFsPath: string;
	title: string;
	cwd: string;
	schemaFlag?: string;
}

/** Открывает макет табличного документа. Повторный щелчок показывает ту же вкладку. */
export async function openSpreadsheetPanel(
	context: vscode.ExtensionContext,
	input: SpreadsheetPanelInput
): Promise<void> {
	if (revealOpenPanel('spreadsheet', input.templateXmlFsPath)) {
		return;
	}
	if (!beginOpenPanel('spreadsheet', input.templateXmlFsPath)) {
		return;
	}
	try {
		let buf: Buffer;
		try {
			buf = await fs.readFile(input.templateXmlFsPath);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(`Табличный документ не прочитан. ${detail.slice(0, 400)}`);
			return;
		}
		if (isBinaryMxlContent(input.templateXmlFsPath, buf)) {
			void vscode.window.showInformationMessage(
				'Двоичный макет (.mxl) не поддерживается встроенным просмотрщиком: откройте его во внешнем редакторе 1С:Предприятия или пересохраните в формате 1C:EDT (.mxlx).'
			);
			return;
		}
		const sheet = parseMxlxDocument(buf.toString('utf8'));

		const panel = vscode.window.createWebviewPanel(
			'1cSpreadsheet',
			input.title,
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview')],
			}
		);
		trackOpenPanel('spreadsheet', input.templateXmlFsPath, panel);
		const themeSubscription = onDidChangeAnyTheme((uiTheme) => {
			void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		});
		panel.onDidDispose(() => {
			themeSubscription.dispose();
		});
		const show = (next: SpreadsheetDto): void => {
			const nonce = Math.random().toString(36).slice(2);
			panel.webview.html = renderSpreadsheetHtml(next, input.title, nonce, spreadsheetWebviewDir(context.extensionUri.fsPath), {
				uiTheme: readAgyUiThemeConfig(),
				agyUiCssUri: agyUiCssUri(panel.webview, context.extensionUri),
				cspSource: panel.webview.cspSource,
			});
		};
		show(sheet);
		panel.webview.onDidReceiveMessage(async (message: { type?: string; row?: number; column?: number; text?: string; parameter?: boolean }) => {
			if (message.type !== 'setText' || message.row === undefined || message.column === undefined) {
				return;
			}
			const error = await saveSpreadsheetCell(
				context,
				input.templateXmlFsPath,
				{
					row: message.row,
					column: message.column,
					text: message.text ?? '',
					parameter: message.parameter === true,
				},
				input.schemaFlag
			);
			if (error) {
				void vscode.window.showErrorMessage(error);
				return;
			}
			try {
				const updatedXml = await fs.readFile(input.templateXmlFsPath, 'utf8');
				show(parseMxlxDocument(updatedXml));
			} catch (readError) {
				const detail = readError instanceof Error ? readError.message : String(readError);
				void vscode.window.showErrorMessage(`Табличный документ не прочитан. ${detail.slice(0, 400)}`);
			}
		});
	} finally {
		endOpenPanel('spreadsheet', input.templateXmlFsPath);
	}
}
