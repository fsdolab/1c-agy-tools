/**
 * Node-тесты: добавление, редактирование и удаление реквизитов формы (`edtFormAttributeMutator`).
 */
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	addEdtFormAttribute,
	addEdtFormAttributeColumn,
	deleteEdtFormAttribute,
	deleteEdtFormAttributeColumn,
	parseValueTypeXml,
	readEdtFormAttributeDetails,
	repairEdtFormAttributeExtInfo,
	suggestEdtFormAttributeName,
	updateEdtFormAttribute,
	updateEdtFormAttributeColumn,
} from '../../features/metadata/edtFormAttributeMutator';
import {
	buildReferenceAttributesForEdt,
	formatEdtTypesSummary,
	listEdtFunctionalOptions,
	listEdtMainTableCatalog,
	listEdtRoles,
	readEdtMainTableFields,
	readRefChildrenByType,
} from '../../features/metadata/edtFormTypeCatalog';

const SAMPLE_FORM = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType>
      <types>DocumentObject.Заказ</types>
    </valueType>
    <main>true</main>
  </attributes>
</form:Form>
`;

test('edtFormAttributeMutator: добавляет, обновляет, добавляет колонку и удаляет реквизит формы', () => {
	assert.equal(suggestEdtFormAttributeName(SAMPLE_FORM), 'Реквизит1');

	const withAttr = addEdtFormAttribute(SAMPLE_FORM, { name: 'Реквизит1', type: 'ValueTable' });
	assert.ok(withAttr.includes('<name>Реквизит1</name>'));
	assert.ok(withAttr.includes('<id>2</id>'));
	assert.ok(withAttr.includes('<types>ValueTable</types>'));
	assert.equal(suggestEdtFormAttributeName(withAttr), 'Реквизит2');

	const withCol = addEdtFormAttributeColumn(withAttr, 'Реквизит1', { name: 'Сумма', type: 'Number', precision: 15, scale: 2 });
	assert.ok(withCol.includes('<columns>'));
	assert.ok(withCol.includes('<name>Сумма</name>'));
	assert.ok(withCol.includes('<precision>15</precision>'));
	assert.ok(withCol.includes('<scale>2</scale>'));

	const updated = updateEdtFormAttribute(withCol, 'Реквизит1', { name: 'ТаблицаПодбора', title: 'Таблица подбора', savedData: true });
	assert.ok(updated.includes('<name>ТаблицаПодбора</name>'));
	assert.ok(updated.includes('<value>Таблица подбора</value>'));
	assert.ok(updated.includes('<savedData>true</savedData>'));

	assert.throws(() => deleteEdtFormAttribute(updated, 'Объект'));
	const deleted = deleteEdtFormAttribute(updated, 'ТаблицаПодбора');
	assert.ok(!deleted.includes('<name>ТаблицаПодбора</name>'));
	assert.ok(deleted.includes('<name>Объект</name>'));
});

test('edtFormAttributeMutator: составные типы, квалификаторы String/Number/Date и обновление колонки', () => {
	const withComposite = addEdtFormAttribute(SAMPLE_FORM, {
		name: 'Аналитика',
		types: ['String', 'CatalogRef.Контрагенты', 'Number'],
		qualifiers: {
			stringLength: 50,
			stringFixed: true,
			numberPrecision: 12,
			numberScale: 3,
			numberNonNegative: true,
		},
	});
	const details = readEdtFormAttributeDetails(withComposite, 'Аналитика');
	assert.ok(details);
	assert.deepEqual(details.valueType.types, ['String', 'CatalogRef.Контрагенты', 'Number']);
	assert.equal(details.valueType.qualifiers.stringLength, 50);
	assert.equal(details.valueType.qualifiers.stringFixed, true);
	assert.equal(details.valueType.qualifiers.numberPrecision, 12);
	assert.equal(details.valueType.qualifiers.numberScale, 3);
	assert.equal(details.valueType.qualifiers.numberNonNegative, true);
	assert.equal(formatEdtTypesSummary(details.valueType.types), 'Строка, СправочникСсылка.Контрагенты, Число');

	const withTable = addEdtFormAttribute(SAMPLE_FORM, { name: 'Табл', type: 'ValueTable' });
	const withCol = addEdtFormAttributeColumn(withTable, 'Табл', { name: 'Период', type: 'Date', dateFractions: 'Date' });
	const updatedCol = updateEdtFormAttributeColumn(withCol, 'Табл', 'Период', {
		name: 'Момент',
		types: ['Date'],
		qualifiers: { dateFractions: 'DateTime' },
	});
	const colDetails = readEdtFormAttributeDetails(updatedCol, 'Табл', 'Момент');
	assert.ok(colDetails);
	assert.equal(colDetails.name, 'Момент');
	assert.equal(parseValueTypeXml(updatedCol.slice(updatedCol.indexOf('<columns>'))).qualifiers.dateFractions, 'DateTime');

	const afterDelCol = deleteEdtFormAttributeColumn(updatedCol, 'Табл', 'Момент');
	assert.equal(readEdtFormAttributeDetails(afterDelCol, 'Табл', 'Момент'), undefined);
});

test('buildReferenceAttributesForEdt: раскрывает ссылочные реквизиты формы (EnumRef -> Ссылка)', async () => {
	const tree = await buildReferenceAttributesForEdt(undefined, [
		{ name: 'Объект', main: true, type: { types: ['cfg:DocumentObject.Заказ'] } },
		{ name: 'СостояниеЗаказаПриСоздании', main: false, type: { types: ['cfg:EnumRef.СостоянияЗаказов'] } },
		{ name: 'ТаблицаЗначенийТест', main: false, type: { types: ['v8:ValueTable'] } },
	]);
	assert.equal(tree.Объект, undefined);
	assert.equal(tree.ТаблицаЗначенийТест, undefined);
	assert.ok(tree.СостояниеЗаказаПриСоздании?.some((n) => n.name === 'Ссылка' && n.type === 'Произвольный'));
});

test('edtFormAttributeMutator & DynamicList: создаёт и редактирует DynamicListExtInfo и строит дерево настроек', async () => {
	const withDl = addEdtFormAttribute(SAMPLE_FORM, { name: 'ДС', type: 'String' });
	const switchedToDl = updateEdtFormAttribute(withDl, 'ДС', { types: ['DynamicList'] });
	assert.ok(switchedToDl.includes('<extInfo xsi:type="form:DynamicListExtInfo">'));

	const updatedDl = updateEdtFormAttribute(switchedToDl, 'ДС', {
		dynamicList: {
			mainTable: 'Catalog.Контрагенты',
			customQuery: true,
			queryText: 'ВЫБРАТЬ Ссылка ИЗ Справочник.Контрагенты',
			dynamicDataRead: false,
		},
	});
	const details = readEdtFormAttributeDetails(updatedDl, 'ДС');
	assert.ok(details?.dynamicList);
	assert.equal(details.dynamicList.mainTable, 'Catalog.Контрагенты');
	assert.equal(details.dynamicList.customQuery, true);
	assert.equal(details.dynamicList.dynamicDataRead, false);
	assert.equal(details.dynamicList.autoSaveUserSettings, true);
	assert.equal(details.dynamicList.queryText, 'ВЫБРАТЬ Ссылка ИЗ Справочник.Контрагенты');

	const tree = await buildReferenceAttributesForEdt(undefined, [
		{ name: 'ДС', main: false, type: { types: ['cfg:DynamicList'] } },
	]);
	assert.ok(tree['ДС']?.some((n) => n.name === 'Порядок' && n.type === 'ПорядокКомпоновкиДанных'));
	assert.ok(tree['ДС']?.some((n) => n.name === 'Отбор' && n.type === 'ОтборКомпоновкиДанных'));
	assert.ok(tree['ДС']?.some((n) => n.name === 'Группировка' && n.type === 'ПоляГруппировкиКомпоновкиДанных'));
	assert.ok(tree['ДС']?.some((n) => n.name === 'Параметры' && n.type === 'ЗначенияПараметровДанныхКомпоновкиДанных'));
	assert.ok(tree['ДС']?.some((n) => n.name === 'КомпоновщикНастроек' && n.type === 'КомпоновщикНастроекКомпоновкиДанных'));
});

test('edtFormAttributeMutator: авто-генерация и очистка ExtInfo для всех 9 типов + keyType + customQuery', () => {
	const cases: ReadonlyArray<readonly [string, string]> = [
		['DynamicList', 'form:DynamicListExtInfo'],
		['ValueList', 'form:ValueListExtInfo'],
		['SpreadsheetDocument', 'form:SpreadsheetDocumentExtInfo'],
		['Chart', 'form:ChartExtInfo'],
		['GanttChart', 'form:GanttChartExtInfo'],
		['Dendrogram', 'form:DendrogramExtInfo'],
		['GeographicalSchema', 'form:GeographicalSchemaExtInfo'],
		['GraphicalSchema', 'form:GraphicalSchemeExtInfo'],
		['Planner', 'form:PlannerExtInfo'],
	];

	for (const [idx, [typeName, extXsi]] of cases.entries()) {
		const attrName = `Тест${idx}`;
		const added = addEdtFormAttribute(SAMPLE_FORM, { name: attrName, type: typeName });
		assert.ok(added.includes(`<extInfo xsi:type="${extXsi}"`), `Отсутствует ${extXsi} при добавлении ${typeName}`);
		const det = readEdtFormAttributeDetails(added, attrName);
		assert.equal(det?.extInfoXsiType, extXsi);
		assert.equal(det?.hasXmlExtInfo, true);
	}

	// Переключение ValueTable с колонкой -> ValueList (с itemValueType) -> String очищает колонки и extInfo
	let xml = addEdtFormAttribute(SAMPLE_FORM, { name: 'Универсал', type: 'ValueTable' });
	xml = addEdtFormAttributeColumn(xml, 'Универсал', { name: 'Кол1', type: 'String' });
	assert.ok(xml.includes('<columns>'));

	xml = updateEdtFormAttribute(xml, 'Универсал', {
		types: ['ValueList'],
		valueList: {
			itemValueType: { types: ['CatalogRef.Контрагенты', 'String'], qualifiers: { stringLength: 40 } },
		},
	});
	assert.ok(!xml.includes('<columns>'));
	assert.ok(xml.includes('<extInfo xsi:type="form:ValueListExtInfo">'));
	assert.ok(xml.includes('<itemValueType>'));
	const vlDet = readEdtFormAttributeDetails(xml, 'Универсал');
	assert.deepEqual(vlDet?.valueList?.itemValueType.types, ['CatalogRef.Контрагенты', 'String']);
	assert.equal(vlDet?.valueList?.itemValueType.qualifiers.stringLength, 40);

	// Переход в DynamicList, настройка keyType/keyField при пустой mainTable, затем сброс в Auto при выборе mainTable и отключение customQuery
	xml = updateEdtFormAttribute(xml, 'Универсал', {
		types: ['DynamicList'],
		dynamicList: {
			mainTable: '',
			customQuery: true,
			queryText: 'ВЫБРАТЬ Заказ.Ссылка КАК Ссылка ИЗ Документ.Заказ КАК Заказ',
			keyType: 'FieldValue',
			keyField: ['Ссылка'],
		},
	});
	assert.ok(!xml.includes('form:ValueListExtInfo'));
	assert.ok(xml.includes('<keyType>FieldValue</keyType>'));
	assert.ok(xml.includes('<keyField>Ссылка</keyField>'));

	xml = updateEdtFormAttribute(xml, 'Универсал', {
		dynamicList: { mainTable: 'Document.Заказ', customQuery: false },
	});
	assert.ok(!xml.includes('<queryText>'));
	assert.ok(!xml.includes('<keyType>'));
	assert.ok(!xml.includes('<keyField>'));

	// Переход в String удаляет DynamicListExtInfo
	xml = updateEdtFormAttribute(xml, 'Универсал', { types: ['String'] });
	assert.ok(!xml.includes('<extInfo'));
});

test('edtFormAttributeMutator: AdjustableBoolean (<view>/<edit>) и <functionalOptions>', () => {
	const added = addEdtFormAttribute(SAMPLE_FORM, { name: 'СуммаСкидки', type: 'Number' });
	const updated = updateEdtFormAttribute(added, 'СуммаСкидки', {
		view: {
			common: true,
			forRoles: [{ role: 'Role.МенеджерПоПродажам', value: false }],
		},
		edit: {
			common: false,
			forRoles: [{ role: 'Role.Администратор', value: true }],
		},
		functionalOptions: ['FunctionalOption.ВалютныйУчет'],
	});
	const det = readEdtFormAttributeDetails(updated, 'СуммаСкидки');
	assert.ok(det);
	assert.equal(det.view.common, true);
	assert.deepEqual(det.view.forRoles, [{ role: 'Role.МенеджерПоПродажам', value: false }]);
	assert.equal(det.edit.common, false);
	assert.deepEqual(det.edit.forRoles, [{ role: 'Role.Администратор', value: true }]);
	assert.deepEqual(det.functionalOptions, ['FunctionalOption.ВалютныйУчет']);
});

test('ремонт сломанного ДС в памяти и чтение ролей/ФО/основных таблиц на изолированной EDT-фикстуре', async () => {
	const brokenFormXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <attributes>
    <name>ДС</name>
    <id>2</id>
    <valueType><types>DynamicList</types></valueType>
  </attributes>
</form:Form>`;
	const brokenDl = readEdtFormAttributeDetails(brokenFormXml, 'ДС');
	assert.ok(brokenDl);
	assert.equal(brokenDl.dynamicList?.hasXmlExtInfo, false);

	const repairedXml = repairEdtFormAttributeExtInfo(brokenFormXml, 'ДС');
	const fixedDl = readEdtFormAttributeDetails(repairedXml, 'ДС');
	assert.ok(fixedDl?.dynamicList);
	assert.equal(fixedDl.dynamicList.hasXmlExtInfo, true);
	assert.equal(fixedDl.dynamicList.dynamicDataRead, true);
	assert.equal(fixedDl.dynamicList.autoSaveUserSettings, true);

	const tmpSrc = await fs.mkdtemp(path.join(os.tmpdir(), 'edt-dl-fixture-'));
	try {
		await fs.mkdir(path.join(tmpSrc, 'Roles', 'Администратор'), { recursive: true });
		await fs.writeFile(
			path.join(tmpSrc, 'Roles', 'Администратор', 'Администратор.mdo'),
			'<mdclass:Role xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"><name>Администратор</name></mdclass:Role>',
			'utf8'
		);
		await fs.mkdir(path.join(tmpSrc, 'FunctionalOptions', 'ВалютныйУчет'), { recursive: true });
		await fs.writeFile(
			path.join(tmpSrc, 'FunctionalOptions', 'ВалютныйУчет', 'ВалютныйУчет.mdo'),
			'<mdclass:FunctionalOption xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"><name>ВалютныйУчет</name></mdclass:FunctionalOption>',
			'utf8'
		);
		await fs.mkdir(path.join(tmpSrc, 'Documents', 'Заказ'), { recursive: true });
		await fs.writeFile(
			path.join(tmpSrc, 'Documents', 'Заказ', 'Заказ.mdo'),
			'<mdclass:Document xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"><name>Заказ</name></mdclass:Document>',
			'utf8'
		);

		const roles = await listEdtRoles(tmpSrc);
		assert.ok(roles.some((r) => r.name === 'Администратор'));
		const fos = await listEdtFunctionalOptions(tmpSrc);
		assert.ok(fos.some((f) => f.name === 'ВалютныйУчет'));
		const tables = await listEdtMainTableCatalog(tmpSrc);
		assert.ok(tables.some((g) => g.id === 'Document' && g.items.some((i) => i.name === 'Заказ')));
		const orderFields = await readEdtMainTableFields(tmpSrc, 'Document.Заказ');
		assert.ok(orderFields.some((f) => f.name === 'Ref'));
	} finally {
		await fs.rm(tmpSrc, { recursive: true, force: true });
	}
});

test('readRefChildrenByType: лениво читает многоуровневую иерархию ссылок .mdo', async () => {
	const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'edt-ref-'));
	try {
		await fs.mkdir(path.join(tmp, 'Catalogs', 'Контрагенты'), { recursive: true });
		await fs.writeFile(
			path.join(tmp, 'Catalogs', 'Контрагенты', 'Контрагенты.mdo'),
			`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">
  <name>Контрагенты</name>
  <attributes>
    <name>Регион</name>
    <synonym><key>ru</key><value>Регион</value></synonym>
    <type><types>CatalogRef.Регионы</types></type>
  </attributes>
</mdclass:Catalog>`,
			'utf8'
		);
		const children = await readRefChildrenByType(tmp, 'CatalogRef.Контрагенты');
		const regionNode = children.find((n) => n.name === 'Регион');
		assert.ok(regionNode);
		assert.equal(regionNode.type, 'СправочникСсылка.Регионы');
		assert.equal(regionNode.refType, 'CatalogRef.Регионы');
		assert.equal(regionNode.expandable, true);
	} finally {
		await fs.rm(tmp, { recursive: true, force: true });
	}
});
