/**
 * Node-тесты: парсер, lossless `.mdo` мутатор, `Ext/Predefined.xml` и валидатор предопределённых элементов.
 */
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	countPredefinedItems,
	isPredefinedSupportedKind,
	parseConfiguratorObjectMeta,
	parseConfiguratorPredefinedXml,
	parseEdtMdoPredefined,
	resolvePredefinedFileTarget,
	serializeConfiguratorPredefinedXml,
	updateEdtMdoPredefined,
	validatePredefinedDocument,
	type PredefinedItemDto,
	type PredefinedOwnerMeta,
} from '../../features/metadata/predefinedSpec';

test('predefinedSpec: поддерживаемые виды и разрешение путей EDT / XML', () => {
	assert.equal(isPredefinedSupportedKind('Catalog'), true);
	assert.equal(isPredefinedSupportedKind('ChartOfCharacteristicTypes'), true);
	assert.equal(isPredefinedSupportedKind('ChartOfAccounts'), true);
	assert.equal(isPredefinedSupportedKind('ChartOfCalculationTypes'), true);
	assert.equal(isPredefinedSupportedKind('Document'), false);
	assert.equal(isPredefinedSupportedKind('Enum'), false);

	const edtPath = path.join('D:', 'proj', 'src', 'Catalogs', 'ВидыЦен', 'ВидыЦен.mdo');
	assert.deepEqual(resolvePredefinedFileTarget(edtPath), {
		format: 'edt',
		metaFilePath: edtPath,
		dataFilePath: edtPath,
	});

	const xmlMeta = path.join('D:', 'dump', 'Catalogs', 'ВидыЦен.xml');
	const xmlPredef = path.join('D:', 'dump', 'Catalogs', 'ВидыЦен', 'Ext', 'Predefined.xml');
	assert.deepEqual(resolvePredefinedFileTarget(xmlMeta), {
		format: 'xml',
		metaFilePath: xmlMeta,
		dataFilePath: xmlPredef,
	});
	assert.deepEqual(resolvePredefinedFileTarget(xmlPredef), {
		format: 'xml',
		metaFilePath: xmlMeta,
		dataFilePath: xmlPredef,
	});
});

const SAMPLE_PRICE_TYPES_MDO = [
	'<?xml version="1.0" encoding="UTF-8"?>',
	'<mdclass:Catalog xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="94979b38-b72c-4927-b64b-af157f59fd16">',
	'  <producedTypes>',
	'    <objectType typeId="e0dc9abc-ecb0-4a98-9499-735261f00f43" valueTypeId="3b1d088f-7302-4f5e-811a-1e0cdb5e0f67"/>',
	'    <refType typeId="1ca9ad83-1396-40df-8506-85f29e42ab1f" valueTypeId="d474d065-9257-402d-adcb-9c5b5e8ad675"/>',
	'  </producedTypes>',
	'  <name>ВидыЦен</name>',
	'  <synonym>',
	'    <key>ru</key>',
	'    <value>Виды цен</value>',
	'  </synonym>',
	'  <standardAttributes>',
	'    <dataHistory>Use</dataHistory>',
	'    <name>PredefinedDataName</name>',
	'    <fillValue xsi:type="core:UndefinedValue"/>',
	'  </standardAttributes>',
	'  <standardAttributes>',
	'    <dataHistory>Use</dataHistory>',
	'    <name>Predefined</name>',
	'    <fillValue xsi:type="core:UndefinedValue"/>',
	'  </standardAttributes>',
	'  <levelCount>2</levelCount>',
	'  <foldersOnTop>true</foldersOnTop>',
	'  <codeLength>9</codeLength>',
	'  <descriptionLength>25</descriptionLength>',
	'  <codeType>String</codeType>',
	'  <codeAllowedLength>Variable</codeAllowedLength>',
	'  <checkUnique>true</checkUnique>',
	'  <autonumbering>true</autonumbering>',
	'  <defaultPresentation>AsDescription</defaultPresentation>',
	'  <predefined>',
	'    <items id="0152d17f-1c8f-4164-9740-eb35cec7a9b1">',
	'      <name>Закупочная</name>',
	'      <description>Закупочная</description>',
	'      <code xsi:type="core:StringValue">',
	'        <value>000000010</value>',
	'      </code>',
	'    </items>',
	'  </predefined>',
	'  <editType>InDialog</editType>',
	'  <quickChoice>true</quickChoice>',
	'  <choiceMode>BothWays</choiceMode>',
	'</mdclass:Catalog>',
	'',
].join('\r\n');

