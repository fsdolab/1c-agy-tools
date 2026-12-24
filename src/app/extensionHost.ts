/**
 * Точка входа и двухфазная инициализация расширения 1C-AGY Tools (`0 sync_fs`).
 *
 * 1. Критическая фаза (`< 50 мс`): регистрация всех представлений, команд, редакторов и слушателей.
 * 2. Отложенный прогрев: неблокирующая загрузка `bslProLoader` и post-open сценариев с защитой `isDeactivated`.
 *
 * @module app/extensionHost
 */

import * as vscode from 'vscode';
import { registerCommands } from '../commands/commandRegistryHost';
import { registerAgyFeature } from '../features/agy/agyControlCenterProvider';
import { ArtifactPreviewProvider } from '../features/artifacts/artifactStudioPreview';
import {
	registerArtifactsFeature,
	registerArtifactsView,
} from '../features/artifacts/artifactsTreeProvider';
import { disposeClustersResources, registerClustersFeature } from '../features/clusters/clustersFeatureHost';
import { registerCompareFeature } from '../features/compare/registerCompareFeature';
import { registerIncrementalSyncFeature } from '../features/configuration/incrementalSync';
import { registerDebugFeature } from '../features/debug/native/debugFeatureHost';
import { registerDiagnosticsFeature } from '../features/diagnostics/syntaxDiagnosticHost';
import { registerBslBookmarks } from '../features/editors/bslBookmarks';
import { registerEdtFeature } from '../features/edt/edtFeatureCommands';
import { registerCfeAdoptCommands } from '../features/extensions/cfeAdoptCommands';
import { HooksStudioProvider } from '../features/hooks/hooksStudioProvider';
import { registerIbasesFeature } from '../features/ibases/ibasesFeatureHost';
import { registerPlatformServerFeature } from '../features/launch/ibsrvEngine';
import { registerLaunchFeature } from '../features/launch/launchEnvironmentHost';
import { registerMetadataFeature } from '../features/metadata/metadataFeatureHost';
import { MetadataNavigatorController } from '../features/metadata/metadataNavigatorController';
import {
	METADATA_NAVIGATOR_VIEW_ID,
	MetadataNavigatorViewProvider,
} from '../features/metadata/metadataNavigatorView';
import { MetadataLeafTreeItem } from '../features/metadata/metadataNodeModels';
import { disposeWorkspaceMetadataIndexHost } from '../features/metadata/workspaceMetadataIndexHost';
import { PipelineStudioProvider } from '../features/pipelines/pipelineStudioProvider';
import { PipelineTaskProvider } from '../features/pipelines/pipelineTaskRunner';
import { ProfileStudioProvider } from '../features/profileEditor/profileStudioProvider';
import {
	INITIALIZE_PROJECT_COMMAND,
	OPEN_PROJECT_LIST_COMMAND,
} from '../features/projects/projectRegistryStore';
import {
	registerProjectsBootstrap,
	registerProjectsRuntime,
	registerWorkspaceProjectsFeature,
} from '../features/projects/projectsHost';
import { registerRepoSyncFeature } from '../features/repoSync/repoSyncFeature';
import { registerServiceFolderDecoration } from '../features/serviceFiles/serviceFilesTreeProvider';
import { registerSpprFeature } from '../features/sppr/spprFeature';
import { SpreadsheetStudioProvider } from '../features/spreadsheet/spreadsheetStudioProvider';
import { registerTestingFeature } from '../features/testing/vscodeTestController';
import { registerTodoFeature, registerTodoView } from '../features/todo/todoTreeProvider';
import { registerGetStarted, showGetStartedOnFirstRun } from '../features/tools/getStartedStudioView';
import { SourceTerminalLinkProvider } from '../features/tools/sourceTerminalLinkResolver';
import {
	registerHelpAndSettingsCommands,
	registerMainTreeCommands,
	registerMainTreeView,
} from '../features/tools/toolsFeatureHost';
import { ProjectRuntimeContext } from '../shared/projectRuntimeContext';
import { initGithubToken } from '../shared/runtime/componentDownloader';
import { logger } from '../shared/runtime/structuredLogger';
import { registerRunCommandFileWatcher } from '../shared/runtime/vscodeProcessRunner';
import { registerFormSaveCommand } from '../shared/studio/studioPanelRegistry';
import { hasProjects } from '../shared/workspace/activeProjectState';
import {
	initWorkspaceProjects,
	onWorkspaceTrustGranted,
	registerProjectLayoutWatch,
} from '../shared/workspace/projectContextAdapter';
import { tryLoadBslProEngine } from './bslProLoader';
import {
	createExtensionApi,
	detectAndSetInitialProjectContext,
	registerProjectCreatedHandler,
	runPostOpenProjectWorkflow,
	type AgyToolsApi,
} from './extensionLifecycle';

const hostLog = logger.scope('app');
const uiLog = logger.scope('ui');

const NO_1C_PROJECT_TEXT =
	'В рабочей области нет проекта 1С: откройте папку с проектом EDT, Конфигуратора, .env или .agt/infobase-links.json.';

