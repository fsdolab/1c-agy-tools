/**
 * Node-тесты нативных парсеров, сериализаторов и мутаторов условного оформления (`edtConditionalAppearance`)
 * и настроек динамического списка (`edtDynamicListSettings`), включая round-trip на копиях реальных файлов `DEMOAI27/cfg`.
 * @module edtConditionalAppearanceAndList.node
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	addConditionalAppearanceRule,
	DATA_COMPOSITION_COMPARISON_TYPES,
	deleteConditionalAppearanceRule,
	moveConditionalAppearanceRule,
	normalizeAppearanceParameterKey,
	parseConditionalAppearanceXml,
	readFormConditionalAppearance,
	serializeConditionalAppearanceXml,
	toEnglishAppearanceParameterKey,
	toggleConditionalAppearanceRuleUse,
	toRussianAppearanceParameterKey,
	updateConditionalAppearanceRule,
	writeFormConditionalAppearance,
	type ConditionalAppearanceDocumentDto,
	type ConditionalAppearanceItemDto,
	type DcsFilterItemDto,
} from '../../features/metadata/edtConditionalAppearance';
import {
	deleteDynamicListGroup,
	parseDynamicListSettingsXml,
	parseInlineDynamicListSettings,
	readDynamicListSettings,
	serializeDynamicListSettingsXml,
	summarizeDynamicListSettingsDto,
	updateDynamicListSettings,
	upsertDynamicListGroup,
	writeDynamicListSettings,
	type DynamicListSettingsDto,
} from '../../features/metadata/edtDynamicListSettings';

async function resolveDemoCfgSrc(): Promise<string | undefined> {
	const envRoot = process.env.DEMOAI27_ROOT?.trim();
	const candidates = [
		...(envRoot
			? [
					path.resolve(envRoot, 'DEMOAI27', 'src'),
					path.resolve(envRoot, 'cfg', 'DEMOAI27', 'src'),
				]
			: []),
		path.resolve('d:/DEV/EDT/DEMOAI27/DEMOAI27/src'),
		path.resolve(__dirname, '..', '..', '..', '..', 'DEMOAI27', 'cfg', 'DEMOAI27', 'src'),
		path.resolve(process.cwd(), '..', 'DEMOAI27', 'cfg', 'DEMOAI27', 'src'),
		path.resolve(process.cwd(), 'DEMOAI27', 'cfg', 'DEMOAI27', 'src'),
	];
	for (const candidate of candidates) {
		if (await pathExists(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

async function pathExists(p: string): Promise<boolean> {
	try {
		await fs.access(p);
		return true;
	} catch {
		return false;
	}
}

async function collectFiles(dir: string, fileName: string, out: string[] = []): Promise<string[]> {
	const entries = await fs.readdir(dir, { withFileTypes: true });
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			await collectFiles(full, fileName, out);
		} else if (entry.isFile() && entry.name === fileName) {
			out.push(full);
		}
	}
	return out;
}

test('edtConditionalAppearance: MarkIncomplete and MarkNegatives are distinct parameters and support RU/EN keys', () => {
	assert.equal(normalizeAppearanceParameterKey('ОтметкаНезаполненного'), 'MarkIncomplete');
	assert.equal(normalizeAppearanceParameterKey('MarkIncomplete'), 'MarkIncomplete');
	assert.equal(normalizeAppearanceParameterKey('ОтметкаОтрицательных'), 'MarkNegatives');
	assert.equal(normalizeAppearanceParameterKey('ВыделятьОтрицательные'), 'MarkNegatives');
	assert.equal(normalizeAppearanceParameterKey('MarkNegatives'), 'MarkNegatives');
	assert.notEqual(
		normalizeAppearanceParameterKey('ОтметкаНезаполненного'),
		normalizeAppearanceParameterKey('ОтметкаОтрицательных')
	);
	assert.equal(toRussianAppearanceParameterKey('MarkIncomplete'), 'ОтметкаНезаполненного');
	assert.equal(toRussianAppearanceParameterKey('MarkNegatives'), 'ОтметкаОтрицательных');
	assert.equal(toEnglishAppearanceParameterKey('ОтметкаНезаполненного'), 'MarkIncomplete');
	assert.equal(toEnglishAppearanceParameterKey('ВыделятьОтрицательные'), 'MarkNegatives');

	const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ConditionalAppearance xmlns="http://v8.1c.ru/8.1/data-composition-system/settings" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core" xmlns:style="http://v8.1c.ru/8.1/data/ui/style" xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web" xmlns:ent="http://v8.1c.ru/8.1/data/enterprise" xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows">
	<item>
		<use>false</use>
		<selection>
			<item>
				<field>Сумма</field>
			</item>
		</selection>
		<filter>
			<item xsi:type="FilterItemGroup">
				<groupType>OrGroup</groupType>
				<item xsi:type="FilterItemComparison">
					<left xsi:type="dcscor:Field">Сумма</left>
					<comparisonType>Less</comparisonType>
					<right xsi:type="xs:decimal">0</right>
				</item>
				<item xsi:type="FilterItemGroup">
					<groupType>NotGroup</groupType>
					<item xsi:type="FilterItemComparison">
						<left xsi:type="dcscor:Field">Комментарий</left>
						<comparisonType>Filled</comparisonType>
					</item>
				</item>
			</item>
		</filter>
		<appearance>
			<dcscor:item xsi:type="SettingsParameterValue">
				<dcscor:parameter>BackColor</dcscor:parameter>
				<dcscor:value xsi:type="v8ui:Color">#FFE4E1</dcscor:value>
			</dcscor:item>
			<dcscor:item xsi:type="SettingsParameterValue">
				<dcscor:parameter>MarkIncomplete</dcscor:parameter>
				<dcscor:value xsi:type="xs:boolean">true</dcscor:value>
			</dcscor:item>
			<dcscor:item xsi:type="SettingsParameterValue">
				<dcscor:parameter>MarkNegatives</dcscor:parameter>
				<dcscor:value xsi:type="xs:boolean">true</dcscor:value>
			</dcscor:item>
		</appearance>
		<presentation xsi:type="v8:LocalStringType">
			<v8:item>
				<v8:lang>ru</v8:lang>
				<v8:content>Отрицательная сумма</v8:content>
			</v8:item>
		</presentation>
		<viewMode>Normal</viewMode>
		<userSettingID>11111111-2222-3333-4444-555555555555</userSettingID>
		<useInGroup>DontUse</useInGroup>
		<useInHeader>Auto</useInHeader>
		<customUnknownTag>preserve-me</customUnknownTag>
	</item>
</ConditionalAppearance>`;

	const parsed = parseConditionalAppearanceXml(xml);
	assert.equal(parsed.items.length, 1);
	const item = parsed.items[0];
	assert.equal(item.use, false);
	assert.equal(item.appearance.length, 3);
	assert.equal(item.appearance[0].parameter, 'BackColor');
	assert.equal(item.appearance[0].canonicalKey, 'BackColor');
	assert.equal(item.appearance[1].parameter, 'MarkIncomplete');
	assert.equal(item.appearance[1].canonicalKey, 'MarkIncomplete');
	assert.equal(item.appearance[2].parameter, 'MarkNegatives');
	assert.equal(item.appearance[2].canonicalKey, 'MarkNegatives');
	assert.equal(item.useInGroup, 'DontUse');
	assert.equal(item.useInHeader, 'Auto');
	assert.deepEqual(item.unknownXml, ['<customUnknownTag>preserve-me</customUnknownTag>']);

	// Editing preserves existing English parameter key & unknownXml; adding new rule defaults to Russian canonical
	let edited = updateConditionalAppearanceRule(parsed, 0, {
		presentation: { format: 'localString', text: 'Обновлено', items: [{ lang: 'ru', content: 'Обновлено' }] },
	});
	edited = addConditionalAppearanceRule(edited, {
		selection: [{ field: 'Количество' }],
		appearance: [
			{ parameter: '', canonicalKey: 'MarkIncomplete', value: { kind: 'boolean', value: true } },
			{ parameter: '', canonicalKey: 'MarkNegatives', value: { kind: 'boolean', value: true } },
			{ parameter: '', canonicalKey: 'Show', value: { kind: 'boolean', value: false } },
		],
	});

	const serialized = serializeConditionalAppearanceXml(edited, { eol: '\n' });
	assert.ok(serialized.includes('<dcscor:parameter>BackColor</dcscor:parameter>'));
	assert.ok(serialized.includes('<dcscor:parameter>MarkIncomplete</dcscor:parameter>'));
	assert.ok(serialized.includes('<dcscor:parameter>MarkNegatives</dcscor:parameter>'));
	assert.ok(serialized.includes('<dcscor:parameter>ОтметкаНезаполненного</dcscor:parameter>'));
	assert.ok(serialized.includes('<dcscor:parameter>ОтметкаОтрицательных</dcscor:parameter>'));
	assert.ok(serialized.includes('<dcscor:parameter>Отображать</dcscor:parameter>'));
	assert.ok(serialized.includes('<customUnknownTag>preserve-me</customUnknownTag>'));

	// Verify strict element order inside <item>: <use> -> <selection> -> <filter> -> <appearance> -> <presentation> -> <viewMode> -> <userSettingID> -> <useInGroup> -> <useInHeader>
	const firstItemStart = serialized.indexOf('\n\t<item>');
	const secondItemStart = serialized.indexOf('\n\t<item>', firstItemStart + 1);
	const firstItemBlock = serialized.slice(firstItemStart, secondItemStart);
	const orderedMarkers = [
		'<use>false</use>',
		'<selection>',
		'<filter>',
		'<appearance>',
		'<presentation ',
		'<viewMode>Normal</viewMode>',
		'<userSettingID>11111111-2222-3333-4444-555555555555</userSettingID>',
		'<useInGroup>DontUse</useInGroup>',
		'<useInHeader>Auto</useInHeader>',
		'<customUnknownTag>preserve-me</customUnknownTag>',
	];
	let lastIdx = -1;
	for (const marker of orderedMarkers) {
		const idx = firstItemBlock.indexOf(marker);
		assert.ok(idx > lastIdx, `Expected "${marker}" to appear after index ${lastIdx}, got ${idx}`);
		lastIdx = idx;
	}
});

test('edtConditionalAppearance: all 20 DataCompositionComparisonType literals and CRUD/reorder/toggle mutators', () => {
	assert.equal(DATA_COMPOSITION_COMPARISON_TYPES.length, 20);
	const ruleWithAllComparisons: ConditionalAppearanceItemDto = {
		selection: [{ field: 'Поле1' }],
		filter: {
			items: [
				{
					kind: 'group',
					groupType: 'AndGroup',
					items: DATA_COMPOSITION_COMPARISON_TYPES.map((ct) => ({
						kind: 'comparison' as const,
						left: { kind: 'field' as const, value: 'Поле1' },
						comparisonType: ct,
						...(ct === 'Filled' || ct === 'NotFilled'
							? {}
							: ct === 'InList' || ct === 'NotInList'
								? {}
								: { right: { kind: 'string' as const, value: 'val' } }),
					})),
				},
			],
		},
		appearance: [
			{ parameter: 'ЦветФона', value: { kind: 'color', value: 'web:Yellow' } },
			{ parameter: 'ЦветТекста', value: { kind: 'color', value: 'style:AccentColor' } },
			{ parameter: 'Шрифт', value: { kind: 'font', ref: 'sys:DefaultGUIFont', bold: true, italic: false, fontKind: 'WindowsFont' } },
			{ parameter: 'Формат', value: { kind: 'localString', text: 'ЧДЦ=2', items: [{ lang: 'ru', content: 'ЧДЦ=2' }] } },
			{ parameter: 'Видимость', value: { kind: 'boolean', value: true } },
			{ parameter: 'Доступность', value: { kind: 'boolean', value: false } },
			{ parameter: 'ТолькоПросмотр', value: { kind: 'boolean', value: true } },
			{ parameter: 'Заголовок', value: { kind: 'localString', text: 'Заг', items: [{ lang: 'ru', content: 'Заг' }] } },
			{ parameter: 'Текст', value: { kind: 'localString', text: 'Тек', items: [{ lang: 'ru', content: 'Тек' }] } },
		],
	};

	let doc: ConditionalAppearanceDocumentDto = { items: [] };
	doc = addConditionalAppearanceRule(doc, ruleWithAllComparisons);
	doc = addConditionalAppearanceRule(doc, {
		selection: [{ field: 'Поле2' }],
		appearance: [{ parameter: 'Видимость', value: { kind: 'boolean', value: false } }],
	});
	assert.equal(doc.items.length, 2);

	// Reorder
	doc = moveConditionalAppearanceRule(doc, 1, 'up');
	assert.equal(doc.items[0].selection[0].field, 'Поле2');
	doc = moveConditionalAppearanceRule(doc, 0, 'down');
	assert.equal(doc.items[1].selection[0].field, 'Поле2');

	// Toggle use
	doc = toggleConditionalAppearanceRuleUse(doc, 1);
	assert.equal(doc.items[1].use, false);
	doc = toggleConditionalAppearanceRuleUse(doc, 1);
	assert.equal(doc.items[1].use, undefined);

	// Delete
	doc = deleteConditionalAppearanceRule(doc, 1);
	assert.equal(doc.items.length, 1);

	const xml = serializeConditionalAppearanceXml(doc, { eol: '\n' });
	const reparsed = parseConditionalAppearanceXml(xml);
	assert.equal(reparsed.items.length, 1);
	const group: DcsFilterItemDto | undefined = reparsed.items[0].filter?.items[0];
	if (!group || group.kind !== 'group') {
		assert.fail('Expected FilterItemGroup');
	}
	assert.equal(group.items.length, 20);
	for (let i = 0; i < DATA_COMPOSITION_COMPARISON_TYPES.length; i += 1) {
		const c: DcsFilterItemDto = group.items[i];
		if (c.kind !== 'comparison') {
			assert.fail(`Expected comparison at ${i}`);
		}
		assert.equal(c.comparisonType, DATA_COMPOSITION_COMPARISON_TYPES[i]);
	}
	// Empty InList/NotInList emits empty ValueListType
	const inListNode = group.items.find((x) => x.kind === 'comparison' && x.comparisonType === 'InList');
	assert.ok(inListNode && inListNode.kind === 'comparison');
	assert.equal(inListNode.right?.kind, 'valueList');
});

test('edtConditionalAppearance & edtDynamicListSettings: inline Form.form fallback read & file write in os.tmpdir()', async () => {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-m2-inline-'));
	try {
		const formPath = path.join(tmpDir, 'Form.form');
		const inlineFormXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form" xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui">
  <attributes>
    <name>Список</name>
    <id>1</id>
    <extInfo xsi:type="form:DynamicListExtInfo">
      <mainTable>Catalog.Товары</mainTable>
      <listSettings>
        <filter>
          <item xsi:type="FilterItemComparison">
            <left xsi:type="dcscor:Field">ПометкаУдаления</left>
            <comparisonType>Equal</comparisonType>
            <right xsi:type="xs:boolean">false</right>
          </item>
        </filter>
        <order>
          <item xsi:type="OrderItemField">
            <field>Наименование</field>
            <orderType>Asc</orderType>
          </item>
        </order>
      </listSettings>
    </extInfo>
  </attributes>
  <conditionalAppearance>
    <item>
      <selection>
        <item>
          <field>Наименование</field>
        </item>
      </selection>
      <filter/>
      <appearance>
        <dcscor:item xsi:type="SettingsParameterValue">
          <dcscor:parameter>ЦветТекста</dcscor:parameter>
          <dcscor:value xsi:type="v8ui:Color">web:Green</dcscor:value>
        </dcscor:item>
      </appearance>
    </item>
  </conditionalAppearance>
</form:Form>`;
		await fs.writeFile(formPath, inlineFormXml, 'utf8');

		const caRes = await readFormConditionalAppearance(formPath);
		assert.equal(caRes.exists, false);
		assert.equal(caRes.document.source, 'inline');
		assert.equal(caRes.document.items.length, 1);
		assert.equal(caRes.document.items[0].appearance[0].parameter, 'ЦветТекста');

		await writeFormConditionalAppearance(formPath, caRes.document);
		const caResAfter = await readFormConditionalAppearance(formPath);
		assert.equal(caResAfter.exists, true);
		assert.equal(caResAfter.document.source, 'dcssca');
		assert.equal(caResAfter.document.items.length, 1);

		const inlineList = parseInlineDynamicListSettings(inlineFormXml);
		assert.ok(inlineList);
		assert.equal(inlineList.source, 'inline');
		assert.equal(inlineList.filter?.items.length, 1);
		assert.equal(inlineList.order?.items.length, 1);

		const lsRes = await readDynamicListSettings(formPath, 'Список', inlineFormXml);
		assert.equal(lsRes.exists, false);
		assert.equal(lsRes.settings.source, 'inline');

		await writeDynamicListSettings(formPath, 'Список', lsRes.settings);
		const lsResAfter = await readDynamicListSettings(formPath, 'Список', inlineFormXml);
		assert.equal(lsResAfter.exists, true);
		assert.equal(lsResAfter.settings.source, 'dcss');
		assert.equal(lsResAfter.settings.filter?.items.length, 1);
		assert.equal(lsResAfter.settings.order?.items.length, 1);
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});

test('edtDynamicListSettings: strict element order, user settings, and verbatim preservation of userFields/dataParameters/outputParameters/additionalProperties', () => {
	const richXml = `<?xml version="1.0" encoding="UTF-8"?>
<Settings xmlns="http://v8.1c.ru/8.1/data-composition-system/settings" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:style="http://v8.1c.ru/8.1/data/ui/style" xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system" xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web" xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows" xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core">
	<userFields>
		<item xsi:type="UserFieldExpression">
			<dataPath>ПользовательскоеПоле1</dataPath>
			<expression>1 + 1</expression>
		</item>
	</userFields>
	<selection>
		<item xsi:type="SelectedItemField">
			<field>Наименование</field>
		</item>
		<item xsi:type="SelectedItemAuto"/>
		<viewMode>Normal</viewMode>
		<userSettingID>sel-id-1</userSettingID>
	</selection>
	<filter>
		<item xsi:type="FilterItemComparison">
			<left xsi:type="dcscor:Field">Активен</left>
			<comparisonType>Equal</comparisonType>
			<right xsi:type="xs:boolean">true</right>
		</item>
		<viewMode>Normal</viewMode>
		<userSettingID>flt-id-1</userSettingID>
	</filter>
	<dataParameters>
		<dcscor:item xsi:type="SettingsParameterValue">
			<dcscor:parameter>Параметр1</dcscor:parameter>
			<dcscor:value xsi:type="xs:string">Значение1</dcscor:value>
		</dcscor:item>
	</dataParameters>
	<order>
		<item xsi:type="OrderItemField">
			<field>Дата</field>
			<orderType>Desc</orderType>
		</item>
		<item xsi:type="OrderItemAuto"/>
		<viewMode>Normal</viewMode>
		<userSettingID>ord-id-1</userSettingID>
	</order>
	<conditionalAppearance>
		<item>
			<selection/>
			<filter/>
			<appearance>
				<dcscor:item xsi:type="SettingsParameterValue">
					<dcscor:parameter>ЦветФона</dcscor:parameter>
					<dcscor:value xsi:type="v8ui:Color">web:Beige</dcscor:value>
				</dcscor:item>
			</appearance>
		</item>
		<viewMode>Normal</viewMode>
		<userSettingID>ca-id-1</userSettingID>
	</conditionalAppearance>
	<outputParameters>
		<dcscor:item xsi:type="SettingsParameterValue">
			<dcscor:parameter>Заголовок</dcscor:parameter>
			<dcscor:value xsi:type="v8:LocalStringType">
				<v8:item>
					<v8:lang>ru</v8:lang>
					<v8:content>Отчет</v8:content>
				</v8:item>
			</dcscor:value>
		</dcscor:item>
	</outputParameters>
	<item xsi:type="StructureItemGroup">
		<groupItems>
			<item xsi:type="GroupItemField">
				<field>Контрагент</field>
				<groupType>Hierarchy</groupType>
			</item>
		</groupItems>
		<viewMode>Normal</viewMode>
	</item>
	<additionalProperties>
		<v8:Property name="CustomProp">
			<v8:Value xsi:type="xs:string">ABC</v8:Value>
		</v8:Property>
	</additionalProperties>
	<itemsViewMode>Normal</itemsViewMode>
	<itemsUserSettingID>items-id-1</itemsUserSettingID>
	<itemsUserSettingPresentation xsi:type="v8:LocalStringType">
		<v8:item>
			<v8:lang>ru</v8:lang>
			<v8:content>Мои настройки</v8:content>
		</v8:item>
	</itemsUserSettingPresentation>
</Settings>`;

	const parsed: DynamicListSettingsDto = parseDynamicListSettingsXml(richXml);
	assert.ok(parsed.userFieldsRawXml?.includes('ПользовательскоеПоле1'));
	assert.ok(parsed.dataParametersRawXml?.includes('Параметр1'));
	assert.ok(parsed.outputParametersRawXml?.includes('Отчет'));
	assert.ok(parsed.additionalPropertiesRawXml?.includes('CustomProp'));
	assert.equal(parsed.selection?.items.length, 2);
	assert.equal(parsed.order?.items.length, 2);
	assert.equal(parsed.order?.items[0].kind, 'field');
	assert.equal(parsed.order?.items[1].kind, 'auto');
	assert.equal(parsed.items.length, 1);
	assert.equal(parsed.itemsViewMode, 'Normal');
	assert.equal(parsed.itemsUserSettingID, 'items-id-1');
	assert.equal(parsed.itemsUserSettingPresentation?.text, 'Мои настройки');

	const summary = summarizeDynamicListSettingsDto(parsed);
	assert.deepEqual(summary, { filterCount: 1, orderCount: 2, groupCount: 1, appearanceCount: 1 });

	// Mutate order & groups while preserving verbatim blocks
	let updated = updateDynamicListSettings(parsed, {
		order: {
			...parsed.order,
			items: [{ kind: 'field', field: 'Номер', orderType: 'Asc' }, { kind: 'auto' }],
		},
	});
	updated = upsertDynamicListGroup(updated, {
		kind: 'StructureItemGroup',
		groupItems: [{ kind: 'field', field: 'Склад', groupType: 'Items' }],
	});
	assert.equal(updated.items.length, 2);
	updated = deleteDynamicListGroup(updated, 1);
	assert.equal(updated.items.length, 1);

	const outXml = serializeDynamicListSettingsXml(updated, { eol: '\n' });
	const expectedOrder = [
		'<userFields>',
		'<selection>',
		'<filter>',
		'<dataParameters>',
		'<order>',
		'<conditionalAppearance>',
		'<outputParameters>',
		'<item xsi:type="StructureItemGroup">',
		'<additionalProperties>',
		'<itemsViewMode>Normal</itemsViewMode>',
		'<itemsUserSettingID>items-id-1</itemsUserSettingID>',
		'<itemsUserSettingPresentation ',
	];
	let pos = -1;
	for (const marker of expectedOrder) {
		const idx = outXml.indexOf(marker);
		assert.ok(idx > pos, `Expected "${marker}" after ${pos}, got ${idx}`);
		pos = idx;
	}
	assert.ok(outXml.includes('<field>Номер</field>'));
	assert.ok(outXml.includes('<v8:Property name="CustomProp">'));
});

test('DEMOAI27/cfg real corpus round-trip on temporary os.tmpdir() copies (5 ConditionalAppearance.dcssca + 26 ListSettings.dcss)', async (t) => {
	const demoCfgSrc = await resolveDemoCfgSrc();
	if (!demoCfgSrc) {
		t.skip('DEMOAI27/cfg corpus not found');
		return;
	}

	const caFiles = await collectFiles(demoCfgSrc, 'ConditionalAppearance.dcssca');
	const lsFiles = await collectFiles(demoCfgSrc, 'ListSettings.dcss');
	assert.ok(caFiles.length >= 5, `Expected >= 5 ConditionalAppearance.dcssca files, got ${caFiles.length}`);
	assert.ok(lsFiles.length >= 26, `Expected >= 26 ListSettings.dcss files, got ${lsFiles.length}`);

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-m2-corpus-'));
	try {
		for (const file of caFiles) {
			const raw = await fs.readFile(file, 'utf8');
			const doc = parseConditionalAppearanceXml(raw);
			assert.equal(doc.source, 'dcssca', `Failed to parse ${file}`);
			assert.ok(doc.items.length > 0, `Expected non-empty rules in ${file}`);

			const formCopyDir = path.join(tmpDir, 'ca', path.relative(demoCfgSrc, path.dirname(file)));
			await fs.mkdir(formCopyDir, { recursive: true });
			const fakeFormPath = path.join(formCopyDir, 'Form.form');
			await fs.copyFile(file, path.join(formCopyDir, 'ConditionalAppearance.dcssca'));

			const readBack = await readFormConditionalAppearance(fakeFormPath);
			assert.equal(readBack.exists, true);
			await writeFormConditionalAppearance(fakeFormPath, readBack.document);
			const roundTrippedRaw = await fs.readFile(path.join(formCopyDir, 'ConditionalAppearance.dcssca'), 'utf8');
			const reparsed = parseConditionalAppearanceXml(roundTrippedRaw);
			assert.deepEqual(
				{ ...reparsed, rootOpenTag: undefined },
				{ ...doc, rootOpenTag: undefined },
				`Round-trip mismatch for ${file}`
			);
			assert.equal(roundTrippedRaw.replace(/\r\n/g, '\n').trim(), raw.replace(/\r\n/g, '\n').trim(), `Exact XML diff in ${file}`);
		}

		for (const file of lsFiles) {
			const raw = await fs.readFile(file, 'utf8');
			const settings = parseDynamicListSettingsXml(raw);
			assert.equal(settings.source, 'dcss', `Failed to parse ${file}`);

			const extInfoCopyDir = path.join(tmpDir, 'ls', path.relative(demoCfgSrc, path.dirname(file)));
			await fs.mkdir(extInfoCopyDir, { recursive: true });
			await fs.copyFile(file, path.join(extInfoCopyDir, 'ListSettings.dcss'));

			const serialized = serializeDynamicListSettingsXml(settings, { eol: raw.includes('\r\n') ? '\r\n' : '\n' });
			const reparsed = parseDynamicListSettingsXml(serialized);
			assert.deepEqual(
				{ ...reparsed, rootOpenTag: undefined },
				{ ...settings, rootOpenTag: undefined },
				`Round-trip mismatch for ${file}`
			);
			assert.equal(serialized.replace(/\r\n/g, '\n').trim(), raw.replace(/\r\n/g, '\n').trim(), `Exact XML diff in ${file}`);
		}
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});
