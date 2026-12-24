/**
 * Хост модуля «1С: Проекты» / «1С: Проект».
 *
 * Консолидирует регистрацию Studio-панели {@link ProjectsStudioViewProvider},
 * отслеживание `projects.json` и `.agt/infobase-links.json` через `createFileSystemWatcher`
 * (`0` `fs.watch`, `0` `*Sync(`), а также все команды `1c-agy-tools.projects.*` и
 * `1c-agy-tools.project.*`.
 *
 * @module projects/projectsHost
 */

import * as crypto from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	COMPARE_OPEN_COMMAND,
	type CompareOpenArgs,
} from '../../shared/compareCommandContract';
import {
	type InfobaseLinkEntry,
	type InfobaseLinksFile,
} from '../../shared/infobaseLinksContract';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import { infobaseConnectionString, readInfobasesAsync } from '../../shared/runtime/platformLocator';
import { logger, notifyQuiet } from '../../shared/runtime/structuredLogger';
import {
	currentRoot,
	outsideProject,
	projectByRoot,
	projectDisplayName,
	runWithProject,
} from '../../shared/workspace/activeProjectState';
import { resolveProjectLayout, sourceEntry } from '../../shared/workspace/layoutScanner';
import { sameProjectRoot } from '../../shared/workspace/projectDiscovery';
import {
	assertSafeDevIbConnection,
	parseAllowedDbs,
	parseProtectedIbPatterns,
} from '../configuration/incrementalSyncCore';
import { readInfobaseLinks } from '../ibases/infobaseLinksStore';
import { registerFlatEdtMigrationCommand } from './flatEdtMigrationCommand';
import {
	buildCompareOpenArgs,
	canSwitchOnActiveWindow,
	expandHomePath,
	getProjectsFilePath,
	initializeProjectCommand,
	initializeProjectInteractive,
	InvocationSource,
	listProjectsResult,
	OneCLocator,
	ProjectKinds,
	ProjectsStack,
	ProjectStorage,
	registerProjectsDecoration,
	resolveCompareTargetsFromSelection,
	rootArgument,
	selectionFailure,
	selectProjectByRoot,
	shouldOpenInNewWindow,
	showStatusBar,
	wantsResult,
	workspaceProjectsSource,
	type WorkspaceProjectsNode,
	type WorkspaceProjectsSource,
} from './projectRegistryStore';
import {
	buildProjectSolutionsModel,
	decideProjectOpenAction,
	solutionPathKey,
	type WindowSolutionTarget,
} from './projectSolutionsModel';
import {
	createProjectsViewRefreshTarget,
	PROJECTS_STUDIO_VIEW_ID,
	ProjectsStudioViewProvider,
} from './projectsStudioView';

const log = logger.scope('projects');

/** Целевой интерфейс обновления панели проектов. */
export interface ProjectsViewRefreshTarget {
	readonly kinds: ProjectKinds;
	refreshStorage(): void;
	refreshAll(): void;
	updateStorageTitle(): void;
	updateAutodetectTitle(): void;
}

export interface ProjectsBootstrap {
	oneCLocator: OneCLocator;
	projectStorage: ProjectStorage;
	stack: ProjectsStack;
	kinds: ProjectKinds;
	projectFilePath: string;
	storageReady: Promise<void>;
}

export interface RegisterProjectsRuntimeParams {
	context: vscode.ExtensionContext;
	projectStorage: ProjectStorage;
	oneCLocator: OneCLocator;
	kinds: ProjectKinds;
	stack: ProjectsStack;
	projectFilePath: string;
	storageReady?: Promise<void>;
	onArtifactsExcludeChanged?: () => void;
	onBindRefreshView?: (refresh: () => void) => void;
}

export interface RegisterProjectsRuntimeResult {
	projectsCommandDisposables: vscode.Disposable[];
	onProjectsConfigChange: vscode.Disposable;
}

export interface RegisterWorkspaceProjectsFeatureOptions {
	readonly onRefreshView?: () => void;
}

export interface RegisterWorkspaceProjectCommandsOptions {
	readonly treeView?: Pick<vscode.TreeView<WorkspaceProjectsNode>, 'selection'>;
	readonly refreshView?: () => void;
}

interface CommandNodeLike {
	readonly command?: { readonly arguments?: readonly unknown[] };
	readonly label?: unknown;
	readonly root?: unknown;
	readonly name?: unknown;
}

