/**
 * Команды 1С:EDT над проектом.
 *
 * Всё, что здесь есть, выполняет сама EDT через `1cedtcli`, поэтому команды
 * работают независимо от версии vanessa-runner. Проект берётся у активной
 * конфигурации: спрашивать его каждый раз незачем.
 *
 * @module edtCommands
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { configurationScope } from '../../shared/activeConfiguration';
import type { SourceFormat } from '../../shared/projectLayout';
import { VRunnerManager } from '../../shared/vrunnerManager';
import { logger } from '../../shared/logger';
import { showWorkspaceRequired } from '../../shared/configurationWriteTarget';
import {
	EDT_NOT_FOUND_MESSAGE,
	edtEditorTaskDefinition,
	edtProjectName,
	edtWorkspaceDir,
	ensureProjectRegistered,
	readEdtSettings,
	resolveEdt,
	runEdtCommand,
} from './edtRunner';
import { showValidationFindings } from './edtDiagnostics';
import { buildProcessCommand } from '../../utils/commandUtils';
import { createVRunnerTask, TaskOutputChain } from '../tasks/platformTask';
import { initEmptyEdtConfiguration } from '../metadata/edtMdoMutator';
import { notifyQuiet } from '../../shared/notify';
import { ensureWorkspaceTrusted } from '../../shared/workspaceTrust';

const log = logger.scope('edt');

/** Платформа нового проекта 1С:EDT и режим совместимости. */
export interface EdtPlatformChoice {
	readonly platform: '8.3.27' | '8.3.26' | '8.3.25' | '8.3.24' | '8.3.23' | '8.3.22' | '8.3.21' | '8.3.20';
	readonly compatibilityMode: string;
}

const EDT_PLATFORM_CHOICES: readonly {
	readonly platform: EdtPlatformChoice['platform'];
	readonly compatibilityMode: string;
	readonly description: string;
}[] = [
	{ platform: '8.3.27', compatibilityMode: '8.3.27', description: 'Рекомендуемая (LTS)' },
	{ platform: '8.3.26', compatibilityMode: '8.3.26', description: 'Платформа 8.3.26' },
	{ platform: '8.3.25', compatibilityMode: '8.3.25', description: 'Платформа 8.3.25' },
	{ platform: '8.3.24', compatibilityMode: '8.3.24', description: 'Платформа 8.3.24' },
	{ platform: '8.3.23', compatibilityMode: '8.3.23', description: 'Платформа 8.3.23' },
	{ platform: '8.3.22', compatibilityMode: '8.3.22', description: 'Платформа 8.3.22' },
	{ platform: '8.3.21', compatibilityMode: '8.3.21', description: 'Платформа 8.3.21' },
	{ platform: '8.3.20', compatibilityMode: '8.3.20', description: 'Платформа 8.3.20' },
];

/**
 * Нативный выбор линейки платформы для нового проекта 1С:EDT.
 */
export async function pickEdtPlatform(): Promise<EdtPlatformChoice | undefined> {
	const picked = await vscode.window.showQuickPick(
		EDT_PLATFORM_CHOICES.map((item) => ({
			label: item.platform,
			description: item.description,
			choice: { platform: item.platform, compatibilityMode: item.compatibilityMode } satisfies EdtPlatformChoice,
		})),
		{
			title: 'Версия платформы 1С:Предприятие',
			placeHolder: 'Попадёт в DT-INF/PROJECT.PMF и режим совместимости Configuration.mdo',
		}
	);
	return picked?.choice;
}

/** Проект EDT, над которым идёт работа. */
interface EdtTarget {
	/** Корень рабочей области VS Code. */
	workspaceRoot: string;
	/** Полный путь к каталогу проекта. */
	projectPath: string;
	/** Каталог проекта относительно рабочей области. */
	projectDir: string;
	/** Имя проекта: каталог, как его видит EDT. */
	projectName: string;
	/** Каталог рабочей области EDT. */
	workspaceDir: string;
	/** Формат исходников активной конфигурации. */
	format: SourceFormat;
}

