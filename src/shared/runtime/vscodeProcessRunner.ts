/**
 * VS Code-адаптер запуска процессов: связывает `vscode.CancellationToken` с `AbortController`,
 * проверяет доверие рабочей области (`ensureWorkspaceTrusted` / `untrustedWorkspaceBlocks`)
 * и обрабатывает файл-триггер команд `.cursor/1c-agy-tools-run-command`.
 *
 * @module runtime/vscodeProcessRunner
 */

import * as vscode from 'vscode';
import { currentRoot, projectOf, runWithProject } from '../workspace/activeProjectState';
import { ensureWorkspaceTrusted, untrustedWorkspaceBlocks, WORKSPACE_TRUST_REQUIRED } from '../workspace/projectContextAdapter';
import {
	DEFAULT_MAX_OUTPUT_BYTES,
	executeProcess,
	type CancellableProcessResult,
	type CommandRun,
	type ProcessCommand,
	type ProgramCall,
} from './processExecutor';
import { logger } from './structuredLogger';

export {
	DEFAULT_MAX_OUTPUT_BYTES,
	type CancellableProcessResult,
	type CommandRun,
	type ProcessCommand,
	type ProgramCall,
};

const log = logger.scope('process');
const triggerLog = logger.scope('trigger');

const RUN_COMMAND_FILE = '1c-agy-tools-run-command';
const COMMAND_PREFIX = '1c-agy-tools.';

/** Опции выполнения отменяемого процесса через VS Code. */
export interface CancellableProcessOptions {
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	token?: vscode.CancellationToken;
	timeoutMs?: number;
	maxOutputBytes?: number;
	onOutput?: (chunk: string) => void;
	onCancel?: () => void | Promise<void>;
	onCancelled?: () => void;
	onExit?: () => void;
}

/**
 * Выполняет команду как отменяемый процесс с живым выводом и проверкой доверия.
 */
export async function runCancellableCommand(
	command: ProcessCommand,
	options?: CancellableProcessOptions
): Promise<CancellableProcessResult> {
	const invokeOnExit = (): void => {
		try {
			options?.onExit?.();
		} catch (error) {
			log.warn(`Уборка после запуска не удалась: ${(error as Error).message}`);
		}
	};

	if (options?.token?.isCancellationRequested) {
		invokeOnExit();
		return { success: false, stdout: '', stderr: '', exitCode: -1, cancelled: true };
	}

	if (untrustedWorkspaceBlocks(typeof command === 'string' ? command : command.file)) {
		options?.onOutput?.(`${WORKSPACE_TRUST_REQUIRED}\n`);
		invokeOnExit();
		return { success: false, stdout: '', stderr: WORKSPACE_TRUST_REQUIRED, exitCode: -1, cancelled: false };
	}

	const controller = new AbortController();
	const subscription = options?.token?.onCancellationRequested(() => {
		log.info('Получен запрос на отмену процесса');
		controller.abort();
	});

	try {
		return await executeProcess(command, {
			cwd: options?.cwd,
			env: options?.env,
			signal: controller.signal,
			timeoutMs: options?.timeoutMs,
			maxOutputBytes: options?.maxOutputBytes,
			onOutput: options?.onOutput,
			onCancel: options?.onCancel,
			onCancelled: options?.onCancelled,
			onExit: options?.onExit,
			onWarn: (message) => log.warn(message),
		});
	} finally {
		subscription?.dispose();
	}
}

/**
 * Выполняет команду, записанную в файле-триггере `.cursor/1c-agy-tools-run-command`, и удаляет файл.
 */
export async function runCommandFromFile(uri: vscode.Uri): Promise<void> {
	if (!ensureWorkspaceTrusted('команда из файла-триггера')) {
		return;
	}
	try {
		const doc = await vscode.workspace.openTextDocument(uri);
		const line = doc.getText().split(/\r?\n/)[0]?.trim() ?? '';
		if (!line.startsWith(COMMAND_PREFIX)) {
			triggerLog.warn(
				`неверный идентификатор в ${uri.fsPath} (ожидается строка, начинающаяся с ${COMMAND_PREFIX})`
			);
			await vscode.workspace.fs.delete(uri, { useTrash: false });
			return;
		}
		await vscode.workspace.fs.delete(uri, { useTrash: false });
		await vscode.commands.executeCommand(line);
		triggerLog.info(`выполнена команда ${line}`);
	} catch (error) {
		const errMsg = (error as Error).message;
		triggerLog.error(`ошибка при обработке ${uri.fsPath}: ${errMsg}`);
	}
}

/**
 * Следит за файлом-командой `.cursor/1c-agy-tools-run-command` во всех папках рабочей области.
 */
export function registerRunCommandFileWatcher(context: vscode.ExtensionContext): void {
	const watcher = vscode.workspace.createFileSystemWatcher(`**/.cursor/${RUN_COMMAND_FILE}`);
	const run = (uri: vscode.Uri) =>
		void runWithProject(projectOf(uri) ?? currentRoot(), () => runCommandFromFile(uri));
	watcher.onDidCreate(run);
	watcher.onDidChange(run);
	context.subscriptions.push(watcher);
}
