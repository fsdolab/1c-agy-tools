/**
 * Хост регистрации представлений и команд панелей «1С: Инструменты»,
 * «Профиль запуска», «1С: Служебные файлы», помощи и настроек.
 *
 * Все команды регистрируются прямыми литеральными строковыми идентификаторами
 * для статической сверки манифеста (`0 *Sync(` вызовов).
 *
 * @module tools/toolsFeatureHost
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { inCurrentProject } from '../../commands/commandExecutor';
import {
	editWorkspaceLaunchConfigurations,
	editWorkspaceTasks,
	runWorkspaceTask,
} from '../../commands/workspaceTasksHandlers';
import { type Pipeline, readPipelines } from '../../shared/pipelines/pipelineEngine';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { collectEnvironmentSummary, formatEnvironmentSummary } from '../../shared/runtime/environmentDiagnostics';
import { logger, notifyQuiet } from '../../shared/runtime/structuredLogger';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import { showWorkspaceRequired, withWorkspaceTrust } from '../../shared/workspace/projectContextAdapter';
import { LaunchProfileViewProvider } from '../launch/launchEnvironmentHost';
import { bindProjectDescription } from '../projects/projectRegistryStore';
import { openServiceFile, ServiceFilesTreeProvider } from '../serviceFiles/serviceFilesTreeProvider';
import { showTextTask } from '../tasks/platformTask';
import { formatProfileLinks, profileLinks } from '../testing/core/testPlanScheduler';
import {
	favoriteKey,
	favoritesFromElsewhere,
	getFavorites,
	getHiddenToolGroups,
	getHideableToolGroups,
	getPickableCommandsByGroup,
	mergeFavorites,
	openExtensionSettings,
	setFavorites,
	setHiddenToolGroups,
	syncHiddenToolGroupsContext,
	type FavoriteEntry,
	type PickableCommandGroup,
	type TreeProjectTrait,
} from './toolsModel';
import {
	PlatformTreeDataProvider,
	PlatformTreeItem,
	TREE_GROUP_EXPANDED_STATE_KEY,
} from './toolsTreeProvider';

const uiLog = logger.scope('ui');
const helpLog = logger.scope('help');

export const PROJECT_GITHUB_REPO = 'https://github.com/fsdolab/1c-agy-tools';

export interface MainTreeViewRegistration {
	treeDataProvider: PlatformTreeDataProvider;
}

export interface RegisterMainTreeCommandsParams {
	context: vscode.ExtensionContext;
	treeDataProvider: PlatformTreeDataProvider;
	isProjectRef: { current: boolean };
	showNot1CProjectMessage: () => void;
}

type FavoritesSelectableItem = vscode.QuickPickItem & {
	command: string;
	title: string;
	groupLabel: string;
	sectionType: string;
	arguments?: unknown[];
};

type GroupVisibilityItem = vscode.QuickPickItem & {
	sectionType: string;
};

/** Аргументы запуска цепочки из избранного. */
export function pipelineRunArguments(pipelineId: string): unknown[] {
	return [{ pipeline: pipelineId }];
}

/** Пункты выбора цепочек проекта в настройке избранного. */
export function buildPipelineFavoriteItems(
	pipelines: Pipeline[],
	favoriteKeys: Set<string>
): vscode.QuickPickItem[] {
	if (pipelines.length === 0) {
		return [];
	}
	const items: vscode.QuickPickItem[] = [
		{ label: 'Автоматизация', kind: vscode.QuickPickItemKind.Separator },
	];
	for (const pipeline of pipelines) {
		const command = '1c-agy-tools.pipelines.run';
		const args = pipelineRunArguments(pipeline.id);
		items.push({
			label: `▶️ ${pipeline.name}`,
			description: command,
			picked: favoriteKeys.has(`${command}|${JSON.stringify(args)}`),
			command,
			title: pipeline.name,
			groupLabel: 'Автоматизация',
			sectionType: 'pipelines',
			arguments: args,
		} as FavoritesSelectableItem);
	}
	return items;
}

async function buildFavoritesQuickPickItems(
	favoriteKeys: Set<string>,
	traits: ReadonlySet<TreeProjectTrait>
): Promise<vscode.QuickPickItem[]> {
	const groups: PickableCommandGroup[] = getPickableCommandsByGroup(traits);
	const items: vscode.QuickPickItem[] = [];

	for (const group of groups) {
		items.push({ label: group.groupLabel, kind: vscode.QuickPickItemKind.Separator });
		for (const command of group.commands) {
			items.push({
				label: command.treeLabel,
				description: command.command,
				picked: favoriteKeys.has(`${command.command}|[]`),
				command: command.command,
				title: command.title,
				groupLabel: group.groupLabel,
				sectionType: group.sectionType,
			} as FavoritesSelectableItem);
		}
	}

	const workspaceRoot = ProjectRuntimeContext.getInstance().getWorkspaceRoot();
	if (workspaceRoot) {
		items.push(...buildPipelineFavoriteItems(await readPipelines(workspaceRoot), favoriteKeys));
	}

	return items;
}

