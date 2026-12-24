/**
 * Асинхронная Studio-панель редактирования табличных документов 1C:EDT (`Template.mxlx`, `0 sync_fs`).
 *
 * @module spreadsheet/spreadsheetStudioPanel
 */

import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { agyUiCssUri, onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import {
	beginOpenPanel,
	endOpenPanel,
	revealOpenPanel,
	trackOpenPanel,
} from '../../shared/studio/studioPanelRegistry';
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
import { mutateMxlxFile, readMxlxFileText, writeMxlxFileText } from './spreadsheetDocumentStore';
import {
	renderSpreadsheetHtmlAsync,
	spreadsheetWebviewDir,
	type SpreadsheetDto,
} from './spreadsheetStudioHtml';

export interface SpreadsheetPanelInput {
	templateXmlFsPath: string;
	title: string;
	cwd: string;
	schemaFlag?: string;
}

interface PanelMessage {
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

const UNDO_LIMIT = 30;
const BINARY_MXL_INFO =
	'Двоичный макет (.mxl) не поддерживается встроенным просмотрщиком: откройте его во внешнем редакторе 1С:Предприятия или пересохраните в формате 1C:EDT (.mxlx).';

function normalizeFillType(raw: unknown, paramFallback: boolean): MxlxFillType {
	if (raw === 'parameter' || raw === 'template' || raw === 'text') {
		return raw;
	}
	return paramFallback ? 'parameter' : 'text';
}

function assetUri(webview: vscode.Webview, extensionUri: vscode.Uri, name: string): string {
	return webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', name)).toString();
}

/** Открывает или активирует вкладку редактора табличного документа. */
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
		let bytes: Buffer;
		try {
			bytes = await fs.readFile(input.templateXmlFsPath);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(`Табличный документ не прочитан. ${detail.slice(0, 400)}`);
			return;
		}

		if (isBinaryMxlContent(input.templateXmlFsPath, bytes)) {
			void vscode.window.showInformationMessage(BINARY_MXL_INFO);
			return;
		}

		const initialDto = parseMxlxDocument(bytes.toString('utf8'));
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

		const themeSub = onDidChangeAnyTheme((uiTheme) => {
			void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		});
		panel.onDidDispose(() => {
			themeSub.dispose();
		});

		const webviewDir = spreadsheetWebviewDir(context.extensionUri.fsPath);
		const renderDto = async (dto: SpreadsheetDto): Promise<void> => {
			const nonce = Math.random().toString(36).slice(2);
			panel.webview.html = await renderSpreadsheetHtmlAsync(dto, input.title, nonce, webviewDir, {
				uiTheme: readAgyUiThemeConfig(),
				agyUiCssUri: agyUiCssUri(panel.webview, context.extensionUri),
				cssUri: assetUri(panel.webview, context.extensionUri, 'spreadsheet.css'),
				jsUri: assetUri(panel.webview, context.extensionUri, 'spreadsheet.js'),
				cspSource: panel.webview.cspSource,
				canUndo: undoStack.length > 0,
			});
		};

		const applyTransform = async (transform: (xml: string) => string): Promise<void> => {
			const res = await mutateMxlxFile(input.templateXmlFsPath, transform);
			if (res.error) {
				void vscode.window.showErrorMessage(res.error);
				return;
			}
			if (res.previousXml !== undefined && res.previousXml !== res.updatedXml) {
				undoStack.push(res.previousXml);
				if (undoStack.length > UNDO_LIMIT) {
					undoStack.shift();
				}
			}
			if (res.updatedXml !== undefined) {
				await renderDto(parseMxlxDocument(res.updatedXml));
			}
		};

		await renderDto(initialDto);

		panel.webview.onDidReceiveMessage(async (msg: PanelMessage) => {
			if (!msg || typeof msg.type !== 'string') {
				return;
			}
			switch (msg.type) {
				case 'setText':
				case 'setCell': {
					if (msg.row === undefined || msg.column === undefined) {
						return;
					}
					const { row, column } = msg;
					const text = msg.text ?? '';
					const fillType = normalizeFillType(msg.fillType, msg.parameter === true);
					await applyTransform((xml) => updateMxlxCell(xml, row, column, { text, fillType }));
					return;
				}
				case 'clearCells': {
					if (
						msg.r1 === undefined ||
						msg.c1 === undefined ||
						msg.r2 === undefined ||
						msg.c2 === undefined
					) {
						return;
					}
					const rStart = Math.max(0, Math.min(msg.r1, msg.r2));
					const rEnd = Math.max(0, Math.max(msg.r1, msg.r2));
					const cStart = Math.max(0, Math.min(msg.c1, msg.c2));
					const cEnd = Math.max(0, Math.max(msg.c1, msg.c2));
					await applyTransform((xml) => {
						let current = xml;
						for (let r = rStart; r <= rEnd; r += 1) {
							for (let c = cStart; c <= cEnd; c += 1) {
								current = updateMxlxCell(current, r, c, { text: '', fillType: 'text' });
							}
						}
						return current;
					});
					return;
				}
				case 'resizeGrid': {
					if (!msg.op || msg.index === undefined) {
						return;
					}
					const { op, index } = msg;
					await applyTransform((xml) => resizeMxlxGrid(xml, op, index));
					return;
				}
				case 'toggleMerge': {
					if (
						msg.r1 === undefined ||
						msg.c1 === undefined ||
						msg.r2 === undefined ||
						msg.c2 === undefined
					) {
						return;
					}
					const { r1, c1, r2, c2 } = msg;
					await applyTransform((xml) => toggleMxlxMerge(xml, r1, c1, r2, c2));
					return;
				}
				case 'applyFormat': {
					if (
						msg.r1 === undefined ||
						msg.c1 === undefined ||
						msg.r2 === undefined ||
						msg.c2 === undefined ||
						!msg.patch
					) {
						return;
					}
					const { r1, c1, r2, c2, patch } = msg;
					await applyTransform((xml) => applyMxlxFormat(xml, r1, c1, r2, c2, patch));
					return;
				}
				case 'upsertArea': {
					if (
						!msg.name ||
						!msg.kind ||
						msg.r1 === undefined ||
						msg.c1 === undefined ||
						msg.r2 === undefined ||
						msg.c2 === undefined
					) {
						return;
					}
					const { name, kind, r1, c1, r2, c2 } = msg;
					await applyTransform((xml) => upsertMxlxNamedArea(xml, name, kind, r1, c1, r2, c2));
					return;
				}
				case 'deleteArea': {
					if (!msg.name) {
						return;
					}
					const { name } = msg;
					await applyTransform((xml) => deleteMxlxNamedArea(xml, name));
					return;
				}
				case 'undo': {
					const prevXml = undoStack.pop();
					if (prevXml === undefined) {
						return;
					}
					try {
						const { hasBom } = await readMxlxFileText(input.templateXmlFsPath);
						await writeMxlxFileText(input.templateXmlFsPath, prevXml, hasBom);
						await renderDto(parseMxlxDocument(prevXml));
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
