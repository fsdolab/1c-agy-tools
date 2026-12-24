/**
 * Хост профиля запуска (`.agt/infobase-links.json`), окружения (`.env*`),
 * статус-баров и плашки «Профиль запуска» (`0 *Sync(` вызовов, `0` инъекции в терминал):
 * - команды `1c-agy-tools.env.*` (`status`, `statusBarRefresh`, `selectEnvironment`,
 *   `createEnvironment`, `openEnvironment`);
 * - асинхронный кэш `devIbLabelCache` для статус-бара профиля/ИБ с обновлением на
 *   холодном промахе;
 * - `LaunchProfileViewProvider` с `await edtProjectName(...)` и `await resolveEdtAsync(...)`;
 * - условия видимости строк состояния (`showsServerStatus`, `showsProjectStatus`,
 *   `serverStatusVisible`, `projectStatusVisible`).
 *
 * @module launch/launchEnvironmentHost
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { inCurrentProject } from '../../commands/commandExecutor';
import { isExecutionOptions } from '../../shared/pipelineCommandCatalog';
import { readPipelines } from '../../shared/pipelines/pipelineEngine';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import {
	BASE_DOTENV_FILE,
	NO_ENVIRONMENT_FILE_LABEL,
	environmentLabel,
	isEnvironmentId,
	newEnvironmentText,
	ownEnvironmentFiles,
	parseDotEnv,
} from '../../shared/runtime/envConfigStore';
import { resolveODataEndpoint } from '../../shared/runtime/conventions';
import type { StructuredCommandResult } from '../../shared/runtime/executionContracts';
import type { EdtInstallation } from '../../shared/runtime/edtInstallLocator';
import { watchGitHead } from '../../shared/runtime/gitRefWatcher';
import { logger, notifyQuiet } from '../../shared/runtime/structuredLogger';
import {
	currentProject,
	currentRoot,
	onDidChangeCurrentProject,
	onDidChangeProjects,
	outsideProject,
	projectByRoot,
	projectOf,
	runWithProject,
} from '../../shared/workspace/activeProjectState';
import { configurationScope, detectProjectKind, type ProjectKind } from '../../shared/workspace/layoutScanner';
import { showWorkspaceRequired } from '../../shared/workspace/projectContextAdapter';
import { edtProjectName, readEdtSettings, resolveEdtAsync } from '../edt/edtCliEngine';
import {
	projectEnvironmentVariables,
	showsProjectStatus,
	showsServerStatus,
	type ActiveFilePlace,
} from './ibsrvCore';

export { projectEnvironmentVariables, showsProjectStatus, showsServerStatus };
export type { ActiveFilePlace };

const log = logger.scope('launch');

/** Проект с видом, известным или ещё нет. */
interface KindOf {
	kind?: ProjectKind;
}

/** Изменяемая ссылка на признак проекта 1С. */
interface ProjectRef {
	current: boolean;
}

/** Результат неинтерактивного выбора окружения: агенту нужен текст, а не «Выполнено.». */
interface SelectEnvironmentResult extends StructuredCommandResult {
	/** Выбранное окружение; нет — по умолчанию, только общие файлы. */
	environmentId?: string;
	/** Доступные окружения, если запрошенного нет. */
	available?: string[];
}

// ---------------------------------------------------------------------------
// Async FS helpers (0 sync_fs)
// ---------------------------------------------------------------------------

async function fileExists(fullPath: string): Promise<boolean> {
	try {
		await fs.access(fullPath);
		return true;
	} catch {
		return false;
	}
}

async function existingFiles(root: string, candidates: readonly string[]): Promise<string[]> {
	const results = await Promise.all(
		candidates.map(async (file) => ((await fileExists(path.join(root, file))) ? file : undefined))
	);
	return results.filter((file): file is string => file !== undefined);
}

async function firstExistingFile(root: string, candidates: readonly string[]): Promise<string | undefined> {
	for (const file of candidates) {
		if (await fileExists(path.join(root, file))) {
			return file;
		}
	}
	return undefined;
}

// ---------------------------------------------------------------------------
// Status Scope
// ---------------------------------------------------------------------------

/** Где лежит файл открытого редактора. */
function activeFilePlace(): ActiveFilePlace {
	const uri = vscode.window.activeTextEditor?.document.uri;
	if (uri?.scheme !== 'file') {
		return 'none';
	}
	const root = projectOf(uri);
	const project: KindOf | undefined = root === undefined ? undefined : projectByRoot(root);
	return project ?? 'outside';
}

