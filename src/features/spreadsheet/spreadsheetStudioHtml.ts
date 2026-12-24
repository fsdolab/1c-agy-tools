/**
 * Генератор HTML-разметки сетки табличного документа 1C:EDT (`Template.mxlx`) для Webview.
 *
 * Синхронный `renderSpreadsheetHtml` сохранён для изолированных Node-тестов;
 * среда VS Code использует асинхронный `renderSpreadsheetHtmlAsync` без блокирующего I/O.
 *
 * @module spreadsheet/spreadsheetStudioHtml
 */

import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
	agyUiThemeHtmlAttrs,
	DEFAULT_AGY_UI_THEME,
	type AgyUiThemeConfig,
} from '../../shared/agyUiThemeCore';

export interface SpreadsheetDto {
	rowCount?: number;
	rows?: SpreadsheetRow[];
	columnSets?: SpreadsheetColumnSet[];
	formats?: SpreadsheetFormat[];
	fonts?: SpreadsheetFont[];
	lines?: SpreadsheetLine[];
	merges?: SpreadsheetMerge[];
	areas?: SpreadsheetArea[];
	drawings?: SpreadsheetDrawing[];
}

export interface SpreadsheetRenderOptions {
	uiTheme?: AgyUiThemeConfig;
	agyUiCssUri?: string;
	cssUri?: string;
	jsUri?: string;
	cspSource?: string;
	canUndo?: boolean;
}

interface SpreadsheetRow {
	index?: number;
	formatIndex?: number;
	columnsId?: string;
	sourceIndex?: number;
	cells?: SpreadsheetCell[];
}

interface SpreadsheetCell {
	column?: number;
	text?: string;
	formatIndex?: number;
	parameter?: boolean;
	fillType?: 'text' | 'parameter' | 'template';
	detail?: string;
	sourceColumn?: number;
}

interface SpreadsheetColumnSet {
	id?: string;
	size?: number;
	columns?: Array<{ column?: number; formatIndex?: number }>;
}

interface SpreadsheetFormat {
	font?: number;
	leftBorder?: number;
	topBorder?: number;
	rightBorder?: number;
	bottomBorder?: number;
	height?: number;
	width?: number;
	hAlign?: string;
	vAlign?: string;
	wrap?: boolean;
	fillType?: 'text' | 'parameter' | 'template';
}

interface SpreadsheetFont {
	face?: string;
	sizePt?: number;
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	strikeout?: boolean;
}

interface SpreadsheetLine {
	style?: string;
	width?: number;
}

interface SpreadsheetMerge {
	row?: number;
	column?: number;
	rowSpan?: number;
	colSpan?: number;
	columnsId?: string;
}

interface SpreadsheetArea {
	name?: string;
	kind?: string;
	beginRow?: number;
	endRow?: number;
	beginColumn?: number;
	endColumn?: number;
}

interface SpreadsheetDrawing {
	row?: number;
	column?: number;
	label?: string;
}

interface BorderLine {
	style: string;
	width: number;
}

interface SectionRange {
	columnsId?: string;
	from: number;
	to: number;
}

const MAX_RENDER_ROWS = 400;
const MIN_RENDER_ROWS = 20;
const MIN_RENDER_COLS = 10;
const DEFAULT_COL_PX = 72;
const MISSING_TEMPLATE_ERROR = 'Страница табличного документа не найдена.';

const PLACEHOLDER_RX =
	/\{\{(TITLE|CSP_SOURCE|NONCE|AGY_UI_CSS_URI|CSS_URI|JS_URI|AGY_UI_ATTRS|STATE_JSON_ATTR|SIDE_AREAS|TOP_AREAS|SHEET)\}\}/g;

