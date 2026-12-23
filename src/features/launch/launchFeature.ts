/**
 * Управление профилем ИБ (`.agt/infobase-links.json`) и окружением запуска (`.env`).
 */

import * as vscode from 'vscode';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { watchGitHead } from '../../shared/gitHeadWatch';
import { resolveODataEndpoint } from '../../shared/odataEndpoint';
import {
	currentRoot,
	onDidChangeCurrentProject,
	onDidChangeProjects,
	outsideProject,
	runWithProject,
} from '../../shared/workspaceProjects';
import { inCurrentProject } from '../../commands/projectScope';
import { readPipelines } from '../../shared/pipelines/pipelineFile';
import { detectProjectKind } from '../../shared/projectKind';
import { projectStatusVisible } from './launchStatusScope';
import {
	ensureEnvProfileStatusBar,
	refreshEnvProfileStatusBar,
	disposeEnvProfileStatusBar,
} from './envProfileStatusBar';
import {
	disposeEnvironmentStatusBar,
	ensureEnvironmentStatusBar,
	refreshEnvironmentStatusBar,
} from './environmentStatusBar';
import { registerEnvironmentCommands } from './environmentFeature';

/** Изменяемая ссылка на признак проекта 1С */
interface ProjectRef {
	current: boolean;
}

/**
 * Регистрирует фичу окружения запуска, статус-баров и редактора профиля.
 *
 * @param context - Контекст расширения
 * @param isProjectRef - Изменяемая ссылка на признак проекта 1С
 * @returns Массив Disposable
 */
export function registerLaunchFeature(
	context: vscode.ExtensionContext,
	isProjectRef: ProjectRef
): vscode.Disposable[] {
	const runtime = ProjectRuntimeContext.getInstance(context);
	// Строка состояния показывает выбранный проект, а не проект вызова
	const refresh = () => outsideProject(() => {
		const visible = projectStatusVisible();
		refreshEnvProfileStatusBar(visible);
		refreshEnvironmentStatusBar(visible);
	});

	ensureEnvProfileStatusBar();
	ensureEnvironmentStatusBar();
	refresh();

	const disposables: vscode.Disposable[] = [
		vscode.commands.registerCommand('1c-agy-tools.env.status', inCurrentProject(async () => {
			// read-only состояние окружения запуска: без окон, доступно агенту
			const workspaceRoot = runtime.getWorkspaceRoot();
			const env = runtime.activeEnvironment();
			const summary = runtime.launchSummary();
			const defaultLink = workspaceRoot ? await runtime.getDefaultInfobaseLink(workspaceRoot) : undefined;
			const status = {
				activeEnvironment: env.id ?? null,
				// значения не отдаём: в файлах окружения бывают пароли
				environment: { files: env.files, variables: Object.keys(env.variables) },
				environments: runtime.discoverEnvironments(),
				launchProblem: runtime.launchProblem() ?? null,
				gitBranch: runtime.getGitBranchDirName() ?? null,
				defaultInfobase: defaultLink
					? {
						id: defaultLink.id,
						name: defaultLink.name,
						connect: summary.connect ?? null,
						platformVersion: summary.platformVersion ?? null,
					}
					: null,
				effectiveIbConnection: summary.connect ?? null,
				effectivePlatformVersion: summary.platformVersion ?? null,
				odata: odataStatus(workspaceRoot),
				pipelines: workspaceRoot === undefined
					? []
					: (await readPipelines(workspaceRoot)).map((pipeline) => ({
						id: pipeline.id,
						name: pipeline.name,
						description: pipeline.description ?? null,
					})),
				projectKind: workspaceRoot === undefined
					? null
					: (await detectProjectKind(workspaceRoot)) ?? null,
			};
			return {
				success: true,
				exitCode: 0,
				stdout: JSON.stringify(status, null, 2),
				stderr: '',
				status,
			};
		})),
		vscode.commands.registerCommand('1c-agy-tools.env.statusBarRefresh', () => refresh()),
		...registerEnvironmentCommands(runtime, refresh),
		runtime.onDidChangeActiveEnvironment(() => refresh()),
		runtime.onDidChangeRuntimeState(() => refresh()),
		onDidChangeProjects(() => refresh()),
		vscode.window.onDidChangeActiveTextEditor(() => refresh()),
		vscode.workspace.onDidChangeWorkspaceFolders(() => refresh()),
		{ dispose: disposeEnvProfileStatusBar },
		{ dispose: disposeEnvironmentStatusBar },
	];

	let projectWatch: vscode.Disposable | undefined;
	const watchProject = (root: string | undefined): void => {
		projectWatch?.dispose();
		projectWatch = root === undefined ? undefined : watchProjectFiles(root, runtime, isProjectRef, refresh);
	};
	watchProject(currentRoot());

	disposables.push(
		onDidChangeCurrentProject((change) => {
			watchProject(change.current);
			refresh();
		}),
		new vscode.Disposable(() => projectWatch?.dispose())
	);

	return disposables;
}

/**
 * Следит за привязками ИБ, окружениями и служебными файлами проекта.
 */
function watchProjectFiles(
	root: string,
	runtime: ProjectRuntimeContext,
	isProjectRef: ProjectRef,
	refresh: () => void
): vscode.Disposable {
	const watcher = vscode.workspace.createFileSystemWatcher(
		new vscode.RelativePattern(
			root,
			'{.agt/infobase-links.json,.env,.env.*,.gitignore,.gitattributes,tools/**,.agt/**}'
		)
	);
	const onFsChange = () => {
		refresh();
		if (isProjectRef.current) {
			void vscode.commands.executeCommand('1c-agy-tools.tools.refresh', { silent: true }).then(undefined, () => undefined);
		}
	};
	const onFsDelete = () => runWithProject(root, async () => {
		const environmentId = runtime.getActiveEnvironmentId();
		if (environmentId !== undefined && !runtime.discoverEnvironments().some((environment) => environment.id === environmentId)) {
			await runtime.setActiveEnvironmentId(undefined);
		}
		onFsChange();
	});
	const headWatch = watchGitHead(root, onFsChange);
	return vscode.Disposable.from(
		watcher,
		headWatch,
		watcher.onDidCreate(onFsChange),
		watcher.onDidChange(onFsChange),
		watcher.onDidDelete(() => void onFsDelete())
	);
}

/**
 * Состояние стандартного интерфейса OData автономного сервера для env_status.
 */
function odataStatus(workspaceRoot: string | undefined): { serviceRoot: string | null; problem: string | null } {
	const endpoint = resolveODataEndpoint(workspaceRoot);
	return 'problem' in endpoint
		? { serviceRoot: null, problem: endpoint.problem }
		: { serviceRoot: endpoint.serviceRoot, problem: null };
}
