import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	buildIndexedTable,
	buildKeyValueTable,
	buildValueTableFromRows,
	classifyOnecValueKind,
	exportInspectedTableToCsv,
	exportInspectedTableToJson,
	exportInspectedTableToMarkdown,
	extractIdentifierAtPosition,
} from '../../features/debug/debugValueInspector';
import {
	aggregateMeasureByProcedures,
	findBslProcedureRanges,
	MODULE_BODY_PROCEDURE_NAME,
} from '../../features/debug/measureProcedures';
import {
	formatDebugSnapshotMarkdown,
	truncateSnapshotValue,
	type DebugSnapshotDto,
} from '../../features/debug/debugSnapshotCore';

test('classifyOnecValueKind: распознаёт русские и английские типы коллекций 1С', () => {
	assert.equal(classifyOnecValueKind('ТаблицаЗначений', '', true), 'ValueTable');
	assert.equal(classifyOnecValueKind('ValueTable', '', true), 'ValueTable');
	assert.equal(classifyOnecValueKind('ДеревоЗначений', '', true), 'ValueTree');
	assert.equal(classifyOnecValueKind('ValueTree', '', true), 'ValueTree');
	assert.equal(classifyOnecValueKind('Структура', '', true), 'Structure');
	assert.equal(classifyOnecValueKind('FixedStructure', '', true), 'Structure');
	assert.equal(classifyOnecValueKind('Соответствие', '', true), 'Map');
	assert.equal(classifyOnecValueKind('Map', '', true), 'Map');
	assert.equal(classifyOnecValueKind('Массив (12)', '', true), 'Array');
	assert.equal(classifyOnecValueKind('Array', '', true), 'Array');
	assert.equal(classifyOnecValueKind('СписокЗначений', '', true), 'ValueList');
	assert.equal(classifyOnecValueKind('ValueList', '', true), 'ValueList');
	assert.equal(classifyOnecValueKind('МенеджерВременныхТаблиц', '', true), 'TempTablesManager');
	assert.equal(classifyOnecValueKind('TempTablesManager', '', true), 'TempTablesManager');

	// Определение по превью, если type не передан
	assert.equal(classifyOnecValueKind(undefined, 'ТаблицаЗначений (5)', true), 'ValueTable');
	assert.equal(classifyOnecValueKind(undefined, 'СправочникСсылка.Номенклатура', true), 'Object');
	assert.equal(classifyOnecValueKind('Строка', 'Массив', false), 'Scalar');
	assert.equal(classifyOnecValueKind('Число', '42', false), 'Scalar');
});

test('buildKeyValueTable: строит таблицы для Structure, Object и Map с парами Ключ/Значение', () => {
	const structModel = buildKeyValueTable(
		'Параметры',
		'Структура',
		'Структура (2)',
		[
			{ name: 'Имя', value: 'Тест', type: 'Строка', variablesReference: 0 },
			{ name: 'Сумма', value: '150', type: 'Число', variablesReference: 0 },
		],
		'Structure'
	);
	assert.deepEqual(structModel.columns, ['Свойство', 'Значение', 'Тип']);
	assert.equal(structModel.rows.length, 2);
	assert.deepEqual(structModel.rows[0].cells, {
		'Свойство': 'Имя',
		'Значение': 'Тест',
		'Тип': 'Строка',
	});

	const mapModel = buildKeyValueTable(
		'Соотв',
		'Соответствие',
		'Соответствие (2)',
		[
			{
				name: '[0]',
				value: 'КлючИЗначение',
				type: 'КлючИЗначение',
				variablesReference: 10,
				children: [
					{ name: 'Ключ', value: 'КодА', type: 'Строка', variablesReference: 0 },
					{ name: 'Значение', value: '100', type: 'Число', variablesReference: 25, evaluateName: 'Соотв["КодА"]' },
				],
			},
			{
				name: 'ПрямойКлюч',
				value: 'Да',
				type: 'Булево',
				variablesReference: 0,
			},
		],
		'Map'
	);
	assert.deepEqual(mapModel.columns, ['Ключ', 'Значение', 'Тип']);
	assert.deepEqual(mapModel.rows[0].cells, {
		'Ключ': 'КодА',
		'Значение': '100',
		'Тип': 'Число',
	});
	assert.equal(mapModel.rows[0].childVariablesReference, 25);
	assert.equal(mapModel.rows[0].evaluateName, 'Соотв["КодА"]');
	assert.deepEqual(mapModel.rows[1].cells, {
		'Ключ': 'ПрямойКлюч',
		'Значение': 'Да',
		'Тип': 'Булево',
	});
});

test('buildIndexedTable: строит таблицу для Array и ValueList и отмечает truncated', () => {
	const items = Array.from({ length: 5 }, (_, idx) => ({
		name: `[${idx}]`,
		value: `Элемент ${idx}`,
		type: 'Строка',
		variablesReference: 0,
	}));
	const model = buildIndexedTable('Список', 'Массив', 'Массив (5)', items, 'Array', 3, 5);
	assert.deepEqual(model.columns, ['Индекс', 'Значение', 'Тип']);
	assert.equal(model.rows.length, 3);
	assert.equal(model.truncated, true);
	assert.equal(model.totalHint, 5);
	assert.deepEqual(model.rows[2].cells, {
		'Индекс': '[2]',
		'Значение': 'Элемент 2',
		'Тип': 'Строка',
	});
});