/**
 * Проект активной конфигурации, если она в формате EDT.
 *
 * @param requireEdt - Требовать формат EDT: команды над проектом без него бессмысленны
 */
async function edtTarget(requireEdt = true): Promise<EdtTarget | undefined> {
	const vrunner = VRunnerManager.getInstance();
	const workspaceRoot = vrunner.getWorkspaceRoot();
	if (!workspaceRoot) {
		showWorkspaceRequired();
		return undefined;
	}

	const scope = await configurationScope(workspaceRoot);
	const configuration = scope.configuration;
	if (!configuration) {
		void vscode.window.showErrorMessage('В рабочей области нет исходников конфигурации.');
		return undefined;
	}
	if (requireEdt && configuration.format !== 'edt') {
		void vscode.window.showErrorMessage(
			'Команда работает с проектом EDT, а активная конфигурация в формате конфигуратора.'
		);
		return undefined;
	}

	return {
		workspaceRoot,
		projectPath: configuration.dir,
		projectDir: path.relative(workspaceRoot, configuration.dir) || '.',
		projectName: edtProjectName(configuration.dir),
		workspaceDir: edtWorkspaceDir(workspaceRoot, vrunner.getOutPath()),
		format: configuration.format,
	};
}

/**
 * Импортирует выгрузку конфигуратора в проект EDT вместе с расширениями.
 *
 * Расширения импортируются после конфигурации и с указанием базового проекта:
 * без него EDT примет расширение за самостоятельную конфигурацию. Проект
 * расширения принято называть по конфигурации с точкой - так же, как это
 * делает сама EDT.
 */
export async function importToEdt(): Promise<void> {
	const target = await edtTarget(false);
	if (!target) {
		return;
	}
	if (target.format === 'edt') {
		void vscode.window.showErrorMessage(
			'Команда импортирует выгрузку конфигуратора, а активная конфигурация уже в формате 1С:EDT.'
		);
		return;
	}

	const sources = target.projectPath;
	const projectName = await vscode.window.showInputBox({
		title: 'Импорт в проект EDT',
		prompt: 'Имя проекта EDT',
		value: path.basename(target.workspaceRoot),
	});
	if (!projectName) {
		return;
	}

	const output = new TaskOutputChain();
	const configurationImport = await runEdtCommand({
		command: 'import',
		args: ['--configuration-files', sources, '--project-name', projectName],
		title: `EDT: импорт в проект ${projectName}`,
		workspaceDir: target.workspaceDir,
		cwd: target.workspaceRoot,
		output,
	});
	if (configurationImport.exitCode !== 0) {
		return;
	}

	const extensions = await extensionSources(target.workspaceRoot);
	for (const extension of extensions) {
		await runEdtCommand({
			command: 'import',
			args: [
				'--configuration-files',
				extension.dir,
				'--project-name',
				`${projectName}.${extension.name}`,
				'--base-project-name',
				projectName,
			],
			title: `EDT: импорт расширения ${extension.name}`,
			workspaceDir: target.workspaceDir,
			cwd: target.workspaceRoot,
			output,
		});
	}
}

/**
 * Создаёт пустую конфигурацию в формате 1С:EDT нативно без Java и 1cedtcli.
 *
 * @param _context - Контекст расширения (сохраняется для совместимости сигнатуры)
 * @returns Каталог созданного проекта либо undefined, если создание не состоялось
 */
