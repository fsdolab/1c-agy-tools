/**
 * Node-тесты: редактор событий EDT (`edtFormEventMutator`) и каталог событий (`formEventSpec`).
 */
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowedEventsForItemType, defaultEventHandlerName } from '../../features/metadata/formEventSpec';
import {
	ensureBslEventHandler,
	extractBslProcedureNames,
	readEdtFormRootProperties,
	updateEdtFormRootProperties,
	upsertEdtFormItemEvent,
	upsertEdtFormRootEvent,
} from '../../features/metadata/edtFormEventMutator';

test('allowedEventsForItemType: возвращает все 16 событий InputField с русскими подписями', () => {
	const events = allowedEventsForItemType('InputField');
	assert.equal(events.length, 16);
	assert.equal(events[0].name, 'OnChange');
	assert.equal(events[0].label, 'При изменении');
	assert.ok(events.some((e) => e.name === 'StartChoice' && e.label === 'Начало выбора'));
	assert.equal(defaultEventHandlerName('Организация', 'OnChange'), 'ОрганизацияПриИзменении');
});

test('upsertEdtFormItemEvent: добавляет, обновляет и удаляет <handlers> у элемента Form.form', () => {
	const baseXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormField">
    <name>Организация</name>
    <id>37</id>
    <dataPath xsi:type="form:DataPath">
      <segments>Объект.Организация</segments>
    </dataPath>
  </items>
</form:Form>`;

	const added = upsertEdtFormItemEvent(baseXml, 'Организация', 'OnChange', 'ОрганизацияПриИзменении');
	assert.ok(added.includes('<event>OnChange</event>'));
	assert.ok(added.includes('<name>ОрганизацияПриИзменении</name>'));

	const updated = upsertEdtFormItemEvent(added, 'Организация', 'OnChange', 'НовыйОбработчик');
	assert.ok(!updated.includes('<name>ОрганизацияПриИзменении</name>'));
	assert.ok(updated.includes('<name>НовыйОбработчик</name>'));

	const removed = upsertEdtFormItemEvent(updated, 'Организация', 'OnChange', '');
	assert.ok(!removed.includes('<handlers>'));
});

test('ensureBslEventHandler & extractBslProcedureNames: извлекает процедуры и создаёт заглушку без дублей', () => {
	const bsl = '&НаКлиенте\nПроцедура ОрганизацияПриИзменении(Элемент)\nКонецПроцедуры\n';
	assert.deepEqual(extractBslProcedureNames(bsl), ['ОрганизацияПриИзменении']);

	const skipExisting = ensureBslEventHandler(bsl, 'OnChange', 'ОрганизацияПриИзменении');
	assert.equal(skipExisting.created, false);

	const created = ensureBslEventHandler(bsl, 'StartChoice', 'ОрганизацияНачалоВыбора');
	assert.equal(created.created, true);
	assert.ok(created.updated.includes('Процедура ОрганизацияНачалоВыбора(Элемент, ДанныеВыбора, ВыборДобавлением, СтандартнаяОбработка)'));
});

test('upsertEdtFormRootEvent & updateEdtFormRootProperties: события <form:Form>/<extInfo> и корневые свойства', () => {
	const rootXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <autoCommandBar>
    <name>ФормаКоманднаяПанель</name>
    <id>-1</id>
  </autoCommandBar>
  <attributes>
    <name>Объект</name>
    <id>1</id>
  </attributes>
  <extInfo xsi:type="form:DocumentFormExtInfo">
    <repostOnWrite>true</repostOnWrite>
  </extInfo>
</form:Form>
`;
	const withRootEv = upsertEdtFormRootEvent(rootXml, 'OnCreateAtServer', 'ПриСозданииНаСервере');
	assert.ok(withRootEv.includes('\n  <handlers>\n    <event>OnCreateAtServer</event>'));

	const withExtEv = upsertEdtFormRootEvent(withRootEv, 'AfterWriteAtServer', 'ПослеЗаписиНаСервере');
	const extIdx = withExtEv.indexOf('<extInfo ');
	assert.ok(withExtEv.indexOf('<event>AfterWriteAtServer</event>') > extIdx);

	const withProps = updateEdtFormRootProperties(withExtEv, {
		title: 'Заказ покупателя',
		windowOpeningMode: 'LockOwnerWindow',
		width: '80',
	});
	const props = readEdtFormRootProperties(withProps);
	assert.equal(props.title, 'Заказ покупателя');
	assert.equal(props.windowOpeningMode, 'LockOwnerWindow');
	assert.equal(props.width, '80');
});
