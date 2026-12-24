import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
	normalizeTemplateTypeToUi,
	normalizeTemplateTypeToXml,
	resolveHtmldocHtmlFileSync,
	resolveTemplateContentSpec,
	TEMPLATE_TYPE_SPECS,
	writeEdtTemplatePayload,
} from '../../features/metadata/edtTemplateScaffold';
import {
	readEdtObjectProperties,
	readEdtObjectStructure,
} from '../../features/metadata/edtMdoParser';
import { writeEdtObjectProperties } from '../../features/metadata/edtMdoMutator';
import { createEdtObject } from '../../features/metadata/edtRegisterBuilder';
import {
	addEdtObjectTemplate,
	deleteEdtObjectTemplate,
	readEdtObjectViewModel,
	renameEdtObjectTemplate,
	saveEdtObjectEdits,
	setReportMainDataCompositionSchema,
	updateEdtChildScalars,
} from '../../features/metadata/edtObjectAdapter';
import {
	childKindIsMutatable,
	childKindOfSection,
	childSupportElementKey,
} from '../../features/metadata/edtChildMutationSpec';
import { EDT_CHILD_DESCRIPTORS } from '../../features/metadata/edtObjectRegistry';
import {
	classifyTemplateContent,
	findTemplateContent,
	templateMenuTokenAsync,
} from '../../features/spreadsheet/spreadsheetTemplateCatalog';
import { parseMxlxDocument } from '../../features/spreadsheet/edtMxlxParser';

function hasLeakKey(obj: Record<string, unknown> | undefined): string | undefined {
	if (!obj) {
		return undefined;
	}
	return Object.keys(obj).find((k) => k.startsWith('#') || k.startsWith('@_'));
}

