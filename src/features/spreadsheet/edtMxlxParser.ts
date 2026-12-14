import * as path from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { SpreadsheetDto } from './spreadsheetHtml';

type SpreadsheetRow = NonNullable<SpreadsheetDto['rows']>[number];
type SpreadsheetCell = NonNullable<SpreadsheetRow['cells']>[number];
type SpreadsheetColumnSet = NonNullable<SpreadsheetDto['columnSets']>[number];
type SpreadsheetFormat = NonNullable<SpreadsheetDto['formats']>[number];
type SpreadsheetFont = NonNullable<SpreadsheetDto['fonts']>[number];
type SpreadsheetLine = NonNullable<SpreadsheetDto['lines']>[number];
type SpreadsheetMerge = NonNullable<SpreadsheetDto['merges']>[number];
type SpreadsheetArea = NonNullable<SpreadsheetDto['areas']>[number];
type SpreadsheetDrawing = NonNullable<SpreadsheetDto['drawings']>[number];

export interface UpdateMxlxCellOptions {
	parameter?: boolean;
}

const BINARY_TEMPLATE_EXTENSIONS = new Set(['.mxl', '.bin', '.addin']);

const MXLM_PARSER = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	parseTagValue: false,
	parseAttributeValue: false,
	trimValues: false,
});

function emptySpreadsheetDto(): SpreadsheetDto {
	return {
		rowCount: 0,
		rows: [],
		columnSets: [],
		formats: [],
		fonts: [],
		lines: [],
		merges: [],
		areas: [],
		drawings: [],
	};
}

function stripBom(text: string): string {
	return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

/**
 * Определяет, является ли файл/буфер двоичным `.mxl` или другим не-XML бинарным содержимым.
 */
export function isBinaryMxlContent(filePath: string, bufferOrText?: Buffer | string): boolean {
	const ext = path.extname(filePath).toLowerCase();
	if (BINARY_TEMPLATE_EXTENSIONS.has(ext)) {
		return true;
	}
	if (bufferOrText === undefined) {
		return false;
	}
	if (Buffer.isBuffer(bufferOrText)) {
		if (bufferOrText.length === 0) {
			return false;
		}
		const hasUtf8Bom = bufferOrText.length >= 3
			&& bufferOrText[0] === 0xef
			&& bufferOrText[1] === 0xbb
			&& bufferOrText[2] === 0xbf;
		const hasUtf16Bom = bufferOrText.length >= 2
			&& ((bufferOrText[0] === 0xff && bufferOrText[1] === 0xfe)
				|| (bufferOrText[0] === 0xfe && bufferOrText[1] === 0xff));
		const payload = hasUtf8Bom ? bufferOrText.subarray(3) : bufferOrText;
		if (payload.subarray(0, 5).toString('ascii') === 'MOXEL') {
			return true;
		}
		if (!hasUtf16Bom) {
			const probe = payload.subarray(0, Math.min(payload.length, 1024));
			if (probe.includes(0)) {
				return true;
			}
			const head = probe.toString('utf8').trimStart();
			if (head.length > 0 && !head.startsWith('<')) {
				return true;
			}
		}
		return false;
	}
	const clean = stripBom(bufferOrText);
	if (clean.includes('\u0000')) {
		return true;
	}
	const trimmed = clean.trimStart();
	if (trimmed.startsWith('MOXEL')) {
		return true;
	}
	return trimmed.length > 0 && !trimmed.startsWith('<');
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
	if (value === undefined || value === null) {
		return [];
	}
	return Array.isArray(value) ? value : [value];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return undefined;
	}
	return value as Record<string, unknown>;
}

function textOf(value: unknown): string | undefined {
	if (typeof value === 'string') {
		return value;
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	const rec = asRecord(value);
	if (!rec) {
		return undefined;
	}
	if ('#text' in rec) {
		const raw = rec['#text'];
		return raw === undefined || raw === null ? '' : String(raw);
	}
	return undefined;
}

function toFiniteNumber(value: unknown): number | undefined {
	const raw = textOf(value);
	if (raw === undefined) {
		return undefined;
	}
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return undefined;
	}
	const num = Number(trimmed);
	return Number.isFinite(num) ? num : undefined;
}

function toInt(value: unknown): number | undefined {
	const num = toFiniteNumber(value);
	return num === undefined ? undefined : Math.trunc(num);
}

function toPositiveNumber(value: unknown): number | undefined {
	const num = toFiniteNumber(value);
	return num !== undefined && num > 0 ? num : undefined;
}

function extractTlText(tlNode: unknown): string {
	const rec = asRecord(tlNode);
	if (!rec) {
		return textOf(tlNode) ?? '';
	}
	const items = asArray(rec['v8:item'] ?? rec.item)
		.map((item) => asRecord(item))
		.filter((item): item is Record<string, unknown> => item !== undefined);
	if (items.length === 0) {
		return '';
	}
	const ruItem = items.find((item) => (textOf(item['v8:lang'] ?? item.lang) ?? '').trim().toLowerCase() === 'ru');
	const chosen = ruItem ?? items[0];
	return textOf(chosen['v8:content'] ?? chosen.content) ?? '';
}

/**
 * Разбирает XML табличного документа 1C:EDT (`Template.mxlx`) в `SpreadsheetDto`.
 */
