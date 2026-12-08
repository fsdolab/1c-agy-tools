/**
 * Node-тесты: спецификация профилей типов реквизитов и колонок формы (`edtFormAttributeSpec`).
 */
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	DYNAMIC_LIST_STATIC_SUB_NODES,
	FORM_ATTRIBUTE_EXT_INFO_BY_TYPE,
	VALUE_LIST_STATIC_SUB_NODES,
	buildDefaultDynamicListQuery,
	canBeMainAttribute,
	extractSelectFieldsFromQuery,
	getFormAttributeTypeProfile,
	isFillCheckingSupported,
	normalizeEdtTypeName,
	resolveFormAttributeExtInfoType,
	supportsAttributeColumns,
	validateDynamicListConfig,
} from '../../features/metadata/edtFormAttributeSpec';

test('edtFormAttributeSpec: нормализация и точная карта 9 типов FormAttributeExtInfo', () => {
	assert.equal(normalizeEdtTypeName('xs:string'), 'String');
	assert.equal(normalizeEdtTypeName('v8:DynamicList'), 'DynamicList');
	assert.equal(normalizeEdtTypeName('cfg:CatalogRef.Валюты'), 'CatalogRef.Валюты');
	assert.equal(normalizeEdtTypeName('v8:ValueListType'), 'ValueList');

	assert.equal(Object.keys(FORM_ATTRIBUTE_EXT_INFO_BY_TYPE).length, 9);
	assert.equal(resolveFormAttributeExtInfoType(['DynamicList']), 'form:DynamicListExtInfo');
	assert.equal(resolveFormAttributeExtInfoType(['ValueList']), 'form:ValueListExtInfo');
	assert.equal(resolveFormAttributeExtInfoType(['SpreadsheetDocument']), 'form:SpreadsheetDocumentExtInfo');
	assert.equal(resolveFormAttributeExtInfoType(['Chart']), 'form:ChartExtInfo');
	assert.equal(resolveFormAttributeExtInfoType(['GanttChart']), 'form:GanttChartExtInfo');
	assert.equal(resolveFormAttributeExtInfoType(['Dendrogram']), 'form:DendrogramExtInfo');
	assert.equal(resolveFormAttributeExtInfoType(['GeographicalSchema']), 'form:GeographicalSchemaExtInfo');
	assert.equal(resolveFormAttributeExtInfoType(['GraphicalSchema']), 'form:GraphicalSchemeExtInfo');
	assert.equal(resolveFormAttributeExtInfoType(['Planner']), 'form:PlannerExtInfo');

	// Составной тип не имеет собственного ExtInfo
	assert.equal(resolveFormAttributeExtInfoType(['DynamicList', 'String']), undefined);
	assert.equal(resolveFormAttributeExtInfoType(['String']), undefined);
});

test('edtFormAttributeSpec: правила Main, Columns и FillChecking по спецификации EDT', () => {
	assert.equal(canBeMainAttribute(['DocumentObject.Заказ']), true);
	assert.equal(canBeMainAttribute(['DynamicList']), true);
	assert.equal(canBeMainAttribute(['ConstantsSet']), true);
	assert.equal(canBeMainAttribute(['DataCompositionSettingsComposer']), true);
	assert.equal(canBeMainAttribute(['InformationRegisterRecordSet.Цены']), true);
	assert.equal(canBeMainAttribute(['String']), false);
	assert.equal(canBeMainAttribute(['CatalogRef.Валюты']), false);
	assert.equal(canBeMainAttribute(['DocumentObject.Заказ', 'String']), false);

	assert.equal(supportsAttributeColumns(['ValueTable']), true);
	assert.equal(supportsAttributeColumns(['ValueTree']), true);
	assert.equal(supportsAttributeColumns(['DynamicList']), false);
	assert.equal(supportsAttributeColumns(['ValueTable', 'String']), false);

	// FillChecking: разрешён для String/Number/Date/Boolean/CatalogRef/ValueTable/ValueList
	assert.equal(isFillCheckingSupported(['String'], false), true);
	assert.equal(isFillCheckingSupported(['Boolean'], false), true);
	assert.equal(isFillCheckingSupported(['CatalogRef.Контрагенты'], false), true);
	assert.equal(isFillCheckingSupported(['ValueTable'], false), true);
	assert.equal(isFillCheckingSupported(['ValueList'], false), true);
	// FillChecking: запрещён для пустого, UUID, DynamicList, SpreadsheetDocument, *Object, Color, Font и т.д.
	assert.equal(isFillCheckingSupported([], false), false);
	assert.equal(isFillCheckingSupported(['UUID'], false), false);
	assert.equal(isFillCheckingSupported(['DynamicList'], false), false);
	assert.equal(isFillCheckingSupported(['SpreadsheetDocument'], false), false);
	assert.equal(isFillCheckingSupported(['DocumentObject.Заказ'], false), false);
	assert.equal(isFillCheckingSupported(['Color'], false), false);
	// Колонка имеет дополнительный стоп-лист (DataComposition*, Filter, Order, ...)
	assert.equal(isFillCheckingSupported(['DataCompositionFilter'], true), false);
	assert.equal(isFillCheckingSupported(['String'], true), true);
});