test('predefinedSpec: парсинг и lossless round-trip мутация на фикстуре Catalog ВидыЦен.mdo', () => {
	const originalMdo = SAMPLE_PRICE_TYPES_MDO;
	const parsed = parseEdtMdoPredefined(originalMdo, 'Catalog', 'ВидыЦен');

	assert.equal(parsed.meta.kind, 'Catalog');
	assert.equal(parsed.meta.objectName, 'ВидыЦен');
	assert.equal(parsed.meta.codeLength, 9);
	assert.equal(parsed.meta.codeType, 'String');
	assert.equal(parsed.meta.descriptionLength, 25);
	assert.equal(parsed.meta.checkUnique, true);
	assert.equal(parsed.meta.hierarchical, false);
	assert.equal(parsed.items.length, 1);
	assert.deepEqual(parsed.items[0], {
		id: '0152d17f-1c8f-4164-9740-eb35cec7a9b1',
		name: 'Закупочная',
		description: 'Закупочная',
		code: '000000010',
		children: [],
	});

	// 1. Добавление второго элемента: окружение вокруг <predefined> остаётся байт-в-байт прежним
	const addedItem: PredefinedItemDto = {
		id: '11111111-2222-4333-8444-555555555555',
		name: 'Оптовая',
		description: 'Оптовая цена',
		code: '000000020',
		children: [],
	};
	const withAdded = updateEdtMdoPredefined(originalMdo, [...parsed.items, addedItem], parsed.meta);
	const markerStart = '  <defaultPresentation>AsDescription</defaultPresentation>';
	const markerEnd = '  <editType>InDialog</editType>';
	assert.equal(
		withAdded.slice(0, withAdded.indexOf(markerStart) + markerStart.length),
		originalMdo.slice(0, originalMdo.indexOf(markerStart) + markerStart.length),
		'Строки до <predefined> не должны измениться'
	);
	assert.equal(
		withAdded.slice(withAdded.indexOf(markerEnd)),
		originalMdo.slice(originalMdo.indexOf(markerEnd)),
		'Строки после <predefined> не должны измениться'
	);

	const reparsedAdded = parseEdtMdoPredefined(withAdded, 'Catalog', 'ВидыЦен');
	assert.equal(reparsedAdded.items.length, 2);
	assert.equal(reparsedAdded.items[1].name, 'Оптовая');

	// 2. Удаление добавленного элемента возвращает исходный файл байт-в-байт
	const restored = updateEdtMdoPredefined(withAdded, parsed.items, parsed.meta);
	assert.equal(restored, originalMdo);

	// 3. Полное удаление <predefined> и повторная вставка исходного элемента
	const cleared = updateEdtMdoPredefined(originalMdo, [], parsed.meta);
	assert.ok(!cleared.includes('<predefined>'));
	assert.ok(cleared.includes('<name>Predefined</name>'), 'standardAttributes Predefined не должен затрагиваться');
	const reinserted = updateEdtMdoPredefined(cleared, parsed.items, parsed.meta);
	assert.equal(reinserted, originalMdo);
});