function toFavoriteEntries(selected: readonly vscode.QuickPickItem[]): FavoriteEntry[] {
	return (selected as FavoritesSelectableItem[])
		.filter((item) => item.command !== undefined)
		.map((item) => ({
			command: item.command,
			title: item.title,
			groupLabel: item.groupLabel,
			sectionType: item.sectionType,
			arguments: item.arguments,
		}));
}

/**
 * Регистрирует деревья «1С: Инструменты», «Профиль запуска» и «1С: Служебные файлы».
 */
export function registerMainTreeView(context: vscode.ExtensionContext): MainTreeViewRegistration {
	const treeDataProvider = new PlatformTreeDataProvider(context.extensionUri, context);
	const treeView = vscode.window.createTreeView('1c-agy-tools-tools-commands', {
		treeDataProvider,
		showCollapseAll: true,
	});

	const runtime = ProjectRuntimeContext.getInstance(context);
	const launchProfileProvider = new LaunchProfileViewProvider(runtime);
	const profileTreeView = vscode.window.createTreeView('1c-agy-tools-tools-profile', {
		treeDataProvider: launchProfileProvider,
		showCollapseAll: false,
	});

	const serviceFilesProvider = new ServiceFilesTreeProvider(runtime);
	const serviceFilesView = vscode.window.createTreeView('1c-agy-tools-service-files-tree', {
		treeDataProvider: serviceFilesProvider,
		showCollapseAll: true,
	});

	const serviceFilesCheck = vscode.commands.registerCommand('1c-agy-tools.serviceFiles.checkLinks', async () => {
		const root = currentRoot();
		if (!root) {
			showWorkspaceRequired();
			return;
		}
		const links = await profileLinks(root);
		await showTextTask(
			'Проверить связи',
			formatProfileLinks('.agt/infobase-links.json', links),
			root,
			links.every((link) => link.ok) ? 0 : 1
		);
	});

	const serviceFilesRefresh = vscode.commands.registerCommand('1c-agy-tools.serviceFiles.refresh', () => {
		serviceFilesProvider.refresh();
		notifyQuiet('Дерево обновлено');
	});

	const serviceFilesOpen = vscode.commands.registerCommand('1c-agy-tools.serviceFiles.open', (element?: unknown) =>
		openServiceFile(element)
	);

	const serviceFilesReveal = vscode.commands.registerCommand(
		'1c-agy-tools.serviceFiles.revealInTree',
		async (uri?: vscode.Uri) => {
			const target = uri ?? vscode.window.activeTextEditor?.document.uri;
			await vscode.commands.executeCommand('1c-agy-tools-service-files-tree.focus');
			if (!target || target.scheme !== 'file') {
				return;
			}
			const root = currentRoot();
			if (!root) {
				return;
			}
			const relPath = path.relative(root, target.fsPath).replace(/\\/g, '/');
			const node = await serviceFilesProvider.nodeFor(relPath);
			if (node) {
				await serviceFilesView.reveal(node, { select: true, focus: true, expand: true });
			}
		}
	);

	const saveGroupExpandedState = (element: unknown, expanded: boolean): void => {
		if (!(element instanceof PlatformTreeItem) || !element.groupId) {
			return;
		}
		const state = context.globalState.get<Record<string, boolean>>(TREE_GROUP_EXPANDED_STATE_KEY) ?? {};
		state[element.groupId] = expanded;
		void context.globalState.update(TREE_GROUP_EXPANDED_STATE_KEY, state);
	};

	context.subscriptions.push(
		treeView,
		treeDataProvider,
		bindProjectDescription(treeView),
		launchProfileProvider,
		profileTreeView,
		serviceFilesProvider,
		serviceFilesCheck,
		serviceFilesRefresh,
		serviceFilesOpen,
		serviceFilesReveal,
		serviceFilesView,
		treeView.onDidExpandElement((event) => saveGroupExpandedState(event.element, true)),
		treeView.onDidCollapseElement((event) => saveGroupExpandedState(event.element, false)),
		serviceFilesView.onDidExpandElement((event) => serviceFilesProvider.rememberExpanded(event.element, true)),
		serviceFilesView.onDidCollapseElement((event) => serviceFilesProvider.rememberExpanded(event.element, false))
	);

	return { treeDataProvider };
}

/**
 * Регистрирует команды главного дерева «1С: Инструменты».
 */
