/**
 * Структурированный журнал расширения и неблокирующие уведомления строки состояния.
 *
 * Объединяет канал вывода `LogOutputChannel` и рутинные status-bar уведомления.
 *
 * @module runtime/structuredLogger
 */

import * as vscode from 'vscode';

const OUTPUT_CHANNEL_NAME = '1C-AGY Tools';
const EXTENSION_ID = 'fsdolab.1c-agy-tools';

/** Команда окна, показывающая канал Output: к префиксу дописывается идентификатор канала. */
const SHOW_CHANNEL_COMMAND = 'workbench.action.output.show.';

/** Сколько держать сообщение в строке состояния, мс. */
const STATUS_TIMEOUT_MS = 4_000;

let outputChannel: vscode.LogOutputChannel | undefined;

function getChannel(): vscode.LogOutputChannel {
	outputChannel ??= vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME, { log: true });
	return outputChannel;
}

/**
 * Раскрывает панель Output на заданном канале.
 *
 * Журнал (`{ log: true }`) Cursor регистрирует под идентификатором с суффиксом
 * рабочей области, поэтому канал сначала ищется среди команд окна; если команды
 * нет или их несколько, используется `channel.show(true)`.
 */
export async function revealOutputChannel(channel: vscode.OutputChannel): Promise<void> {
	const command = `${SHOW_CHANNEL_COMMAND}${EXTENSION_ID}.${channel.name.replace(/[\\/:*?"<>|]/g, '')}`;
	const found = (await vscode.commands.getCommands(true)).filter(
		(id) => id === command || id.startsWith(`${command}.`)
	);
	if (found.length === 1) {
		await vscode.commands.executeCommand(found[0]);
		return;
	}
	channel.show(true);
}

function withScope(scope: string, message: string): string {
	return `[${scope}] ${message}`;
}

/**
 * `true` для уровней `Debug` и `Trace`, но не для `Off` (`Off = 0`).
 */
export function isVerboseLevel(level: vscode.LogLevel): boolean {
	return level !== vscode.LogLevel.Off && level <= vscode.LogLevel.Debug;
}

/** Логгер компонента: пишет с постоянным префиксом `[компонент]`. */
export interface ScopedLogger {
	error(message: string): void;
	warn(message: string): void;
	info(message: string): void;
	debug(message: string): void;
	trace(message: string): void;
}

/**
 * Единый журнал расширения поверх `LogOutputChannel`.
 */
export const logger = {
	error(message: string): void {
		getChannel().error(message);
	},

	warn(message: string): void {
		getChannel().warn(message);
	},

	info(message: string): void {
		getChannel().info(message);
	},

	debug(message: string): void {
		getChannel().debug(message);
	},

	trace(message: string): void {
		getChannel().trace(message);
	},

	scope(name: string): ScopedLogger {
		return {
			error: (message: string) => getChannel().error(withScope(name, message)),
			warn: (message: string) => getChannel().warn(withScope(name, message)),
			info: (message: string) => getChannel().info(withScope(name, message)),
			debug: (message: string) => getChannel().debug(withScope(name, message)),
			trace: (message: string) => getChannel().trace(withScope(name, message)),
		};
	},

	isDebugEnabled(): boolean {
		return isVerboseLevel(getChannel().logLevel);
	},

	show(): void {
		void revealOutputChannel(getChannel());
	},

	dispose(): void {
		outputChannel?.dispose();
		outputChannel = undefined;
	},
};

const uiLog = logger.scope('ui');

/**
 * Сообщает об успешном рутинном действии в строке состояния и журнале.
 */
export function notifyQuiet(message: string): void {
	uiLog.info(message);
	vscode.window.setStatusBarMessage(`$(check) ${message}`, STATUS_TIMEOUT_MS);
}

/**
 * Сообщает о неудачном рутинном действии в строке состояния и журнале.
 */
export function notifyQuietFailure(message: string): void {
	uiLog.error(message);
	vscode.window.setStatusBarMessage(`$(error) ${message}`, STATUS_TIMEOUT_MS);
}

/**
 * Сообщает о текущей длительной операции в строке состояния и журнале.
 */
export function notifyBusy(message: string): vscode.Disposable {
	uiLog.info(message);
	return vscode.window.setStatusBarMessage(`$(sync~spin) ${message}`);
}
