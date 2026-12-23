/**
 * Регистрация команд модуля «1С: Проекты».
 * @module projects/commands
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { OneCLocator } from './oneCLocator';
import type { ProjectKinds } from './projectKinds';
import {
	buildProjectSolutionsModel,
	decideProjectOpenAction,
	solutionPathKey,
	type WindowSolutionTarget,
} from './projectSolutionsModel';
import {
	ProjectStorage,
	ProjectsStack,
	getProjectsFilePath,
	expandHomePath,
	pickProjects,
	openPickedProject,
	pickFavoritesToConfigure,
	pickTags,
	showStatusBar,
	canSwitchOnActiveWindow,
	shouldOpenInNewWindow,
	InvocationSource,
} from './index';
import { notifyQuiet } from '../../shared/notify';
import { currentRoot, outsideProject, projectByRoot, projectDisplayName } from '../../shared/workspaceProjects';
import { workspaceProjectsSource } from './workspaceProjectsSource';

/** Целевой интерфейс обновления панели проектов (совместим с legacy TreeView и Studio WebviewView). */
export interface ProjectsViewRefreshTarget {
	readonly kinds: ProjectKinds;
	refreshStorage(): void;
	refreshAll(): void;
	updateStorageTitle(): void;
	updateAutodetectTitle(): void;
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

/**
 * Регистрирует команды панели «1С: Проекты».
 * @param context — контекст расширения
 * @param projectStorage — хранилище избранного
 * @param locator — локатор проектов (autodetect)
 * @param providers — провайдеры панели проектов
 * @param stack — стек недавних проектов
 * @returns массив disposable для отписки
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

	// Внутренняя команда открытия / переключения проекта (без ложного диалога сохранения workspace).
	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.open',
			async (arg1: vscode.TreeItem | string | { root?: string; name?: string }, arg2?: string) => {
				const { projectPath, projectName } = extractProjectCommandArgs(arg1, arg2);
				if (!projectPath) {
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
					// Запасной вариант, если проект в окне не найден напрямую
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

	// Открыть в новом окне (inline-иконка + контекстное меню). Принимает node или (path, name).
	disposables.push(
		vscode.commands.registerCommand(
			'1c-agy-tools.projects.openInNewWindow',
			async (arg1: vscode.TreeItem | string | { root?: string; name?: string }, arg2?: string) => {
				const { projectPath, projectName } = extractProjectCommandArgs(arg1, arg2);
				if (!projectPath) {
					return;
				}
				stack.push(projectName);
				const uri = vscode.Uri.file(expandHomePath(projectPath));
				const openNew = shouldOpenInNewWindow(true, InvocationSource.SideBar);
				await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: openNew });
			}
		)
	);

	// Настройки проектов (контекстное открытие: фильтр по расширению + projects)
	disposables.push(
	);

	// Настроить избранное (QuickPick с флажками)
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.configureFavorites', async () => {
			const changed = await pickFavoritesToConfigure(projectStorage, locator, stack, providers.kinds);
			if (changed) {
				providers.refreshStorage();
				notifyQuiet('Избранное обновлено');
			}
		})
	);

	// List Open
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.listOpen', async () => {
			const pick = await pickProjects(
				projectStorage,
				locator,
				false,
				InvocationSource.Palette,
				stack,
				context,
				windowProjects,
				providers.kinds
			);
			await openPickedProject(pick, false, InvocationSource.Palette, stack, context, windowProjects);
		})
	);

	// List New Window
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.listNewWindow', async () => {
			const pick = await pickProjects(
				projectStorage,
				locator,
				true,
				InvocationSource.Palette,
				stack,
				context,
				windowProjects,
				providers.kinds
			);
			await openPickedProject(pick, true, InvocationSource.Palette, stack, context, windowProjects);
		})
	);

	// Save Project
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.saveProject', async (node?: { command?: { arguments?: unknown[] }; label?: string }) => {
			let rootPath: string;
			let suggestedName: string;

			if (node?.command?.arguments) {
				rootPath = node.command.arguments[0] as string;
				suggestedName = (node.label as string) ?? path.basename(rootPath);
			} else {
				const root = outsideProject(currentRoot);
				if (root === undefined) {
					void vscode.window.showInformationMessage('Откройте папку проекта 1С (DT-INF/PROJECT.PMF, Configuration.xml или .agt/infobase-links.json).');
					return;
				}
				rootPath = root;
				const project = projectByRoot(root);
				suggestedName = project ? projectDisplayName(project) : path.basename(root) || root;
			}

			const input = vscode.window.createInputBox();
			input.title = 'Сохранить проект';
			input.prompt = 'Имя проекта';
			input.placeholder = 'Введите имя проекта';
			input.value = suggestedName;

			const tagsButton: vscode.QuickInputButton = {
				iconPath: new vscode.ThemeIcon('tag'),
				tooltip: 'Выбрать теги',
			};
			input.buttons = [tagsButton];

			let selectedTags: string[] | undefined;

			input.onDidChangeValue(() => {
				input.validationMessage = undefined;
			});
			input.onDidAccept(async () => {
				const name = input.value.trim();
				if (!name) {
					input.validationMessage = 'Введите имя проекта';
					return;
				}
				if (projectStorage.exists(name)) {
					const update = await vscode.window.showInformationMessage('Проект уже существует!', 'Обновить', 'Отмена');
					if (update !== 'Обновить') {
						input.hide();
						return;
					}
					stack.push(name);
					projectStorage.updateRootPath(name, rootPath);
					if (selectedTags) {
						projectStorage.editTags(name, selectedTags);
					}
				} else {
					stack.push(name);
					projectStorage.push(name, rootPath);
					if (selectedTags) {
						projectStorage.editTags(name, selectedTags);
					}
				}
				projectStorage.save();
				providers.refreshStorage();
				showStatusBar(projectStorage, locator, name);
				notifyQuiet('Проект сохранён!');
				input.hide();
			});

			input.onDidTriggerButton(async (btn) => {
				if (btn !== tagsButton) {return;}
				const tags = await pickTags(projectStorage, selectedTags ?? [], {
					useDefaultTags: true,
					useNoTagsDefined: false,
					allowAddingNewTags: true,
				});
				if (tags) {
					selectedTags = tags;
					input.prompt = tags.length > 0 ? `Теги: ${tags.join(', ')}` : 'Имя проекта';
				}
			});

			input.onDidHide(() => input.dispose());
			input.show();
		})
	);

	// Edit Projects
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.editProjects', () => {
			if (fs.existsSync(projectFilePath)) {
				void vscode.workspace.openTextDocument(projectFilePath).then((doc) => {
					void vscode.window.showTextDocument(doc);
				});
			} else {
				void vscode.window
					.showErrorMessage(
						'Нет сохранённых проектов. Откройте папку и нажмите «Сохранить проект». Редактировать вручную?',
						'Да'
					)
					.then((choice) => {
						if (choice === 'Да') {
							projectStorage.push('Новый проект', 'C:\\путь\\к\\проекту');
							projectStorage.save();
							providers.refreshStorage();
							void vscode.commands.executeCommand('1c-agy-tools.projects.editProjects');
						}
					});
			}
		})
	);

	// Filter by Tag
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.filterByTag', async () => {
			const filterByTags = context.globalState.get<string[]>('1c-agy-tools.projects.filterByTags', []);
			const tags = await pickTags(projectStorage, filterByTags, {
				useDefaultTags: false,
				useNoTagsDefined: true,
			});
			if (tags) {
				await context.globalState.update('1c-agy-tools.projects.filterByTags', tags);
				providers.refreshStorage();
			}
		})
	);

	// Refresh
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

	// Add to Workspace
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.addToWorkspace', (node?: { command?: { arguments?: unknown[] }; root?: string; name?: string } | string) => {
			const { projectPath } = extractProjectCommandArgs(node);
			if (projectPath) {
				const uri = vscode.Uri.file(expandHomePath(projectPath));
				const count = vscode.workspace.workspaceFolders?.length ?? 0;
				void vscode.workspace.updateWorkspaceFolders(count, 0, { uri });
			} else {
				void pickProjects(projectStorage, locator, false, InvocationSource.SideBar, stack, context, undefined, providers.kinds).then(
					async (pick) => {
						if (pick) {
							const uri = vscode.Uri.file(expandHomePath(pick.item.rootPath));
							const count = vscode.workspace.workspaceFolders?.length ?? 0;
							void vscode.workspace.updateWorkspaceFolders(count, 0, { uri });
						}
					}
				);
			}
		})
	);

	// Reveal in Explorer / Finder / File Manager (одинаковая логика, разные пункты меню по платформе)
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

	// Delete Project
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.deleteProject', (node: { command?: { arguments?: unknown[] } }) => {
			const name = node?.command?.arguments?.[1] as string;
			if (name) {
				stack.pop(name);
				projectStorage.pop(name);
				projectStorage.save();
				providers.refreshStorage();
				showStatusBar(projectStorage, locator);
				notifyQuiet('Проект удалён');
			}
		})
	);

	// Rename Project
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.renameProject', (node: { command?: { arguments?: unknown[] } }) => {
			const oldName = node?.command?.arguments?.[1] as string;
			if (!oldName) {return;}
			void vscode.window
				.showInputBox({
					prompt: 'Новое имя проекта',
					placeHolder: 'Введите новое имя',
					value: oldName,
				})
				.then((newName) => {
					if (newName === undefined || newName === oldName || !newName.trim()) {return;}
					if (projectStorage.exists(newName) && newName.toLowerCase() !== oldName.toLowerCase()) {
						void vscode.window.showErrorMessage('Проект с таким именем уже существует.');
						return;
					}
					stack.rename(oldName, newName);
					projectStorage.rename(oldName, newName);
					projectStorage.save();
					providers.refreshStorage();
					showStatusBar(projectStorage, locator);
					notifyQuiet('Проект переименован');
				});
		})
	);

	// Edit Tags
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.editTags', async (node: { command?: { arguments?: unknown[] } }) => {
			const projectPath = node?.command?.arguments?.[0] as string;
			if (!projectPath) {return;}
			const project = projectStorage.existsWithRootPath(projectPath);
			if (!project) {return;}
			const tags = await pickTags(projectStorage, project.tags, {
				useDefaultTags: true,
				useNoTagsDefined: false,
			});
			if (tags) {
				projectStorage.editTags(project.name, tags);
				projectStorage.save();
				providers.refreshStorage();
				notifyQuiet('Теги обновлены');
			}
		})
	);

	// Toggle Enabled
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.toggleEnabled', (node: { command?: { arguments?: unknown[] } }) => {
			const name = node?.command?.arguments?.[1] as string;
			if (!name) {return;}
			const enabled = projectStorage.toggleEnabled(name);
			if (enabled === undefined) {return;}
			projectStorage.save();
			providers.refreshStorage();
			void vscode.window.showInformationMessage(
				enabled ? `Проект «${name}» включён.` : `Проект «${name}» скрыт.`,
				'Отмена'
			).then((choice) => {
				if (choice === 'Отмена') {
					projectStorage.toggleEnabled(name);
					projectStorage.save();
					providers.refreshStorage();
				}
			});
		})
	);

	// Add to Favorites (from All projects view)
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.addToFavorites', (node?: { command?: { arguments?: unknown[] }; label?: string; root?: string; name?: string } | string, nameArg?: string) => {
			const { projectPath, projectName } = extractProjectCommandArgs(node, nameArg);
			if (!projectPath) {return;}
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
			projectStorage.save();
			providers.refreshStorage();
			notifyQuiet('Проект добавлен в избранное');
		})
	);

	// View as List / View as Tags
	const viewAsListKey = '1c-agy-tools.projects.viewAsList';
	const viewAsList = context.globalState.get<boolean>(viewAsListKey, true);
	void vscode.commands.executeCommand('setContext', '1c-agy-tools.projects.viewAsList', viewAsList);

	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.viewAsList', () => {
			context.globalState.update(viewAsListKey, true);
			void vscode.commands.executeCommand('setContext', '1c-agy-tools.projects.viewAsList', true);
			providers.refreshStorage();
		}),
		vscode.commands.registerCommand('1c-agy-tools.projects.viewAsTags', () => {
			context.globalState.update(viewAsListKey, false);
			void vscode.commands.executeCommand('setContext', '1c-agy-tools.projects.viewAsList', false);
			providers.refreshStorage();
		})
	);

	// Sort by (только Name и Path — enablement через config в package.json)
	disposables.push(
		vscode.commands.registerCommand('1c-agy-tools.projects.sortByName', async () => {
			await config.update('projects.sortList', 'Name', vscode.ConfigurationTarget.Global);
			providers.refreshStorage();
		}),
		vscode.commands.registerCommand('1c-agy-tools.projects.sortByPath', async () => {
			await config.update('projects.sortList', 'Path', vscode.ConfigurationTarget.Global);
			providers.refreshStorage();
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