test('predefinedSpec: round-trip для ChartOfAccounts в EDT .mdo и Ext/Predefined.xml', () => {
	const baseMdo = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<mdclass:ChartOfAccounts xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa">',
		'  <name>Хозрасчетный</name>',
		'  <codeLength>8</codeLength>',
		'  <descriptionLength>120</descriptionLength>',
		'  <checkUnique>true</checkUnique>',
		'  <editType>InDialog</editType>',
		'  <accountingFlags uuid="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb">',
		'    <name>Валютный</name>',
		'  </accountingFlags>',
		'  <accountingFlags uuid="cccccccc-cccc-4ccc-8ccc-cccccccccccc">',
		'    <name>Количественный</name>',
		'  </accountingFlags>',
		'  <extDimensionAccountingFlags uuid="dddddddd-dddd-4ddd-8ddd-dddddddddddd">',
		'    <name>Суммовой</name>',
		'  </extDimensionAccountingFlags>',
		'</mdclass:ChartOfAccounts>',
		'',
	].join('\r\n');

	const initialParsed = parseEdtMdoPredefined(baseMdo, 'ChartOfAccounts', 'Хозрасчетный');
	assert.equal(initialParsed.meta.hierarchical, true);
	assert.equal(initialParsed.meta.hierarchyType, 'HierarchyOfItems');
	assert.deepEqual(initialParsed.meta.availableAccountingFlags, ['Валютный', 'Количественный']);
	assert.deepEqual(initialParsed.meta.availableExtDimensionAccountingFlags, ['Суммовой']);
	assert.equal(initialParsed.items.length, 0);

	const items: PredefinedItemDto[] = [
		{
			id: '10000000-0000-4000-8000-000000000001',
			name: 'РасчетыСКонтрагентами',
			description: 'Расчёты с контрагентами',
			code: '60',
			accountType: 'ActivePassive',
			offBalance: false,
			order: '60',
			accountingFlags: ['Валютный'],
			extDimensionTypes: [
				{
					name: 'ChartOfCharacteristicTypes.ВидыСубконто.Контрагенты',
					turnoversOnly: true,
					accountingFlags: ['Суммовой'],
				},
			],
			children: [
				{
					id: '10000000-0000-4000-8000-000000000002',
					name: 'РасчетыСПоставщиками',
					description: 'Расчёты с поставщиками',
					code: '60.01',
					accountType: 'Passive',
					offBalance: true,
					order: '60.01',
					accountingFlags: ['Валютный', 'Количественный'],
					children: [],
				},
			],
		},
	];

	// EDT round-trip
	const updatedMdo = updateEdtMdoPredefined(baseMdo, items, initialParsed.meta);
	assert.ok(updatedMdo.includes('\r\n  <predefined>\r\n'), 'Сохраняется CRLF и 2-пробельный отступ');
	assert.ok(updatedMdo.includes('<childItems id="10000000-0000-4000-8000-000000000002">'));
	assert.ok(updatedMdo.includes('<accountType>ActivePassive</accountType>'));
	assert.ok(updatedMdo.includes('<offBalance>true</offBalance>'));
	const reparsedEdt = parseEdtMdoPredefined(updatedMdo, 'ChartOfAccounts', 'Хозрасчетный');
	assert.equal(countPredefinedItems(reparsedEdt.items), 2);
	assert.equal(reparsedEdt.items[0].accountType, 'ActivePassive');
	assert.equal(reparsedEdt.items[0].order, '60');
	assert.deepEqual(reparsedEdt.items[0].accountingFlags, ['Валютный']);
	assert.deepEqual(reparsedEdt.items[0].extDimensionTypes, [
		{
			name: 'ChartOfCharacteristicTypes.ВидыСубконто.Контрагенты',
			turnoversOnly: true,
			accountingFlags: ['Суммовой'],
		},
	]);
	assert.equal(reparsedEdt.items[0].children[0].offBalance, true);
	assert.deepEqual(reparsedEdt.items[0].children[0].accountingFlags, ['Валютный', 'Количественный']);

	// Ext/Predefined.xml round-trip
	const xmlOut = serializeConfiguratorPredefinedXml(items, {
		...initialParsed.meta,
		format: 'xml',
		xmlVersion: '2.18',
	});
	assert.ok(xmlOut.includes('xsi:type="ChartOfAccountsPredefinedItems"'));
	assert.ok(xmlOut.includes('<AccountType>ActivePassive</AccountType>'));
	assert.ok(xmlOut.includes('<Flag ref="AccountingFlag.Валютный">true</Flag>'));
	assert.ok(xmlOut.includes('<Flag ref="AccountingFlag.Количественный">false</Flag>'));
	assert.ok(xmlOut.includes('<Turnover>true</Turnover>'));
	const reparsedXml = parseConfiguratorPredefinedXml(xmlOut, { ...initialParsed.meta, format: 'xml' });
	assert.equal(reparsedXml.length, 1);
	assert.equal(reparsedXml[0].accountType, 'ActivePassive');
	assert.equal(reparsedXml[0].children[0].offBalance, true);
	assert.deepEqual(reparsedXml[0].extDimensionTypes, [
		{
			name: 'ChartOfCharacteristicTypes.ВидыСубконто.Контрагенты',
			turnoversOnly: true,
			accountingFlags: ['Суммовой'],
		},
	]);
});

