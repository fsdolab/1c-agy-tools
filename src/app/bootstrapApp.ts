import * as vscode from 'vscode';
import { ProfileEditorProvider } from '../features/profileEditor/profileEditorProvider';
import { PipelineEditorProvider } from '../features/pipelines/pipelineEditorProvider';
import { PipelineTaskProvider } from '../features/pipelines/pipelineTaskProvider';
import { registerFormSaveCommand } from '../features/editors/formPanels';
import { registerBslBookmarks } from '../features/editors/bslBookmarks';
import { HooksEditorProvider } from '../features/hooks/hooksEditorProvider';
import { ArtifactPreviewProvider } from '../features/artifacts/artifactPreviewProvider';
import { SpreadsheetEditorProvider } from '../features/spreadsheet/spreadsheetEditorProvider';
import { ProjectRuntimeContext } from '../shared/projectRuntimeContext';
import { registerHelpAndSettingsCommands } from '../features/tools/registerHelpAndSettingsCommands';
import { registerDebugFeature } from '../features/debug/registerDebugFeature';
import {
	detectAndSetInitialProjectContext,
	registerProjectCreatedHandler,
	runPostOpenProjectWorkflow,
} from './projectLifecycle';
import { registerCoreCommands } from './registerCoreCommands';
import { createShowNot1CProjectMessage } from './projectUi';
import { registerWelcomeFlow } from './registerWelcomeFlow';
import { registerInfrastructure } from './registerInfrastructure';
import { createExtensionApi, type AgyToolsApi } from './extensionApi';
import { registerProjectsFlow } from './registerProjectsFlow';
import { registerMetadataFlow } from './registerMetadataFlow';
import { registerArtifactsFlow } from './registerArtifactsFlow';
import { registerTodoFlow } from './registerTodoFlow';
import { registerMainTreeFlow } from './registerMainTreeFlow';
import { registerTestingFlow } from './registerTestingFlow';
import { registerEdtFeature } from '../features/edt/registerEdtFeature';
import { registerLaunchFeature } from '../features/launch/launchFeature';
import { registerPlatformServerFeature } from '../features/launch/platformServerFeature';
import { registerDiagnosticsFeature } from '../features/diagnostics/registerDiagnosticsFeature';
import { SourceTerminalLinkProvider } from '../features/tools/terminalLinks';
import { registerClustersFeature } from '../features/clusters/registerClustersFeature';
import { registerCompareFeature } from '../features/compare/registerCompareFeature';
import { registerIbasesFeature } from '../features/ibases/registerIbasesFeature';
import { registerAgyFeature } from '../features/agy/agyControlCenterProvider';
import { registerRepoSyncFeature } from '../features/repoSync/repoSyncFeature';
import { registerSpprFeature } from '../features/sppr/spprFeature';
import { registerCfeAdoptCommands } from '../features/extensions/cfeAdoptCommands';
import { registerIncrementalSyncFeature } from '../features/configuration/incrementalSync';
import { tryLoadBslProEngine } from './bslProLoader';
import { initGithubToken } from '../shared/githubToken';
import { onWorkspaceTrustGranted } from '../shared/workspaceTrust';
import { registerProjectLayoutWatch } from '../shared/projectLayoutWatch';
import { hasProjects, initWorkspaceProjects } from '../shared/workspaceProjects';

/**
 * Выполняет полную инициализацию расширения.
 *
 * @returns API расширения для других расширений
 */
