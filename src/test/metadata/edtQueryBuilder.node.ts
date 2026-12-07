/**
 * Node-тесты: конструктор запросов 1С (`edtQueryBuilder`), спецификация 14 типов элементов (`edtFormItemSpec`),
 * автодобавление колонок таблиц (`edtFormItemMutator`) и расширенная сериализация `DynamicListExtInfo` (`edtFormAttributeMutator`).
 */
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	extractQueryParameters,
	extractQuerySourceTables,
	formatQueryTableRuLabel,
	generateQueryText,
	parseQueryTextToModel,
	queryTableNameToEdtMainTable,
	validateDynamicListQuery,
} from '../../features/metadata/edtQueryBuilder';
import {
	FORM_ITEM_TYPE_CATALOG,
	getAllowedChildItemKinds,
	getDefaultFieldTypeForDataType,
} from '../../features/metadata/edtFormItemSpec';
import {
	addEdtFormItem,
	replaceEdtTableColumns,
	suggestEdtFormItemName,
} from '../../features/metadata/edtFormItemMutator';
import {
	addEdtFormAttribute,
	readEdtFormAttributeDetails,
	updateEdtFormAttribute,
} from '../../features/metadata/edtFormAttributeMutator';
import {
	readEdtFormItemOwnProperties,
	updateEdtFormItemProperties,
} from '../../features/metadata/edtFormPropertyMutator';

test('edtQueryBuilder: генерация и обратный парсинг запроса с кириллицей, JOIN, виртуальной таблицей и группировкой', () => {
	const model = {
		tables: [
			{ table: 'Документ.Заказ', alias: 'Заказ' },
			{ table: 'РегистрСведений.ЦеныТоваров.СрезПоследних', alias: 'Цены', virtualParams: '&ДатаСреза' },
		],
		joins: [
			{
				leftTable: 'Заказ',
				rightTable: 'Цены',
				joinType: 'LEFT' as const,
				condition: 'Заказ.Номенклатура = Цены.Товар',
			},
		],
		fields: [
			{ expression: 'Заказ.Ссылка', alias: 'Ссылка', aggregate: '' as const },
			{ expression: 'Цены.Цена', alias: 'ИтогоЦена', aggregate: 'SUM' as const },
		],
		groupByFields: ['Заказ.Ссылка'],
		conditions: [{ active: true, field: 'Заказ.Проведен', operator: '=', value: '&Проведен', raw: 'Заказ.Проведен = &Проведен И Цены.Цена > 0' }],
		orderBy: [{ field: 'Ссылка', direction: 'DESC' as const }],
		options: {
			distinct: true,
			allowed: true,
			topCount: 50,
			autoOrder: false,
		},
	};

	const text = generateQueryText(model);
	assert.ok(text.includes('ВЫБРАТЬ РАЗРЕШЕННЫЕ РАЗЛИЧНЫЕ ПЕРВЫЕ 50'));
	assert.ok(text.includes('СУММА(Цены.Цена) КАК ИтогоЦена'));
	assert.ok(text.includes('Документ.Заказ КАК Заказ'));
	assert.ok(text.includes('РегистрСведений.ЦеныТоваров.СрезПоследних(&ДатаСреза) КАК Цены'));
	assert.ok(text.includes('ЛЕВОЕ СОЕДИНЕНИЕ РегистрСведений.ЦеныТоваров.СрезПоследних(&ДатаСреза) КАК Цены'));
	assert.ok(text.includes('СГРУППИРОВАТЬ ПО'));
	assert.ok(text.includes('УПОРЯДОЧИТЬ ПО'));

	const reparsed = parseQueryTextToModel(text);
	assert.equal(reparsed.options.distinct, true);
	assert.equal(reparsed.options.allowed, true);
	assert.equal(reparsed.options.topCount, 50);
	assert.equal(reparsed.tables.length, 2);
	assert.equal(reparsed.tables[0].table, 'Документ.Заказ');
	assert.equal(reparsed.tables[1].virtualParams, '&ДатаСреза');
	assert.equal(reparsed.joins.length, 1);
	assert.equal(reparsed.joins[0].joinType, 'LEFT');
	assert.equal(reparsed.fields.length, 2);
	assert.equal(reparsed.fields[1].aggregate, 'SUM');
	assert.deepEqual(reparsed.groupByFields, ['Заказ.Ссылка']);
	assert.equal(reparsed.orderBy.length, 1);
	assert.equal(reparsed.orderBy[0].direction, 'DESC');

	assert.deepEqual(extractQueryParameters(text), ['ДатаСреза', 'Проведен']);
	const sources = extractQuerySourceTables(text);
	assert.equal(sources.length, 2);
	assert.equal(sources[0].edtMainTable, 'Document.Заказ');
	assert.equal(sources[1].edtMainTable, 'InformationRegister.ЦеныТоваров');
});

