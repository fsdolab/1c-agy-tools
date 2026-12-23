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

export interface MxlxFileContent {
	xml: string;
	hasBom: boolean;
}

export interface MxlxMutationResult {
	error?: string;
	previousXml?: string;
	updatedXml?: string;
}

const BINARY_MSG =
	'Двоичный макет .mxl нельзя изменить встроенным редактором: используйте внешний редактор 1С:Предприятия или формат 1C:EDT (.mxlx).';

/** Читает XML-файл табличного документа с учётом BOM. Бросает ошибку для двоичного `.mxl`. */
export async function readMxlxFileText(filePath: string): Promise<MxlxFileContent> {
	const buf = await fs.readFile(filePath);
	if (isBinaryMxlContent(filePath, buf)) {
		throw new Error(BINARY_MSG);
	}
	const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
	return {
		xml: (hasBom ? buf.subarray(3) : buf).toString('utf8'),
		hasBom,
	};
}

/** Атомарно записывает XML-файл табличного документа, сохраняя исходный флаг BOM. */
export async function writeMxlxFileText(filePath: string, xml: string, hasBom: boolean): Promise<void> {
	const clean = xml.startsWith('\uFEFF') ? xml.slice(1) : xml;
	const payload = Buffer.from(clean, 'utf8');
	const out = hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), payload]) : payload;
	await fs.writeFile(filePath, out);
}

/** Читает, применяет чистый XML-мутатор и сохраняет `Template.mxlx`. */
export async function mutateMxlxFile(
	filePath: string,
	transform: (xml: string) => string
): Promise<MxlxMutationResult> {
	try {
		const { xml, hasBom } = await readMxlxFileText(filePath);
		const updated = transform(xml);
		await writeMxlxFileText(filePath, updated, hasBom);
		return { previousXml: xml, updatedXml: updated };
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Макет не сохранён.';
		return { error: (message.trim() || 'Макет не сохранён.').slice(0, 400) };
	}
}

/** Пишет текст ячейки. Возвращает текст ошибки при сбое, иначе `undefined`. */
export async function saveSpreadsheetCell(
	_context: vscode.ExtensionContext,
	filePath: string,
	edit: SpreadsheetCellEdit,
	_schemaFlag?: string
): Promise<string | undefined> {
	const res = await mutateMxlxFile(filePath, (xml) =>
		updateMxlxCellText(xml, edit.row, edit.column, edit.text, {
			parameter: edit.parameter,
		})
	);
	return res.error;
}