export async function createEdtProject(_context?: vscode.ExtensionContext): Promise<string | undefined> {
	const vrunner = VRunnerManager.getInstance();
	const workspaceRoot = vrunner.getWorkspaceRoot();
	if (!workspaceRoot) {
		showWorkspaceRequired();
		return undefined;
	}

	const rawName = await vscode.window.showInputBox({
		title: 'Новая конфигурация в формате 1С:EDT',
		prompt: 'Имя конфигурации: так же назовётся каталог проекта',
		validateInput: (value) => (value.trim().length > 0 ? undefined : 'Введите имя конфигурации'),
	});
	if (!rawName) {
		return undefined;
	}
	const projectName = rawName.trim();

	const projectDir = path.join(workspaceRoot, projectName);
	if (await exists(projectDir)) {
		void vscode.window.showErrorMessage(`Каталог уже есть: ${projectName}`);
		return undefined;
	}

	const platform = await pickEdtPlatform();
	if (!platform) {
		return undefined;
	}

	try {
		initEmptyEdtConfiguration(projectDir, {
			name: projectName,
			synonym: projectName,
			compatibilityMode: platform.compatibilityMode,
			platformVersion: platform.platform,
		});
		notifyQuiet(`Пустая конфигурация 1С:EDT создана: ${projectName}, платформа ${platform.platform}`);
		return projectDir;
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		log.error(`не удалось создать проект EDT: ${msg}`);
		void vscode.window.showErrorMessage(`Не удалось создать конфигурацию EDT: ${msg}`);
		return undefined;
	}
}

/** Есть ли такой каталог или файл. */
async function exists(target: string): Promise<boolean> {
	try {
		await fs.access(target);
		return true;
	} catch {
		return false;
	}
}

/**
 * Каталоги расширений активной конфигурации с их именами из метаданных.
 */
async function extensionSources(workspaceRoot: string): Promise<{ name: string; dir: string }[]> {
	const scope = await configurationScope(workspaceRoot);
	// Импортируется выгрузка: проект расширения EDT ею не является
	return scope.extensions.filter((extension) => extension.format === 'designer').map((extension) => ({
		name: extension.name || path.basename(extension.dir),
		dir: extension.dir,
	}));
}

/**
 * Выгружает проект EDT в формат конфигуратора.
 */
export async function exportFromEdt(): Promise<void> {
	const target = await edtTarget();
	if (!target) {
		return;
	}

	const vrunner = VRunnerManager.getInstance();
	const defaultOut = path.join(target.workspaceRoot, vrunner.getOutPath(), 'cf-designer');
	const out = await vscode.window.showInputBox({
		title: 'Выгрузка проекта EDT',
		prompt: 'Каталог для выгрузки в формате конфигуратора',
		value: defaultOut,
	});
	if (!out) {
		return;
	}

	const output = new TaskOutputChain();
	if ((await ensureProjectRegistered(target.projectPath, target.workspaceDir, target.workspaceRoot, output)).exitCode !== 0) {
		return;
	}

	await runEdtCommand({
		command: 'export',
		args: ['--project-name', target.projectName, '--configuration-files', out],
		title: `EDT: выгрузка ${target.projectName}`,
		workspaceDir: target.workspaceDir,
		cwd: target.workspaceRoot,
		output,
	});
}

/**
 * Проверяет проект средствами EDT.
 *
 * Результат пишется в TSV: файл открывается по завершении, чтобы ошибки было
 * видно сразу.
 */
export async function validateEdtProject(projectDir?: unknown): Promise<void> {
	const base = await edtTarget();
	if (!base) {
		return;
	}
	const target = typeof projectDir === 'string' ? projectTarget(base, projectDir) : base;

	const vrunner = VRunnerManager.getInstance();
	const report = path.join(target.workspaceRoot, vrunner.getOutPath(), 'edt-validate.tsv');

	// Расширение проверяется вместе с расширяемой конфигурацией: без неё EDT его не разберёт
	const output = new TaskOutputChain();
	if (target.projectPath !== base.projectPath
		&& (await ensureProjectRegistered(base.projectPath, base.workspaceDir, base.workspaceRoot, output)).exitCode !== 0) {
		return;
	}
	if ((await ensureProjectRegistered(target.projectPath, target.workspaceDir, target.workspaceRoot, output)).exitCode !== 0) {
		return;
	}

	// Старый отчёт убираем: иначе после неудачной проверки в Problems осталась
	// бы прошлая картина, неотличимая от свежей
	await fs.rm(report, { force: true });

	await runEdtCommand({
		command: 'validate',
		args: ['--file', report, '--project-name-list', target.projectName],
		title: `EDT: проверка ${target.projectName}`,
		workspaceDir: target.workspaceDir,
		cwd: target.workspaceRoot,
		output,
	});

	// Замечания показываем в Problems: отчёт из проверки приходит таблицей
	await showValidationFindings(report, target.projectPath);
}

