/**
 * Node-тесты: парсер и генератор запросов для BSL-модулей (`bslQueryWizard`).
 * @module bslQueryWizard.node
 */

import * as assert from 'node:assert/strict';
import test from 'node:test';
import {
	extractBslStringLiteralAt,
	extractQueryWithResultBlockAt,
	findBslQueryResultBlocks,
	formatQueryForBslLiteral,
	generateQueryWithResultCode,
	isQueryStringLiteralAt,
} from '../../features/metadata/bslQueryWizard';

test('bslQueryWizard: извлечение многострочного строкового литерала с | и кавычками', () => {
	const code = [
		'Процедура Тест()',
		'\tЗапрос = Новый Запрос;',
		'\tЗапрос.Текст =',
		'\t\t"ВЫБРАТЬ',
		'\t\t|\tТовары.Ссылка КАК Ссылка,',
		'\t\t|\t""Текст"" КАК Строка',
		'\t\t|ИЗ',
		'\t\t|\tСправочник.Товары КАК Товары";',
		'КонецПроцедуры',
	].join('\n');

	const cursorOffset = code.indexOf('Товары.Ссылка');
	const target = extractBslStringLiteralAt(code, cursorOffset);
	assert.strictEqual(target.mode, 'literal');
	assert.strictEqual(target.lineIndent, '\t\t');
	assert.strictEqual(
		target.queryText,
		'ВЫБРАТЬ\n\tТовары.Ссылка КАК Ссылка,\n\t"Текст" КАК Строка\nИЗ\n\tСправочник.Товары КАК Товары'
	);
	assert.strictEqual(code.slice(target.rangeStart, target.rangeEnd).startsWith('"ВЫБРАТЬ'), true);
	assert.strictEqual(code.slice(target.rangeStart, target.rangeEnd).endsWith('Товары"'), true);
	assert.strictEqual(isQueryStringLiteralAt(code, cursorOffset), true);
});

test('bslQueryWizard: игнорирует кавычки в комментариях и возвращает пустую цель вне строки', () => {
	const code = [
		'// Комментарий с "кавычкой"',
		'Процедура Тест()',
		'\tА = 1;',
		'КонецПроцедуры',
	].join('\n');

	const offset = code.indexOf('А = 1');
	const target = extractBslStringLiteralAt(code, offset);
	assert.strictEqual(target.queryText, '');
	assert.strictEqual(target.rangeStart, offset);
	assert.strictEqual(target.rangeEnd, offset);
	assert.strictEqual(target.lineIndent, '\t');
	assert.strictEqual(isQueryStringLiteralAt(code, offset), false);
});

test('bslQueryWizard: форматирование запроса в BSL-литерал с сохранением отступа', () => {
	const sql = 'ВЫБРАТЬ\n\t"А" КАК Поле\nИЗ\n\tСправочник.Банки КАК Банки';
	const formatted = formatQueryForBslLiteral(sql, '\t\t', '\n');
	assert.strictEqual(
		formatted,
		[
			'"ВЫБРАТЬ',
			'\t\t|\t""А"" КАК Поле',
			'\t\t|ИЗ',
			'\t\t|\tСправочник.Банки КАК Банки"',
		].join('\n')
	);
});

test('bslQueryWizard: генерация и повторный парсинг блока с обработкой результата', () => {
	const generated = generateQueryWithResultCode({
		queryText: 'ВЫБРАТЬ\n\tЗаказ.Ссылка КАК Ссылка\nИЗ\n\tДокумент.Заказ КАК Заказ\nГДЕ\n\tЗаказ.Организация = &Организация',
		lineIndent: '\t',
		eol: '\n',
		resultKind: 'iteration',
	});

	assert.strictEqual(generated.includes('//{{КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА'), true);
	assert.strictEqual(generated.includes('Запрос.УстановитьПараметр("Организация", Организация);'), true);
	assert.strictEqual(generated.includes('Пока ВыборкаДетальныеЗаписи.Следующий() Цикл'), true);
	assert.strictEqual(generated.includes('//}}КОНСТРУКТОР_ЗАПРОСА_С_ОБРАБОТКОЙ_РЕЗУЛЬТАТА'), true);

	const fullModule = `Процедура ВыполнитьЗапрос()\n${generated}\nКонецПроцедуры`;
	const blocks = findBslQueryResultBlocks(fullModule);
	assert.strictEqual(blocks.length, 1);

	const parsed = extractQueryWithResultBlockAt(fullModule, fullModule.indexOf('Запрос.Выполнить()'));
	assert.ok(parsed);
	assert.strictEqual(parsed.mode, 'withResult');
	assert.strictEqual(parsed.resultKind, 'iteration');
	assert.strictEqual(parsed.queryVarName, 'Запрос');
	assert.strictEqual(parsed.lineIndent, '\t');
	assert.strictEqual(parsed.queryText.includes('Документ.Заказ КАК Заказ'), true);
});

test('bslQueryWizard: генерация и распознавание режима Выгрузить в ТЗ', () => {
	const generated = generateQueryWithResultCode({
		queryText: 'ВЫБРАТЬ\n\t1 КАК Поле',
		lineIndent: '',
		eol: '\n',
		resultKind: 'unloadToTable',
		queryVarName: 'МойЗапрос',
	});

	assert.strictEqual(generated.includes('МойЗапрос = Новый Запрос;'), true);
	assert.strictEqual(generated.includes('ТаблицаРезультата = РезультатЗапроса.Выгрузить();'), true);

	const parsed = extractQueryWithResultBlockAt(generated, generated.indexOf('РезультатЗапроса'));
	assert.ok(parsed);
	assert.strictEqual(parsed.resultKind, 'unloadToTable');
	assert.strictEqual(parsed.queryVarName, 'МойЗапрос');
});