export function parseMxlxDocument(xml: string): SpreadsheetDto {
	const cleaned = stripBom(xml).trim();
	if (cleaned.length === 0) {
		return emptySpreadsheetDto();
	}
	if (XMLValidator.validate(cleaned) !== true) {
		return emptySpreadsheetDto();
	}
	let parsed: Record<string, unknown>;
	try {
		const raw = MXLM_PARSER.parse(cleaned) as unknown;
		const rec = asRecord(raw);
		if (!rec) {
			return emptySpreadsheetDto();
		}
		parsed = rec;
	} catch {
		return emptySpreadsheetDto();
	}

	const doc = asRecord(parsed.document);
	if (!doc) {
		return emptySpreadsheetDto();
	}

	const lines: SpreadsheetLine[] = [];
	for (const rawLine of asArray(doc.line)) {
		const lineRec = asRecord(rawLine);
		if (!lineRec) {
			continue;
		}
		const styleRaw = textOf(lineRec['v8ui:style'] ?? lineRec.style);
		const style = styleRaw ? styleRaw.trim().toLowerCase() : undefined;
		const width = toFiniteNumber(lineRec['@_width']);
		const entry: SpreadsheetLine = {};
		if (style) {
			entry.style = style;
		}
		if (width !== undefined) {
			entry.width = width;
		}
		lines.push(entry);
	}

	const fonts: SpreadsheetFont[] = [];
	for (const rawFont of asArray(doc.font)) {
		const fontRec = asRecord(rawFont);
		if (!fontRec) {
			continue;
		}
		const faceRaw = typeof fontRec['@_faceName'] === 'string' ? fontRec['@_faceName'] : undefined;
		const sizePt = toPositiveNumber(fontRec['@_height']);
		const entry: SpreadsheetFont = {
			bold: fontRec['@_bold'] === 'true',
			italic: fontRec['@_italic'] === 'true',
			underline: fontRec['@_underline'] === 'true',
			strikeout: fontRec['@_strikeout'] === 'true',
		};
		if (faceRaw && faceRaw.length > 0) {
			entry.face = faceRaw;
		}
		if (sizePt !== undefined) {
			entry.sizePt = sizePt;
		}
		fonts.push(entry);
	}

	const formats: SpreadsheetFormat[] = [];
	const parameterFormats = new Set<number>();
	const rawFormats = asArray(doc.format);
	for (let idx = 0; idx < rawFormats.length; idx += 1) {
		const fmtRec = asRecord(rawFormats[idx]);
		if (!fmtRec) {
			formats.push({});
			continue;
		}
		const oneBasedIndex = idx + 1;
		const fillType = textOf(fmtRec.fillType)?.trim();
		if (fillType === 'Parameter') {
			parameterFormats.add(oneBasedIndex);
		}

		const fmt: SpreadsheetFormat = {};
		const fontIdx = toInt(fmtRec.font);
		if (fontIdx !== undefined && fontIdx >= 0) {
			fmt.font = fontIdx;
		}

		const allBorder = toInt(fmtRec.border);
		if (allBorder !== undefined && allBorder >= 0) {
			fmt.leftBorder = allBorder;
			fmt.topBorder = allBorder;
			fmt.rightBorder = allBorder;
			fmt.bottomBorder = allBorder;
		}
		const leftBorder = toInt(fmtRec.leftBorder);
		if (leftBorder !== undefined && leftBorder >= 0) {
			fmt.leftBorder = leftBorder;
		}
		const topBorder = toInt(fmtRec.topBorder);
		if (topBorder !== undefined && topBorder >= 0) {
			fmt.topBorder = topBorder;
		}
		const rightBorder = toInt(fmtRec.rightBorder);
		if (rightBorder !== undefined && rightBorder >= 0) {
			fmt.rightBorder = rightBorder;
		}
		const bottomBorder = toInt(fmtRec.bottomBorder);
		if (bottomBorder !== undefined && bottomBorder >= 0) {
			fmt.bottomBorder = bottomBorder;
		}

		const height = toPositiveNumber(fmtRec.height);
		if (height !== undefined) {
			fmt.height = height;
		}
		const width = toPositiveNumber(fmtRec.width);
		if (width !== undefined) {
			fmt.width = width;
		}
		const hAlign = textOf(fmtRec.horizontalAlignment)?.trim().toLowerCase();
		if (hAlign) {
			fmt.hAlign = hAlign;
		}
		const vAlign = textOf(fmtRec.verticalAlignment)?.trim().toLowerCase();
		if (vAlign) {
			fmt.vAlign = vAlign;
		}
		if (textOf(fmtRec.textPlacement)?.trim() === 'Wrap') {
			fmt.wrap = true;
		}
		formats.push(fmt);
	}

	const columnSets: SpreadsheetColumnSet[] = [];
	for (const rawCols of asArray(doc.columns)) {
		const colsRec = asRecord(rawCols);
		if (!colsRec) {
			continue;
		}
		const id = textOf(colsRec.id)?.trim() || undefined;
		const size = toInt(colsRec.size);
		const columns: Array<{ column?: number; formatIndex?: number }> = [];
		for (const rawItem of asArray(colsRec.columnsItem)) {
			const itemRec = asRecord(rawItem);
			if (!itemRec) {
				continue;
			}
			const colIdx = toInt(itemRec.index);
			if (colIdx === undefined) {
				continue;
			}
			const colObj = asRecord(itemRec.column);
			const formatIndex = toInt(colObj?.formatIndex);
			const colEntry: { column?: number; formatIndex?: number } = { column: colIdx };
			if (formatIndex !== undefined) {
				colEntry.formatIndex = formatIndex;
			}
			columns.push(colEntry);
		}
		const setEntry: SpreadsheetColumnSet = { columns };
		if (id !== undefined) {
			setEntry.id = id;
		}
		if (size !== undefined) {
			setEntry.size = size;
		}
		columnSets.push(setEntry);
	}

	const rows: SpreadsheetRow[] = [];
	let maxExpandedRowIndex = -1;
	for (const rawRowItem of asArray(doc.rowsItem)) {
		const itemRec = asRecord(rawRowItem);
		if (!itemRec) {
			continue;
		}
		const fromIndex = toInt(itemRec.index);
		if (fromIndex === undefined || fromIndex < 0) {
			continue;
		}
		const toIndexRaw = toInt(itemRec.indexTo);
		const toIndex = toIndexRaw !== undefined && toIndexRaw >= fromIndex ? toIndexRaw : undefined;
		const rowRec = asRecord(itemRec.row);
		const columnsId = textOf(rowRec?.columnsID)?.trim() || undefined;
		const rowFormatIndex = toInt(rowRec?.formatIndex);
		const parsedCells: SpreadsheetCell[] = [];
		let prevCol = -1;
		for (const rawOuterCell of asArray(rowRec?.c)) {
			const outerRec = asRecord(rawOuterCell);
			if (!outerRec) {
				continue;
			}
			const explicitCol = toInt(outerRec.i);
			const column = explicitCol !== undefined ? explicitCol : prevCol + 1;
			prevCol = column;

			const innerRec = asRecord(outerRec.c);
			const cell: SpreadsheetCell = { column, text: '' };
			if (innerRec) {
				const fmtIdx = toInt(innerRec.f);
				if (fmtIdx !== undefined && fmtIdx > 0) {
					cell.formatIndex = fmtIdx;
				}
				const detail = textOf(innerRec.detailParameter);
				if (detail !== undefined && detail.length > 0) {
					cell.detail = detail;
				}
				if (innerRec.parameter !== undefined) {
					cell.parameter = true;
					cell.text = textOf(innerRec.parameter) ?? '';
				} else if (innerRec.pictureParameter !== undefined) {
					cell.parameter = true;
					cell.text = textOf(innerRec.pictureParameter) ?? '';
				} else if (innerRec.tl !== undefined) {
					cell.text = extractTlText(innerRec.tl);
					if (fmtIdx !== undefined && parameterFormats.has(fmtIdx)) {
						cell.parameter = true;
					}
				} else if (innerRec.v !== undefined) {
					cell.text = textOf(innerRec.v) ?? '';
				}
			}
			parsedCells.push(cell);
		}

		if (toIndex !== undefined) {
			for (let r = fromIndex; r <= toIndex; r += 1) {
				maxExpandedRowIndex = Math.max(maxExpandedRowIndex, r);
				const expanded: SpreadsheetRow = {
					index: r,
					sourceIndex: fromIndex,
					cells: parsedCells.map((cell) => ({ ...cell })),
				};
				if (rowFormatIndex !== undefined && rowFormatIndex > 0) {
					expanded.formatIndex = rowFormatIndex;
				}
				if (columnsId !== undefined) {
					expanded.columnsId = columnsId;
				}
				rows.push(expanded);
			}
		} else {
			maxExpandedRowIndex = Math.max(maxExpandedRowIndex, fromIndex);
			const rowEntry: SpreadsheetRow = {
				index: fromIndex,
				cells: parsedCells,
			};
			if (rowFormatIndex !== undefined && rowFormatIndex > 0) {
				rowEntry.formatIndex = rowFormatIndex;
			}
			if (columnsId !== undefined) {
				rowEntry.columnsId = columnsId;
			}
			rows.push(rowEntry);
		}
	}

	const merges: SpreadsheetMerge[] = [];
	for (const rawMerge of asArray(doc.merge)) {
		const mergeRec = asRecord(rawMerge);
		if (!mergeRec) {
			continue;
		}
		const row = toInt(mergeRec.r);
		const column = toInt(mergeRec.c);
		if (row === undefined || column === undefined) {
			continue;
		}
		const h = toInt(mergeRec.h) ?? 0;
		const w = toInt(mergeRec.w) ?? 0;
		const columnsId = textOf(mergeRec.columnsID)?.trim() || undefined;
		const mergeEntry: SpreadsheetMerge = {
			row,
			column,
			rowSpan: h + 1,
			colSpan: w + 1,
		};
		if (columnsId !== undefined) {
			mergeEntry.columnsId = columnsId;
		}
		merges.push(mergeEntry);
	}

	const areas: SpreadsheetArea[] = [];
	const drawingNames = new Map<string, string>();
	for (const rawNamed of asArray(doc.namedItem)) {
		const namedRec = asRecord(rawNamed);
		if (!namedRec) {
			continue;
		}
		const xsiType = typeof namedRec['@_xsi:type'] === 'string' ? namedRec['@_xsi:type'] : '';
		const name = textOf(namedRec.name);
		if (xsiType === 'NamedItemDrawing' || namedRec.drawingID !== undefined) {
			const drawingId = textOf(namedRec.drawingID)?.trim();
			if (drawingId && name) {
				drawingNames.set(drawingId, name);
			}
			continue;
		}
		if (xsiType === 'NamedItemCells' || namedRec.area !== undefined) {
			const areaRec = asRecord(namedRec.area);
			if (!areaRec) {
				continue;
			}
			const kind = textOf(areaRec.type)?.trim().toLowerCase();
			const beginRow = toInt(areaRec.beginRow);
			const endRow = toInt(areaRec.endRow);
			const beginColumn = toInt(areaRec.beginColumn);
			const endColumn = toInt(areaRec.endColumn);
			const areaEntry: SpreadsheetArea = {};
			if (name !== undefined) {
				areaEntry.name = name;
			}
			if (kind) {
				areaEntry.kind = kind;
			}
			if (beginRow !== undefined) {
				areaEntry.beginRow = beginRow;
			}
			if (endRow !== undefined) {
				areaEntry.endRow = endRow;
			}
			if (beginColumn !== undefined) {
				areaEntry.beginColumn = beginColumn;
			}
			if (endColumn !== undefined) {
				areaEntry.endColumn = endColumn;
			}
			areas.push(areaEntry);
		}
	}

	const drawings: SpreadsheetDrawing[] = [];
	for (const rawDrawing of asArray(doc.drawing)) {
		const drawRec = asRecord(rawDrawing);
		if (!drawRec) {
			continue;
		}
		const row = toInt(drawRec.beginRow);
		const column = toInt(drawRec.beginColumn);
		if (row === undefined || column === undefined) {
			continue;
		}
		const id = textOf(drawRec.id)?.trim();
		const drawingType = textOf(drawRec.drawingType)?.trim();
		const label = (id ? drawingNames.get(id) : undefined) ?? drawingType;
		const drawingEntry: SpreadsheetDrawing = { row, column };
		if (label) {
			drawingEntry.label = label;
		}
		drawings.push(drawingEntry);
	}

	const declaredHeight = toInt(doc.height) ?? 0;
	const rowCount = Math.max(declaredHeight, maxExpandedRowIndex + 1, 0);

	return {
		rowCount,
		rows,
		columnSets,
		formats,
		fonts,
		lines,
		merges,
		areas,
		drawings,
	};
}

