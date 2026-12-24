/**
 * Жизненный цикл проектов 1С в рабочей области и публичный API расширения (`0 sync_fs`).
 *
 * @module app/extensionLifecycle
 */

import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { openGetStartedWalkthrough } from '../features/tools/getStartedStudioView';
import {
	currentRoot,
	hasProjects,
	IS_1C_PROJECT_CONTEXT,
	onDidChangeCurrentProject,
	onDidChangeProjects,
} from '../shared/workspace/activeProjectState';
import { sameProjectRoot } from '../shared/workspace/projectDiscovery';

const GET_STARTED_STATE_KEY = '1c-agy-tools.showGetStartedForPath';
const DOTENV_PROJECT_VAR_RX =
	/^\s*(?:EDT_PROJECT_SRC|DEV_IB_CONNECTION|SYNC_CFG_EDT_DIR|SYNC_EXT_EDT_DIR)\s*=/m;

const WORKSPACE_MARKER_PATHS: ReadonlyArray<readonly string[]> = [
	['src', 'Configuration', 'Configuration.mdo'],
	['Configuration', 'Configuration.mdo'],
	['DT-INF', 'PROJECT.PMF'],
	['Configuration.xml'],
	['src', 'cf', 'Configuration.xml'],
	['.agt', 'infobase-links.json'],
];

/** Публичный API расширения 1C-AGY Tools, возвращаемый из `activate()`. */
export interface AgyToolsApi {
	/** Оставлен для обратной совместимости; канал внешнего MCP отключён в пользу AGY. */
	getMcpWindow(): Promise<string | undefined>;
}

/** Создаёт экземпляр публичного API расширения. */
export function createExtensionApi(): AgyToolsApi {
	return {
		getMcpWindow: async (): Promise<string | undefined> => undefined,
	};
}

export interface RefreshableProvider {
	refresh(): void;
}

export interface RegisterProjectCreatedHandlerParams {
	treeDataProvider: RefreshableProvider;
	artifactsProvider: RefreshableProvider;
	metadataTreeProvider: RefreshableProvider;
	rebuildTesting?: () => void;
	hadProjects: boolean;
}

function sameOptionalRoot(a: string | undefined, b: string | undefined): boolean {
	if (a === undefined || b === undefined) {
		return a === b;
	}
	return sameProjectRoot(a, b);
}

async function existsAsync(targetPath: string): Promise<boolean> {
	try {
		await fsp.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

async function hasSchemeBDirs(root: string): Promise<boolean> {
	const [cfgOk, cfeOk] = await Promise.all([
		existsAsync(path.join(root, 'cfg')),
		existsAsync(path.join(root, 'cfe')),
	]);
	return cfgOk && cfeOk;
}

async function hasDotEnvMarker(root: string): Promise<boolean> {
	try {
		const text = await fsp.readFile(path.join(root, '.env'), 'utf8');
		return DOTENV_PROJECT_VAR_RX.test(text);
	} catch {
		return false;
	}
}

async function hasMarkersInFolder(root: string): Promise<boolean> {
	const checks: Promise<boolean>[] = [
		...WORKSPACE_MARKER_PATHS.map((segments) => existsAsync(path.join(root, ...segments))),
		hasSchemeBDirs(root),
		hasDotEnvMarker(root),
	];
	const outcomes = await Promise.all(checks);
	return outcomes.some(Boolean);
}

/**
 * Асинхронно проверяет наличие маркеров проектов 1С (EDT, Конфигуратор, Схема Б, `.agt`, `.env`)
 * в переданных каталогах без синхронного файлового ввода-вывода.
 */
export async function hasEdtWorkspaceMarkersInRoots(roots: readonly string[]): Promise<boolean> {
	if (roots.length === 0) {
		return false;
	}
	const results = await Promise.all(roots.map((root) => hasMarkersInFolder(root)));
	return results.some(Boolean);
}

/**
 * Определяет наличие проектов 1С в рабочей области и выставляет контекст `1c-agy-tools.is1CProject`.
 */
export async function detectAndSetInitialProjectContext(): Promise<boolean> {
	const roots = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
	const isProject = hasProjects() || (await hasEdtWorkspaceMarkersInRoots(roots));
	await vscode.commands.executeCommand('setContext', IS_1C_PROJECT_CONTEXT, isProject);
	return isProject;
}

/**
 * Обновляет представления при появлении первого или исчезновении последнего проекта в рабочей области.
 */
export function registerProjectCreatedHandler(
	params: RegisterProjectCreatedHandlerParams
): vscode.Disposable {
	const { treeDataProvider, artifactsProvider, metadataTreeProvider, rebuildTesting } = params;
	let hadProjects = params.hadProjects;
	let trackedRoot = currentRoot();

	const syncViews = (): void => {
		const nowHasProjects = hasProjects();
		if (nowHasProjects === hadProjects) {
			return;
		}
		hadProjects = nowHasProjects;
		if (!sameOptionalRoot(currentRoot(), trackedRoot)) {
			return;
		}
		treeDataProvider.refresh();
		artifactsProvider.refresh();
		metadataTreeProvider.refresh();
		rebuildTesting?.();
	};

	const sub = vscode.Disposable.from(
		onDidChangeCurrentProject((change) => {
			trackedRoot = change.current;
		}),
		onDidChangeProjects(syncViews)
	);
	syncViews();
	return sub;
}

/**
 * Запускает post-open сценарии после активации (отложенное открытие руководства «С чего начать?»).
 */
export function runPostOpenProjectWorkflow(context: vscode.ExtensionContext): void {
	const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
	const targetRoot = context.globalState.get<string>(GET_STARTED_STATE_KEY);
	if (
		targetRoot === undefined ||
		!folders.some((folderPath) => sameProjectRoot(folderPath, targetRoot))
	) {
		return;
	}
	void context.globalState.update(GET_STARTED_STATE_KEY, undefined);
	openGetStartedWalkthrough(context, { scheduleDelayMs: 500 });
}
