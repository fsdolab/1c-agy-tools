/**
 * Адаптер контекста VS Code для проектов 1С:
 * - конфигурация проекта (`projectConfiguration`, `configurationWriteTarget`, `showWorkspaceRequired`);
 * - наблюдение за раскладкой и файлами проекта (`registerProjectLayoutWatch`, `onDidChangeProjectLayout`, `initWorkspaceProjects`);
 * - доверие к рабочей области (`ensureWorkspaceTrusted`, `withWorkspaceTrust`, `untrustedWorkspaceBlocks`);
 * - чистое открытие каталога в текущем окне без «призрачных» папок (`openFolderInCurrentWindowClean`, 0 `sync_fs`).
 *
 * @module workspace/projectContextAdapter
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { DEFAULT_PATHS, DEFAULT_TESTING } from '../runtime/conventions';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../projectStateDir';
import { logger } from '../runtime/structuredLogger';
import {
	currentRoot,
	getWorkspaceProjectsService,
	setWorkspaceMemento,
	workspaceFolderOf,
	workspaceFolderRefs,
} from './activeProjectState';
import {
	directoryKey,
	invalidateProjectLayout,
	invalidateProjectLayoutsContaining,
	invalidateProjectLayoutsForFile,
	invalidateProjectLayoutsForRemoval,
	setLayoutBoundaries,
	setLayoutExclusions,
	setTestsDirectory,
	writesToWorkspaceFolder,
} from './layoutScanner';
import { nestedWorkspaceFolders } from './projectDiscovery';

const trustLog = logger.scope('trust');

// ---------------------------------------------------------------------------
// Project configuration & write target
// ---------------------------------------------------------------------------

/**
 * Настройки `1c-agy-tools` для корня проекта: настройки с `scope: resource`
 * берутся из папки рабочей области этого проекта.
 */
export function projectConfiguration(root: string | undefined = currentRoot()): vscode.WorkspaceConfiguration {
	return vscode.workspace.getConfiguration('1c-agy-tools', root === undefined ? undefined : vscode.Uri.file(root));
}

/**
 * Куда писать настройку, чтобы её увидел `projectConfiguration(root)`.
 */
export function configurationWriteTarget(root: string): vscode.ConfigurationTarget {
	const folders = vscode.workspace.workspaceFolders ?? [];
	const inFolder = workspaceFolderOf(root, folders) !== undefined;
	return writesToWorkspaceFolder(folders.length, inFolder)
		? vscode.ConfigurationTarget.WorkspaceFolder
		: vscode.ConfigurationTarget.Workspace;
}

/** Просит открыть папку, если окно пустое. */
export function showWorkspaceRequired(): void {
	if ((vscode.workspace.workspaceFolders?.length ?? 0) > 0) {
		return;
	}
	void vscode.window.showErrorMessage('Откройте рабочую область для работы с проектом');
}

// ---------------------------------------------------------------------------
// Workspace trust
// ---------------------------------------------------------------------------

const NOTICE_INTERVAL_MS = 10_000;

export const WORKSPACE_TRUST_REQUIRED =
	'Папка не доверенная, расширение не запускает код из неё. Подтвердите доверие папке в VS Code и повторите.';

let lastNoticeAt = 0;
let readTrust: () => boolean = () => vscode.workspace.isTrusted;

export function setWorkspaceTrustProbe(probe?: () => boolean): void {
	readTrust = probe ?? (() => vscode.workspace.isTrusted);
}

export function isWorkspaceTrusted(): boolean {
	return readTrust();
}

export function ensureWorkspaceTrusted(action: string): boolean {
	if (isWorkspaceTrusted()) {
		return true;
	}
	trustLog.warn(`папка не доверенная, действие не выполнено: ${action}`);
	const now = Date.now();
	if (now - lastNoticeAt > NOTICE_INTERVAL_MS) {
		lastNoticeAt = now;
		void vscode.window.showWarningMessage(WORKSPACE_TRUST_REQUIRED);
	}
	return false;
}

export function withWorkspaceTrust<A extends unknown[], R>(
	action: string,
	handler: (...args: A) => R
): (...args: A) => R | undefined {
	return (...args: A) => (ensureWorkspaceTrusted(action) ? handler(...args) : undefined);
}

export function untrustedWorkspaceBlocks(action: string): boolean {
	if (isWorkspaceTrusted()) {
		return false;
	}
	trustLog.warn(`папка не доверенная, запуск отменён: ${action}`);
	return true;
}

export function onWorkspaceTrustGranted(onGranted: () => void): vscode.Disposable {
	return vscode.workspace.onDidGrantWorkspaceTrust(() => {
		trustLog.info('папке выдано доверие');
		onGranted();
	});
}