/**
 * Показывать ли автономный сервер выбранного проекта при открытом сейчас файле.
 */
export function serverStatusVisible(runtime: ProjectRuntimeContext): boolean {
	return outsideProject(() => {
		const project = currentProject();
		const launchReady = project !== undefined && project.kind === undefined && runtime.ensureLaunchReady();
		return showsServerStatus(project, launchReady, activeFilePlace());
	});
}

/**
 * Показывать ли профиль и окружение выбранного проекта при открытом сейчас файле.
 */
export function projectStatusVisible(): boolean {
	return outsideProject(() => showsProjectStatus(currentProject(), activeFilePlace()));
}

// ---------------------------------------------------------------------------
// Env & Profile Status Bars (async devIbLabelCache)
// ---------------------------------------------------------------------------

const devIbLabelCache = new Map<string, string | undefined>();
const devIbLabelPendingGen = new Map<string, number>();
const devIbLabelGeneration = new Map<string, number>();

let profileStatusItem: vscode.StatusBarItem | undefined;
let environmentStatusItem: vscode.StatusBarItem | undefined;

async function readDevIbStatusLabelAsync(workspaceRoot: string): Promise<string | undefined> {
	const envPath = path.join(workspaceRoot, BASE_DOTENV_FILE);
	try {
		const raw = await fs.readFile(envPath, 'utf8');
		const map = parseDotEnv(raw, (n) => process.env[n]);
		const conn = (map.get('DEV_IB_CONNECTION') ?? map.get('IB_CONNECTION') ?? map.get('ONEC_IB_CONNECTION') ?? '').trim();
		if (!conn) {
			return undefined;
		}
		const refMatch = /Ref\s*=\s*"?([^";]+)"?/i.exec(conn);
		return refMatch?.[1]?.trim() || conn;
	} catch {
		return undefined;
	}
}

function invalidateDevIbLabelCache(workspaceRoot?: string): void {
	if (!workspaceRoot) {
		return;
	}
	devIbLabelCache.delete(workspaceRoot);
	devIbLabelGeneration.set(workspaceRoot, (devIbLabelGeneration.get(workspaceRoot) ?? 0) + 1);
}

function scheduleDevIbLabelLoad(workspaceRoot: string, onComplete: () => void): void {
	const gen = devIbLabelGeneration.get(workspaceRoot) ?? 0;
	if (devIbLabelPendingGen.get(workspaceRoot) === gen) {
		return;
	}
	devIbLabelPendingGen.set(workspaceRoot, gen);
	void readDevIbStatusLabelAsync(workspaceRoot)
		.then((label) => {
			if ((devIbLabelGeneration.get(workspaceRoot) ?? 0) === gen) {
				devIbLabelCache.set(workspaceRoot, label);
			}
		})
		.finally(() => {
			if (devIbLabelPendingGen.get(workspaceRoot) === gen) {
				devIbLabelPendingGen.delete(workspaceRoot);
			}
			onComplete();
		});
}

/**
 * Создаёт (однократно) элемент статусной строки для профиля / ИБ проекта.
 */
export function ensureEnvProfileStatusBar(): vscode.StatusBarItem {
	if (!profileStatusItem) {
		// Левее окружения, автономного сервера (priority 1) и «Проектов 1С» (priority 0)
		profileStatusItem = vscode.window.createStatusBarItem(
			'1c-agy-tools.env.profile',
			vscode.StatusBarAlignment.Left,
			2
		);
		profileStatusItem.name = '1С: Профиль и ИБ';
		profileStatusItem.command = '1c-agy-tools.env.openProfileEditor';
	}
	return profileStatusItem;
}

/**
 * Обновляет содержимое статусной строки по привязке ИБ и кэшированному `.env`.
 * При холодном промахе кэша планирует асинхронную загрузку и перерисовывает статус-бар по завершении.
 */
