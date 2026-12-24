/**
 * Наблюдатель за каталогом списка информационных баз платформы (`1CEStart` / `.1cestart`).
 *
 * Каталог находится вне рабочей области VS Code, поэтому отслеживается через `fs.watch`
 * с дебаунсом 200 мс и безопасной обработкой отсутствующей директории.
 *
 * @module infobaseListWatcher
 */

import * as fs from 'node:fs';
import type { Disposable } from 'vscode';

/** Интервал объединения пачки событий ФС при изменении файлов `v8i`. */
const DEBOUNCE_MS = 200;

/**
 * Подписывается на изменения каталога списка информационных баз платформы.
 *
 * @param onChange - Колбэк обновления списка после паузы
 * @param directory - Путь к каталогу `1CEStart` / `.1cestart`
 * @returns Подписка для освобождения ресурсов
 */
export function watchInfobaseList(onChange: () => void, directory: string): Disposable {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let disposed = false;
	const controller = new AbortController();

	const schedule = (): void => {
		if (disposed) {
			return;
		}
		if (timer !== undefined) {
			clearTimeout(timer);
		}
		timer = setTimeout(() => {
			timer = undefined;
			if (!disposed) {
				onChange();
			}
		}, DEBOUNCE_MS);
	};

	let watcher: fs.FSWatcher | undefined;
	try {
		watcher = fs.watch(directory, { persistent: false, signal: controller.signal }, schedule);
		watcher.on('error', () => {
			// Игнорируем ошибки наблюдателя при удалении каталога во время работы
		});
	} catch {
		// Каталога платформы может ещё не существовать — остаёмся с пустой подпиской
	}

	return {
		dispose(): void {
			if (disposed) {
				return;
			}
			disposed = true;
			if (timer !== undefined) {
				clearTimeout(timer);
				timer = undefined;
			}
			controller.abort();
			watcher?.close();
		},
	};
}