function extractProjectCommandArgs(arg1: unknown, arg2?: string): { projectPath: string; projectName: string } {
	if (typeof arg1 === 'string') {
		const projectPath = arg1.trim();
		const projectName = (typeof arg2 === 'string' && arg2.trim()) || path.basename(projectPath);
		return { projectPath, projectName };
	}
	if (arg1 && typeof arg1 === 'object') {
		const node = arg1 as CommandNodeLike;
		const cmdArgs = node.command?.arguments;
		if (Array.isArray(cmdArgs) && typeof cmdArgs[0] === 'string') {
			const projectPath = cmdArgs[0].trim();
			const labelName = typeof node.label === 'string' ? node.label.trim() : '';
			const argName = typeof cmdArgs[1] === 'string' ? cmdArgs[1].trim() : '';
			const projectName = argName || labelName || path.basename(projectPath);
			return { projectPath, projectName };
		}
		if (typeof node.root === 'string') {
			const projectPath = node.root.trim();
			const nameVal = typeof node.name === 'string' ? node.name.trim() : '';
			const projectName = (typeof arg2 === 'string' && arg2.trim()) || nameVal || path.basename(projectPath);
			return { projectPath, projectName };
		}
	}
	return { projectPath: '', projectName: '' };
}

async function focusProjectsStudio(): Promise<void> {
	await vscode.commands.executeCommand(`${PROJECTS_STUDIO_VIEW_ID}.focus`);
}

async function fileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await fsp.access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function defaultLinkedInfobase(root: string): Promise<InfobaseLinkEntry | undefined> {
	const linksFile = await readInfobaseLinks(root);
	if (linksFile.links.length === 0) {
		return undefined;
	}
	return (
		(linksFile.defaultLinkId ? linksFile.links.find((item) => item.id === linksFile.defaultLinkId) : undefined) ??
		linksFile.links.find((item) => item.isDefault === true) ??
		linksFile.links[0]
	);
}

async function readEnvMapSafe(root: string): Promise<Map<string, string>> {
	try {
		const raw = await fsp.readFile(path.join(root, '.env'), 'utf8');
		return parseDotEnv(raw, (name) => process.env[name]);
	} catch {
		return new Map();
	}
}

async function linkProjectToInfobaseInteractive(root: string, refreshView?: () => void): Promise<void> {
	const [envMap, infobases] = await Promise.all([readEnvMapSafe(root), readInfobasesAsync()]);
	const envConn = envMap.get('DEV_IB_CONNECTION')?.trim() || envMap.get('IB_CONNECTION')?.trim() || '';

	interface PickOption extends vscode.QuickPickItem {
		readonly sourceKind: 'infobase' | 'env' | 'manual';
		readonly connect?: string;
		readonly ibName?: string;
		readonly infobaseId?: string;
	}

	const items: PickOption[] = [];
	if (envConn) {
		items.push({
			label: '$(plug) Из .env (DEV_IB_CONNECTION)',
			description: infobaseConnectionString(envConn),
			sourceKind: 'env',
			connect: envConn,
			ibName: envMap.get('DEV_IB_NAME')?.trim() || 'DEV_IB',
		});
	}
	for (const entry of infobases) {
		items.push({
			label: entry.name,
			description: infobaseConnectionString(entry.connect),
			detail: entry.folder === '/' ? undefined : entry.folder,
			sourceKind: 'infobase',
			connect: entry.connect,
			ibName: entry.name,
			infobaseId: entry.id,
		});
	}
	items.push({
		label: '$(edit) Ввести строку подключения вручную…',
		description: 'Srvr="...";Ref="..."; или File="...";',
		sourceKind: 'manual',
	});

	const picked = await vscode.window.showQuickPick(items, {
		title: 'Привязать проект к информационной базе',
		placeHolder: 'Выберите ИБ из списка платформы или укажите строку подключения',
		matchOnDescription: true,
	});
	if (!picked) {
		return;
	}

	let name = picked.ibName ?? '';
	let connect = picked.connect ?? '';
	let infobaseId = picked.infobaseId;

	if (picked.sourceKind === 'manual') {
		const inputConnect = await vscode.window.showInputBox({
			title: 'Строка подключения к ИБ',
			prompt: 'Укажите строку подключения (Srvr="...";Ref="..."; или File="...";)',
			placeHolder: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		});
		if (!inputConnect?.trim()) {
			return;
		}
		connect = inputConnect.trim();
		const inputName = await vscode.window.showInputBox({
			title: 'Отображаемое имя ИБ',
			prompt: 'Имя базы для отображения в дереве проектов',
			value: connect.match(/Ref\s*=\s*"([^"]+)"/i)?.[1] ?? path.basename(root),
		});
		if (!inputName?.trim()) {
			return;
		}
		name = inputName.trim();
		infobaseId = undefined;
	}

	try {
		assertSafeDevIbConnection(
			connect,
			envMap.get('SYNC_IB_CONNECTION'),
			parseProtectedIbPatterns(envMap.get('PROTECTED_IB_PATTERNS')),
			parseAllowedDbs(envMap.get('RUNTIME_1C_ALLOWED_DBS'))
		);
	} catch (error) {
		void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
		return;
	}

	const existing = await readInfobaseLinks(root);
	const id =
		infobaseId?.trim() ||
		crypto.createHash('sha256').update(`${name}\0${connect}`, 'utf8').digest('hex').slice(0, 12);
	const now = new Date().toISOString();
	const nextEntry: InfobaseLinkEntry = {
		id,
		name,
		connect,
		...(infobaseId ? { infobaseId } : {}),
		isDefault: true,
		pinned: true,
		source: picked.sourceKind === 'env' ? 'env' : 'manual',
		updatedAt: now,
	};
	const remaining = existing.links
		.filter((item) => item.id !== id && item.connect.toLowerCase() !== connect.toLowerCase())
		.map((item): InfobaseLinkEntry => {
			const copy = { ...item };
			delete (copy as { isDefault?: boolean }).isDefault;
			return copy;
		});
	const nextFile: InfobaseLinksFile = {
		version: 1,
		defaultLinkId: id,
		links: [nextEntry, ...remaining],
	};

	const targetFile = path.resolve(root, AGT_INFOBASE_LINKS_REL_PATH);
	await fsp.mkdir(path.dirname(targetFile), { recursive: true });
	await fsp.writeFile(targetFile, `${JSON.stringify(nextFile, null, 2)}\n`, 'utf8');
	refreshView?.();
	notifyQuiet(`Проект привязан к ИБ «${name}»`);
}

