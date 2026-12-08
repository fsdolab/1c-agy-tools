import * as vscode from 'vscode';
import { ProjectArtifactsTreeDataProvider } from './projectArtifactsView';

export interface ArtifactsViewRegistration {
	artifactsProvider: ProjectArtifactsTreeDataProvider;
	artifactsTreeView: vscode.TreeView<vscode.TreeItem>;
}

/**
 * Регистрирует tree view панели «Артефакты проекта».
 */
export function registerArtifactsView(
	context: vscode.ExtensionContext
): ArtifactsViewRegistration {
	const artifactsProvider = new ProjectArtifactsTreeDataProvider(context);
	const artifactsTreeView = vscode.window.createTreeView(
		'1c-agy-tools-artifacts',
		{
			treeDataProvider: artifactsProvider,
			showCollapseAll: true,
		}
	);
	artifactsProvider.setTreeView(artifactsTreeView);
	context.subscriptions.push(artifactsTreeView);

	return { artifactsProvider, artifactsTreeView };
}
