/**
 * Node-тесты нативного парсера и точечного мутатора табличных документов 1C:EDT (`Template.mxlx`).
 * Запуск: npm run compile && node --test out/test/spreadsheet/edtMxlxParser.node.js
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import {
	isBinaryMxlContent,
	parseMxlxDocument,
	updateMxlxCellText,
} from '../../features/spreadsheet/edtMxlxParser';

function resolveDemoCfgSrc(): string | undefined {
	const envRoot = process.env.DEMOAI27_ROOT?.trim() || process.env.DEMO_EDT_ROOT?.trim();
	const candidates = [
		...(envRoot
			? [
					path.resolve(envRoot, 'DEMOAI27', 'src'),
					path.resolve(envRoot, 'cfg', 'DEMOAI27', 'src'),
				]
			: []),
		path.resolve('d:/DEV/EDT/DEMOAI27/DEMOAI27/src'),
		path.resolve(__dirname, '../../../../DEMOAI27/cfg/DEMOAI27/src'),
		'd:/DEV/AI/1C-AGY-TOOLS/DEMOAI27/cfg/DEMOAI27/src',
	].filter((item): item is string => Boolean(item));
	return candidates.find((dir) => fs.existsSync(dir));
}

const DEMO_CFG_SRC = resolveDemoCfgSrc();
const HAS_DEMO = Boolean(DEMO_CFG_SRC);

function readDemoFixture(relPath: string): string {
	assert.ok(DEMO_CFG_SRC, 'DEMOAI27 cfg/DEMOAI27/src must exist');
	return fs.readFileSync(path.join(DEMO_CFG_SRC, relPath), 'utf8');
}

describe('edtMxlxParser: реальные макеты DEMOAI27 (read-only)', () => {
	test('Catalogs/Товары/МакетПечатиШтрихкода: drawing, NamedItemDrawing, indexTo, lines, fonts, parameter', { skip: !HAS_DEMO }, () => {
		const xml = readDemoFixture('Catalogs/Товары/Templates/МакетПечатиШтрихкода/Template.mxlx');
		const dto = parseMxlxDocument(xml);

		assert.equal(dto.rowCount, 10);
		assert.deepEqual(dto.lines, [{ style: 'none', width: 1 }]);
		assert.deepEqual(dto.fonts, [
			{ face: 'Arial', sizePt: 8, bold: true, italic: false, underline: false, strikeout: false },
		]);
		assert.equal(dto.columnSets?.length, 2);
		assert.equal(dto.columnSets?.[0].id, undefined);
		assert.equal(dto.columnSets?.[0].size, 5);
		assert.equal(dto.columnSets?.[1].id, 'fdeabb72-9e99-4171-bb6f-be6487fea2a3');

		const row0 = dto.rows?.find((r) => r.index === 0);
		const row1 = dto.rows?.find((r) => r.index === 1);
		assert.equal(row0?.sourceIndex, 0);
		assert.equal(row1?.sourceIndex, 0);

		const row2 = dto.rows?.find((r) => r.index === 2);
		assert.ok(row2);
		assert.equal(row2.cells?.[0].column, 1);
		assert.equal(row2.cells?.[0].text, 'Товар:');
		assert.equal(row2.cells?.[0].formatIndex, 5);
		assert.equal(row2.cells?.[1].column, 2);
		assert.equal(row2.cells?.[1].parameter, true);
		assert.equal(row2.cells?.[1].text, 'Наименование');
		assert.equal(row2.cells?.[1].formatIndex, 6);

		assert.deepEqual(dto.areas, [
			{ name: 'Шапка', kind: 'rows', beginRow: 1, endRow: 7, beginColumn: -1, endColumn: -1 },
		]);
		assert.deepEqual(dto.drawings, [
			{ row: 3, column: 1, label: 'Картинка' },
		]);
	});

	test('Catalogs/Товары/МакетПрайсЛиста: implicit <i>, pictureParameter, negative height, textPlacement=Cut', { skip: !HAS_DEMO }, () => {
		const xml = readDemoFixture('Catalogs/Товары/Templates/МакетПрайсЛиста/Template.mxlx');
		const dto = parseMxlxDocument(xml);

		assert.equal(dto.rowCount, 3);
		assert.equal(dto.columnSets?.[0].id, undefined);
		assert.equal(dto.columnSets?.[0].size, 6);

		const row0 = dto.rows?.find((r) => r.index === 0);
		assert.deepEqual(
			row0?.cells?.map((c) => [c.column, c.text]),
			[
				[0, 'Код'],
				[1, 'Арт.'],
				[2, 'Картинка'],
				[3, 'Наименование'],
				[4, 'Описание'],
				[5, 'Розничная цена, руб.'],
			],
		);

		const row1 = dto.rows?.find((r) => r.index === 1);
		assert.equal(row1?.cells?.[2].column, 2);
		assert.equal(row1?.cells?.[2].parameter, true);
		assert.equal(row1?.cells?.[2].text, 'ПараметрКартинки');

		// format 7 (1-based) has <height>-240</height> -> omitted
		assert.equal(dto.formats?.[6].height, undefined);
		// format 10 (1-based) has <textPlacement>Cut</textPlacement> -> wrap omitted
		assert.equal(dto.formats?.[9].wrap, undefined);
		assert.equal(dto.formats?.[9].hAlign, 'left');
		assert.equal(dto.formats?.[9].vAlign, 'top');
	});

	test('Documents/РасходТовара/БланкДоставки: <v xsi:type>, <merge> w+1/h+1, <border>0</border>, wrap=Wrap', { skip: !HAS_DEMO }, () => {
		const xml = readDemoFixture('Documents/РасходТовара/Templates/БланкДоставки/Template.mxlx');
		const dto = parseMxlxDocument(xml);

		assert.deepEqual(dto.lines, [{ style: 'solid', width: 1 }]);
		// format 4 (1-based, index 3) has <border>0</border> + <textPlacement>Wrap</textPlacement>
		const fmt4 = dto.formats?.[3];
		assert.ok(fmt4);
		assert.equal(fmt4.leftBorder, 0);
		assert.equal(fmt4.topBorder, 0);
		assert.equal(fmt4.rightBorder, 0);
		assert.equal(fmt4.bottomBorder, 0);
		assert.equal(fmt4.vAlign, 'top');
		assert.equal(fmt4.wrap, true);

		// <rowsItem><index>0</index><indexTo>3</indexTo>
		for (const idx of [0, 1, 2, 3]) {
			const r = dto.rows?.find((row) => row.index === idx);
			assert.equal(r?.sourceIndex, 0);
		}

		// <v xsi:type="xs:decimal">0</v> at row 9 col 3
		const row9 = dto.rows?.find((r) => r.index === 9);
		const col3 = row9?.cells?.find((c) => c.column === 3);
		assert.equal(col3?.text, '0');
		assert.equal(col3?.parameter, undefined);

		// <merge><r>7</r><c>1</c><w>7</w></merge> -> colSpan 8, rowSpan 1
		assert.ok(dto.merges?.some((m) => m.row === 7 && m.column === 1 && m.rowSpan === 1 && m.colSpan === 8));
		assert.ok(dto.areas?.some((a) => a.name === 'Адрес' && a.kind === 'rectangle' && a.beginColumn === 1 && a.endColumn === 8));
	});

	test('Documents/РасходТовара/МакетПечати: 0-based fonts, 1-based formats, <parameter> без скобок [...]', { skip: !HAS_DEMO }, () => {
		const xml = readDemoFixture('Documents/РасходТовара/Templates/МакетПечати/Template.mxlx');
		const dto = parseMxlxDocument(xml);

		assert.equal(dto.rowCount, 14);
		assert.deepEqual(dto.lines, [{ style: 'solid', width: 1 }]);
		assert.equal(dto.fonts?.length, 2);
		assert.equal(dto.fonts?.[0].sizePt, 16);
		assert.equal(dto.fonts?.[1].sizePt, 8);

		// format 6 (1-based, index 5) references font 1, border 0, center/center
		const fmt6 = dto.formats?.[5];
		assert.equal(fmt6?.font, 1);
		assert.equal(fmt6?.leftBorder, 0);
		assert.equal(fmt6?.hAlign, 'center');
		assert.equal(fmt6?.vAlign, 'center');

		const row4 = dto.rows?.find((r) => r.index === 4);
		const paramCell = row4?.cells?.find((c) => c.column === 2);
		assert.equal(paramCell?.parameter, true);
		assert.equal(paramCell?.text, 'Номер');
		assert.equal(paramCell?.text.includes('['), false);

		assert.equal(dto.areas?.length, 5);
		assert.ok(dto.areas?.some((a) => a.name === 'СуммаПоТоварам' && a.kind === 'rectangle'));
		assert.ok(dto.areas?.some((a) => a.name === 'ТоварыШапка' && a.kind === 'rows' && a.beginRow === 11 && a.endRow === 12));
	});
});

describe('edtMxlxParser: разбор краевых случаев и проверка бинарных .mxl', () => {
	test('parseMxlxDocument корректно обрабатывает пустой <document/>, пустую строку и битый XML', () => {
		const emptyDto = {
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
		assert.deepEqual(parseMxlxDocument(''), emptyDto);
		assert.deepEqual(parseMxlxDocument('<document/>'), emptyDto);
		assert.deepEqual(parseMxlxDocument('<document><unclosed></document>'), emptyDto);
	});

	test('parseMxlxDocument поддерживает индивидуальные границы, fillType=Parameter с <tl>, <tl/> и drawingType fallback', () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<document xmlns="http://v8.1c.ru/8.2/data/spreadsheet" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
	<rowsItem>
		<index>0</index>
		<row>
			<c><c><f>1</f><tl><v8:item><v8:lang>ru</v8:lang><v8:content>ПарамИзTl</v8:content></v8:item></tl></c></c>
			<c><c><f>2</f><tl/></c></c>
		</row>
	</rowsItem>
	<drawing>
		<drawingType>Chart</drawingType>
		<id>7</id>
		<beginRow>2</beginRow>
		<beginColumn>3</beginColumn>
	</drawing>
	<line width="2"><v8ui:style>Dashed</v8ui:style></line>
	<line width="1"><v8ui:style>Double</v8ui:style></line>
	<format><fillType>Parameter</fillType><border>0</border><rightBorder>1</rightBorder></format>
	<format><textPlacement>Wrap</textPlacement></format>
</document>`;
		const dto = parseMxlxDocument(xml);

		assert.deepEqual(dto.lines, [
			{ style: 'dashed', width: 2 },
			{ style: 'double', width: 1 },
		]);
		assert.equal(dto.formats?.[0].leftBorder, 0);
		assert.equal(dto.formats?.[0].rightBorder, 1);
		assert.equal(dto.formats?.[1].wrap, true);

		assert.equal(dto.rows?.[0].cells?.[0].column, 0);
		assert.equal(dto.rows?.[0].cells?.[0].parameter, true);
		assert.equal(dto.rows?.[0].cells?.[0].text, 'ПарамИзTl');

		assert.equal(dto.rows?.[0].cells?.[1].column, 1);
		assert.equal(dto.rows?.[0].cells?.[1].parameter, undefined);
		assert.equal(dto.rows?.[0].cells?.[1].text, '');

		assert.deepEqual(dto.drawings, [{ row: 2, column: 3, label: 'Chart' }]);
	});

	test('isBinaryMxlContent распознаёт бинарный .mxl, MOXEL-заголовок и XML .mxlx', () => {
		assert.equal(isBinaryMxlContent('Template.mxl'), true);
		assert.equal(isBinaryMxlContent('Module.bin'), true);
		assert.equal(isBinaryMxlContent('AddIn.addin'), true);
		assert.equal(isBinaryMxlContent('Template.mxlx', Buffer.from('MOXEL\x00\x01', 'binary')), true);
		assert.equal(isBinaryMxlContent('Template.mxlx', '\uFEFFMOXEL...'), true);
		assert.equal(isBinaryMxlContent('Template.mxlx', 'plain text without xml'), true);

		assert.equal(isBinaryMxlContent('Template.mxlx', Buffer.from('\uFEFF<?xml version="1.0"?><document/>', 'utf8')), false);
		assert.equal(isBinaryMxlContent('Template.xml', '<document/>'), false);
	});
});

describe('edtMxlxParser: updateMxlxCellText round-trip', () => {
	test('сохраняет <parameter> по умолчанию и переводит в <tl> при options.parameter === false', () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- header comment -->
<document xmlns="http://v8.1c.ru/8.2/data/spreadsheet" xmlns:v8="http://v8.1c.ru/8.1/data/core">
	<rowsItem>
		<index>0</index>
		<row>
			<c>
				<i>1</i>
				<c>
					<f>5</f>
					<parameter>СтарыйПараметр</parameter>
				</c>
			</c>
		</row>
	</rowsItem>
	<format><width>80</width></format>
</document>`;

		const keptParam = updateMxlxCellText(xml, 0, 1, 'НовыйПараметр & <1>');
		assert.ok(keptParam.includes('<!-- header comment -->'));
		assert.ok(keptParam.includes('<f>5</f>'));
		assert.ok(keptParam.includes('<parameter>НовыйПараметр &amp; &lt;1&gt;</parameter>'));
		const dtoKept = parseMxlxDocument(keptParam);
		assert.equal(dtoKept.rows?.[0].cells?.[0].parameter, true);
		assert.equal(dtoKept.rows?.[0].cells?.[0].text, 'НовыйПараметр & <1>');
		assert.equal(dtoKept.formats?.[0].width, 80);

		const toTl = updateMxlxCellText(xml, 0, 1, 'Обычный <текст>', { parameter: false });
		assert.ok(!toTl.includes('<parameter>'));
		assert.ok(toTl.includes('<v8:content>Обычный &lt;текст&gt;</v8:content>'));
		const dtoTl = parseMxlxDocument(toTl);
		assert.equal(dtoTl.rows?.[0].cells?.[0].parameter, undefined);
		assert.equal(dtoTl.rows?.[0].cells?.[0].text, 'Обычный <текст>');
	});

	test('разбивает диапазон <rowsItem><indexTo> без изменения соседних строк', () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<document xmlns="http://v8.1c.ru/8.2/data/spreadsheet" xmlns:v8="http://v8.1c.ru/8.1/data/core">
	<rowsItem>
		<index>1</index>
		<indexTo>4</indexTo>
		<row>
			<c>
				<i>0</i>
				<c>
					<f>1</f>
					<tl><v8:item><v8:lang>ru</v8:lang><v8:content>Шаблон</v8:content></v8:item></tl>
				</c>
			</c>
		</row>
	</rowsItem>
</document>`;

		const updated = updateMxlxCellText(xml, 2, 0, 'Изменено');
		const dto = parseMxlxDocument(updated);
		assert.deepEqual(
			dto.rows?.map((r) => [r.index, r.cells?.[0].text]),
			[
				[1, 'Шаблон'],
				[2, 'Изменено'],
				[3, 'Шаблон'],
				[4, 'Шаблон'],
			],
		);
	});

	test('раскрывает <tl/>, материализует <i> на следующей неявной колонке и вставляет отсутствующий rowsItem по порядку', () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<document xmlns="http://v8.1c.ru/8.2/data/spreadsheet" xmlns:v8="http://v8.1c.ru/8.1/data/core">
	<rowsItem>
		<index>0</index>
		<row>
			<c><i>0</i><c><tl/></c></c>
			<c><c><tl><v8:item><v8:lang>ru</v8:lang><v8:content>Первая</v8:content></v8:item></tl></c></c>
			<c><c><tl><v8:item><v8:lang>ru</v8:lang><v8:content>Третья</v8:content></v8:item></tl></c></c>
		</row>
	</rowsItem>
	<rowsItem>
		<index>4</index>
		<row>
			<c><i>0</i><c><tl><v8:item><v8:lang>ru</v8:lang><v8:content>Финал</v8:content></v8:item></tl></c></c>
		</row>
	</rowsItem>
	<height>5</height>
	<width>3</width>
</document>`;

		// 1. Expand self-closing <tl/> at (0, 0)
		const step1 = updateMxlxCellText(xml, 0, 0, 'Нулевая');
		assert.equal(parseMxlxDocument(step1).rows?.[0].cells?.[0].text, 'Нулевая');

		// 2. Insert into missing col 5? Wait: insert row 2 col 1 in sorted order between 0 and 4, and test inserting col before implicit col
		const step2 = updateMxlxCellText(step1, 2, 1, 'ВставленнаяСтрока');
		const dto2 = parseMxlxDocument(step2);
		assert.deepEqual(dto2.rows?.map((r) => r.index), [0, 2, 4]);
		assert.equal(dto2.rows?.[1].cells?.[0].column, 1);
		assert.equal(dto2.rows?.[1].cells?.[0].text, 'ВставленнаяСтрока');

		// 3. Test materializing <i> on implicit column when inserting an earlier column
		const implicitXml = `<?xml version="1.0" encoding="UTF-8"?>
<document xmlns="http://v8.1c.ru/8.2/data/spreadsheet" xmlns:v8="http://v8.1c.ru/8.1/data/core">
	<rowsItem>
		<index>0</index>
		<row>
			<c><i>0</i><c><tl><v8:item><v8:lang>ru</v8:lang><v8:content>C0</v8:content></v8:item></tl></c></c>
			<c><i>2</i><c><tl><v8:item><v8:lang>ru</v8:lang><v8:content>C2</v8:content></v8:item></tl></c></c>
			<c><c><tl><v8:item><v8:lang>ru</v8:lang><v8:content>C3</v8:content></v8:item></tl></c></c>
		</row>
	</rowsItem>
</document>`;
		const insertedBeforeC2 = updateMxlxCellText(implicitXml, 0, 1, 'C1');
		const dtoImplicit = parseMxlxDocument(insertedBeforeC2);
		assert.deepEqual(
			dtoImplicit.rows?.[0].cells?.map((c) => [c.column, c.text]),
			[
				[0, 'C0'],
				[1, 'C1'],
				[2, 'C2'],
				[3, 'C3'],
			],
		);
	});

	test('сохраняет нетронутыми соседние ячейки, merges, areas, drawings, lines и BOM при записи во временный файл', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mxlx-roundtrip-'));
		try {
			const xml = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<document xmlns="http://v8.1c.ru/8.2/data/spreadsheet" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
	<rowsItem>
		<index>0</index>
		<row>
			<c><i>0</i><c><f>1</f><tl><v8:item><v8:lang>ru</v8:lang><v8:content>Заголовок</v8:content></v8:item></tl></c></c>
			<c><c><f>1</f><parameter>Параметр1</parameter></c></c>
		</row>
	</rowsItem>
	<merge><r>0</r><c>0</c><w>1</w></merge>
	<namedItem xsi:type="NamedItemCells">
		<name>Шапка</name>
		<area><type>Rows</type><beginRow>0</beginRow><endRow>0</endRow><beginColumn>-1</beginColumn><endColumn>-1</endColumn></area>
	</namedItem>
	<drawing><drawingType>Picture</drawingType><id>1</id><beginRow>1</beginRow><beginColumn>0</beginColumn></drawing>
	<namedItem xsi:type="NamedItemDrawing"><name>Лого</name><drawingID>1</drawingID></namedItem>
	<line width="1"><v8ui:style>Solid</v8ui:style></line>
	<font faceName="Arial" height="10" bold="true" italic="false" underline="false" strikeout="false"/>
	<format><font>0</font><border>0</border></format>
	<height>2</height>
	<width>2</width>
</document>`;

			const filePath = path.join(tmpDir, 'Template.mxlx');
			fs.writeFileSync(filePath, xml, 'utf8');

			const edited = updateMxlxCellText(fs.readFileSync(filePath, 'utf8'), 0, 0, 'Новый & заголовок');
			fs.writeFileSync(filePath, edited, 'utf8');
			const disk = fs.readFileSync(filePath, 'utf8');
			assert.equal(disk.startsWith('\uFEFF'), true);

			const dto = parseMxlxDocument(disk);
			assert.equal(dto.rows?.[0].cells?.[0].text, 'Новый & заголовок');
			assert.equal(dto.rows?.[0].cells?.[1].parameter, true);
			assert.equal(dto.rows?.[0].cells?.[1].text, 'Параметр1');
			assert.deepEqual(dto.merges, [{ row: 0, column: 0, rowSpan: 1, colSpan: 2 }]);
			assert.deepEqual(dto.areas, [{ name: 'Шапка', kind: 'rows', beginRow: 0, endRow: 0, beginColumn: -1, endColumn: -1 }]);
			assert.deepEqual(dto.drawings, [{ row: 1, column: 0, label: 'Лого' }]);
			assert.deepEqual(dto.lines, [{ style: 'solid', width: 1 }]);
			assert.equal(dto.fonts?.length, 1);
			assert.equal(dto.formats?.length, 1);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
