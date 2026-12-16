/**
 * @module projectSetupCommands
 * Команды инициализации и создания проектов 1С: packagedef, структура каталогов, мастер создания проекта.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { initializeProjectCommand } from '../features/projects/workspaceProjectCommands';
import { workspaceProjectsSource } from '../features/projects/workspaceProjectsSource';
import type { StructuredCommandResult } from '../shared/commandExecutionTypes';
import { detectProjectKind } from '../shared/projectKind';
import { projectStructureItems } from '../shared/projectStructure';
import { PROJECT_FILE_TEMPLATE, writeProjectFile } from '../shared/workspaceProjects';
import { notifyQuiet } from '../shared/notify';
import { BaseCommand } from './baseCommand';

/**
 * Команды настройки структуры проекта и создания нового проекта 1С.
 */
export class ProjectSetupCommands extends BaseCommand {
	/** Ключ globalState для открытия Getting Started после создания проекта. */
	static readonly SHOW_GET_STARTED_FOR_PATH_KEY = '1c-agy-tools.showGetStartedForPath';

	private static readonly ONE_C_FORMATS = [
		{ label: 'Проект в формате 1С:Конфигуратор', layout: 'designer' as const },
		{ label: 'Проект в формате 1С:EDT', layout: 'edt' as const },
	];

	constructor(private readonly context?: vscode.ExtensionContext) {
		super();
	}

	/**
	 * Инициализирует файл packagedef в корне проекта (или в указанном каталоге).
	 */
	async initializePackagedef(arg?: unknown, opts?: unknown): Promise<StructuredCommandResult | undefined> {
		return await initializeProjectCommand(workspaceProjectsSource(), arg, opts);
	}

	/**
	 * Создаёт стандартную структуру каталогов 1С в целевом каталоге.
	 */
	private async createProjectStructureInFolder(
		targetRoot: string,
		format: 'designer' | 'edt',
	): Promise<{ createdDirs: number; createdReadmes: number }> {
		let createdDirs = 0;
		let createdReadmes = 0;
		for (const item of projectStructureItems(format)) {
			const dirPath = path.join(targetRoot, item.path);
			if (!fs.existsSync(dirPath)) {
				fs.mkdirSync(dirPath, { recursive: true });
				createdDirs++;
			}
			const readmePath = path.join(dirPath, 'README.md');
			if (!fs.existsSync(readmePath)) {
				fs.writeFileSync(readmePath, item.readmeContent, 'utf8');
				createdReadmes++;
			}
		}
		return { createdDirs, createdReadmes };
	}

	/**
	 * Запрашивает у пользователя формат каталогов нового/существующего проекта 1С.
	 */
	private async pickOneCStructure(
		includePackagedefOnly: boolean,
	): Promise<'designer' | 'edt' | 'packagedefOnly' | undefined> {
		const items: Array<{ label: string; layout: 'designer' | 'edt' | 'packagedefOnly' }> = [
			...ProjectSetupCommands.ONE_C_FORMATS,
			...(includePackagedefOnly ? [{ label: 'Только packagedef', layout: 'packagedefOnly' as const }] : []),
		];
		const choice = await vscode.window.showQuickPick(items, {
			placeHolder: 'Какую структуру каталогов создать?',
		});
		return choice?.layout;
	}

	/**
	 * Мастер создания нового проекта 1С (из Welcome View / палитры команд).
	 */
	async createProjectFromWelcome(context?: vscode.ExtensionContext): Promise<void> {
		const layout = await this.pickOneCStructure(true);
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
		const packagedefPath = path.join(targetDir, 'packagedef');
		const alreadyExists = fs.existsSync(packagedefPath);
		if (alreadyExists) {
			const action = await vscode.window.showWarningMessage(
				'В этой папке уже есть packagedef. Перезаписать?',
				'Перезаписать',
				'Отмена',
			);
			if (action !== 'Перезаписать') {
				return;
			}
		}
		const extContext = context ?? this.context;
		const extensionPath = extContext?.extensionPath ?? this.vrunner.getExtensionPath();
		if (!extensionPath) {
			void vscode.window.showErrorMessage('Не удалось определить путь расширения для шаблона packagedef');
			return;
		}
		const templateFile = path.join(extensionPath, PROJECT_FILE_TEMPLATE);
		await writeProjectFile(targetDir, templateFile, alreadyExists);
		if (layout !== 'packagedefOnly') {
			await this.createProjectStructureInFolder(targetDir, layout);
		}
		if (extContext) {
			await extContext.globalState.update(ProjectSetupCommands.SHOW_GET_STARTED_FOR_PATH_KEY, targetDir);
		}
		await vscode.commands.executeCommand('vscode.openFolder', selected[0]);
	}

	/**
	 * Инициализирует стандартную структуру каталогов 1С в текущем проекте.
	 */
	async initializeProjectStructure(): Promise<void> {
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
		if (!workspaceRoot) {
			return;
		}
		const kind = await detectProjectKind(workspaceRoot);
		const format: 'designer' | 'edt' | 'packagedefOnly' | undefined =
			kind === 'edt'
				? 'edt'
				: kind === 'designer'
					? 'designer'
					: await this.pickOneCStructure(false);
		if (!format || format === 'packagedefOnly') {
			return;
		}
		try {
			const { createdDirs, createdReadmes } = await this.createProjectStructureInFolder(workspaceRoot, format);
			if (createdDirs === 0 && createdReadmes === 0) {
				notifyQuiet('Структура каталогов проекта уже существует');
			} else {
				notifyQuiet(`Создана структура проекта: каталогов — ${createdDirs}, файлов README.md — ${createdReadmes}`);
			}
		} catch (error) {
			void vscode.window.showErrorMessage(`Не удалось создать структуру проекта: ${(error as Error).message}`);
		}
	}
}
