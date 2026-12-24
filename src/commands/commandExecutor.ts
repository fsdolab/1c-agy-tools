/**
 * Функциональный исполнитель команд расширения и контекст проекта.
 *
 * Заменяет наследование `BaseCommand` и `projectScope.ts` чистыми функциями
 * поверх `CommandContext`, без синхронных операций ФС (`*Sync`).
 *
 * @module commands/commandExecutor
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	edtBaseProjectOfAsync,
	edtExitMessage,
	edtProjectName,
	type EdtBaseLookupAsync,
	type EdtRunResult,
} from '../features/edt/edtCliEngine';
import { ProjectRuntimeContext, type ProcessExecutionResult } from '../shared/projectRuntimeContext';
import { parseDotEnv } from '../shared/runtime/envConfigStore';
import {
	buildOutputVariables,
	resolveBuildOutputs,
	type BuildOutputTarget,
	type BuildOutputVariable,
	type CommandExecutionOptions,
	type StructuredCommandResult,
} from '../shared/runtime/executionContracts';
import { logger } from '../shared/runtime/structuredLogger';
import {
	currentRoot,
	projectByRoot,
	projectDisplayName,
	projectOf,
	runWithProject,
} from '../shared/workspace/activeProjectState';
import {
	configurationScope,
	CONVENTIONAL_PATHS,
	projectPaths,
	resolveProjectLayout,
	type ProjectPaths,
	type SourceFormat,
} from '../shared/workspace/layoutScanner';
import { showWorkspaceRequired } from '../shared/workspace/projectContextAdapter';

export { buildOutputVariables, resolveBuildOutputs };

const log = logger.scope('commands');

/** Ответ команд, которым нужен исходный код конфигурации, а его в рабочей области нет. */
export const NO_CONFIGURATION_SOURCES =
	'Исходный код конфигурации в рабочей области не найден: нужен Configuration.xml выгрузки конфигуратора или проект EDT.';

/** Команда не начинается, пока базу держит чужой процесс. */
export const INFOBASE_BUSY = 'Информационная база занята: команда не запущена.';

/** Собираемый объект для шаблонов выходных путей. */
export interface OutputTarget extends BuildOutputTarget {
	lazy?: Partial<Record<BuildOutputVariable, () => Promise<{ value: string } | { error: string }>>>;
}

/** Контекст выполнения одной команды. */
export interface CommandContext {
	readonly runtime: ProjectRuntimeContext;
	readonly extensionContext?: vscode.ExtensionContext;
	readonly opts?: CommandExecutionOptions;
}

/** Создаёт функциональный контекст выполнения команды. */
export function createCommandContext(
	extensionContext?: vscode.ExtensionContext,
	opts?: CommandExecutionOptions
): CommandContext {
	return {
		runtime: ProjectRuntimeContext.getInstance(extensionContext),
		extensionContext,
		opts,
	};
}

/** Оборачивает обработчик в корень проекта, текущий на момент вызова. */
export function inCurrentProject<A extends unknown[], R>(handler: (...args: A) => R): (...args: A) => R {
	return (...args: A) => runWithProject(currentRoot(), () => handler(...args));
}

/** Выполняет действие в проекте указанного файла или каталога; вне проектов — в текущем. */
export function inProjectOf<R>(target: vscode.Uri | string | undefined, fn: () => R): R {
	const root = target === undefined ? undefined : projectOf(target);
	return runWithProject(root ?? currentRoot(), fn);
}

/** Выполняет действие в заданном корне проекта (если указан), иначе в текущем. */
export function inProjectRoot<R>(root: string | undefined, fn: () => R): R {
	return runWithProject(root ?? currentRoot(), fn);
}

/** Путь относительно корня проекта с прямыми слэшами; вне проекта — абсолютный. */
export function projectRelativePath(root: string, target: string): string {
	const relative = path.relative(root, target);
	if (relative === '') {
		return '.';
	}
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return target;
	}
	return relative.split(path.sep).join('/');
}

/** Читаемое имя проекта по корню или имя каталога, если проекта нет в реестре. */
export function projectLabel(root: string): string {
	const project = projectByRoot(root);
	return project ? projectDisplayName(project) : path.basename(root);
}

