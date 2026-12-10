/**
 * Чистая логика управления закладками в BSL-редакторе (без зависимости от vscode).
 * @module bslBookmarksCore
 */

export type BslBookmarkStoreState = Record<string, number[]>;

export interface BslBookmarkLineChange {
	readonly startLine: number;
	readonly endLine: number;
	readonly insertedLineCount: number;
}

/** Нормализует путь файла для ключа хранилища закладок. */
export function normalizeBookmarkFilePath(filePath: string): string {
	const normalized = String(filePath || '').trim().replaceAll('\\', '/');
	if (/^[A-Za-z]:\//.test(normalized)) {
		return normalized.toLowerCase();
	}
	return normalized;
}

/** Приводит массив 0-based номеров строк к отсортированному уникальному списку неотрицательных целых чисел. */
export function normalizeBookmarkLines(lines: readonly number[]): number[] {
	const unique = new Set<number>();
	for (const raw of lines) {
		if (!Number.isFinite(raw)) {
			continue;
		}
		const n = Math.trunc(raw);
		if (n >= 0) {
			unique.add(n);
		}
	}
	return Array.from(unique).sort((a, b) => a - b);
}

/** Переключает закладку на указанной строке (добавляет или удаляет) и возвращает отсортированный список. */
export function toggleBookmarkLine(lines: readonly number[], line: number): number[] {
	const normalized = normalizeBookmarkLines(lines);
	if (!Number.isFinite(line)) {
		return normalized;
	}
	const target = Math.trunc(line);
	if (target < 0) {
		return normalized;
	}
	const idx = normalized.indexOf(target);
	if (idx >= 0) {
		return [...normalized.slice(0, idx), ...normalized.slice(idx + 1)];
	}
	return normalizeBookmarkLines([...normalized, target]);
}

/** Находит следующую закладку после `currentLine` с циклическим переходом к первой. */
export function findNextBookmarkLine(lines: readonly number[], currentLine: number): number | undefined {
	const sorted = normalizeBookmarkLines(lines);
	if (sorted.length === 0) {
		return undefined;
	}
	const cur = Math.trunc(currentLine);
	for (const line of sorted) {
		if (line > cur) {
			return line;
		}
	}
	return sorted[0];
}

/** Находит предыдущую закладку перед `currentLine` с циклическим переходом к последней. */
export function findPrevBookmarkLine(lines: readonly number[], currentLine: number): number | undefined {
	const sorted = normalizeBookmarkLines(lines);
	if (sorted.length === 0) {
		return undefined;
	}
	const cur = Math.trunc(currentLine);
	for (let i = sorted.length - 1; i >= 0; i -= 1) {
		if (sorted[i] < cur) {
			return sorted[i];
		}
	}
	return sorted[sorted.length - 1];
}

/**
 * Корректирует номера строк закладок при правке текста документа:
 * - закладки выше `startLine` и на `startLine` не сдвигаются;
 * - закладки строго внутри удалённого/заменённого диапазона `(startLine .. endLine]` удаляются;
 * - закладки ниже `endLine` сдвигаются на `insertedLineCount - (endLine - startLine)`.
 */
export function adjustBookmarksForTextChange(
	lines: readonly number[],
	change: { startLine: number; endLine: number; insertedLineCount: number }
): number[] {
	const startLine = Math.max(0, Math.trunc(change.startLine));
	const endLine = Math.max(startLine, Math.trunc(change.endLine));
	const insertedLineCount = Math.max(0, Math.trunc(change.insertedLineCount));
	const deletedLineCount = endLine - startLine;
	const delta = insertedLineCount - deletedLineCount;

	const adjusted: number[] = [];
	for (const line of normalizeBookmarkLines(lines)) {
		if (line <= startLine) {
			adjusted.push(line);
		} else if (line <= endLine) {
			// Удалённая или заменённая строка внутри диапазона правки
			continue;
		} else {
			const next = line + delta;
			if (next >= 0) {
				adjusted.push(next);
			}
		}
	}
	return normalizeBookmarkLines(adjusted);
}