/** Тот же проект рабочей области, но другой каталог: расширение или соседняя конфигурация. */
function projectTarget(base: EdtTarget, projectPath: string): EdtTarget {
	return {
		...base,
		projectPath,
		projectDir: path.relative(base.workspaceRoot, projectPath) || '.',
		projectName: edtProjectName(projectPath),
	};
}

/**
 * Форматирует модули проекта по правилам EDT.
 */
export async function formatEdtModules(): Promise<void> {
	const target = await edtTarget();
	if (!target) {
		return;
	}

	if ((await ensureProjectRegistered(target.projectPath, target.workspaceDir, target.workspaceRoot)).exitCode !== 0) {
		return;
	}

	await runEdtCommand({
		command: 'format-modules',
		args: ['--project-name', target.projectName],
		title: `EDT: форматирование модулей ${target.projectName}`,
		workspaceDir: target.workspaceDir,
		cwd: target.workspaceRoot,
	});
}

/**
 * Сортирует объекты конфигурации по настройкам автоматической сортировки.
 */
export async function sortEdtProject(): Promise<void> {
	const target = await edtTarget();
	if (!target) {
		return;
	}

	if ((await ensureProjectRegistered(target.projectPath, target.workspaceDir, target.workspaceRoot)).exitCode !== 0) {
		return;
	}

	await runEdtCommand({
		command: 'sort-project',
		args: ['--project-name-list', target.projectName],
		title: `EDT: сортировка объектов ${target.projectName}`,
		workspaceDir: target.workspaceDir,
		cwd: target.workspaceRoot,
	});
}

/**
 * Показывает сведения о проекте: версия платформы, состав, зависимости.
 */
export async function showEdtProjectInfo(): Promise<void> {
	const target = await edtTarget();
	if (!target) {
		return;
	}

	if ((await ensureProjectRegistered(target.projectPath, target.workspaceDir, target.workspaceRoot)).exitCode !== 0) {
		return;
	}

	await runEdtCommand({
		command: 'project-info',
		args: [target.projectName],
		title: `EDT: сведения о проекте ${target.projectName}`,
		workspaceDir: target.workspaceDir,
		cwd: target.workspaceRoot,
	});
}

/**
 * Открывает рабочую область проекта в графической 1С:EDT.
 */
export async function openInEdt(): Promise<void> {
	if (!ensureWorkspaceTrusted('запуск 1С:EDT')) {
		return;
	}

	const target = await edtTarget(false);
	if (!target) {
		return;
	}

	const installation = resolveEdt(readEdtSettings());
	if (!installation) {
		void vscode.window.showErrorMessage(EDT_NOT_FOUND_MESSAGE);
		return;
	}
	if (!installation.gui) {
		void vscode.window.showErrorMessage(
			'Графический клиент 1С:EDT не найден рядом с 1cedtcli: проверьте настройку каталога установки.'
		);
		return;
	}

	// Задача живёт, пока открыта сама EDT: закрытие редактора завершает и её
	const task = createVRunnerTask({
		name: `EDT ${installation.version}`,
		command: buildProcessCommand(installation.gui, ['-data', target.workspaceDir]),
		cwd: target.workspaceRoot,
		definition: edtEditorTaskDefinition(target.workspaceDir),
	});
	await vscode.tasks.executeTask(task);
	log.info(`Открываю EDT ${installation.version}: ${target.workspaceDir}`);
}
