/**
 * Менеджер снимков состояния отладчика 1С (Вариант А — без MCP):
 * при останове снимает стек вызовов (до 50 кадров) и переменные верхнего кадра (до 100),
 * атомарно сохраняет JSON в `%TEMP%/1c-agy-debug-snapshot.json` и `<root>/.agt/debug-snapshot.json`,
 * а также копирует Markdown-сводку в буфер обмена для передачи ИИ-агенту.
 *
 * @module debugSnapshot
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/runtime/structuredLogger';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import { projectStatePath } from '../../shared/projectStateDir';
import { isWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import { DEBUG_TYPE } from './debugConstants';
import {
	DEFAULT_SNAPSHOT_VALUE_MAX_LEN,
	formatDebugSnapshotMarkdown,
	truncateSnapshotValue,
	type DebugSnapshotDto,
	type DebugSnapshotFrameDto,
	type DebugSnapshotVariableDto,
} from './debugSnapshotCore';

export {
	DEFAULT_SNAPSHOT_VALUE_MAX_LEN,
	formatDebugSnapshotMarkdown,
	truncateSnapshotValue,
	type DebugSnapshotDto,
	type DebugSnapshotFrameDto,
	type DebugSnapshotVariableDto,
};

const log = logger.scope('dap');

const MAX_FRAMES = 50;
const MAX_VARIABLES = 100;
const TEMP_SNAPSHOT_FILENAME = '1c-agy-debug-snapshot.json';

interface DapThread {
	id: number;
	name?: string;
}

interface DapStackFrame {
	id: number;
	name?: string;
	line?: number;
	column?: number;
	source?: { name?: string; path?: string };
}

interface DapScope {
	name?: string;
	variablesReference?: number;
	expensive?: boolean;
}

interface DapVariable {
	name?: string;
	value?: string;
	type?: string;
	variablesReference?: number;
}

export interface DebugSnapshotManager extends vscode.Disposable {
	onStopped(session: vscode.DebugSession, body?: unknown): Promise<void>;
	copyLatestSnapshot(): Promise<void>;
	getLatestSnapshot(): DebugSnapshotDto | undefined;
}

async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
	const dir = path.dirname(targetPath);
	await fs.mkdir(dir, { recursive: true });
	const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`);
	try {
		await fs.writeFile(tmpPath, content, 'utf8');
		await fs.rename(tmpPath, targetPath);
	} catch (err) {
		await fs.rm(tmpPath, { force: true }).catch(() => undefined);
		throw err;
	}
}

export interface NativeSnapshotProvider {
	captureCachedSnapshot(
		threadId: number | undefined,
		maxFrames?: number,
		maxVariables?: number
	): Promise<
		| {
			readonly threadId: number;
			readonly frames: ReadonlyArray<{
				id: number;
				name: string;
				line?: number;
				column?: number;
				source?: { name?: string; path?: string };
			}>;
			readonly variables: ReadonlyArray<{
				name: string;
				value: string;
				type?: string;
				variablesReference?: number;
			}>;
		}
		| undefined
	>;
}

export type NativeSnapshotLookup = (sessionId: string) => NativeSnapshotProvider | undefined;

async function captureSessionSnapshot(
	session: vscode.DebugSession,
	stoppedBody?: unknown,
	nativeLookup?: NativeSnapshotLookup
): Promise<DebugSnapshotDto | undefined> {
	const bodyObj = (stoppedBody && typeof stoppedBody === 'object' ? stoppedBody : {}) as {
		reason?: unknown;
		description?: unknown;
		threadId?: unknown;
	};
	const reason = typeof bodyObj.reason === 'string' && bodyObj.reason ? bodyObj.reason : 'pause';
	const description = typeof bodyObj.description === 'string' && bodyObj.description ? bodyObj.description : undefined;

	let threadId = typeof bodyObj.threadId === 'number' ? bodyObj.threadId : undefined;
	if (threadId === undefined) {
		const activeStack = (vscode.debug as { activeStackItem?: { threadId?: number; frameId?: number } }).activeStackItem;
		if (typeof activeStack?.threadId === 'number') {
			threadId = activeStack.threadId;
		}
	}

	// Zero-HTTP fast-path: reuse cached frames & top-frame locals directly from the inline native session.
	const nativeSession = nativeLookup?.(session.id);
	if (nativeSession) {
		try {
			const cached = await nativeSession.captureCachedSnapshot(threadId, MAX_FRAMES, MAX_VARIABLES);
			if (cached) {
				return {
					timestamp: new Date().toISOString(),
					sessionId: session.id,
					sessionName: session.name,
					sessionType: session.type,
					reason,
					...(description ? { description } : {}),
					threadId: cached.threadId,
					frames: cached.frames.map((frame) => {
						const source = frame.source?.path || frame.source?.name;
						return {
							id: frame.id,
							name: frame.name ?? '<без имени>',
							...(source ? { source } : {}),
							...(typeof frame.line === 'number' ? { line: frame.line } : {}),
							...(typeof frame.column === 'number' ? { column: frame.column } : {}),
						};
					}),
					variables: cached.variables.map((item) => ({
						name: item.name ?? '',
						value: truncateSnapshotValue(String(item.value ?? ''), DEFAULT_SNAPSHOT_VALUE_MAX_LEN),
						...(typeof item.type === 'string' && item.type ? { type: item.type } : {}),
						scope: 'Локальные',
						...(typeof item.variablesReference === 'number' && item.variablesReference > 0
							? { variablesReference: item.variablesReference }
							: {}),
					})),
				};
			}
		} catch (err) {
			log.debug(`Не удалось получить кэшированный снимок нативной сессии: ${String(err)}`);
		}
	}

	if (threadId === undefined) {
		const threadsRes = (await session.customRequest('threads')) as { threads?: DapThread[] } | undefined;
		threadId = threadsRes?.threads?.[0]?.id;
	}

	if (threadId === undefined) {
		return undefined;
	}

	const stackRes = (await session.customRequest('stackTrace', {
		threadId,
		startFrame: 0,
		levels: MAX_FRAMES,
	})) as { stackFrames?: DapStackFrame[] } | undefined;

	const rawFrames = Array.isArray(stackRes?.stackFrames) ? stackRes.stackFrames.slice(0, MAX_FRAMES) : [];
	const frames: DebugSnapshotFrameDto[] = rawFrames.map((frame) => {
		const source = frame.source?.path || frame.source?.name;
		return {
			id: frame.id,
			name: frame.name ?? '<без имени>',
			...(source ? { source } : {}),
			...(typeof frame.line === 'number' ? { line: frame.line } : {}),
			...(typeof frame.column === 'number' ? { column: frame.column } : {}),
		};
	});

	const variables: DebugSnapshotVariableDto[] = [];
	const topFrameId = frames[0]?.id;
	if (typeof topFrameId === 'number') {
		try {
			const scopesRes = (await session.customRequest('scopes', { frameId: topFrameId })) as
				| { scopes?: DapScope[] }
				| undefined;
			const scopes = Array.isArray(scopesRes?.scopes) ? scopesRes.scopes : [];
			for (const scope of scopes) {
				if (variables.length >= MAX_VARIABLES) {
					break;
				}
				const ref = scope.variablesReference;
				if (typeof ref !== 'number' || ref <= 0) {
					continue;
				}
				const remaining = MAX_VARIABLES - variables.length;
				const varsRes = (await session.customRequest('variables', {
					variablesReference: ref,
					start: 0,
					count: remaining,
				})) as { variables?: DapVariable[] } | undefined;
				const list = Array.isArray(varsRes?.variables) ? varsRes.variables : [];
				for (const item of list) {
					if (variables.length >= MAX_VARIABLES) {
						break;
					}
					variables.push({
						name: item.name ?? '',
						value: truncateSnapshotValue(String(item.value ?? ''), DEFAULT_SNAPSHOT_VALUE_MAX_LEN),
						...(typeof item.type === 'string' && item.type ? { type: item.type } : {}),
						...(typeof scope.name === 'string' && scope.name ? { scope: scope.name } : {}),
						...(typeof item.variablesReference === 'number' && item.variablesReference > 0
							? { variablesReference: item.variablesReference }
							: {}),
					});
				}
			}
		} catch (err) {
			log.debug(`Не удалось получить переменные верхнего кадра для снимка: ${String(err)}`);
		}
	}

	return {
		timestamp: new Date().toISOString(),
		sessionId: session.id,
		sessionName: session.name,
		sessionType: session.type,
		reason,
		...(description ? { description } : {}),
		threadId,
		frames,
		variables,
	};
}

async function persistSnapshotFiles(snapshot: DebugSnapshotDto): Promise<void> {
	const json = JSON.stringify(snapshot, null, 2);
	const tempFile = path.join(os.tmpdir(), TEMP_SNAPSHOT_FILENAME);
	try {
		await writeFileAtomic(tempFile, json);
	} catch (err) {
		log.warn(`Не удалось записать снимок отладки во временный файл ${tempFile}: ${String(err)}`);
	}

	if (isWorkspaceTrusted()) {
		const root = currentRoot();
		if (root) {
			const projectFile = projectStatePath(root, 'debug-snapshot.json');
			try {
				await writeFileAtomic(projectFile, json);
			} catch (err) {
				log.warn(`Не удалось записать снимок отладки в ${projectFile}: ${String(err)}`);
			}
		}
	}
}

/**
 * Создаёт менеджер снимков состояния отладки 1С без использования MCP.
 */