function encodeEntities(raw: string): string {
	return raw.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function colWidthPx(raw: number | undefined): number | undefined {
	return raw !== undefined && raw > 0 ? Math.max(12, Math.round(raw)) : undefined;
}

function rowHeightPx(raw: number | undefined): number | undefined {
	return raw !== undefined && raw > 0 ? Math.max(4, Math.round((raw * 96) / 288)) : undefined;
}

function formatByIndex(dto: SpreadsheetDto, oneBased: number | undefined): SpreadsheetFormat | undefined {
	return oneBased !== undefined && oneBased > 0 ? dto.formats?.[oneBased - 1] : undefined;
}

function lineStroke(dto: SpreadsheetDto, index: number | undefined): BorderLine | undefined {
	if (index === undefined) {
		return undefined;
	}
	const item = dto.lines?.[index];
	if (!item?.style || item.style === 'none') {
		return undefined;
	}
	return {
		style: item.style,
		width: item.width && item.width > 0 ? item.width : 1,
	};
}

function sideBorder(
	dto: SpreadsheetDto,
	fmt: SpreadsheetFormat | undefined,
	side: 'left' | 'top' | 'right' | 'bottom'
): BorderLine | undefined {
	if (!fmt) {
		return undefined;
	}
	switch (side) {
		case 'left':
			return lineStroke(dto, fmt.leftBorder);
		case 'top':
			return lineStroke(dto, fmt.topBorder);
		case 'right':
			return lineStroke(dto, fmt.rightBorder);
		case 'bottom':
			return lineStroke(dto, fmt.bottomBorder);
	}
}

function strongerBorder(current: BorderLine | undefined, next: BorderLine | undefined): BorderLine | undefined {
	if (!current) {
		return next;
	}
	if (!next) {
		return current;
	}
	return next.width > current.width ? next : current;
}

function inlineTextStyle(dto: SpreadsheetDto, fmt: SpreadsheetFormat | undefined): string {
	if (!fmt) {
		return '';
	}
	const parts: string[] = [];
	const font = fmt.font !== undefined ? dto.fonts?.[fmt.font] : undefined;
	if (font) {
		const family = (font.face ?? '').replace(/[^\p{L}\p{N} \-]/gu, '') || 'Arial';
		const pt = font.sizePt && font.sizePt > 0 ? font.sizePt : 10;
		parts.push(`font-family:${family},Arial,sans-serif;font-size:${pt}pt;`);
		if (font.bold) {
			parts.push('font-weight:700;');
		}
		if (font.italic) {
			parts.push('font-style:italic;');
		}
		const deco: string[] = [];
		if (font.underline) {
			deco.push('underline');
		}
		if (font.strikeout) {
			deco.push('line-through');
		}
		if (deco.length > 0) {
			parts.push(`text-decoration:${deco.join(' ')};`);
		}
	}
	if (fmt.hAlign) {
		parts.push(`text-align:${fmt.hAlign};`);
	}
	if (fmt.vAlign) {
		parts.push(`vertical-align:${fmt.vAlign === 'center' ? 'middle' : fmt.vAlign};`);
	}
	if (fmt.wrap) {
		parts.push('white-space:pre-wrap;');
	}
	return parts.join('');
}

function spanBordersStyle(
	dto: SpreadsheetDto,
	cellFmtIdx: Map<string, number>,
	originRow: number,
	originCol: number,
	rowSpan: number,
	colSpan: number
): string {
	const at = (r: number, c: number, side: 'left' | 'top' | 'right' | 'bottom'): BorderLine | undefined =>
		sideBorder(dto, formatByIndex(dto, cellFmtIdx.get(`${r}:${c}`)), side);

	let left: BorderLine | undefined;
	let right: BorderLine | undefined;
	let top: BorderLine | undefined;
	let bottom: BorderLine | undefined;

	for (let r = originRow; r < originRow + rowSpan; r += 1) {
		left = strongerBorder(left, at(r, originCol, 'left') ?? at(r, originCol - 1, 'right'));
		right = strongerBorder(
			right,
			at(r, originCol + colSpan - 1, 'right') ?? at(r, originCol + colSpan, 'left')
		);
	}
	for (let c = originCol; c < originCol + colSpan; c += 1) {
		top = strongerBorder(top, at(originRow, c, 'top') ?? at(originRow - 1, c, 'bottom'));
		bottom = strongerBorder(
			bottom,
			at(originRow + rowSpan - 1, c, 'bottom') ?? at(originRow + rowSpan, c, 'top')
		);
	}

	const rule = (side: string, line: BorderLine | undefined): string =>
		line ? `border-${side}:${line.width}px ${line.style} #222;` : '';

	return (
		rule('left', left) + rule('top', top) + rule('right', right) + rule('bottom', bottom)
	);
}

function measureColWidths(
	dto: SpreadsheetDto,
	colSet: SpreadsheetColumnSet | undefined,
	count: number
): number[] {
	const widths = new Array<number>(count).fill(DEFAULT_COL_PX);
	for (const entry of colSet?.columns ?? []) {
		if (entry.column === undefined || entry.column < 0 || entry.column >= count) {
			continue;
		}
		const px = colWidthPx(formatByIndex(dto, entry.formatIndex)?.width);
		if (px !== undefined) {
			widths[entry.column] = px;
		}
	}
	return widths;
}

function cumulativeOffsets(widths: number[]): number[] {
	const out = [0];
	let total = 0;
	for (const w of widths) {
		total += w;
		out.push(total);
	}
	return out;
}

function colIndexForOffset(offsets: number[], x: number): number {
	let idx = 0;
	for (let i = 0; i < offsets.length - 1; i += 1) {
		if ((offsets[i] ?? 0) <= x) {
			idx = i;
		}
	}
	return idx;
}

function unifyColumnSets(dto: SpreadsheetDto): SpreadsheetDto {
	const sets = dto.columnSets ?? [];
	if (sets.length <= 1) {
		return dto;
	}
	const mainSet = sets.reduce((best, cur) => ((cur.size ?? 0) > (best.size ?? 0) ? cur : best), sets[0]);
	const mainCols = Math.max(mainSet?.size ?? 0, 1);
	const mainOffsets = cumulativeOffsets(measureColWidths(dto, mainSet, mainCols));
	const extraMerges: SpreadsheetMerge[] = [];

	const rows = (dto.rows ?? []).map((row) => {
		const rowSet =
			sets.find((item) => item.id && item.id === row.columnsId) ??
			sets.find((item) => !item.id) ??
			mainSet;
		if (!row.columnsId || rowSet === mainSet) {
			return { ...row, columnsId: undefined };
		}
		const neededCols = (row.cells ?? []).reduce(
			(maxC, cell) => Math.max(maxC, (cell.column ?? 0) + 1),
			rowSet?.size ?? 0
		);
		const rowOffsets = cumulativeOffsets(measureColWidths(dto, rowSet, Math.max(neededCols, 1)));
		const cells = (row.cells ?? []).map((cell) => {
			const origCol = cell.column ?? 0;
			const x0 = rowOffsets[origCol] ?? 0;
			const x1 = Math.max((rowOffsets[origCol + 1] ?? x0) - 1, x0);
			const c0 = colIndexForOffset(mainOffsets, x0);
			const c1 = colIndexForOffset(mainOffsets, x1);
			if (c1 > c0 && row.index !== undefined) {
				extraMerges.push({
					row: row.index,
					column: c0,
					rowSpan: 1,
					colSpan: c1 - c0 + 1,
				});
			}
			return {
				...cell,
				column: c0,
				sourceColumn: cell.sourceColumn ?? origCol,
			};
		});
		return { ...row, columnsId: undefined, cells };
	});

	const merges = [...(dto.merges ?? []), ...extraMerges].map((merge) => {
		if (!merge.columnsId) {
			return merge;
		}
		const mergeSet = sets.find((item) => item.id === merge.columnsId);
		if (!mergeSet) {
			return { ...merge, columnsId: undefined };
		}
		const origCol = merge.column ?? 0;
		const span = merge.colSpan ?? 1;
		const setOffsets = cumulativeOffsets(
			measureColWidths(dto, mergeSet, Math.max(mergeSet.size ?? 0, origCol + span))
		);
		const x0 = setOffsets[origCol] ?? 0;
		const x1 = Math.max((setOffsets[origCol + span] ?? x0) - 1, 0);
		const c0 = colIndexForOffset(mainOffsets, x0);
		const c1 = colIndexForOffset(mainOffsets, x1);
		return {
			...merge,
			column: c0,
			colSpan: Math.max(1, c1 - c0 + 1),
			columnsId: undefined,
		};
	});

	return {
		...dto,
		rows,
		merges,
		columnSets: [{ size: mainCols, columns: mainSet?.columns }],
	};
}

function splitIntoSections(rowsByIdx: Map<number, SpreadsheetRow>, totalRows: number): SectionRange[] {
	const sections: SectionRange[] = [];
	for (let r = 0; r < totalRows; r += 1) {
		const colId = rowsByIdx.get(r)?.columnsId;
		const prev = sections[sections.length - 1];
		if (prev && prev.columnsId === colId && prev.to === r - 1) {
			prev.to = r;
		} else {
			sections.push({ columnsId: colId, from: r, to: r });
		}
	}
	return sections;
}

function isMergeInSection(merge: SpreadsheetMerge, sectionColsId: string | undefined): boolean {
	return merge.columnsId ? merge.columnsId === sectionColsId : sectionColsId === undefined;
}

function renderSectionHtml(
	dto: SpreadsheetDto,
	section: SectionRange,
	rowsByIdx: Map<number, SpreadsheetRow>
): string {
	const colSet = dto.columnSets?.find((item) => item.id === section.columnsId) ?? dto.columnSets?.[0];
	const customColWidths = new Map<number, number>();
	for (const def of colSet?.columns ?? []) {
		if (def.column !== undefined) {
			const px = colWidthPx(formatByIndex(dto, def.formatIndex)?.width);
			if (px !== undefined) {
				customColWidths.set(def.column, px);
			}
		}
	}

	let colCount = Math.max(colSet?.size ?? 0, MIN_RENDER_COLS);
	for (let r = section.from; r <= section.to; r += 1) {
		for (const cell of rowsByIdx.get(r)?.cells ?? []) {
			if (cell.column !== undefined) {
				colCount = Math.max(colCount, cell.column + 1);
			}
		}
	}
	for (const merge of dto.merges ?? []) {
		if (
			merge.row !== undefined &&
			merge.column !== undefined &&
			merge.row >= section.from &&
			merge.row <= section.to &&
			isMergeInSection(merge, section.columnsId)
		) {
			colCount = Math.max(colCount, merge.column + (merge.colSpan ?? 1));
		}
	}

	const cellFmtIdx = new Map<string, number>();
	for (const [r, row] of rowsByIdx) {
		for (const cell of row.cells ?? []) {
			if (cell.column !== undefined && cell.formatIndex !== undefined && cell.formatIndex > 0) {
				cellFmtIdx.set(`${r}:${cell.column}`, cell.formatIndex);
			}
		}
	}

	const covered = new Set<string>();
	const spans = new Map<string, { rowSpan: number; colSpan: number }>();
	for (const merge of dto.merges ?? []) {
		if (
			merge.row === undefined ||
			merge.column === undefined ||
			merge.row < section.from ||
			merge.row > section.to ||
			merge.column >= colCount ||
			!isMergeInSection(merge, section.columnsId)
		) {
			continue;
		}
		const r0 = merge.row;
		const c0 = merge.column;
		const rowSpan = Math.min(merge.rowSpan ?? 1, section.to - r0 + 1);
		const colSpan = Math.min(merge.colSpan ?? 1, colCount - c0);
		if (rowSpan < 1 || colSpan < 1) {
			continue;
		}
		spans.set(`${r0}:${c0}`, { rowSpan, colSpan });
		for (let r = r0; r < r0 + rowSpan; r += 1) {
			for (let c = c0; c < c0 + colSpan; c += 1) {
				if (r !== r0 || c !== c0) {
					covered.add(`${r}:${c}`);
				}
			}
		}
	}

	const drawings = new Map<string, string>();
	for (const item of dto.drawings ?? []) {
		if (item.row !== undefined && item.column !== undefined && item.label && item.row >= section.from && item.row <= section.to) {
			drawings.set(`${item.row}:${item.column}`, item.label);
		}
	}

	const colTags = Array.from({ length: colCount }, (_, c) => {
		const w = customColWidths.get(c) ?? DEFAULT_COL_PX;
		return `<col style="width:${w}px" data-col-width="${w}">`;
	}).join('');
	const headerThs = Array.from({ length: colCount }, (_, c) => `<th class="col">${c + 1}</th>`).join('');

	const trList: string[] = [];
	for (let r = section.from; r <= section.to; r += 1) {
		const row = rowsByIdx.get(r);
		const cellsByCol = new Map((row?.cells ?? []).map((cell) => [cell.column, cell]));
		const rHeight = rowHeightPx(formatByIndex(dto, row?.formatIndex)?.height);
		const tdList = [`<td class="rn">${r + 1}</td>`];

		for (let c = 0; c < colCount; c += 1) {
			const cellKey = `${r}:${c}`;
			if (covered.has(cellKey)) {
				continue;
			}
			const cell = cellsByCol.get(c);
			const span = spans.get(cellKey);
			const drawingText = drawings.get(cellKey);
			const rawText = cell?.text ?? '';
			const fillType: 'text' | 'parameter' | 'template' =
				cell?.fillType ?? (cell?.parameter ? 'parameter' : 'text');
			const isParam = fillType === 'parameter';
			const shownText =
				isParam && rawText.length > 0
					? `<${rawText}>`
					: rawText.length > 0
						? rawText
						: (drawingText ?? '');

			const spanDim = span ?? { rowSpan: 1, colSpan: 1 };
			const fmt = formatByIndex(dto, cell?.formatIndex);
			const font = fmt?.font !== undefined ? dto.fonts?.[fmt.font] : undefined;
			const css =
				inlineTextStyle(dto, fmt) + spanBordersStyle(dto, cellFmtIdx, r, c, spanDim.rowSpan, spanDim.colSpan);

			const cls: string[] = [];
			if (isParam) {
				cls.push('param');
			} else if (fillType === 'template') {
				cls.push('tpl');
			} else if (!rawText && drawingText) {
				cls.push('drawing');
			}

			const attrs: string[] = [`data-col="${c}"`];
			if (css) {
				attrs.push(`style="${css}"`, `data-cell-style="${encodeEntities(css)}"`);
			}
			if (span) {
				attrs.push(`rowspan="${span.rowSpan}"`, `colspan="${span.colSpan}"`);
			}
			if (cell?.detail) {
				attrs.push(`title="${encodeEntities(cell.detail)}"`);
			}
			if (cls.length > 0) {
				attrs.push(`class="${cls.join(' ')}"`);
			}
			attrs.push(
				'data-edit="1"',
				`data-row="${r}"`,
				`data-src-row="${row?.sourceIndex ?? r}"`,
				`data-src-col="${cell?.sourceColumn ?? c}"`,
				`data-text="${encodeEntities(rawText)}"`,
				`data-fill-type="${fillType}"`
			);
			if (isParam) {
				attrs.push('data-parameter="1"');
			}
			if (font?.bold) {
				attrs.push('data-bold="1"');
			}
			if (font?.italic) {
				attrs.push('data-italic="1"');
			}
			if (font?.underline) {
				attrs.push('data-underline="1"');
			}
			if (font?.sizePt) {
				attrs.push(`data-font-size="${font.sizePt}"`);
			}
			if (fmt?.hAlign) {
				attrs.push(`data-halign="${encodeEntities(fmt.hAlign)}"`);
			}
			if (fmt?.wrap) {
				attrs.push('data-wrap="1"');
			}

			tdList.push(`<td ${attrs.join(' ')}>${encodeEntities(shownText)}</td>`);
		}

		const trStyle = rHeight ? ` style="height:${rHeight}px" data-row-height="${rHeight}"` : '';
		trList.push(`<tr data-row="${r}"${trStyle}>${tdList.join('')}</tr>`);
	}

	return (
		`<div class="paper"><table><colgroup><col class="rn">${colTags}</colgroup>` +
		`<thead><tr><th class="corner"></th>${headerThs}</tr></thead>` +
		`<tbody>${trList.join('')}</tbody></table></div>`
	);
}

function selectNamedAreas(areas: SpreadsheetArea[], rowCount: number): SpreadsheetArea[] {
	return areas.filter((area) => {
		if (!area.name) {
			return false;
		}
		if (rowCount <= 1) {
			return true;
		}
		const allRows = (area.beginRow ?? 0) <= 0 && (area.endRow ?? 0) >= rowCount - 1;
		const allCols = (area.beginColumn ?? -1) < 0 && (area.endColumn ?? -1) < 0;
		return !(allRows && allCols);
	});
}

function prepareTemplateValues(
	rawDto: SpreadsheetDto,
	title: string,
	nonce: string,
	options?: SpreadsheetRenderOptions
): Record<string, string> {
	const dto = unifyColumnSets(rawDto);
	const declaredRows = dto.rowCount ?? 0;
	const maxRowIdx = (dto.rows ?? []).reduce((acc, r) => Math.max(acc, (r.index ?? 0) + 1), 0);
	const effectiveRows = Math.max(declaredRows, maxRowIdx, MIN_RENDER_ROWS);
	const rowCount = Math.min(effectiveRows, MAX_RENDER_ROWS);

	const rowsByIdx = new Map<number, SpreadsheetRow>();
	for (const row of dto.rows ?? []) {
		if (row.index !== undefined && row.index < rowCount) {
			rowsByIdx.set(row.index, row);
		}
	}

	const areas = selectNamedAreas(dto.areas ?? [], rowCount);
	const columnCount = Math.max(...(dto.columnSets ?? []).map((s) => s.size ?? 0), MIN_RENDER_COLS);

	const statePayload = JSON.stringify({
		rowCount,
		columnCount,
		canUndo: options?.canUndo === true,
		areas: areas.map((area) => ({
			name: area.name,
			kind: area.kind ?? 'rows',
			beginRow: area.beginRow ?? 0,
			endRow: area.endRow ?? 0,
			beginColumn: area.beginColumn ?? -1,
			endColumn: area.endColumn ?? -1,
		})),
	}).replace(/</g, '\\u003c');

	const chipHtml = (area: SpreadsheetArea, idx: number): string =>
		`<div class="chip-wrap">` +
		`<button type="button" class="chip" data-area="${idx}">${encodeEntities(area.name ?? '')}</button>` +
		`<button type="button" class="chip-del" data-area-delete="${encodeEntities(area.name ?? '')}" ` +
		`title="Удалить область" aria-label="Удалить область">×</button>` +
		`</div>`;

	const sideAreas = areas
		.map((area, idx) => ((area.kind ?? 'rows') === 'columns' ? '' : chipHtml(area, idx)))
		.join('');
	const topAreas = areas
		.map((area, idx) => ((area.kind ?? 'rows') === 'columns' ? chipHtml(area, idx) : ''))
		.join('');

	const tablesHtml =
		rowCount > 0
			? splitIntoSections(rowsByIdx, rowCount)
					.map((sec) => renderSectionHtml(dto, sec, rowsByIdx))
					.join('')
			: '';
	const limitBanner =
		effectiveRows > rowCount ? `<div class="note">Показаны первые ${rowCount} строк</div>` : '';
	const sheetHtml = `${limitBanner}${tablesHtml || '<div class="empty">В документе нет строк</div>'}`;

	const agyCssUri = options?.agyUiCssUri ?? 'agy-studio-ui.css';
	const siblingAsset = (fileName: string): string =>
		options?.agyUiCssUri
			? options.agyUiCssUri.replace(/\/agy-studio-ui\.css(\?.*)?$/, `/${fileName}$1`)
			: fileName;

	return {
		TITLE: encodeEntities(title),
		CSP_SOURCE: options?.cspSource ?? "'self'",
		NONCE: nonce,
		AGY_UI_CSS_URI: encodeEntities(agyCssUri),
		CSS_URI: encodeEntities(options?.cssUri ?? siblingAsset('spreadsheet.css')),
		JS_URI: encodeEntities(options?.jsUri ?? siblingAsset('spreadsheet.js')),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(options?.uiTheme ?? DEFAULT_AGY_UI_THEME),
		STATE_JSON_ATTR: encodeEntities(statePayload),
		SIDE_AREAS: sideAreas,
		TOP_AREAS: topAreas,
		SHEET: sheetHtml,
	};
}

function substituteTemplate(template: string, values: Record<string, string>): string {
	return template.replace(PLACEHOLDER_RX, (_match, key: string) => values[key] ?? '');
}

/** Путь к каталогу ресурсов webview внутри расширения. */
export function spreadsheetWebviewDir(extensionPath: string): string {
	return path.join(extensionPath, 'resources', 'webview');
}

/** Синхронный рендер HTML-вкладки (для чистых Node-тестов). */
export function renderSpreadsheetHtml(
	sheet: SpreadsheetDto,
	title: string,
	nonce: string,
	webviewDir: string,
	options?: SpreadsheetRenderOptions
): string {
	let template: string;
	try {
		template = fssync.readFileSync(path.join(webviewDir, 'spreadsheet.html'), 'utf8');
	} catch {
		throw new Error(MISSING_TEMPLATE_ERROR);
	}
	return substituteTemplate(template, prepareTemplateValues(sheet, title, nonce, options));
}

/** Асинхронный рендер HTML-вкладки без синхронного файлового ввода-вывода. */
export async function renderSpreadsheetHtmlAsync(
	sheet: SpreadsheetDto,
	title: string,
	nonce: string,
	webviewDir: string,
	options?: SpreadsheetRenderOptions
): Promise<string> {
	let template: string;
	try {
		template = await fs.readFile(path.join(webviewDir, 'spreadsheet.html'), 'utf8');
	} catch {
		throw new Error(MISSING_TEMPLATE_ERROR);
	}
	return substituteTemplate(template, prepareTemplateValues(sheet, title, nonce, options));
}
