/**
 * Команды, диагностика отчёта `validate` и регистрация фичи 1С:EDT (`0 *Sync(`, `0` инъекции в терминал).
 *
 * Объединяет бывшие `edtCommands.ts`, `edtDiagnostics.ts` и `registerEdtFeature.ts`.
 *
 * @module edt/edtFeatureCommands
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { inCurrentProject } from '../../commands/commandExecutor';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { buildProcessCommand } from '../../shared/runtime/shellCommandBuilder';
import { logger, notifyQuiet } from '../../shared/runtime/structuredLogger';
import { configurationScope, type SourceFormat } from '../../shared/workspace/layoutScanner';
import { objectFile, typeDirectory } from '../../shared/workspace/metadataPaths';
import { ensureWorkspaceTrusted, showWorkspaceRequired } from '../../shared/workspace/projectContextAdapter';
import { resolveBslPathFromMetadata } from '../diagnostics/syntaxCheckEngine';
import { initEmptyEdtConfiguration } from '../metadata/edtMdoMutator';
import { createPlatformTask, TaskOutputChain } from '../tasks/platformTask';
import {
	EDT_NOT_FOUND_MESSAGE,
	edtEditorTaskDefinition,
	edtProjectName,
	edtWorkspaceDir,
	ensureProjectRegistered,
	readEdtSettings,
	resolveEdtAsync,
	runEdtCommand,
} from './edtCliEngine';
import { parseEdtValidationReport, type EdtValidationFinding } from './edtValidationParser';

const log = logger.scope('edt');

// ---------------------------------------------------------------------------
// EDT Validation Diagnostics (Problems panel)
// ---------------------------------------------------------------------------

let collection: vscode.DiagnosticCollection | undefined;

function diagnostics(): vscode.DiagnosticCollection {
	if (!collection) {
		collection = vscode.languages.createDiagnosticCollection('1c-edt-validate');
	}
	return collection;
}

/** Освобождает коллекцию замечаний проверки 1С:EDT при выключении расширения. */
export function disposeEdtDiagnostics(): void {
	collection?.dispose();
	collection = undefined;
}

function severityOf(finding: EdtValidationFinding): vscode.DiagnosticSeverity {
	switch (finding.severity) {
		case 'error':
			return vscode.DiagnosticSeverity.Error;
		case 'info':
			return vscode.DiagnosticSeverity.Information;
		default:
			return vscode.DiagnosticSeverity.Warning;
	}
}

async function findingFile(finding: EdtValidationFinding, sourceRoot: string): Promise<string | undefined> {
	if (!finding.metadataPath) {
		return undefined;
	}

	const candidates: string[] = [];
	const module = resolveBslPathFromMetadata(finding.metadataPath, 'edt');
	if (module) {
		candidates.push(path.join(sourceRoot, module));
	}
	const segments = finding.metadataPath.split('.');
	if (segments.length >= 2 && typeDirectory(segments[0])) {
		const description = objectFile('edt', segments[0], segments[1]);
		if (description) {
			candidates.push(path.join(sourceRoot, description));
		}
	}

	for (const candidate of candidates) {
		try {
			await fs.access(candidate);
			return candidate;
		} catch {
			continue;
		}
	}
	return undefined;
}

function messageOf(finding: EdtValidationFinding): string {
	const where = finding.position ? `${finding.position}: ` : '';
	return `${where}${finding.message}`;
}

/**
 * Показывает замечания проверки 1С:EDT в панели Problems.
 *
 * @param reportPath - Файл отчёта проверки (`1cedtcli -command validate --file`)
 * @param projectPath - Каталог проверенного проекта
 */
export async function showValidationFindings(reportPath: string, projectPath: string): Promise<void> {
	let content: string;
	try {
		content = await fs.readFile(reportPath, 'utf-8');
	} catch {
		log.info('Отчёт проверки EDT не найден');
		return;
	}

	const findings = parseEdtValidationReport(content);
	const collected = diagnostics();
	collected.clear();

	if (findings.length === 0) {
		notifyQuiet('Проверка EDT: замечаний нет');
		return;
	}

	const sourceRoot = path.join(projectPath, 'src');
	const byFile = new Map<string, vscode.Diagnostic[]>();
	const withoutFile: EdtValidationFinding[] = [];

	for (const finding of findings) {
		const file = await findingFile(finding, sourceRoot);
		if (!file) {
			withoutFile.push(finding);
			continue;
		}

		const line = Math.max((finding.line ?? 1) - 1, 0);
		const diagnostic = new vscode.Diagnostic(
			new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER),
			messageOf(finding),
			severityOf(finding)
		);
		diagnostic.source = '1С:EDT';
		diagnostic.code = finding.check;
		byFile.set(file, [...(byFile.get(file) ?? []), diagnostic]);
	}

	for (const [file, items] of byFile) {
		collected.set(vscode.Uri.file(file), items);
	}

	if (withoutFile.length > 0) {
		collected.set(
			vscode.Uri.file(projectPath),
			withoutFile.map((finding) => {
				const diagnostic = new vscode.Diagnostic(
					new vscode.Range(0, 0, 0, 0),
					finding.metadataPath ? `${finding.metadataPath}: ${messageOf(finding)}` : messageOf(finding),
					severityOf(finding)
				);
				diagnostic.source = '1С:EDT';
				diagnostic.code = finding.check;
				return diagnostic;
			})
		);
	}

	const errors = findings.filter((finding) => finding.severity === 'error').length;
	notifyQuiet(
		errors > 0
			? `Проверка EDT: замечаний ${findings.length}, из них ошибок ${errors}`
			: `Проверка EDT: замечаний ${findings.length}`
	);
}

