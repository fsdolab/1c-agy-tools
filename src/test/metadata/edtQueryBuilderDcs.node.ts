/**
 * Node-тесты расширений QlDcs в `edtQueryBuilder` и `extractQuerySelectedFields`.
 * @module edtQueryBuilderDcs.node
 */

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	extractQuerySelectedFields,
	generateQueryText,
	parseQueryBatches,
	parseQueryTextToModel,
} from '../../features/metadata/edtQueryBuilder';

test('edtQueryBuilder (QlDcs): round-trip {ВЫБРАТЬ}, {ГДЕ}, {ЛЕВОЕ СОЕДИНЕНИЕ}, {ХАРАКТЕРИСТИКИ}', () => {
	const dcsQuery = [
		'ВЫБРАТЬ',
		'\tЗаказ.Ссылка КАК Ссылка,',
		'\tЗаказ.Сумма КАК Сумма',
		'{ВЫБРАТЬ',
		'\tСсылка.*}',
		'ИЗ',
		'\tДокумент.Заказ КАК Заказ',
		'\t\t{ЛЕВОЕ СОЕДИНЕНИЕ Справочник.Контрагенты КАК Контрагенты',
		'\t\tПО Заказ.Покупатель = Контрагенты.Ссылка}',
		'ГДЕ',
		'\tЗаказ.Проведен = ИСТИНА',
		'{ГДЕ',
		'\t(Заказ.Дата >= &ДатаНачала),',
		'\t(Заказ.Дата <= &ДатаКонца)}',
		'{ХАРАКТЕРИСТИКИ',
		'\tТИП(ПланВидовХарактеристик.ДополнительныеРеквизитыИСведения)',
		'\tВИДЫХАРАКТЕРИСТИК ПланВидовХарактеристик.ДополнительныеРеквизитыИСведения',
		'\tПОЛЕКЛЮЧА Ссылка',
		'\tПОЛЕИМЕНИ Наименование',
		'\tПОЛЕТИПАЗНАЧЕНИЯ ТипЗначения',
		'\tЗНАЧЕНИЯХАРАКТЕРИСТИК РегистрСведений.ДополнительныеСведения',
		'\tПОЛЕОБЪЕКТА Объект',
		'\tПОЛЕВИДА Свойство',
		'\tПОЛЕЗНАЧЕНИЯ Значение}',
	].join('\n');

	const model = parseQueryTextToModel(dcsQuery, { isDcsMode: true });
	assert.equal(model.isDcsMode, true);
	assert.equal(model.tables.length, 1);
	assert.equal(model.tables[0].table, 'Документ.Заказ');
	assert.equal(model.fields.length, 2);
	assert.equal(model.conditions.length, 1);
	assert.equal(model.dcsClauses?.length, 4);
	assert.deepEqual(
		model.dcsClauses?.map((c) => c.kind),
		['SELECT', 'JOIN', 'WHERE', 'CHARACTERISTICS']
	);
	assert.equal(model.dcsCharacteristics?.length, 1);
	assert.equal(
		model.dcsCharacteristics?.[0].typeName,
		'ПланВидовХарактеристик.ДополнительныеРеквизитыИСведения'
	);
	assert.equal(model.dcsCharacteristics?.[0].idField, 'Ссылка');
	assert.equal(model.dcsCharacteristics?.[0].nameField, 'Наименование');
	assert.equal(model.dcsCharacteristics?.[0].valueTypeField, 'ТипЗначения');
	assert.equal(model.dcsCharacteristics?.[0].objectField, 'Объект');
	assert.equal(model.dcsCharacteristics?.[0].typeField, 'Свойство');
	assert.equal(model.dcsCharacteristics?.[0].valueField, 'Значение');

	const generated = generateQueryText(model);
	assert.ok(generated.includes('{ВЫБРАТЬ'));
	assert.ok(generated.includes('{ЛЕВОЕ СОЕДИНЕНИЕ Справочник.Контрагенты КАК Контрагенты'));
	assert.ok(generated.includes('{ГДЕ'));
	assert.ok(generated.includes('{ХАРАКТЕРИСТИКИ'));

	const reparsed = parseQueryTextToModel(generated, { isDcsMode: true });
	assert.equal(reparsed.dcsClauses?.length, 4);
	assert.equal(reparsed.dcsCharacteristics?.length, 1);
	assert.equal(reparsed.tables.length, 1);
	assert.equal(reparsed.fields.length, 2);
});

