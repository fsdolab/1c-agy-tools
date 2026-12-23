/**
 * Когда строка состояния показывает профиль запуска, окружение и автономный
 * сервер: профиль и окружение — у проекта любого вида, сервер — у проекта 1С.
 * @module launch/launchStatusScope
 */

import * as vscode from 'vscode';
import { isOneCProjectKind, type ProjectKind } from '../../shared/projectKind';
import type { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { currentProject, outsideProject, projectByRoot, projectOf } from '../../shared/workspaceProjects';

/** Проект с видом, известным или ещё нет. */
interface KindOf {
	kind?: ProjectKind;
}

/** Где открытый файл: нет файла, вне проектов или в проекте. */
export type ActiveFilePlace = 'none' | 'outside' | KindOf;

/**
 * Показывать ли автономный сервер.
 *
 * Выбранный проект должен работать с платформой: вид проекта 1С, а пока вид не
 * известен — при готовом окружении запуска. Открытый файл, если он есть, должен
 * лежать в проекте 1С.
 *
 * @param current - Выбранный проект
 * @param launchReady - Окружение запуска выбранного проекта готово
 * @param activeFile - Где открытый файл
 */
export function showsServerStatus(current: KindOf | undefined, launchReady: boolean, activeFile: ActiveFilePlace): boolean {
	if (!current || !(current.kind ? isOneCProjectKind(current.kind) : launchReady)) {
		return false;
	}
	if (activeFile === 'none') {
		return true;
	}
	return activeFile !== 'outside' && (activeFile.kind === undefined || isOneCProjectKind(activeFile.kind));
}

/**
 * Показывать ли профиль и окружение.
 *
 * Они есть у проекта любого вида, даже пока файлов настроек и окружения нет.
 * Открытый файл, если он есть, должен лежать в проекте.
 *
 * @param current - Выбранный проект
 * @param activeFile - Где открытый файл
 */
export function showsProjectStatus(current: KindOf | undefined, activeFile: ActiveFilePlace): boolean {
	return current !== undefined && activeFile !== 'outside';
}

/** Где лежит файл открытого редактора. */
function activeFilePlace(): ActiveFilePlace {
	const uri = vscode.window.activeTextEditor?.document.uri;
	if (uri?.scheme !== 'file') {
		return 'none';
	}
	const root = projectOf(uri);
	const project = root === undefined ? undefined : projectByRoot(root);
	return project ?? 'outside';
}

/**
 * Показывать ли автономный сервер выбранного проекта при открытом сейчас файле.
 *
 * @param runtime - Контекст проекта
 */
export function serverStatusVisible(runtime: ProjectRuntimeContext): boolean {
	return outsideProject(() => {
		const project = currentProject();
		const launchReady = project !== undefined && project.kind === undefined && runtime.ensureLaunchReady();
		return showsServerStatus(project, launchReady, activeFilePlace());
	});
}

/** Показывать ли профиль и окружение выбранного проекта при открытом сейчас файле. */
export function projectStatusVisible(): boolean {
	return outsideProject(() => showsProjectStatus(currentProject(), activeFilePlace()));
}
