/**
 * Node-тесты: чистая логика закладок BSL-редактора (`bslBookmarksCore`).
 * @module bslBookmarksCore.node
 */

import * as assert from 'node:assert/strict';
import test from 'node:test';
import {
	adjustBookmarksForTextChange,
	findNextBookmarkLine,
	findPrevBookmarkLine,
	normalizeBookmarkFilePath,
	toggleBookmarkLine,
} from '../../features/editors/bslBookmarksCore';

test('toggleBookmarkLine: добавление, удаление, сортировка и фильтрация невалидных строк', () => {
	let lines: number[] = [];
	lines = toggleBookmarkLine(lines, 12);
	lines = toggleBookmarkLine(lines, 3);
	lines = toggleBookmarkLine(lines, 20);
	assert.deepEqual(lines, [3, 12, 20]);

	// Повторный вызов снимает закладку
	lines = toggleBookmarkLine(lines, 12);
	assert.deepEqual(lines, [3, 20]);

	// Отрицательные строки игнорируются
	lines = toggleBookmarkLine(lines, -1);
	assert.deepEqual(lines, [3, 20]);
});

test('findNextBookmarkLine и findPrevBookmarkLine: циклическая навигация', () => {
	assert.equal(findNextBookmarkLine([], 0), undefined);
	assert.equal(findPrevBookmarkLine([], 0), undefined);

	const lines = [4, 15, 28];
	assert.equal(findNextBookmarkLine(lines, 0), 4);
	assert.equal(findNextBookmarkLine(lines, 4), 15);
	assert.equal(findNextBookmarkLine(lines, 16), 28);
	// Переход через конец к первой закладке
	assert.equal(findNextBookmarkLine(lines, 28), 4);
	assert.equal(findNextBookmarkLine(lines, 100), 4);

	assert.equal(findPrevBookmarkLine(lines, 30), 28);
	assert.equal(findPrevBookmarkLine(lines, 28), 15);
	assert.equal(findPrevBookmarkLine(lines, 10), 4);
	// Переход через начало к последней закладке
	assert.equal(findPrevBookmarkLine(lines, 4), 28);
	assert.equal(findPrevBookmarkLine(lines, 0), 28);
});

test('adjustBookmarksForTextChange: сдвиг при вставке/удалении строк и удаление внутри диапазона', () => {
	// Вставка 3 строк на 5-й строке
	assert.deepEqual(
		adjustBookmarksForTextChange([2, 5, 10], {
			startLine: 5,
			endLine: 5,
			insertedLineCount: 3,
		}),
		[2, 5, 13]
	);

	// Удаление строк 4..7 (закладки 5 и 7 внутри диапазона удаляются, 10 сдвигается вверх на 3)
	assert.deepEqual(
		adjustBookmarksForTextChange([2, 4, 5, 7, 10], {
			startLine: 4,
			endLine: 7,
			insertedLineCount: 0,
		}),
		[2, 4, 7]
	);

	// Замена 3 строк (4..7) на 1 новую строку (delta = 1 - 3 = -2)
	assert.deepEqual(
		adjustBookmarksForTextChange([1, 4, 6, 12], {
			startLine: 4,
			endLine: 7,
			insertedLineCount: 1,
		}),
		[1, 4, 10]
	);
});

test('normalizeBookmarkFilePath: унификация слешей и регистра диска на Windows', () => {
	assert.equal(
		normalizeBookmarkFilePath('D:\\DEV\\Project\\Module.bsl'),
		'd:/dev/project/module.bsl'
	);
	assert.equal(
		normalizeBookmarkFilePath('/home/user/project/Module.bsl'),
		'/home/user/project/Module.bsl'
	);
});