test('buildValueTableFromRows: собирает колонки по порядку и усекает по maxRows', () => {
	const model = buildValueTableFromRows(
		'ТЗ',
		'ТаблицаЗначений',
		'ТаблицаЗначений (3)',
		[
			{
				name: '[0]',
				variablesReference: 101,
				columns: [
					{ name: 'Номенклатура', value: 'Товар А', type: 'Строка', variablesReference: 0 },
					{ name: 'Количество', value: '2', type: 'Число', variablesReference: 0 },
				],
			},
			{
				name: '[1]',
				variablesReference: 102,
				columns: [
					{ name: 'Номенклатура', value: 'Товар Б', type: 'Строка', variablesReference: 0 },
					{ name: 'Цена', value: '500', type: 'Число', variablesReference: 0 },
				],
			},
			{
				name: '[2]',
				variablesReference: 103,
				columns: [{ name: 'Номенклатура', value: 'Товар В', type: 'Строка', variablesReference: 0 }],
			},
		],
		2,
		'ValueTable'
	);

	assert.deepEqual(model.columns, ['Номенклатура', 'Количество', 'Цена']);
	assert.equal(model.rows.length, 2);
	assert.equal(model.truncated, true);
	assert.equal(model.totalHint, 3);
	assert.deepEqual(model.rows[0].cells, {
		'Номенклатура': 'Товар А',
		'Количество': '2',
		'Цена': '',
	});
	assert.deepEqual(model.rows[1].cells, {
		'Номенклатура': 'Товар Б',
		'Количество': '',
		'Цена': '500',
	});
});

test('exportInspectedTable*: корректно экранирует CSV, JSON и Markdown GFM', () => {
	const model = buildValueTableFromRows(
		'ТЗ',
		'ТаблицаЗначений',
		'ТЗ (2)',
		[
			{
				name: '[0]',
				columns: [
					{ name: 'Имя', value: 'ООО "Ромашка"; тест', variablesReference: 0 },
					{ name: 'Комментарий', value: 'Первая строка\nВторая | строка', variablesReference: 0 },
				],
			},
		]
	);

	const csv = exportInspectedTableToCsv(model);
	assert.equal(
		csv,
		'Имя;Комментарий\n"ООО ""Ромашка""; тест";"Первая строка\nВторая | строка"'
	);

	const json = JSON.parse(exportInspectedTableToJson(model)) as Array<Record<string, string>>;
	assert.deepEqual(json, [
		{
			'Имя': 'ООО "Ромашка"; тест',
			'Комментарий': 'Первая строка\nВторая | строка',
		},
	]);

	const md = exportInspectedTableToMarkdown(model);
	assert.equal(
		md,
		[
			'| Имя | Комментарий |',
			'| --- | --- |',
			'| ООО "Ромашка"; тест | Первая строка<br>Вторая \\| строка |',
		].join('\n')
	);
});

test('extractIdentifierAtPosition: извлекает простые идентификаторы и цепочки через точку', () => {
	const line = 'Данные = Запрос.МенеджерВременныхТаблиц.Таблицы + ТЗ;';
	assert.equal(extractIdentifierAtPosition(line, 1), 'Данные');
	assert.equal(extractIdentifierAtPosition(line, 11), 'Запрос');
	assert.equal(extractIdentifierAtPosition(line, 20), 'Запрос.МенеджерВременныхТаблиц');
	assert.equal(extractIdentifierAtPosition(line, 42), 'Запрос.МенеджерВременныхТаблиц.Таблицы');
	assert.equal(extractIdentifierAtPosition(line, 51), 'ТЗ');
	// Курсор сразу после идентификатора
	assert.equal(extractIdentifierAtPosition('ТЗ', 2), 'ТЗ');
	// Пробелы и числа не считаются идентификаторами
	assert.equal(extractIdentifierAtPosition('А = 123;', 5), undefined);
	assert.equal(extractIdentifierAtPosition('А = 123;', 2), undefined);
});