test('edtQueryBuilder (QlDcs): виртуальная таблица с {...}, ГРУППИРУЮЩИЕ НАБОРЫ, ИНДЕКСИРОВАТЬ ПО НАБОРАМ и ДОБАВИТЬ/ADD', () => {
	const vtAndSetsQuery = [
		'ВЫБРАТЬ',
		'\tОст.Товар КАК Товар,',
		'\tОст.Склад КАК Склад,',
		'\tСУММА(Ост.КоличествоОстаток) КАК Количество',
		'ПОМЕСТИТЬ ВТ_Остатки',
		'ИЗ',
		'\tРегистрНакопления.ТоварныеЗапасы.Остатки(&Дата, {Товар = &Товар, Склад В (&Склады)}) КАК Ост',
		'СГРУППИРОВАТЬ ПО ГРУППИРУЮЩИМ НАБОРАМ((Ост.Товар, Ост.Склад), (Ост.Товар), ())',
		'ИНДЕКСИРОВАТЬ ПО НАБОРАМ((Товар, Склад), (Склад));',
		'',
		'ВЫБРАТЬ',
		'\tВТ.Товар КАК Товар,',
		'\tВТ.Количество КАК Количество',
		'ИЗ',
		'\tВТ_Остатки КАК ВТ',
		'ДОБАВИТЬ',
		'ВЫБРАТЬ',
		'\tУ.Ссылка КАК Товар,',
		'\t0 КАК Количество',
		'ИЗ',
		'\tСправочник.Услуги КАК У',
	].join('\n');

	const batches = parseQueryBatches(vtAndSetsQuery, { isDcsMode: true });
	assert.equal(batches.length, 2);

	const b0 = batches[0];
	assert.equal(b0.tables[0].table, 'РегистрНакопления.ТоварныеЗапасы.Остатки');
	assert.equal(b0.tables[0].virtualParams, '&Дата, {Товар = &Товар, Склад В (&Склады)}');
	assert.deepEqual(b0.groupingSets, [['Ост.Товар', 'Ост.Склад'], ['Ост.Товар'], []]);
	assert.deepEqual(b0.indexSets, [['Товар', 'Склад'], ['Склад']]);
	assert.equal(b0.indexByFields, undefined);

	const b1 = batches[1];
	assert.equal(b1.isAdditiveUnion, true);
	assert.equal(b1.unions?.length, 1);

	const gen0 = generateQueryText(b0);
	assert.ok(gen0.includes('Остатки(&Дата, {Товар = &Товар, Склад В (&Склады)}) КАК Ост'));
	assert.ok(gen0.includes('СГРУППИРОВАТЬ ПО ГРУППИРУЮЩИМ НАБОРАМ((Ост.Товар, Ост.Склад), (Ост.Товар), ())'));
	assert.ok(gen0.includes('ИНДЕКСИРОВАТЬ ПО НАБОРАМ((Товар, Склад), (Склад))'));

	const gen1 = generateQueryText(b1);
	assert.ok(gen1.includes('\nДОБАВИТЬ\n'));
	assert.ok(!gen1.includes('ОБЪЕДИНИТЬ'));

	// Также поддержка ДОБАВИТЬ ВТ_Имя (QlDcs addTempTable)
	const addTempSql = 'ВЫБРАТЬ Т.Ссылка КАК Ссылка ДОБАВИТЬ ВТ_Буфер ИЗ Справочник.Товары КАК Т';
	const addTempModel = parseQueryTextToModel(addTempSql, { isDcsMode: true });
	assert.equal(addTempModel.tempTableName, 'ВТ_Буфер');
	assert.equal(addTempModel.isAdditiveUnion, true);
	assert.ok(generateQueryText(addTempModel).includes('ДОБАВИТЬ ВТ_Буфер'));
});