interface XmlElementSpan {
	tagName: string;
	start: number;
	openEnd: number;
	closeStart: number;
	end: number;
	selfClosing: boolean;
}

function escapeXmlText(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function findTagCloseBracket(xml: string, from: number): number {
	let quote: string | undefined;
	for (let i = from; i < xml.length; i += 1) {
		const ch = xml[i];
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '>') {
			return i;
		}
	}
	return -1;
}

function skipSpecialXmlNode(xml: string, pos: number): number {
	if (xml.startsWith('<!--', pos)) {
		const end = xml.indexOf('-->', pos + 4);
		return end < 0 ? xml.length : end + 3;
	}
	if (xml.startsWith('<![CDATA[', pos)) {
		const end = xml.indexOf(']]>', pos + 9);
		return end < 0 ? xml.length : end + 3;
	}
	if (xml.startsWith('<?', pos)) {
		const end = xml.indexOf('?>', pos + 2);
		return end < 0 ? xml.length : end + 2;
	}
	if (xml.startsWith('<!', pos)) {
		const end = findTagCloseBracket(xml, pos + 2);
		return end < 0 ? xml.length : end + 1;
	}
	return -1;
}

function scanDirectChildren(xml: string, bodyStart: number, bodyEnd: number): XmlElementSpan[] {
	const result: XmlElementSpan[] = [];
	let pos = bodyStart;
	while (pos < bodyEnd) {
		const lt = xml.indexOf('<', pos);
		if (lt < 0 || lt >= bodyEnd) {
			break;
		}
		if (xml.startsWith('</', lt)) {
			break;
		}
		const skipped = skipSpecialXmlNode(xml, lt);
		if (skipped >= 0) {
			pos = skipped;
			continue;
		}
		const nameMatch = /^<([A-Za-z_:][A-Za-z0-9_.:-]*)/.exec(xml.slice(lt, bodyEnd));
		if (!nameMatch) {
			pos = lt + 1;
			continue;
		}
		const tagName = nameMatch[1];
		const gt = findTagCloseBracket(xml, lt + 1 + tagName.length);
		if (gt < 0 || gt >= bodyEnd) {
			break;
		}
		const openEnd = gt + 1;
		if (xml[gt - 1] === '/') {
			result.push({
				tagName,
				start: lt,
				openEnd,
				closeStart: openEnd,
				end: openEnd,
				selfClosing: true,
			});
			pos = openEnd;
			continue;
		}

		let depth = 1;
		let scan = openEnd;
		let closeStart = bodyEnd;
		let end = bodyEnd;
		while (scan < bodyEnd) {
			const nextLt = xml.indexOf('<', scan);
			if (nextLt < 0 || nextLt >= bodyEnd) {
				break;
			}
			const nextSkipped = skipSpecialXmlNode(xml, nextLt);
			if (nextSkipped >= 0) {
				scan = nextSkipped;
				continue;
			}
			if (xml.startsWith('</', nextLt)) {
				const closeGt = findTagCloseBracket(xml, nextLt + 2);
				if (closeGt < 0 || closeGt >= bodyEnd) {
					break;
				}
				depth -= 1;
				if (depth === 0) {
					closeStart = nextLt;
					end = closeGt + 1;
					break;
				}
				scan = closeGt + 1;
				continue;
			}
			const innerGt = findTagCloseBracket(xml, nextLt + 1);
			if (innerGt < 0 || innerGt >= bodyEnd) {
				break;
			}
			if (xml[innerGt - 1] !== '/') {
				depth += 1;
			}
			scan = innerGt + 1;
		}

		result.push({
			tagName,
			start: lt,
			openEnd,
			closeStart,
			end,
			selfClosing: false,
		});
		pos = end;
	}
	return result;
}