// ---------------------------------------------------------------------------
// Project layout watch
// ---------------------------------------------------------------------------

const MARKERS = '**/{*.xml,*.mdo,.project}';
const CONFIGURATION_FILES = new Set(['Configuration.xml', 'Configuration.mdo', '.project']);
const LAYOUT_SETTINGS = [
	'1c-agy-tools.path.out',
	'1c-agy-tools.artifacts.exclude',
	'1c-agy-tools.test.directoryName',
];
const DEBOUNCE_MS = 300;

export interface ProjectLayoutChange {
	projects: boolean;
}

const layoutChanged = new vscode.EventEmitter<ProjectLayoutChange>();

export const onDidChangeProjectLayout: vscode.Event<ProjectLayoutChange> = layoutChanged.event;

let layoutTimer: NodeJS.Timeout | undefined;
let layoutPending: ProjectLayoutChange | undefined;

export function notifyProjectLayoutChanged(change: ProjectLayoutChange): void {
	layoutPending = { projects: (layoutPending?.projects ?? false) || change.projects };
	if (layoutTimer) {
		clearTimeout(layoutTimer);
	}
	layoutTimer = setTimeout(() => {
		layoutTimer = undefined;
		const next = layoutPending ?? { projects: false };
		layoutPending = undefined;
		layoutChanged.fire(next);
	}, DEBOUNCE_MS);
}

export function changesConfigurations(file: string): boolean {
	return CONFIGURATION_FILES.has(path.basename(file));
}

interface LayoutSettings {
	exclusions: string[];
	testsDirectory: string;
}

const settingsCache = new Map<string, LayoutSettings>();

function layoutSettings(root?: string): LayoutSettings {
	const key = root === undefined ? '' : directoryKey(root);
	const cached = settingsCache.get(key);
	if (cached) {
		return cached;
	}
	const config = vscode.workspace.getConfiguration('1c-agy-tools', root === undefined ? undefined : vscode.Uri.file(root));
	const out = config.get<string>('path.out', DEFAULT_PATHS.out).replace(/\\/g, '/').replace(/^\.?\//, '');
	const build = out.split('/')[0];
	const excluded = config
		.get<string[]>('artifacts.exclude', [])
		.map((item) => item.replace(/\\/g, '/').replace(/^\.?\/|\/$/g, ''));
	const settings: LayoutSettings = {
		exclusions: [...new Set([build, ...excluded].filter((item) => item.length > 0 && !item.includes('/')))],
		testsDirectory: config.get<string>('test.directoryName', DEFAULT_TESTING.directoryName),
	};
	settingsCache.set(key, settings);
	return settings;
}

export function registerProjectLayoutWatch(context: vscode.ExtensionContext): void {
	settingsCache.clear();
	setLayoutExclusions((root) => layoutSettings(root).exclusions);
	setTestsDirectory((root) => layoutSettings(root).testsDirectory);
	const onMarker = (uri: vscode.Uri) => {
		if (invalidateProjectLayoutsForFile(uri.fsPath)) {
			notifyProjectLayoutChanged({ projects: changesConfigurations(uri.fsPath) });
		}
	};
	const onDeleted = (uri: vscode.Uri) => {
		const { forgotten, projects } = invalidateProjectLayoutsForRemoval(uri.fsPath);
		if (forgotten) {
			notifyProjectLayoutChanged({ projects });
		}
	};
	const forgetAll = (projects: boolean) => {
		settingsCache.clear();
		invalidateProjectLayout();
		notifyProjectLayoutChanged({ projects });
	};
	const markers = vscode.workspace.createFileSystemWatcher(MARKERS, false, true, false);
	const deletions = vscode.workspace.createFileSystemWatcher('**/*', true, true, false);

	context.subscriptions.push(
		markers,
		deletions,
		markers.onDidCreate(onMarker),
		markers.onDidDelete(onMarker),
		deletions.onDidDelete(onDeleted),
		vscode.workspace.onDidChangeWorkspaceFolders(() => forgetAll(false)),
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (LAYOUT_SETTINGS.some((setting) => event.affectsConfiguration(setting))) {
				forgetAll(true);
			}
		}),
		new vscode.Disposable(() => {
			if (layoutTimer) {
				clearTimeout(layoutTimer);
				layoutTimer = undefined;
			}
		})
	);
}

// ---------------------------------------------------------------------------
// Workspace projects initialization & clean window folder open (0 sync_fs)
// ---------------------------------------------------------------------------

function fileUris(uris: readonly vscode.Uri[]): string[] {
	return uris.filter((uri) => uri.scheme === 'file').map((uri) => uri.fsPath);
}

