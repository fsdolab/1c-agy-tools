/**
 * Функциональные обработчики задач workspace (`tasks.json`) и конфигураций запуска (`launch.json`).
 *
 * @module commands/workspaceTasksHandlers
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { readLaunchConfigurations } from '../shared/runtime/envConfigStore';
import { logger } from '../shared/runtime/structuredLogger';
import { currentRoot, workspaceFolderOf } from '../shared/workspace/activeProjectState';
import { showWorkspaceRequired } from '../shared/workspace/projectContextAdapter';

const log = logger.scope('tasks');

export interface WorkspaceTaskInfo {
	label: string;
	type: string;
	command?: string;
	problemMatcher?: string[];
	[key: string]: unknown;
}

export interface WorkspaceLaunchConfiguration {
	name: string;
	type: string;
	request: string;
	[key: string]: unknown;
}

function activeWorkspaceFolder(): vscode.WorkspaceFolder | undefined {
	const root = currentRoot();
	return root === undefined ? undefined : workspaceFolderOf(root);
}

async function openOrCreateVscodeConfig(folderRoot: string, fileName: string, initial: object): Promise<void> {
	const filePath = path.join(folderRoot, '.vscode', fileName);
	const uri = vscode.Uri.file(filePath);
	try {
		const doc = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(doc);
	} catch {
		await fs.mkdir(path.dirname(filePath), { recursive: true });
		await fs.writeFile(filePath, JSON.stringify(initial, null, '\t'), 'utf8');
		const doc = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(doc);
	}
}

/** Возвращает задачи workspace из VS Code API (исключая глобальные). */
export async function getWorkspaceTasks(): Promise<WorkspaceTaskInfo[]> {
	if (!activeWorkspaceFolder()) {
		return [];
	}
	try {
		const vscodeTasks = await vscode.tasks.fetchTasks();
		const tasks: WorkspaceTaskInfo[] = [];
		for (const task of vscodeTasks) {
			if (task.scope !== vscode.TaskScope.Global) {
				tasks.push({
					label: task.name,
					...task.definition,
				});
			}
		}
		return tasks;
	} catch {
		return [];
	}
}

/** Возвращает конфигурации запуска папки текущего проекта. */
export async function getWorkspaceLaunchConfigurations(): Promise<WorkspaceLaunchConfiguration[]> {
	const folder = activeWorkspaceFolder();
	if (!folder) {
		return [];
	}
	const inspected = vscode.workspace
		.getConfiguration('launch', folder.uri)
		.inspect<WorkspaceLaunchConfiguration[]>('configurations');
	return readLaunchConfigurations(inspected);
}

/** Запускает конфигурацию отладки из `launch.json` по имени. */
export async function runWorkspaceLaunchConfiguration(name: string): Promise<void> {
	const folder = activeWorkspaceFolder();
	if (!folder) {
		log.warn('Команда runLaunchConfiguration вызвана без открытой рабочей области');
		showWorkspaceRequired();
		return;
	}
	const configs = await getWorkspaceLaunchConfigurations();
	const config = configs.find((item) => item.name === name);
	if (!config) {
		log.warn(`Конфигурация отладки не найдена: ${name}`);
		void vscode.window.showErrorMessage(`Конфигурация отладки "${name}" не найдена`);
		return;
	}
	try {
		log.debug(`Запуск конфигурации отладки: ${name}`);
		await vscode.debug.startDebugging(folder, config as vscode.DebugConfiguration);
	} catch (error) {
		const errMsg = (error as Error).message;
		log.error(`Ошибка при запуске конфигурации "${name}": ${errMsg}`);
		void vscode.window.showErrorMessage(`Ошибка при запуске конфигурации "${name}": ${errMsg}`);
	}
}

/** Запускает задачу workspace или конфигурацию отладки с таким именем. */
export async function runWorkspaceTask(taskLabel: string): Promise<void> {
	if (!activeWorkspaceFolder()) {
		log.warn('Команда runTask вызвана без открытой рабочей области');
		showWorkspaceRequired();
		return;
	}
	try {
		const vscodeTasks = await vscode.tasks.fetchTasks();
		const vscodeTask = vscodeTasks.find(
			(task) => task.name === taskLabel && task.scope !== vscode.TaskScope.Global
		);
		if (vscodeTask) {
			log.debug(`Запуск задачи: ${taskLabel}`);
			await vscode.tasks.executeTask(vscodeTask);
		} else {
			await runWorkspaceLaunchConfiguration(taskLabel);
		}
	} catch (error) {
		const errMsg = (error as Error).message;
		log.error(`Ошибка при запуске задачи "${taskLabel}": ${errMsg}`);
		void vscode.window.showErrorMessage(`Ошибка при запуске задачи "${taskLabel}": ${errMsg}`);
	}
}

/** Открывает `.vscode/tasks.json` (создавая базовый при отсутствии). */
export async function editWorkspaceTasks(): Promise<void> {
	const folder = activeWorkspaceFolder();
	if (!folder) {
		log.warn('Команда editTasks вызвана без открытой рабочей области');
		showWorkspaceRequired();
		return;
	}
	await openOrCreateVscodeConfig(folder.uri.fsPath, 'tasks.json', { version: '2.0.0', tasks: [] });
}

/** Открывает `.vscode/launch.json` (создавая базовый при отсутствии). */
export async function editWorkspaceLaunchConfigurations(): Promise<void> {
	const folder = activeWorkspaceFolder();
	if (!folder) {
		log.warn('Команда editLaunchConfigurations вызвана без открытой рабочей области');
		showWorkspaceRequired();
		return;
	}
	await openOrCreateVscodeConfig(folder.uri.fsPath, 'launch.json', { version: '0.2.0', configurations: [] });
}