function innerXmlOf(xml: string, span: XmlElementSpan): string {
	return span.selfClosing ? '' : xml.slice(span.openEnd, span.closeStart);
}

function findDirectChild(xml: string, parent: XmlElementSpan, tagName: string): XmlElementSpan | undefined {
	if (parent.selfClosing) {
		return undefined;
	}
	return scanDirectChildren(xml, parent.openEnd, parent.closeStart).find((child) => child.tagName === tagName);
}

function findDocumentSpan(xml: string): XmlElementSpan | undefined {
	const top = scanDirectChildren(xml, 0, xml.length);
	return top.find((span) => span.tagName === 'document');
}

function detectEol(xml: string): string {
	return xml.includes('\r\n') ? '\r\n' : '\n';
}

function detectIndentBefore(xml: string, offset: number, fallback: string): string {
	const lineStart = xml.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
	const prefix = xml.slice(lineStart, offset);
	return /^[ \t]*$/.test(prefix) ? prefix : fallback;
}

function detectIndentUnit(xml: string): string {
	if (/\n\t</.test(xml)) {
		return '\t';
	}
	const match = /\n( +)</.exec(xml);
	return match ? match[1] : '\t';
}

function replaceSpan(xml: string, start: number, end: number, replacement: string): string {
	return `${xml.slice(0, start)}${replacement}${xml.slice(end)}`;
}