export function refreshEnvProfileStatusBar(visible: boolean): void {
	const item = ensureEnvProfileStatusBar();
	const runtime = ProjectRuntimeContext.getInstance();
	const root = runtime.getWorkspaceRoot();

	if (!visible || !root) {
		item.hide();
		return;
	}

	if (!devIbLabelCache.has(root)) {
		scheduleDevIbLabelLoad(root, () => {
			refreshEnvProfileStatusBar(projectStatusVisible());
		});
	}

	const summary = runtime.launchSummary();
	const problem = runtime.launchProblem();
	const ibLabel = summary.infobaseName ?? devIbLabelCache.get(root) ?? summary.connect;

	item.text = ibLabel ? `$(database) ${ibLabel}` : '$(database) Настроить ИБ';
	item.backgroundColor = problem ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
	item.tooltip = new vscode.MarkdownString(
		[
			ibLabel ? `**1С: База разработки:** ${ibLabel}` : '**1С: Профиль и ИБ проекта**',
			summary.connect ? `Подключение: \`${summary.connect}\`` : '',
			summary.platformVersion ? `Платформа: \`${summary.platformVersion}\`` : '',
			problem ? `⚠ ${problem}` : 'Нажмите, чтобы открыть редактор `.agt/infobase-links.json` и `.env`.',
		].filter(Boolean).join('\n\n')
	);
	item.show();
}

/**
 * Освобождает элемент статусной строки профиля / ИБ и очищает кэш `.env`.
 */
export function disposeEnvProfileStatusBar(): void {
	profileStatusItem?.dispose();
	profileStatusItem = undefined;
	devIbLabelCache.clear();
	devIbLabelPendingGen.clear();
	devIbLabelGeneration.clear();
}

/**
 * Создаёт (однократно) элемент статусной строки для окружения запуска.
 */
export function ensureEnvironmentStatusBar(): vscode.StatusBarItem {
	if (!environmentStatusItem) {
		// Правее профиля запуска (priority 2), левее автономного сервера (priority 1)
		environmentStatusItem = vscode.window.createStatusBarItem(
			'1c-agy-tools.env.environment',
			vscode.StatusBarAlignment.Left,
			1.5
		);
		environmentStatusItem.name = '1С: Окружение';
		environmentStatusItem.command = '1c-agy-tools.env.selectEnvironment';
	}
	return environmentStatusItem;
}

/**
 * Обновляет содержимое статусной строки по выбранному окружению.
 */
