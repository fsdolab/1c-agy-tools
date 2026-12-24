/**
 * Единая Studio-панель «1С: Проекты» (`1C-AGY Studio UI` WebviewView).
 *
 * Заменяет 3 legacy-дерева (`workspace`, `favorites`, `all`) на единую неблокирующую
 * панель с SWR-кэшированием, дедупликацией контейнер ↔ конфигурация, группировкой
 * дочерних CFE / EPF / ERF, живым поиском, чипами-фильтрами и чекбоксами для
 * 1/2/3-way сравнения проектов (включая проекты с диска).
 *
 * @module projects/projectsStudioView
 */

import { randomUUID } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	type AgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { COMPARE_OPEN_COMMAND } from '../../shared/compareCommandContract';
import { logger } from '../../shared/runtime/structuredLogger';
import { notifyQuiet } from '../../shared/runtime/structuredLogger';
import { invalidateProjectLayoutsForRemoval } from '../../shared/workspace/layoutScanner';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import { ensureWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import { buildProcessCommand } from '../../shared/runtime/shellCommandBuilder';
import {
	EDT_NOT_FOUND_MESSAGE,
	detachProjectReliable,
	edtEditorTaskDefinition,
	readEdtSettings,
	resolveEdt,
} from '../edt/edtCliEngine';
import { createPlatformTask, TaskOutputChain } from '../tasks/platformTask';
import { MIGRATE_FLAT_EDT_PROJECT_COMMAND } from './flatEdtMigrationCommand';
import {
	buildCompareOpenArgs,
	expandHomePath,
	showStatusBar,
	type CompareProjectTarget,
	type OneCLocator,
	type ProjectKinds,
	type ProjectsStack,
	type ProjectStorage,
	type WorkspaceProjectsSource,
} from './projectRegistryStore';
import type { ProjectsViewRefreshTarget } from './projectsHost';
import {
	addHiddenRoot,
	classifyTrashDeleteError,
	findEdtWorkspaceRootForProject,
	normalizeHiddenRoots,
	removeHiddenRoot,
	resolveEmptySchemeBSlugParent,
	validateExtensionRemovalTarget,
	validateProjectTrashTarget,
} from './projectRemovalCore';
import { disposeWorkspaceMetadataIndexForRoot } from '../metadata/workspaceMetadataIndexHost';
import {
	buildProjectSolutionsModel,
	clearProjectSolutionsModelCache,
	isSameOrUnderPath,
	sameSolutionPath,
	type ProjectSolutionGroup,
	type SolutionsModelSnapshot,
} from './projectSolutionsModel';

const log = logger.scope('projects');

export const PROJECTS_STUDIO_VIEW_ID = '1c-agy-tools-projects-studio';
export const HIDDEN_PROJECT_ROOTS_STATE_KEY = '1c-agy-tools.projects.hiddenRoots.v1';

export interface ProjectsStudioStatePayload extends SolutionsModelSnapshot {
	readonly scanning: boolean;
	readonly uiTheme: AgyUiThemeConfig;
}

interface IncomingCompareTarget {
	readonly root?: unknown;
	readonly label?: unknown;
}

interface IncomingMessage {
	readonly type?: unknown;
	readonly targetRoot?: unknown;
	readonly solutionRoot?: unknown;
	readonly configRoot?: unknown;
	readonly workspaceFolderRoot?: unknown;
	readonly name?: unknown;
	readonly action?: unknown;
	readonly targets?: unknown;
	readonly moveToTrash?: unknown;
	readonly roots?: unknown;
	readonly linkedInfobase?: unknown;
}

interface RemovedFavoriteEntry {
	readonly name: string;
	readonly rootPath: string;
	readonly tags: string[];
	readonly enabled: boolean;
}

function isStrictlyUnderPath(candidate: string, ancestor: string): boolean {
	return !sameSolutionPath(candidate, ancestor) && isSameOrUnderPath(candidate, ancestor);
}

function asNonEmptyString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

async function resolveEdtWorkspaceDirectory(solutionRoot: string, configRoot?: string): Promise<string> {
	const resolvedSolution = path.resolve(solutionRoot);
	const resolvedConfig = path.resolve(configRoot || solutionRoot);
	if (sameSolutionPath(resolvedSolution, resolvedConfig)) {
		const parentDir = path.dirname(resolvedConfig);
		if (parentDir !== resolvedConfig) {
			const hasMetadata = await fsPromises
				.access(path.join(parentDir, '.metadata'))
				.then(() => true, () => false);
			if (hasMetadata) {
				return parentDir;
			}
		}
	}
	return resolvedSolution;
}

export class ProjectsStudioViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
	private view: vscode.WebviewView | undefined;
	private readonly disposables: vscode.Disposable[] = [];
	private refreshInFlight: Promise<void> | undefined;
	private refreshPending = false;
	private scanning = false;
	private initialLocateStarted = false;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly source: WorkspaceProjectsSource,
		private readonly projectStorage: ProjectStorage,
		private readonly locator: OneCLocator,
		private readonly stack: ProjectsStack
	) {
		const linksPattern = `**/${AGT_INFOBASE_LINKS_REL_PATH.replace(/\\/g, '/')}`;
		const linksWatcher = vscode.workspace.createFileSystemWatcher(linksPattern);
		const pmfWatcher = vscode.workspace.createFileSystemWatcher('**/*.pmf');

		this.disposables.push(
			linksWatcher,
			pmfWatcher,
			linksWatcher.onDidCreate(() => this.scheduleRefresh()),
			linksWatcher.onDidChange(() => this.scheduleRefresh()),
			linksWatcher.onDidDelete(() => this.scheduleRefresh()),
			pmfWatcher.onDidCreate(() => this.scheduleRefresh()),
			pmfWatcher.onDidChange(() => this.scheduleRefresh()),
			pmfWatcher.onDidDelete(() => this.scheduleRefresh()),
			this.source.onDidChangeProjects(() => this.scheduleRefresh()),
			this.source.onDidChangeCurrentProject(() => this.scheduleRefresh()),
			vscode.workspace.onDidChangeWorkspaceFolders(() => this.scheduleRefresh()),
			onDidChangeAnyTheme((uiTheme) => {
				this.postMessage({ type: 'agyThemeChanged', uiTheme });
			})
		);
	}

	dispose(): void {
		for (const item of this.disposables) {
			item.dispose();
		}
		this.disposables.length = 0;
	}

	async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
		this.view = webviewView;
		webviewView.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'resources')],
		};

		webviewView.webview.onDidReceiveMessage((msg: unknown) => {
			void this.handleMessage(msg);
		});
		webviewView.onDidChangeVisibility(() => {
			if (webviewView.visible) {
				this.scheduleRefresh();
			}
		});
		webviewView.onDidDispose(() => {
			if (this.view === webviewView) {
				this.view = undefined;
			}
		});

		webviewView.webview.html = await this.buildHtml(webviewView.webview);
		this.ensureBackgroundLocate();
		void this.refresh();
	}

	public refresh(): Promise<void> {
		if (!this.view) {
			return Promise.resolve();
		}
		this.refreshPending = true;
		if (!this.refreshInFlight) {
			this.refreshInFlight = this.runRefreshLoop().finally(() => {
				this.refreshInFlight = undefined;
			});
		}
		return this.refreshInFlight;
	}

	private scheduleRefresh(): void {
		void this.refresh();
	}

	private ensureBackgroundLocate(): void {
		if (this.initialLocateStarted) {
			return;
		}
		this.initialLocateStarted = true;
		this.scanning = true;
		void this.locator
			.locateProjects()
			.catch((err) => {
				log.warn(`фоновый поиск проектов завершился с ошибкой: ${err instanceof Error ? err.message : String(err)}`);
			})
			.finally(() => {
				this.scanning = false;
				showStatusBar(this.projectStorage, this.locator);
				this.scheduleRefresh();
			});
	}

	private async runRefreshLoop(): Promise<void> {
		while (this.refreshPending) {
			this.refreshPending = false;
			try {
				const payload = await this.buildStatePayload();
				this.postMessage({ type: 'stateUpdate', payload });
			} catch (err) {
				log.warn(`не удалось обновить Studio-панель проектов: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	}

	private getHiddenRoots(): string[] {
		const raw = this.context.globalState.get<unknown>(HIDDEN_PROJECT_ROOTS_STATE_KEY);
		return normalizeHiddenRoots(
			Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : undefined
		);
	}

	private async setHiddenRoots(roots: readonly string[]): Promise<void> {
		await this.context.globalState.update(HIDDEN_PROJECT_ROOTS_STATE_KEY, normalizeHiddenRoots(roots));
	}

	private async buildStatePayload(): Promise<ProjectsStudioStatePayload> {
		const snapshot = this.source.snapshotNow();
		const workspaceFolderRoots = (vscode.workspace.workspaceFolders ?? [])
			.filter((folder) => folder.uri.scheme === 'file')
			.map((folder) => folder.uri.fsPath);
		const favoriteRoots = this.projectStorage.entries().map((entry) => entry.description);

		const model = await buildProjectSolutionsModel({
			windowProjects: snapshot.projects,
			diskProjectRoots: this.locator.projectList,
			workspaceFolderRoots,
			currentProjectRoot: this.source.selectedRoot(),
			favoriteRoots,
			hiddenRoots: this.getHiddenRoots(),
		});

		return {
			...model,
			scanning: this.scanning,
			uiTheme: readAgyUiThemeConfig(),
		};
	}

	private postMessage(message: unknown): void {
		void this.view?.webview.postMessage(message);
	}

	private async handleMessage(raw: unknown): Promise<void> {
		if (!raw || typeof raw !== 'object') {
			return;
		}
		const msg = raw as IncomingMessage;
		const type = asNonEmptyString(msg.type);
		if (!type) {
			return;
		}

		switch (type) {
			case 'ready': {
				this.ensureBackgroundLocate();
				await this.refresh();
				return;
			}
			case 'openProject': {
				const targetRoot = asNonEmptyString(msg.targetRoot);
				if (!targetRoot) {
					return;
				}
				const name = asNonEmptyString(msg.name) ?? path.basename(targetRoot);
				await vscode.commands.executeCommand('1c-agy-tools.projects.open', targetRoot, name);
				return;
			}
			case 'toolbarAction': {
				const action = asNonEmptyString(msg.action);
				switch (action) {
					case 'createFromIb':
						await vscode.commands.executeCommand('1c-agy-tools.infobaseList.createProject');
						return;
					case 'importFromGitlab':
						await vscode.commands.executeCommand('1c-agy-tools.gitlab.importProject');
						return;
					case 'createNew':
						await vscode.commands.executeCommand('1c-agy-tools.projects.create');
						return;
					case 'refresh':
						this.scanning = true;
						this.scheduleRefresh();
						try {
							await vscode.commands.executeCommand('1c-agy-tools.projects.refresh');
						} finally {
							this.scanning = false;
							this.scheduleRefresh();
						}
						return;
					case 'openSettings':
						await vscode.commands.executeCommand('1c-agy-tools.projects.openSettings');
						return;
				}
				return;
			}
			case 'compare': {
				await this.handleCompare(msg.targets);
				return;
			}
			case 'toggleFavorite': {
				const solutionRoot = asNonEmptyString(msg.solutionRoot);
				const configRoot = asNonEmptyString(msg.configRoot);
				if (!solutionRoot) {
					return;
				}
				const name = asNonEmptyString(msg.name) ?? path.basename(solutionRoot) ?? solutionRoot;
				await this.handleToggleFavorite(solutionRoot, configRoot, name);
				return;
			}
			case 'linkInfobase': {
				const root = asNonEmptyString(msg.targetRoot) ?? asNonEmptyString(msg.configRoot) ?? asNonEmptyString(msg.solutionRoot);
				if (!root) {
					return;
				}
				await vscode.commands.executeCommand('1c-agy-tools.project.linkInfobase', { root });
				this.scheduleRefresh();
				return;
			}
			case 'importExtensionsFromIb': {
				const solutionRoot = asNonEmptyString(msg.solutionRoot) ?? asNonEmptyString(msg.configRoot);
				const linkedRaw =
					msg.linkedInfobase && typeof msg.linkedInfobase === 'object'
						? (msg.linkedInfobase as { name?: unknown; connect?: unknown })
						: undefined;
				await vscode.commands.executeCommand('1c-agy-tools.infobaseList.importExtensions', {
					baseProjectSolutionRoot: solutionRoot,
					linkedInfobase: linkedRaw
						? {
								name: asNonEmptyString(linkedRaw.name),
								connect: asNonEmptyString(linkedRaw.connect),
							}
						: undefined,
				});
				return;
			}
			case 'addToWorkspace': {
				const solutionRoot = asNonEmptyString(msg.solutionRoot);
				if (!solutionRoot) {
					return;
				}
				const existingFolders = vscode.workspace.workspaceFolders ?? [];
				const alreadyOpen = existingFolders.some(
					(folder) => folder.uri.scheme === 'file' && sameSolutionPath(folder.uri.fsPath, solutionRoot)
				);
				if (!alreadyOpen) {
					vscode.workspace.updateWorkspaceFolders(existingFolders.length, 0, {
						uri: vscode.Uri.file(solutionRoot),
						name: path.basename(solutionRoot) || solutionRoot,
					});
				}
				return;
			}
			case 'removeFromWorkspace': {
				const wfRoot = asNonEmptyString(msg.workspaceFolderRoot);
				if (!wfRoot) {
					return;
				}
				const folders = vscode.workspace.workspaceFolders ?? [];
				const idx = folders.findIndex(
					(folder) => folder.uri.scheme === 'file' && sameSolutionPath(folder.uri.fsPath, wfRoot)
				);
				if (idx >= 0) {
					vscode.workspace.updateWorkspaceFolders(idx, 1);
				}
				return;
			}
			case 'openInNewWindow': {
				const root = asNonEmptyString(msg.targetRoot) ?? asNonEmptyString(msg.solutionRoot);
				if (!root) {
					return;
				}
				const name = asNonEmptyString(msg.name) ?? path.basename(root);
				await vscode.commands.executeCommand('1c-agy-tools.projects.openInNewWindow', root, name);
				return;
			}
			case 'openInEdt': {
				const solutionRoot = asNonEmptyString(msg.solutionRoot) ?? asNonEmptyString(msg.configRoot);
				if (!solutionRoot) {
					return;
				}
				const configRoot = asNonEmptyString(msg.configRoot);
				await this.handleOpenInEdt(solutionRoot, configRoot);
				return;
			}
			case 'revealInExplorer': {
				const root = asNonEmptyString(msg.targetRoot) ?? asNonEmptyString(msg.solutionRoot);
				if (!root) {
					return;
				}
				await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(root));
				return;
			}
			case 'migrateFlatEdt': {
				const solutionRoot = asNonEmptyString(msg.solutionRoot);
				if (!solutionRoot) {
					return;
				}
				await vscode.commands.executeCommand(MIGRATE_FLAT_EDT_PROJECT_COMMAND, solutionRoot);
				this.scheduleRefresh();
				return;
			}
			case 'deleteProject': {
				const solutionRoot = asNonEmptyString(msg.solutionRoot);
				if (!solutionRoot) {
					return;
				}
				const configRoot = asNonEmptyString(msg.configRoot) ?? solutionRoot;
				const name = asNonEmptyString(msg.name) ?? (path.basename(solutionRoot) || solutionRoot);
				const moveToTrash = msg.moveToTrash === true;
				await this.handleDeleteProject({ solutionRoot, configRoot, name, moveToTrash });
				return;
			}
			case 'deleteExtension': {
				const solutionRoot = asNonEmptyString(msg.solutionRoot);
				const extRoot = asNonEmptyString(msg.targetRoot);
				if (!solutionRoot || !extRoot) {
					return;
				}
				const configRoot = asNonEmptyString(msg.configRoot) ?? solutionRoot;
				const name = asNonEmptyString(msg.name) ?? (path.basename(extRoot) || extRoot);
				await this.handleDeleteExtension({ solutionRoot, configRoot, extRoot, name });
				return;
			}
			case 'restoreHiddenProjects': {
				const roots = Array.isArray(msg.roots)
					? msg.roots.map((item) => asNonEmptyString(item)).filter((item): item is string => Boolean(item))
					: undefined;
				await this.handleRestoreHiddenProjects(roots);
				return;
			}
		}
	}

	private async removeWorkspaceFoldersAndWait(indices: readonly number[]): Promise<boolean> {
		const sortedAsc = [...new Set(indices)]
			.filter((i) => Number.isInteger(i) && i >= 0)
			.sort((a, b) => a - b);
		if (sortedAsc.length === 0) {
			return true;
		}

		const isContiguous = sortedAsc.every((idx, pos) => pos === 0 || idx === sortedAsc[pos - 1] + 1);
		let disposable: vscode.Disposable | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;

		try {
			const expectedRemaining = (vscode.workspace.workspaceFolders?.length ?? 0) - sortedAsc.length;
			const waitPromise = new Promise<void>((resolve) => {
				let settled = false;
				const done = (): void => {
					if (!settled) {
						settled = true;
						resolve();
					}
				};
				disposable = vscode.workspace.onDidChangeWorkspaceFolders(() => {
					const currentCount = vscode.workspace.workspaceFolders?.length ?? 0;
					if (currentCount <= expectedRemaining) {
						done();
					}
				});
				timer = setTimeout(done, 1500);
			});

			if (isContiguous) {
				const updated = vscode.workspace.updateWorkspaceFolders(sortedAsc[0], sortedAsc.length);
				if (!updated) {
					return false;
				}
			} else {
				for (let i = sortedAsc.length - 1; i >= 0; i -= 1) {
					const updated = vscode.workspace.updateWorkspaceFolders(sortedAsc[i], 1);
					if (!updated) {
						return false;
					}
				}
			}

			await waitPromise;
			return true;
		} finally {
			if (timer !== undefined) {
				clearTimeout(timer);
			}
			disposable?.dispose();
		}
	}

	private async removeMatchingFavorites(predicate: (expandedRoot: string) => boolean): Promise<RemovedFavoriteEntry[]> {
		const candidateNames = new Set<string>();
		for (const entry of this.projectStorage.entries()) {
			candidateNames.add(entry.label);
		}
		for (const hiddenProj of this.projectStorage.hidden()) {
			candidateNames.add(hiddenProj.name);
		}

		const removed: RemovedFavoriteEntry[] = [];
		for (const name of candidateNames) {
			const proj = this.projectStorage.getByName(name);
			if (!proj) {
				continue;
			}
			const expanded = expandHomePath(proj.rootPath);
			if (!predicate(expanded)) {
				continue;
			}
			removed.push({
				name: proj.name,
				rootPath: proj.rootPath,
				tags: [...proj.tags],
				enabled: proj.enabled,
			});
			this.projectStorage.remove(proj.name);
			this.stack.remove(proj.name);
		}
		if (removed.length > 0) {
			await this.projectStorage.saveAsync();
		}
		return removed;
	}

	private async restoreFavorites(entries: readonly RemovedFavoriteEntry[]): Promise<void> {
		let changed = false;
		for (const snap of entries) {
			if (this.projectStorage.exists(snap.name)) {
				continue;
			}
			this.projectStorage.add(snap.name, snap.rootPath);
			this.projectStorage.setTags(snap.name, snap.tags);
			this.projectStorage.setEnabled(snap.name, snap.enabled);
			if (snap.enabled) {
				this.stack.push(snap.name);
			}
			changed = true;
		}
		if (changed) {
			await this.projectStorage.saveAsync();
		}
	}

	private async handleDeleteProject(params: {
		readonly solutionRoot: string;
		readonly configRoot: string;
		readonly name: string;
		readonly moveToTrash: boolean;
	}): Promise<void> {
		const { solutionRoot, configRoot, name, moveToTrash } = params;

		if (!moveToTrash) {
			const allFolders = vscode.workspace.workspaceFolders ?? [];
			const matchingFolderIndices: number[] = [];
			for (let i = 0; i < allFolders.length; i += 1) {
				const folder = allFolders[i];
				if (folder.uri.scheme !== 'file') {
					continue;
				}
				const wfPath = folder.uri.fsPath;
				if (
					sameSolutionPath(wfPath, solutionRoot) ||
					sameSolutionPath(wfPath, configRoot) ||
					isStrictlyUnderPath(wfPath, solutionRoot)
				) {
					matchingFolderIndices.push(i);
				}
			}

			const snapshot = this.source.snapshotNow();
			const windowProjects = snapshot.complete ? snapshot.projects : await this.source.listProjects();
			const isInWindow =
				matchingFolderIndices.length > 0 ||
				windowProjects.some(
					(proj) =>
						sameSolutionPath(proj.root, solutionRoot) ||
						sameSolutionPath(proj.root, configRoot) ||
						isStrictlyUnderPath(proj.root, solutionRoot)
				);

			if (
				isInWindow &&
				(matchingFolderIndices.length === 0 || allFolders.length - matchingFolderIndices.length < 1)
			) {
				void vscode.window.showInformationMessage(
					`Проект «${name}» открыт в текущем окне и останется в списке, пока папка не будет закрыта или перемещена в корзину.`
				);
				return;
			}

			if (matchingFolderIndices.length > 0) {
				const removed = await this.removeWorkspaceFoldersAndWait(matchingFolderIndices);
				if (!removed) {
					return;
				}
			}

			const rootsToHide = sameSolutionPath(solutionRoot, configRoot)
				? [solutionRoot]
				: [solutionRoot, configRoot];
			await this.setHiddenRoots(addHiddenRoot(this.getHiddenRoots(), ...rootsToHide));

			const removedFavorites = await this.removeMatchingFavorites(
				(exp) => sameSolutionPath(exp, solutionRoot) || sameSolutionPath(exp, configRoot)
			);

			await this.locator.removeProjectPath(solutionRoot);
			if (!sameSolutionPath(solutionRoot, configRoot)) {
				await this.locator.removeProjectPath(configRoot);
			}

			showStatusBar(this.projectStorage, this.locator);
			await this.refresh();

			void vscode.window
				.showInformationMessage(`Проект «${name}» скрыт из списка.`, 'Отменить')
				.then(async (choice) => {
					if (choice !== 'Отменить') {
						return;
					}
					await this.setHiddenRoots(
						removeHiddenRoot(this.getHiddenRoots(), rootsToHide, { removeNested: true })
					);
					await this.locator.restoreProjectPaths(rootsToHide);
					await this.restoreFavorites(removedFavorites);
					showStatusBar(this.projectStorage, this.locator);
					await this.refresh();
				});
			return;
		}

		if (!ensureWorkspaceTrusted('удаление файлов проекта в корзину')) {
			return;
		}

		const snapshot = this.source.snapshotNow();
		const windowProjects = snapshot.complete ? snapshot.projects : await this.source.listProjects();
		const allFolders = vscode.workspace.workspaceFolders ?? [];
		const workspaceFolderRoots = allFolders
			.filter((folder) => folder.uri.scheme === 'file')
			.map((folder) => folder.uri.fsPath);
		const windowProjectRoots = windowProjects.map((proj) => proj.root);
		const currentProjectRoot = this.source.selectedRoot();

		const currentState = await this.buildStatePayload();
		const matchedSolution = currentState.allSolutions.find(
			(sol) => sameSolutionPath(sol.solutionRoot, solutionRoot) || sameSolutionPath(sol.configRoot, configRoot)
		);
		const ownedChildRoots = matchedSolution
			? [
					...matchedSolution.extensions.map((ext) => ext.root),
					...matchedSolution.externals.map((ext) => ext.root),
				]
			: [];

		const check = validateProjectTrashTarget(solutionRoot, {
			workspaceFolderRoots,
			windowProjectRoots,
			currentProjectRoot,
			configRoot,
			ownedChildRoots,
		});
		if (!check.ok || !check.normalizedRoot) {
			void vscode.window.showErrorMessage(
				check.message ?? 'Удаление каталога заблокировано проверкой безопасности.'
			);
			return;
		}

		const matchingFolderIndices: number[] = [];
		for (let i = 0; i < allFolders.length; i += 1) {
			const folder = allFolders[i];
			if (folder.uri.scheme !== 'file') {
				continue;
			}
			const wfPath = folder.uri.fsPath;
			if (sameSolutionPath(wfPath, solutionRoot) || isStrictlyUnderPath(wfPath, solutionRoot)) {
				matchingFolderIndices.push(i);
			}
		}

		// Освобождаем внутренние вотчеры индекса метаданных и кэши до удаления каталога ОС
		disposeWorkspaceMetadataIndexForRoot(solutionRoot);
		if (!sameSolutionPath(solutionRoot, configRoot)) {
			disposeWorkspaceMetadataIndexForRoot(configRoot);
		}
		clearProjectSolutionsModelCache();
		invalidateProjectLayoutsForRemoval(solutionRoot);

		if (matchingFolderIndices.length > 0 && allFolders.length - matchingFolderIndices.length >= 1) {
			const removed = await this.removeWorkspaceFoldersAndWait(matchingFolderIndices);
			if (!removed) {
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 150));
		} else if (allFolders.length >= 1 && matchingFolderIndices.length === allFolders.length) {
			const choice = await vscode.window.showWarningMessage(
				`Каталог «${name}» открыт в текущем окне. Файлы могут удерживаться активными процессами (1C:EDT / языковой сервер), а после удаления рабочая область станет пустой. Переместить файлы в корзину?`,
				{ modal: true },
				'Переместить в корзину'
			);
			if (choice !== 'Переместить в корзину') {
				return;
			}
			await new Promise((resolve) => setTimeout(resolve, 150));
		}

		const targetUri = vscode.Uri.file(check.normalizedRoot);
		const tryDeleteToTrash = async (): Promise<unknown | undefined> => {
			try {
				await vscode.workspace.fs.delete(targetUri, {
					recursive: true,
					useTrash: true,
				});
				return undefined;
			} catch (err) {
				return err;
			}
		};

		let deletedPermanently = false;
		let deleteErr = await tryDeleteToTrash();
		if (deleteErr !== undefined) {
			await new Promise((resolve) => setTimeout(resolve, 350));
			deleteErr = await tryDeleteToTrash();
		}

		while (deleteErr !== undefined) {
			const rawMessage = deleteErr instanceof Error ? deleteErr.message : String(deleteErr);
			const diagnosis = classifyTrashDeleteError(rawMessage);
			log.warn(`ошибка перемещения «${check.normalizedRoot}» в корзину: ${rawMessage} (${diagnosis.kind})`);

			const action = await vscode.window.showErrorMessage(
				`Не удалось переместить проект «${name}» в корзину: ${diagnosis.reasonRu}. ${diagnosis.hintRu}`,
				'Повторить в корзину',
				'Удалить навсегда (без корзины)',
				'Только скрыть из списка',
				'Показать в проводнике'
			);

			if (action === 'Повторить в корзину') {
				disposeWorkspaceMetadataIndexForRoot(solutionRoot);
				if (!sameSolutionPath(solutionRoot, configRoot)) {
					disposeWorkspaceMetadataIndexForRoot(configRoot);
				}
				await new Promise((resolve) => setTimeout(resolve, 250));
				deleteErr = await tryDeleteToTrash();
				continue;
			}

			if (action === 'Удалить навсегда (без корзины)') {
				const confirm = await vscode.window.showWarningMessage(
					`Удалить каталог «${check.normalizedRoot}» безвозвратно (минуя корзину ОС)? Это действие нельзя отменить.`,
					{ modal: true },
					'Удалить навсегда'
				);
				if (confirm !== 'Удалить навсегда') {
					return;
				}
				try {
					await fsPromises.rm(check.normalizedRoot, {
						recursive: true,
						force: true,
						maxRetries: 4,
						retryDelay: 200,
					});
					deletedPermanently = true;
					deleteErr = undefined;
					break;
				} catch (rmErr) {
					const rmMessage = rmErr instanceof Error ? rmErr.message : String(rmErr);
					log.error(`ошибка безвозвратного удаления «${check.normalizedRoot}»: ${rmMessage}`);
					void vscode.window.showErrorMessage(
						`Не удалось удалить каталог «${name}» без корзины: ${rmMessage}`
					);
					return;
				}
			}

			if (action === 'Только скрыть из списка') {
				await this.handleDeleteProject({
					solutionRoot,
					configRoot,
					name,
					moveToTrash: false,
				});
				return;
			}

			if (action === 'Показать в проводнике') {
				await vscode.commands.executeCommand('revealFileInOS', targetUri);
			}
			return;
		}

		clearProjectSolutionsModelCache();
		invalidateProjectLayoutsForRemoval(solutionRoot);
		await this.source.refresh();

		await this.removeMatchingFavorites((exp) => isSameOrUnderPath(exp, solutionRoot));
		await this.locator.removeProjectPath(solutionRoot);
		if (!sameSolutionPath(solutionRoot, configRoot)) {
			await this.locator.removeProjectPath(configRoot);
		}
		await this.setHiddenRoots(
			removeHiddenRoot(this.getHiddenRoots(), [solutionRoot, configRoot], { removeNested: true })
		);

		showStatusBar(this.projectStorage, this.locator);
		await this.refresh();
		void vscode.window.showInformationMessage(
			deletedPermanently
				? `Проект «${name}» удалён с диска (без корзины).`
				: `Проект «${name}» перемещён в корзину.`
		);
	}

	private async handleDeleteExtension(params: {
		readonly solutionRoot: string;
		readonly configRoot: string;
		readonly extRoot: string;
		readonly name: string;
	}): Promise<void> {
		const { solutionRoot, configRoot, extRoot, name } = params;
		if (!ensureWorkspaceTrusted('удаление расширения CFE')) {
			return;
		}
		const check = validateExtensionRemovalTarget({ extRoot, solutionRoot, configRoot });
		if (!check.ok || !check.normalizedRoot) {
			void vscode.window.showErrorMessage(
				check.message ?? 'Удаление расширения заблокировано проверкой безопасности.'
			);
			return;
		}

		const selected = this.source.selectedRoot();
		if (selected && (sameSolutionPath(selected, extRoot) || isStrictlyUnderPath(selected, extRoot))) {
			const mainTarget = solutionRoot || configRoot;
			await vscode.commands.executeCommand('1c-agy-tools.projects.open', mainTarget, path.basename(mainTarget));
		}

		disposeWorkspaceMetadataIndexForRoot(extRoot);
		clearProjectSolutionsModelCache();
		invalidateProjectLayoutsForRemoval(extRoot);

		const wsDir = findEdtWorkspaceRootForProject(extRoot, solutionRoot);
		if (wsDir) {
			await detachProjectReliable(extRoot, wsDir, wsDir, new TaskOutputChain(true));
		}

		const targetUri = vscode.Uri.file(check.normalizedRoot);
		const tryDeleteToTrash = async (): Promise<unknown | undefined> => {
			try {
				await vscode.workspace.fs.delete(targetUri, { recursive: true, useTrash: true });
				return undefined;
			} catch (err) {
				return err;
			}
		};

		let deletedPermanently = false;
		let deleteErr = await tryDeleteToTrash();
		if (deleteErr !== undefined) {
			await new Promise((resolve) => setTimeout(resolve, 350));
			deleteErr = await tryDeleteToTrash();
		}

		while (deleteErr !== undefined) {
			const rawMessage = deleteErr instanceof Error ? deleteErr.message : String(deleteErr);
			const diagnosis = classifyTrashDeleteError(rawMessage);
			log.warn(`ошибка перемещения расширения «${check.normalizedRoot}» в корзину: ${rawMessage} (${diagnosis.kind})`);

			const action = await vscode.window.showErrorMessage(
				`Не удалось переместить расширение «${name}» в корзину: ${diagnosis.reasonRu}. ${diagnosis.hintRu}`,
				'Повторить в корзину',
				'Удалить навсегда (без корзины)',
				'Показать в проводнике'
			);
			if (action === 'Повторить в корзину') {
				disposeWorkspaceMetadataIndexForRoot(extRoot);
				await new Promise((resolve) => setTimeout(resolve, 250));
				deleteErr = await tryDeleteToTrash();
				continue;
			}
			if (action === 'Удалить навсегда (без корзины)') {
				const confirm = await vscode.window.showWarningMessage(
					`Удалить каталог расширения «${check.normalizedRoot}» безвозвратно (минуя корзину ОС)? Это действие нельзя отменить.`,
					{ modal: true },
					'Удалить навсегда'
				);
				if (confirm !== 'Удалить навсегда') {
					return;
				}
				try {
					await fsPromises.rm(check.normalizedRoot, {
						recursive: true,
						force: true,
						maxRetries: 4,
						retryDelay: 200,
					});
					deletedPermanently = true;
					deleteErr = undefined;
					break;
				} catch (rmErr) {
					const rmMessage = rmErr instanceof Error ? rmErr.message : String(rmErr);
					log.error(`ошибка безвозвратного удаления расширения «${check.normalizedRoot}»: ${rmMessage}`);
					void vscode.window.showErrorMessage(
						`Не удалось удалить расширение «${name}» без корзины: ${rmMessage}`
					);
					return;
				}
			}
			if (action === 'Показать в проводнике') {
				await vscode.commands.executeCommand('revealFileInOS', targetUri);
			}
			return;
		}

		const emptySlugDir = resolveEmptySchemeBSlugParent(check.normalizedRoot, solutionRoot);
		if (emptySlugDir) {
			await fsPromises.rmdir(emptySlugDir).catch(() => undefined);
		}

		clearProjectSolutionsModelCache();
		invalidateProjectLayoutsForRemoval(extRoot);
		await this.source.refresh();
		await this.refresh();
		void Promise.resolve(vscode.commands.executeCommand('1c-agy-tools.metadata.refresh')).catch(() => undefined);
		notifyQuiet(
			deletedPermanently
				? `Расширение «${name}» удалено с диска и отвязано от .metadata/.`
				: `Расширение «${name}» отвязано от .metadata/ и перемещено в корзину.`
		);
	}

	private async handleRestoreHiddenProjects(roots?: readonly string[]): Promise<void> {
		const currentHidden = this.getHiddenRoots();
		if (currentHidden.length === 0) {
			await this.refresh();
			return;
		}

		if (roots && roots.length > 0) {
			await this.setHiddenRoots(removeHiddenRoot(currentHidden, roots, { removeNested: true }));
			await this.locator.restoreProjectPaths(roots);
			showStatusBar(this.projectStorage, this.locator);
			await this.refresh();
			notifyQuiet('Скрытый проект восстановлен в списке');
			return;
		}

		const payload = await this.buildStatePayload();
		const hiddenSolutions = payload.hiddenSolutions;
		if (hiddenSolutions.length === 0) {
			return;
		}

		interface RestorePickItem extends vscode.QuickPickItem {
			readonly restoreAll: boolean;
			readonly roots?: readonly string[];
		}

		const items: RestorePickItem[] = [
			{
				label: `$(eye) Показать все скрытые проекты (${hiddenSolutions.length})`,
				restoreAll: true,
			},
			...hiddenSolutions.map((sol) => ({
				label: sol.name,
				description: sol.solutionRoot,
				restoreAll: false,
				roots: sameSolutionPath(sol.solutionRoot, sol.configRoot)
					? [sol.solutionRoot]
					: [sol.solutionRoot, sol.configRoot],
			})),
		];

		const picked = await vscode.window.showQuickPick(items, {
			placeHolder: 'Выберите скрытый проект для восстановления в списке',
		});
		if (!picked) {
			return;
		}

		if (picked.restoreAll) {
			const allRoots = normalizeHiddenRoots([
				...currentHidden,
				...hiddenSolutions.flatMap((sol) => [sol.solutionRoot, sol.configRoot]),
			]);
			await this.setHiddenRoots([]);
			await this.locator.restoreProjectPaths(allRoots);
			showStatusBar(this.projectStorage, this.locator);
			await this.refresh();
			notifyQuiet(`Восстановлено скрытых проектов: ${hiddenSolutions.length}`);
			return;
		}

		const rootsToRestore = picked.roots ?? [];
		await this.setHiddenRoots(removeHiddenRoot(currentHidden, rootsToRestore, { removeNested: true }));
		await this.locator.restoreProjectPaths(rootsToRestore);
		showStatusBar(this.projectStorage, this.locator);
		await this.refresh();
		notifyQuiet(`Проект «${picked.label}» восстановлен в списке`);
	}

	private async handleCompare(rawTargets: unknown): Promise<void> {
		if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
			return;
		}
		const targets: CompareProjectTarget[] = [];
		for (const item of rawTargets) {
			if (!item || typeof item !== 'object') {
				continue;
			}
			const candidate = item as IncomingCompareTarget;
			const root = asNonEmptyString(candidate.root);
			if (!root) {
				continue;
			}
			const label = asNonEmptyString(candidate.label);
			targets.push({ root, ...(label ? { label } : {}) });
			if (targets.length >= 3) {
				break;
			}
		}
		if (targets.length === 0) {
			return;
		}

		const snapshot = this.source.snapshotNow();
		const knownProjects = snapshot.complete ? snapshot.projects : await this.source.listProjects();
		const isInWindow = (root: string): boolean =>
			knownProjects.some((proj) => sameSolutionPath(proj.root, root));

		const compareArgs = buildCompareOpenArgs(targets, isInWindow);
		if (compareArgs) {
			await vscode.commands.executeCommand(COMPARE_OPEN_COMMAND, compareArgs);
		}
	}

	private async handleToggleFavorite(solutionRoot: string, configRoot: string | undefined, name: string): Promise<void> {
		const existing =
			this.projectStorage.existsWithRootPath(solutionRoot, true) ??
			(configRoot ? this.projectStorage.existsWithRootPath(configRoot, true) : undefined);

		if (existing) {
			this.projectStorage.remove(existing.name);
		} else {
			const baseName = name.trim() || path.basename(solutionRoot) || solutionRoot;
			let uniqueName = baseName;
			let counter = 2;
			while (this.projectStorage.exists(uniqueName)) {
				uniqueName = `${baseName} (${counter})`;
				counter += 1;
			}
			this.stack.push(uniqueName);
			this.projectStorage.add(uniqueName, solutionRoot);
		}
		await this.projectStorage.saveAsync();
		showStatusBar(this.projectStorage, this.locator);
		await this.refresh();
	}

	private async handleOpenInEdt(solutionRoot: string, configRoot?: string): Promise<void> {
		if (!ensureWorkspaceTrusted('запуск 1С:EDT')) {
			return;
		}
		const workspaceDir = await resolveEdtWorkspaceDirectory(solutionRoot, configRoot);
		const installation = resolveEdt(readEdtSettings(configRoot || solutionRoot));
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
			command: buildProcessCommand(installation.gui, ['-data', workspaceDir]),
			cwd: workspaceDir,
			definition: edtEditorTaskDefinition(workspaceDir),
		});
		await vscode.tasks.executeTask(task);
		log.info(`Открываю 1C:EDT ${installation.version}: ${workspaceDir}`);
	}

	private async buildHtml(webview: vscode.Webview): Promise<string> {
		const template = await loadWebviewTemplate(this.context.extensionUri, 'projects-studio.html');
		const uiTheme = readAgyUiThemeConfig();
		const cssUri = webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'projects-studio.css')
		);
		const jsUri = webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'projects-studio.js')
		);
		return fillWebviewTemplate(template, {
			CSP_SOURCE: webview.cspSource,
			NONCE: randomUUID(),
			AGY_UI_CSS_URI: agyUiCssUri(webview, this.context.extensionUri),
			CSS_URI: cssUri.toString(),
			JS_URI: jsUri.toString(),
			AGY_UI_STYLE: uiTheme.visualStyle,
			AGY_UI_ACCENT: uiTheme.accentTheme,
			AGY_UI_COLOR_KIND: uiTheme.colorThemeKind ?? '',
		});
	}
}

/**
 * Создаёт адаптер {@link ProjectsViewRefreshTarget} поверх {@link ProjectsStudioViewProvider}
 * и {@link ProjectKinds} для обратной совместимости с `registerProjectsCommands`.
 */
export function createProjectsViewRefreshTarget(
	studioView: ProjectsStudioViewProvider,
	kinds: ProjectKinds
): ProjectsViewRefreshTarget {
	return {
		kinds,
		refreshStorage: () => {
			void studioView.refresh();
		},
		refreshAll: () => {
			void studioView.refresh();
		},
		updateStorageTitle: () => {
			void studioView.refresh();
		},
		updateAutodetectTitle: () => {
			void studioView.refresh();
		},
	};
}

export type { ProjectSolutionGroup };
