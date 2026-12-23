import * as vscode from 'vscode';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { registerWorkspaceProjectCommands } from './workspaceProjectCommands';
import { workspaceProjectsSource } from './workspaceProjectsSource';

export interface RegisterWorkspaceProjectsFeatureOptions {
	readonly onRefreshView?: () => void;
}

/**
 * Регистрирует команды «1С: Проект» и отслеживание привязок ИБ рабочей области.
 *
 * @param context - Контекст расширения
 * @param showNoProjects - Сообщение, что проектов нет
 * @param options - Дополнительные привязки обновления Studio-вида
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
