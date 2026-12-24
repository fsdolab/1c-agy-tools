/**
 * Менеджер сигналов завершения задач и привязки терминалов к проектам 1С.
 *
 * Объединяет бывшие `taskFinishSignal.ts` и `terminalProjects.ts` без синхронных
 * операций ФС (`*Sync`).
 *
 * @module features/tasks/taskSignalManager
 */

import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import { logger, notifyQuiet, notifyQuietFailure } from '../../shared/runtime/structuredLogger';
import { workspaceFolderOf } from '../../shared/workspace/activeProjectState';
import { untrustedWorkspaceBlocks } from '../../shared/workspace/projectContextAdapter';
import { sameProjectRoot } from '../../shared/workspace/projectDiscovery';

const log = logger.scope('task-signal');

/** Режим уведомления о завершении команды. */
export type FinishNotifyMode = 'always' | 'onError' | 'never';

/** Итог завершившейся задачи. */
export interface TaskFinishOutcome {
	name: string;
	exitCode: number;
	durationMs: number;
}

/** Имя и источник задачи для сопоставления с терминалом VS Code. */
export interface TaskLabel {
	name: string;
	source: string;
}

/** Параметры терминала команды в режиме `execution.useTasks === false`. */
export interface ProjectTerminalOptions {
	name: string;
	cwd: string;
	env?: NodeJS.ProcessEnv;
	root?: string;
}

let activeGroup = false;
const finishListeners = new Set<(outcome: TaskFinishOutcome) => void>();
const terminalRoots = new WeakMap<vscode.Terminal, string>();
const taskRoots = new Map<string, string>();

/** Определяет, нужно ли показывать сигнал при выбранном режиме уведомлений. */
export function shouldNotify(mode: FinishNotifyMode, exitCode: number): boolean {
	if (mode === 'never') {
		return false;
	}
	return mode === 'always' || exitCode !== 0;
}

/** Форматирует длительность выполнения словами (секунды / минуты и секунды). */
export function formatDuration(durationMs: number): string {
	const secondsTotal = Math.max(0, Math.round(durationMs / 1000));
	if (secondsTotal < 60) {
		return `${secondsTotal} с`;
	}
	const minutes = Math.floor(secondsTotal / 60);
	const seconds = secondsTotal % 60;
	return seconds === 0 ? `${minutes} мин` : `${minutes} мин ${seconds} с`;
}

/** Строит сообщение о завершении одиночной команды. */
export function finishMessage(outcome: TaskFinishOutcome): string {
	const duration = formatDuration(outcome.durationMs);
	return outcome.exitCode === 0
		? `${outcome.name}: готово за ${duration}`
		: `${outcome.name}: ошибка, код ${outcome.exitCode} (${duration})`;
}

/** Строит сводное сообщение о завершении цепочки команд. */
export function groupFinishMessage(
	label: string,
	outcomes: readonly TaskFinishOutcome[],
	durationMs: number
): string {
	const failedCount = outcomes.filter((item) => item.exitCode !== 0).length;
	const duration = formatDuration(durationMs);
	return failedCount === 0
		? `${label}: готово за ${duration}, шагов ${outcomes.length}`
		: `${label}: ошибок ${failedCount} из ${outcomes.length} (${duration})`;
}

/** Подписывает наблюдателя на исходы завершившихся команд. */
export function onTaskFinished(listener: (outcome: TaskFinishOutcome) => void): () => void {
	finishListeners.add(listener);
	return () => finishListeners.delete(listener);
}

/** Выполняет группу команд с единым сигналом завершения в конце. */
export async function withGroupedFinishSignals<T>(
	label: string,
	run: () => Promise<T>,
	succeeded?: (result: T) => boolean
): Promise<T> {
	if (activeGroup) {
		return run();
	}
	const outcomes: TaskFinishOutcome[] = [];
	const unsubscribe = onTaskFinished((outcome) => outcomes.push(outcome));
	const startedAt = Date.now();
	activeGroup = true;
	let failed: boolean | undefined;
	try {
		const result = await run();
		failed = succeeded ? !succeeded(result) : undefined;
		return result;
	} catch (error) {
		failed = true;
		throw error;
	} finally {
		unsubscribe();
		activeGroup = false;
		emitGroupFinished(label, outcomes, Date.now() - startedAt, failed);
	}
}

/** Регистрирует исход завершившейся задачи и подаёт сигнал вне активной группы. */
export function signalTaskFinished(outcome: TaskFinishOutcome): void {
	for (const listener of [...finishListeners]) {
		listener(outcome);
	}
	if (activeGroup) {
		return;
	}
	const mode = readNotifyMode();
	if (!shouldNotify(mode, outcome.exitCode)) {
		return;
	}
	dispatchSignal(finishMessage(outcome), outcome.exitCode === 0);
}

/** Системная команда воспроизведения звука завершения по платформе ОС. */
export function soundCommand(
	platform: NodeJS.Platform,
	success: boolean
): { file: string; args: string[] } | undefined {
	if (platform === 'win32') {
		const sound = success ? 'Asterisk' : 'Hand';
		const script = `[System.Media.SystemSounds]::${sound}.Play(); Start-Sleep -Milliseconds 800`;
		return { file: 'powershell', args: ['-NoProfile', '-NonInteractive', '-Command', script] };
	}
	if (platform === 'darwin') {
		const sound = success ? 'Glass' : 'Basso';
		return { file: 'afplay', args: [`/System/Library/Sounds/${sound}.aiff`] };
	}
	if (platform === 'linux') {
		const sound = success ? 'complete' : 'dialog-error';
		return { file: 'paplay', args: [`/usr/share/sounds/freedesktop/stereo/${sound}.oga`] };
	}
	return undefined;
}