export function createDebugSnapshotManager(
	_context: vscode.ExtensionContext,
	nativeLookup?: NativeSnapshotLookup
): DebugSnapshotManager {
	let latestSnapshot: DebugSnapshotDto | undefined;
	let disposed = false;

	return {
		async onStopped(session: vscode.DebugSession, body?: unknown): Promise<void> {
			if (disposed || session.type !== DEBUG_TYPE) {
				return;
			}
			try {
				const snapshot = await captureSessionSnapshot(session, body, nativeLookup);
				if (!snapshot || disposed) {
					return;
				}
				latestSnapshot = snapshot;
				await persistSnapshotFiles(snapshot);
			} catch (err) {
				log.debug(`Ошибка формирования снимка при останове отладчика: ${String(err)}`);
			}
		},

		async copyLatestSnapshot(): Promise<void> {
			if (disposed) {
				return;
			}
			let snapshot = latestSnapshot;
			const session = vscode.debug.activeDebugSession;
			if (session && session.type === DEBUG_TYPE) {
				try {
					const fresh = await captureSessionSnapshot(session, { reason: 'manual' }, nativeLookup);
					if (fresh && fresh.frames.length > 0) {
						snapshot = fresh;
						latestSnapshot = fresh;
						await persistSnapshotFiles(fresh);
					}
				} catch {
					// Сессия может быть не на паузе — используем последний сохранённый снимок.
				}
			}

			if (!snapshot) {
				void vscode.window.showInformationMessage(
					'Нет снимка состояния отладчика. Остановите выполнение на точке останова.'
				);
				return;
			}

			const markdown = formatDebugSnapshotMarkdown(snapshot);
			await vscode.env.clipboard.writeText(markdown);
			void vscode.window.showInformationMessage('Снимок состояния отладчика скопирован в буфер обмена (Markdown).');
		},

		getLatestSnapshot(): DebugSnapshotDto | undefined {
			return latestSnapshot;
		},

		dispose(): void {
			disposed = true;
			latestSnapshot = undefined;
		},
	};
}
