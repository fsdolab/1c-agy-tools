import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import { onDidChangeCurrentProject, onDidChangeProjects } from '../../shared/workspaceProjects';
import { registerProjectsCommands } from './commands';
import { registerProjectsDecoration } from './decoration';
import { registerFlatEdtMigrationCommand } from './flatEdtMigrationCommand';
import { HelpAndSupportProvider } from './helpAndSupportProvider';
import {
	type ProjectStorage,
	type ProjectsStack,
	showStatusBar,
} from './index';
import type { OneCLocator } from './oneCLocator';
import type { ProjectKinds } from './projectKinds';
import {
	createProjectsViewRefreshTarget,
	PROJECTS_STUDIO_VIEW_ID,
	ProjectsStudioViewProvider,
} from './projectsStudioView';
import { workspaceProjectsSource } from './workspaceProjectsSource';

const log = logger.scope('projects');

export interface RegisterProjectsRuntimeParams {
	context: vscode.ExtensionContext;
	projectStorage: ProjectStorage;
	oneCLocator: OneCLocator;
	kinds: ProjectKinds;
	stack: ProjectsStack;
	projectFilePath: string;
	onArtifactsExcludeChanged?: () => void;
	onBindRefreshView?: (refresh: () => void) => void;
}

export interface RegisterProjectsRuntimeResult {
	projectsCommandDisposables: vscode.Disposable[];
	onProjectsConfigChange: vscode.Disposable;
}

/**
 * Регистрирует runtime-часть фичи «1С: Проекты» (Studio-панель, help-деревья, команды, реакция на изменения).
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
		onArtifactsExcludeChanged,
		onBindRefreshView,
	} = params;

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

	const helpAndSupportProvider = new HelpAndSupportProvider();
	const helpAndSupportTreeView = vscode.window.createTreeView('1c-agy-tools-projects-help', {
		treeDataProvider: helpAndSupportProvider,
		showCollapseAll: false,
	});
	const metadataHelpTreeView = vscode.window.createTreeView('1c-agy-tools-metadata-help', {
		treeDataProvider: helpAndSupportProvider,
		showCollapseAll: false,
	});
	context.subscriptions.push(studioView, studioRegistration, helpAndSupportTreeView, metadataHelpTreeView);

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
		onDidChangeProjects(onProjectsChanged),
		onDidChangeCurrentProject(onProjectsChanged),
		kinds.onDidChange(() => {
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

	// Неблокирующий прогрев OneCLocator на старте (нужен для statusBar, QuickPick и CompareMergePanel)
	void oneCLocator
		.locateProjects()
		.then(() => {
			showStatusBar(projectStorage, oneCLocator);
			void studioView.refresh();
		})
		.catch((err) => {
			log.error(`Ошибка при загрузке списка проектов 1С: ${String(err)}`);
		});

	try {
		const watcher = fs.watch(path.dirname(projectFilePath), (_, filename) => {
			if (filename === 'projects.json') {
				projectStorage.load();
				void studioView.refresh();
				showStatusBar(projectStorage, oneCLocator);
			}
		});
		context.subscriptions.push({ dispose: () => watcher.close() });
	} catch {
		/* Папка может не существовать */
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
