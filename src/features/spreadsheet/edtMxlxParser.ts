import * as path from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { SpreadsheetDto } from './spreadsheetStudioHtml';

type SpreadsheetRow = NonNullable<SpreadsheetDto['rows']>[number];
type SpreadsheetCell = NonNullable<SpreadsheetRow['cells']>[number];
type SpreadsheetColumnSet = NonNullable<SpreadsheetDto['columnSets']>[number];
type SpreadsheetFormat = NonNullable<SpreadsheetDto['formats']>[number];
type SpreadsheetFont = NonNullable<SpreadsheetDto['fonts']>[number];
type SpreadsheetLine = NonNullable<SpreadsheetDto['lines']>[number];
type SpreadsheetMerge = NonNullable<SpreadsheetDto['merges']>[number];
type SpreadsheetArea = NonNullable<SpreadsheetDto['areas']>[number];
type SpreadsheetDrawing = NonNullable<SpreadsheetDto['drawings']>[number];

export type MxlxFillType = 'text' | 'parameter' | 'template';
export type MxlxResizeOp = 'insertRow' | 'deleteRow' | 'insertCol' | 'deleteCol';
export type MxlxAreaKind = 'Rows' | 'Columns' | 'Rectangle';

export interface MxlxFormatPatch {
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	fontSize?: number;
	hAlign?: 'left' | 'center' | 'right' | '';
	wrap?: boolean;
	borders?: 'all' | 'outer' | 'none';
}

