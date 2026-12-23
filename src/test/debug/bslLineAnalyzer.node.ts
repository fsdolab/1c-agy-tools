import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	BslLineAnalyzer,
	adjustExecutableLine,
	parseBslProcedures,
} from '../../features/debug/native/metadata/bslLineAnalyzer';
import {
	buildBslLogExpression,
	parseHitCondition,
	parseRteFilterCondition,
} from '../../features/debug/native/core/breakpointCoordinator';

test('adjustExecutableLine: пропускает комментарии, директивы, Перем/Var и заголовки методов (RU+EN)', () => {
	const lines = [
		'&AtServer',
		'// Comment',
		'Procedure TestProc(A)',
		'  Var X;',
		'  X = A + 1;',
		'EndProcedure // trailing comment',
	];
	assert.equal(adjustExecutableLine(lines, 1), 5);
	assert.equal(adjustExecutableLine(lines, 4), 5);
	assert.equal(adjustExecutableLine(lines, 5), 5);
	assert.equal(adjustExecutableLine(['// only comment', ''], 1), undefined);
});

test('parseBslProcedures & CFE mirroring: RU + EN + trailing comments + приведение строки', () => {
	const baseLines = [
		'Процедура Вычислить(А)',
		'  // комментарий',
		'  Б = А * 2;',
		'  Возврат Б;',
		'КонецПроцедуры // конец',
		'Async Function FetchData()',
		'  Return 1;',
		'EndFunction // done',
	];
	const procs = parseBslProcedures(baseLines);
	assert.equal(procs.length, 2);
	assert.equal(procs[0].name, 'Вычислить');
	assert.equal(procs[0].endLine, 5);
	assert.equal(procs[1].name, 'FetchData');
	assert.equal(procs[1].endLine, 8);

	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '1c-agy-bsl-analyzer-'));
	try {
		const baseFile = path.join(tmp, 'base.bsl');
		const extFile = path.join(tmp, 'ext.bsl');
		fs.writeFileSync(baseFile, baseLines.join('\n'));
		fs.writeFileSync(
			extFile,
			[
				'&Instead("Вычислить")',
				'Процедура Расш_Вычислить(А)',
				'  // Заглушка',
				'  Результат = А * 10;',
				'КонецПроцедуры',
				'&Before("FetchData")',
				'Function Ext_FetchData()',
				'  Log();',
				'EndFunction',
			].join('\n')
		);

		const analyzer = new BslLineAnalyzer();
		const mirrored = analyzer.mapBaseLinesToExtension(baseFile, extFile, [3, 7]);
		// Line 3 -> inside &Instead -> shifted past comment line 3 to executable line 4!
		// Line 7 -> inside &Before -> line 8!
		assert.deepEqual(mirrored, [4, 8]);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('breakpoint helpers: hitCondition (==, <=, >=, %), logpoints, RTE !exclude', () => {
	assert.deepEqual(parseHitCondition('5'), { hitCount: 5, variant: 0 });
	assert.deepEqual(parseHitCondition('==3'), { hitCount: 3, variant: 0 });
	assert.deepEqual(parseHitCondition('<=4'), { hitCount: 4, variant: 1 });
	assert.deepEqual(parseHitCondition('>=7'), { hitCount: 7, variant: 2 });
	assert.deepEqual(parseHitCondition('%10'), { hitCount: 10, variant: 3 });
	assert.equal(parseHitCondition('invalid'), undefined);

	assert.equal(buildBslLogExpression('X = {X}, Y = {Y + 1}'), '"X = " + (X) + ", Y = " + (Y + 1)');
	assert.equal(buildBslLogExpression('{X} ok'), '"" + (X) + " ok"');

	assert.deepEqual(parseRteFilterCondition('Деление на ноль\n!Тестовая ошибка'), [
		{ include: true, str: 'Деление на ноль' },
		{ include: false, str: 'Тестовая ошибка' },
	]);
});
