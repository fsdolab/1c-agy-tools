import * as vscode from 'vscode';
import {
	registerProjectsBootstrap,
} from '../features/projects/registerProjectsBootstrap';
import {
	registerProjectsRuntime,
	type RegisterProjectsRuntimeResult,
} from '../features/projects/registerProjectsRuntime';
import { registerWorkspaceProjectsFeature } from '../features/projects/registerWorkspaceProjectsFeature';
import { createShowNot1CProjectMessage } from './projectUi';

export interface ProjectsFlow {
	registerRuntime: (
		onArtifactsExcludeChanged?: () => void
	) => Promise<RegisterProjectsRuntimeResult>;
	getDiskProjectRoots: () => readonly string[];
	getFavoriteRoots: () => readonly string[];
}

/**
 * Инициализирует flow фичи «1С: Проекты»: команды рабочей области и bootstrap сразу, Studio-панель и runtime по требованию.
 */
export function registerProjectsFlow(
	context: vscode.ExtensionContext
): ProjectsFlow {
	let refreshStudioView: (() => void) | undefined;
	registerWorkspaceProjectsFeature(context, createShowNot1CProjectMessage(), {
		onRefreshView: () => refreshStudioView?.(),
	});
	const bootstrap = registerProjectsBootstrap(context);

	return {
		getDiskProjectRoots: () => bootstrap.oneCLocator.projectList,
		getFavoriteRoots: () => bootstrap.projectStorage.entries().map((entry) => entry.description),
		registerRuntime: (onArtifactsExcludeChanged?: () => void) =>
			registerProjectsRuntime({
				context,
				projectStorage: bootstrap.projectStorage,
				oneCLocator: bootstrap.oneCLocator,
				kinds: bootstrap.kinds,
				stack: bootstrap.stack,
				projectFilePath: bootstrap.projectFilePath,
				onArtifactsExcludeChanged,
				onBindRefreshView: (refresh) => {
					refreshStudioView = refresh;
				},
			}),
	};
}