export interface UpdateMxlxCellOptions {
	parameter?: boolean;
	fillType?: MxlxFillType;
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
	const templateFormats = new Set<number>();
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
		} else if (fillType === 'Template') {
			templateFormats.add(oneBasedIndex);
		}

		const fmt: SpreadsheetFormat = {};
		if (fillType === 'Parameter') {
			fmt.fillType = 'parameter';
		} else if (fillType === 'Template') {
			fmt.fillType = 'template';
		} else if (fillType === 'Text') {
			fmt.fillType = 'text';
		}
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
					cell.fillType = 'parameter';
					cell.text = textOf(innerRec.parameter) ?? '';
				} else if (innerRec.pictureParameter !== undefined) {
					cell.parameter = true;
					cell.fillType = 'parameter';
					cell.text = textOf(innerRec.pictureParameter) ?? '';
				} else if (innerRec.tl !== undefined) {
					cell.text = extractTlText(innerRec.tl);
					if (fmtIdx !== undefined && parameterFormats.has(fmtIdx)) {
						cell.parameter = true;
						cell.fillType = 'parameter';
					} else if (fmtIdx !== undefined && templateFormats.has(fmtIdx)) {
						cell.fillType = 'template';
					} else {
						cell.fillType = 'text';
					}
				} else if (innerRec.v !== undefined) {
					cell.text = textOf(innerRec.v) ?? '';
					if (fmtIdx !== undefined && templateFormats.has(fmtIdx)) {
						cell.fillType = 'template';
					} else if (fmtIdx !== undefined && parameterFormats.has(fmtIdx)) {
						cell.parameter = true;
						cell.fillType = 'parameter';
					} else {
						cell.fillType = 'text';
					}
				} else if (fmtIdx !== undefined && templateFormats.has(fmtIdx)) {
					cell.fillType = 'template';
				} else if (fmtIdx !== undefined && parameterFormats.has(fmtIdx)) {
					cell.parameter = true;
					cell.fillType = 'parameter';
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
	const ensureNumericTagMin = (tag: string, minVal: number): void => {
		const refreshedDoc = findDocumentSpan(out);
		if (!refreshedDoc || refreshedDoc.selfClosing) {
			return;
		}
		const children = scanDirectChildren(out, refreshedDoc.openEnd, refreshedDoc.closeStart);
		const span = children.find((c) => c.tagName === tag);
		if (span) {
			const current = toInt(innerXmlOf(out, span));
			if (current !== undefined && minVal > current) {
				out = replaceSpan(out, span.openEnd, span.closeStart, String(minVal));
			}
		}
	};
	ensureNumericTagMin('height', row + 1);
	ensureNumericTagMin('vgRows', row + 1);
	ensureNumericTagMin('width', col + 1);

	const refreshedDoc = findDocumentSpan(out);
	if (refreshedDoc && !refreshedDoc.selfClosing) {
		const children = scanDirectChildren(out, refreshedDoc.openEnd, refreshedDoc.closeStart);
		const firstCols = children.find((c) => c.tagName === 'columns');
		if (firstCols && !firstCols.selfClosing) {
			const sizeSpan = findDirectChild(out, firstCols, 'size');
			if (sizeSpan) {
				const currentSize = toInt(innerXmlOf(out, sizeSpan));
				if (currentSize !== undefined && col + 1 > currentSize) {
					out = replaceSpan(out, sizeSpan.openEnd, sizeSpan.closeStart, String(col + 1));
				}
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

	body = ensureMxlxNamespaces(body);
	body = updateDocumentDimensions(body, row, col);
	return hasBom ? `\uFEFF${body}` : body;
}

const REQUIRED_MXLX_NS: Array<[string, string]> = [
	['xmlns:style', 'http://v8.1c.ru/8.1/data/ui/style'],
	['xmlns:v8', 'http://v8.1c.ru/8.1/data/core'],
	['xmlns:v8ui', 'http://v8.1c.ru/8.1/data/ui'],
	['xmlns:xs', 'http://www.w3.org/2001/XMLSchema'],
	['xmlns:xsi', 'http://www.w3.org/2001/XMLSchema-instance'],
];

function ensureMxlxNamespaces(xml: string): string {
	const doc = findDocumentSpan(xml);
	if (!doc) {
		return xml;
	}
	const openTagEnd = doc.selfClosing ? doc.end - 2 : doc.openEnd - 1;
	const openTag = xml.slice(doc.start, openTagEnd);
	const additions: string[] = [];
	for (const [attr, uri] of REQUIRED_MXLX_NS) {
		if (!new RegExp(`\\b${attr.replace(':', '\\:')}\\s*=`).test(openTag)) {
			additions.push(` ${attr}="${uri}"`);
		}
	}
	if (additions.length === 0) {
		return xml;
	}
	return replaceSpan(xml, openTagEnd, openTagEnd, additions.join(''));
}

function escapeXmlAttr(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

function getAttr(openTag: string, name: string): string | undefined {
	const m = new RegExp(`\\b${name.replace(':', '\\:')}\\s*=\\s*"([^"]*)"`).exec(openTag);
	return m ? m[1] : undefined;
}

function removeWholeLineSpan(xml: string, start: number, end: number): string {
	let rmStart = start;
	const prevNl = xml.lastIndexOf('\n', Math.max(0, start - 1));
	if (prevNl >= 0 && /^[ \t]*$/.test(xml.slice(prevNl + 1, start))) {
		rmStart = prevNl > 0 && xml[prevNl - 1] === '\r' ? prevNl - 1 : prevNl;
	} else if (prevNl < 0 && /^[ \t]*$/.test(xml.slice(0, start))) {
		rmStart = 0;
	}
	let rmEnd = end;
	if (rmStart === 0) {
		if (xml[rmEnd] === '\r' && xml[rmEnd + 1] === '\n') {
			rmEnd += 2;
		} else if (xml[rmEnd] === '\n') {
			rmEnd += 1;
		}
	}
	return replaceSpan(xml, rmStart, rmEnd, '');
}

const DOC_ELEMENT_ORDER = [
	'languageSettings',
	'columns',
	'rowsItem',
	'drawing',
	'templateMode',
	'defaultFormatIndex',
	'height',
	'vgRows',
	'merge',
	'namedItem',
	'line',
	'font',
	'format',
	'picture',
];

function insertDocChildElement(xml: string, tagName: string, fragment: string): string {
	const doc = findDocumentSpan(xml);
	if (!doc) {
		return xml;
	}
	const eol = detectEol(xml);
	const unit = detectIndentUnit(xml);
	if (doc.selfClosing) {
		const docIndent = detectIndentBefore(xml, doc.start, '');
		const openTag = `${xml.slice(doc.start, doc.end - 2)}>`;
		return replaceSpan(xml, doc.start, doc.end, `${openTag}${eol}${docIndent}${unit}${fragment}${eol}${docIndent}</document>`);
	}
	const children = scanDirectChildren(xml, doc.openEnd, doc.closeStart);
	const sameTags = children.filter((c) => c.tagName === tagName);
	if (sameTags.length > 0) {
		const last = sameTags[sameTags.length - 1];
		const indent = detectIndentBefore(xml, last.start, unit);
		return replaceSpan(xml, last.end, last.end, `${eol}${indent}${fragment}`);
	}
	const orderIdx = DOC_ELEMENT_ORDER.indexOf(tagName);
	const nextSibling = orderIdx >= 0
		? children.find((c) => {
			const idx = DOC_ELEMENT_ORDER.indexOf(c.tagName);
			return idx > orderIdx;
		})
		: undefined;
	if (nextSibling) {
		const indent = detectIndentBefore(xml, nextSibling.start, unit);
		return replaceSpan(xml, nextSibling.start, nextSibling.start, `${fragment}${eol}${indent}`);
	}
	const docIndent = detectIndentBefore(xml, doc.closeStart, '');
	const childIndent = `${docIndent}${unit}`;
	const hasNl = xml.slice(doc.openEnd, doc.closeStart).includes('\n');
	return replaceSpan(
		xml,
		doc.closeStart,
		doc.closeStart,
		hasNl ? `${unit}${fragment}${eol}${docIndent}` : `${eol}${childIndent}${fragment}${eol}${docIndent}`
	);
}

function setDocNumericChild(xml: string, tagName: string, value: number): string {
	const doc = findDocumentSpan(xml);
	if (!doc || doc.selfClosing) {
		return insertDocChildElement(xml, tagName, `<${tagName}>${value}</${tagName}>`);
	}
	const span = scanDirectChildren(xml, doc.openEnd, doc.closeStart).find((c) => c.tagName === tagName);
	if (span) {
		return replaceSpan(xml, span.openEnd, span.closeStart, String(value));
	}
	return insertDocChildElement(xml, tagName, `<${tagName}>${value}</${tagName}>`);
}

function normalizeRange(r1: number, c1: number, r2: number, c2: number): { rMin: number; rMax: number; cMin: number; cMax: number } {
	return {
		rMin: Math.max(0, Math.min(r1, r2)),
		rMax: Math.max(0, Math.max(r1, r2)),
		cMin: Math.max(0, Math.min(c1, c2)),
		cMax: Math.max(0, Math.max(c1, c2)),
	};
}

function setChildTagValue(xml: string, parent: XmlElementSpan, tagName: string, value: string | undefined): string {
	const existing = findDirectChild(xml, parent, tagName);
	if (value === undefined || value === '') {
		if (!existing) {
			return xml;
		}
		return removeWholeLineSpan(xml, existing.start, existing.end);
	}
	if (existing) {
		if (existing.selfClosing) {
			return replaceSpan(xml, existing.start, existing.end, `<${tagName}>${escapeXmlText(value)}</${tagName}>`);
		}
		return replaceSpan(xml, existing.openEnd, existing.closeStart, escapeXmlText(value));
	}
	const eol = detectEol(xml);
	const unit = detectIndentUnit(xml);
	const closeIndent = detectIndentBefore(xml, parent.closeStart, unit);
	const childIndent = `${closeIndent}${unit}`;
	const hasNl = xml.slice(parent.openEnd, parent.closeStart).includes('\n');
	const newTag = `<${tagName}>${escapeXmlText(value)}</${tagName}>`;
	if (parent.selfClosing) {
		const openTag = `${xml.slice(parent.start, parent.end - 2)}>`;
		return replaceSpan(xml, parent.start, parent.end, `${openTag}${eol}${childIndent}${newTag}${eol}${closeIndent}</${parent.tagName}>`);
	}
	return replaceSpan(
		xml,
		parent.closeStart,
		parent.closeStart,
		hasNl ? `${unit}${newTag}${eol}${closeIndent}` : `${eol}${childIndent}${newTag}${eol}${closeIndent}`
	);
}

function buildFontSignature(attrs: {
	faceName: string;
	height: string;
	bold: boolean;
	italic: boolean;
	underline: boolean;
	strikeout: boolean;
}): string {
	return `${attrs.faceName.toLowerCase()}|${attrs.height}|${attrs.bold}|${attrs.italic}|${attrs.underline}|${attrs.strikeout}`;
}

function readFontAttrs(openTag: string): {
	faceName: string;
	height: string;
	bold: boolean;
	italic: boolean;
	underline: boolean;
	strikeout: boolean;
} {
	return {
		faceName: getAttr(openTag, 'faceName') ?? 'Arial',
		height: getAttr(openTag, 'height') ?? '9',
		bold: getAttr(openTag, 'bold') === 'true',
		italic: getAttr(openTag, 'italic') === 'true',
		underline: getAttr(openTag, 'underline') === 'true',
		strikeout: getAttr(openTag, 'strikeout') === 'true',
	};
}

function ensureSolidLineIndex(xml: string): { xml: string; lineIndex: number } {
	const doc = findDocumentSpan(xml);
	if (!doc || doc.selfClosing) {
		const next = insertDocChildElement(
			xml,
			'line',
			'<line width="1" gap="false"><v8ui:style xsi:type="v8ui:SpreadsheetDocumentCellLineType">Solid</v8ui:style></line>'
		);
		return { xml: next, lineIndex: 0 };
	}
	const lines = scanDirectChildren(xml, doc.openEnd, doc.closeStart).filter((c) => c.tagName === 'line');
	for (let i = 0; i < lines.length; i += 1) {
		const lineSpan = lines[i];
		const styleSpan = findDirectChild(xml, lineSpan, 'v8ui:style') ?? findDirectChild(xml, lineSpan, 'style');
		const styleText = styleSpan ? innerXmlOf(xml, styleSpan).trim().toLowerCase() : '';
		const openTag = xml.slice(lineSpan.start, lineSpan.selfClosing ? lineSpan.end : lineSpan.openEnd);
		const width = toFiniteNumber(getAttr(openTag, 'width')) ?? 1;
		if (styleText === 'solid' && width === 1) {
			return { xml, lineIndex: i };
		}
	}
	const next = insertDocChildElement(
		xml,
		'line',
		'<line width="1" gap="false"><v8ui:style xsi:type="v8ui:SpreadsheetDocumentCellLineType">Solid</v8ui:style></line>'
	);
	return { xml: next, lineIndex: lines.length };
}

function ensureFontIndex(
	xml: string,
	baseFontIndex: number | undefined,
	patch: Pick<MxlxFormatPatch, 'bold' | 'italic' | 'underline' | 'fontSize'>
): { xml: string; fontIndex: number } {
	const doc = findDocumentSpan(xml);
	const fonts = doc && !doc.selfClosing
		? scanDirectChildren(xml, doc.openEnd, doc.closeStart).filter((c) => c.tagName === 'font')
		: [];
	const baseSpan = baseFontIndex !== undefined ? fonts[baseFontIndex] : fonts[0];
	const baseAttrs = baseSpan
		? readFontAttrs(xml.slice(baseSpan.start, baseSpan.selfClosing ? baseSpan.end : baseSpan.openEnd))
		: { faceName: 'Arial', height: '9', bold: false, italic: false, underline: false, strikeout: false };
	const nextAttrs = {
		...baseAttrs,
		bold: patch.bold !== undefined ? patch.bold : baseAttrs.bold,
		italic: patch.italic !== undefined ? patch.italic : baseAttrs.italic,
		underline: patch.underline !== undefined ? patch.underline : baseAttrs.underline,
		height: patch.fontSize !== undefined && Number.isFinite(patch.fontSize) && patch.fontSize > 0
			? String(Math.round(patch.fontSize))
			: baseAttrs.height,
	};
	const targetSig = buildFontSignature(nextAttrs);
	for (let i = 0; i < fonts.length; i += 1) {
		const fSpan = fonts[i];
		const sig = buildFontSignature(readFontAttrs(xml.slice(fSpan.start, fSpan.selfClosing ? fSpan.end : fSpan.openEnd)));
		if (sig === targetSig) {
			return { xml, fontIndex: i };
		}
	}
	const fragment = `<font faceName="${escapeXmlAttr(nextAttrs.faceName)}" height="${escapeXmlAttr(nextAttrs.height)}" bold="${nextAttrs.bold}" italic="${nextAttrs.italic}" underline="${nextAttrs.underline}" strikeout="${nextAttrs.strikeout}" kind="Absolute" scale="100"/>`;
	return { xml: insertDocChildElement(xml, 'font', fragment), fontIndex: fonts.length };
}

function readFormatChildrenMap(xml: string, fmtSpan: XmlElementSpan): Map<string, string> {
	const map = new Map<string, string>();
	if (fmtSpan.selfClosing) {
		return map;
	}
	for (const child of scanDirectChildren(xml, fmtSpan.openEnd, fmtSpan.closeStart)) {
		map.set(child.tagName, innerXmlOf(xml, child).trim());
	}
	return map;
}

function formatMapSignature(map: Map<string, string>): string {
	const keys = [...map.keys()].sort();
	return keys.map((k) => `${k}=${map.get(k) ?? ''}`).join(';');
}

function buildFormatXml(map: Map<string, string>, eol: string, indent: string, unit: string): string {
	if (map.size === 0) {
		return '<format/>';
	}
	const entries = [...map.entries()].map(([k, v]) => `${indent}${unit}<${k}>${escapeXmlText(v)}</${k}>`);
	return `<format>${eol}${entries.join(eol)}${eol}${indent}</format>`;
}

function ensureFormatWithMap(xml: string, targetMap: Map<string, string>): { xml: string; formatIndex1Based: number } {
	const sig = formatMapSignature(targetMap);
	const doc = findDocumentSpan(xml);
	const formats = doc && !doc.selfClosing
		? scanDirectChildren(xml, doc.openEnd, doc.closeStart).filter((c) => c.tagName === 'format')
		: [];
	for (let i = 0; i < formats.length; i += 1) {
		if (formatMapSignature(readFormatChildrenMap(xml, formats[i])) === sig) {
			return { xml, formatIndex1Based: i + 1 };
		}
	}
	const eol = detectEol(xml);
	const unit = detectIndentUnit(xml);
	const indent = formats.length > 0 ? detectIndentBefore(xml, formats[0].start, unit) : unit;
	const fragment = buildFormatXml(targetMap, eol, indent, unit);
	return { xml: insertDocChildElement(xml, 'format', fragment), formatIndex1Based: formats.length + 1 };
}

function ensureRowAndInnerCell(
	xml: string,
	row: number,
	col: number
): { xml: string; innerCell: XmlElementSpan } {
	let body = xml;
	const findInner = (src: string): XmlElementSpan | undefined => {
		const doc = findDocumentSpan(src);
		if (!doc || doc.selfClosing) {
			return undefined;
		}
		for (const child of scanDirectChildren(src, doc.openEnd, doc.closeStart)) {
			if (child.tagName !== 'rowsItem') {
				continue;
			}
			const idxSpan = findDirectChild(src, child, 'index');
			const from = idxSpan ? toInt(innerXmlOf(src, idxSpan)) : undefined;
			if (from === undefined) {
				continue;
			}
			const idxToSpan = findDirectChild(src, child, 'indexTo');
			const toRaw = idxToSpan ? toInt(innerXmlOf(src, idxToSpan)) : undefined;
			const to = toRaw !== undefined && toRaw >= from ? toRaw : from;
			if (row < from || row > to || from !== to) {
				continue;
			}
			const rowSpan = findDirectChild(src, child, 'row');
			if (!rowSpan || rowSpan.selfClosing) {
				continue;
			}
			let prevCol = -1;
			for (const cellSpan of scanDirectChildren(src, rowSpan.openEnd, rowSpan.closeStart)) {
				if (cellSpan.tagName !== 'c') {
					continue;
				}
				const iSpan = findDirectChild(src, cellSpan, 'i');
				const explicit = iSpan ? toInt(innerXmlOf(src, iSpan)) : undefined;
				const cellCol = explicit !== undefined ? explicit : prevCol + 1;
				prevCol = cellCol;
				if (cellCol === col) {
					return findDirectChild(src, cellSpan, 'c');
				}
			}
		}
		return undefined;
	};

	const existing = findInner(body);
	if (existing) {
		return { xml: body, innerCell: existing };
	}
	body = updateMxlxCellText(body, row, col, '');
	const created = findInner(body);
	if (!created) {
		throw new Error(`Не удалось создать ячейку (${row}, ${col}) в макете.`);
	}
	return { xml: body, innerCell: created };
}

function getCellFormatIndex(xml: string, row: number, col: number): number | undefined {
	const doc = findDocumentSpan(xml);
	if (!doc || doc.selfClosing) {
		return undefined;
	}
	for (const child of scanDirectChildren(xml, doc.openEnd, doc.closeStart)) {
		if (child.tagName !== 'rowsItem') {
			continue;
		}
		const idxSpan = findDirectChild(xml, child, 'index');
		const from = idxSpan ? toInt(innerXmlOf(xml, idxSpan)) : undefined;
		if (from === undefined) {
			continue;
		}
		const idxToSpan = findDirectChild(xml, child, 'indexTo');
		const toRaw = idxToSpan ? toInt(innerXmlOf(xml, idxToSpan)) : undefined;
		const to = toRaw !== undefined && toRaw >= from ? toRaw : from;
		if (row < from || row > to) {
			continue;
		}
		const rowSpan = findDirectChild(xml, child, 'row');
		if (!rowSpan || rowSpan.selfClosing) {
			continue;
		}
		let prevCol = -1;
		for (const cellSpan of scanDirectChildren(xml, rowSpan.openEnd, rowSpan.closeStart)) {
			if (cellSpan.tagName !== 'c') {
				continue;
			}
			const iSpan = findDirectChild(xml, cellSpan, 'i');
			const explicit = iSpan ? toInt(innerXmlOf(xml, iSpan)) : undefined;
			const cellCol = explicit !== undefined ? explicit : prevCol + 1;
			prevCol = cellCol;
			if (cellCol === col) {
				const inner = findDirectChild(xml, cellSpan, 'c');
				const fSpan = inner ? findDirectChild(xml, inner, 'f') : undefined;
				const f = fSpan ? toInt(innerXmlOf(xml, fSpan)) : undefined;
				return f !== undefined && f > 0 ? f : undefined;
			}
		}
	}
	return undefined;
}

function setCellFormatIndex(xml: string, row: number, col: number, formatIndex1Based: number): string {
	const ensured = ensureRowAndInnerCell(xml, row, col);
	let body = ensured.xml;
	const inner = ensured.innerCell;
	if (inner.selfClosing) {
		return replaceSpan(body, inner.start, inner.end, `<c><f>${formatIndex1Based}</f></c>`);
	}
	const fSpan = findDirectChild(body, inner, 'f');
	if (fSpan) {
		return replaceSpan(body, fSpan.openEnd, fSpan.closeStart, String(formatIndex1Based));
	}
	const eol = detectEol(body);
	const unit = detectIndentUnit(body);
	const hasNl = body.slice(inner.openEnd, inner.closeStart).includes('\n');
	if (!hasNl) {
		return replaceSpan(body, inner.openEnd, inner.openEnd, `<f>${formatIndex1Based}</f>`);
	}
	const closeIndent = detectIndentBefore(body, inner.closeStart, unit);
	return replaceSpan(body, inner.openEnd, inner.openEnd, `${eol}${closeIndent}${unit}<f>${formatIndex1Based}</f>`);
}

function getFormatMapCopy(xml: string, formatIndex1Based: number | undefined): Map<string, string> {
	if (!formatIndex1Based || formatIndex1Based <= 0) {
		return new Map<string, string>();
	}
	const doc = findDocumentSpan(xml);
	if (!doc || doc.selfClosing) {
		return new Map<string, string>();
	}
	const formats = scanDirectChildren(xml, doc.openEnd, doc.closeStart).filter((c) => c.tagName === 'format');
	const span = formats[formatIndex1Based - 1];
	return span ? readFormatChildrenMap(xml, span) : new Map<string, string>();
}

/**
 * Обновляет текст и тип заполнения (`text` | `parameter` | `template`) ячейки `(row, col)`.
 */
export function updateMxlxCell(
	xml: string,
	row: number,
	col: number,
	patch: { text: string; fillType: MxlxFillType }
): string {
	const hasBom = xml.startsWith('\uFEFF');
	let body = stripBom(xml);
	const asParam = patch.fillType === 'parameter';
	body = updateMxlxCellText(body, row, col, patch.text, { parameter: asParam });
	body = ensureMxlxNamespaces(body);

	const currentFmtIdx = getCellFormatIndex(body, row, col);
	const map = getFormatMapCopy(body, currentFmtIdx);
	const hadFillType = map.get('fillType');
	if (patch.fillType === 'template') {
		map.set('fillType', 'Template');
	} else if (patch.fillType === 'parameter') {
		map.set('fillType', 'Parameter');
	} else if (hadFillType === 'Parameter' || hadFillType === 'Template') {
		map.delete('fillType');
	} else {
		return hasBom ? `\uFEFF${body}` : body;
	}
	const fmtRes = ensureFormatWithMap(body, map);
	body = setCellFormatIndex(fmtRes.xml, row, col, fmtRes.formatIndex1Based);
	return hasBom ? `\uFEFF${body}` : body;
}

function shiftColIndex(val: number, op: 'insertCol' | 'deleteCol', at: number): number | undefined {
	if (op === 'insertCol') {
		return val >= at ? val + 1 : val;
	}
	if (val === at) {
		return undefined;
	}
	return val > at ? val - 1 : val;
}

function rewriteRowCellsForColOp(
	xml: string,
	rowSpan: XmlElementSpan,
	op: 'insertCol' | 'deleteCol',
	at: number
): string {
	if (rowSpan.selfClosing) {
		return xml;
	}
	const children = scanDirectChildren(xml, rowSpan.openEnd, rowSpan.closeStart).filter((c) => c.tagName === 'c');
	if (children.length === 0) {
		return xml;
	}
	let prevCol = -1;
	const entries: Array<{ span: XmlElementSpan; col: number }> = [];
	for (const cSpan of children) {
		const iSpan = findDirectChild(xml, cSpan, 'i');
		const explicit = iSpan ? toInt(innerXmlOf(xml, iSpan)) : undefined;
		const cellCol = explicit !== undefined ? explicit : prevCol + 1;
		prevCol = cellCol;
		entries.push({ span: cSpan, col: cellCol });
	}
	let out = xml;
	for (let k = entries.length - 1; k >= 0; k -= 1) {
		const entry = entries[k];
		const newCol = shiftColIndex(entry.col, op, at);
		if (newCol === undefined) {
			out = removeWholeLineSpan(out, entry.span.start, entry.span.end);
			continue;
		}
		if (newCol !== entry.col) {
			if (entry.span.selfClosing) {
				continue;
			}
			const iSpan = findDirectChild(out, entry.span, 'i');
			if (iSpan) {
				out = replaceSpan(out, iSpan.openEnd, iSpan.closeStart, String(newCol));
			} else {
				out = replaceSpan(out, entry.span.openEnd, entry.span.openEnd, `<i>${newCol}</i>`);
			}
		}
	}
	return out;
}

/**
 * Вставляет или удаляет строку/колонку в `Template.mxlx`, сдвигая `<rowsItem>`,
 * ячейки `<i>`, объединения `<merge>`, именованные области `<namedItem>` и габариты.
 */
export function resizeMxlxGrid(xml: string, op: MxlxResizeOp, index: number): string {
	if (!Number.isInteger(index) || index < 0) {
		throw new Error(`Некорректный индекс: ${index}`);
	}
	const hasBom = xml.startsWith('\uFEFF');
	let body = stripBom(xml);
	body = ensureMxlxNamespaces(body);
	const doc = findDocumentSpan(body);
	if (!doc || doc.selfClosing) {
		return hasBom ? `\uFEFF${body}` : body;
	}
	const eol = detectEol(body);
	const unit = detectIndentUnit(body);

	const children = scanDirectChildren(body, doc.openEnd, doc.closeStart);
	const isRowOp = op === 'insertRow' || op === 'deleteRow';

	// 1. Обновляем <rowsItem> (в обратном порядке, чтобы смещения не съезжали).
	if (isRowOp) {
		const rowItems = children.filter((c) => c.tagName === 'rowsItem');
		for (let i = rowItems.length - 1; i >= 0; i -= 1) {
			const ri = rowItems[i];
			const idxSpan = findDirectChild(body, ri, 'index');
			const from = idxSpan ? toInt(innerXmlOf(body, idxSpan)) : undefined;
			if (from === undefined) {
				continue;
			}
			const idxToSpan = findDirectChild(body, ri, 'indexTo');
			const toRaw = idxToSpan ? toInt(innerXmlOf(body, idxToSpan)) : undefined;
			const to = toRaw !== undefined && toRaw >= from ? toRaw : from;
			const original = body.slice(ri.start, ri.end);

			if (op === 'insertRow') {
				if (from >= index) {
					const updated = rewriteRowsItemRange(original, from + 1, to > from ? to + 1 : undefined);
					body = replaceSpan(body, ri.start, ri.end, updated);
				} else if (to >= index) {
					const updated = rewriteRowsItemRange(original, from, to + 1);
					body = replaceSpan(body, ri.start, ri.end, updated);
				}
			} else {
				if (index < from) {
					const updated = rewriteRowsItemRange(original, from - 1, to > from ? to - 1 : undefined);
					body = replaceSpan(body, ri.start, ri.end, updated);
				} else if (index >= from && index <= to) {
					if (from === to) {
						body = removeWholeLineSpan(body, ri.start, ri.end);
					} else {
						const newTo = to - 1;
						const updated = rewriteRowsItemRange(original, from, newTo > from ? newTo : undefined);
						body = replaceSpan(body, ri.start, ri.end, updated);
					}
				}
			}
		}
	} else {
		const rowItems = children.filter((c) => c.tagName === 'rowsItem');
		for (let i = rowItems.length - 1; i >= 0; i -= 1) {
			const rowSpan = findDirectChild(body, rowItems[i], 'row');
			if (rowSpan) {
				body = rewriteRowCellsForColOp(body, rowSpan, op, index);
			}
		}
	}

	// 2. Обновляем <merge>
	{
		const refreshedDoc = findDocumentSpan(body);
		if (refreshedDoc && !refreshedDoc.selfClosing) {
			const merges = scanDirectChildren(body, refreshedDoc.openEnd, refreshedDoc.closeStart).filter((c) => c.tagName === 'merge');
			for (let i = merges.length - 1; i >= 0; i -= 1) {
				const m = merges[i];
				const rSpan = findDirectChild(body, m, 'r');
				const cSpan = findDirectChild(body, m, 'c');
				const hSpan = findDirectChild(body, m, 'h');
				const wSpan = findDirectChild(body, m, 'w');
				let r = rSpan ? (toInt(innerXmlOf(body, rSpan)) ?? 0) : 0;
				let c = cSpan ? (toInt(innerXmlOf(body, cSpan)) ?? 0) : 0;
				let h = hSpan ? (toInt(innerXmlOf(body, hSpan)) ?? 0) : 0;
				let w = wSpan ? (toInt(innerXmlOf(body, wSpan)) ?? 0) : 0;
				let remove = false;
				if (isRowOp) {
					const rEnd = r + h;
					if (op === 'insertRow') {
						if (r >= index) {
							r += 1;
						} else if (rEnd >= index) {
							h += 1;
						}
					} else if (index < r) {
						r -= 1;
					} else if (index <= rEnd) {
						if (h === 0) {
							remove = true;
						} else {
							h -= 1;
						}
					}
				} else {
					const cEnd = c + w;
					if (op === 'insertCol') {
						if (c >= index) {
							c += 1;
						} else if (cEnd >= index) {
							w += 1;
						}
					} else if (index < c) {
						c -= 1;
					} else if (index <= cEnd) {
						if (w === 0) {
							remove = true;
						} else {
							w -= 1;
						}
					}
				}
				if (remove || (h === 0 && w === 0)) {
					body = removeWholeLineSpan(body, m.start, m.end);
				} else {
					let updated = body.slice(m.start, m.end);
					const localRoot = scanDirectChildren(updated, 0, updated.length)[0];
					if (localRoot) {
						const setLocal = (tag: string, val: number): void => {
							const root2 = scanDirectChildren(updated, 0, updated.length)[0];
							if (root2) {
								updated = setChildTagValue(updated, root2, tag, String(val));
							}
						};
						setLocal('r', r);
						setLocal('c', c);
						if (h > 0 || hSpan) {
							setLocal('h', h);
						}
						if (w > 0 || wSpan) {
							setLocal('w', w);
						}
					}
					body = replaceSpan(body, m.start, m.end, updated);
				}
			}
		}
	}

	// 3. Обновляем <namedItem xsi:type="NamedItemCells">
	{
		const refreshedDoc = findDocumentSpan(body);
		if (refreshedDoc && !refreshedDoc.selfClosing) {
			const namedItems = scanDirectChildren(body, refreshedDoc.openEnd, refreshedDoc.closeStart).filter((c) => c.tagName === 'namedItem');
			for (let i = namedItems.length - 1; i >= 0; i -= 1) {
				const ni = namedItems[i];
				const areaSpan = findDirectChild(body, ni, 'area');
				if (!areaSpan || areaSpan.selfClosing) {
					continue;
				}
				const brSpan = findDirectChild(body, areaSpan, 'beginRow');
				const erSpan = findDirectChild(body, areaSpan, 'endRow');
				const bcSpan = findDirectChild(body, areaSpan, 'beginColumn');
				const ecSpan = findDirectChild(body, areaSpan, 'endColumn');
				let br = brSpan ? (toInt(innerXmlOf(body, brSpan)) ?? -1) : -1;
				let er = erSpan ? (toInt(innerXmlOf(body, erSpan)) ?? -1) : -1;
				let bc = bcSpan ? (toInt(innerXmlOf(body, bcSpan)) ?? -1) : -1;
				let ec = ecSpan ? (toInt(innerXmlOf(body, ecSpan)) ?? -1) : -1;
				let drop = false;
				if (isRowOp && br >= 0 && er >= 0) {
					if (op === 'insertRow') {
						if (br >= index) {
							br += 1;
							er += 1;
						} else if (er >= index) {
							er += 1;
						}
					} else if (index < br) {
						br -= 1;
						er -= 1;
					} else if (index <= er) {
						if (br === er) {
							drop = true;
						} else {
							er -= 1;
						}
					}
				} else if (!isRowOp && bc >= 0 && ec >= 0) {
					if (op === 'insertCol') {
						if (bc >= index) {
							bc += 1;
							ec += 1;
						} else if (ec >= index) {
							ec += 1;
						}
					} else if (index < bc) {
						bc -= 1;
						ec -= 1;
					} else if (index <= ec) {
						if (bc === ec) {
							drop = true;
						} else {
							ec -= 1;
						}
					}
				}
				if (drop) {
					body = removeWholeLineSpan(body, ni.start, ni.end);
					continue;
				}
				let areaText = body.slice(areaSpan.start, areaSpan.end);
				const setAreaLocal = (tag: string, val: number): void => {
					const aRoot = scanDirectChildren(areaText, 0, areaText.length)[0];
					if (aRoot) {
						areaText = setChildTagValue(areaText, aRoot, tag, String(val));
					}
				};
				if (brSpan) {
					setAreaLocal('beginRow', br);
				}
				if (erSpan) {
					setAreaLocal('endRow', er);
				}
				if (bcSpan) {
					setAreaLocal('beginColumn', bc);
				}
				if (ecSpan) {
					setAreaLocal('endColumn', ec);
				}
				body = replaceSpan(body, areaSpan.start, areaSpan.end, areaText);
			}
		}
	}

	// 4. Обновляем габариты (<height>, <vgRows> / <columns><size>).
	const refreshedDoc = findDocumentSpan(body);
	if (refreshedDoc && !refreshedDoc.selfClosing) {
		const docChildren = scanDirectChildren(body, refreshedDoc.openEnd, refreshedDoc.closeStart);
		if (isRowOp) {
			const hSpan = docChildren.find((c) => c.tagName === 'height');
			const currentH = hSpan ? (toInt(innerXmlOf(body, hSpan)) ?? 1) : 1;
			const nextH = op === 'insertRow' ? currentH + 1 : Math.max(1, currentH - 1);
			body = setDocNumericChild(body, 'height', nextH);
			body = setDocNumericChild(body, 'vgRows', nextH);
		} else {
			const colSpan = docChildren.find((c) => c.tagName === 'columns');
			if (colSpan && !colSpan.selfClosing) {
				const sizeSpan = findDirectChild(body, colSpan, 'size');
				const currentCols = sizeSpan ? (toInt(innerXmlOf(body, sizeSpan)) ?? 1) : 1;
				const nextCols = op === 'insertCol' ? currentCols + 1 : Math.max(1, currentCols - 1);
				if (sizeSpan) {
					body = replaceSpan(body, sizeSpan.openEnd, sizeSpan.closeStart, String(nextCols));
				} else {
					body = setChildTagValue(body, colSpan, 'size', String(nextCols));
				}
			} else {
				const nextCols = op === 'insertCol' ? 2 : 1;
				body = insertDocChildElement(body, 'columns', `<columns>${eol}${unit}${unit}<size>${nextCols}</size>${eol}${unit}</columns>`);
			}
		}
	}

	return hasBom ? `\uFEFF${body}` : body;
}

/**
 * Переключает объединение ячеек в указанном прямоугольном диапазоне.
 */
export function toggleMxlxMerge(xml: string, r1: number, c1: number, r2: number, c2: number): string {
	const { rMin, rMax, cMin, cMax } = normalizeRange(r1, c1, r2, c2);
	const hasBom = xml.startsWith('\uFEFF');
	let body = stripBom(xml);
	body = ensureMxlxNamespaces(body);
	const doc = findDocumentSpan(body);
	if (!doc || doc.selfClosing) {
		return hasBom ? `\uFEFF${body}` : body;
	}
	const merges = scanDirectChildren(body, doc.openEnd, doc.closeStart).filter((c) => c.tagName === 'merge');
	let removedAny = false;
	for (let i = merges.length - 1; i >= 0; i -= 1) {
		const m = merges[i];
		const rSpan = findDirectChild(body, m, 'r');
		const cSpan = findDirectChild(body, m, 'c');
		const hSpan = findDirectChild(body, m, 'h');
		const wSpan = findDirectChild(body, m, 'w');
		const mr = rSpan ? (toInt(innerXmlOf(body, rSpan)) ?? 0) : 0;
		const mc = cSpan ? (toInt(innerXmlOf(body, cSpan)) ?? 0) : 0;
		const mh = hSpan ? (toInt(innerXmlOf(body, hSpan)) ?? 0) : 0;
		const mw = wSpan ? (toInt(innerXmlOf(body, wSpan)) ?? 0) : 0;
		const overlaps = mr <= rMax && mr + mh >= rMin && mc <= cMax && mc + mw >= cMin;
		if (overlaps) {
			body = removeWholeLineSpan(body, m.start, m.end);
			removedAny = true;
		}
	}
	if (!removedAny && (rMax > rMin || cMax > cMin)) {
		const eol = detectEol(body);
		const unit = detectIndentUnit(body);
		const parts = [
			`${unit}${unit}<r>${rMin}</r>`,
			`${unit}${unit}<c>${cMin}</c>`,
		];
		if (cMax > cMin) {
			parts.push(`${unit}${unit}<w>${cMax - cMin}</w>`);
		}
		if (rMax > rMin) {
			parts.push(`${unit}${unit}<h>${rMax - rMin}</h>`);
		}
		const fragment = `<merge>${eol}${parts.join(eol)}${eol}${unit}</merge>`;
		body = insertDocChildElement(body, 'merge', fragment);
		body = updateDocumentDimensions(body, rMax, cMax);
	}
	return hasBom ? `\uFEFF${body}` : body;
}

/**
 * Применяет форматирование (шрифт, выравнивание, перенос, рамки) к диапазону ячеек.
 */
export function applyMxlxFormat(
	xml: string,
	r1: number,
	c1: number,
	r2: number,
	c2: number,
	patch: MxlxFormatPatch
): string {
	const { rMin, rMax, cMin, cMax } = normalizeRange(r1, c1, r2, c2);
	const hasBom = xml.startsWith('\uFEFF');
	let body = stripBom(xml);
	body = ensureMxlxNamespaces(body);

	let solidLineIdx: number | undefined;
	if (patch.borders === 'all' || patch.borders === 'outer') {
		const lineRes = ensureSolidLineIndex(body);
		body = lineRes.xml;
		solidLineIdx = lineRes.lineIndex;
	}

	const hasFontPatch = patch.bold !== undefined
		|| patch.italic !== undefined
		|| patch.underline !== undefined
		|| patch.fontSize !== undefined;

	for (let r = rMin; r <= rMax; r += 1) {
		for (let c = cMin; c <= cMax; c += 1) {
			const currentFmtIdx = getCellFormatIndex(body, r, c);
			const map = getFormatMapCopy(body, currentFmtIdx);

			if (hasFontPatch) {
				const baseFont = toInt(map.get('font'));
				const fRes = ensureFontIndex(body, baseFont, patch);
				body = fRes.xml;
				map.set('font', String(fRes.fontIndex));
			}
			if (patch.hAlign !== undefined) {
				if (patch.hAlign === '') {
					map.delete('horizontalAlignment');
				} else {
					const val = patch.hAlign === 'center' ? 'Center' : patch.hAlign === 'right' ? 'Right' : 'Left';
					map.set('horizontalAlignment', val);
				}
			}
			if (patch.wrap !== undefined) {
				if (patch.wrap) {
					map.set('textPlacement', 'Wrap');
				} else if (map.get('textPlacement') === 'Wrap') {
					map.delete('textPlacement');
				}
			}
			if (patch.borders === 'none') {
				map.delete('border');
				map.delete('leftBorder');
				map.delete('topBorder');
				map.delete('rightBorder');
				map.delete('bottomBorder');
			} else if (patch.borders === 'all' && solidLineIdx !== undefined) {
				map.set('border', String(solidLineIdx));
				map.delete('leftBorder');
				map.delete('topBorder');
				map.delete('rightBorder');
				map.delete('bottomBorder');
			} else if (patch.borders === 'outer' && solidLineIdx !== undefined) {
				map.delete('border');
				map.delete('leftBorder');
				map.delete('topBorder');
				map.delete('rightBorder');
				map.delete('bottomBorder');
				if (c === cMin) {
					map.set('leftBorder', String(solidLineIdx));
				}
				if (c === cMax) {
					map.set('rightBorder', String(solidLineIdx));
				}
				if (r === rMin) {
					map.set('topBorder', String(solidLineIdx));
				}
				if (r === rMax) {
					map.set('bottomBorder', String(solidLineIdx));
				}
			}

			const fmtRes = ensureFormatWithMap(body, map);
			body = setCellFormatIndex(fmtRes.xml, r, c, fmtRes.formatIndex1Based);
		}
	}

	body = updateDocumentDimensions(body, rMax, cMax);
	return hasBom ? `\uFEFF${body}` : body;
}

/**
 * Создаёт или обновляет именованную область (`Rows` | `Columns` | `Rectangle`).
 */
export function upsertMxlxNamedArea(
	xml: string,
	name: string,
	kind: MxlxAreaKind,
	r1: number,
	c1: number,
	r2: number,
	c2: number
): string {
	const trimmed = name.trim();
	if (!trimmed) {
		throw new Error('Имя области не может быть пустым.');
	}
	const { rMin, rMax, cMin, cMax } = normalizeRange(r1, c1, r2, c2);
	const hasBom = xml.startsWith('\uFEFF');
	let body = stripBom(xml);
	body = ensureMxlxNamespaces(body);

	const beginRow = kind === 'Columns' ? -1 : rMin;
	const endRow = kind === 'Columns' ? -1 : rMax;
	const beginCol = kind === 'Rows' ? -1 : cMin;
	const endCol = kind === 'Rows' ? -1 : cMax;

	const eol = detectEol(body);
	const unit = detectIndentUnit(body);
	const fragment = [
		'<namedItem xsi:type="NamedItemCells">',
		`${unit}${unit}<name>${escapeXmlText(trimmed)}</name>`,
		`${unit}${unit}<area>`,
		`${unit}${unit}${unit}<type>${kind}</type>`,
		`${unit}${unit}${unit}<beginRow>${beginRow}</beginRow>`,
		`${unit}${unit}${unit}<endRow>${endRow}</endRow>`,
		`${unit}${unit}${unit}<beginColumn>${beginCol}</beginColumn>`,
		`${unit}${unit}${unit}<endColumn>${endCol}</endColumn>`,
		`${unit}${unit}</area>`,
		`${unit}</namedItem>`,
	].join(eol);

	const doc = findDocumentSpan(body);
	if (doc && !doc.selfClosing) {
		const namedItems = scanDirectChildren(body, doc.openEnd, doc.closeStart).filter((c) => c.tagName === 'namedItem');
		const existing = namedItems.find((ni) => {
			const nSpan = findDirectChild(body, ni, 'name');
			return nSpan ? innerXmlOf(body, nSpan).trim() === trimmed : false;
		});
		if (existing) {
			body = replaceSpan(body, existing.start, existing.end, fragment);
			return hasBom ? `\uFEFF${body}` : body;
		}
	}

	body = insertDocChildElement(body, 'namedItem', fragment);
	return hasBom ? `\uFEFF${body}` : body;
}

/**
 * Удаляет именованную область по имени.
 */
export function deleteMxlxNamedArea(xml: string, name: string): string {
	const trimmed = name.trim();
	const hasBom = xml.startsWith('\uFEFF');
	let body = stripBom(xml);
	const doc = findDocumentSpan(body);
	if (!doc || doc.selfClosing) {
		return hasBom ? `\uFEFF${body}` : body;
	}
	const namedItems = scanDirectChildren(body, doc.openEnd, doc.closeStart).filter((c) => c.tagName === 'namedItem');
	for (let i = namedItems.length - 1; i >= 0; i -= 1) {
		const ni = namedItems[i];
		const nSpan = findDirectChild(body, ni, 'name');
		if (nSpan && innerXmlOf(body, nSpan).trim() === trimmed) {
			body = removeWholeLineSpan(body, ni.start, ni.end);
		}
	}
	return hasBom ? `\uFEFF${body}` : body;
}