function rewriteRowsItemRange(rowsItemXml: string, newIndex: number, newIndexTo?: number): string {
	const children = scanDirectChildren(rowsItemXml, 0, rowsItemXml.length);
	const root = children.find((c) => c.tagName === 'rowsItem');
	if (!root || root.selfClosing) {
		return rowsItemXml;
	}
	const direct = scanDirectChildren(rowsItemXml, root.openEnd, root.closeStart);
	const indexToSpan = direct.find((c) => c.tagName === 'indexTo');
	let out = rowsItemXml;

	if (indexToSpan && newIndexTo === undefined) {
		const lineStart = out.lastIndexOf('\n', indexToSpan.start - 1);
		const removeStart = lineStart >= 0 && /^[ \t]*$/.test(out.slice(lineStart + 1, indexToSpan.start))
			? (out[lineStart - 1] === '\r' ? lineStart - 1 : lineStart)
			: indexToSpan.start;
		out = replaceSpan(out, removeStart, indexToSpan.end, '');
	} else if (indexToSpan && newIndexTo !== undefined) {
		out = replaceSpan(out, indexToSpan.start, indexToSpan.end, `<indexTo>${newIndexTo}</indexTo>`);
	}

	const refreshedDirect = scanDirectChildren(
		out,
		root.openEnd,
		root.closeStart + (out.length - rowsItemXml.length)
	);
	const refreshedIndex = refreshedDirect.find((c) => c.tagName === 'index');
	if (refreshedIndex) {
		let result = replaceSpan(out, refreshedIndex.start, refreshedIndex.end, `<index>${newIndex}</index>`);
		if (!indexToSpan && newIndexTo !== undefined) {
			const eol = detectEol(result);
			const indent = detectIndentBefore(result, refreshedIndex.start, '\t\t');
			const afterIndex = refreshedIndex.start + `<index>${newIndex}</index>`.length;
			result = replaceSpan(result, afterIndex, afterIndex, `${eol}${indent}<indexTo>${newIndexTo}</indexTo>`);
		}
		return result;
	}
	return out;
}

function buildValueFragment(newText: string, asParameter: boolean): string {
	const escaped = escapeXmlText(newText);
	if (asParameter) {
		return `<parameter>${escaped}</parameter>`;
	}
	return `<tl><v8:item><v8:lang>ru</v8:lang><v8:content>${escaped}</v8:content></v8:item></tl>`;
}

