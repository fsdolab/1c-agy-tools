/**
 * Вкладка табличного документа: нативный движок 1C:EDT (`Template.mxlx`).
 */

import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { agyUiCssUri, onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { beginOpenPanel, endOpenPanel, revealOpenPanel, trackOpenPanel } from '../editors/openPanels';
import {
	applyMxlxFormat,
	deleteMxlxNamedArea,
	isBinaryMxlContent,
	parseMxlxDocument,
	resizeMxlxGrid,
	toggleMxlxMerge,
	updateMxlxCell,
	upsertMxlxNamedArea,
	type MxlxAreaKind,
	type MxlxFillType,
	type MxlxFormatPatch,
	type MxlxResizeOp,
} from './edtMxlxParser';
import { renderSpreadsheetHtml, spreadsheetWebviewDir, type SpreadsheetDto } from './spreadsheetHtml';
import { mutateMxlxFile, readMxlxFileText, writeMxlxFileText } from './saveSpreadsheetCell';

export interface SpreadsheetPanelInput {
	templateXmlFsPath: string;
	title: string;
	cwd: string;
	schemaFlag?: string;
}

interface SpreadsheetWebviewMessage {
	type?: string;
	row?: number;
	column?: number;
	text?: string;
	parameter?: boolean;
	fillType?: MxlxFillType;
	op?: MxlxResizeOp;
	index?: number;
	r1?: number;
	c1?: number;
	r2?: number;
	c2?: number;
	patch?: MxlxFormatPatch;
	name?: string;
	kind?: MxlxAreaKind;
}

const MAX_UNDO_STEPS = 30;

function normalizeFillType(raw: unknown, parameterFallback: boolean): MxlxFillType {
	if (raw === 'parameter' || raw === 'template' || raw === 'text') {
		return raw;
	}
	return parameterFallback ? 'parameter' : 'text';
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
		const undoStack: string[] = [];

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
				canUndo: undoStack.length > 0,
			});
		};
		const applyMutation = async (transform: (xml: string) => string): Promise<void> => {
			const res = await mutateMxlxFile(input.templateXmlFsPath, transform);
			if (res.error) {
				void vscode.window.showErrorMessage(res.error);
				return;
			}
			if (res.previousXml !== undefined && res.previousXml !== res.updatedXml) {
				undoStack.push(res.previousXml);
				if (undoStack.length > MAX_UNDO_STEPS) {
					undoStack.shift();
				}
			}
			if (res.updatedXml !== undefined) {
				show(parseMxlxDocument(res.updatedXml));
			}
		};
		show(sheet);
		panel.webview.onDidReceiveMessage(async (message: SpreadsheetWebviewMessage) => {
			if (!message || typeof message.type !== 'string') {
				return;
			}
			switch (message.type) {
				case 'setText':
				case 'setCell': {
					if (message.row === undefined || message.column === undefined) {
						return;
					}
					const row = message.row;
					const col = message.column;
					const text = message.text ?? '';
					const fillType = normalizeFillType(message.fillType, message.parameter === true);
					await applyMutation((xml) => updateMxlxCell(xml, row, col, { text, fillType }));
					return;
				}
				case 'clearCells': {
					if (message.r1 === undefined || message.c1 === undefined || message.r2 === undefined || message.c2 === undefined) {
						return;
					}
					const rMin = Math.max(0, Math.min(message.r1, message.r2));
					const rMax = Math.max(0, Math.max(message.r1, message.r2));
					const cMin = Math.max(0, Math.min(message.c1, message.c2));
					const cMax = Math.max(0, Math.max(message.c1, message.c2));
					await applyMutation((xml) => {
						let out = xml;
						for (let r = rMin; r <= rMax; r += 1) {
							for (let c = cMin; c <= cMax; c += 1) {
								out = updateMxlxCell(out, r, c, { text: '', fillType: 'text' });
							}
						}
						return out;
					});
					return;
				}
				case 'resizeGrid': {
					if (!message.op || message.index === undefined) {
						return;
					}
					const op = message.op;
					const index = message.index;
					await applyMutation((xml) => resizeMxlxGrid(xml, op, index));
					return;
				}
				case 'toggleMerge': {
					if (message.r1 === undefined || message.c1 === undefined || message.r2 === undefined || message.c2 === undefined) {
						return;
					}
					const { r1, c1, r2, c2 } = message;
					await applyMutation((xml) => toggleMxlxMerge(xml, r1, c1, r2, c2));
					return;
				}
				case 'applyFormat': {
					if (
						message.r1 === undefined
						|| message.c1 === undefined
						|| message.r2 === undefined
						|| message.c2 === undefined
						|| !message.patch
					) {
						return;
					}
					const { r1, c1, r2, c2, patch } = message;
					await applyMutation((xml) => applyMxlxFormat(xml, r1, c1, r2, c2, patch));
					return;
				}
				case 'upsertArea': {
					if (
						!message.name
						|| !message.kind
						|| message.r1 === undefined
						|| message.c1 === undefined
						|| message.r2 === undefined
						|| message.c2 === undefined
					) {
						return;
					}
					const { name, kind, r1, c1, r2, c2 } = message;
					await applyMutation((xml) => upsertMxlxNamedArea(xml, name, kind, r1, c1, r2, c2));
					return;
				}
				case 'deleteArea': {
					if (!message.name) {
						return;
					}
					const name = message.name;
					await applyMutation((xml) => deleteMxlxNamedArea(xml, name));
					return;
				}
				case 'undo': {
					const previousXml = undoStack.pop();
					if (previousXml === undefined) {
						return;
					}
					try {
						const { hasBom } = await readMxlxFileText(input.templateXmlFsPath);
						await writeMxlxFileText(input.templateXmlFsPath, previousXml, hasBom);
						show(parseMxlxDocument(previousXml));
					} catch (error) {
						const detail = error instanceof Error ? error.message : String(error);
						void vscode.window.showErrorMessage(`Не удалось отменить изменение. ${detail.slice(0, 400)}`);
					}
					return;
				}
				case 'openRawXml': {
					try {
						const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(input.templateXmlFsPath));
						await vscode.window.showTextDocument(doc, { preview: false });
					} catch (error) {
						const detail = error instanceof Error ? error.message : String(error);
						void vscode.window.showErrorMessage(`Не удалось открыть XML. ${detail.slice(0, 400)}`);
					}
					return;
				}
			}
		});
	} finally {
		endOpenPanel('spreadsheet', input.templateXmlFsPath);
	}
}