test('edtQueryBuilder: конвертация имен таблиц и валидация динамического списка (основная таблица необязательна)', () => {
	assert.equal(queryTableNameToEdtMainTable('Справочник.Номенклатура'), 'Catalog.Номенклатура');
	assert.equal(queryTableNameToEdtMainTable('РегистрНакопления.Остатки.ОстаткиИОбороты'), 'AccumulationRegister.Остатки');
	assert.equal(formatQueryTableRuLabel('Document.Заказ'), 'Документ.Заказ');

	// Оба поля пустые -> предупреждение
	assert.ok(validateDynamicListQuery({ queryText: '', mainTable: '', customQuery: true }).warnings.length > 0);
	// mainTable + УПОРЯДОЧИТЬ ПО -> ошибка
	assert.ok(
		validateDynamicListQuery({
			queryText: 'ВЫБРАТЬ Заказ.Ссылка КАК Ссылка ИЗ Документ.Заказ КАК Заказ УПОРЯДОЧИТЬ ПО Заказ.Ссылка',
			mainTable: 'Document.Заказ',
			customQuery: true,
		}).errors.length > 0
	);
	// Произвольный запрос без основной таблицы -> допустимо (0 ошибок)
	assert.equal(
		validateDynamicListQuery({
			queryText: 'ВЫБРАТЬ Заказ.Ссылка КАК Ссылка ИЗ Документ.Заказ КАК Заказ',
			mainTable: '',
			customQuery: true,
			keyType: 'Auto',
		}).errors.length,
		0
	);
	// FieldValue без keyField -> ошибка; с keyField -> ок
	assert.ok(
		validateDynamicListQuery({
			queryText: 'ВЫБРАТЬ Заказ.Ссылка КАК Ссылка ИЗ Документ.Заказ КАК Заказ',
			mainTable: '',
			customQuery: true,
			keyType: 'FieldValue',
			keyField: [],
		}).errors.length > 0
	);
	assert.equal(
		validateDynamicListQuery({
			queryText: 'ВЫБРАТЬ Заказ.Ссылка КАК Ссылка ИЗ Документ.Заказ КАК Заказ',
			mainTable: '',
			customQuery: true,
			keyType: 'FieldValue',
			keyField: ['Ссылка'],
		}).errors.length,
		0
	);
});