export function registerMainTreeCommands(params: RegisterMainTreeCommandsParams): vscode.Disposable[] {
	const { context, treeDataProvider, isProjectRef, showNot1CProjectMessage } = params;

	const refreshCommand = vscode.commands.registerCommand(
		'1c-agy-tools.tools.refresh',
		(options?: { silent?: boolean }) => {
			if (!isProjectRef.current) {
				showNot1CProjectMessage();
				return;
			}
			treeDataProvider.refresh();
			if (options?.silent) {
				uiLog.debug('Дерево обновлено');
				return;
			}
			notifyQuiet('Дерево обновлено');
		}
	);

	const launchViewCommand = vscode.commands.registerCommand('1c-agy-tools.tasks.view', () => {
		if (!isProjectRef.current) {
			showNot1CProjectMessage();
			return;
		}
		treeDataProvider.refresh();
	});

	const launchRunCommand = vscode.commands.registerCommand(
		'1c-agy-tools.tasks.run',
		withWorkspaceTrust(
			'1c-agy-tools.tasks.run',
			inCurrentProject(async (taskLabel: string) => {
				if (!isProjectRef.current) {
					showNot1CProjectMessage();
					return;
				}
				await runWorkspaceTask(taskLabel);
			})
		)
	);

	const launchEditCommand = vscode.commands.registerCommand(
		'1c-agy-tools.tasks.edit',
		inCurrentProject(() => {
			if (!isProjectRef.current) {
				showNot1CProjectMessage();
				return;
			}
			void editWorkspaceTasks();
		})
	);

	const fileOpenCommand = vscode.commands.registerCommand(
		'1c-agy-tools.file.open',
		async (filePath: string) => {
			if (!isProjectRef.current) {
				showNot1CProjectMessage();
				return;
			}
			const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
			await vscode.window.showTextDocument(doc);
		}
	);

	const launchEditConfigurationsCommand = vscode.commands.registerCommand(
		'1c-agy-tools.launch.editConfigurations',
		inCurrentProject(() => {
			if (!isProjectRef.current) {
				showNot1CProjectMessage();
				return;
			}
			void editWorkspaceLaunchConfigurations();
		})
	);

	const onWorkspaceTasksSave = vscode.workspace.onDidSaveTextDocument((document) => {
		if (!isProjectRef.current) {
			return;
		}
		const folder = vscode.workspace.getWorkspaceFolder(document.uri);
		if (!folder) {
			return;
		}
		const relativePath = path.relative(folder.uri.fsPath, document.uri.fsPath).split(path.sep).join('/');
		if (relativePath === '.vscode/tasks.json' || relativePath === '.vscode/launch.json') {
			treeDataProvider.refresh();
		}
	});

	const favoritesConfigureCommand = vscode.commands.registerCommand(
		'1c-agy-tools.tools.configureFavorites',
		inCurrentProject(async () => {
			if (!isProjectRef.current) {
				showNot1CProjectMessage();
				return;
			}
			const currentFavorites = getFavorites(context);
			const favoriteKeys = new Set(currentFavorites.map(favoriteKey));
			const traits = treeDataProvider.projectTraits();
			const items = await buildFavoritesQuickPickItems(favoriteKeys, traits);
			const offered = new Set(
				(items as FavoritesSelectableItem[]).filter((item) => item.command !== undefined).map(favoriteKey)
			);
			const elsewhere = favoritesFromElsewhere(currentFavorites, offered, traits);
			if (elsewhere.length > 0) {
				items.push(
					{ label: 'Из других проектов', kind: vscode.QuickPickItemKind.Separator },
					...elsewhere.map(
						(favorite) =>
							({
								label: favorite.title,
								description: favorite.groupLabel ?? favorite.command,
								picked: true,
								command: favorite.command,
								title: favorite.title,
								groupLabel: favorite.groupLabel,
								sectionType: favorite.sectionType,
								arguments: favorite.arguments,
							}) as FavoritesSelectableItem
					)
				);
				for (const favorite of elsewhere) {
					offered.add(favoriteKey(favorite));
				}
			}

			const selected = await vscode.window.showQuickPick(items, {
				canPickMany: true,
				placeHolder: 'Выберите команды для избранного (отмеченные уже в нём)',
				matchOnDescription: true,
			});
			if (selected === undefined) {
				return;
			}
			const chosen = toFavoriteEntries(selected);
			await setFavorites(context, mergeFavorites(currentFavorites, chosen, offered));
			treeDataProvider.refresh();
			uiLog.info(`Избранное обновлено: ${chosen.length} команд`);
			notifyQuiet(`Избранное обновлено: ${chosen.length} команд`);
		})
	);

	const configureGroupVisibility = async (): Promise<void> => {
		if (!isProjectRef.current) {
			showNot1CProjectMessage();
			return;
		}
		const groups = getHideableToolGroups(treeDataProvider.projectTraits());
		const hidden = getHiddenToolGroups(context);
		const items: GroupVisibilityItem[] = groups.map((group) => ({
			label: group.label,
			picked: !hidden.has(group.sectionType),
			sectionType: group.sectionType,
		}));

		const selected = await vscode.window.showQuickPick(items, {
			canPickMany: true,
			placeHolder: 'Отмеченные группы отображаются в панели «Команды»',
		});
		if (selected === undefined) {
			return;
		}
		const visible = new Set((selected as GroupVisibilityItem[]).map((item) => item.sectionType));
		const offered = new Set(groups.map((group) => group.sectionType));
		const newHidden = [
			...[...hidden].filter((sectionType) => !offered.has(sectionType)),
			...groups.map((group) => group.sectionType).filter((sectionType) => !visible.has(sectionType)),
		];
		await setHiddenToolGroups(context, newHidden);
		await syncHiddenToolGroupsContext(context);
		treeDataProvider.refresh();
		uiLog.info(`Видимость групп обновлена: скрыто ${newHidden.length}`);
	};

	const configureGroupVisibilityCommand = vscode.commands.registerCommand(
		'1c-agy-tools.tools.configureGroupVisibility',
		configureGroupVisibility
	);
	const configureGroupVisibilityActiveCommand = vscode.commands.registerCommand(
		'1c-agy-tools.tools.configureGroupVisibilityActive',
		configureGroupVisibility
	);
	void syncHiddenToolGroupsContext(context);

	return [
		refreshCommand,
		launchViewCommand,
		launchRunCommand,
		launchEditCommand,
		fileOpenCommand,
		launchEditConfigurationsCommand,
		onWorkspaceTasksSave,
		favoritesConfigureCommand,
		configureGroupVisibilityCommand,
		configureGroupVisibilityActiveCommand,
	];
}

