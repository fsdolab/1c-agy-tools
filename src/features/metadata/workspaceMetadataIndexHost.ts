/**
 * VS Code host-обёртка над {@link WorkspaceMetadataIndex}.
 *
 * Отвечает за:
 * - синглтон-реестр по {@link directoryKey};
 * - выбор каталога индекса: `.agt/metadata-index/v1/` при доверенной и доступной для записи
 *   рабочей области, иначе `<storageUri ?? globalStorageUri>/edt-metadata-index/<rootHash>/v1`;
 * - `FileSystemWatcher` `**\/*.{mdo,distr}` с debounce 400 мс и подписку на `onDidChangeMetadataFiles`;
 * - освобождение ресурсов при деактивации расширения (`disposeWorkspaceMetadataIndexHost`).
 *
 * @module workspaceMetadataIndexHost
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/runtime/structuredLogger';
import { directoryKey, sameOrUnder } from '../../shared/workspace/layoutScanner';
import { AGT_METADATA_INDEX_V1_REL_DIR } from '../../shared/projectStateDir';
import type { CommandsIndexSnapshot } from '../../shared/metadataIndexContract';
import { isWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import { onDidChangeMetadataFiles } from './metadataFileSync';
import { WorkspaceMetadataIndex } from './workspaceMetadataIndex';

const log = logger.scope('metadata-index');

const WATCHER_DEBOUNCE_MS = 400;

export interface WorkspaceMetadataIndexHostOptions {
	readonly externalFolders?: readonly string[];
	readonly supportEnabled?: boolean;
	readonly useWorkers?: boolean;
}

interface HostEntry {
	readonly key: string;
	readonly projectRoot: string;
	readonly index: WorkspaceMetadataIndex;
	readonly pendingPaths: Set<string>;
	timer?: NodeJS.Timeout;
	readonly disposables: vscode.Disposable[];
}

const registry = new Map<string, HostEntry>();
const inflightInit = new Map<string, Promise<WorkspaceMetadataIndex>>();

async function isDirectoryWritable(dirPath: string): Promise<boolean> {
	try {
		await fs.access(dirPath, fsSync.constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

function isPathInsideRoot(projectRoot: string, filePath: string): boolean {
	const rel = path.relative(path.resolve(projectRoot), path.resolve(filePath));
	return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isMetadataDescriptorPath(filePath: string): boolean {
	const lower = filePath.toLowerCase();
	return lower.endsWith('.mdo') || lower.endsWith('.distr');
}

async function resolveIndexRootForProject(
	context: vscode.ExtensionContext,
	projectRoot: string
): Promise<string> {
	const resolvedRoot = path.resolve(projectRoot);
	if (isWorkspaceTrusted() && (await isDirectoryWritable(resolvedRoot))) {
		return path.join(resolvedRoot, AGT_METADATA_INDEX_V1_REL_DIR);
	}
	const storageBase = context.storageUri?.fsPath ?? context.globalStorageUri?.fsPath ?? os.tmpdir();
	const rootHash = createHash('sha1').update(directoryKey(resolvedRoot)).digest('hex').slice(0, 12);
	return path.join(storageBase, 'edt-metadata-index', rootHash, 'v1');
}

function scheduleDeltaFlush(entry: HostEntry, filePath: string): void {
	if (!isMetadataDescriptorPath(filePath) || !isPathInsideRoot(entry.projectRoot, filePath)) {
		return;
	}
	entry.pendingPaths.add(path.resolve(filePath));
	if (entry.timer) {
		clearTimeout(entry.timer);
	}
	entry.timer = setTimeout(() => {
		entry.timer = undefined;
		void flushPendingDeltas(entry);
	}, WATCHER_DEBOUNCE_MS);
}

async function flushPendingDeltas(entry: HostEntry): Promise<void> {
	if (entry.timer) {
		clearTimeout(entry.timer);
		entry.timer = undefined;
	}
	if (entry.pendingPaths.size === 0) {
		return;
	}
	const batch = Array.from(entry.pendingPaths);
	entry.pendingPaths.clear();
	try {
		await entry.index.applyDelta(batch);
	} catch (err) {
		log.warn(`ошибка инкрементального обновления индекса: ${err instanceof Error ? err.message : String(err)}`);
	}
}

function disposeEntry(entry: HostEntry): void {
	if (entry.timer) {
		clearTimeout(entry.timer);
		entry.timer = undefined;
	}
	entry.pendingPaths.clear();
	for (const d of entry.disposables) {
		try {
			d.dispose();
		} catch {
			// ignore
		}
	}
	entry.disposables.length = 0;
	entry.index.dispose();
	if (registry.get(entry.key) === entry) {
		registry.delete(entry.key);
	}
}

/**
 * Возвращает или создаёт {@link WorkspaceMetadataIndex} для корня проекта.
 */
