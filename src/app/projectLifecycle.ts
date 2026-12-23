import * as fssync from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { openGetStartedWalkthrough } from '../features/tools/getStartedView';
import {
	currentRoot,
	hasProjects,
	IS_1C_PROJECT_CONTEXT,
	onDidChangeCurrentProject,
	onDidChangeProjects,
	sameProjectRoot,
} from '../shared/workspaceProjects';

function sameRoot(left: string | undefined, right: string | undefined): boolean {
	return left === undefined || right === undefined ? left === right : sameProjectRoot(left, right);
}

export interface RefreshableProvider {
	refresh(): void;
}

export interface RegisterProjectCreatedHandlerParams {
	treeDataProvider: RefreshableProvider;
	artifactsProvider: RefreshableProvider;
	metadataTreeProvider: RefreshableProvider;
	/** Пересобрать дерево панели тестирования (проект создан → появились каталоги тестов) */
	rebuildTesting?: () => void;
	/** Были ли проекты, когда панели читались впервые. */
	hadProjects: boolean;
}

function hasEdtWorkspaceMarkers(): boolean {
	for (const folder of vscode.workspace.workspaceFolders ?? []) {
		const root = folder.uri.fsPath;
		if (
			fssync.existsSync(path.join(root, 'src', 'Configuration', 'Configuration.mdo')) ||
			fssync.existsSync(path.join(root, 'Configuration', 'Configuration.mdo')) ||
			fssync.existsSync(path.join(root, 'DT-INF', 'PROJECT.PMF')) ||
			fssync.existsSync(path.join(root, 'Configuration.xml')) ||
			fssync.existsSync(path.join(root, 'src', 'cf', 'Configuration.xml')) ||
			fssync.existsSync(path.join(root, '.agt', 'infobase-links.json')) ||
			(fssync.existsSync(path.join(root, 'cfg')) && fssync.existsSync(path.join(root, 'cfe')))
		) {
			return true;
		}
		const dotEnv = path.join(root, '.env');
		if (fssync.existsSync(dotEnv)) {
			try {
				if (/^\s*(?:EDT_PROJECT_SRC|DEV_IB_CONNECTION|SYNC_CFG_EDT_DIR|SYNC_EXT_EDT_DIR)\s*=/m.test(fssync.readFileSync(dotEnv, 'utf8'))) {
					return true;
				}
			} catch {
				// Игнорируем ошибку чтения .env
			}
		}
	}
	return false;
}

/**
 * Определяет стартовый статус проекта и обновляет контекст `1c-agy-tools.is1CProject`.
 * Учитывает проекты 1C:EDT, Конфигуратора, `.agt/infobase-links.json` и `.env` с `EDT_PROJECT_SRC`/`DEV_IB_CONNECTION`.
 *
 * @returns Промис, который разрешается в `true`, если в окне есть проект 1С.
 */
export async function detectAndSetInitialProjectContext(): Promise<boolean> {
	const isProject = hasProjects() || hasEdtWorkspaceMarkers();
	await vscode.commands.executeCommand('setContext', IS_1C_PROJECT_CONTEXT, isProject);
	return isProject;
}

/**
 * Перечитывает панели, когда в окне появился первый проект или пропал последний.
 *
 * Если в том же обнаружении сменился текущий проект, панели обновляются сами по
 * смене проекта. Проекты, найденные до подписки, сверяются сразу.
 *
 * @returns Подписка на проекты
 */
export function registerProjectCreatedHandler(
	params: RegisterProjectCreatedHandlerParams
): vscode.Disposable {
	const { treeDataProvider, artifactsProvider, metadataTreeProvider, rebuildTesting } = params;
	let hadProjects = params.hadProjects;
	let knownRoot = currentRoot();

	const sync = (): void => {
		const has = hasProjects();
		if (has === hadProjects) {
			return;
		}
		hadProjects = has;
		if (!sameRoot(currentRoot(), knownRoot)) {
			return;
		}
		treeDataProvider.refresh();
		artifactsProvider.refresh();
		metadataTreeProvider.refresh();
		rebuildTesting?.();
	};
	const subscription = vscode.Disposable.from(
		onDidChangeCurrentProject((change) => {
			knownRoot = change.current;
		}),
		onDidChangeProjects(sync)
	);
	sync();
	return subscription;
}

/**
 * Выполняет post-open сценарии для workspace после активации.
 *
 * - отложенное открытие руководства «С чего начать?»
 */
export function runPostOpenProjectWorkflow(
	context: vscode.ExtensionContext
): void {
	const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
	const isOpenFolder = (saved: string | undefined) =>
		saved !== undefined && folders.some((folder) => sameProjectRoot(folder, saved));

	const showGetStartedForPath = context.globalState.get<string>(
		'1c-agy-tools.showGetStartedForPath'
	);
	if (isOpenFolder(showGetStartedForPath)) {
		void context.globalState.update('1c-agy-tools.showGetStartedForPath', undefined);
		openGetStartedWalkthrough(context, { scheduleDelayMs: 500 });
	}
}
