/**
 * Утилиты для работы с командами терминала
 * 
 * Предоставляет функции для определения типа оболочки терминала,
 * нормализации путей, экранирования аргументов и формирования команд
 * с учетом особенностей различных оболочек (cmd, PowerShell, bash, sh, zsh).
 * 
 * Поддерживаемые оболочки:
 * - Windows: cmd, PowerShell, Git Bash, WSL bash
 * - Linux: bash, sh, zsh
 * - macOS: bash, sh, zsh
 * 
 * @module commandUtils
 */

import * as vscode from 'vscode';
import {
	commandPrefix,
	escapeCommandArg,
	escapeCommandArgs,
	isBashLikeOnWindows,
	joinShellCommands,
	normalizeArgForShell,
	PROCESS_HOST_SHELL,
	quoteExecutable,
	type ShellType,
} from './shellEscape';

export {
	escapeCommandArg,
	escapeCommandArgs,
	normalizeArgForShell,
	PROCESS_HOST_SHELL,
	quoteExecutable,
	type ShellType,
};

/**
 * Определяет тип оболочки из профиля терминала VS Code
 * 
 * Анализирует имя профиля терминала и определяет тип оболочки по ключевым словам.
 * 
 * @param profileName - Имя профиля терминала (например, 'PowerShell', 'Git Bash', 'Command Prompt')
 * @returns Тип оболочки или undefined, если не удалось определить
 */
function detectShellFromProfile(profileName: string): ShellType | undefined {
	const profileLower = profileName.toLowerCase();
	if (profileLower.includes('powershell') || profileLower.includes('pwsh')) {
		return 'powershell';
	}
	if (profileLower.includes('cmd') || profileLower.includes('command prompt') || profileLower.includes('command')) {
		return 'cmd';
	}
	// Git Bash и другие bash оболочки на Windows
	if (profileLower.includes('git bash') || (profileLower.includes('bash') && process.platform === 'win32')) {
		return 'bash';
	}
	if (profileLower.includes('bash')) {
		return 'bash';
	}
	if (profileLower.includes('zsh')) {
		return 'zsh';
	}
	return undefined;
}

/**
 * Определяет тип оболочки из настроек VS Code для Windows
 * 
 * Проверяет настройки terminal.integrated.defaultProfile.windows и активный терминал.
 * Также проверяет переменные окружения для более точного определения.
 * 
 * @returns Тип оболочки или undefined, если не удалось определить
 */
function detectShellFromVSCodeWindows(): ShellType | undefined {
	try {
		// Сначала проверяем активный терминал (более точное определение)
		const activeTerminal = vscode.window.activeTerminal;
		if (activeTerminal) {
			const shellType = detectShellFromProfile(activeTerminal.name);
			if (shellType) {
				return shellType;
			}
		}
		
		// Затем проверяем настройки VS Code
		const config = vscode.workspace.getConfiguration('terminal.integrated');
		const defaultProfile = config.get<string>('defaultProfile.windows');
		
		if (defaultProfile) {
			const shellType = detectShellFromProfile(defaultProfile);
			if (shellType) {
				return shellType;
			}
		}
		
		// Дополнительная проверка переменных окружения для PowerShell
		// Это помогает определить тип оболочки, даже если имя терминала не содержит информацию
		if (process.env.PSModulePath || process.env.PSExecutionPolicyPreference) {
			return 'powershell';
		}
	} catch {
		// Если не удалось определить через настройки
	}
	return undefined;
}

/**
 * Определяет тип оболочки из переменных окружения для Windows
 * 
 * Проверяет переменные окружения:
 * - SHELL - указывает на bash оболочки (Git Bash, WSL, Cygwin)
 * - COMSPEC - указывает на cmd.exe
 * - PSModulePath, PSExecutionPolicyPreference - указывают на PowerShell
 * - TERM_PROGRAM - может указывать на тип терминала
 * 
 * @returns Тип оболочки или undefined, если не удалось определить
 */
function detectShellFromEnvWindows(): ShellType | undefined {
	// SHELL указывает на bash оболочки (Git Bash, WSL, Cygwin)
	if (process.env.SHELL) {
		const shell = process.env.SHELL.toLowerCase();
		if (shell.includes('bash')) {
			return 'bash';
		}
		if (shell.includes('zsh')) {
			return 'zsh';
		}
	}
	
	// Проверяем переменные окружения PowerShell
	// PSModulePath обычно присутствует в PowerShell сессиях
	if (process.env.PSModulePath || process.env.PSExecutionPolicyPreference) {
		return 'powershell';
	}
	
	// COMSPEC указывает на cmd.exe
	if (process.env.COMSPEC) {
		const comspec = process.env.COMSPEC.toLowerCase();
		if (comspec.includes('cmd.exe')) {
			return 'cmd';
		}
		// Если COMSPEC указывает на PowerShell
		if (comspec.includes('powershell.exe') || comspec.includes('pwsh.exe')) {
			return 'powershell';
		}
	}
	
	return undefined;
}

