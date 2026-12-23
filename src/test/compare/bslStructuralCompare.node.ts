import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	compareBslModules,
	computeDiff3,
	computeInlineDiff,
	computeMyersDiff,
	parseBslSections,
} from '../../features/compare/bslStructuralCompare';

test('parseBslSections performs single-pass EDT section splitting and ignores keywords inside strings/comments', () => {
	const moduleText = [
		'Перем кэшДанных;',
		'',
		'// Комментарий к процедуре',
		'&НаКлиенте',
		'Процедура ПриОткрытии(Отказ)',
		'    Текст = "КонецПроцедуры #КонецОбласти";',
		'    Многострока = "начало',
		'    |КонецПроцедуры внутри строки";',
		'    // КонецПроцедуры в комментарии',
		'    Сообщить(Текст);',
		'КонецПроцедуры',
		'',
		'&НаСервере',
		'Функция ПолучитьДанные(Парам1) Экспорт',
		'    Возврат Парам1;',
		'КонецФункции',
		'',
		'#Область СлужебныеПроцедурыИФункции',
		'Процедура Внутренняя()',
		'    #Если Сервер Тогда',
		'    Сообщить("OK");',
		'    #КонецЕсли',
		'КонецПроцедуры',
		'#КонецОбласти',
		'',
		'#Если Клиент Тогда',
		'Перем КлиентскаяПеременная;',
		'#КонецЕсли',
		'',
		'ИнициализироватьМодуль();',
	].join('\n');

	const sections = parseBslSections(moduleText);
	assert.equal(sections.length, 6);

	assert.equal(sections[0].type, 'DECLARATION');
	assert.ok(sections[0].text.includes('Перем кэшДанных;'));

	assert.equal(sections[1].type, 'PROCEDURE');
	assert.equal(sections[1].name, 'ПриОткрытии');
	assert.ok(sections[1].text.includes('&НаКлиенте'));
	assert.ok(sections[1].text.includes('Сообщить(Текст);'));

	assert.equal(sections[2].type, 'FUNCTION');
	assert.equal(sections[2].name, 'ПолучитьДанные');

	assert.equal(sections[3].type, 'REGION_PREPROCESSOR');
	assert.equal(sections[3].name, 'СлужебныеПроцедурыИФункции');
	assert.ok(sections[3].text.includes('Процедура Внутренняя()'));

	assert.equal(sections[4].type, 'IF_PREPROCESSOR');
	assert.ok(sections[4].text.includes('Перем КлиентскаяПеременная;'));

	assert.equal(sections[5].type, 'MAIN');
	assert.ok(sections[5].text.includes('ИнициализироватьМодуль();'));
});

test('compareBslModules matches procedures and regions case-insensitively and detects orderChanged', () => {
	const mainText = [
		'Процедура ПерваяПроцедура()',
		'    А = 1;',
		'КонецПроцедуры',
		'',
		'#Область ОбработчикиСобытий',
		'Процедура ПриЗаписи()',
		'КонецПроцедуры',
		'#КонецОбласти',
	].join('\n');

	const otherText = [
		'#Region обработчикисобытий',
		'Процедура ПриЗаписи()',
		'КонецПроцедуры',
		'#EndRegion',
		'',
		'процедура перваяпроцедура()',
		'    А = 2;',
		'конецпроцедуры',
	].join('\n');

	const result = compareBslModules({ mainText, otherText, compareWithStructure: true });
	assert.equal(result.identical, false);
	assert.equal(result.orderChanged, true);
	assert.equal(result.sections.length, 2);

	const firstSec = result.sections.find((s) => s.name.toLowerCase() === 'перваяпроцедура');
	assert.ok(firstSec);
	assert.equal(firstSec.status, 'MODIFIED');
	assert.ok(firstSec.hunks.some((h) => h.kind === 'modified'));

	const regionSec = result.sections.find((s) => s.type === 'REGION_PREPROCESSOR');
	assert.ok(regionSec);
	assert.equal(regionSec.status, 'MODIFIED');
});