/** Структурированная ошибка для режима `wait: true`. */
export function commandError(stderr: string, exitCode = -1, stdout = ''): StructuredCommandResult {
	return {
		success: false,
		exitCode,
		stdout,
		stderr,
	};
}

/** Структурированный успешный результат для режима `wait: true`. */
export function commandSuccess(
	stdout = '',
	artifact?: string,
	extra?: Partial<StructuredCommandResult>
): StructuredCommandResult {
	return {
		success: true,
		exitCode: 0,
		stdout,
		stderr: '',
		...(artifact !== undefined ? { artifact } : {}),
		...extra,
	};
}

/** Преобразует результат внешнего процесса в `StructuredCommandResult`. */
export function processResultToStructured(
	result: ProcessExecutionResult,
	artifact?: string
): StructuredCommandResult {
	return {
		success: result.success,
		exitCode: result.exitCode,
		stdout: result.stdout,
		stderr: result.stderr,
		artifact,
	};
}

/** Возвращает корень проекта из `opts.projectPath` или активного workspace. */
export function ensureProjectCwd(ctx: CommandContext): string | undefined {
	const explicit = ctx.opts?.projectPath?.trim();
	if (explicit) {
		return path.resolve(explicit);
	}
	return ctx.runtime.getWorkspaceRoot();
}

/** Проверяет активный корень проекта; в UI показывает приглашение открыть папку. */
export function ensureWorkspace(ctx: CommandContext): string | undefined {
	const workspaceRoot = ctx.runtime.getWorkspaceRoot();
	if (!workspaceRoot) {
		log.warn('Команда вызвана без корня проекта');
		showWorkspaceRequired();
	}
	return workspaceRoot;
}

/** При `wait: true` возвращает ошибку вместо интерактивного шага. */
export function rejectIfWait(
	opts: CommandExecutionOptions | undefined,
	message: string
): StructuredCommandResult | undefined {
	if (opts?.wait === true) {
		return commandError(message);
	}
	return undefined;
}

/** Сообщает о недоступности команды: структурированной ошибкой или UI-уведомлением. */
export function reportUnavailable(
	message: string,
	opts?: CommandExecutionOptions
): StructuredCommandResult | void {
	if (opts?.wait === true) {
		return commandError(message);
	}
	void vscode.window.showErrorMessage(message);
	return undefined;
}

/** Асинхронная проверка существования файла или каталога. */
export async function pathExists(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

/** Асинхронно проверяет существование директории. */
export async function checkDirectoryExists(dirPath: string, errorMessage?: string): Promise<boolean> {
	try {
		const stats = await fs.stat(dirPath);
		if (!stats.isDirectory()) {
			const message = errorMessage || `Папка ${dirPath} не является директорией`;
			log.error(message);
			void vscode.window.showErrorMessage(message);
			return false;
		}
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			const message = errorMessage || `Папка ${dirPath} не найдена`;
			log.warn(message);
			void vscode.window.showErrorMessage(message);
			return false;
		}
		const message = errorMessage || `Ошибка при проверке папки ${dirPath}: ${(error as Error).message}`;
		log.error(message);
		void vscode.window.showErrorMessage(message);
		return false;
	}
}

/** Возвращает имена подкаталогов в указанной папке. */
export async function getDirectories(dirPath: string, errorMessage?: string): Promise<string[]> {
	try {
		const entries = await fs.readdir(dirPath, { withFileTypes: true });
		return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
	} catch (error) {
		const message = errorMessage || `Ошибка при чтении папки ${dirPath}: ${(error as Error).message}`;
		log.error(message);
		void vscode.window.showErrorMessage(message);
		return [];
	}
}

/** Возвращает имена файлов с указанным расширением в папке. */
export async function getFilesByExtension(
	dirPath: string,
	extension: string,
	errorMessage?: string
): Promise<string[]> {
	try {
		const lowerExt = extension.toLowerCase();
		const entries = await fs.readdir(dirPath, { withFileTypes: true });
		return entries
			.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(lowerExt))
			.map((entry) => entry.name);
	} catch (error) {
		const message = errorMessage || `Ошибка при чтении папки ${dirPath}: ${(error as Error).message}`;
		log.error(message);
		void vscode.window.showErrorMessage(message);
		return [];
	}
}