export async function getOrCreateWorkspaceMetadataIndex(
	context: vscode.ExtensionContext,
	projectRoot: string,
	options?: WorkspaceMetadataIndexHostOptions
): Promise<WorkspaceMetadataIndex> {
	const resolvedRoot = path.resolve(projectRoot);
	const key = directoryKey(resolvedRoot);
	const existing = registry.get(key);
	if (existing) {
		return existing.index;
	}

	const inflight = inflightInit.get(key);
	if (inflight) {
		return inflight;
	}

	const createPromise = (async () => {
		const indexRoot = await resolveIndexRootForProject(context, resolvedRoot);
		const index = new WorkspaceMetadataIndex({
			projectRoot: resolvedRoot,
			indexRoot,
			externalFolders: options?.externalFolders,
			supportEnabled: options?.supportEnabled,
			useWorkers: options?.useWorkers,
		});

		const entry: HostEntry = {
			key,
			projectRoot: resolvedRoot,
			index,
			pendingPaths: new Set<string>(),
			disposables: [],
		};

		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.file(resolvedRoot), '**/*.{mdo,distr}')
		);
		entry.disposables.push(
			watcher,
			watcher.onDidChange((uri) => scheduleDeltaFlush(entry, uri.fsPath)),
			watcher.onDidCreate((uri) => scheduleDeltaFlush(entry, uri.fsPath)),
			watcher.onDidDelete((uri) => scheduleDeltaFlush(entry, uri.fsPath)),
			onDidChangeMetadataFiles((files) => {
				for (const f of files) {
					scheduleDeltaFlush(entry, f);
				}
			})
		);

		registry.set(key, entry);
		context.subscriptions.push({
			dispose: () => {
				disposeEntry(entry);
			},
		});

		return index;
	})();

	inflightInit.set(key, createPromise);
	try {
		return await createPromise;
	} finally {
		inflightInit.delete(key);
	}
}

/**
 * Возвращает уже инициализированный {@link WorkspaceMetadataIndex} без создания нового.
 */
export function tryGetWorkspaceMetadataIndex(projectRoot: string): WorkspaceMetadataIndex | undefined {
	return registry.get(directoryKey(projectRoot))?.index;
}

/**
 * Неблокирующе возвращает кэшированный в L1 `CommandsIndexSnapshot` для корня `edtSrcRoot`.
 */
export function tryGetCommandsSnapshot(edtSrcRoot: string): CommandsIndexSnapshot | undefined {
	if (!edtSrcRoot) {
		return undefined;
	}
	for (const entry of registry.values()) {
		const snap = entry.index.tryGetCommandsSnapshot(edtSrcRoot);
		if (snap) {
			return snap;
		}
	}
	return undefined;
}

/**
 * Сбрасывает накопленные debounced-события и немедленно перепроверяет индекс проекта.
 */
export async function revalidateWorkspaceMetadataIndex(projectRoot: string): Promise<boolean> {
	const entry = registry.get(directoryKey(projectRoot));
	if (!entry) {
		return false;
	}
	await flushPendingDeltas(entry);
	return entry.index.revalidateNow();
}

/**
 * Освобождает активные экземпляры индекса метаданных и файловые наблюдатели,
 * относящиеся к указанному каталогу решения (сам каталог, вложенные или родительские корни).
 * Возвращает количество освобождённых записей.
 */
export function disposeWorkspaceMetadataIndexForRoot(targetRoot: string): number {
	const trimmed = targetRoot.trim();
	if (!trimmed) {
		return 0;
	}
	const resolvedTarget = path.resolve(trimmed);
	let disposedCount = 0;
	for (const entry of [...registry.values()]) {
		if (sameOrUnder(entry.projectRoot, resolvedTarget) || sameOrUnder(resolvedTarget, entry.projectRoot)) {
			disposeEntry(entry);
			disposedCount += 1;
		}
	}
	if (disposedCount > 0) {
		log.info(`освобождены наблюдатели индекса метаданных (${disposedCount}) перед операцией с ${resolvedTarget}`);
	}
	return disposedCount;
}

/**
 * Освобождает все активные экземпляры индекса метаданных и их файловые наблюдатели.
 */
export function disposeWorkspaceMetadataIndexHost(): void {
	for (const entry of [...registry.values()]) {
		disposeEntry(entry);
	}
	registry.clear();
}

export const WorkspaceMetadataIndexHost = {
	getOrCreate: getOrCreateWorkspaceMetadataIndex,
	tryGet: tryGetWorkspaceMetadataIndex,
	tryGetCommandsSnapshot,
	revalidate: revalidateWorkspaceMetadataIndex,
	disposeForRoot: disposeWorkspaceMetadataIndexForRoot,
	disposeAll: disposeWorkspaceMetadataIndexHost,
};