/**
 * Регистрирует команды панели «1С: Проекты» вокруг {@link ProjectsStudioViewProvider}.
 */
export function registerProjectsCommands(
	context: vscode.ExtensionContext,
	projectStorage: ProjectStorage,
	locator: OneCLocator,
	providers: ProjectsViewRefreshTarget,
	stack: ProjectsStack
): vscode.Disposable[] {
	const config = vscode.workspace.getConfiguration('1c-agy-tools');
	const projectsLocation = config.get<string>('projects.path.storage', '');
	const projectFilePath = getProjectsFilePath(projectsLocation, context);

	const disposables: vscode.Disposable[] = [];
	const windowProjects = workspaceProjectsSource();

	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.open',
			async (arg1: vscode.TreeItem | string | { root?: string; name?: string }, arg2?: string) => {
				const { projectPath, projectName } = extractProjectCommandArgs(arg1, arg2);
				if (!projectPath) {
					await focusProjectsStudio();
					return;
				}
				const resolvedPath = expandHomePath(projectPath);
				const snapshot = windowProjects.snapshotNow();
				const currentWindowProjects = snapshot.complete
					? snapshot.projects
					: await windowProjects.listProjects();
				const workspaceFolderRoots = (vscode.workspace.workspaceFolders ?? [])
					.filter((folder) => folder.uri.scheme === 'file')
					.map((folder) => folder.uri.fsPath);
				const windowModel = await buildProjectSolutionsModel({
					windowProjects: currentWindowProjects,
					diskProjectRoots: [],
					workspaceFolderRoots,
					currentProjectRoot: windowProjects.selectedRoot(),
					favoriteRoots: [],
				});
				const windowProjectRootSet = new Set(currentWindowProjects.map((p) => solutionPathKey(p.root)));
				const windowSolutions: WindowSolutionTarget[] = windowModel.windowSolutions
					.filter(
						(sol) =>
							windowProjectRootSet.has(solutionPathKey(sol.solutionRoot)) ||
							windowProjectRootSet.has(solutionPathKey(sol.configRoot))
					)
					.map((sol) => ({
						projectRoot: windowProjectRootSet.has(solutionPathKey(sol.solutionRoot))
							? sol.solutionRoot
							: sol.configRoot,
						solutionRoot: sol.solutionRoot,
						configRoot: sol.configRoot,
					}));

				const decision = decideProjectOpenAction({
					targetPath: resolvedPath,
					workspaceFolderRoots,
					windowProjectRoots: currentWindowProjects.map((p) => p.root),
					windowSolutions,
					hasWorkspaceFile: vscode.workspace.workspaceFile !== undefined,
					forceNewWindow: false,
				});

				if (decision.action === 'selectInWindow') {
					const switched = await windowProjects.selectProject(decision.targetRoot);
					if (switched) {
						stack.push(projectName);
						showStatusBar(projectStorage, locator, projectName);
						return;
					}
				}

				if (decision.action === 'promptUntitledMultiRoot') {
					const choice = await vscode.window.showInformationMessage(
						`Открыть проект «${projectName}» в текущем окне или в новом окне?`,
						'Добавить в это окно',
						'Открыть в новом окне'
					);
					if (choice === 'Добавить в это окно') {
						stack.push(projectName);
						const uri = vscode.Uri.file(decision.folderUriPath);
						const count = vscode.workspace.workspaceFolders?.length ?? 0;
						vscode.workspace.updateWorkspaceFolders(count, 0, { uri });
					} else if (choice === 'Открыть в новом окне') {
						stack.push(projectName);
						const uri = vscode.Uri.file(decision.folderUriPath);
						await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
					}
					return;
				}

				if (!(await canSwitchOnActiveWindow(InvocationSource.SideBar))) {
					return;
				}
				stack.push(projectName);
				const uri = vscode.Uri.file(
					decision.action === 'openFolder' ? decision.folderUriPath : resolvedPath
				);
				await vscode.commands.executeCommand('vscode.openFolder', uri, {
					forceNewWindow: decision.action === 'openFolder' ? decision.forceNewWindow : false,
				});
			}
		)
	);

	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.openInNewWindow',
			async (arg1: vscode.TreeItem | string | { root?: string; name?: string }, arg2?: string) => {
				const { projectPath, projectName } = extractProjectCommandArgs(arg1, arg2);
				if (!projectPath) {
					await focusProjectsStudio();
					return;
				}
				stack.push(projectName);
				const uri = vscode.Uri.file(expandHomePath(projectPath));
				const openNew = shouldOpenInNewWindow(true, InvocationSource.SideBar);
				await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: openNew });
			}
		)
	);

	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.configureFavorites', async () => {
			await focusProjectsStudio();
		})
	);

	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.listOpen', async () => {
			await focusProjectsStudio();
		})
	);

	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.listNewWindow', async () => {
			await focusProjectsStudio();
		})
	);

	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.saveProject',
			async (node?: { command?: { arguments?: unknown[] }; label?: string }) => {
				let rootPath: string;
				let suggestedName: string;

				if (node?.command?.arguments) {
					rootPath = String(node.command.arguments[0] ?? '');
					suggestedName = (node.label as string) ?? path.basename(rootPath);
				} else {
					const root = outsideProject(currentRoot);
					if (root === undefined) {
						void vscode.window.showInformationMessage(
							'Откройте папку проекта 1С (DT-INF/PROJECT.PMF, Configuration.xml или .agt/infobase-links.json).'
						);
						return;
					}
					rootPath = root;
					const project = projectByRoot(root);
					suggestedName = project ? projectDisplayName(project) : path.basename(root) || root;
				}

				const rawName = await vscode.window.showInputBox({
					title: 'Сохранить проект',
					prompt: 'Имя проекта',
					placeHolder: 'Введите имя проекта',
					value: suggestedName,
				});
				const name = rawName?.trim();
				if (!name) {
					return;
				}
				if (projectStorage.exists(name)) {
					const update = await vscode.window.showInformationMessage(
						'Проект уже существует!',
						'Обновить',
						'Отмена'
					);
					if (update !== 'Обновить') {
						return;
					}
					stack.push(name);
					projectStorage.updateRootPath(name, rootPath);
				} else {
					stack.push(name);
					projectStorage.push(name, rootPath);
				}
				await projectStorage.saveAsync();
				providers.refreshStorage();
				showStatusBar(projectStorage, locator, name);
				notifyQuiet('Проект сохранён!');
			}
		)
	);

	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.editProjects', async () => {
			if (await fileExistsAsync(projectFilePath)) {
				const doc = await vscode.workspace.openTextDocument(projectFilePath);
				await vscode.window.showTextDocument(doc);
				return;
			}
			const choice = await vscode.window.showErrorMessage(
				'Нет сохранённых проектов. Откройте папку и нажмите «Сохранить проект». Редактировать вручную?',
				'Да'
			);
			if (choice === 'Да') {
				projectStorage.push('Новый проект', 'C:\\путь\\к\\проекту');
				await projectStorage.saveAsync();
				providers.refreshStorage();
				await vscode.commands.executeCommand('1c-agy-tools.projects.editProjects');
			}
		})
	);

	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.filterByTag', async () => {
			await focusProjectsStudio();
		})
	);

	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.refresh', async () => {
			await vscode.window.withProgress(
				{
					location: vscode.ProgressLocation.Notification,
					title: 'Обновление проектов 1С',
					cancellable: false,
				},
				async () => {
					await locator.refreshProjects(true);
					providers.refreshAll();
					providers.updateStorageTitle();
					providers.updateAutodetectTitle();
				}
			);
			notifyQuiet('Список проектов обновлён');
		})
	);

	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.addToWorkspace',
			async (node?: { command?: { arguments?: unknown[] }; root?: string; name?: string } | string) => {
				const { projectPath } = extractProjectCommandArgs(node);
				if (projectPath) {
					const uri = vscode.Uri.file(expandHomePath(projectPath));
					const count = vscode.workspace.workspaceFolders?.length ?? 0;
					vscode.workspace.updateWorkspaceFolders(count, 0, { uri });
					return;
				}
				await focusProjectsStudio();
			}
		)
	);

	const revealInOS = (node?: { command?: { arguments?: unknown[] }; root?: string } | string) => {
		const { projectPath } = extractProjectCommandArgs(node);
		if (projectPath) {
			const uri = vscode.Uri.file(expandHomePath(projectPath));
			void vscode.commands.executeCommand('revealFileInOS', uri);
		}
	};
	disposables.push(vscode.commands.registerCommand('1c-agy-tools.projects.revealInExplorer', revealInOS));
	disposables.push(vscode.commands.registerCommand('1c-agy-tools.projects.revealInFinder', revealInOS));
	disposables.push(vscode.commands.registerCommand('1c-agy-tools.projects.revealInFileManager', revealInOS));

	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.deleteProject',
			async (node?: { command?: { arguments?: unknown[] } }) => {
				const name = node?.command?.arguments?.[1] as string | undefined;
				if (!name) {
					await focusProjectsStudio();
					return;
				}
				stack.pop(name);
				projectStorage.pop(name);
				await projectStorage.saveAsync();
				providers.refreshStorage();
				showStatusBar(projectStorage, locator);
				notifyQuiet('Проект удалён');
			}
		)
	);

	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.renameProject',
			async (node?: { command?: { arguments?: unknown[] } }) => {
				const oldName = node?.command?.arguments?.[1] as string | undefined;
				if (!oldName) {
					await focusProjectsStudio();
					return;
				}
				const newName = await vscode.window.showInputBox({
					prompt: 'Новое имя проекта',
					placeHolder: 'Введите новое имя',
					value: oldName,
				});
				if (newName === undefined || newName === oldName || !newName.trim()) {
					return;
				}
				if (projectStorage.exists(newName) && newName.toLowerCase() !== oldName.toLowerCase()) {
					void vscode.window.showErrorMessage('Проект с таким именем уже существует.');
					return;
				}
				stack.rename(oldName, newName);
				projectStorage.rename(oldName, newName);
				await projectStorage.saveAsync();
				providers.refreshStorage();
				showStatusBar(projectStorage, locator);
				notifyQuiet('Проект переименован');
			}
		)
	);

	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.editTags',
			async (node?: { command?: { arguments?: unknown[] } }) => {
				const projectPath = node?.command?.arguments?.[0] as string | undefined;
				if (!projectPath) {
					await focusProjectsStudio();
					return;
				}
				const project = projectStorage.existsWithRootPath(projectPath);
				if (!project) {
					await focusProjectsStudio();
					return;
				}
				const input = await vscode.window.showInputBox({
					title: `Теги для «${project.name}»`,
					prompt: 'Введите теги через запятую',
					value: project.tags.join(', '),
				});
				if (input === undefined) {
					return;
				}
				const tags = input
					.split(',')
					.map((t) => t.trim())
					.filter((t) => t.length > 0);
				projectStorage.editTags(project.name, tags);
				await projectStorage.saveAsync();
				providers.refreshStorage();
				notifyQuiet('Теги обновлены');
			}
		)
	);

	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.toggleEnabled',
			async (node?: { command?: { arguments?: unknown[] } }) => {
				const name = node?.command?.arguments?.[1] as string | undefined;
				if (!name) {
					await focusProjectsStudio();
					return;
				}
				const enabled = projectStorage.toggleEnabled(name);
				if (enabled === undefined) {
					return;
				}
				await projectStorage.saveAsync();
				providers.refreshStorage();
				const choice = await vscode.window.showInformationMessage(
					enabled ? `Проект «${name}» включён.` : `Проект «${name}» скрыт.`,
					'Отмена'
				);
				if (choice === 'Отмена') {
					projectStorage.toggleEnabled(name);
					await projectStorage.saveAsync();
					providers.refreshStorage();
				}
			}
		)
	);

	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.addToFavorites',
			async (
				node?: { command?: { arguments?: unknown[] }; label?: string; root?: string; name?: string } | string,
				nameArg?: string
			) => {
				const { projectPath, projectName } = extractProjectCommandArgs(node, nameArg);
				if (!projectPath) {
					await focusProjectsStudio();
					return;
				}
				const name = projectName || path.basename(projectPath);
				if (projectStorage.existsWithRootPath(projectPath)) {
					void vscode.window.showInformationMessage('Проект уже в избранном.');
					return;
				}
				if (projectStorage.exists(name)) {
					void vscode.window.showInformationMessage(`В избранном уже есть проект «${name}».`);
					return;
				}
				stack.push(name);
				projectStorage.push(name, expandHomePath(projectPath));
				await projectStorage.saveAsync();
				providers.refreshStorage();
				notifyQuiet('Проект добавлен в избранное');
			}
		)
	);

	const viewAsListKey = '1c-agy-tools.projects.viewAsList';
	const viewAsList = context.globalState.get<boolean>(viewAsListKey, true);
	void vscode.commands.executeCommand('setContext', '1c-agy-tools.projects.viewAsList', viewAsList);

	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.viewAsList', async () => {
			await context.globalState.update(viewAsListKey, true);
			void vscode.commands.executeCommand('setContext', '1c-agy-tools.projects.viewAsList', true);
			providers.refreshStorage();
			await focusProjectsStudio();
		}),
		vscode.commands.registerCommand('1c-agy-tools.projects.viewAsTags', async () => {
			await context.globalState.update(viewAsListKey, false);
			void vscode.commands.executeCommand('setContext', '1c-agy-tools.projects.viewAsList', false);
			providers.refreshStorage();
			await focusProjectsStudio();
		})
	);

	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.sortByName', async () => {
			await config.update('projects.sortList', 'Name', vscode.ConfigurationTarget.Global);
			providers.refreshStorage();
			await focusProjectsStudio();
		}),
		vscode.commands.registerCommand('1c-agy-tools.projects.sortByPath', async () => {
			await config.update('projects.sortList', 'Path', vscode.ConfigurationTarget.Global);
			providers.refreshStorage();
			await focusProjectsStudio();
		})
	);

	disposables.push(
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('1c-agy-tools.projects.sortList')) {
				providers.refreshStorage();
			}
		})
	);

	return disposables;
}

