/**
 * Кроссплатформенный поиск и построение команд для интерпретатора
 * «1С:Предприятие.Элемент Скрипт» (`executor` / `.sbsl`) на Windows 11 и Ubuntu 24.04+.
 * Не зависит от VS Code API и может тестироваться напрямую в Node.js.
 * @module elementScriptCore
 */

import { spawn } from 'node:child_process';
import * as fssync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { findExecutable } from './runtime/processExecutor';

/** Параметры запуска скрипта Языка 1С:Элемент (.sbsl). */
export interface ElementScriptOptions {
	/** Имя вызываемого метода в модуле (.sbsl::ИмяМетода). */
	method?: string;
	/** Позиционные/именованные аргументы метода. */
	args?: readonly string[];
	/** Дополнительный каталог подключаемых модулей (--modules-path). */
	modulesPath?: string;
	/** Порт отладки (-d). */
	debugPort?: number;
	/** Локаль сообщений (-l ru|en). */
	locale?: 'ru' | 'en';
	/** Рабочий каталог запуска. */
	cwd?: string;
	/** Переменные окружения. */
	env?: NodeJS.ProcessEnv;
}

/** Результат выполнения скрипта 1С:Элемент. */
export interface ElementScriptResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	executorPath: string;
	commandLine: string;
}

/**
 * Кандидаты путей установки `executor` на Windows 11 и Ubuntu 24.04+.
 */
export function defaultExecutorCandidates(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	homeDir: string = os.homedir()
): string[] {
	if (platform === 'win32') {
		const programFiles = env.ProgramFiles ?? 'C:\\Program Files';
		const localAppData = env.LOCALAPPDATA ?? path.join(homeDir, 'AppData', 'Local');
		return [
			path.join(programFiles, '1C', '1CE', 'components', '1c-enterprise-element-script', 'bin', 'executor.cmd'),
			path.join(programFiles, '1C', 'ElementScript', 'bin', 'executor.cmd'),
			path.join(localAppData, '1C', '1CE', 'components', '1c-enterprise-element-script', 'bin', 'executor.cmd'),
			path.join(localAppData, 'Programs', '1c-element-script', 'bin', 'executor.cmd'),
		];
	}
	return [
		'/opt/1C/1CE/components/1c-enterprise-element-script/bin/executor',
		'/opt/1C/ElementScript/bin/executor',
		'/usr/local/bin/executor',
		path.join(homeDir, '.local', 'bin', 'executor'),
		path.join(homeDir, '.1C', '1CE', 'components', '1c-enterprise-element-script', 'bin', 'executor'),
	];
}

/**
 * Находит исполняемый файл `executor` (1С:Элемент Скрипт).
 * Порядок: явный путь из настроек/.env -> PATH -> стандартные каталоги ОС.
 */
export function findElementExecutor(
	configuredPath?: string,
	env: NodeJS.ProcessEnv = process.env,
	cwd: string = process.cwd(),
	platform: NodeJS.Platform = process.platform
): string | undefined {
	const trimmed = configuredPath?.trim();
	if (trimmed) {
		const resolved = path.isAbsolute(trimmed) ? trimmed : path.resolve(cwd, trimmed);
		if (fssync.existsSync(resolved)) {
			return resolved;
		}
		const viaLookup = findExecutable(trimmed, env, cwd);
		if (viaLookup) {
			return viaLookup;
		}
	}

	const names = platform === 'win32' ? ['executor.cmd', 'executor.exe', 'executor'] : ['executor', 'executor.sh'];
	for (const name of names) {
		const found = findExecutable(name, env, cwd);
		if (found) {
			return found;
		}
	}

	for (const candidate of defaultExecutorCandidates(platform, env)) {
		if (fssync.existsSync(candidate)) {
			return candidate;
		}
	}

	return undefined;
}

/**
 * Формирует массив аргументов CLI для `executor` по спецификации Языка 1С:Элемент Скрипт:
 * `executor [опции] <script.sbsl>[::ИмяМетода] [--] [аргументы]`
 */
export function buildElementExecutorArgs(scriptPath: string, options: ElementScriptOptions = {}): string[] {
	const args: string[] = [];
	if (options.locale) {
		args.push('-l', options.locale);
	}
	if (options.debugPort !== undefined && Number.isInteger(options.debugPort) && options.debugPort > 0) {
		args.push('-d', String(options.debugPort));
	}
	if (options.modulesPath?.trim()) {
		args.push('--modules-path', options.modulesPath.trim());
	}

	const method = options.method?.trim();
	const target = method ? `${scriptPath}::${method}` : scriptPath;
	args.push(target);

	if (options.args && options.args.length > 0) {
		args.push('--', ...options.args);
	}
	return args;
}

/**
 * Запускает скрипт `.sbsl` через интерпретатор `executor`.
 */
export function executeElementScriptProcess(
	executorPath: string,
	scriptPath: string,
	options: ElementScriptOptions = {}
): Promise<ElementScriptResult> {
	const cliArgs = buildElementExecutorArgs(scriptPath, options);
	const commandLine = `${executorPath} ${cliArgs.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`;

	return new Promise((resolve, reject) => {
		const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executorPath);
		const child = spawn(executorPath, cliArgs, {
			cwd: options.cwd,
			env: options.env ?? process.env,
			shell: isCmd,
			windowsHide: true,
		});

		let stdout = '';
		let stderr = '';
		child.stdout?.on('data', (chunk: Buffer) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr?.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', (err) => reject(err));
		child.on('close', (code) => {
			resolve({
				exitCode: code ?? 1,
				stdout,
				stderr,
				executorPath,
				commandLine,
			});
		});
	});
}
