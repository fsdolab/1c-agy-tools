/**
 * Метка каталога `.agt` в проводнике.
 *
 * Значок папки задаёт тема значков пользователя. Для Material Icon Theme и
 * vscode-icons расширение задаёт значок через `configurationDefaults` в
 * package.json. Для остальных тем каталог отмечается меткой справа и
 * подсказкой, без цвета: цветом проводник уже показывает состояние git.
 *
 * @module serviceFolderDecoration
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { PROJECT_STATE_DIR } from '../../shared/projectStateDir';

/** Каталог служебных файлов расширения. */
export const SERVICE_FOLDER = PROJECT_STATE_DIR;

/** Декорация без привязки к API VS Code: её можно проверить без редактора. */
export interface ServiceFolderDecoration {
	badge: string;
	tooltip: string;
}

/**
 * Декорация для пути: только сам каталог `.agt`.
 *
 * @param fsPath - Путь файла или каталога
 * @returns Метка и подсказка либо undefined для прочих путей
 */
export function serviceFolderDecoration(fsPath: string): ServiceFolderDecoration | undefined {
	return path.basename(fsPath) === SERVICE_FOLDER
		? { badge: 'AG', tooltip: 'AGT: служебные файлы проекта' }
		: undefined;
}

/**
 * Регистрирует декорацию каталога `.agt` в проводнике.
 *
 * @param context - Контекст расширения
 */
export function registerServiceFolderDecoration(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.window.registerFileDecorationProvider({
			provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
				return uri.scheme === 'file' ? serviceFolderDecoration(uri.fsPath) : undefined;
			},
		})
	);
}
