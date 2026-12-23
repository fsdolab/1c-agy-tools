import * as vscode from 'vscode';
import { OneCLocator } from './oneCLocator';
import { ProjectKinds } from './projectKinds';
import {
	ProjectStorage,
	ProjectsStack,
	getProjectsFilePath,
} from './index';

export interface ProjectsBootstrap {
	oneCLocator: OneCLocator;
	projectStorage: ProjectStorage;
	stack: ProjectsStack;
	kinds: ProjectKinds;
	projectFilePath: string;
}

/**
 * Инициализирует базовые зависимости фичи «1С: Проекты».
 */
export function registerProjectsBootstrap(
	context: vscode.ExtensionContext
): ProjectsBootstrap {
	const oneCLocator = new OneCLocator(context);
	const projectsConfig = vscode.workspace.getConfiguration('1c-agy-tools');
	const projectsLocation = projectsConfig.get<string>('projects.path.storage', '');
	const projectFilePath = getProjectsFilePath(projectsLocation, context);
	const projectStorage = new ProjectStorage(projectFilePath);
	const loadError = projectStorage.load();
	if (loadError) {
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
	}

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
	};
}
