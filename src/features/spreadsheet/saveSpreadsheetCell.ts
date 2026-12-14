/**
 * Нативная запись текста ячейки в табличный документ 1C:EDT (`Template.mxlx`).
 */

import * as fs from 'node:fs/promises';
import type * as vscode from 'vscode';
import { isBinaryMxlContent, updateMxlxCellText } from './edtMxlxParser';

export interface SpreadsheetCellEdit {
	row: number;
	column: number;
	text: string;
	parameter: boolean;
}

/** Пишет текст ячейки. Возвращает текст ошибки при сбое, иначе `undefined`. */
export async function saveSpreadsheetCell(
	_context: vscode.ExtensionContext,
	filePath: string,
	edit: SpreadsheetCellEdit,
	_schemaFlag?: string
): Promise<string | undefined> {
	try {
		const buf = await fs.readFile(filePath);
		if (isBinaryMxlContent(filePath, buf)) {
			return 'Двоичный макет .mxl нельзя изменить встроенным редактором: используйте внешний редактор 1С:Предприятия или формат 1C:EDT (.mxlx).';
		}
		const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
		const xml = (hasBom ? buf.subarray(3) : buf).toString('utf8');
		const updated = updateMxlxCellText(xml, edit.row, edit.column, edit.text, {
			parameter: edit.parameter,
		});
		const payload = Buffer.from(updated, 'utf8');
		const out = hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), payload]) : payload;
		await fs.writeFile(filePath, out);
		return undefined;
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Текст ячейки не записан.';
		return (message.trim() || 'Текст ячейки не записан.').slice(0, 400);
	}
}