function buildNoProjectNotifier(): () => void {
	return (): void => {
		uiLog.info(NO_1C_PROJECT_TEXT);
		void vscode.window
			.showInformationMessage(NO_1C_PROJECT_TEXT, 'Инициализировать проект', 'Открыть проект из списка')
			.then((choice) => {
				if (choice === 'Инициализировать проект') {
					void vscode.commands.executeCommand(INITIALIZE_PROJECT_COMMAND);
				} else if (choice === 'Открыть проект из списка') {
					void vscode.commands.executeCommand(OPEN_PROJECT_LIST_COMMAND);
				}
			});
	};
}

function disposeSafely(items: readonly vscode.Disposable[]): void {
	for (const item of items) {
		try {
			item.dispose();
		} catch {
			// Игнорируем сбой освобождения ресурса при выгрузке
		}
	}
}

function bindSubsystemFilterContext(controller: MetadataNavigatorController): vscode.Disposable {
	let activeShown: boolean | undefined;
	return controller.onDidChangeTreeData(() => {
		const isActive = controller.getSubsystemFilterCaption() !== undefined;
		if (isActive === activeShown) {
			return;
		}
		activeShown = isActive;
		void vscode.commands.executeCommand(
			'setContext',
			'1c-agy-tools.metadata.subsystemFilterActive',
			isActive
		);
	});
}

function registerMetadataHost(
	context: vscode.ExtensionContext,
	isProject: boolean
): { metadataTreeProvider: MetadataNavigatorController } {
	const controller = new MetadataNavigatorController(context);
	const navigatorProvider = new MetadataNavigatorViewProvider(context, controller);

	const updateSelectionContext = (item: vscode.TreeItem | undefined): void => {
		const isCatalog = item instanceof MetadataLeafTreeItem && item.objectType === 'Catalog';
		const isSubsystem = item instanceof MetadataLeafTreeItem && item.objectType === 'Subsystem';
		void vscode.commands.executeCommand('setContext', '1c-agy-tools.metadata.catalogSelected', isCatalog);
		void vscode.commands.executeCommand('setContext', '1c-agy-tools.metadata.subsystemSelected', isSubsystem);
	};

	void vscode.commands.executeCommand('setContext', '1c-agy-tools.metadata.catalogSelected', false);
	void vscode.commands.executeCommand('setContext', '1c-agy-tools.metadata.subsystemSelected', false);
	void vscode.commands.executeCommand('setContext', '1c-agy-tools.metadata.subsystemFilterActive', false);

	context.subscriptions.push(
		controller,
		navigatorProvider,
		bindSubsystemFilterContext(controller),
		vscode.window.registerWebviewViewProvider(METADATA_NAVIGATOR_VIEW_ID, navigatorProvider, {
			webviewOptions: { retainContextWhenHidden: true },
		}),
		navigatorProvider.onDidChangeSelection(updateSelectionContext)
	);

	context.subscriptions.push(
		...registerMetadataFeature({
			context,
			metadataTreeProvider: controller,
			metadataNavigatorProvider: navigatorProvider,
		})
	);

	if (isProject) {
		void controller.refresh();
	}

	return { metadataTreeProvider: controller };
}

/**
 * Активация расширения VS Code.
 */
