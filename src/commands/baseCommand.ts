import * as path from 'node:path';
import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import { VRunnerManager, type VRunnerExecutionResult } from '../shared/vrunnerManager';
import { resolveProjectLayout, type SourceFormat } from '../shared/projectLayout';
import { showWorkspaceRequired } from '../shared/configurationWriteTarget';
import { logger } from '../shared/logger';
import { projectRelativePath } from './projectScope';
import { configurationScope } from '../shared/activeConfiguration';
import { CONVENTIONAL_PATHS, projectPaths, type ProjectPaths } from '../shared/projectPaths';
import {
	edtBaseProjectOf,
	type EdtBaseLookup,
} from '../features/edt/edtSourceBridge';
import {
	edtExitMessage,
	edtProjectName,
	type EdtRunResult,
} from '../features/edt/edtRunner';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/commandExecutionTypes';
import {
	buildOutputVariables,
	resolveBuildOutputs,
	type BuildOutputTarget,
	type BuildOutputVariable,
} from '../shared/buildOutput';

/** Ответ команд, которым нужен исходный код конфигурации, а его в рабочей области нет. */
export const NO_CONFIGURATION_SOURCES =
	'Исходный код конфигурации в рабочей области не найден: нужен Configuration.xml выгрузки конфигуратора или проект EDT.';

const log = logger.scope('commands');

/** Команда не начинается, пока базу держит чужой процесс. */
export const INFOBASE_BUSY = 'Информационная база занята: команда не запущена.';

/** Собираемый объект. */
export interface OutputTarget extends BuildOutputTarget {
	/** Значения, которые дорого читать: читаются, только если нужны шаблону. */
	lazy?: Partial<Record<BuildOutputVariable, () => Promise<{ value: string } | { error: string }>>>;
}

/**
 * Спрашивает каталог проекта: по умолчанию или выбранный вручную.
 *
 * @param root - Корень проекта
 * @param defaultPath - Каталог по умолчанию относительно корня
 * @param title - Заголовок выбора
 * @param placeHolder - Подсказка в поле выбора
 * @returns Путь относительно корня, вне проекта абсолютный; undefined, если выбор отменён
 */