/**
 * Регистрирует команды «1С: Проект» (`1c-agy-tools.project.*`).
 */
export function registerWorkspaceProjectCommands(
	source: WorkspaceProjectsSource,
	showNoProjects: () => void,
	options: RegisterWorkspaceProjectCommandsOptions = {}
): vscode.Disposable[] {
	const targetRoot = (arg: unknown): string | undefined => rootArgument(arg) ?? source.selectedRoot();

	const runProjectAction = async (arg: unknown, fn: (root: string) => Promise<void> | void): Promise<void> => {
		const root = targetRoot(arg);
		if (root === undefined) {
			showNoProjects();
			return;
		}
		await runWithProject(root, () => fn(root));
	};

	return [
		vscode.commands.registerCommand('1c-agy-tools.project.select', async (arg?: unknown, opts?: unknown) => {
			const root = rootArgument(arg);
			const agent = wantsResult([arg, opts]);
			if (root === undefined) {
				if (agent) {
					return selectionFailure('Передайте корень проекта в параметре root.', source);
				}
				await focusProjectsStudio();
				return undefined;
			}
			const result = await selectProjectByRoot(source, root);
			if (!result.success && !agent) {
				void vscode.window.showErrorMessage(result.stderr);
			}
			return result;
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.makeCurrent', async (arg?: unknown) => {
			const root = rootArgument(arg);
			if (root !== undefined) {
				await source.selectProject(root);
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.list', async (arg?: unknown, opts?: unknown) => {
			if (wantsResult([arg, opts])) {
				return listProjectsResult(source);
			}
			await focusProjectsStudio();
			return undefined;
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.initialize', (arg?: unknown, opts?: unknown) =>
			initializeProjectCommand(source, arg, opts)
		),
		vscode.commands.registerCommand('1c-agy-tools.project.separateConfiguration', async (arg?: unknown) => {
			const root = rootArgument(arg);
			if (root !== undefined) {
				await initializeProjectInteractive(source, root);
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.openInNewWindow', async (arg?: unknown) => {
			const root = targetRoot(arg);
			if (root !== undefined) {
				await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(root), {
					forceNewWindow: true,
				});
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.revealInExplorer', async (arg?: unknown) => {
			const root = targetRoot(arg);
			if (root !== undefined) {
				await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(root));
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.openTerminal', async (arg?: unknown) => {
			const root = targetRoot(arg);
			if (root !== undefined) {
				await vscode.commands.executeCommand('workbench.action.terminal.newWithCwd', { cwd: root });
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.copyPath', async (arg?: unknown) => {
			const root = targetRoot(arg);
			if (root !== undefined) {
				await vscode.env.clipboard.writeText(root);
				notifyQuiet('Путь проекта скопирован');
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.project.refresh', () => source.refresh()),
		vscode.commands.registerCommand(
			'1c-agy-tools.project.compare',
			async (arg?: unknown, selectedArgs?: unknown) => {
				const treeSelection = options.treeView?.selection ?? [];
				const rawItems: readonly unknown[] =
					Array.isArray(selectedArgs) && selectedArgs.length > 0
						? selectedArgs
						: treeSelection.length >= 2 &&
							  (arg === undefined || treeSelection.includes(arg as WorkspaceProjectsNode))
							? treeSelection
							: arg !== undefined
								? [arg]
								: treeSelection;

				const targets = resolveCompareTargetsFromSelection(rawItems);
				if (targets.length > 3) {
					void vscode.window.showWarningMessage('Для сравнения и объединения выберите не более 3 проектов.');
					return;
				}
				if (targets.length === 0) {
					const fallbackRoot = source.selectedRoot();
					const args: CompareOpenArgs = fallbackRoot
						? (buildCompareOpenArgs([{ root: fallbackRoot }]) ?? { mode: 'twoWay' })
						: { mode: 'twoWay' };
					await vscode.commands.executeCommand(COMPARE_OPEN_COMMAND, args);
					return;
				}
				const snapshot = source.snapshotNow();
				const knownProjects = snapshot.complete ? snapshot.projects : await source.listProjects();
				const isInWindow = (root: string): boolean => knownProjects.some((p) => sameProjectRoot(p.root, root));
				const compareArgs = buildCompareOpenArgs(targets, isInWindow);
				if (compareArgs) {
					await vscode.commands.executeCommand(COMPARE_OPEN_COMMAND, compareArgs);
				}
			}
		),
		vscode.commands.registerCommand('1c-agy-tools.project.linkInfobase', (arg?: unknown) =>
			runProjectAction(arg, (root) => linkProjectToInfobaseInteractive(root, options.refreshView))
		),
		vscode.commands.registerCommand('1c-agy-tools.project.updateInfobase', (arg?: unknown) =>
			runProjectAction(arg, async (root) => {
				const [allCommands, linked] = await Promise.all([
					vscode.commands.getCommands(true),
					defaultLinkedInfobase(root),
				]);
				if (allCommands.includes('1c-agy-tools.infobaseList.updateFromProject')) {
					await vscode.commands.executeCommand('1c-agy-tools.infobaseList.updateFromProject', {
						projectRoot: root,
						...(linked ? { link: linked } : {}),
					});
					return;
				}
				await vscode.commands.executeCommand('1c-agy-tools.repoSync.updateDevIbFromEdt');
			})
		),
		vscode.commands.registerCommand('1c-agy-tools.project.runEnterprise', (arg?: unknown) =>
			runProjectAction(arg, async (root) => {
				const linked = await defaultLinkedInfobase(root);
				await vscode.commands.executeCommand('1c-agy-tools.run.enterprise', {
					projectPath: root,
					...(linked
						? { ibConnection: linked.connect, ...(linked.ibUser ? { ibUser: linked.ibUser } : {}) }
						: {}),
				});
			})
		),
		vscode.commands.registerCommand('1c-agy-tools.project.runDesigner', (arg?: unknown) =>
			runProjectAction(arg, async (root) => {
				const linked = await defaultLinkedInfobase(root);
				await vscode.commands.executeCommand('1c-agy-tools.run.designer', {
					projectPath: root,
					...(linked
						? { ibConnection: linked.connect, ...(linked.ibUser ? { ibUser: linked.ibUser } : {}) }
						: {}),
				});
			})
		),
		vscode.commands.registerCommand('1c-agy-tools.project.validateEdt', (arg?: unknown) =>
			runProjectAction(arg, async () => {
				await vscode.commands.executeCommand('1c-agy-tools.edt.validate');
			})
		),
		vscode.commands.registerCommand('1c-agy-tools.project.openProperties', (arg?: unknown) =>
			runProjectAction(arg, async (root) => {
				const layout = await resolveProjectLayout(root).catch(() => undefined);
				const target = layout?.configuration ?? layout?.extensions[0];
				if (!target) {
					void vscode.window.showWarningMessage(
						'У выбранного проекта не найдена конфигурация или расширение.'
					);
					return;
				}
				const entryFile = sourceEntry(target);
				if (target.format === 'edt') {
					await vscode.commands.executeCommand(
						'1c-agy-tools.metadata.openProperties',
						vscode.Uri.file(entryFile)
					);
					return;
				}
				const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(entryFile));
				await vscode.window.showTextDocument(doc);
			})
		),
	];
}

/**
 * Инициализирует базовые зависимости фичи «1С: Проекты» без блокирующего `sync_fs`.
 */
export function registerProjectsBootstrap(context: vscode.ExtensionContext): ProjectsBootstrap {
	const oneCLocator = new OneCLocator(context);
	const projectsConfig = vscode.workspace.getConfiguration('1c-agy-tools');
	const projectsLocation = projectsConfig.get<string>('projects.path.storage', '');
	const projectFilePath = getProjectsFilePath(projectsLocation, context);
	const projectStorage = new ProjectStorage(projectFilePath);
	const storageReady = projectStorage.loadAsync().then((loadError) => {
		if (!loadError) {
			return;
		}
		void vscode.window
			.showErrorMessage(
				'Ошибка загрузки projects.json',
				{ modal: true, detail: loadError },
				{ title: 'Открыть файл' }
			)
			.then((choice) => {
				if (choice?.title === 'Открыть файл') {
					void vscode.commands.executeCommand('1c-agy-tools.projects.editProjects');
				}
			});
	});

	const stack = new ProjectsStack(
		(k) => context.globalState.get(k),
		(k, v) => context.globalState.update(k, v)
	);
	const kinds = new ProjectKinds(context.globalState);
	context.subscriptions.push(kinds);

	return {
		oneCLocator,
		projectStorage,
		stack,
		kinds,
		projectFilePath,
		storageReady,
	};
}

/**
 * Регистрирует команды «1С: Проект» и отслеживание привязок ИБ рабочей области.
 */
export function registerWorkspaceProjectsFeature(
	context: vscode.ExtensionContext,
	showNoProjects: () => void,
	options?: RegisterWorkspaceProjectsFeatureOptions
): void {
	const source = workspaceProjectsSource();
	const runtime = ProjectRuntimeContext.getInstance(context);
	const refreshView = (): void => {
		options?.onRefreshView?.();
	};
	const linksPattern = `**/${AGT_INFOBASE_LINKS_REL_PATH.replace(/\\/g, '/')}`;
	const linksWatcher = vscode.workspace.createFileSystemWatcher(linksPattern);

	context.subscriptions.push(
		linksWatcher,
		linksWatcher.onDidCreate(refreshView),
		linksWatcher.onDidChange(refreshView),
		linksWatcher.onDidDelete(refreshView),
		runtime.onDidChangeActiveEnvironment(refreshView),
		runtime.onDidChangeRuntimeState(refreshView),
		...registerWorkspaceProjectCommands(source, showNoProjects, {
			refreshView,
		})
	);
}

/**
 * Регистрирует runtime-часть фичи «1С: Проекты» (Studio-панель, команды, реакция на изменения).
 */
export async function registerProjectsRuntime(
	params: RegisterProjectsRuntimeParams
): Promise<RegisterProjectsRuntimeResult> {
	const {
		context,
		projectStorage,
		oneCLocator,
		kinds,
		stack,
		projectFilePath,
		storageReady,
		onArtifactsExcludeChanged,
		onBindRefreshView,
	} = params;

	if (storageReady) {
		await storageReady;
	}

	const studioView = new ProjectsStudioViewProvider(
		context,
		workspaceProjectsSource(),
		projectStorage,
		oneCLocator,
		stack
	);
	const studioRegistration = vscode.window.registerWebviewViewProvider(PROJECTS_STUDIO_VIEW_ID, studioView, {
		webviewOptions: { retainContextWhenHidden: true },
	});
	onBindRefreshView?.(() => {
		void studioView.refresh();
	});

	context.subscriptions.push(studioView, studioRegistration);

	const refreshTarget = createProjectsViewRefreshTarget(studioView, kinds);

	registerProjectsDecoration(context);
	showStatusBar(projectStorage, oneCLocator);
	const onProjectsChanged = (): void => {
		showStatusBar(projectStorage, oneCLocator);
		void studioView.refresh();
	};
	context.subscriptions.push(
		vscode.workspace.onDidChangeWorkspaceFolders(() => {
			showStatusBar(projectStorage, oneCLocator);
			void studioView.refresh();
		}),
		...registerWorkspaceProjectHooksForStudio(onProjectsChanged, kinds, () => {
			void studioView.refresh();
		})
	);

	const projectsCommandDisposables = registerProjectsCommands(
		context,
		projectStorage,
		oneCLocator,
		refreshTarget,
		stack
	);
	registerFlatEdtMigrationCommand(context, () => studioView.refresh());

	void oneCLocator
		.locateProjects()
		.then(() => {
			showStatusBar(projectStorage, oneCLocator);
			void studioView.refresh();
		})
		.catch((err) => {
			log.error(`Ошибка при загрузке списка проектов 1С: ${String(err)}`);
		});

	const projectsDir = path.dirname(projectFilePath);
	const projectsFileName = path.basename(projectFilePath);
	if (projectsDir && projectsFileName) {
		const projectsWatcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.file(projectsDir), projectsFileName)
		);
		const reloadFavorites = (): void => {
			void projectStorage.loadAsync().then(() => {
				showStatusBar(projectStorage, oneCLocator);
				void studioView.refresh();
			});
		};
		context.subscriptions.push(
			projectsWatcher,
			projectsWatcher.onDidCreate(reloadFavorites),
			projectsWatcher.onDidChange(reloadFavorites),
			projectsWatcher.onDidDelete(reloadFavorites)
		);
	}

	const onProjectsConfigChange = vscode.workspace.onDidChangeConfiguration((e) => {
		if (e.affectsConfiguration('1c-agy-tools.projects')) {
			void oneCLocator.refreshProjects(true).then(() => {
				showStatusBar(projectStorage, oneCLocator);
				void studioView.refresh();
			});
		}
		if (
			e.affectsConfiguration('1c-agy-tools.projects.showProjectNameInStatusBar') ||
			e.affectsConfiguration('1c-agy-tools.projects.openInNewWindowWhenClickingInStatusBar')
		) {
			showStatusBar(projectStorage, oneCLocator);
		}
		if (e.affectsConfiguration('1c-agy-tools.artifacts.exclude')) {
			onArtifactsExcludeChanged?.();
		}
	});

	return { projectsCommandDisposables, onProjectsConfigChange };
}

function registerWorkspaceProjectHooksForStudio(
	onProjectsChanged: () => void,
	kinds: ProjectKinds,
	onKindChanged: () => void
): vscode.Disposable[] {
	const source = workspaceProjectsSource();
	return [
		source.onDidChangeProjects(onProjectsChanged),
		source.onDidChangeCurrentProject(onProjectsChanged),
		kinds.onDidChange(onKindChanged),
	];
}