/**
 * Определяет тип оболочки из настроек VS Code для Unix-систем
 * 
 * Проверяет настройки terminal.integrated.defaultProfile.osx (macOS)
 * или terminal.integrated.defaultProfile.linux (Linux).
 * 
 * @returns Тип оболочки или undefined, если не удалось определить
 */
function detectShellFromVSCodeUnix(): ShellType | undefined {
	try {
		const config = vscode.workspace.getConfiguration('terminal.integrated');
		const defaultProfile = process.platform === 'darwin' 
			? config.get<string>('defaultProfile.osx')
			: config.get<string>('defaultProfile.linux');
		
		if (defaultProfile) {
			return detectShellFromProfile(defaultProfile);
		}
	} catch {
		// Если не удалось определить через настройки
	}
	return undefined;
}

/**
 * Определяет тип оболочки из переменных окружения для Unix-систем
 * 
 * Проверяет переменную окружения SHELL и определяет тип по пути к оболочке.
 * 
 * @returns Тип оболочки (по умолчанию 'bash', если не удалось определить)
 */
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
 * Определяет тип оболочки терминала на основе настроек VS Code и платформы
 * 
 * Порядок определения:
 * 1. Настройки VS Code (terminal.integrated.defaultProfile)
 * 2. Активный терминал VS Code
 * 3. Переменные окружения (SHELL, COMSPEC)
 * 4. Значение по умолчанию (PowerShell для Windows, bash для Unix)
 * 
 * @returns Тип оболочки терминала
 */
export function detectShellType(): ShellType {
	if (process.platform === 'win32') {
		// Пытаемся определить через настройки VS Code
		const vsCodeShell = detectShellFromVSCodeWindows();
		if (vsCodeShell) {
			return vsCodeShell;
		}
		
		// Проверяем переменные окружения
		const envShell = detectShellFromEnvWindows();
		if (envShell) {
			return envShell;
		}
		
		// По умолчанию для Windows - PowerShell (более современный)
		return 'powershell';
	}
	
	// Для Unix-подобных систем (Linux, macOS)
	const vsCodeShell = detectShellFromVSCodeUnix();
	if (vsCodeShell) {
		return vsCodeShell;
	}
	
	return detectShellFromEnvUnix();
}

/**
 * Нормализует путь к файлу для указанной оболочки
 * 
 * Для bash оболочек на Windows преобразует обратные слэши в прямые.
 * Для PowerShell и cmd оставляет путь без изменений (они поддерживают оба формата).
 * 
 * @param filePath - Путь к файлу
 * @param shellType - Тип оболочки терминала
 * @returns Нормализованный путь (с прямыми слэшами для bash на Windows)
 */
function normalizePathForShell(filePath: string, shellType: ShellType): string {
	if (isBashLikeOnWindows(shellType)) {
		return filePath.replaceAll('\\', '/');
	}
	// Для PowerShell и cmd оставляем как есть (они поддерживают оба формата)
	return filePath;
}

/**
 * Формирует команду для выполнения в терминале с учетом типа оболочки
 *
 * Автоматически:
 * - Нормализует пути для bash оболочек на Windows
 * - Ставит префикс команды: кодировку UTF-8 на Windows, отключение конвертации путей MSYS
 * - Экранирует аргументы в соответствии с синтаксисом оболочки
 * 
 * @param executablePath - Путь к исполняемому файлу
 * @param args - Аргументы команды
 * @param shellType - Тип оболочки (опционально, определяется автоматически через detectShellType())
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
 * Отличается от {@link buildCommand} тем, что оболочка здесь не профиль
 * интегрированного терминала, а cmd/sh. Префикс кодовой страницы обязателен:
 * без него консольные утилиты на Windows пишут кириллицу в OEM-кодировке.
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
 * Формирует последовательность команд для выполнения с учетом типа оболочки
 * 
 * Использует разные разделители в зависимости от оболочки:
 * - PowerShell: `;` (последовательное выполнение, ошибки не останавливают)
 * - cmd/bash: `&&` (условное выполнение, останавливается при ошибке)
 * 
 * @param commands - Массив команд для объединения
 * @param shellType - Тип оболочки (опционально, определяется автоматически через detectShellType())
 * @returns Объединенная строка команд с соответствующими разделителями
 */
export function joinCommands(commands: string[], shellType?: ShellType): string {
	return joinShellCommands(commands, shellType || detectShellType());
}
