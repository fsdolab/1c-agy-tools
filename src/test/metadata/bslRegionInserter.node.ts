/**
 * Node-тесты: вставка обработчиков в области BSL (`bslRegionInserter`),
 * каталог и маршрутизация событий форм (`formEventSpec`, `edtFormEventMutator`)
 * и переупорядочивание реквизитов/колонок с каскадным переименованием DataPath (`edtFormAttributeMutator`).
 */
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	insertBslHandlerInRegion,
	parseBslRegions,
	selectFormHandlerRegion,
} from '../../features/metadata/bslRegionInserter';
import {
	allowedEventsForForm,
	allowedEventsForItemType,
	isFormExtInfoEvent,
	isItemExtInfoEvent,
} from '../../features/metadata/formEventSpec';
import {
	expandSelfClosingExtInfo,
	readEdtFormRootProperties,
	updateEdtFormRootProperties,
	upsertEdtFormItemEvent,
	upsertEdtFormRootEvent,
} from '../../features/metadata/edtFormEventMutator';
import {
	addEdtFormAttribute,
	addEdtFormAttributeColumn,
	moveEdtFormAttribute,
	moveEdtFormAttributeColumn,
	renameAttributeReferencesInForm,
	updateEdtFormAttribute,
	updateEdtFormAttributeColumn,
} from '../../features/metadata/edtFormAttributeMutator';

test('parseBslRegions: сбалансированный разбор #Область/#Region и вложенных областей', () => {
	const bsl = [
		'#Область ОписаниеПеременных',
		'Перем А;',
		'#КонецОбласти',
		'',
		'#Region ОбработчикиСобытийФормы',
		'  #область ВложеннаяОбласть // комментарий',
		'  #конецобласти',
		'#EndRegion',
	].join('\n');

	const regions = parseBslRegions(bsl);
	assert.equal(regions.length, 3);
	assert.deepEqual(regions[0], { name: 'ОписаниеПеременных', startLine: 0, endLine: 2, depth: 0 });
	assert.deepEqual(regions[1], { name: 'ОбработчикиСобытийФормы', startLine: 4, endLine: 7, depth: 0 });
	assert.deepEqual(regions[2], { name: 'ВложеннаяОбласть', startLine: 5, endLine: 6, depth: 1 });
});

test('selectFormHandlerRegion: выбирает стандартные области формы, шапки, таблицы и команд', () => {
	assert.equal(selectFormHandlerRegion({ kind: 'formEvent' }), 'ОбработчикиСобытийФормы');
	assert.equal(selectFormHandlerRegion({ kind: 'command' }), 'ОбработчикиКомандФормы');
	assert.equal(
		selectFormHandlerRegion({ kind: 'itemEvent', itemType: 'InputField' }),
		'ОбработчикиСобытийЭлементовШапкиФормы'
	);
	assert.equal(
		selectFormHandlerRegion({ kind: 'itemEvent', itemType: 'InputField', tableName: 'Товары' }),
		'ОбработчикиСобытийЭлементовТаблицыФормыТовары'
	);
});