export async function bootstrapApp(context: vscode.ExtensionContext): Promise<AgyToolsApi> {
	// До первой загрузки компонентов: иначе первые запросы уйдут анонимными
	await initGithubToken(context);

	// Раньше всего, что читает корень проекта или раскладку
	registerProjectLayoutWatch(context);
	context.subscriptions.push(initWorkspaceProjects(context));

	const {
		registerRuntime: registerProjectsRuntime,
		getDiskProjectRoots,
		getFavoriteRoots,
	} = registerProjectsFlow(context);

	// Панель «1С: Администрирование» не зависит от открытого проекта: список баз
	// и консоль кластера нужны и без исходников в рабочей области.
	const clustersFeatureDisposables = registerClustersFeature(context);
	const ibasesFeatureDisposables = registerIbasesFeature(context, {
		getDiskProjectRoots,
		getFavoriteRoots,
	});
	const compareFeatureDisposables = registerCompareFeature(context);

	registerDebugFeature(context);
	context.subscriptions.push(ProfileEditorProvider.register(context));
	context.subscriptions.push(PipelineEditorProvider.register(context.extensionUri));
	context.subscriptions.push(PipelineTaskProvider.register());
	context.subscriptions.push(registerFormSaveCommand());
	context.subscriptions.push(HooksEditorProvider.register(context.extensionUri));
	context.subscriptions.push(ArtifactPreviewProvider.register(context));
	context.subscriptions.push(SpreadsheetEditorProvider.register(context));
	const isProject = await detectAndSetInitialProjectContext();
	const { metadataTreeProvider } = registerMetadataFlow(context, isProject);

	// Инициализируем ProjectRuntimeContext с контекстом расширения для доступа к extensionPath и состоянию проектов
	ProjectRuntimeContext.getInstance(context);

	const { commands, commandDisposables } = registerCoreCommands(context);

	// Признак читается при каждом обращении: проект появляется и пропадает без перезагрузки окна
	const isProjectRef = {
		get current(): boolean {
			return hasProjects();
		},
	};

	const showNot1CProjectMessage = createShowNot1CProjectMessage();
	const {
		artifactsProvider,
		artifactsFeatureDisposables,
		onArtifactsExcludeChanged,
	} = registerArtifactsFlow(context, isProjectRef, showNot1CProjectMessage);
	const { treeDataProvider, mainTreeCommandDisposables } = registerMainTreeFlow({
		context,
		isProjectRef,
		showNot1CProjectMessage,
		workspaceTasksCommands: commands.workspaceTasks,
	});

	const { testingFeatureDisposables, rebuildTesting } = registerTestingFlow(isProjectRef, context);
	const edtDisposables = registerEdtFeature();
	const launchFeatureDisposables = registerLaunchFeature(context, isProjectRef);
	const platformServerDisposables = registerPlatformServerFeature(context);
	const diagnosticsFeatureDisposables = registerDiagnosticsFeature();
	context.subscriptions.push(
		vscode.window.registerTerminalLinkProvider(
			new SourceTerminalLinkProvider(ProjectRuntimeContext.getInstance())
		)
	);
	const tasksFeatureDisposables: vscode.Disposable[] = [];

	context.subscriptions.push(
		registerProjectCreatedHandler({
			treeDataProvider,
			artifactsProvider,
			metadataTreeProvider,
			rebuildTesting,
			hadProjects: isProject,
		})
	);

	// В недоверенной папке команды не выполнялись, поэтому после выдачи
	// доверия деревья перечитываются
	context.subscriptions.push(
		onWorkspaceTrustGranted(() => {
			treeDataProvider.refresh();
			artifactsProvider.refresh();
			metadataTreeProvider.refresh();
			rebuildTesting?.();
		})
	);

	registerWelcomeFlow(context);
	const helpAndSettingsDisposables = registerHelpAndSettingsCommands(context);
	const {
		projectsCommandDisposables,
		onProjectsConfigChange,
	} = await registerProjectsRuntime(onArtifactsExcludeChanged);
	registerInfrastructure(context);
	runPostOpenProjectWorkflow(context);

	const agyDisposables = registerAgyFeature(context);
	const repoSyncDisposables = registerRepoSyncFeature(context);
	const spprDisposables = registerSpprFeature(context);
	const cfeAdoptDisposables = registerCfeAdoptCommands(context);
	const bslBookmarksDisposables = registerBslBookmarks(context);
	const incrementalSyncDisposables = registerIncrementalSyncFeature(context);
	const bslProDisposables = await tryLoadBslProEngine(context, {
		waitForMetadataReady: () => metadataTreeProvider.whenInitialRefreshDone(),
	});
	const { todoFeatureDisposables } = registerTodoFlow(context, isProjectRef);

	context.subscriptions.push(
		...helpAndSettingsDisposables,
		...artifactsFeatureDisposables,
		...projectsCommandDisposables,
		onProjectsConfigChange,
		...mainTreeCommandDisposables,
		...todoFeatureDisposables,
		...testingFeatureDisposables,
		...edtDisposables,
		...launchFeatureDisposables,
		...platformServerDisposables,
		...diagnosticsFeatureDisposables,
		...tasksFeatureDisposables,
		...clustersFeatureDisposables,
		...ibasesFeatureDisposables,
		...compareFeatureDisposables,
		...agyDisposables,
		...repoSyncDisposables,
		...spprDisposables,
		...cfeAdoptDisposables,
		...bslBookmarksDisposables,
		...incrementalSyncDisposables,
		...bslProDisposables,
		...commandDisposables
	);

	return createExtensionApi();
}
