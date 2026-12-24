/**
 * Построение и экранирование команд для терминала и дочерних процессов, а также
 * дедупликация каталогов результатов прогонов Allure / jUnit.
 *
 * Поддерживаемые оболочки:
 * - Windows: `cmd`, `powershell`, Git Bash / WSL / Cygwin (`bash`, `sh`, `zsh`)
 * - Linux / macOS: `bash`, `sh`, `zsh`
 *
 * Модуль совместим с чистым Node (`node --test`) без рантайма VS Code: обращение
 * к `vscode` выполняется лениво через `try { require('vscode') }` с безопасным
 * откатом к переменным окружения и платформе.
 *
 * @module shellCommandBuilder
 */

/** Оболочка, для которой собирается командная строка. */
export type ShellType = 'cmd' | 'powershell' | 'bash' | 'sh' | 'zsh';

/**
 * Оболочка дочернего процесса, не профиль интегрированного терминала.
 * Node берёт её из `ComSpec` (Windows) и `/bin/sh` (остальные ОС).
 */
export const PROCESS_HOST_SHELL: ShellType = process.platform === 'win32' ? 'cmd' : 'sh';

/** Каталог результатов, объявленный в настройках проекта. */
export interface DeclaredResultDir {
	/** Абсолютный путь каталога */
	dir: string;
	/** Прогон, который пишет в каталог (xunit, syntax-check) */
	run?: string;
	/** В каталоге jUnit-отчёт прогона */
	junit?: boolean;
}

/** Символы, не требующие кавычек в POSIX-оболочке. */
const POSIX_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** Символы, не требующие кавычек в `cmd` (обратный слэш безопасен, процент — нет). */
const CMD_SAFE = /^[A-Za-z0-9_@+=:,./\\-]+$/;

/** Символы, не требующие кавычек в PowerShell (`$` и `` ` `` раскрываются, `%` — нет). */
const POWERSHELL_SAFE = /^[A-Za-z0-9_@%+=:,./\\-]+$/;