// ---------------------------------------------------------------------------
// EDT Project Commands
// ---------------------------------------------------------------------------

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

interface EdtTarget {
	workspaceRoot: string;
	projectPath: string;
	projectDir: string;
	projectName: string;
	workspaceDir: string;
	format: SourceFormat;
}

async function edtTarget(requireEdt = true): Promise<EdtTarget | undefined> {
	const runtime = ProjectRuntimeContext.getInstance();
	const workspaceRoot = runtime.getWorkspaceRoot();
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
		projectName: await edtProjectName(configuration.dir),
		workspaceDir: edtWorkspaceDir(workspaceRoot, runtime.getOutPath()),
		format: configuration.format,
	};
}

async function exists(target: string): Promise<boolean> {
	try {
		await fs.access(target);
		return true;
	} catch {
		return false;
	}
}

async function extensionSources(workspaceRoot: string): Promise<{ name: string; dir: string }[]> {
	const scope = await configurationScope(workspaceRoot);
	return scope.extensions
		.filter((extension) => extension.format === 'designer')
		.map((extension) => ({
			name: extension.name || path.basename(extension.dir),
			dir: extension.dir,
		}));
}

async function projectTarget(base: EdtTarget, projectPath: string): Promise<EdtTarget> {
	return {
		...base,
		projectPath,
		projectDir: path.relative(base.workspaceRoot, projectPath) || '.',
		projectName: await edtProjectName(projectPath),
	};
}

/**
 * Импортирует выгрузку конфигуратора в проект EDT вместе с расширениями.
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
 * Создаёт пустую конфигурацию в формате 1С:EDT нативно без Java и `1cedtcli`.
 */
export async function createEdtProject(_context?: vscode.ExtensionContext): Promise<string | undefined> {
	const runtime = ProjectRuntimeContext.getInstance();
	const workspaceRoot = runtime.getWorkspaceRoot();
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

/**
 * Выгружает проект EDT в формат конфигуратора.
 */
export async function exportFromEdt(): Promise<void> {
	const target = await edtTarget();
	if (!target) {
		return;
	}

	const runtime = ProjectRuntimeContext.getInstance();
	const defaultOut = path.join(target.workspaceRoot, runtime.getOutPath(), 'cf-designer');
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
 */
export async function validateEdtProject(projectDir?: unknown): Promise<void> {
	const base = await edtTarget();
	if (!base) {
		return;
	}
	const target = typeof projectDir === 'string' ? await projectTarget(base, projectDir) : base;

	const runtime = ProjectRuntimeContext.getInstance();
	const report = path.join(target.workspaceRoot, runtime.getOutPath(), 'edt-validate.tsv');

	const output = new TaskOutputChain();
	if (
		target.projectPath !== base.projectPath &&
		(await ensureProjectRegistered(base.projectPath, base.workspaceDir, base.workspaceRoot, output)).exitCode !== 0
	) {
		return;
	}
	if ((await ensureProjectRegistered(target.projectPath, target.workspaceDir, target.workspaceRoot, output)).exitCode !== 0) {
		return;
	}

	await fs.rm(report, { force: true });

	await runEdtCommand({
		command: 'validate',
		args: ['--file', report, '--project-name-list', target.projectName],
		title: `EDT: проверка ${target.projectName}`,
		workspaceDir: target.workspaceDir,
		cwd: target.workspaceRoot,
		output,
	});

	await showValidationFindings(report, target.projectPath);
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

	const installation = await resolveEdtAsync(readEdtSettings());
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

	const task = createPlatformTask({
		name: `EDT ${installation.version}`,
		command: buildProcessCommand(installation.gui, ['-data', target.workspaceDir]),
		cwd: target.workspaceRoot,
		definition: edtEditorTaskDefinition(target.workspaceDir),
	});
	await vscode.tasks.executeTask(task);
	log.info(`Открываю EDT ${installation.version}: ${target.workspaceDir}`);
}

/**
 * Регистрирует команды 1С:EDT и освобождение коллекции диагностик.
 */
export function registerEdtFeature(): vscode.Disposable[] {
	return [
		new vscode.Disposable(disposeEdtDiagnostics),
		vscode.commands.registerCommand('1c-agy-tools.edt.import', inCurrentProject(importToEdt)),
		vscode.commands.registerCommand('1c-agy-tools.edt.export', inCurrentProject(exportFromEdt)),
		vscode.commands.registerCommand('1c-agy-tools.edt.validate', inCurrentProject(validateEdtProject)),
		vscode.commands.registerCommand('1c-agy-tools.edt.formatModules', inCurrentProject(formatEdtModules)),
		vscode.commands.registerCommand('1c-agy-tools.edt.sortProject', inCurrentProject(sortEdtProject)),
		vscode.commands.registerCommand('1c-agy-tools.edt.projectInfo', inCurrentProject(showEdtProjectInfo)),
		vscode.commands.registerCommand('1c-agy-tools.run.edt', inCurrentProject(openInEdt)),
	];
}