test('insertBslHandlerInRegion: все 3 клиентских и 2 серверных режима + точные координаты TODO', () => {
	// 1. atClient
	const clientRes = insertBslHandlerInRegion('', {
		handlerName: 'ОрганизацияПриИзменении',
		params: ['Элемент'],
		executionMode: 'atClient',
		targetRegion: 'ОбработчикиСобытийЭлементовШапкиФормы',
	});
	assert.equal(clientRes.created, true);
	assert.equal(clientRes.serverHelperCreated, false);
	assert.ok(clientRes.updated.includes('#Область ОбработчикиСобытийЭлементовШапкиФормы'));
	assert.ok(clientRes.updated.includes('&НаКлиенте\nПроцедура ОрганизацияПриИзменении(Элемент)'));
	const clientLines = clientRes.updated.split('\n');
	assert.ok(clientLines[clientRes.lineIndex].startsWith('Процедура ОрганизацияПриИзменении('));
	assert.equal(
		clientLines[clientRes.todoLine].slice(clientRes.todoStartColumn, clientRes.todoEndColumn),
		'// TODO: Вставить содержимое обработчика'
	);

	// 2. atClientAndServerNoContext
	const splitNoCtx = insertBslHandlerInRegion('', {
		handlerName: 'ПриСозданииНаКлиенте',
		params: [],
		executionMode: 'atClientAndServerNoContext',
		targetRegion: 'ОбработчикиСобытийФормы',
	});
	assert.equal(splitNoCtx.created, true);
	assert.equal(splitNoCtx.serverHelperCreated, true);
	assert.ok(splitNoCtx.updated.includes('&НаКлиенте\nПроцедура ПриСозданииНаКлиенте()\n\tПриСозданииНаКлиентеНаСервере();'));
	assert.ok(splitNoCtx.updated.includes('#Область СлужебныеПроцедурыИФункции'));
	assert.ok(splitNoCtx.updated.includes('&НаСервереБезКонтекста\nПроцедура ПриСозданииНаКлиентеНаСервере()'));
	const splitLines = splitNoCtx.updated.split('\n');
	assert.equal(
		splitLines[splitNoCtx.todoLine].slice(splitNoCtx.todoStartColumn, splitNoCtx.todoEndColumn),
		'// TODO: Вставить содержимое обработчика'
	);

	// 3. atClientAndServer
	const splitCtx = insertBslHandlerInRegion('', {
		handlerName: 'ЗаполнитьТаблицу',
		params: ['Команда'],
		executionMode: 'atClientAndServer',
		targetRegion: 'ОбработчикиКомандФормы',
	});
	assert.equal(splitCtx.created, true);
	assert.equal(splitCtx.serverHelperCreated, true);
	assert.ok(splitCtx.updated.includes('&НаСервере\nПроцедура ЗаполнитьТаблицуНаСервере()'));

	// 4. atServer & atServerNoContext
	const srv = insertBslHandlerInRegion('', {
		handlerName: 'ПриСозданииНаСервере',
		params: ['Отказ', 'СтандартнаяОбработка'],
		executionMode: 'atServer',
		targetRegion: 'ОбработчикиСобытийФормы',
	});
	assert.ok(srv.updated.includes('&НаСервере\nПроцедура ПриСозданииНаСервере(Отказ, СтандартнаяОбработка)'));

	const srvNoCtx = insertBslHandlerInRegion('', {
		handlerName: 'ВспомогательнаяСерверная',
		params: [],
		executionMode: 'atServerNoContext',
		targetRegion: 'СлужебныеПроцедурыИФункции',
	});
	assert.ok(srvNoCtx.updated.includes('&НаСервереБезКонтекста\nПроцедура ВспомогательнаяСерверная()'));
});