/** Метасимволы `cmd`, которые двойные кавычки не обезвреживают (`%…%`, `"`, `!`). */
const CMD_QUOTES_NOT_ENOUGH = /["%!]/;

/** Метасимволы `cmd`, экранируемые кареткой `^`. */
const CMD_META = /[()%!^"<>&|]/g;

/** Git Bash / WSL / Cygwin на Windows: в путях нужны прямые слэши. */
export function isBashLikeOnWindows(shellType: ShellType): boolean {
	return process.platform === 'win32' && (shellType === 'bash' || shellType === 'sh' || shellType === 'zsh');
}

function quoteForWindowsArgv(arg: string): string {
	let quoted = '"';
	let backslashes = 0;
	for (const char of arg) {
		if (char === '\\') {
			backslashes++;
			quoted += char;
			continue;
		}
		if (char === '"') {
			quoted += '\\'.repeat(backslashes + 1) + '"';
			backslashes = 0;
			continue;
		}
		backslashes = 0;
		quoted += char;
	}
	return `${quoted}${'\\'.repeat(backslashes)}"`;
}

function escapeArgForCmd(arg: string): string {
	if (CMD_SAFE.test(arg)) {
		return arg;
	}
	const quoted = quoteForWindowsArgv(arg);
	if (!CMD_QUOTES_NOT_ENOUGH.test(arg)) {
		return quoted;
	}
	return quoted.replace(CMD_META, (char) => `^${char}`);
}

function escapeArgForPosix(arg: string): string {
	if (POSIX_SAFE.test(arg)) {
		return arg;
	}
	return `'${arg.replaceAll("'", `'\\''`)}'`;
}

function escapeArgForPowerShell(arg: string): string {
	if (POWERSHELL_SAFE.test(arg)) {
		return arg;
	}
	return `'${arg.replaceAll("'", "''")}'`;
}

/**
 * На Windows в bash-подобных путях заменяет `\` на `/`. Параметры (`-`, `--`) не трогает.
 *
 * @param arg - Аргумент команды
 * @param shellType - Тип оболочки
 * @returns Нормализованный аргумент
 */
export function normalizeArgForShell(arg: string, shellType: ShellType): string {
	if (isBashLikeOnWindows(shellType) && arg.includes('\\') && !arg.startsWith('-') && !arg.startsWith('--')) {
		return arg.replaceAll('\\', '/');
	}
	return arg;
}

/**
 * Экранирует один аргумент для указанной оболочки.
 *
 * @param arg - Аргумент команды
 * @param shellType - Оболочка, которая будет разбирать строку
 * @returns Экранированный аргумент
 */
export function escapeCommandArg(arg: string, shellType: ShellType): string {
	switch (shellType) {
		case 'powershell':
			return escapeArgForPowerShell(arg);
		case 'cmd':
			return escapeArgForCmd(arg);
		case 'bash':
		case 'sh':
		case 'zsh':
			return escapeArgForPosix(arg);
		default: {
			const unknown: never = shellType;
			throw new Error(`Неизвестный тип оболочки: ${String(unknown)}`);
		}
	}
}

/**
 * Собирает аргументы в строку для указанной оболочки.
 *
 * @param args - Аргументы команды
 * @param shellType - Оболочка, которая будет разбирать строку
 * @returns Аргументы через пробел
 */
export function escapeCommandArgs(args: string[], shellType: ShellType): string {
	return args
		.map((arg) => escapeCommandArg(normalizeArgForShell(arg, shellType), shellType))
		.join(' ');
}

/**
 * Экранирует путь к исполняемому файлу.
 *
 * @param executablePath - Путь к исполняемому файлу
 * @param shellType - Оболочка, которая будет разбирать строку
 * @returns Экранированный путь
 */
export function quoteExecutable(executablePath: string, shellType: ShellType): string {
	if (shellType === 'cmd') {
		return CMD_SAFE.test(executablePath) ? executablePath : quoteForWindowsArgv(executablePath);
	}
	if (shellType === 'powershell') {
		const quoted = escapeArgForPowerShell(executablePath);
		return quoted === executablePath ? quoted : `& ${quoted}`;
	}
	return escapeCommandArg(executablePath, shellType);
}

/**
 * Присваивание перед командой, отключающее конвертацию аргументов MSYS.
 *
 * @param shellType - Оболочка, которая будет разбирать строку
 * @returns Префикс команды или пустая строка
 */
export function pathConversionPrefix(shellType: ShellType): string {
	return isBashLikeOnWindows(shellType) ? `MSYS2_ARG_CONV_EXCL='*' ` : '';
}

function encodingPrefix(shellType: ShellType): string {
	if (process.platform !== 'win32') {
		return '';
	}
	if (shellType === 'powershell') {
		return 'chcp 65001 | Out-Null; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::InputEncoding = [System.Text.Encoding]::UTF8; ';
	}
	if (shellType === 'cmd') {
		return 'chcp 65001 >nul && ';
	}
	return '{ chcp.com 65001 >/dev/null 2>&1 || :; } && ';
}

/**
 * Префикс одной команды: кодовая страница и отключение конвертации путей MSYS.
 *
 * @param shellType - Оболочка, которая будет разбирать строку
 * @returns Префикс, после которого идёт исполняемый файл
 */
export function commandPrefix(shellType: ShellType): string {
	return encodingPrefix(shellType) + pathConversionPrefix(shellType);
}

/**
 * Соединяет команды для оболочки (`;` для PowerShell, `&&` для cmd и POSIX).
 *
 * @param commands - Готовые строки команд
 * @param shellType - Оболочка, которая будет разбирать строку
 * @returns Команды одной строкой
 */
export function joinShellCommands(commands: string[], shellType: ShellType): string {
	return commands.join(shellType === 'powershell' ? '; ' : ' && ');
}

function tryGetVscode(): typeof import('vscode') | undefined {
	try {
		return require('vscode') as typeof import('vscode');
	} catch {
		return undefined;
	}
}

function detectShellFromProfile(profileName: string): ShellType | undefined {
	const profileLower = profileName.toLowerCase();
	if (profileLower.includes('powershell') || profileLower.includes('pwsh')) {
		return 'powershell';
	}
	if (profileLower.includes('cmd') || profileLower.includes('command prompt') || profileLower.includes('command')) {
		return 'cmd';
	}
	if (profileLower.includes('git bash') || profileLower.includes('bash')) {
		return 'bash';
	}
	if (profileLower.includes('zsh')) {
		return 'zsh';
	}
	return undefined;
}

function detectShellFromVSCodeWindows(): ShellType | undefined {
	try {
		const vscodeApi = tryGetVscode();
		if (vscodeApi) {
			const activeTerminal = vscodeApi.window?.activeTerminal;
			if (activeTerminal) {
				const shellType = detectShellFromProfile(activeTerminal.name);
				if (shellType) {
					return shellType;
				}
			}

			const config = vscodeApi.workspace?.getConfiguration?.('terminal.integrated');
			const defaultProfile = config?.get<string>('defaultProfile.windows');
			if (defaultProfile) {
				const shellType = detectShellFromProfile(defaultProfile);
				if (shellType) {
					return shellType;
				}
			}
		}

		if (process.env.PSModulePath || process.env.PSExecutionPolicyPreference) {
			return 'powershell';
		}
	} catch {
		// Откат к переменным окружения
	}
	return undefined;
}

function detectShellFromEnvWindows(): ShellType | undefined {
	if (process.env.SHELL) {
		const shell = process.env.SHELL.toLowerCase();
		if (shell.includes('bash')) {
			return 'bash';
		}
		if (shell.includes('zsh')) {
			return 'zsh';
		}
	}

	if (process.env.PSModulePath || process.env.PSExecutionPolicyPreference) {
		return 'powershell';
	}

	if (process.env.COMSPEC) {
		const comspec = process.env.COMSPEC.toLowerCase();
		if (comspec.includes('cmd.exe')) {
			return 'cmd';
		}
		if (comspec.includes('powershell.exe') || comspec.includes('pwsh.exe')) {
			return 'powershell';
		}
	}

	return undefined;
}

function detectShellFromVSCodeUnix(): ShellType | undefined {
	try {
		const vscodeApi = tryGetVscode();
		if (!vscodeApi) {
			return undefined;
		}
		const config = vscodeApi.workspace?.getConfiguration?.('terminal.integrated');
		const defaultProfile = process.platform === 'darwin'
			? config?.get<string>('defaultProfile.osx')
			: config?.get<string>('defaultProfile.linux');

		if (defaultProfile) {
			return detectShellFromProfile(defaultProfile);
		}
	} catch {
		// Откат к переменным окружения
	}
	return undefined;
}

function detectShellFromEnvUnix(): ShellType {
	const shell = process.env.SHELL || '/bin/bash';
	if (shell.includes('zsh')) {
		return 'zsh';
	}
	if (shell.includes('bash')) {
		return 'bash';
	}
	return 'sh';
}

/**
 * Определяет тип оболочки терминала на основе настроек VS Code и платформы.
 *
 * @returns Тип оболочки терминала
 */
export function detectShellType(): ShellType {
	if (process.platform === 'win32') {
		return detectShellFromVSCodeWindows() ?? detectShellFromEnvWindows() ?? 'powershell';
	}
	return detectShellFromVSCodeUnix() ?? detectShellFromEnvUnix();
}

function normalizePathForShell(filePath: string, shellType: ShellType): string {
	return isBashLikeOnWindows(shellType) ? filePath.replaceAll('\\', '/') : filePath;
}

/**
 * Формирует команду для выполнения в терминале с учётом типа оболочки.
 *
 * @param executablePath - Путь к исполняемому файлу
 * @param args - Аргументы команды
 * @param shellType - Тип оболочки (опционально, определяется через detectShellType())
 * @returns Строка команды для выполнения в терминале
 */
export function buildCommand(executablePath: string, args: string[], shellType?: ShellType): string {
	const shell = shellType || detectShellType();
	const quotedPath = quoteExecutable(normalizePathForShell(executablePath, shell), shell);
	const argsString = escapeCommandArgs(args, shell);
	return `${commandPrefix(shell)}${quotedPath} ${argsString}`;
}

/**
 * Формирует команду для запуска дочерним процессом (`exec`, `spawn` с shell).
 *
 * @param executablePath - Путь к исполняемому файлу
 * @param args - Аргументы команды
 * @returns Строка команды для дочернего процесса
 */
export function buildProcessCommand(executablePath: string, args: string[]): string {
	const quotedPath = quoteExecutable(executablePath, PROCESS_HOST_SHELL);
	const argsString = escapeCommandArgs(args, PROCESS_HOST_SHELL);
	return `${commandPrefix(PROCESS_HOST_SHELL)}${quotedPath} ${argsString}`;
}

/**
 * Объединяет команды с разделителем для указанной или текущей оболочки.
 *
 * @param commands - Массив команд для объединения
 * @param shellType - Тип оболочки (опционально, определяется через detectShellType())
 * @returns Объединённая строка команд
 */
export function joinCommands(commands: string[], shellType?: ShellType): string {
	return joinShellCommands(commands, shellType || detectShellType());
}

/**
 * Каталоги результатов без повторов одного прогона (Allure + jUnit).
 *
 * @param declared - Существующие каталоги результатов
 * @returns Абсолютные пути каталогов без повторов
 */
export function uniqueResultDirs(declared: readonly DeclaredResultDir[]): string[] {
	const withAllure = new Set(declared.filter((entry) => entry.run && !entry.junit).map((entry) => entry.run));
	const dirs = declared
		.filter((entry) => !(entry.junit && withAllure.has(entry.run)))
		.map((entry) => entry.dir);
	return [...new Set(dirs)];
}
