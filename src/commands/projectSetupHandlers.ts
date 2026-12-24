/**
 * Функциональные обработчики инициализации структуры и создания проектов 1С (`0 *Sync(`).
 *
 * @module commands/projectSetupHandlers
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { notifyQuiet } from '../shared/runtime/structuredLogger';
import { detectProjectKind, projectStructureItems } from '../shared/workspace/layoutScanner';
import { writeProjectFile } from '../shared/workspace/projectDiscovery';
import { createCommandContext, pathExists } from './commandExecutor';

/** Ключ globalState для открытия Getting Started после создания проекта. */
export const SHOW_GET_STARTED_FOR_PATH_KEY = '1c-agy-tools.showGetStartedForPath';

const ONE_C_FORMATS = [
	{ label: 'Проект в формате 1С:Конфигуратор', layout: 'designer' as const },
	{ label: 'Проект в формате 1С:EDT', layout: 'edt' as const },
];

async function createProjectStructureInFolder(
	targetRoot: string,
	format: 'designer' | 'edt'
): Promise<{ createdDirs: number; createdReadmes: number }> {
	let createdDirs = 0;
	let createdReadmes = 0;
	for (const item of projectStructureItems(format)) {
		const dirPath = path.join(targetRoot, item.path);
		if (!(await pathExists(dirPath))) {
			await fs.mkdir(dirPath, { recursive: true });
			createdDirs += 1;
		}
		const readmePath = path.join(dirPath, 'README.md');
		if (!(await pathExists(readmePath))) {
			await fs.writeFile(readmePath, item.readmeContent, 'utf8');
			createdReadmes += 1;
		}
	}
	return { createdDirs, createdReadmes };
}

async function pickOneCStructure(): Promise<'designer' | 'edt' | undefined> {
	const choice = await vscode.window.showQuickPick(ONE_C_FORMATS, {
		placeHolder: 'Какую структуру каталогов создать?',
	});
	return choice?.layout;
}

/**
 * Мастер создания нового проекта 1С (из Welcome View / палитры команд).
 */
export async function createProjectFromWelcome(context?: vscode.ExtensionContext): Promise<void> {
	const layout = await pickOneCStructure();
	if (!layout) {
		return;
	}
	const selected = await vscode.window.showOpenDialog({
		canSelectFiles: false,
		canSelectFolders: true,
		canSelectMany: false,
		openLabel: 'Создать здесь',
		title: 'Выберите папку нового проекта 1С',
	});
	if (!selected || selected.length === 0) {
		return;
	}
	const targetDir = selected[0].fsPath;
	const linksPath = path.join(targetDir, '.agt', 'infobase-links.json');
	const alreadyExists = await pathExists(linksPath);
	if (alreadyExists) {
		const action = await vscode.window.showWarningMessage(
			'В этой папке уже есть .agt/infobase-links.json. Перезаписать?',
			'Перезаписать',
			'Отмена'
		);
		if (action !== 'Перезаписать') {
			return;
		}
	}
	await writeProjectFile(targetDir, alreadyExists);
	await createProjectStructureInFolder(targetDir, layout);
	if (context) {
		await context.globalState.update(SHOW_GET_STARTED_FOR_PATH_KEY, targetDir);
	}
	await vscode.commands.executeCommand('vscode.openFolder', selected[0]);
}

/**
 * Инициализирует стандартную структуру каталогов 1С в текущем проекте.
 */
export async function initializeProjectStructure(): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ctx.runtime.getWorkspaceRoot();
	if (!workspaceRoot) {
		return;
	}
	const kind = await detectProjectKind(workspaceRoot);
	const format: 'designer' | 'edt' | undefined =
		kind === 'edt'
			? 'edt'
			: kind === 'designer'
				? 'designer'
				: await pickOneCStructure();
	if (!format) {
		return;
	}
	try {
		const { createdDirs, createdReadmes } = await createProjectStructureInFolder(workspaceRoot, format);
		if (createdDirs === 0 && createdReadmes === 0) {
			notifyQuiet('Структура каталогов проекта уже существует');
		} else {
			notifyQuiet(`Создана структура проекта: каталогов — ${createdDirs}, файлов README.md — ${createdReadmes}`);
		}
	} catch (error) {
		void vscode.window.showErrorMessage(`Не удалось создать структуру проекта: ${(error as Error).message}`);
	}
}