test('predefinedSpec: round-trip для ChartOfCharacteristicTypes и ChartOfCalculationTypes в EDT и XML', () => {
	const pvcMdo = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<mdclass:ChartOfCharacteristicTypes xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">',
		'  <name>ВидыСубконто</name>',
		'  <hierarchical>true</hierarchical>',
		'  <codeLength>9</codeLength>',
		'  <descriptionLength>50</descriptionLength>',
		'  <checkUnique>true</checkUnique>',
		'</mdclass:ChartOfCharacteristicTypes>',
	].join('\n');

	const pvcParsed = parseEdtMdoPredefined(pvcMdo, 'ChartOfCharacteristicTypes', 'ВидыСубконто');
	assert.equal(pvcParsed.meta.hierarchical, true);
	assert.equal(pvcParsed.meta.hierarchyType, 'HierarchyFoldersAndItems');

	const pvcItems: PredefinedItemDto[] = [
		{
			id: '20000000-0000-4000-8000-000000000001',
			name: 'ОсновныеСубконто',
			description: 'Основные субконто',
			code: '000000001',
			isFolder: true,
			children: [
				{
					id: '20000000-0000-4000-8000-000000000002',
					name: 'Контрагенты',
					description: 'Контрагенты',
					code: '000000002',
					isFolder: false,
					types: ['String', 'CatalogRef.Контрагенты'],
					children: [],
				},
			],
		},
	];

	const updatedPvcMdo = updateEdtMdoPredefined(pvcMdo, pvcItems, pvcParsed.meta);
	const reparsedPvcEdt = parseEdtMdoPredefined(updatedPvcMdo, 'ChartOfCharacteristicTypes', 'ВидыСубконто');
	assert.equal(reparsedPvcEdt.items[0].isFolder, true);
	assert.deepEqual(reparsedPvcEdt.items[0].children[0].types, ['String', 'CatalogRef.Контрагенты']);

	const pvcXml = serializeConfiguratorPredefinedXml(pvcItems, { ...pvcParsed.meta, format: 'xml' });
	assert.ok(pvcXml.includes('xsi:type="PlanOfCharacteristicKindPredefinedItems"'));
	assert.ok(pvcXml.includes('<v8:Type>xs:string</v8:Type>'));
	assert.ok(pvcXml.includes('<v8:Type>cfg:CatalogRef.Контрагенты</v8:Type>'));
	const reparsedPvcXml = parseConfiguratorPredefinedXml(pvcXml, { ...pvcParsed.meta, format: 'xml' });
	assert.equal(reparsedPvcXml[0].isFolder, true);
	assert.deepEqual(reparsedPvcXml[0].children[0].types, ['String', 'CatalogRef.Контрагенты']);

	// ChartOfCalculationTypes (включая parseConfiguratorObjectMeta + Number code)
	const calcObjXml = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses">',
		'  <ChartOfCalculationTypes>',
		'    <Properties>',
		'      <Name>ОсновныеНачисления</Name>',
		'      <CodeLength>5</CodeLength>',
		'      <DescriptionLength>50</DescriptionLength>',
		'      <CodeType>Number</CodeType>',
		'      <CodeAllowedLength>Variable</CodeAllowedLength>',
		'    </Properties>',
		'  </ChartOfCalculationTypes>',
		'</MetaDataObject>',
	].join('\n');
	const calcMeta = parseConfiguratorObjectMeta(calcObjXml, 'ChartOfCalculationTypes', 'ОсновныеНачисления');
	assert.equal(calcMeta.codeType, 'Number');
	assert.equal(calcMeta.codeLength, 5);

	const calcItems: PredefinedItemDto[] = [
		{
			id: '30000000-0000-4000-8000-000000000001',
			name: 'Премия',
			description: 'Ежемесячная премия',
			code: '10',
			actionPeriodIsBase: true,
			base: ['ChartOfCalculationTypes.ОсновныеНачисления.Оклад'],
			leading: ['ChartOfCalculationTypes.ОсновныеНачисления.Оклад'],
			displaced: ['ChartOfCalculationTypes.ОсновныеНачисления.Отпуск'],
			children: [],
		},
	];

	const calcXml = serializeConfiguratorPredefinedXml(calcItems, calcMeta);
	assert.ok(calcXml.includes('xsi:type="CalculationTypePredefinedItems"'));
	assert.ok(calcXml.includes('<Code xsi:type="xs:decimal">10</Code>'));
	assert.ok(calcXml.includes('<ActionPeriodIsBase>true</ActionPeriodIsBase>'));
	assert.ok(calcXml.includes('<CalculationType>ChartOfCalculationTypes.ОсновныеНачисления.Оклад</CalculationType>'));
	const reparsedCalcXml = parseConfiguratorPredefinedXml(calcXml, calcMeta);
	assert.deepEqual(reparsedCalcXml, calcItems);

	const calcMdoBase = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<mdclass:ChartOfCalculationTypes xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">',
		'  <name>ОсновныеНачисления</name>',
		'  <codeLength>5</codeLength>',
		'  <descriptionLength>50</descriptionLength>',
		'  <codeType>Number</codeType>',
		'</mdclass:ChartOfCalculationTypes>',
	].join('\n');
	const calcMetaEdt = parseEdtMdoPredefined(calcMdoBase, 'ChartOfCalculationTypes', 'ОсновныеНачисления').meta;
	const updatedCalcMdo = updateEdtMdoPredefined(calcMdoBase, calcItems, calcMetaEdt);
	assert.ok(updatedCalcMdo.includes('<code xsi:type="core:NumberValue">'));
	const reparsedCalcEdt = parseEdtMdoPredefined(updatedCalcMdo, 'ChartOfCalculationTypes', 'ОсновныеНачисления');
	assert.deepEqual(reparsedCalcEdt.items, calcItems);
});