test('edtQueryBuilder (QlDcs): extractQuerySelectedFields и standalone {ВЫБРАТЬ}', () => {
	const batchSql = [
		'ВЫБРАТЬ',
		'\tТ.Ссылка КАК Товар,',
		'\tТ.Артикул КАК Артикул',
		'ПОМЕСТИТЬ ВТ_Товары',
		'ИЗ',
		'\tСправочник.Товары КАК Т;',
		'',
		'ВЫБРАТЬ',
		'\tВТ.Товар КАК Товар,',
		'\tВТ.Артикул,',
		'\tВТ.* ,',
		'\tСУММА(Ост.Количество) КАК ИтогоКол',
		'ИЗ',
		'\tВТ_Товары КАК ВТ',
		'\t\tЛЕВОЕ СОЕДИНЕНИЕ РегистрНакопления.Остатки КАК Ост',
		'\t\tПО ВТ.Товар = Ост.Товар',
		'{ГДЕ',
		'\tВТ.Товар = &Товар};',
		'',
		'УНИЧТОЖИТЬ ВТ_Товары',
	].join('\n');

	const extracted = extractQuerySelectedFields(batchSql);
	assert.deepEqual(
		extracted.map((f) => ({ dataPath: f.dataPath, field: f.field })),
		[
			{ dataPath: 'Товар', field: 'Товар' },
			{ dataPath: 'Артикул', field: 'Артикул' },
			{ dataPath: 'ИтогоКол', field: 'ИтогоКол' },
		]
	);
	assert.equal(extracted[2].expression, 'СУММА(Ост.Количество)');

	// Запрос, состоящий только из {ВЫБРАТЬ ...} {ГДЕ ...}
	const braceOnly = '{ВЫБРАТЬ Ссылка, Наименование КАК Имя} {ГДЕ ПометкаУдаления = ЛОЖЬ}';
	const braceModel = parseQueryTextToModel(braceOnly, { isDcsMode: true });
	assert.equal(braceModel.dcsClauses?.length, 2);
	const braceGen = generateQueryText(braceModel);
	assert.ok(braceGen.includes('{ВЫБРАТЬ Ссылка, Наименование КАК Имя}'));
	assert.ok(braceGen.includes('{ГДЕ ПометкаУдаления = ЛОЖЬ}'));
	assert.deepEqual(
		extractQuerySelectedFields(braceOnly).map((f) => f.dataPath),
		['Ссылка', 'Имя']
	);
});

test('edtQueryBuilder: 100% обратная совместимость для обычных (не-DCS) запросов', () => {
	const classicSql = [
		'ВЫБРАТЬ РАЗЛИЧНЫЕ',
		'\tТ.Ссылка КАК Ссылка,',
		'\tСУММА(Т.Сумма) КАК Сумма',
		'ПОМЕСТИТЬ ВТ_Данные',
		'ИЗ',
		'\tДокумент.Заказ КАК Т',
		'ГДЕ',
		'\tТ.Проведен = ИСТИНА',
		'СГРУППИРОВАТЬ ПО',
		'\tТ.Ссылка',
		'УПОРЯДОЧИТЬ ПО',
		'\tСсылка ВОЗР',
		'ИНДЕКСИРОВАТЬ ПО',
		'\tСсылка',
	].join('\n');

	const model = parseQueryTextToModel(classicSql);
	assert.equal(model.isDcsMode, undefined);
	assert.equal(model.dcsClauses, undefined);
	assert.equal(model.dcsCharacteristics, undefined);
	assert.equal(model.groupingSets, undefined);
	assert.equal(model.indexSets, undefined);
	assert.equal(model.isAdditiveUnion, undefined);

	const generated = generateQueryText(model);
	assert.equal(generated, classicSql);
});