function updateInnerCellXml(
	xml: string,
	innerCell: XmlElementSpan,
	newText: string,
	options?: UpdateMxlxCellOptions
): string {
	const escaped = escapeXmlText(newText);
	if (innerCell.selfClosing) {
		const frag = buildValueFragment(newText, options?.parameter === true);
		return replaceSpan(xml, innerCell.start, innerCell.end, `<c>${frag}</c>`);
	}

	const children = scanDirectChildren(xml, innerCell.openEnd, innerCell.closeStart);
	const paramSpan = children.find((c) => c.tagName === 'parameter');
	const tlSpan = children.find((c) => c.tagName === 'tl');
	const vSpan = children.find((c) => c.tagName === 'v');

	if (paramSpan && options?.parameter !== false) {
		return replaceSpan(xml, paramSpan.start, paramSpan.end, `<parameter>${escaped}</parameter>`);
	}

	if (options?.parameter === true) {
		if (paramSpan) {
			return replaceSpan(xml, paramSpan.start, paramSpan.end, `<parameter>${escaped}</parameter>`);
		}
		const targetToReplace = tlSpan ?? vSpan;
		if (targetToReplace) {
			return replaceSpan(xml, targetToReplace.start, targetToReplace.end, `<parameter>${escaped}</parameter>`);
		}
		const eol = detectEol(xml);
		const unit = detectIndentUnit(xml);
		const closeIndent = detectIndentBefore(xml, innerCell.closeStart, '\t\t\t\t');
		const childIndent = children.length > 0
			? detectIndentBefore(xml, children[0].start, `${closeIndent}${unit}`)
			: `${closeIndent}${unit}`;
		const extraIndent = childIndent.startsWith(closeIndent) ? childIndent.slice(closeIndent.length) : unit;
		const hasNewline = xml.slice(innerCell.openEnd, innerCell.closeStart).includes('\n');
		const insert = !hasNewline
			? `<parameter>${escaped}</parameter>`
			: `${extraIndent}<parameter>${escaped}</parameter>${eol}${closeIndent}`;
		return replaceSpan(xml, innerCell.closeStart, innerCell.closeStart, insert);
	}

	if (paramSpan && options?.parameter === false) {
		const frag = buildValueFragment(newText, false);
		return replaceSpan(xml, paramSpan.start, paramSpan.end, frag);
	}

	if (tlSpan) {
		if (tlSpan.selfClosing) {
			return replaceSpan(xml, tlSpan.start, tlSpan.end, buildValueFragment(newText, false));
		}
		const tlChildren = scanDirectChildren(xml, tlSpan.openEnd, tlSpan.closeStart);
		const items = tlChildren.filter((c) => c.tagName === 'v8:item' || c.tagName === 'item');
		if (items.length === 0) {
			return replaceSpan(
				xml,
				tlSpan.openEnd,
				tlSpan.closeStart,
				`<v8:item><v8:lang>ru</v8:lang><v8:content>${escaped}</v8:content></v8:item>`
			);
		}
		const ruItem = items.find((item) => {
			const lang = findDirectChild(xml, item, 'v8:lang') ?? findDirectChild(xml, item, 'lang');
			return lang ? innerXmlOf(xml, lang).trim().toLowerCase() === 'ru' : false;
		}) ?? items[0];
		const contentSpan = findDirectChild(xml, ruItem, 'v8:content') ?? findDirectChild(xml, ruItem, 'content');
		if (contentSpan) {
			const tagName = contentSpan.tagName;
			return replaceSpan(xml, contentSpan.start, contentSpan.end, `<${tagName}>${escaped}</${tagName}>`);
		}
		return replaceSpan(xml, ruItem.closeStart, ruItem.closeStart, `<v8:content>${escaped}</v8:content>`);
	}

	if (vSpan) {
		const openTag = xml.slice(vSpan.start, vSpan.openEnd);
		if (vSpan.selfClosing) {
			const expandedOpen = `${openTag.slice(0, -2)}>`;
			return replaceSpan(xml, vSpan.start, vSpan.end, `${expandedOpen}${escaped}</${vSpan.tagName}>`);
		}
		return replaceSpan(xml, vSpan.openEnd, vSpan.closeStart, escaped);
	}

	const frag = buildValueFragment(newText, false);
	const eol = detectEol(xml);
	const unit = detectIndentUnit(xml);
	const closeIndent = detectIndentBefore(xml, innerCell.closeStart, '\t\t\t\t');
	const childIndent = children.length > 0
		? detectIndentBefore(xml, children[0].start, `${closeIndent}${unit}`)
		: `${closeIndent}${unit}`;
	const extraIndent = childIndent.startsWith(closeIndent) ? childIndent.slice(closeIndent.length) : unit;
	if (innerCell.openEnd === innerCell.closeStart || !xml.slice(innerCell.openEnd, innerCell.closeStart).includes('\n')) {
		return replaceSpan(xml, innerCell.closeStart, innerCell.closeStart, frag);
	}
	return replaceSpan(
		xml,
		innerCell.closeStart,
		innerCell.closeStart,
		`${extraIndent}${frag}${eol}${closeIndent}`
	);
}