export async function activate(context: vscode.ExtensionContext): Promise<AgyToolsApi> {
	const totalStartedMs = Date.now();
	const version = (context.extension.packageJSON as { version?: string }).version ?? '?';
	hostLog.info(`активация 1C-AGY Tools v${version}…`);

	try {
		const criticalStartedMs = Date.now();
		let isDeactivated = false;
		let warmupTimer: ReturnType<typeof setTimeout> | undefined;

		context.subscriptions.push(
			new vscode.Disposable(() => {
				isDeactivated = true;
				if (warmupTimer !== undefined) {
					clearTimeout(warmupTimer);
					warmupTimer = undefined;
				}
			})
		);

		await initGithubToken(context);

		registerProjectLayoutWatch(context);
		context.subscriptions.push(initWorkspaceProjects(context));

		const showNot1CProjectMessage = buildNoProjectNotifier();
		let studioRefresh: (() => void) | undefined;
		registerWorkspaceProjectsFeature(context, showNot1CProjectMessage, {
			onRefreshView: () => studioRefresh?.(),
		});
		const projectsBootstrap = registerProjectsBootstrap(context);

		const clustersDisposables = registerClustersFeature(context);
		const ibasesDisposables = registerIbasesFeature(context, {
			getDiskProjectRoots: () => projectsBootstrap.oneCLocator.projectList,
			getFavoriteRoots: () => projectsBootstrap.projectStorage.entries().map((e) => e.description),
		});
		const compareDisposables = registerCompareFeature(context);

		registerDebugFeature(context);
		context.subscriptions.push(
			ProfileStudioProvider.register(context),
			PipelineStudioProvider.register(context.extensionUri),
			PipelineTaskProvider.register(),
			registerFormSaveCommand(),
			HooksStudioProvider.register(context.extensionUri),
			ArtifactPreviewProvider.register(context),
			SpreadsheetStudioProvider.register(context)
		);

		const isProject = await detectAndSetInitialProjectContext();
		const { metadataTreeProvider } = registerMetadataHost(context, isProject);

		ProjectRuntimeContext.getInstance(context);
		const coreCommands = registerCommands(context);

		const isProjectRef = {
			get current(): boolean {
				return hasProjects();
			},
		};

		const { artifactsProvider } = registerArtifactsView(context);
		const artifactsFeature = registerArtifactsFeature({
			artifactsProvider,
			isProjectRef,
			showNot1CProjectMessage,
		});

		const { treeDataProvider } = registerMainTreeView(context);
		const mainTreeCommands = registerMainTreeCommands({
			context,
			treeDataProvider,
			isProjectRef,
			showNot1CProjectMessage,
		});

		const testingFeature = registerTestingFeature({ isProjectRef, context });
		const { todoPanelProvider } = registerTodoView(context);
		const todoDisposables = registerTodoFeature({ todoPanelProvider, isProjectRef });

		const edtDisposables = registerEdtFeature();
		const launchDisposables = registerLaunchFeature(context, isProjectRef);
		const platformServerDisposables = registerPlatformServerFeature(context);
		const diagnosticsDisposables = registerDiagnosticsFeature();

		context.subscriptions.push(
			vscode.window.registerTerminalLinkProvider(
				new SourceTerminalLinkProvider(ProjectRuntimeContext.getInstance())
			),
			registerProjectCreatedHandler({
				treeDataProvider,
				artifactsProvider,
				metadataTreeProvider,
				rebuildTesting: testingFeature.rebuild,
				hadProjects: isProject,
			}),
			onWorkspaceTrustGranted(() => {
				treeDataProvider.refresh();
				artifactsProvider.refresh();
				metadataTreeProvider.refresh();
				testingFeature.rebuild();
			})
		);

		registerGetStarted(context);
		showGetStartedOnFirstRun(context);
		const helpAndSettingsDisposables = registerHelpAndSettingsCommands(context);
		const { projectsCommandDisposables, onProjectsConfigChange } = await registerProjectsRuntime({
			context,
			projectStorage: projectsBootstrap.projectStorage,
			oneCLocator: projectsBootstrap.oneCLocator,
			kinds: projectsBootstrap.kinds,
			stack: projectsBootstrap.stack,
			projectFilePath: projectsBootstrap.projectFilePath,
			onArtifactsExcludeChanged: artifactsFeature.refreshFromSettingsChange,
			onBindRefreshView: (refresh) => {
				studioRefresh = refresh;
			},
		});

		registerRunCommandFileWatcher(context);
		registerServiceFolderDecoration(context);

		const agyDisposables = registerAgyFeature(context);
		const repoSyncDisposables = registerRepoSyncFeature(context);
		const spprDisposables = registerSpprFeature(context);
		const cfeAdoptDisposables = registerCfeAdoptCommands(context);
		const bslBookmarksDisposables = registerBslBookmarks(context);
		const incrementalSyncDisposables = registerIncrementalSyncFeature(context);

		context.subscriptions.push(
			...helpAndSettingsDisposables,
			...artifactsFeature.disposables,
			...projectsCommandDisposables,
			onProjectsConfigChange,
			...mainTreeCommands,
			...todoDisposables,
			...testingFeature.disposables,
			...edtDisposables,
			...launchDisposables,
			...platformServerDisposables,
			...diagnosticsDisposables,
			...clustersDisposables,
			...ibasesDisposables,
			...compareDisposables,
			...agyDisposables,
			...repoSyncDisposables,
			...spprDisposables,
			...cfeAdoptDisposables,
			...bslBookmarksDisposables,
			...incrementalSyncDisposables,
			...coreCommands
		);

		const criticalDurationMs = Date.now() - criticalStartedMs;
		hostLog.info(`критическая фаза активации за ${criticalDurationMs} мс`);

		warmupTimer = setTimeout(() => {
			warmupTimer = undefined;
			if (isDeactivated) {
				return;
			}
			runPostOpenProjectWorkflow(context);
			void tryLoadBslProEngine(context, {
				waitForMetadataReady: () => metadataTreeProvider.whenInitialRefreshDone(),
			})
				.then((proDisposables) => {
					if (isDeactivated) {
						disposeSafely(proDisposables);
						return;
					}
					context.subscriptions.push(...proDisposables);
				})
				.catch((error) => {
					const message = error instanceof Error ? error.message : String(error);
					hostLog.warn(`ошибка отложенного прогрева BSL Pro: ${message}`);
				});
		}, 0);

		hostLog.info(`активация завершена за ${Date.now() - totalStartedMs} мс`);
		return createExtensionApi();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		hostLog.error(`ошибка активации: ${message}`);
		throw error;
	}
}

/**
 * Освобождает ресурсы при деактивации расширения.
 */
export async function deactivate(): Promise<void> {
	disposeClustersResources();
	disposeWorkspaceMetadataIndexHost();
	logger.dispose();
}
