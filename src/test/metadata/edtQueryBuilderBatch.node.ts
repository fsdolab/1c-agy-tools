/**
 * Node-тесты: пакетные запросы, ПОМЕСТИТЬ/УНИЧТОЖИТЬ, ИНДЕКСИРОВАТЬ ПО, ИТОГИ,
 * ОБЪЕДИНИТЬ [ВСЕ], активные временные таблицы и справочник функций QL (`edtQueryBuilder`).
 * @module edtQueryBuilderBatch.node
 */

import * as assert from 'node:assert/strict';
import test from 'node:test';
import {
	QUERY_LANGUAGE_FUNCTIONS,
	collectTempTablesBeforeBatch,
	generateQueryBatchesText,
	generateQueryText,
	parseQueryBatches,
	parseQueryTextToModel,
	splitQueryBatches,
} from '../../features/metadata/edtQueryBuilder';

test('splitQueryBatches: игнорирует ; внутри строковых литералов и комментариев', () => {
	const sql = [
		'ВЫБРАТЬ',
		'\t";" КАК ТочкаСЗапятой,',
		'\t"""текст;внутри""" КАК Кавычки',
		'ПОМЕСТИТЬ ВТ_Первая',
		'ИЗ',
		'\tСправочник.Товары КАК Товары;',
		'// Комментарий с ; внутри;',
		'////////////////////////////////////////////////////////////////////////////////',
		'ВЫБРАТЬ',
		'\tВТ_Первая.ТочкаСЗапятой КАК Поле',
		'ИЗ',
		'\tВТ_Первая КАК ВТ_Первая;',
		'// хвостовой комментарий после точки с запятой',
	].join('\n');

	const batches = splitQueryBatches(sql);
	assert.equal(batches.length, 2);
	assert.ok(batches[0].includes('";" КАК ТочкаСЗапятой'));
	assert.ok(batches[0].includes('ПОМЕСТИТЬ ВТ_Первая'));
	assert.ok(batches[1].includes('ВТ_Первая КАК ВТ_Первая'));
});

test('parseQueryBatches и generateQueryBatchesText: ПОМЕСТИТЬ, ИНДЕКСИРОВАТЬ ПО, ИТОГИ, ОБЪЕДИНИТЬ, УНИЧТОЖИТЬ', () => {
	const source = [
		'ВЫБРАТЬ',
		'\tТ.Ссылка КАК Ссылка,',
		'\tТ.Сумма КАК Сумма',
		'ПОМЕСТИТЬ ВТ_Продажи',
		'ИЗ',
		'\tДокумент.Реализация КАК Т',
		'ИНДЕКСИРОВАТЬ ПО',
		'\tСсылка;',
		'',
		'////////////////////////////////////////////////////////////////////////////////',
		'ВЫБРАТЬ',
		'\tВТ.Ссылка КАК Номенклатура,',
		'\tВТ.Сумма КАК Сумма',
		'ИЗ',
		'\tВТ_Продажи КАК ВТ',
		'ОБЪЕДИНИТЬ ВСЕ',
		'ВЫБРАТЬ',
		'\tУ.Ссылка КАК Номенклатура,',
		'\t0 КАК Сумма',
		'ИЗ',
		'\tСправочник.Услуги КАК У',
		'УПОРЯДОЧИТЬ ПО',
		'\tНоменклатура ВОЗР',
		'ИТОГИ',
		'\tСУММА(Сумма) КАК Сумма',
		'ПО',
		'\tОБЩИЕ,',
		'\tНоменклатура;',
		'',
		'////////////////////////////////////////////////////////////////////////////////',
		'УНИЧТОЖИТЬ ВТ_Продажи',
	].join('\n');

	const parsed = parseQueryBatches(source);
	assert.equal(parsed.length, 3);

	assert.equal(parsed[0].tempTableName, 'ВТ_Продажи');
	assert.deepEqual(parsed[0].indexByFields, ['Ссылка']);
	assert.equal(parsed[0].fields.length, 2);

	assert.equal(parsed[1].tables[0].table, 'ВТ_Продажи');
	assert.equal(parsed[1].unions?.length, 1);
	assert.equal(parsed[1].unions?.[0].all, true);
	assert.ok(parsed[1].unions?.[0].rawQuery.includes('Справочник.Услуги КАК У'));
	assert.equal(parsed[1].orderBy.length, 1);
	assert.equal(parsed[1].orderBy[0].field, 'Номенклатура');
	assert.equal(parsed[1].totals?.overall, true);
	assert.deepEqual(parsed[1].totals?.byFields, ['Номенклатура']);
	assert.deepEqual(parsed[1].totals?.aggregates, [{ expression: 'СУММА(Сумма)', alias: 'Сумма' }]);

	assert.equal(parsed[2].destroyTempTableName, 'ВТ_Продажи');

	const regenerated = generateQueryBatchesText(parsed);
	assert.ok(regenerated.includes('ПОМЕСТИТЬ ВТ_Продажи'));
	assert.ok(regenerated.includes('ИНДЕКСИРОВАТЬ ПО\n\tСсылка'));
	assert.ok(regenerated.includes('ОБЪЕДИНИТЬ ВСЕ'));
	assert.ok(regenerated.includes('ИТОГИ\n\tСУММА(Сумма) КАК Сумма\nПО\n\tОБЩИЕ,\n\tНоменклатура'));
	assert.ok(regenerated.includes('УНИЧТОЖИТЬ ВТ_Продажи'));
	assert.ok(regenerated.includes(';\n\n////////////////////////////////////////////////////////////////////////////////\n'));

	const reparsed = parseQueryBatches(regenerated);
	assert.equal(reparsed.length, 3);
	assert.equal(reparsed[0].tempTableName, 'ВТ_Продажи');
	assert.equal(reparsed[1].unions?.length, 1);
	assert.equal(reparsed[2].destroyTempTableName, 'ВТ_Продажи');
});