/**
 * Регистрирует команды помощи и открытия настроек (литеральные `registerCommand`).
 */
export function registerHelpAndSettingsCommands(context: vscode.ExtensionContext): vscode.Disposable[] {
	const openCreateIssueCommand = vscode.commands.registerCommand('1c-agy-tools.help.openCreateIssue', () => {
		void vscode.env.openExternal(vscode.Uri.parse(`${PROJECT_GITHUB_REPO}/issues/new?template=bug_report.md`));
	});

	const openDocsCommand = vscode.commands.registerCommand('1c-agy-tools.help.openDocs', () => {
		void vscode.env.openExternal(vscode.Uri.parse(`${PROJECT_GITHUB_REPO}/blob/main/docs/README.md`));
	});

	const openWriteReviewCommand = vscode.commands.registerCommand('1c-agy-tools.help.openWriteReview', () => {
		void vscode.env.openExternal(vscode.Uri.parse(`${PROJECT_GITHUB_REPO}/discussions`));
	});

	const openSponsorCommand = vscode.commands.registerCommand('1c-agy-tools.help.openSponsor', () => {
		void vscode.env.openExternal(vscode.Uri.parse(`${PROJECT_GITHUB_REPO}/blob/main/docs/pro-modules.md`));
	});

	const copyEnvironmentSummaryCommand = vscode.commands.registerCommand(
		'1c-agy-tools.help.copyEnvironmentSummary',
		async () => {
			try {
				const text = formatEnvironmentSummary(await collectEnvironmentSummary(context));
				await vscode.env.clipboard.writeText(text);
				notifyQuiet('Сводка скопирована');
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				helpLog.error(`не удалось скопировать сводку окружения: ${message}`);
				void vscode.window.showWarningMessage('Не удалось скопировать сводку');
			}
		}
	);

	const settingsOpenProjectsCommand = vscode.commands.registerCommand('1c-agy-tools.projects.openSettings', () =>
		openExtensionSettings()
	);
	const settingsOpenToolsCommand = vscode.commands.registerCommand('1c-agy-tools.tools.openSettings', () =>
		openExtensionSettings()
	);
	const settingsOpenTodoCommand = vscode.commands.registerCommand('1c-agy-tools.todo.openSettings', () =>
		openExtensionSettings()
	);
	const settingsOpenArtifactsCommand = vscode.commands.registerCommand('1c-agy-tools.artifacts.openSettings', () =>
		openExtensionSettings()
	);
	const settingsOpenMetadataCommand = vscode.commands.registerCommand('1c-agy-tools.metadata.openSettings', () =>
		openExtensionSettings()
	);

	return [
		openCreateIssueCommand,
		openDocsCommand,
		openWriteReviewCommand,
		openSponsorCommand,
		copyEnvironmentSummaryCommand,
		settingsOpenProjectsCommand,
		settingsOpenToolsCommand,
		settingsOpenTodoCommand,
		settingsOpenArtifactsCommand,
		settingsOpenMetadataCommand,
	];
}