test('edtFormItemSpec и edtFormItemMutator: 14 типов элементов, контекстная фильтрация и replaceEdtTableColumns', () => {
	assert.equal(FORM_ITEM_TYPE_CATALOG.length, 14);
	assert.equal(getAllowedChildItemKinds('Form').length, 10);
	assert.deepEqual(
		getAllowedChildItemKinds('Pages').map((k) => k.kind),
		['Page']
	);
	assert.deepEqual(
		getAllowedChildItemKinds('Table').map((k) => k.kind),
		['ColumnGroup', 'Field']
	);
	assert.equal(getDefaultFieldTypeForDataType(['Boolean'], false), 'CheckBoxField');
	assert.equal(getDefaultFieldTypeForDataType(['Boolean'], true), 'CheckBoxField');
	assert.equal(getDefaultFieldTypeForDataType(['String'], true), 'LabelField');

	const baseForm = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <autoCommandBar>
    <name>ФормаКоманднаяПанель</name>
    <id>-1</id>
    <items xsi:type="form:Button">
      <name>КнопкаВШапке</name>
      <id>2</id>
    </items>
  </autoCommandBar>
</form:Form>`;

	assert.equal(suggestEdtFormItemName(baseForm, 'Table'), 'Таблица1');
	let xml = addEdtFormItem(baseForm, {
		kind: 'Table',
		name: 'ДС',
		dataPath: 'ДС',
		isDynamicList: true,
	});
	xml = addEdtFormItem(xml, { kind: 'Pages', name: 'Страницы1' });
	xml = addEdtFormItem(xml, { kind: 'Page', name: 'Страница1', parentName: 'Страницы1' });
	xml = addEdtFormItem(xml, { kind: 'LabelDecoration', name: 'Надпись1', parentName: 'Страница1' });
	xml = addEdtFormItem(xml, { kind: 'PictureDecoration', name: 'Картинка1', parentName: 'Страница1' });
	xml = addEdtFormItem(xml, { kind: 'Addition', name: 'Дополнение1', parentName: 'Страница1' });
	assert.ok(xml.includes('xsi:type="form:Table"'));
	assert.ok(xml.includes('<type>Label</type>'));
	assert.ok(xml.includes('<type>Picture</type>'));
	assert.ok(xml.includes('<type>SearchStringAddition</type>'));

	const colRes = replaceEdtTableColumns(
		xml,
		'ДС',
		'ДС',
		[
			{ name: 'Ссылка', title: 'Ссылка', types: ['DocumentRef.Заказ'] },
			{ name: 'ПометкаУдаления', title: 'Пометка удаления', types: ['Boolean'] },
		],
		{ isDynamicList: true, clearExistingNonGroups: true }
	);
	assert.equal(colRes.addedNames.length, 2);
	assert.ok(colRes.xml.includes('<segments>ДС.Ссылка</segments>'));
	assert.ok(colRes.xml.includes('<segments>ДС.ПометкаУдаления</segments>'));
	assert.ok(colRes.xml.includes('<type>CheckBoxField</type>'));

	// Для таблицы не-ДС (`Объект.Товары`) TableExtInfo содержит autoInsertNewRow
	const nonDlXml = addEdtFormItem(baseForm, {
		kind: 'Table',
		name: 'Товары',
		dataPath: 'Объект.Товары',
		isDynamicList: false,
	});
	const syncedTable = updateEdtFormItemProperties(nonDlXml, { itemName: 'Товары' }, { DataPath: 'Объект.Товары' });
	assert.ok(syncedTable.updatedXml.includes('<autoInsertNewRow>true</autoInsertNewRow>'));
	assert.equal(readEdtFormItemOwnProperties(syncedTable.updatedXml, { itemName: 'Товары' }).DataPath, 'Объект.Товары');
});

test('edtFormAttributeMutator: запись fields (schema:DataCompositionSchemaDataSetField), calculatedFields и parameters при пустой mainTable', () => {
	const base = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType><types>DocumentObject.Заказ</types></valueType>
    <main>true</main>
  </attributes>
</form:Form>`;
	let xml = addEdtFormAttribute(base, { name: 'СписокЗаказов', type: 'DynamicList' });
	xml = updateEdtFormAttribute(xml, 'СписокЗаказов', {
		dynamicList: {
			mainTable: '',
			customQuery: true,
			dynamicDataRead: true, // При пустой mainTable должно принудительно сброситься в false
			autoFillAvailableFields: true,
			keyType: 'FieldValue',
			keyField: ['Ссылка'],
			queryText: 'ВЫБРАТЬ Заказ.Ссылка КАК Ссылка ИЗ Документ.Заказ КАК Заказ ГДЕ Заказ.Покупатель = &Покупатель',
			fields: [
				{
					field: 'Ссылка',
					dataPath: 'Ссылка',
					title: 'Заказ',
					useRestrictionGroup: false,
				},
			],
			calculatedFields: [
				{ dataPath: 'УдвоеннаяСумма', expression: 'Сумма * 2', title: 'Х2' },
			],
			parameters: [
				{ name: 'Покупатель', title: 'Покупатель', expression: '""', useRestriction: true },
			],
		},
	});

	assert.ok(xml.includes('xmlns:schema="http://g5.1c.ru/v8/dt/data-composition-system/schema"'));
	assert.ok(xml.includes('xsi:type="schema:DataCompositionSchemaDataSetField"'));
	const det = readEdtFormAttributeDetails(xml, 'СписокЗаказов');
	assert.ok(det?.dynamicList);
	assert.equal(det.dynamicList.mainTable, '');
	assert.equal(det.dynamicList.dynamicDataRead, false);
	assert.equal(det.dynamicList.keyType, 'FieldValue');
	assert.deepEqual(det.dynamicList.keyField, ['Ссылка']);
	assert.equal(det.dynamicList.fields?.length, 1);
	assert.equal(det.dynamicList.fields?.[0].dataPath, 'Ссылка');
	assert.equal(det.dynamicList.fields?.[0].useRestrictionGroup, false);
	assert.equal(det.dynamicList.calculatedFields?.length, 1);
	assert.equal(det.dynamicList.calculatedFields?.[0].dataPath, 'УдвоеннаяСумма');
	assert.equal(det.dynamicList.parameters?.length, 1);
	assert.equal(det.dynamicList.parameters?.[0].name, 'Покупатель');
	assert.equal(det.dynamicList.parameters?.[0].expression, '""');
	assert.equal(det.dynamicList.parameters?.[0].useRestriction, true);
});