describe('edtTemplateScaffold & template lifecycle', () => {
	it('covers all 10 TemplateType values, normalizers, and mxlx parser compatibility', async () => {
		assert.equal(TEMPLATE_TYPE_SPECS.length, 10);
		assert.equal(normalizeTemplateTypeToXml(undefined), 'SpreadsheetDocument');
		assert.equal(normalizeTemplateTypeToXml('HTML_DOCUMENT'), 'HTMLDocument');
		assert.equal(normalizeTemplateTypeToUi('DataCompositionAppearanceTemplate'), 'DATA_COMPOSITION_APPEARANCE_TEMPLATE');
		assert.equal(resolveTemplateContentSpec('DATA_COMPOSITION_APPEARANCE_TEMPLATE').primaryFileName, 'Template.dcsat');

		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-tpl-scaffold-'));
		try {
			for (const spec of TEMPLATE_TYPE_SPECS) {
				const tplDir = path.join(tmpDir, spec.xmlValue);
				const res = writeEdtTemplatePayload(tplDir, { templateType: spec.uiValue });
				assert.equal(path.basename(res.primaryFile), spec.primaryFileName);
				assert.ok(fs.existsSync(res.primaryFile), `Expected ${res.primaryFile} to exist`);
				if (spec.xmlValue === 'SpreadsheetDocument') {
					const mxlxText = fs.readFileSync(res.primaryFile, 'utf8');
					const parsed = parseMxlxDocument(mxlxText);
					assert.ok(Array.isArray(parsed.rows), 'Expected parsed.rows array');
					assert.equal(parsed.columnSets?.length, 1, 'Expected generated Template.mxlx <columns> to parse cleanly');
					assert.equal(parsed.columnSets?.[0]?.size, 10);
					assert.equal(parsed.rowCount, 25);
				}
				if (spec.xmlValue === 'HTMLDocument') {
					const htmlPath = path.join(tplDir, 'ru.html');
					assert.ok(fs.existsSync(htmlPath), 'Expected sibling ru.html for HTMLDocument');
					assert.equal(resolveHtmldocHtmlFileSync(tplDir), htmlPath);
				}
			}

			// sourceFilePath copy support
			const binSource = path.join(tmpDir, 'source.bin');
			const expectedBytes = Buffer.from([1, 2, 3, 4, 0xff]);
			fs.writeFileSync(binSource, expectedBytes);
			const binDir = path.join(tmpDir, 'CopyBin');
			const binRes = writeEdtTemplatePayload(binDir, { templateType: 'AddIn', sourceFilePath: binSource });
			assert.deepEqual(fs.readFileSync(binRes.primaryFile), expectedBytes);

			const grsSource = path.join(tmpDir, 'source.grs');
			fs.writeFileSync(grsSource, '<GraphicalSchema custom="1"/>', 'utf8');
			const grsDir = path.join(tmpDir, 'CopyGrs');
			const grsRes = writeEdtTemplatePayload(grsDir, { templateType: 'GraphicalSchema', sourceFilePath: grsSource });
			assert.equal(fs.readFileSync(grsRes.primaryFile, 'utf8'), '<GraphicalSchema custom="1"/>');

			// .dcat tolerance & Template/<lang>.html fallback in templateContent.ts
			const objDir = path.join(tmpDir, 'ObjDcat');
			fs.mkdirSync(path.join(objDir, 'Templates', 'LegacyDcat'), { recursive: true });
			fs.writeFileSync(path.join(objDir, 'ObjDcat.mdo'), '<mdclass:Report/>', 'utf8');
			const objMdo = path.join(objDir, 'ObjDcat.mdo');
			fs.writeFileSync(path.join(objDir, 'Templates', 'LegacyDcat', 'Template.dcat'), '<AppearanceTemplate/>', 'utf8');
			const dcatFound = await findTemplateContent(objMdo, 'LegacyDcat');
			assert.ok(dcatFound?.endsWith('Template.dcat'));
			assert.equal(await templateMenuTokenAsync(objMdo, 'LegacyDcat'), 'mdDcsat');

			const legacyHtmlDir = path.join(objDir, 'Templates', 'LegacyHtml', 'Template');
			fs.mkdirSync(legacyHtmlDir, { recursive: true });
			fs.writeFileSync(
				path.join(objDir, 'Templates', 'LegacyHtml', 'Template.htmldoc'),
				'<htmldoc:HtmlDocument><pages lang="en"/></htmldoc:HtmlDocument>',
				'utf8',
			);
			fs.writeFileSync(path.join(legacyHtmlDir, 'en.html'), '<html><body>en</body></html>', 'utf8');
			const htmlFound = await findTemplateContent(objMdo, 'LegacyHtml');
			assert.equal(htmlFound, path.join(legacyHtmlDir, 'en.html'));
			assert.equal(await classifyTemplateContent(htmlFound!), 'text');
			assert.equal(await templateMenuTokenAsync(objMdo, 'LegacyHtml'), 'mdHtml');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('never leaks #text or @_ attributes in any edtMdoParser scalar loop', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-parser-hash-'));
		try {
			const srcDir = path.join(tmpDir, 'src');
			const cfgDir = path.join(srcDir, 'Configuration');
			const docDir = path.join(srcDir, 'Documents', 'Заказ');
			fs.mkdirSync(cfgDir, { recursive: true });
			fs.mkdirSync(docDir, { recursive: true });
			fs.writeFileSync(path.join(cfgDir, 'Configuration.mdo'), '<mdclass:Configuration><name>Cfg</name><defaultLanguage>Language.Русский</defaultLanguage></mdclass:Configuration>', 'utf8');
			const mdoPath = path.join(docDir, 'Заказ.mdo');
			fs.writeFileSync(
				mdoPath,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:Document xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">',
					'  <name>Заказ</name>',
					'  <numberLength xsi:nil="true">9</numberLength>',
					'  <standardAttributes><name>Number</name><minValue xsi:type="core:UndefinedValue">x</minValue></standardAttributes>',
					'  <attributes uuid="22222222-2222-2222-2222-222222222222"><name>Сумма</name><minValue xsi:nil="true">0</minValue></attributes>',
					'  <tabularSections uuid="33333333-3333-3333-3333-333333333333">',
					'    <name>Товары</name>',
					'    <fillChecking xsi:nil="true">DontCheck</fillChecking>',
					'    <attributes uuid="44444444-4444-4444-4444-444444444444"><name>Номенклатура</name><format xsi:nil="true">f</format></attributes>',
					'  </tabularSections>',
					'  <forms uuid="55555555-5555-5555-5555-555555555555"><name>ФормаДокумента</name><formType xsi:nil="true">Managed</formType></forms>',
					'  <templates uuid="66666666-6666-6666-6666-666666666666"><name>Макет1</name><customTag xsi:nil="true">val</customTag></templates>',
					'</mdclass:Document>',
				].join('\n'),
				'utf8',
			);

			const props = readEdtObjectProperties(mdoPath);
			assert.equal(hasLeakKey(props.scalars), undefined);
			for (const sa of props.standardAttributes ?? []) {
				assert.equal(hasLeakKey(sa.scalars), undefined);
			}
			for (const attr of props.attributes) {
				assert.equal(hasLeakKey(attr.scalars), undefined);
			}
			for (const ts of props.tabularSections) {
				assert.equal(hasLeakKey(ts.scalars), undefined);
				for (const ta of ts.attributes) {
					assert.equal(hasLeakKey(ta.scalars), undefined);
				}
			}
			for (const f of props.forms) {
				assert.equal(hasLeakKey(f.scalars), undefined);
			}
			for (const t of props.templates) {
				assert.equal(hasLeakKey(t.scalars), undefined);
			}
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('creates CommonTemplates & child templates with SpreadsheetDocument omitting <templateType> and syncs mainDataCompositionSchema', async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-tpl-crud-'));
		try {
			const srcDir = path.join(tmpDir, 'src');
			const cfgDir = path.join(srcDir, 'Configuration');
			const rptDir = path.join(srcDir, 'Reports', 'Продажи');
			fs.mkdirSync(cfgDir, { recursive: true });
			fs.mkdirSync(rptDir, { recursive: true });

			const cfgMdo = path.join(cfgDir, 'Configuration.mdo');
			fs.writeFileSync(
				cfgMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">',
					'  <name>Тест</name>',
					'  <reports>Report.Продажи</reports>',
					'</mdclass:Configuration>',
				].join('\n'),
				'utf8',
			);

			// 1. CommonTemplate default (SpreadsheetDocument): omits <templateType> & creates Template.mxlx
			const ctSheetMdo = await createEdtObject(cfgMdo, 'COMMON_TEMPLATE', 'МакетТабДок');
			const ctSheetXml = fs.readFileSync(ctSheetMdo, 'utf8');
			assert.ok(!/<templateType>/i.test(ctSheetXml), 'SpreadsheetDocument CommonTemplate must omit <templateType>');
			assert.ok(fs.existsSync(path.join(path.dirname(ctSheetMdo), 'Template.mxlx')));
			const ctVm = readEdtObjectViewModel(ctSheetMdo);
			assert.equal((ctVm.dto.scalars as Record<string, unknown>).templateType, 'SPREADSHEET_DOCUMENT');

			// 2. CommonTemplate HTMLDocument -> revert to SPREADSHEET_DOCUMENT removes <templateType>
			const ctHtmlMdo = await createEdtObject(cfgMdo, 'COMMON_TEMPLATE', 'МакетХТМЛ', { templateType: 'HTMLDocument' });
			assert.ok(fs.readFileSync(ctHtmlMdo, 'utf8').includes('<templateType>HTMLDocument</templateType>'));
			assert.ok(fs.existsSync(path.join(path.dirname(ctHtmlMdo), 'Template.htmldoc')));
			assert.ok(fs.existsSync(path.join(path.dirname(ctHtmlMdo), 'ru.html')));
			saveEdtObjectEdits(ctHtmlMdo, { scalars: { templateType: 'SPREADSHEET_DOCUMENT' } });
			assert.ok(!/<templateType\b/i.test(fs.readFileSync(ctHtmlMdo, 'utf8')), 'Reverting CommonTemplate to SpreadsheetDocument must delete <templateType>');

			// 3. Report templates: SpreadsheetDocument omits tag, DCS + mainDataCompositionSchema rename/delete sync
			const rptMdo = path.join(rptDir, 'Продажи.mdo');
			fs.writeFileSync(
				rptMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:Report xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="22222222-2222-2222-2222-222222222222">',
					'  <name>Продажи</name>',
					'</mdclass:Report>',
				].join('\n'),
				'utf8',
			);

			const sheetRes = addEdtObjectTemplate(rptMdo, 'ПечатнаяФорма', { templateType: 'SPREADSHEET_DOCUMENT' });
			assert.ok(fs.existsSync(path.join(sheetRes.templateDir, 'Template.mxlx')));
			assert.ok(!/<templateType\b/i.test(fs.readFileSync(rptMdo, 'utf8')));

			const dcsRes = addEdtObjectTemplate(rptMdo, 'ОсновнаяСКД', { templateType: 'DATA_COMPOSITION_SCHEMA' });
			assert.ok(fs.existsSync(path.join(dcsRes.templateDir, 'Template.dcs')));
			setReportMainDataCompositionSchema(rptMdo, 'ОсновнаяСКД');
			assert.ok(fs.readFileSync(rptMdo, 'utf8').includes('<mainDataCompositionSchema>Report.Продажи.Template.ОсновнаяСКД</mainDataCompositionSchema>'));

			renameEdtObjectTemplate(rptMdo, 'ОсновнаяСКД', 'СКДПродажи');
			assert.ok(!fs.existsSync(dcsRes.templateDir));
			assert.ok(fs.existsSync(path.join(rptDir, 'Templates', 'СКДПродажи', 'Template.dcs')));
			assert.ok(fs.readFileSync(rptMdo, 'utf8').includes('<mainDataCompositionSchema>Report.Продажи.Template.СКДПродажи</mainDataCompositionSchema>'));

			// Update ПечатнаяФорма -> DataCompositionAppearanceTemplate -> revert to SpreadsheetDocument via top-level & scalars.templateType
			updateEdtChildScalars(rptMdo, 'template', 'ПечатнаяФорма', { templateType: 'DATA_COMPOSITION_APPEARANCE_TEMPLATE' });
			assert.ok(fs.readFileSync(rptMdo, 'utf8').includes('<templateType>DataCompositionAppearanceTemplate</templateType>'));
			updateEdtChildScalars(rptMdo, 'template', 'ПечатнаяФорма', { scalars: { templateType: 'SPREADSHEET_DOCUMENT' } });
			const rptXmlAfterRevert = fs.readFileSync(rptMdo, 'utf8');
			assert.ok(!/<templateType>DataCompositionAppearanceTemplate<\/templateType>/.test(rptXmlAfterRevert));
			const pfBlock = rptXmlAfterRevert.match(/<templates\b[^>]*>(?:(?!<\/templates>)[\s\S])*?<name>ПечатнаяФорма<\/name>(?:(?!<\/templates>)[\s\S])*?<\/templates>/)?.[0] ?? '';
			assert.ok(pfBlock.includes('<name>ПечатнаяФорма</name>'));
			assert.ok(!/<templateType\b/i.test(pfBlock), 'Expected ПечатнаяФорма block to omit <templateType> after revert to SPREADSHEET_DOCUMENT');

			// Revert DataCompositionSchema -> SpreadsheetDocument via scalars.templateType (Challenger Bug #1 regression)
			addEdtObjectTemplate(rptMdo, 'МакетДляСброса', { templateType: 'DATA_COMPOSITION_SCHEMA' });
			assert.ok(fs.readFileSync(rptMdo, 'utf8').includes('<templateType>DataCompositionSchema</templateType>'));
			updateEdtChildScalars(rptMdo, 'template', 'МакетДляСброса', { scalars: { templateType: 'SPREADSHEET_DOCUMENT' } });
			const resetBlock = fs.readFileSync(rptMdo, 'utf8').match(/<templates\b[^>]*>(?:(?!<\/templates>)[\s\S])*?<name>МакетДляСброса<\/name>(?:(?!<\/templates>)[\s\S])*?<\/templates>/)?.[0] ?? '';
			assert.ok(resetBlock.includes('<name>МакетДляСброса</name>'));
			assert.ok(!/<templateType\b/i.test(resetBlock), 'Expected МакетДляСброса block to omit <templateType> after revert via scalars.templateType');

			// Direct writeEdtObjectProperties with stale top-level templateType and updated scalars.templateType
			writeEdtObjectProperties(rptMdo, {
				templates: [{ name: 'МакетДляСброса', templateType: 'DataCompositionSchema', scalars: { templateType: 'HTMLDocument' } }],
			});
			writeEdtObjectProperties(rptMdo, {
				templates: [{ name: 'МакетДляСброса', templateType: 'HTMLDocument', scalars: { templateType: 'SpreadsheetDocument' } }],
			});
			const directResetBlock = fs.readFileSync(rptMdo, 'utf8').match(/<templates\b[^>]*>(?:(?!<\/templates>)[\s\S])*?<name>МакетДляСброса<\/name>(?:(?!<\/templates>)[\s\S])*?<\/templates>/)?.[0] ?? '';
			assert.ok(!/<templateType\b/i.test(directResetBlock), 'Expected patch.scalars.templateType to win over stale patch.templateType');

			deleteEdtObjectTemplate(rptMdo, 'СКДПродажи');
			assert.ok(!fs.existsSync(path.join(rptDir, 'Templates', 'СКДПродажи')));
			assert.ok(!/<mainDataCompositionSchema\b/.test(fs.readFileSync(rptMdo, 'utf8')));
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('supports nested ExternalDataSource.{Table,Cube,DimensionTable} templates (including 0-template DimensionTable) and child mutations metadata', async () => {
		assert.equal(childKindOfSection('templates'), 'template');
		assert.equal(childKindIsMutatable('template'), true);
		assert.equal(childSupportElementKey('template', 'Печать'), undefined);
		assert.equal(EDT_CHILD_DESCRIPTORS.table.hasTemplates, true);
		assert.equal(EDT_CHILD_DESCRIPTORS.cube.hasTemplates, true);
		assert.equal(EDT_CHILD_DESCRIPTORS.dimensionTable.hasTemplates, true);

		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-eds-tpl-'));
		try {
			const srcDir = path.join(tmpDir, 'src');
			const cfgDir = path.join(srcDir, 'Configuration');
			const edsDir = path.join(srcDir, 'ExternalDataSources', 'ВнешняяБД');
			fs.mkdirSync(cfgDir, { recursive: true });
			fs.mkdirSync(edsDir, { recursive: true });
			fs.writeFileSync(path.join(cfgDir, 'Configuration.mdo'), '<mdclass:Configuration><name>Cfg</name></mdclass:Configuration>', 'utf8');
			const edsMdo = path.join(edsDir, 'ВнешняяБД.mdo');
			fs.writeFileSync(
				edsMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:ExternalDataSource xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">',
					'  <name>ВнешняяБД</name>',
					'  <tables uuid="22222222-2222-2222-2222-222222222222"><name>Таб1</name></tables>',
					'  <cubes uuid="33333333-3333-3333-3333-333333333333">',
					'    <name>Куб1</name>',
					'    <dimensionTables uuid="44444444-4444-4444-4444-444444444444"><name>Изм1</name></dimensionTables>',
					'    <dimensionTables uuid="55555555-5555-5555-5555-555555555555"><name>ПустоеИзм</name></dimensionTables>',
					'  </cubes>',
					'</mdclass:ExternalDataSource>',
				].join('\n'),
				'utf8',
			);

			// 0-template DimensionTable must still be present in nestedTemplates so tree exposes its Макеты (0) section
			const initialStruct = readEdtObjectStructure(edsMdo);
			assert.deepEqual(initialStruct.nestedTemplates?.['dimensionTable:Куб1::ПустоеИзм'], []);

			// Binary .mxl templateMenuTokenAsync must return undefined
			const mxlOwnerDir = path.join(tmpDir, 'CatBin');
			const mxlTplDir = path.join(mxlOwnerDir, 'Templates', 'ДвоичныйМакет');
			fs.mkdirSync(mxlTplDir, { recursive: true });
			const mxlOwnerMdo = path.join(mxlOwnerDir, 'CatBin.mdo');
			fs.writeFileSync(mxlOwnerMdo, '<mdclass:Catalog><name>CatBin</name></mdclass:Catalog>', 'utf8');
			fs.writeFileSync(path.join(mxlTplDir, 'Template.mxl'), 'MOXEL\x00\x01', 'utf8');
			assert.equal(await templateMenuTokenAsync(mxlOwnerMdo, 'ДвоичныйМакет'), undefined);

			addEdtObjectTemplate(edsMdo, 'МакетТаблицы', {
				templateType: 'TextDocument',
				ownerTarget: { kind: 'table', tableName: 'Таб1' },
			});
			addEdtObjectTemplate(edsMdo, 'МакетКуба', {
				templateType: 'SpreadsheetDocument',
				ownerTarget: { kind: 'cube', cubeName: 'Куб1' },
			});
			addEdtObjectTemplate(edsMdo, 'МакетИзмерения', {
				templateType: 'HTMLDocument',
				ownerTarget: { kind: 'dimensionTable', cubeName: 'Куб1', dimensionTableName: 'Изм1' },
			});

			assert.ok(fs.existsSync(path.join(edsDir, 'Tables', 'Таб1', 'Templates', 'МакетТаблицы', 'Template.txt')));
			assert.ok(fs.existsSync(path.join(edsDir, 'Cubes', 'Куб1', 'Templates', 'МакетКуба', 'Template.mxlx')));
			assert.ok(fs.existsSync(path.join(edsDir, 'Cubes', 'Куб1', 'DimensionTables', 'Изм1', 'Templates', 'МакетИзмерения', 'Template.htmldoc')));

			const structure = readEdtObjectStructure(edsMdo);
			assert.equal(structure.nestedTemplates?.['table:Таб1']?.[0]?.name, 'МакетТаблицы');
			assert.equal(structure.nestedTemplates?.['cube:Куб1']?.[0]?.name, 'МакетКуба');
			assert.equal(structure.nestedTemplates?.['dimensionTable:Куб1::Изм1']?.[0]?.name, 'МакетИзмерения');

			renameEdtObjectTemplate(edsMdo, 'МакетИзмерения', 'МакетИзм2', {
				ownerTarget: { kind: 'dimensionTable', cubeName: 'Куб1', dimensionTableName: 'Изм1' },
			});
			assert.ok(fs.existsSync(path.join(edsDir, 'Cubes', 'Куб1', 'DimensionTables', 'Изм1', 'Templates', 'МакетИзм2', 'Template.htmldoc')));

			deleteEdtObjectTemplate(edsMdo, 'МакетТаблицы', {
				ownerTarget: { kind: 'table', tableName: 'Таб1' },
			});
			assert.ok(!fs.existsSync(path.join(edsDir, 'Tables', 'Таб1', 'Templates', 'МакетТаблицы')));
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