test('collectTempTablesBeforeBatch: учитывает созданные ПОМЕСТИТЬ и удалённые УНИЧТОЖИТЬ таблицы', () => {
	const batches = parseQueryBatches([
		'ВЫБРАТЬ Т.Ссылка КАК Товар, Т.Количество КАК Кол ПОМЕСТИТЬ ВТ_Остатки ИЗ РегистрНакопления.Товары КАК Т;',
		'ВЫБРАТЬ К.Ссылка КАК Клиент ПОМЕСТИТЬ ВТ_Клиенты ИЗ Справочник.Контрагенты КАК К;',
		'УНИЧТОЖИТЬ ВТ_Остатки;',
		'ВЫБРАТЬ ВТ_Клиенты.Клиент КАК Клиент ИЗ ВТ_Клиенты КАК ВТ_Клиенты',
	].join('\n'));

	assert.deepEqual(collectTempTablesBeforeBatch(batches, 0), []);
	assert.deepEqual(collectTempTablesBeforeBatch(batches, 1), [
		{ name: 'ВТ_Остатки', fields: ['Товар', 'Кол'] },
	]);
	assert.deepEqual(collectTempTablesBeforeBatch(batches, 2), [
		{ name: 'ВТ_Остатки', fields: ['Товар', 'Кол'] },
		{ name: 'ВТ_Клиенты', fields: ['Клиент'] },
	]);
	assert.deepEqual(collectTempTablesBeforeBatch(batches, 3), [
		{ name: 'ВТ_Клиенты', fields: ['Клиент'] },
	]);
});

test('QUERY_LANGUAGE_FUNCTIONS и обратная совместимость generateQueryText / parseQueryTextToModel', () => {
	assert.ok(QUERY_LANGUAGE_FUNCTIONS.length >= 5);
	for (const cat of QUERY_LANGUAGE_FUNCTIONS) {
		assert.ok(cat.label.length > 0);
		assert.ok(cat.items.length > 0);
		for (const item of cat.items) {
			assert.ok(item.name.length > 0);
			assert.ok(item.template.length > 0);
			assert.ok(item.hint.length > 0);
		}
	}

	const simple = parseQueryTextToModel('ВЫБРАТЬ С.Ссылка КАК Ссылка ИЗ Справочник.Товары КАК С');
	assert.equal(simple.tempTableName, undefined);
	assert.equal(simple.indexByFields, undefined);
	assert.equal(simple.totals, undefined);
	assert.equal(simple.unions, undefined);
	const out = generateQueryText(simple);
	assert.ok(out.includes('ВЫБРАТЬ'));
	assert.ok(out.includes('Справочник.Товары КАК С'));
});