/** Формирует имя терминала задачи так же, как это делает VS Code. */
export function taskTerminalName(task: TaskLabel, folder: string | undefined, workspaceFile: boolean): string {
	if (!workspaceFile) {
		return task.name;
	}
	const prefix = `${task.source}: ${task.name}`;
	return folder === undefined ? prefix : `${prefix} (${folder})`;
}

/** Привязывает имя терминала задачи к корню проекта. */
export function rememberTaskProject(task: TaskLabel, root: string): void {
	const folderName = workspaceFolderOf(root)?.name;
	const candidates = new Set([
		taskTerminalName(task, folderName, vscode.workspace.workspaceFile !== undefined),
		task.name,
		...(folderName === undefined ? [] : [`${task.name} (${folderName})`]),
	]);
	for (const name of candidates) {
		taskRoots.set(name, root);
	}
}

/** Привязывает открытый терминал к корню проекта. */
export function rememberTerminalProject(terminal: vscode.Terminal, root: string): void {
	terminalRoots.set(terminal, root);
}

/** Возвращает корень проекта для терминала задачи или команды. */
export function terminalProjectRoot(terminal: vscode.Terminal): string | undefined {
	return terminalRoots.get(terminal) ?? taskRoots.get(terminal.name);
}

/** Находит открытый терминал с теми же именем, каталогом и окружением. */
export function reusableTerminal(
	terminals: readonly vscode.Terminal[],
	name: string,
	cwd: string,
	env?: NodeJS.ProcessEnv
): vscode.Terminal | undefined {
	return terminals.find((terminal) => {
		const createdCwd = readTerminalCwd(terminal);
		return (
			terminal.name === name &&
			createdCwd !== undefined &&
			sameProjectRoot(createdCwd, cwd) &&
			hasMatchingEnv(readTerminalEnv(terminal), env)
		);
	});
}

/** Возвращает или создаёт терминал проекта для режима без VS Code Tasks. */
export function projectTerminal(options: ProjectTerminalOptions): vscode.Terminal | undefined {
	if (untrustedWorkspaceBlocks(`терминал ${options.name}`)) {
		return undefined;
	}
	const env = options.env ? { ...process.env, ...options.env } : undefined;
	const terminal =
		reusableTerminal(vscode.window.terminals, options.name, options.cwd, env) ??
		// eslint-disable-next-line no-restricted-syntax -- execution.useTasks === false: терминал выбран пользователем
		vscode.window.createTerminal({ name: options.name, cwd: options.cwd, env });
	if (options.root !== undefined) {
		rememberTerminalProject(terminal, options.root);
	}
	return terminal;
}

function emitGroupFinished(
	label: string,
	outcomes: readonly TaskFinishOutcome[],
	durationMs: number,
	failed?: boolean
): void {
	const hasError = failed ?? outcomes.some((item) => item.exitCode !== 0);
	if (!shouldNotify(readNotifyMode(), hasError ? 1 : 0)) {
		return;
	}
	dispatchSignal(groupFinishMessage(label, outcomes, durationMs), !hasError);
}

function readNotifyMode(): FinishNotifyMode {
	const raw = vscode.workspace
		.getConfiguration('1c-agy-tools')
		.get<string>('notifications.onCommandFinish', 'always');
	return raw === 'never' || raw === 'onError' ? raw : 'always';
}

function isSoundEnabled(): boolean {
	return vscode.workspace.getConfiguration('1c-agy-tools').get<boolean>('notifications.sound', true);
}

function dispatchSignal(message: string, success: boolean): void {
	if (isSoundEnabled()) {
		playNotificationSound(success);
	}
	if (success) {
		notifyQuiet(message);
	} else {
		notifyQuietFailure(message);
	}
}

function playNotificationSound(success: boolean): void {
	const cmd = soundCommand(process.platform, success);
	if (!cmd) {
		return;
	}
	execFile(cmd.file, cmd.args, { windowsHide: true, timeout: 5000 }, (error) => {
		if (error) {
			log.debug(`звук завершения не проигран: ${error.message}`);
		}
	});
}

type TerminalEnvMap = Readonly<Record<string, string | null | undefined>>;

function readTerminalCwd(terminal: vscode.Terminal): string | undefined {
	const options = terminal.creationOptions;
	if (!('cwd' in options) || options.cwd === undefined) {
		return undefined;
	}
	return typeof options.cwd === 'string' ? options.cwd : options.cwd.fsPath;
}

function readTerminalEnv(terminal: vscode.Terminal): TerminalEnvMap | undefined {
	const options = terminal.creationOptions;
	return 'env' in options ? options.env : undefined;
}

function hasMatchingEnv(actual: TerminalEnvMap | undefined, expected: TerminalEnvMap | undefined): boolean {
	const defined = (vars: TerminalEnvMap | undefined): [string, string][] =>
		Object.entries(vars ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
	const left = defined(actual);
	const right = new Map(defined(expected));
	return left.length === right.size && left.every(([key, value]) => right.get(key) === value);
}