test('findBslProcedureRanges и aggregateMeasureByProcedures: группируют замер по процедурам, функциям и <Тело модуля>', () => {
	const moduleSource = [
		'&НаСервере',
		'Асинх Процедура ВыполнитьОбработку()',
		'	А = 1;',
		'	Для Инд = 1 По 3 Цикл',
		'		Б = Инд;',
		'	КонецЦикла;',
		'КонецПроцедуры',
		'',
		'Функция ВспомогательнаяФункция()',
		'	Возврат 1;',
		'КонецФункции // конец',
		'',
		'Async Function CalcSum(X) Export',
		'	Return X + 1;',
		'EndFunction',
		'',
		'ИнициализацияМодуля = Истина;',
	].join('\n');

	const ranges = findBslProcedureRanges(moduleSource);
	assert.deepEqual(ranges, [
		{ name: 'ВыполнитьОбработку', startLine: 2, endLine: 7 },
		{ name: 'ВспомогательнаяФункция', startLine: 9, endLine: 11 },
		{ name: 'CalcSum', startLine: 13, endLine: 15 },
	]);

	const moduleTexts = new Map<string, string>([['C:/repo/Module.bsl', moduleSource]]);
	const aggregated = aggregateMeasureByProcedures(
		[
			{ path: 'C:/repo/Module.bsl', module: 'Module.bsl', line: 3, count: 2, seconds: 0.1, ownSeconds: 0.08, serverCall: false },
			{ path: 'C:/repo/Module.bsl', module: 'Module.bsl', line: 5, count: 6, seconds: 0.3, ownSeconds: 0.3, serverCall: true },
			{ path: 'C:/repo/Module.bsl', module: 'Module.bsl', line: 14, count: 4, seconds: 0.5, ownSeconds: 0.4, serverCall: true },
			{ path: 'C:/repo/Module.bsl', module: 'Module.bsl', line: 17, count: 1, seconds: 0.1, ownSeconds: 0.1, serverCall: false },
		],
		moduleTexts,
		1.0
	);

	assert.equal(aggregated.length, 3);
	// Отсортированы по убыванию ms: CalcSum (500 мс), ВыполнитьОбработку (400 мс), <Тело модуля> (100 мс)
	assert.equal(aggregated[0].procedure, 'CalcSum');
	assert.equal(aggregated[0].line, 13);
	assert.equal(aggregated[0].count, 4);
	assert.ok(Math.abs(aggregated[0].ms - 500) < 1e-6);
	assert.ok(Math.abs(aggregated[0].ownMs - 400) < 1e-6);
	assert.ok(Math.abs(aggregated[0].percent - 50) < 1e-6);
	assert.equal(aggregated[0].serverCalls, 4);

	assert.equal(aggregated[1].procedure, 'ВыполнитьОбработку');
	assert.equal(aggregated[1].line, 2);
	assert.equal(aggregated[1].count, 2); // берётся по первой исполненной строке процедуры, а не 6 из цикла
	assert.ok(Math.abs(aggregated[1].ms - 400) < 1e-6);
	assert.ok(Math.abs(aggregated[1].ownMs - 380) < 1e-6);
	assert.ok(Math.abs(aggregated[1].percent - 40) < 1e-6);
	assert.equal(aggregated[1].serverCalls, 6);

	assert.equal(aggregated[2].procedure, MODULE_BODY_PROCEDURE_NAME);
	assert.equal(aggregated[2].line, 17);
	assert.equal(aggregated[2].count, 1);
	assert.ok(Math.abs(aggregated[2].ms - 100) < 1e-6);
	assert.equal(aggregated[2].serverCalls, 0);
});

test('truncateSnapshotValue и formatDebugSnapshotMarkdown: усекают длинные значения и формируют Markdown-сводку', () => {
	assert.equal(truncateSnapshotValue('Короткая строка', 500), 'Короткая строка');

	const longValue = 'А'.repeat(620);
	const truncated = truncateSnapshotValue(longValue, 500);
	assert.equal(truncated, `${'А'.repeat(500)}… (всего 620 симв.)`);

	const snapshot: DebugSnapshotDto = {
		timestamp: '2026-12-09T18:00:00.000Z',
		sessionId: 'sess-1',
		sessionName: 'Отладка 1С',
		sessionType: '1c-agy-tools',
		reason: 'breakpoint',
		description: 'Останов на точке',
		threadId: 7,
		frames: [
			{ id: 1, name: 'ПриСозданииНаСервере', source: 'FormModule.bsl', line: 42 },
			{ id: 2, name: 'ОткрытьФорму', source: 'CommonModule.bsl', line: 10 },
		],
		variables: [
			{ name: 'ТЗ', value: 'ТаблицаЗначений (3)', type: 'ТаблицаЗначений' },
			{ name: 'ДлиннаяСтрока', value: 'Б'.repeat(550), type: 'Строка' },
			{ name: 'Текст', value: 'А | Б\nВ', type: 'Строка' },
		],
	};

	const md = formatDebugSnapshotMarkdown(snapshot);
	assert.ok(md.includes('# Снимок отладки 1С'));
	assert.ok(md.includes('Отладка 1С'));
	assert.ok(md.includes('`1c-agy-tools`'));
	assert.ok(md.includes('1. **ПриСозданииНаСервере** — `FormModule.bsl:42`'));
	assert.ok(md.includes('2. **ОткрытьФорму** — `CommonModule.bsl:10`'));
	assert.ok(md.includes('| ТЗ | ТаблицаЗначений | ТаблицаЗначений (3) |'));
	assert.ok(md.includes('… (всего 550 симв.)'));
	assert.ok(md.includes('| Текст | Строка | А \\| Б В |'));
});