test('edtQueryBuilder (QlDcs Repair 1): смешанный ОБЪЕДИНИТЬ ВСЕ + ДОБАВИТЬ, ДОБАВИТЬ ВТ + ОБЪЕДИНИТЬ ВСЕ и outer + {ВЫБРАТЬ}', () => {
	const mixedSql = [
		'ВЫБРАТЬ',
		'\tТ1.Ссылка КАК Товар',
		'ПОМЕСТИТЬ ВТ_Свод',
		'ИЗ',
		'\tСправочник.Товары КАК Т1',
		'ОБЪЕДИНИТЬ ВСЕ',
		'ВЫБРАТЬ',
		'\tТ2.Ссылка КАК Товар',
		'ИЗ',
		'\tСправочник.Услуги КАК Т2',
		'ДОБАВИТЬ',
		'ВЫБРАТЬ',
		'\tТ3.Ссылка КАК Товар',
		'ИЗ',
		'\tСправочник.Наборы КАК Т3',
	].join('\n');

	const mixedModel = parseQueryTextToModel(mixedSql, { isDcsMode: true });
	assert.equal(mixedModel.tempTableName, 'ВТ_Свод');
	assert.equal(mixedModel.tempTableMode, 'INTO');
	assert.equal(mixedModel.unions?.length, 2);
	assert.equal(mixedModel.unions?.[0].all, true);
	assert.equal(mixedModel.unions?.[0].isAdditive, undefined);
	assert.equal(mixedModel.unions?.[1].isAdditive, true);

	const mixedGen = generateQueryText(mixedModel);
	assert.ok(mixedGen.includes('ПОМЕСТИТЬ ВТ_Свод'));
	assert.ok(mixedGen.includes('\nОБЪЕДИНИТЬ ВСЕ\n'));
	assert.ok(mixedGen.includes('\nДОБАВИТЬ\n'));

	// ДОБАВИТЬ ВТ + ОБЪЕДИНИТЬ ВСЕ не должно превращать ОБЪЕДИНИТЬ ВСЕ в ДОБАВИТЬ
	const addTempWithUnion = [
		'ВЫБРАТЬ',
		'\tТ1.Ссылка КАК Товар',
		'ДОБАВИТЬ ВТ_Буфер',
		'ИЗ',
		'\tСправочник.Товары КАК Т1',
		'ОБЪЕДИНИТЬ ВСЕ',
		'ВЫБРАТЬ',
		'\tТ2.Ссылка КАК Товар',
		'ИЗ',
		'\tСправочник.Услуги КАК Т2',
	].join('\n');
	const addTempModel = parseQueryTextToModel(addTempWithUnion, { isDcsMode: true });
	assert.equal(addTempModel.tempTableName, 'ВТ_Буфер');
	assert.equal(addTempModel.tempTableMode, 'ADD');
	const addTempGen = generateQueryText(addTempModel);
	assert.ok(addTempGen.includes('ДОБАВИТЬ ВТ_Буфер'));
	assert.ok(addTempGen.includes('\nОБЪЕДИНИТЬ ВСЕ\n'));

	// extractQuerySelectedFields объединяет внешние поля и поля из {ВЫБРАТЬ ...} без дубликатов
	const outerPlusBraceSql = [
		'ВЫБРАТЬ',
		'\tЗаказ.Ссылка КАК Ссылка,',
		'\tЗаказ.Сумма КАК Сумма',
		'{ВЫБРАТЬ',
		'\tСсылка.* ,',
		'\tЗаказ.Сумма КАК Сумма,',
		'\tЗаказ.Комментарий КАК Комментарий}',
		'ИЗ',
		'\tДокумент.Заказ КАК Заказ',
	].join('\n');
	assert.deepEqual(
		extractQuerySelectedFields(outerPlusBraceSql).map((f) => f.dataPath),
		['Ссылка', 'Сумма', 'Комментарий']
	);
});

