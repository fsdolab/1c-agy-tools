/**
 * Node-тесты Этапа 3: локальный валидатор выражений и запросов СКД (`dcsExpressionValidator`).
 */
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateDcsExpression, validateDcsQuery } from '../../features/metadata/dcsExpressionValidator';

test('validateDcsExpression: принимает корректные выражения СКД', () => {
	assert.deepEqual(validateDcsExpression('Сумма(СуммаПродажи) / Количество(Различные Ссылка)'), { ok: true });
	assert.deepEqual(
		validateDcsExpression('Выбор Когда Сумма > 0 И Не ПометкаУдаления Есть Null Тогда "Да" Иначе "Нет" Конец'),
		{ ok: true }
	);
	assert.deepEqual(validateDcsExpression('ДатаВремя(2026, 12, 4)'), { ok: true });
	assert.deepEqual(validateDcsExpression('Тип("СправочникСсылка.Контрагенты")'), { ok: true });
});

test('validateDcsExpression: отлавливает синтаксические ошибки', () => {
	assert.equal(validateDcsExpression('').ok, false);
	assert.equal(validateDcsExpression('Сумма(СуммаПродажи').ok, false);
	assert.equal(validateDcsExpression('Выбор Когда Сумма > 0 Тогда 1').ok, false);
	assert.equal(validateDcsExpression('ДатаВремя(2026, 12)').ok, false);
	assert.equal(validateDcsExpression('"незакрытая строка').ok, false);
	assert.equal(validateDcsExpression('&').ok, false);
});

test('validateDcsQuery: поддерживает секции СКД {...} и ловит ПЕРВЫЕ &Параметр', () => {
	assert.deepEqual(
		validateDcsQuery('ВЫБРАТЬ ПЕРВЫЕ 10 Номенклатура ИЗ Справочник.Номенклатура {ГДЕ Ссылка В (&Список)}'),
		{ ok: true }
	);
	const badTop = validateDcsQuery('ВЫБРАТЬ ПЕРВЫЕ &Лимит Номенклатура ИЗ Справочник.Номенклатура');
	assert.equal(badTop.ok, false);
	const unclosedBrace = validateDcsQuery('ВЫБРАТЬ Поле ИЗ Таблица {ГДЕ Поле > 0');
	assert.equal(unclosedBrace.ok, false);
});