/** Создаёт каталог рекурсивно, показывая ошибку в UI при сбое. */
export async function ensureDirectoryExists(dirPath: string, errorMessage?: string): Promise<boolean> {
	try {
		await fs.mkdir(dirPath, { recursive: true });
		return true;
	} catch (error) {
		const message = errorMessage || `Ошибка при создании папки ${dirPath}: ${(error as Error).message}`;
		log.error(message);
		void vscode.window.showErrorMessage(message);
		return false;
	}
}

/** Создаёт каталог без диалогов при `wait: true` и с диалогом в UI. */
export async function ensureDirectoryForExecution(
	dirPath: string,
	opts?: CommandExecutionOptions,
	errorMessage?: string
): Promise<boolean> {
	if (opts?.wait === true) {
		try {
			await fs.mkdir(dirPath, { recursive: true });
			const stats = await fs.stat(dirPath);
			return stats.isDirectory();
		} catch (error) {
			log.error(`${errorMessage ?? 'Каталог'}: ${(error as Error).message}`);
			return false;
		}
	}
	return ensureDirectoryExists(dirPath, errorMessage);
}

/** Спрашивает каталог проекта: по умолчанию или выбранный вручную. */
export async function pickProjectDirectory(
	root: string,
	defaultPath: string,
	title: string,
	placeHolder: string
): Promise<string | undefined> {
	const defaultLabel = '$(folder-opened) По умолчанию';
	const picked = await vscode.window.showQuickPick(
		[
			{ label: defaultLabel, description: defaultPath },
			{ label: '$(file-directory) Выбрать каталог...', description: '' },
		],
		{ title, placeHolder }
	);
	if (!picked) {
		return undefined;
	}
	if (picked.label === defaultLabel) {
		return defaultPath;
	}
	const uris = await vscode.window.showOpenDialog({
		canSelectFolders: true,
		canSelectMany: false,
		defaultUri: vscode.Uri.file(root),
		title,
	});
	return uris?.length ? projectRelativePath(root, uris[0].fsPath) : undefined;
}

/** Спрашивает каталог вывода относительно корня текущего проекта. */
export async function pickOutputPath(
	ctx: CommandContext,
	defaultPath: string,
	title: string
): Promise<string | undefined> {
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return undefined;
	}
	return pickProjectDirectory(workspaceRoot, defaultPath, title, 'Каталог для выходных файлов');
}

/** Формирует результат команды 1С:EDT для режима `wait: true`. */
export function edtCommandResult(
	result: EdtRunResult,
	artifact: string,
	opts?: CommandExecutionOptions
): StructuredCommandResult | void {
	if (opts?.wait !== true) {
		return;
	}
	const failed = result.exitCode !== 0;
	return {
		success: !failed,
		exitCode: result.exitCode,
		stdout: '',
		stderr: failed ? (result.error ?? edtExitMessage(result.exitCode)) : '',
		artifact,
	};
}

/** Резолвер базового EDT-проекта для проекта расширения относительно корня рабочей области. */
export async function edtBaseProjectResolver(
	ctx: CommandContext,
	workspaceRoot: string
): Promise<(projectDir: string) => Promise<string | undefined>> {
	const layout = await resolveProjectLayout(workspaceRoot);
	const configurations = [...(layout.configuration ? [layout.configuration] : []), ...layout.others]
		.filter((root) => root.format === 'edt')
		.map((root) => root.dir);
	const projectNames = new Map<string, string>(
		await Promise.all(configurations.map(async (dir) => [dir, await edtProjectName(dir)] as const))
	);
	const currentRootDir = ctx.runtime.getWorkspaceRoot();
	const activeScope = currentRootDir ? await configurationScope(currentRootDir) : undefined;
	const lookup: EdtBaseLookupAsync = {
		configurations,
		projectNames,
		active: activeScope?.configuration?.format === 'edt' ? activeScope.configuration.dir : undefined,
	};
	const toRelative = (dir: string) => path.relative(workspaceRoot, dir).split(path.sep).join('/') || '.';
	return async (projectDir: string) => {
		const base = await edtBaseProjectOfAsync(path.resolve(workspaceRoot, projectDir), lookup);
		return base === undefined ? undefined : toRelative(base);
	};
}

