/**
 * Асинхронное чтение и запись файлов макетов 1C:EDT (`Template.mxlx`, `0 sync_fs`).
 *
 * @module spreadsheet/spreadsheetDocumentStore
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

export interface MxlxFileContent {
	xml: string;
	hasBom: boolean;
}

export interface MxlxMutationResult {
	error?: string;
	previousXml?: string;
	updatedXml?: string;
}

const BOM_BYTES = Buffer.from([0xef, 0xbb, 0xbf]);
const BINARY_DENIED_MSG =
	'Двоичный макет .mxl нельзя изменить встроенным редактором: используйте внешний редактор 1С:Предприятия или формат 1C:EDT (.mxlx).';

/** Читает XML-текст `.mxlx` с определением UTF-8 BOM. Отклоняет бинарный `.mxl`. */
export async function readMxlxFileText(filePath: string): Promise<MxlxFileContent> {
	const bytes = await fs.readFile(filePath);
	if (isBinaryMxlContent(filePath, bytes)) {
		throw new Error(BINARY_DENIED_MSG);
	}
	const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
	const slice = hasBom ? bytes.subarray(3) : bytes;
	return {
		xml: slice.toString('utf8'),
		hasBom,
	};
}

/** Сохраняет XML-текст `.mxlx`, сохраняя исходный признак UTF-8 BOM. */
export async function writeMxlxFileText(filePath: string, xml: string, hasBom: boolean): Promise<void> {
	const clean = xml.startsWith('\uFEFF') ? xml.slice(1) : xml;
	const payload = Buffer.from(clean, 'utf8');
	const out = hasBom ? Buffer.concat([BOM_BYTES, payload]) : payload;
	await fs.writeFile(filePath, out);
}

/** Выполняет чтение, преобразование и запись `.mxlx`. */
export async function mutateMxlxFile(
	filePath: string,
	transform: (xml: string) => string
): Promise<MxlxMutationResult> {
	try {
		const { xml, hasBom } = await readMxlxFileText(filePath);
		const updatedXml = transform(xml);
		await writeMxlxFileText(filePath, updatedXml, hasBom);
		return { previousXml: xml, updatedXml };
	} catch (error) {
		const msg = error instanceof Error ? error.message.trim() : '';
		return { error: (msg || 'Макет не сохранён.').slice(0, 400) };
	}
}

/** Сохраняет изменение одной ячейки `.mxlx`. Возвращает текст ошибки либо `undefined`. */
export async function saveSpreadsheetCell(
	_context: vscode.ExtensionContext,
	filePath: string,
	edit: SpreadsheetCellEdit,
	_schemaFlag?: string
): Promise<string | undefined> {
	const outcome = await mutateMxlxFile(filePath, (xml) =>
		updateMxlxCellText(xml, edit.row, edit.column, edit.text, {
			parameter: edit.parameter,
		})
	);
	return outcome.error;
}