export function refreshEnvironmentStatusBar(visible: boolean): void {
	const item = ensureEnvironmentStatusBar();
	const runtime = ProjectRuntimeContext.getInstance();

	if (!visible || !runtime.getWorkspaceRoot()) {
		item.hide();
		return;
	}

	const environment = runtime.activeEnvironment();
	const problem = runtime.environmentProblem();
	const label = environmentLabel(environment.id, environment.files);
	const names = Object.keys(environment.variables);
	item.text = `$(variable-group) ${label}`;
	item.backgroundColor = problem ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
	item.tooltip = new vscode.MarkdownString(
		[
			`**1С: Окружение:** ${label}`,
			environment.files.length > 0 ? `Файлы: ${environment.files.join(', ')}` : '',
			names.length > 0 ? `Переменные: ${names.map((name) => `\`${name}\``).join(', ')}` : '',
			problem ? `⚠ ${problem}` : '',
		].filter(Boolean).join('\n\n')
	);
	item.show();
}

/**
 * Освобождает элемент статусной строки окружения.
 */
export function disposeEnvironmentStatusBar(): void {
	environmentStatusItem?.dispose();
	environmentStatusItem = undefined;
}

// ---------------------------------------------------------------------------
// Environment Commands (0 sync_fs)
// ---------------------------------------------------------------------------

async function ensureEnvironmentFile(root: string, fileName: string): Promise<boolean> {
	const fullPath = path.join(root, fileName);
	if (await fileExists(fullPath)) {
		return false;
	}
	await fs.writeFile(fullPath, newEnvironmentText(await projectEnvironmentVariables(root)), 'utf8');
	log.info(`Создан файл окружения: ${fileName}`);
	return true;
}

async function openEnvironmentFile(runtime: ProjectRuntimeContext): Promise<void> {
	const root = runtime.getWorkspaceRoot();
	if (!root) {
		showWorkspaceRequired();
		return;
	}
	const own = ownEnvironmentFiles(runtime.getActiveEnvironmentId());
	const existing = await firstExistingFile(root, own);
	if (existing === undefined) {
		await ensureEnvironmentFile(root, own[0]);
		notifyQuiet(`Создан ${own[0]}`);
		return;
	}
	await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, existing)));
}

async function createEnvironment(runtime: ProjectRuntimeContext, refresh: () => void): Promise<void> {
	const root = runtime.getWorkspaceRoot();
	if (!root) {
		showWorkspaceRequired();
		return;
	}
	const input = await vscode.window.showInputBox({
		title: 'Новое окружение',
		prompt: `Имя окружения → файл ${BASE_DOTENV_FILE}.<имя> (например dev, ci)`,
		placeHolder: 'dev',
		ignoreFocusOut: true,
		validateInput: (value) => {
			const trimmed = value.trim();
			if (!trimmed) {
				return 'Укажите имя окружения';
			}
			if (!/^[A-Za-z0-9_.-]+$/.test(trimmed)) {
				return 'Допустимы латиница, цифры, точка, дефис и подчёркивание';
			}
			return isEnvironmentId(trimmed) ? undefined : 'Это имя служебного файла, выберите другое';
		},
	});
	if (input === undefined) {
		return;
	}
	const id = input.trim();
	const fileName = `${BASE_DOTENV_FILE}.${id}`;
	const created = await ensureEnvironmentFile(root, fileName);
	await runtime.setActiveEnvironmentId(id);
	invalidateDevIbLabelCache(root);
	refresh();
	notifyQuiet(created ? `Окружение «${id}» создано и выбрано` : `Окружение «${id}» выбрано`);
}

async function selectEnvironmentById(
	runtime: ProjectRuntimeContext,
	refresh: () => void,
	requested: string
): Promise<SelectEnvironmentResult> {
	const query = requested.trim().toLowerCase();
	if (query === '') {
		await runtime.setActiveEnvironmentId(undefined);
		invalidateDevIbLabelCache(runtime.getWorkspaceRoot());
		refresh();
		const { files } = runtime.activeEnvironment();
		const stdout = files.length > 0
			? `Выбрано окружение по умолчанию (${files.join(', ')}).`
			: `Выбрано окружение по умолчанию: ${NO_ENVIRONMENT_FILE_LABEL.toLowerCase()}.`;
		return { success: true, exitCode: 0, stdout, stderr: '' };
	}
	const environments = runtime.discoverEnvironments();
	const environment = environments.find((candidate) =>
		candidate.id.toLowerCase() === query || `${BASE_DOTENV_FILE}.${candidate.id}`.toLowerCase() === query
	);
	if (!environment) {
		const available = environments.map((candidate) => candidate.id);
		const error = `Окружение «${requested}» не найдено. Доступные окружения: ${available.join(', ') || 'нет ни одного'}.`;
		return { success: false, exitCode: 1, stdout: '', stderr: error, available };
	}
	await runtime.setActiveEnvironmentId(environment.id);
	invalidateDevIbLabelCache(runtime.getWorkspaceRoot());
	refresh();
	return {
		success: true,
		exitCode: 0,
		stdout: `Выбрано окружение «${environment.id}» (${environment.files.join(', ')}).`,
		stderr: '',
		environmentId: environment.id,
	};
}

async function selectEnvironment(runtime: ProjectRuntimeContext, refresh: () => void): Promise<void> {
	interface EnvironmentItem extends vscode.QuickPickItem {
		action: 'select' | 'open' | 'create';
		environmentId?: string;
	}

	const root = runtime.getWorkspaceRoot();
	if (!root) {
		showWorkspaceRequired();
		return;
	}
	const activeId = runtime.getActiveEnvironmentId();
	const mark = (selected: boolean) => (selected ? '$(check)' : '$(blank)');
	const baseFiles = await existingFiles(root, ownEnvironmentFiles());
	const own = ownEnvironmentFiles(activeId);
	const openFile = (await firstExistingFile(root, own)) ?? own[0];

	const items: EnvironmentItem[] = [
		{
			label: `${mark(activeId === undefined)} ${environmentLabel(undefined, baseFiles)}`,
			description: baseFiles.join(', '),
			action: 'select',
		},
		...runtime.discoverEnvironments().map((environment): EnvironmentItem => ({
			label: `${mark(environment.id === activeId)} ${environment.id}`,
			description: environment.files.join(', '),
			action: 'select',
			environmentId: environment.id,
		})),
		{ label: 'Действия', kind: vscode.QuickPickItemKind.Separator, action: 'open' },
		{ label: `$(go-to-file) Открыть ${openFile}`, action: 'open' },
		{ label: '$(add) Создать окружение…', action: 'create' },
	];

	const picked = await vscode.window.showQuickPick(items, {
		title: '1С: Окружение',
		placeHolder: 'Выберите окружение',
		ignoreFocusOut: true,
	});
	if (!picked) {
		return;
	}
	switch (picked.action) {
		case 'select':
			await runtime.setActiveEnvironmentId(picked.environmentId);
			invalidateDevIbLabelCache(root);
			refresh();
			return;
		case 'open':
			await openEnvironmentFile(runtime);
			return;
		case 'create':
			await createEnvironment(runtime, refresh);
			return;
		default: {
			const unknown: never = picked.action;
			throw new Error(`Неизвестное действие меню окружения: ${String(unknown)}`);
		}
	}
}

// ---------------------------------------------------------------------------
// LaunchProfileViewProvider
// ---------------------------------------------------------------------------

function profileTreeItem(
	label: string,
	icon: string,
	tooltip: string,
	command?: vscode.Command
): vscode.TreeItem {
	const treeItem = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
	treeItem.iconPath = new vscode.ThemeIcon(icon);
	treeItem.tooltip = tooltip;
	treeItem.command = command;
	return treeItem;
}

/**
 * TreeDataProvider плашки «Профиль запуска» в панели «1С: Инструменты».
 */
export class LaunchProfileViewProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
	private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
	public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
	private readonly disposables: vscode.Disposable[] = [];
	/** Проект активной конфигурации, если она в формате 1С:EDT. */
	private edtProject: string | undefined;
	/** Разрешённая установка EDT для текущего проекта (кэшируется асинхронно). */
	private edtInstallation: EdtInstallation | undefined;
	/** Наблюдатель за файлами профиля и `.env` текущего проекта. */
	private projectWatcher: vscode.Disposable | undefined;

	constructor(private readonly runtime: ProjectRuntimeContext) {
		this.disposables.push(
			this.runtime.onDidChangeActiveEnvironment(() => this.refresh()),
			this.runtime.onDidChangeRuntimeState(() => {
				this.refresh();
				void this.refreshEdtProject();
			}),
			onDidChangeProjects(() => this.refresh()),
			onDidChangeCurrentProject((change) => {
				this.watchProject(change.current);
				this.refresh();
				void this.refreshEdtProject();
			}),
			new vscode.Disposable(() => this.projectWatcher?.dispose())
		);
		void this.refreshEdtProject();
		this.watchProject(this.runtime.getWorkspaceRoot());
	}

	private watchProject(root: string | undefined): void {
		this.projectWatcher?.dispose();
		this.projectWatcher = undefined;
		if (root === undefined) {
			return;
		}
		const refresh = (): void => {
			this.refresh();
		};
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(root, '{.agt/infobase-links.json,.env,.env.*}')
		);
		this.projectWatcher = vscode.Disposable.from(
			watcher,
			watchGitHead(root, refresh),
			watcher.onDidCreate(refresh),
			watcher.onDidChange(refresh),
			watcher.onDidDelete(refresh)
		);
	}

	private async refreshEdtProject(): Promise<void> {
		const workspaceRoot = this.runtime.getWorkspaceRoot();
		let project: string | undefined;
		let installation: EdtInstallation | undefined;
		if (workspaceRoot) {
			const scope = await configurationScope(workspaceRoot);
			if (scope.configuration?.format === 'edt') {
				project = await edtProjectName(scope.configuration.dir);
				installation = await resolveEdtAsync(readEdtSettings(workspaceRoot));
			}
		}
		if (project !== this.edtProject || installation?.version !== this.edtInstallation?.version) {
			this.edtProject = project;
			this.edtInstallation = installation;
			this.refresh();
		}
	}

	public refresh(): void {
		this._onDidChangeTreeData.fire();
	}

	public dispose(): void {
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
	}

	private edtItem(project: string): vscode.TreeItem {
		const installation = this.edtInstallation;
		return profileTreeItem(
			`1С:EDT: ${installation?.version ?? 'не найдена'}`,
			installation ? 'verified' : 'warning',
			installation
				? `Проект ${project} идёт через 1cedtcli.`
				: `Проект ${project} в формате 1С:EDT, а 1cedtcli не найдена: команды над исходниками не выполнятся.`,
			{ command: '1c-agy-tools.edt.projectInfo', title: 'Сведения о проекте' }
		);
	}

	getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
		return element;
	}

	private environmentItem(): vscode.TreeItem {
		const { id, files, variables } = this.runtime.activeEnvironment();
		const problem = this.runtime.environmentProblem();
		const names = Object.keys(variables);
		return profileTreeItem(
			`Окружение: ${environmentLabel(id, files)}`,
			problem ? 'warning' : 'variable-group',
			problem ?? (files.length > 0
				? `${files.join(', ')}${names.length > 0 ? `: ${names.join(', ')}` : ''}`
				: 'Переменные среды для всех запусков: файлы .env и .env.<имя>'),
			{ command: '1c-agy-tools.env.selectEnvironment', title: 'Выбрать окружение' }
		);
	}

	getChildren(): vscode.TreeItem[] {
		const summary = this.runtime.launchSummary();
		const problem = this.runtime.launchProblem();
		const ibText = summary.infobaseName ?? summary.connect ?? 'не выбрана';
		const platformVersion = summary.platformVersion ?? this.runtime.getEffectivePlatformVersion();

		const items: vscode.TreeItem[] = [
			profileTreeItem(
				`ИБ: ${ibText}`,
				problem ? 'warning' : 'database',
				problem ?? (summary.connect
					? `Подключение: ${summary.connect}. Нажмите, чтобы открыть редактор профиля (.agt/infobase-links.json и .env).`
					: 'Открыть редактор привязок ИБ и .env'),
				{ command: '1c-agy-tools.env.openProfileEditor', title: 'Редактор профиля' }
			),
			...(this.edtProject ? [this.edtItem(this.edtProject)] : []),
			this.environmentItem(),
			profileTreeItem(
				`Платформа: ${platformVersion ?? 'авто'}`,
				'versions',
				platformVersion
					? `Эффективная версия платформы: ${platformVersion}`
					: 'Версия платформы не зафиксирована — будет выбрана автоматически.',
				{ command: '1c-agy-tools.env.openProfileEditor', title: 'Настроить платформу' }
			),
		];
		return items;
	}
}

// ---------------------------------------------------------------------------
// Feature Registration & Watcher
// ---------------------------------------------------------------------------

/**
 * Регистрирует фичу окружения запуска, статус-баров и команд `1c-agy-tools.env.*`.
 */
export function registerLaunchFeature(
	context: vscode.ExtensionContext,
	isProjectRef: ProjectRef
): vscode.Disposable[] {
	const runtime = ProjectRuntimeContext.getInstance(context);
	const refresh = (): void => outsideProject(() => {
		const visible = projectStatusVisible();
		refreshEnvProfileStatusBar(visible);
		refreshEnvironmentStatusBar(visible);
	});

	ensureEnvProfileStatusBar();
	ensureEnvironmentStatusBar();
	refresh();

	const disposables: vscode.Disposable[] = [
		vscode.commands.registerCommand('1c-agy-tools.env.status', inCurrentProject(async () => {
			const workspaceRoot = runtime.getWorkspaceRoot();
			const env = runtime.activeEnvironment();
			const summary = runtime.launchSummary();
			const defaultLink = workspaceRoot ? await runtime.getDefaultInfobaseLink(workspaceRoot) : undefined;
			const status = {
				activeEnvironment: env.id ?? null,
				environment: { files: env.files, variables: Object.keys(env.variables) },
				environments: runtime.discoverEnvironments(),
				launchProblem: runtime.launchProblem() ?? null,
				gitBranch: runtime.getGitBranchDirName() ?? null,
				defaultInfobase: defaultLink
					? {
						id: defaultLink.id,
						name: defaultLink.name,
						connect: summary.connect ?? null,
						platformVersion: summary.platformVersion ?? null,
					}
					: null,
				effectiveIbConnection: summary.connect ?? null,
				effectivePlatformVersion: summary.platformVersion ?? null,
				odata: odataStatus(workspaceRoot),
				pipelines: workspaceRoot === undefined
					? []
					: (await readPipelines(workspaceRoot)).map((pipeline) => ({
						id: pipeline.id,
						name: pipeline.name,
						description: pipeline.description ?? null,
					})),
				projectKind: workspaceRoot === undefined
					? null
					: (await detectProjectKind(workspaceRoot)) ?? null,
			};
			return {
				success: true,
				exitCode: 0,
				stdout: JSON.stringify(status, null, 2),
				stderr: '',
				status,
			};
		})),
		vscode.commands.registerCommand('1c-agy-tools.env.statusBarRefresh', () => {
			invalidateDevIbLabelCache(currentRoot());
			refresh();
		}),
		vscode.commands.registerCommand('1c-agy-tools.env.selectEnvironment', inCurrentProject((requested?: unknown) => {
			if (typeof requested === 'string') {
				return selectEnvironmentById(runtime, refresh, requested);
			}
			if (isExecutionOptions(requested)) {
				const environment = (requested as { environment?: unknown }).environment;
				if (typeof environment === 'string') {
					return selectEnvironmentById(runtime, refresh, environment);
				}
				const hint = 'Передайте имя окружения: параметр environment (MCP) или строка-аргумент; пустая строка — по умолчанию.';
				return {
					success: false,
					exitCode: 1,
					stdout: '',
					stderr: hint,
					available: runtime.discoverEnvironments().map((envItem) => envItem.id),
				};
			}
			return selectEnvironment(runtime, refresh);
		})),
		vscode.commands.registerCommand(
			'1c-agy-tools.env.createEnvironment',
			inCurrentProject(() => createEnvironment(runtime, refresh))
		),
		vscode.commands.registerCommand(
			'1c-agy-tools.env.openEnvironment',
			inCurrentProject(() => openEnvironmentFile(runtime))
		),
		runtime.onDidChangeActiveEnvironment(() => {
			invalidateDevIbLabelCache(currentRoot());
			refresh();
		}),
		runtime.onDidChangeRuntimeState(() => {
			invalidateDevIbLabelCache(currentRoot());
			refresh();
		}),
		onDidChangeProjects(() => refresh()),
		vscode.window.onDidChangeActiveTextEditor(() => refresh()),
		vscode.workspace.onDidChangeWorkspaceFolders(() => refresh()),
		{ dispose: disposeEnvProfileStatusBar },
		{ dispose: disposeEnvironmentStatusBar },
	];

	let projectWatch: vscode.Disposable | undefined;
	const watchProject = (root: string | undefined): void => {
		projectWatch?.dispose();
		projectWatch = root === undefined ? undefined : watchProjectFiles(root, runtime, isProjectRef, refresh);
	};
	watchProject(currentRoot());

	disposables.push(
		onDidChangeCurrentProject((change) => {
			invalidateDevIbLabelCache(change.current);
			watchProject(change.current);
			refresh();
		}),
		new vscode.Disposable(() => projectWatch?.dispose())
	);

	return disposables;
}

function watchProjectFiles(
	root: string,
	runtime: ProjectRuntimeContext,
	isProjectRef: ProjectRef,
	refresh: () => void
): vscode.Disposable {
	const watcher = vscode.workspace.createFileSystemWatcher(
		new vscode.RelativePattern(
			root,
			'{.agt/infobase-links.json,.env,.env.*,.gitignore,.gitattributes,tools/**,.agt/**}'
		)
	);
	const onFsChange = () => {
		invalidateDevIbLabelCache(root);
		refresh();
		if (isProjectRef.current) {
			void vscode.commands.executeCommand('1c-agy-tools.tools.refresh', { silent: true }).then(undefined, () => undefined);
		}
	};
	const onFsDelete = () => runWithProject(root, async () => {
		const environmentId = runtime.getActiveEnvironmentId();
		if (environmentId !== undefined && !runtime.discoverEnvironments().some((environment) => environment.id === environmentId)) {
			await runtime.setActiveEnvironmentId(undefined);
		}
		onFsChange();
	});
	const headWatch = watchGitHead(root, onFsChange);
	return vscode.Disposable.from(
		watcher,
		headWatch,
		watcher.onDidCreate(onFsChange),
		watcher.onDidChange(onFsChange),
		watcher.onDidDelete(() => void onFsDelete())
	);
}

function odataStatus(workspaceRoot: string | undefined): { serviceRoot: string | null; problem: string | null } {
	const endpoint = resolveODataEndpoint(workspaceRoot);
	return 'problem' in endpoint
		? { serviceRoot: null, problem: endpoint.problem }
		: { serviceRoot: endpoint.serviceRoot, problem: null };
}