test('computeDiff3 and compareBslModules auto-merge non-overlapping edits and detect conflicts vs bothSame', () => {
	const ancestor = [
		'Функция РасчетСуммы(Цена, Количество)',
		'    Скидка = 0;',
		'    Итого = Цена * Количество;',
		'    Налог = Итого * 0.2;',
		'    Возврат Итого + Налог;',
		'КонецФункции',
	].join('\n');

	// Main меняет Скидка, Other меняет Налог (непересекающиеся правки -> автослияние без конфликта)
	const mainAuto = [
		'Функция РасчетСуммы(Цена, Количество)',
		'    Скидка = 0.05;',
		'    Итого = Цена * Количество;',
		'    Налог = Итого * 0.2;',
		'    Возврат Итого + Налог;',
		'КонецФункции',
	].join('\n');

	const otherAuto = [
		'Функция РасчетСуммы(Цена, Количество)',
		'    Скидка = 0;',
		'    Итого = Цена * Количество;',
		'    Налог = Итого * 0.22;',
		'    Возврат Итого + Налог;',
		'КонецФункции',
	].join('\n');

	const mergedClean = compareBslModules({
		mainText: mainAuto,
		otherText: otherAuto,
		ancestorText: ancestor,
		compareWithStructure: true,
	});
	assert.equal(mergedClean.hasConflicts, false);
	assert.equal(mergedClean.sections.length, 1);
	assert.equal(mergedClean.sections[0].twiceChanged, true);
	assert.equal(mergedClean.sections[0].conflicting, false);
	assert.equal(mergedClean.sections[0].mergeRule, 'MERGE');
	assert.ok(mergedClean.autoMergedText.includes('Скидка = 0.05;'));
	assert.ok(mergedClean.autoMergedText.includes('Налог = Итого * 0.22;'));

	// Одинаковая правка с двух сторон -> twiceChanged = true, conflicting = false, TAKE_MAIN
	const sameEdit = compareBslModules({
		mainText: mainAuto,
		otherText: mainAuto,
		ancestorText: ancestor,
		compareWithStructure: true,
	});
	assert.equal(sameEdit.hasConflicts, false);
	assert.equal(sameEdit.sections[0].twiceChanged, true);
	assert.equal(sameEdit.sections[0].conflicting, false);
	assert.equal(sameEdit.sections[0].mergeRule, 'TAKE_MAIN');

	// Конфликт на одной строке
	const otherConflict = [
		'Функция РасчетСуммы(Цена, Количество)',
		'    Скидка = 0.10;',
		'    Итого = Цена * Количество;',
		'    Налог = Итого * 0.2;',
		'    Возврат Итого + Налог;',
		'КонецФункции',
	].join('\n');

	const conflictRes = compareBslModules({
		mainText: mainAuto,
		otherText: otherConflict,
		ancestorText: ancestor,
		compareWithStructure: true,
	});
	assert.equal(conflictRes.hasConflicts, true);
	assert.equal(conflictRes.sections[0].conflicting, true);
	assert.equal(conflictRes.sections[0].status, 'CONFLICT');
	assert.equal(conflictRes.sections[0].mergeRule, 'UNDECIDED');
	assert.ok(conflictRes.autoMergedText.includes('<<<<<<< Главный'));
	assert.ok(conflictRes.autoMergedText.includes('>>>>>>> Второй'));

	const rawD3 = computeDiff3(['a', 'x', 'c'], ['a', 'b', 'c'], ['a', 'y', 'c']);
	assert.equal(rawD3.hasConflicts, true);
	assert.ok(rawD3.regions.some((r) => r.kind === 'conflict'));
});

test('computeMyersDiff and computeInlineDiff produce accurate word/char tokens', () => {
	const ops = computeMyersDiff(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e']);
	assert.equal(ops[0].kind, 'equal');
	assert.ok(ops.some((o) => o.kind === 'delete'));
	assert.ok(ops.some((o) => o.kind === 'insert'));

	const inline = computeInlineDiff(
		'    Итого = Цена * Количество;',
		'    Итого = ЦенаОпт * Количество;'
	);
	assert.ok(inline.oldTokens.some((t) => t.kind === 'removed' && t.text === 'Цена'));
	assert.ok(inline.newTokens.some((t) => t.kind === 'added' && t.text === 'ЦенаОпт'));
	assert.ok(inline.oldTokens.some((t) => t.kind === 'equal' && t.text.includes('Количество')));
});