/** Пути раскладки текущей рабочей области. */
export async function resolveContextPaths(ctx: CommandContext): Promise<ProjectPaths | undefined> {
	const workspaceRoot = ctx.runtime.getWorkspaceRoot();
	return workspaceRoot ? projectPaths(workspaceRoot) : undefined;
}

/** Возвращает каталог исходного кода активной конфигурации или сообщение об ошибке. */
export async function requireSourceDir(
	ctx: CommandContext
): Promise<string | StructuredCommandResult | undefined> {
	const resolved = await resolveContextPaths(ctx);
	if (resolved?.configuration?.dir !== undefined) {
		return resolved.configuration.dir;
	}
	return reportUnavailable(NO_CONFIGURATION_SOURCES, ctx.opts) ?? undefined;
}

/** Возвращает расширения активной конфигурации. */
export async function activeExtensions(
	ctx: CommandContext
): Promise<{ name: string; dir: string; format: SourceFormat }[]> {
	const workspaceRoot = ctx.runtime.getWorkspaceRoot();
	if (!workspaceRoot) {
		return [];
	}
	const scope = await configurationScope(workspaceRoot);
	return scope.extensions.map((extension) => ({
		name: extension.name,
		dir: path.relative(workspaceRoot, extension.dir).split(path.sep).join('/'),
		format: extension.format,
	}));
}

/** Разрешает выходные пути сборки по шаблонам и гарантирует наличие их каталогов. */
export async function resolveCommandOutputs(
	ctx: CommandContext,
	targets: readonly OutputTarget[]
): Promise<string[] | StructuredCommandResult | undefined> {
	const fail = (message: string) => reportUnavailable(message, ctx.opts) ?? undefined;
	const cwd = ensureProjectCwd(ctx);
	if (!cwd) {
		return fail('Откройте рабочую область с проектом 1С');
	}
	const options = ctx.opts ?? {};
	const used = buildOutputVariables(options);
	if ('error' in used) {
		return fail(used.error);
	}

	const branch = used.variables.has('gitBranch') ? ctx.runtime.getGitBranchDirName() : undefined;
	const withValues: BuildOutputTarget[] = [];
	for (const target of targets) {
		const variables = { ...target.variables, gitBranch: branch };
		const unavailable = { gitBranch: 'проект не в репозитории git', ...target.unavailable };
		for (const variable of used.variables) {
			const reader = target.lazy?.[variable];
			if (!reader) {
				continue;
			}
			const result = await reader();
			if ('error' in result) {
				return fail(`Не удалось прочитать \${${variable}} для ${target.label}: ${result.error}`);
			}
			variables[variable] = result.value;
			unavailable[variable] ??= 'в свойствах значение не задано';
		}
		withValues.push({ ...target, variables, unavailable });
	}

	const resolved = resolveBuildOutputs(withValues, options);
	if ('error' in resolved) {
		return fail(resolved.error);
	}

	const files: string[] = [];
	for (const file of resolved.files) {
		const absolute = path.resolve(cwd, file);
		const target = projectRelativePath(cwd, absolute);
		const directory = path.dirname(absolute);
		if (!(await ensureDirectoryForExecution(directory, ctx.opts, `Ошибка при создании каталога ${directory}`))) {
			return ctx.opts?.wait === true ? commandError(`Не удалось создать каталог ${directory}`) : undefined;
		}
		files.push(target);
	}
	return files;
}

/** Читает переменные `.env` проекта асинхронно без `sync_fs`. */
export async function readDotEnvMap(workspaceRoot: string): Promise<Map<string, string>> {
	const dotEnvPath = path.join(workspaceRoot, '.env');
	try {
		const text = await fs.readFile(dotEnvPath, 'utf8');
		return parseDotEnv(text, (name) => process.env[name]);
	} catch {
		return new Map();
	}
}

/** Читает JSON-объект файла без BOM; при ошибке возвращает `undefined`. */
export async function readJsonObject(filePath: string): Promise<Record<string, unknown> | undefined> {
	try {
		const raw = await fs.readFile(filePath, 'utf8');
		const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
		return JSON.parse(clean) as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

export { CONVENTIONAL_PATHS };