const DEFAULT_PROJECT_SETTING = '1c-agy-tools.project.default';

/**
 * Подключает хранилище выбора, ключи контекста, границы обхода и наблюдателей.
 */
export function initWorkspaceProjects(context: vscode.ExtensionContext): vscode.Disposable {
	const instance = getWorkspaceProjectsService();
	setWorkspaceMemento(context.workspaceState);
	setLayoutBoundaries((root) => nestedWorkspaceFolders(workspaceFolderRefs(), root));
	instance.attach({
		memento: context.workspaceState,
		setContext: (key, value) => void vscode.commands.executeCommand('setContext', key, value),
		notifyLayout: notifyProjectLayoutChanged,
	});

	const watcher = vscode.workspace.createFileSystemWatcher(`**/{${AGT_INFOBASE_LINKS_REL_PATH.replace(/\\/g, '/')},.env}`);
	const pmfWatcher = vscode.workspace.createFileSystemWatcher('**/DT-INF/PROJECT.PMF');
	const onPmfChanged = (uri: vscode.Uri): void => {
		const projectDir = path.dirname(path.dirname(uri.fsPath));
		invalidateProjectLayoutsContaining(projectDir);
		instance.scheduleRefresh();
	};
	void instance.refresh();

	return vscode.Disposable.from(
		watcher,
		pmfWatcher,
		watcher.onDidCreate((uri) => instance.projectFileChanged(uri.fsPath, true)),
		watcher.onDidChange((uri) => instance.projectFileEdited(uri.fsPath)),
		watcher.onDidDelete((uri) => instance.projectFileChanged(uri.fsPath, false)),
		pmfWatcher.onDidCreate(onPmfChanged),
		pmfWatcher.onDidChange(onPmfChanged),
		pmfWatcher.onDidDelete(onPmfChanged),
		vscode.workspace.onDidDeleteFiles((event) => instance.pathsRemoved(fileUris(event.files))),
		vscode.workspace.onDidRenameFiles((event) => {
			const files = event.files.filter((file) => file.oldUri.scheme === 'file' && file.newUri.scheme === 'file');
			instance.pathsRemoved(
				files.map((file) => file.oldUri.fsPath),
				files.map((file) => file.newUri.fsPath)
			);
		}),
		vscode.workspace.onDidChangeWorkspaceFolders(() => void instance.foldersChanged()),
		onDidChangeProjectLayout((change) => {
			if (change.projects) {
				void instance.refresh();
			}
		}),
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration(DEFAULT_PROJECT_SETTING)) {
				instance.updateCurrent();
			}
		}),
		new vscode.Disposable(() => instance.cancelScheduled())
	);
}

/**
 * Открывает каталог `dir` в текущем окне VS Code, предварительно удаляя несуществующие
 * («призрачные») папки рабочей области (0 `sync_fs`).
 */
export async function openFolderInCurrentWindowClean(dir: string): Promise<void> {
	const folders = vscode.workspace.workspaceFolders ?? [];
	const deadFlags = await Promise.all(
		folders.map(async (f) => {
			if (f.uri.scheme !== 'file') {
				return false;
			}
			try {
				await fs.access(f.uri.fsPath);
				return false;
			} catch {
				return true;
			}
		})
	);
	const deadIndices: number[] = [];
	for (let i = 0; i < deadFlags.length; i += 1) {
		if (deadFlags[i]) {
			deadIndices.push(i);
		}
	}
	if (folders.length > 0 && deadIndices.length === folders.length) {
		await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), false);
		return;
	}
	for (let i = deadIndices.length - 1; i >= 0; i -= 1) {
		const idx = deadIndices[i];
		const updated = new Promise<void>((resolve) => {
			let settled = false;
			const timer = setTimeout(() => {
				if (!settled) {
					settled = true;
					sub.dispose();
					resolve();
				}
			}, 300);
			const sub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
				if (!settled) {
					settled = true;
					clearTimeout(timer);
					sub.dispose();
					resolve();
				}
			});
			const ok = vscode.workspace.updateWorkspaceFolders(idx, 1);
			if (!ok && !settled) {
				settled = true;
				clearTimeout(timer);
				sub.dispose();
				resolve();
			}
		});
		await updated;
	}
	const current = vscode.workspace.workspaceFolders ?? [];
	const targetKey = directoryKey(dir);
	const alreadyOpen = current.some(
		(f) => f.uri.scheme === 'file' && directoryKey(f.uri.fsPath) === targetKey
	);
	if (!alreadyOpen) {
		vscode.workspace.updateWorkspaceFolders(current.length, 0, {
			uri: vscode.Uri.file(dir),
			name: path.basename(dir) || dir,
		});
	}
}