test('predefinedSpec: валидация имён, кодов, наименований, папок и глубины иерархии', () => {
	const meta: PredefinedOwnerMeta = {
		kind: 'Catalog',
		objectName: 'Товары',
		format: 'edt',
		codeLength: 4,
		codeType: 'Number',
		codeAllowedLength: 'Variable',
		descriptionLength: 10,
		checkUnique: true,
		hierarchical: true,
		hierarchyType: 'HierarchyOfItems',
		limitLevelCount: true,
		levelCount: 2,
	};

	const items: PredefinedItemDto[] = [
		{
			id: '1',
			name: 'Основной',
			description: 'Очень длинное наименование',
			code: 'ABC',
			isFolder: true,
			children: [
				{
					id: '2',
					name: 'основной',
					description: 'Ок',
					code: '12345',
					children: [
						{
							id: '3',
							name: '123Невалид',
							description: 'Глубокий',
							code: '12345',
							children: [],
						},
					],
				},
			],
		},
	];

	const issues = validatePredefinedDocument(items, meta);
	const messages = issues.map((i) => i.message);
	assert.ok(messages.some((m) => m.includes('Дублирующееся имя')), 'Должна быть ошибка дубля имени без учёта регистра');
	assert.ok(messages.some((m) => m.includes('допустимым идентификатором 1С')), 'Должна быть ошибка идентификатора');
	assert.ok(messages.some((m) => m.includes('Длина наименования')), 'Должна быть ошибка длины наименования');
	assert.ok(messages.some((m) => m.includes('Длина кода')), 'Должна быть ошибка длины кода');
	assert.ok(messages.some((m) => m.includes('только цифры')), 'Должна быть ошибка нечислового кода');
	assert.ok(messages.some((m) => m.includes('Неуникальный код')), 'Должна быть ошибка дубля кода при checkUnique');
	assert.ok(messages.some((m) => m.includes('Группа (папка) запрещена')), 'Должна быть ошибка папки при HierarchyOfItems');
	assert.ok(messages.some((m) => m.includes('Глубина иерархии')), 'Должна быть ошибка превышения levelCount');
});