export async function pickProjectDirectory(
	root: string,
	defaultPath: string,
	title: string,
	placeHolder: string
): Promise<string | undefined> {
	const DEFAULT_LABEL = '$(folder-opened) По умолчанию';
	const picked = await vscode.window.showQuickPick(
		[
			{ label: DEFAULT_LABEL, description: defaultPath },
			{ label: '$(file-directory) Выбрать каталог...', description: '' },
		],
		{ title, placeHolder }
	);
	if (!picked) {
		return undefined;
	}
	if (picked.label === DEFAULT_LABEL) {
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

/**
 * Базовый класс для всех команд
 * Предоставляет общие методы для проверки workspace и работы с файловой системой
 */
export abstract class BaseCommand {
	protected readonly vrunner: VRunnerManager;

	constructor() {
		this.vrunner = VRunnerManager.getInstance();
	}

	/**
	 * Проверяет корень проекта.
	 *
	 * Пустое окно просит открыть папку. Окно с папками без проекта молчит:
	 * панели проекта без packagedef не активны.
	 *
	 * @returns Корень проекта или undefined, если его нет
	 */
	protected ensureWorkspace(): string | undefined {
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
		if (!workspaceRoot) {
			log.warn('Команда вызвана без корня проекта');
			showWorkspaceRequired();
		}
		return workspaceRoot;
	}

	/**
	 * Проверяет существование директории
	 * @param dirPath - Путь к директории
	 * @param errorMessage - Сообщение об ошибке, если директория не существует
	 * @returns Промис, который разрешается true, если директория существует и является директорией, иначе false
	 */
	protected async checkDirectoryExists(dirPath: string, errorMessage?: string): Promise<boolean> {
		try {
			const stats = await fs.stat(dirPath);
			if (!stats.isDirectory()) {
				const message = errorMessage || `Папка ${dirPath} не является директорией`;
				log.error(message);
				vscode.window.showErrorMessage(message);
				return false;
			}
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				const message = errorMessage || `Папка ${dirPath} не найдена`;
				log.warn(message);
				vscode.window.showErrorMessage(message);
				return false;
			}
			const message = errorMessage || `Ошибка при проверке папки ${dirPath}: ${(error as Error).message}`;
			log.error(message);
			vscode.window.showErrorMessage(message);
			return false;
		}
	}

	/**
	 * Получает список директорий в указанной папке
	 * @param dirPath - Путь к папке
	 * @param errorMessage - Сообщение об ошибке при чтении
	 * @returns Промис, который разрешается массивом имен директорий
	 */
	protected async getDirectories(dirPath: string, errorMessage?: string): Promise<string[]> {
		try {
			const entries = await fs.readdir(dirPath, { withFileTypes: true });
			return entries
				.filter(entry => entry.isDirectory())
				.map(entry => entry.name);
		} catch (error) {
			const message = errorMessage || `Ошибка при чтении папки ${dirPath}: ${(error as Error).message}`;
			log.error(message);
			vscode.window.showErrorMessage(message);
			return [];
		}
	}

	/**
	 * Получает список файлов с указанным расширением в папке
	 * @param dirPath - Путь к папке
	 * @param extension - Расширение файлов (например, '.cfe')
	 * @param errorMessage - Сообщение об ошибке при чтении
	 * @returns Промис, который разрешается массивом имен файлов
	 */
	protected async getFilesByExtension(dirPath: string, extension: string, errorMessage?: string): Promise<string[]> {
		try {
			const entries = await fs.readdir(dirPath, { withFileTypes: true });
			return entries
				.filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith(extension.toLowerCase()))
				.map(entry => entry.name);
		} catch (error) {
			const message = errorMessage || `Ошибка при чтении папки ${dirPath}: ${(error as Error).message}`;
			log.error(message);
			vscode.window.showErrorMessage(message);
			return [];
		}
	}

	/**
	 * Создает директорию, если она не существует
	 * @param dirPath - Путь к директории
	 * @param errorMessage - Сообщение об ошибке при создании
	 * @returns Промис, который разрешается true, если директория существует или была создана, иначе false
	 */
	protected async ensureDirectoryExists(dirPath: string, errorMessage?: string): Promise<boolean> {
		try {
			await fs.mkdir(dirPath, { recursive: true });
			return true;
		} catch (error) {
			const message = errorMessage || `Ошибка при создании папки ${dirPath}: ${(error as Error).message}`;
			log.error(message);
			vscode.window.showErrorMessage(message);
			return false;
		}
	}

	/**
	 * Проверяет, что fullPath лежит в basePath (или совпадает с ним). На Windows — без учёта регистра.
	 */
	protected pathUnderBase(basePath: string, fullPath: string): boolean {
		const base = path.resolve(basePath);
		const full = path.resolve(fullPath);
		if (process.platform === 'win32') {
			const baseLower = base.toLowerCase();
			const fullLower = full.toLowerCase();
			return fullLower === baseLower || fullLower.startsWith(baseLower + path.sep);
		}
		return full === base || full.startsWith(base + path.sep);
	}

	/** Строки objlist (без пустых). */
	protected parseObjlistLines(content: string): string[] {
		return content.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0);
	}

	/** Полный путь: line — абсолютный или относительно workspaceRoot. */
	protected resolveObjlistLine(workspaceRoot: string, line: string): string {
		return path.isAbsolute(line) ? path.resolve(line) : path.resolve(workspaceRoot, line);
	}

	/** Относительный путь basePath → fullPath с прямыми слэшами. */
	protected relativePathSlash(basePath: string, fullPath: string): string {
		return path.relative(path.resolve(basePath), path.resolve(fullPath)).split(path.sep).join('/');
	}

	/** Путь для параметра команды 1С (прямые слэши). */
	protected pathForCmd(p: string): string {
		return p.replaceAll('\\', '/');
	}

	/** Записывает файл списка (строки через \n), UTF-8. При ошибке — лог и сообщение пользователю. Возвращает false при ошибке. */
	protected async writeListFile(
		filePath: string,
		lines: string[],
		errorContext?: string
	): Promise<boolean> {
		try {
			await fs.writeFile(filePath, lines.join('\n'), 'utf-8');
			return true;
		} catch (error) {
			const errMsg = (error as Error).message;
			log.error(`${errorContext ?? 'Запись списка'}: ${errMsg}`);
			vscode.window.showErrorMessage(`Не удалось записать список файлов: ${errMsg}`);
			return false;
		}
	}

	/**
	 * Структурированная ошибка для режима wait: true (без UI-диалогов).
	 */
	protected executionError(message: string): StructuredCommandResult {
		return {
			success: false,
			exitCode: -1,
			stdout: '',
			stderr: message,
		};
	}

	/**
	 * Корень проекта для выполнения: projectPath из MCP или workspace.
	 */
	protected getExecutionCwd(opts?: CommandExecutionOptions): string | undefined {
		const fromOpts = opts?.projectPath?.trim();
		if (fromOpts) {
			return path.resolve(fromOpts);
		}
		return this.vrunner.getWorkspaceRoot();
	}

	/**
	 * При wait: true возвращает ошибку вместо интерактивного шага; иначе undefined — продолжать.
	 */
	protected rejectIfWait(
		opts: CommandExecutionOptions | undefined,
		message: string
	): StructuredCommandResult | undefined {
		if (opts?.wait === true) {
			return this.executionError(message);
		}
		return undefined;
	}

	/**
	 * Создаёт каталог: в UI — с сообщением об ошибке; при wait — без диалогов.
	 */
	protected async ensureDirectoryForExecution(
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
				log.error(
					`${errorMessage ?? 'Каталог'}: ${(error as Error).message}`
				);
				return false;
			}
		}
		return this.ensureDirectoryExists(dirPath, errorMessage);
	}

	protected vrunnerResultToStructured(
		result: VRunnerExecutionResult,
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

	/**
	 * Пути собранных файлов по параметрам вызова, с созданными каталогами.
	 *
	 * @param targets - Собираемые объекты
	 * @param opts - Опции выполнения с outputDirectory и outputName
	 * @param runnerWrites - Файл пишет раннер, а не расширение: в Docker ему виден только проект
	 * @returns Пути в порядке объектов, результат-ошибка агенту либо undefined после сообщения в UI
	 */
	protected async resolveOutputs(
		targets: readonly OutputTarget[],
		opts: CommandExecutionOptions | undefined,
		_runnerWrites: boolean
	): Promise<string[] | StructuredCommandResult | undefined> {
		const fail = async (message: string) => (await this.reportUnavailable(message, opts)) ?? undefined;
		const cwd = this.getExecutionCwd(opts);
		if (!cwd) {
			return fail('Откройте рабочую область с проектом 1С');
		}
		const options = opts ?? {};
		const used = buildOutputVariables(options);
		if ('error' in used) {
			return fail(used.error);
		}

		const branch = used.variables.has('gitBranch') ? this.vrunner.getGitBranchDirName() : undefined;
		const withValues: BuildOutputTarget[] = [];
		for (const target of targets) {
			const variables = { ...target.variables, gitBranch: branch };
			const unavailable = { gitBranch: 'проект не в репозитории git', ...target.unavailable };
			for (const variable of used.variables) {
				const read = target.lazy?.[variable];
				if (!read) {
					continue;
				}
				const result = await read();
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
			if (!(await this.ensureDirectoryForExecution(directory, opts, `Ошибка при создании каталога ${directory}`))) {
				return opts?.wait === true ? this.executionError(`Не удалось создать каталог ${directory}`) : undefined;
			}
			files.push(target);
		}
		return files;
	}

	/**
	 * Ответ команды, которую выполняет 1С:EDT: вызывающему с ожиданием код
	 * возврата, причина неудачи и результат; остальным ход и отказ видны в
	 * терминале задачи.
	 */
	protected edtCommandResult(
		result: EdtRunResult,
		artifact: string,
		opts: CommandExecutionOptions | undefined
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

	/**
	 * Базовый проект для проекта EDT: по манифесту проекта или по его имени среди
	 * конфигураций рабочей области, иначе проект активной конфигурации.
	 *
	 * @returns Каталог базового проекта относительно рабочей области по каталогу проекта
	 */
	protected async edtBaseProjectResolver(workspaceRoot: string): Promise<(projectDir: string) => string | undefined> {
		const layout = await resolveProjectLayout(workspaceRoot);
		const lookup: EdtBaseLookup = {
			configurations: [...(layout.configuration ? [layout.configuration] : []), ...layout.others]
				.filter((root) => root.format === 'edt')
				.map((root) => root.dir),
			projectName: edtProjectName,
			active: await this.activeEdtProjectDir(),
		};
		const relative = (dir: string) => path.relative(workspaceRoot, dir).split(path.sep).join('/') || '.';
		return (projectDir) => {
			const base = edtBaseProjectOf(path.resolve(workspaceRoot, projectDir), lookup);
			return base === undefined ? undefined : relative(base);
		};
	}

	/** Каталог проекта активной конфигурации, если она в формате EDT. */
	private async activeEdtProjectDir(): Promise<string | undefined> {
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
		if (!workspaceRoot) {
			return undefined;
		}
		const scope = await configurationScope(workspaceRoot);
		return scope.configuration?.format === 'edt' ? scope.configuration.dir : undefined;
	}

	protected async activeCfPath(): Promise<string | undefined> {
		return (await this.paths())?.configuration?.dir;
	}

	/**
	 * Исходный код активной конфигурации; без него команда отвечает сообщением.
	 *
	 * @returns Каталог относительно рабочей области, результат агенту либо undefined после сообщения в UI
	 */
	protected async requireCfPath(opts?: CommandExecutionOptions): Promise<string | StructuredCommandResult | undefined> {
		const dir = await this.activeCfPath();
		if (dir !== undefined) {
			return dir;
		}
		return (await this.reportUnavailable(NO_CONFIGURATION_SOURCES, opts)) ?? undefined;
	}

	/** Пути раскладки рабочей области; undefined без рабочей области. */
	protected async paths(): Promise<ProjectPaths | undefined> {
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
		return workspaceRoot ? projectPaths(workspaceRoot) : undefined;
	}

	/** Каталог расширений выгрузки конфигуратора либо привычное место, когда их ещё нет. */
	protected async extensionsContainer(): Promise<string> {
		return (await this.paths())?.extensionsContainer ?? CONVENTIONAL_PATHS.cfe;
	}

	/** Каталог тестовых расширений либо привычное место, когда их ещё нет. */
	protected async testExtensionsContainer(): Promise<string> {
		return (await this.paths())?.testExtensionsContainer ?? CONVENTIONAL_PATHS.testsCfe;
	}

	/** Каталог внешних обработок либо привычное место, когда их ещё нет. */
	protected async processorsContainer(): Promise<string> {
		return (await this.paths())?.processorsContainer ?? CONVENTIONAL_PATHS.epf;
	}

	/** Каталог внешних отчётов либо привычное место, когда их ещё нет. */
	protected async reportsContainer(): Promise<string> {
		return (await this.paths())?.reportsContainer ?? CONVENTIONAL_PATHS.erf;
	}

	/** Каталог тестовых обработок либо привычное место, когда их ещё нет. */
	protected async testProcessorsContainer(): Promise<string> {
		return (await this.paths())?.testProcessorsContainer ?? CONVENTIONAL_PATHS.testsEpf;
	}

	/**
	 * Расширения конфигурации, с которой работают команды.
	 *
	 * @returns Имя из метаданных, каталог относительно рабочей области и формат
	 */
	protected async activeExtensions(): Promise<{ name: string; dir: string; format: SourceFormat }[]> {
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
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

	/**
	 * Сообщает, что команда недоступна: ошибкой в UI или результатом агенту.
	 *
	 * @param message - Причина, понятная пользователю
	 * @param opts - Опции выполнения
	 */
	protected reportUnavailable(
		message: string,
		opts?: CommandExecutionOptions
	): StructuredCommandResult | void {
		if (opts?.wait === true) {
			return this.executionError(message);
		}
		void vscode.window.showErrorMessage(message);
		return undefined;
	}

	/**
	 * Спрашивает каталог для результата: по умолчанию или выбранный вручную.
	 *
	 * @param defaultPath - Каталог по умолчанию (относительно рабочей области)
	 * @param title - Заголовок выбора
	 * @returns Относительный путь или undefined, если выбор отменён
	 */
	protected async pickOutputPath(
		defaultPath: string,
		title: string
	): Promise<string | undefined> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return undefined;
		}
		return pickProjectDirectory(workspaceRoot, defaultPath, title, 'Каталог для выходных файлов');
	}
}