function updateRowWithCell(
	xml: string,
	rowSpan: XmlElementSpan,
	col: number,
	newText: string,
	options?: UpdateMxlxCellOptions
): string {
	const eol = detectEol(xml);
	const unit = detectIndentUnit(xml);
	if (rowSpan.selfClosing) {
		const rowIndent = detectIndentBefore(xml, rowSpan.start, '\t\t');
		const cellIndent = `${rowIndent}${unit}`;
		const frag = buildValueFragment(newText, options?.parameter === true);
		const expanded = `<row>${eol}${cellIndent}<c><i>${col}</i><c>${frag}</c></c>${eol}${rowIndent}</row>`;
		return replaceSpan(xml, rowSpan.start, rowSpan.end, expanded);
	}

	let work = xml;
	let currentRow = rowSpan;
	const emptySpan = findDirectChild(work, currentRow, 'empty');
	if (emptySpan) {
		const lineStart = work.lastIndexOf('\n', emptySpan.start - 1);
		const removeStart = lineStart >= 0 && /^[ \t]*$/.test(work.slice(lineStart + 1, emptySpan.start))
			? (work[lineStart - 1] === '\r' ? lineStart - 1 : lineStart)
			: emptySpan.start;
		work = replaceSpan(work, removeStart, emptySpan.end, '');
		const delta = work.length - xml.length;
		currentRow = {
			...currentRow,
			closeStart: currentRow.closeStart + delta,
			end: currentRow.end + delta,
		};
	}

	const rowChildren = scanDirectChildren(work, currentRow.openEnd, currentRow.closeStart);
	const cellSpans = rowChildren.filter((c) => c.tagName === 'c');
	let prevCol = -1;
	const resolvedCells: Array<{ span: XmlElementSpan; col: number; hasExplicitI: boolean }> = [];
	for (const cellSpan of cellSpans) {
		const iSpan = findDirectChild(work, cellSpan, 'i');
		const explicit = iSpan ? toInt(innerXmlOf(work, iSpan)) : undefined;
		const cellCol = explicit !== undefined ? explicit : prevCol + 1;
		prevCol = cellCol;
		resolvedCells.push({ span: cellSpan, col: cellCol, hasExplicitI: explicit !== undefined });
	}

	const existing = resolvedCells.find((item) => item.col === col);
	if (existing) {
		if (existing.span.selfClosing) {
			const frag = buildValueFragment(newText, options?.parameter === true);
			return replaceSpan(work, existing.span.start, existing.span.end, `<c><i>${col}</i><c>${frag}</c></c>`);
		}
		const innerCell = findDirectChild(work, existing.span, 'c');
		if (innerCell) {
			return updateInnerCellXml(work, innerCell, newText, options);
		}
		const frag = buildValueFragment(newText, options?.parameter === true);
		return replaceSpan(work, existing.span.closeStart, existing.span.closeStart, `<c>${frag}</c>`);
	}

	// Вставляем новую ячейку в отсортированном порядке колонок.
	const nextEntry = resolvedCells.find((item) => item.col > col);
	const frag = buildValueFragment(newText, options?.parameter === true);
	const newCellXml = `<c><i>${col}</i><c>${frag}</c></c>`;
	const rowIndent = detectIndentBefore(work, currentRow.start, '\t\t');
	const cellIndent = resolvedCells.length > 0
		? detectIndentBefore(work, resolvedCells[0].span.start, `${rowIndent}${unit}`)
		: `${rowIndent}${unit}`;

	if (nextEntry) {
		let updated = work;
		if (!nextEntry.hasExplicitI && !nextEntry.span.selfClosing) {
			updated = replaceSpan(
				updated,
				nextEntry.span.openEnd,
				nextEntry.span.openEnd,
				`<i>${nextEntry.col}</i>`
			);
		}
		return replaceSpan(
			updated,
			nextEntry.span.start,
			nextEntry.span.start,
			`${newCellXml}${eol}${cellIndent}`
		);
	}

	const closeIndent = detectIndentBefore(work, currentRow.closeStart, rowIndent);
	const hasContentNewline = work.slice(currentRow.openEnd, currentRow.closeStart).includes('\n');
	if (!hasContentNewline) {
		return replaceSpan(
			work,
			currentRow.closeStart,
			currentRow.closeStart,
			`${eol}${cellIndent}${newCellXml}${eol}${closeIndent}`
		);
	}
	return replaceSpan(
		work,
		currentRow.closeStart,
		currentRow.closeStart,
		`${unit}${newCellXml}${eol}${closeIndent}`
	);
}

function updateDocumentDimensions(xml: string, row: number, col: number): string {
	const doc = findDocumentSpan(xml);
	if (!doc || doc.selfClosing) {
		return xml;
	}
	let out = xml;
	const children = scanDirectChildren(out, doc.openEnd, doc.closeStart);
	const heightSpan = children.find((c) => c.tagName === 'height');
	if (heightSpan) {
		const currentHeight = toInt(innerXmlOf(out, heightSpan));
		if (currentHeight !== undefined && row + 1 > currentHeight) {
			out = replaceSpan(out, heightSpan.openEnd, heightSpan.closeStart, String(row + 1));
		}
	}
	const refreshedDoc = findDocumentSpan(out);
	if (refreshedDoc && !refreshedDoc.selfClosing) {
		const refreshedChildren = scanDirectChildren(out, refreshedDoc.openEnd, refreshedDoc.closeStart);
		const widthSpan = refreshedChildren.find((c) => c.tagName === 'width');
		if (widthSpan) {
			const currentWidth = toInt(innerXmlOf(out, widthSpan));
			if (currentWidth !== undefined && col + 1 > currentWidth) {
				out = replaceSpan(out, widthSpan.openEnd, widthSpan.closeStart, String(col + 1));
			}
		}
	}
	return out;
}

/**
 * Точечно обновляет или добавляет текст ячейки `(row, col)` в `Template.mxlx`,
 * сохраняя декларацию XML, пространства имён, комментарии, оформление и прочие элементы.
 */
