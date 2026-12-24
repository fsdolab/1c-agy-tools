import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { XMLValidator } from 'fast-xml-parser';

import { templatePayloadText } from '../../features/metadata/edtTemplateScaffold';
import {
	applyMxlxFormat,
	deleteMxlxNamedArea,
	parseMxlxDocument,
	resizeMxlxGrid,
	toggleMxlxMerge,
	updateMxlxCell,
	upsertMxlxNamedArea,
} from '../../features/spreadsheet/edtMxlxParser';
import { renderSpreadsheetHtml, spreadsheetWebviewDir } from '../../features/spreadsheet/spreadsheetStudioHtml';

describe('mxlxEditorMutator & Studio spreadsheet', () => {
	it('generates 10x25 SpreadsheetDocument scaffold with valid namespaces and base font/format', () => {
		const xml = templatePayloadText('SpreadsheetDocument', 'ru');
		assert.equal(XMLValidator.validate(xml), true);
		assert.ok(xml.includes('xmlns:v8="http://v8.1c.ru/8.1/data/core"'));
		assert.ok(xml.includes('xmlns:v8ui="http://v8.1c.ru/8.1/data/ui"'));
		assert.ok(xml.includes('<languageSettings>'));
		const dto = parseMxlxDocument(xml);
		assert.equal(dto.columnSets?.[0]?.size, 10);
		assert.equal(dto.rowCount, 25);
		assert.equal(dto.fonts?.length, 1);
		assert.equal(dto.formats?.length, 1);
	});

	it('updates text, parameter, and template fillType cells and expands bounds', () => {
		let xml = templatePayloadText('SpreadsheetDocument', 'ru');
		xml = updateMxlxCell(xml, 1, 2, { text: 'Привет', fillType: 'text' });
		xml = updateMxlxCell(xml, 2, 3, { text: 'Контрагент', fillType: 'parameter' });
		xml = updateMxlxCell(xml, 3, 12, { text: '№ [Номер]', fillType: 'template' });
		assert.equal(XMLValidator.validate(xml), true);

		const dto = parseMxlxDocument(xml);
		assert.equal(dto.columnSets?.[0]?.size, 13);
		const r1 = dto.rows?.find((r) => r.index === 1)?.cells?.find((c) => c.column === 2);
		const r2 = dto.rows?.find((r) => r.index === 2)?.cells?.find((c) => c.column === 3);
		const r3 = dto.rows?.find((r) => r.index === 3)?.cells?.find((c) => c.column === 12);
		assert.equal(r1?.text, 'Привет');
		assert.equal(r1?.fillType, 'text');
		assert.equal(r2?.text, 'Контрагент');
		assert.equal(r2?.parameter, true);
		assert.equal(r2?.fillType, 'parameter');
		assert.equal(r3?.text, '№ [Номер]');
		assert.equal(r3?.fillType, 'template');
	});

	it('toggles merges, applies formatting/borders, resizes grid, and manages named areas', () => {
		let xml = templatePayloadText('SpreadsheetDocument', 'ru');
		xml = updateMxlxCell(xml, 2, 1, { text: 'Заголовок', fillType: 'text' });
		xml = toggleMxlxMerge(xml, 2, 1, 3, 4);
		xml = upsertMxlxNamedArea(xml, 'Шапка', 'Rows', 1, 0, 4, 0);
		xml = applyMxlxFormat(xml, 2, 1, 2, 1, {
			bold: true,
			italic: true,
			underline: true,
			fontSize: 14,
			hAlign: 'center',
			wrap: true,
			borders: 'all',
		});
		assert.equal(XMLValidator.validate(xml), true);

		let dto = parseMxlxDocument(xml);
		assert.equal(dto.merges?.length, 1);
		assert.equal(dto.merges?.[0]?.rowSpan, 2);
		assert.equal(dto.merges?.[0]?.colSpan, 4);
		assert.equal(dto.areas?.length, 1);
		assert.equal(dto.areas?.[0]?.name, 'Шапка');
		const fmtCell = dto.rows?.find((r) => r.index === 2)?.cells?.find((c) => c.column === 1);
		assert.ok(fmtCell?.formatIndex);
		const fmt = dto.formats?.[(fmtCell?.formatIndex ?? 1) - 1];
		assert.equal(fmt?.hAlign, 'center');
		assert.equal(fmt?.wrap, true);
		assert.ok(fmt?.leftBorder !== undefined && fmt?.bottomBorder !== undefined);
		const font = fmt?.font !== undefined ? dto.fonts?.[fmt.font] : undefined;
		assert.equal(font?.bold, true);
		assert.equal(font?.italic, true);
		assert.equal(font?.underline, true);
		assert.equal(font?.sizePt, 14);

		// Вставка строки выше объединения и области сдвигает их вниз на 1
		xml = resizeMxlxGrid(xml, 'insertRow', 0);
		dto = parseMxlxDocument(xml);
		assert.equal(dto.merges?.[0]?.row, 3);
		assert.equal(dto.areas?.[0]?.beginRow, 2);
		assert.equal(dto.areas?.[0]?.endRow, 5);

		// Вставка колонки слева от объединения сдвигает его вправо на 1
		xml = resizeMxlxGrid(xml, 'insertCol', 0);
		dto = parseMxlxDocument(xml);
		assert.equal(dto.merges?.[0]?.column, 2);

		// Снятие объединения и удаление области
		xml = toggleMxlxMerge(xml, 3, 2, 3, 2);
		xml = deleteMxlxNamedArea(xml, 'Шапка');
		assert.equal(XMLValidator.validate(xml), true);
		dto = parseMxlxDocument(xml);
		assert.equal(dto.merges?.length, 0);
		assert.equal(dto.areas?.length, 0);
	});

	it('renders at least 10x20 editable grid even for legacy 1x1 Template.mxlx', () => {
		const tiny = '<?xml version="1.0" encoding="UTF-8"?><document xmlns="http://v8.1c.ru/8.2/data/spreadsheet"><columns><size>1</size></columns><height>1</height><vgRows>1</vgRows></document>';
		const dto = parseMxlxDocument(tiny);
		const extRoot = path.resolve(__dirname, '..', '..', '..');
		const html = renderSpreadsheetHtml(dto, 'Тест', 'nonce123', spreadsheetWebviewDir(extRoot), { canUndo: true });
		assert.ok(html.includes('data-row="19"'), 'Expected at least 20 rendered rows');
		assert.ok(html.includes('data-col="9"'), 'Expected at least 10 rendered columns');
		assert.ok(html.includes('data-edit="1"'), 'Expected empty cells to be editable');
		assert.ok(!html.includes('innerHTML'), 'Expected no innerHTML in rendered spreadsheet HTML/JS');
	});

	it('round-trips real DEMOAI27 МакетПечатиШтрихкода/Template.mxlx without breaking XML or existing areas', () => {
		const realPath = path.resolve(
			__dirname,
			'..',
			'..',
			'..',
			'..',
			'DEMOAI27',
			'cfg',
			'DEMOAI27',
			'src',
			'Catalogs',
			'Товары',
			'Templates',
			'МакетПечатиШтрихкода',
			'Template.mxlx'
		);
		if (!fs.existsSync(realPath)) {
			return;
		}
		const xml = fs.readFileSync(realPath, 'utf8');
		const before = parseMxlxDocument(xml);
		let next = updateMxlxCell(xml, 9, 0, { text: 'ТестRoundTrip', fillType: 'text' });
		next = upsertMxlxNamedArea(next, 'ПроверкаОбласти', 'Rectangle', 9, 0, 9, 1);
		next = deleteMxlxNamedArea(next, 'ПроверкаОбласти');
		assert.equal(XMLValidator.validate(next), true);
		const after = parseMxlxDocument(next);
		assert.equal(after.areas?.length, before.areas?.length);
		assert.equal(after.drawings?.length, before.drawings?.length);
		const added = after.rows?.find((r) => r.index === 9)?.cells?.find((c) => c.column === 0);
		assert.equal(added?.text, 'ТестRoundTrip');
	});
});