test('edtFormAttributeSpec: профили DynamicList и ValueList (6 узлов, SavedData, валидация, парсер запроса)', () => {
	const dlProfile = getFormAttributeTypeProfile(['v8:DynamicList'], false);
	assert.equal(dlProfile.objectSectionKind, 'dynamicList');
	assert.equal(dlProfile.showSavedData, false);
	assert.equal(dlProfile.showFillChecking, false);
	assert.equal(dlProfile.showUsageSection, true);
	assert.equal(dlProfile.canBeMain, true);
	assert.equal(DYNAMIC_LIST_STATIC_SUB_NODES.length, 6);
	assert.equal(dlProfile.staticSubNodes[2].name, 'Группировка');
	assert.equal(dlProfile.staticSubNodes[2].type, 'ПоляГруппировкиКомпоновкиДанных');
	assert.equal(dlProfile.staticSubNodes[4].name, 'Параметры');
	assert.equal(dlProfile.staticSubNodes[5].name, 'КомпоновщикНастроек');

	const vlProfile = getFormAttributeTypeProfile(['ValueList'], false);
	assert.equal(vlProfile.objectSectionKind, 'valueList');
	assert.equal(vlProfile.showSavedData, true);
	assert.equal(vlProfile.showFillChecking, true);
	assert.equal(VALUE_LIST_STATIC_SUB_NODES.length, 6);
	assert.equal(vlProfile.staticSubNodes[0].name, 'Значение');

	assert.equal(validateDynamicListConfig(undefined).length, 2);
	assert.equal(validateDynamicListConfig({ hasXmlExtInfo: false, mainTable: '' }).length, 2);
	assert.equal(validateDynamicListConfig({ hasXmlExtInfo: true, mainTable: '', customQuery: false }).length, 1);
	assert.equal(validateDynamicListConfig({ hasXmlExtInfo: true, mainTable: 'Catalog.Контрагенты', customQuery: false }).length, 0);
	assert.equal(
		validateDynamicListConfig({ hasXmlExtInfo: true, customQuery: true, queryText: 'ВЫБРАТЬ 1 КАК Поле' }).length,
		0
	);

	const q = buildDefaultDynamicListQuery('Document.Заказ', ['Ref', 'Date', 'Контрагент']);
	assert.ok(q.includes('ИЗ\n\tДокумент.Заказ КАК Заказ'));
	assert.ok(q.includes('Заказ.Контрагент КАК Контрагент'));

	const fields = extractSelectFieldsFromQuery(`
		ВЫБРАТЬ РАЗЛИЧНЫЕ
			Заказ.Ссылка КАК Ссылка,
			ВЫРАЗИТЬ(Заказ.Сумма КАК ЧИСЛО(15, 2)) КАК Сумма,
			Заказ.Организация // комментарий
		ИЗ
			Документ.Заказ КАК Заказ
	`);
	assert.deepEqual(
		fields.map((f) => f.name),
		['Ссылка', 'Сумма', 'Организация']
	);
});