test('insertBslHandlerInRegion: идемпотентность (Асинх/Функция/регистр), дедупликация *НаСервере и порядок областей', () => {
	const existingBsl = [
		'#Область ОбработчикиСобытийФормы',
		'',
		'&НаКлиенте',
		'Асинх Процедура приоткрытии(Отказ)',
		'\t// TODO: Вставить содержимое обработчика',
		'КонецПроцедуры',
		'',
		'#КонецОбласти',
		'',
		'#Область СлужебныеПроцедурыИФункции',
		'',
		'&НаСервереБезКонтекста',
		'Функция ВыполнитьРасчетНаСервере()',
		'\tВозврат Истина;',
		'КонецФункции',
		'',
		'#КонецОбласти',
	].join('\n');

	// Уже объявленный обработчик (в другом регистре, с Асинх) не дублируется
	const dupRes = insertBslHandlerInRegion(existingBsl, {
		handlerName: 'ПриОткрытии',
		params: ['Отказ'],
		executionMode: 'atClient',
		targetRegion: 'ОбработчикиСобытийФормы',
	});
	assert.equal(dupRes.created, false);
	assert.equal(dupRes.updated, existingBsl);
	assert.equal(dupRes.lineIndex, 3);
	assert.equal(dupRes.todoLine, 4);

	// *НаСервере уже объявлен как Функция -> создаётся только клиентская, без дубля серверного помощника
	const dedupHelper = insertBslHandlerInRegion(existingBsl, {
		handlerName: 'ВыполнитьРасчет',
		params: ['Команда'],
		executionMode: 'atClientAndServerNoContext',
		targetRegion: 'ОбработчикиКомандФормы',
	});
	assert.equal(dedupHelper.created, true);
	assert.equal(dedupHelper.serverHelperCreated, false);
	assert.equal(dedupHelper.updated.match(/ВыполнитьРасчетНаСервере\s*\(/g)?.length, 2); // вызов + существующая Функция

	// Проверка канонического порядка областей:
	// ОбработчикиСобытийФормы < ОбработчикиСобытийЭлементовШапкиФормы < ОбработчикиСобытийЭлементовТаблицыФормыТовары < ОбработчикиКомандФормы < СлужебныеПроцедурыИФункции
	const withTable = insertBslHandlerInRegion(dedupHelper.updated, {
		handlerName: 'ТоварыНоменклатураПриИзменении',
		params: ['Элемент'],
		executionMode: 'atClient',
		targetRegion: 'ОбработчикиСобытийЭлементовТаблицыФормыТовары',
	});
	const withHeader = insertBslHandlerInRegion(withTable.updated, {
		handlerName: 'КонтрагентПриИзменении',
		params: ['Элемент'],
		executionMode: 'atClient',
		targetRegion: 'ОбработчикиСобытийЭлементовШапкиФормы',
	});
	const names = parseBslRegions(withHeader.updated).map((r) => r.name);
	assert.deepEqual(names, [
		'ОбработчикиСобытийФормы',
		'ОбработчикиСобытийЭлементовШапкиФормы',
		'ОбработчикиСобытийЭлементовТаблицыФормыТовары',
		'ОбработчикиКомандФормы',
		'СлужебныеПроцедурыИФункции',
	]);
});

test('insertBslHandlerInRegion: директивы расширений CFE (&После/&Перед/&Вместо/&ИзменениеИКонтроль)', () => {
	const cases: ReadonlyArray<readonly ['After' | 'Before' | 'Override' | 'ChangeAndValidate', string]> = [
		['After', '&После("ПриОткрытии")'],
		['Before', '&Перед("ПриОткрытии")'],
		['Override', '&Вместо("ПриОткрытии")'],
		['ChangeAndValidate', '&ИзменениеИКонтроль("ПриОткрытии")'],
	];
	for (const [callType, expectedDirective] of cases) {
		const res = insertBslHandlerInRegion('', {
			handlerName: 'Расш_ПриОткрытии',
			params: ['Отказ'],
			executionMode: 'atClient',
			targetRegion: 'ОбработчикиСобытийФормы',
			cfeCallType: callType,
			baseHandlerName: 'ПриОткрытии',
		});
		assert.ok(
			res.updated.includes(`${expectedDirective}\n&НаКлиенте\nПроцедура Расш_ПриОткрытии(Отказ)`),
			`Ожидалась директива ${expectedDirective}`
		);
	}
});

test('formEventSpec: полный каталог событий для редких полей, DynamicListTable и подтипов формы', () => {
	assert.ok(allowedEventsForItemType('HTMLDocumentField').some((e) => e.name === 'DocumentComplete'));
	assert.ok(allowedEventsForItemType('HTMLDocumentField').some((e) => e.name === 'OnClick'));
	assert.ok(allowedEventsForItemType('PDFDocumentField').some((e) => e.name === 'URLClick'));
	assert.ok(allowedEventsForItemType('DendrogramField').some((e) => e.name === 'DetailProcessing'));
	assert.ok(allowedEventsForItemType('GanttChartField').some((e) => e.name === 'OnIntervalEditEnd'));
	assert.ok(allowedEventsForItemType('GeographicalSchemaField').some((e) => e.name === 'BeforePrint'));
	assert.ok(allowedEventsForItemType('GraphicalSchemaField').some((e) => e.name === 'OnActivate'));
	assert.ok(allowedEventsForItemType('FormattedDocumentField').some((e) => e.name === 'BeforeWrite'));
	assert.ok(allowedEventsForItemType('TextDocumentField').some((e) => e.name === 'AfterWrite'));
	assert.ok(allowedEventsForItemType('DynamicListTable').some((e) => e.name === 'OnGetDataAtServer' && e.server));
	assert.ok(allowedEventsForItemType('PlannerField').some((e) => e.name === 'InsideDragCheck'));

	assert.equal(isItemExtInfoEvent('CalendarField', 'OnChange'), false);
	assert.equal(isItemExtInfoEvent('CalendarField', 'Selection'), true);
	assert.equal(isItemExtInfoEvent('PlannerField', 'BeforeCreate'), true);
	assert.equal(isItemExtInfoEvent('ChartField', 'DetailProcessing'), true);
	assert.equal(isItemExtInfoEvent('DynamicListTable', 'OnGetDataAtServer'), true);
	assert.equal(isItemExtInfoEvent('Table', 'Selection'), false);

	assert.ok(allowedEventsForForm('ReportFormExtInfo').some((e) => e.name === 'BeforeLoadVariantAtServer'));
	assert.ok(allowedEventsForForm('TaskFormExtInfo').some((e) => e.name === 'BeforeExecute'));
	assert.ok(allowedEventsForForm('BusinessProcessFormExtInfo').some((e) => e.name === 'BeforeStart'));
	assert.equal(isFormExtInfoEvent('ValueChoice'), true);
	assert.equal(isFormExtInfoEvent('OnCreateAtServer'), false);
});

test('edtFormEventMutator: раскрытие <extInfo .../>, маршрутизация <extInfo><handlers> и ограниченные корневые свойства', () => {
	const expanded = expandSelfClosingExtInfo('  <extInfo xsi:type="form:CatalogFormExtInfo"/>', '  ');
	assert.equal(expanded, '  <extInfo xsi:type="form:CatalogFormExtInfo">\n  </extInfo>');

	const formXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormGroup">
    <name>ГруппаШапка</name>
    <id>1</id>
    <items xsi:type="form:FormField">
      <name>Календарь</name>
      <id>2</id>
      <type>CalendarField</type>
      <extInfo xsi:type="form:CalendarFieldExtInfo"/>
    </items>
    <items xsi:type="form:FormField">
      <name>Диаграмма</name>
      <id>3</id>
      <type>ChartField</type>
      <extInfo xsi:type="form:ChartFieldExtInfo"/>
    </items>
    <items xsi:type="form:Table">
      <name>Список</name>
      <id>4</id>
      <extInfo xsi:type="form:DynamicListTableExtInfo"/>
    </items>
    <extInfo xsi:type="form:UsualGroupExtInfo">
      <showTitle>false</showTitle>
    </extInfo>
  </items>
  <autoCommandBar>
    <name>ФормаКоманднаяПанель</name>
    <id>-1</id>
  </autoCommandBar>
  <showTitle>true</showTitle>
  <enterKeyBehavior>DefaultButton</enterKeyBehavior>
  <scalingMode>Compact</scalingMode>
  <showCloseButton>false</showCloseButton>
  <attributes>
    <name>Объект</name>
    <id>1</id>
  </attributes>
  <extInfo xsi:type="form:CatalogFormExtInfo"/>
</form:Form>
`;

	// Корневое событие FormExtInfo раскрывает <extInfo xsi:type="form:CatalogFormExtInfo"/> и пишет внутрь <handlers>
	let next = upsertEdtFormRootEvent(formXml, 'ValueChoice', 'ВыборЗначения');
	assert.ok(!next.includes('<events>'));
	assert.ok(next.includes('<extInfo xsi:type="form:CatalogFormExtInfo">\n    <handlers>\n      <event>ValueChoice</event>\n      <name>ВыборЗначения</name>\n    </handlers>\n  </extInfo>'));

	// CalendarField: OnChange -> на <items>, Selection -> в <extInfo><handlers>
	next = upsertEdtFormItemEvent(next, 'Календарь', 'OnChange', 'КалендарьПриИзменении');
	next = upsertEdtFormItemEvent(next, 'Календарь', 'Selection', 'КалендарьВыбор');
	assert.ok(next.includes('<extInfo xsi:type="form:CalendarFieldExtInfo">\n        <handlers>\n          <event>Selection</event>\n          <name>КалендарьВыбор</name>\n        </handlers>\n      </extInfo>'));

	// ChartField: DetailProcessing -> в <extInfo><handlers>
	next = upsertEdtFormItemEvent(next, 'Диаграмма', 'DetailProcessing', 'ДиаграммаОбработкаРасшифровки');
	assert.ok(next.includes('<extInfo xsi:type="form:ChartFieldExtInfo">\n        <handlers>\n          <event>DetailProcessing</event>'));

	// DynamicList Table: Selection -> на <items>, OnGetDataAtServer -> в <extInfo><handlers>
	next = upsertEdtFormItemEvent(next, 'Список', 'Selection', 'СписокВыбор');
	next = upsertEdtFormItemEvent(next, 'Список', 'OnGetDataAtServer', 'СписокПриПолученииДанныхНаСервере');
	assert.ok(next.includes('<extInfo xsi:type="form:DynamicListTableExtInfo">\n        <handlers>\n          <event>OnGetDataAtServer</event>'));

	// Корневые свойства НЕ коллидируют с <showTitle>false</showTitle> внутри <items>
	const rootProps = readEdtFormRootProperties(next);
	assert.equal(rootProps.showTitle, true);
	assert.equal(rootProps.enterKeyBehavior, 'DefaultButton');
	assert.equal(rootProps.scalingMode, 'Compact');
	assert.equal(rootProps.showCloseButton, false);

	const updatedRoot = updateEdtFormRootProperties(next, {
		showTitle: 'false',
		childrenAlign: 'ItemsLeftTitlesRight',
		autoSaveDataInSettings: 'Use',
	});
	const rootPropsAfter = readEdtFormRootProperties(updatedRoot);
	assert.equal(rootPropsAfter.showTitle, false);
	assert.equal(rootPropsAfter.childrenAlign, 'ItemsLeftTitlesRight');
	assert.equal(rootPropsAfter.autoSaveDataInSettings, 'Use');
});

test('edtFormAttributeMutator: moveEdtFormAttribute, moveEdtFormAttributeColumn и каскадное renameAttributeReferencesInForm', () => {
	let xml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:Table">
    <name>ТаблицаТовары</name>
    <id>1</id>
    <dataPath xsi:type="form:DataPath">
      <segments>Товары</segments>
    </dataPath>
    <items xsi:type="form:FormField">
      <name>ТоварыНоменклатура</name>
      <id>2</id>
      <dataPath xsi:type="form:DataPath">
        <segments>Товары.Номенклатура</segments>
      </dataPath>
      <extInfo xsi:type="form:InputFieldExtInfo">
        <choiceParameterLinks>
          <name>Отбор</name>
          <datapath xsi:type="form:DataPath">
            <segments>Товары.ВидЦены</segments>
          </datapath>
        </choiceParameterLinks>
      </extInfo>
    </items>
  </items>
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType><types>DocumentObject.Заказ</types></valueType>
    <main>true</main>
  </attributes>
</form:Form>
`;

	xml = addEdtFormAttribute(xml, { name: 'Товары', type: 'ValueTable' });
	xml = addEdtFormAttribute(xml, { name: 'Итого', type: 'Number' });
	xml = addEdtFormAttributeColumn(xml, 'Товары', { name: 'Номенклатура', type: 'String' });
	xml = addEdtFormAttributeColumn(xml, 'Товары', { name: 'ВидЦены', type: 'String' });
	xml = addEdtFormAttributeColumn(xml, 'Товары', { name: 'Количество', type: 'Number' });

	// Перемещение реквизита
	const movedAttr = moveEdtFormAttribute(xml, 'Итого', 'up');
	assert.ok(movedAttr.indexOf('<name>Итого</name>') < movedAttr.indexOf('<name>Товары</name>'));

	// Перемещение колонки по направлению и индексу
	const movedCol = moveEdtFormAttributeColumn(movedAttr, 'Товары', 'Количество', 0);
	const attrSlice = movedCol.slice(movedCol.indexOf('<name>Товары</name>'));
	assert.ok(attrSlice.indexOf('<name>Количество</name>') < attrSlice.indexOf('<name>Номенклатура</name>'));

	// Прямой вызов renameAttributeReferencesInForm
	const directRename = renameAttributeReferencesInForm(movedCol, 'Товары', 'СтрокиЗаказа');
	assert.equal(directRename.updatedCount, 3);
	assert.ok(directRename.xml.includes('<segments>СтрокиЗаказа</segments>'));
	assert.ok(directRename.xml.includes('<segments>СтрокиЗаказа.Номенклатура</segments>'));
	assert.ok(directRename.xml.includes('<segments>СтрокиЗаказа.ВидЦены</segments>'));

	// Автоматическое каскадное переименование в updateEdtFormAttribute и updateEdtFormAttributeColumn
	const renamedAttr = updateEdtFormAttribute(movedCol, 'Товары', { name: 'Позиции' });
	assert.ok(renamedAttr.includes('<segments>Позиции</segments>'));
	assert.ok(renamedAttr.includes('<segments>Позиции.Номенклатура</segments>'));

	const renamedCol = updateEdtFormAttributeColumn(renamedAttr, 'Позиции', 'Номенклатура', { name: 'Товар' });
	assert.ok(renamedCol.includes('<segments>Позиции.Товар</segments>'));
});