export function updateMxlxCellText(
	xml: string,
	row: number,
	col: number,
	newText: string,
	options?: UpdateMxlxCellOptions
): string {
	if (!Number.isInteger(row) || row < 0) {
		throw new Error(`Некорректный индекс строки: ${row}`);
	}
	if (!Number.isInteger(col) || col < 0) {
		throw new Error(`Некорректный индекс колонки: ${col}`);
	}

	const hasBom = xml.startsWith('\uFEFF');
	let body = stripBom(xml);
	const doc = findDocumentSpan(body);
	if (!doc) {
		throw new Error('В файле макета отсутствует корневой элемент <document>.');
	}

	const eol = detectEol(body);
	const unit = detectIndentUnit(body);

	if (doc.selfClosing) {
		const docIndent = detectIndentBefore(body, doc.start, '');
		const riIndent = `${docIndent}${unit}`;
		const rowIndent = `${riIndent}${unit}`;
		const cellIndent = `${rowIndent}${unit}`;
		const openTag = `${body.slice(doc.start, doc.end - 2)}>`;
		const frag = buildValueFragment(newText, options?.parameter === true);
		const newDoc = `${openTag}${eol}`
			+ `${riIndent}<rowsItem>${eol}`
			+ `${rowIndent}<index>${row}</index>${eol}`
			+ `${rowIndent}<row>${eol}`
			+ `${cellIndent}<c><i>${col}</i><c>${frag}</c></c>${eol}`
			+ `${rowIndent}</row>${eol}`
			+ `${riIndent}</rowsItem>${eol}`
			+ `${docIndent}</document>`;
		const result = replaceSpan(body, doc.start, doc.end, newDoc);
		return hasBom ? `\uFEFF${result}` : result;
	}

	const docChildren = scanDirectChildren(body, doc.openEnd, doc.closeStart);
	const rowItems: Array<{ span: XmlElementSpan; from: number; to: number }> = [];
	for (const child of docChildren) {
		if (child.tagName !== 'rowsItem') {
			continue;
		}
		const idxSpan = findDirectChild(body, child, 'index');
		const from = idxSpan ? toInt(innerXmlOf(body, idxSpan)) : undefined;
		if (from === undefined) {
			continue;
		}
		const idxToSpan = findDirectChild(body, child, 'indexTo');
		const toRaw = idxToSpan ? toInt(innerXmlOf(body, idxToSpan)) : undefined;
		const to = toRaw !== undefined && toRaw >= from ? toRaw : from;
		rowItems.push({ span: child, from, to });
	}

	const matching = rowItems.find((item) => row >= item.from && row <= item.to);
	if (matching) {
		if (matching.from < matching.to) {
			// Разбиваем диапазон `<index>..<indexTo>` вокруг целевой строки, не затрагивая соседей.
			const originalText = body.slice(matching.span.start, matching.span.end);
			const indent = detectIndentBefore(body, matching.span.start, unit);
			const parts: string[] = [];
			if (row > matching.from) {
				parts.push(rewriteRowsItemRange(originalText, matching.from, row - 1 > matching.from ? row - 1 : undefined));
			}
			const targetIndexInParts = parts.length;
			parts.push(rewriteRowsItemRange(originalText, row, undefined));
			if (row < matching.to) {
				parts.push(rewriteRowsItemRange(originalText, row + 1, matching.to > row + 1 ? matching.to : undefined));
			}
			const targetBlock = parts[targetIndexInParts];
			const targetBlockDoc = scanDirectChildren(targetBlock, 0, targetBlock.length)[0];
			const targetRowSpan = targetBlockDoc ? findDirectChild(targetBlock, targetBlockDoc, 'row') : undefined;
			if (!targetRowSpan) {
				throw new Error(`В строке ${row} отсутствует элемент <row>.`);
			}
			parts[targetIndexInParts] = updateRowWithCell(targetBlock, targetRowSpan, col, newText, options);
			body = replaceSpan(body, matching.span.start, matching.span.end, parts.join(`${eol}${indent}`));
		} else {
			const rowSpan = findDirectChild(body, matching.span, 'row');
			if (!rowSpan) {
				const riIndent = detectIndentBefore(body, matching.span.start, unit);
				const rowIndent = `${riIndent}${unit}`;
				const cellIndent = `${rowIndent}${unit}`;
				const frag = buildValueFragment(newText, options?.parameter === true);
				const rowBlock = `${rowIndent}<row>${eol}${cellIndent}<c><i>${col}</i><c>${frag}</c></c>${eol}${rowIndent}</row>${eol}${riIndent}`;
				body = replaceSpan(body, matching.span.closeStart, matching.span.closeStart, rowBlock);
			} else {
				body = updateRowWithCell(body, rowSpan, col, newText, options);
			}
		}
	} else {
		const frag = buildValueFragment(newText, options?.parameter === true);
		const afterItem = rowItems.find((item) => item.from > row);
		const lastItem = rowItems[rowItems.length - 1];
		let riIndent = unit;
		let insertOffset: number;
		let prefixNewline = '';
		let suffixNewline = eol;

		if (afterItem) {
			riIndent = detectIndentBefore(body, afterItem.span.start, unit);
			insertOffset = afterItem.span.start;
			suffixNewline = `${eol}${riIndent}`;
		} else if (lastItem) {
			riIndent = detectIndentBefore(body, lastItem.span.start, unit);
			insertOffset = lastItem.span.end;
			prefixNewline = `${eol}${riIndent}`;
			suffixNewline = '';
		} else {
			const anchor = docChildren.find((c) => c.tagName !== 'languageSettings' && c.tagName !== 'columns');
			if (anchor) {
				riIndent = detectIndentBefore(body, anchor.start, unit);
				insertOffset = anchor.start;
				suffixNewline = `${eol}${riIndent}`;
			} else {
				const docIndent = detectIndentBefore(body, doc.closeStart, '');
				riIndent = `${docIndent}${unit}`;
				insertOffset = doc.closeStart;
				prefixNewline = body.slice(doc.openEnd, doc.closeStart).includes('\n') ? unit : `${eol}${riIndent}`;
				suffixNewline = `${eol}${docIndent}`;
			}
		}

		const rowIndent = `${riIndent}${unit}`;
		const cellIndent = `${rowIndent}${unit}`;
		const newRowsItem = `${prefixNewline}<rowsItem>${eol}`
			+ `${rowIndent}<index>${row}</index>${eol}`
			+ `${rowIndent}<row>${eol}`
			+ `${cellIndent}<c><i>${col}</i><c>${frag}</c></c>${eol}`
			+ `${rowIndent}</row>${eol}`
			+ `${riIndent}</rowsItem>${suffixNewline}`;
		body = replaceSpan(body, insertOffset, insertOffset, newRowsItem);
	}

	body = updateDocumentDimensions(body, row, col);
	return hasBom ? `\uFEFF${body}` : body;
}
