/**
 * Clean-room синхронизация файлов описаний метаданных и подписки навигатора (`0 sync_fs`).
 *
 * @module metadataFileSync
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { onDidChangeCurrentProject, onDidChangeProjects } from '../../shared/workspace/activeProjectState';
import { directoryKey } from '../../shared/workspace/layoutScanner';
import { onDidChangeProjectLayout } from '../../shared/workspace/projectContextAdapter';
import type { MetadataNavigatorController } from './metadataNavigatorController';
import { METADATA_NAVIGATOR_VIEW_ID, type MetadataNavigatorViewProvider } from './metadataNavigatorView';

const changedEmitter = new vscode.EventEmitter<readonly string[]>();
const movedEmitter = new vscode.EventEmitter<MetadataFileMove>();

const DEFAULT_SETTLE_MS = 300;
const MISSING_VERSION = 'нет файла';

/** Событие сохранения файлов описаний метаданных редакторами. */
export const onDidChangeMetadataFiles: vscode.Event<readonly string[]> = changedEmitter.event;

/** Уведомляет подписчиков об изменении указанных файлов описаний. */
export function notifyMetadataFilesChanged(files: readonly (string | undefined)[]): void {
	const valid = files.filter((file): file is string => typeof file === 'string' && file.length > 0);
	if (valid.length > 0) {
		changedEmitter.fire(valid);
	}
}

/** Данные о переименовании или удалении файла описания. */
export interface MetadataFileMove {
	readonly from: string;
	readonly to?: string;
}

/** Сообщает о перемещении или удалении файла описания. */
export function notifyMetadataFileMoved(move: MetadataFileMove): void {
	movedEmitter.fire(move);
}

/** Возвращает SHA-1 содержимого файла или маркер отсутствия. */
export async function metadataFileVersion(file: string): Promise<string> {
	try {
		return createHash('sha1').update(await fs.readFile(file)).digest('hex');
	} catch {
		return MISSING_VERSION;
	}
}

/** Наблюдатель за конкретным файлом описания метаданных. */
export interface MetadataFileWatch extends vscode.Disposable {
	readonly onDidChange: vscode.Event<void>;
	remember(): Promise<void>;
	moved(): MetadataFileMove | undefined;
	run<T>(operation: () => Promise<T>): Promise<T>;
}

/** Создаёт наблюдатель за внешними и редакторскими изменениями файла описания. */
export function watchMetadataFile(
	file: string,
	knownVersion: string,
	settleMs = DEFAULT_SETTLE_MS
): MetadataFileWatch {
	const targetKey = directoryKey(file);
	const changeEmitter = new vscode.EventEmitter<void>();
	const watcher = vscode.workspace.createFileSystemWatcher(
		new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), path.basename(file))
	);

	let rememberedVersion = knownVersion;
	let lastReportedVersion: string | undefined;
	let lastMove: MetadataFileMove | undefined;
	let activeOperations = 0;
	let pendingCheck = false;
	let disposed = false;
	let debounceTimer: NodeJS.Timeout | undefined;

	const evaluateVersion = async (): Promise<void> => {
		debounceTimer = undefined;
		if (disposed) {
			return;
		}
		if (activeOperations > 0) {
			pendingCheck = true;
			return;
		}
		const current = await metadataFileVersion(file);
		if (disposed) {
			return;
		}
		if (activeOperations > 0) {
			pendingCheck = true;
			return;
		}
		if (current === rememberedVersion || current === lastReportedVersion) {
			return;
		}
		lastReportedVersion = current;
		changeEmitter.fire();
	};

	const scheduleCheck = (): void => {
		if (disposed) {
			return;
		}
		if (activeOperations > 0) {
			pendingCheck = true;
			return;
		}
		if (debounceTimer) {
			clearTimeout(debounceTimer);
		}
		debounceTimer = setTimeout(() => void evaluateVersion(), settleMs);
	};

	const subscriptions: vscode.Disposable[] = [
		watcher,
		watcher.onDidChange(scheduleCheck),
		watcher.onDidCreate(scheduleCheck),
		watcher.onDidDelete(scheduleCheck),
		onDidChangeMetadataFiles((files) => {
			if (files.some((entry) => directoryKey(entry) === targetKey)) {
				scheduleCheck();
			}
		}),
		movedEmitter.event((move) => {
			if (directoryKey(move.from) === targetKey) {
				lastMove = move;
			}
		}),
		changeEmitter,
	];

	scheduleCheck();

	return {
		onDidChange: changeEmitter.event,
		async remember(): Promise<void> {
			rememberedVersion = await metadataFileVersion(file);
			lastReportedVersion = undefined;
			if (rememberedVersion !== MISSING_VERSION) {
				lastMove = undefined;
			}
		},
		moved(): MetadataFileMove | undefined {
			return lastMove;
		},
		async run<T>(operation: () => Promise<T>): Promise<T> {
			activeOperations += 1;
			try {
				return await operation();
			} finally {
				activeOperations -= 1;
				if (activeOperations === 0 && pendingCheck) {
					pendingCheck = false;
					scheduleCheck();
				}
			}
		},
		dispose(): void {
			disposed = true;
			if (debounceTimer) {
				clearTimeout(debounceTimer);
				debounceTimer = undefined;
			}
			for (const subscription of subscriptions) {
				subscription.dispose();
			}
		},
	};
}

/** Регистрирует подписки обновления навигатора метаданных при смене настроек, проекта и раскладки. */
export function registerMetadataWatchers(
	metadataTreeProvider: MetadataNavigatorController,
	metadataNavigatorProvider?: MetadataNavigatorViewProvider
): vscode.Disposable[] {
	return [
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (!event.affectsConfiguration('1c-agy-tools.metadata')) {
				return;
			}
			void metadataTreeProvider.refresh();
		}),
		onDidChangeCurrentProject(() => {
			const refreshing = metadataTreeProvider.refreshForCurrentProject();
			metadataNavigatorProvider?.resetForProject();
			void vscode.window.withProgress({ location: { viewId: METADATA_NAVIGATOR_VIEW_ID } }, () => refreshing);
		}),
		onDidChangeProjectLayout(() => void metadataTreeProvider.syncWithProjectLayout()),
		onDidChangeProjects(() => void metadataTreeProvider.syncWithProjectLayout()),
	];
}
