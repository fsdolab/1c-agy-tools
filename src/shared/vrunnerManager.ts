import * as vscode from 'vscode';
import { exec } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import { buildProcessCommand } from '../utils/commandUtils';
import { logger } from './logger';
import { BUILD_SUBDIRS, DEFAULT_PATHS, DEFAULT_ENV } from './pathDefaults';
import {
	BASE_AUTUMN_FILE,
	BASE_ENV_FILE,
	LOCAL_OVERRIDES_FILE,
	SettingsSchema,
	activeProfileLabel,
	baseSettingsFileName,
	DEFAULT_PROFILE_ID,
	EnvProfile,
	EnvOverrides,
	buildOverrideArgs,
	hasOverrides,
	mergeEnvOverrides,
	parseLocalOverrides,
	projectProfiles,
	resolveActiveEnvFileName,
	detectSettingsFormat,
} from './envProfiles';
import { parseDotEnv } from './dotEnv';
import { buildEnvironments, environmentFiles, type Environment } from './environments';
import { launchSelectionOverride, outsideLaunchSelection } from './launchSelection';
import { DEFAULT_IB_CONNECTION, quoteFileIbConnection } from './ibConnectionPath';
import { containsGitBranchVariable, GIT_BRANCH_VARIABLE, substituteGitBranch } from './launchVariables';
import { readGitBranchDirName } from './gitHead';
import { overlaySettings, parseSettingsJson, readSettingsJson, readSettingsJsonSync } from './settingsJson';
import { decodeProcessOutput } from './processOutput';
import { ACTIVE_ENV_OVERRIDES_STATE, ACTIVE_ENV_PROFILE_STATE, ACTIVE_ENVIRONMENT_STATE, projectMemento } from './projectState';
import { currentRoot, projectByRoot, runWithProject } from './workspaceProjects';
import { projectConfiguration } from './projectConfiguration';
import { untrustedWorkspaceBlocks, WORKSPACE_TRUST_REQUIRED } from './workspaceTrust';

const log = logger.scope('vrunner');

/**
 * Имя переменной из env, под которым её увидит процесс: на Windows без учёта
 * регистра ищет уже существующий ключ (чтобы PATH не задублировался с Path).
 */
function envName(env: NodeJS.ProcessEnv, name: string): string {
	if (process.platform === 'win32') {
		const lower = name.toLowerCase();
		const existing = Object.keys(env).find((key) => key.toLowerCase() === lower);
		if (existing !== undefined) {
			return existing;
		}
	}
	return name;
}

/** Переменные окружения запуска: сильнее файла настроек, слабее командной строки. */
const SETTINGS_ENV_VARIABLES: Record<SettingsSchema, Readonly<Record<string, string>>> = {
	v2: { ibconnection: 'RUNNER_IBCONNECTION', 'db-user': 'RUNNER_DBUSER', 'db-pwd': 'RUNNER_DBPWD', v8version: 'RUNNER_V8VERSION' },
	v3: { ibconnection: 'VRUNNER_IBCONNECTION', 'db-user': 'VRUNNER_DBUSER', 'db-pwd': 'VRUNNER_DBPWD', v8version: 'VRUNNER_V8VERSION' },
};

/**
 * Максимальный размер буфера для выполнения команд (10 МБ)
 * 
 * Используется для ограничения размера вывода команд, чтобы избежать
 * проблем с памятью при выполнении команд с большим выводом.
 */
const MAX_EXEC_BUFFER_SIZE = 10 * 1024 * 1024;

/**
 * Результат выполнения команды внешнего процесса
 */
export interface VRunnerExecutionResult {
	/** Успешность выполнения команды (true, если exitCode === 0) */
	success: boolean;
	/** Стандартный вывод команды */
	stdout: string;
	/** Поток ошибок команды */
	stderr: string;
	/** Код возврата команды (0 - успех, иначе - ошибка) */
	exitCode: number;
}

/** Исход команды, которую не запустили из недоверенной папки. */
function untrustedExecutionResult(): VRunnerExecutionResult {
	return { success: false, stdout: '', stderr: WORKSPACE_TRUST_REQUIRED, exitCode: 1 };
}

/** Состояние файла настроек активного профиля. */
export interface SettingsFileState {
	schema: SettingsSchema;
	/** Имя файла активного профиля относительно корня проекта */
	fileName: string;
	/** Имя базового файла схемы установленного vanessa-runner */
	expectedFileName: string;
	exists: boolean;
	/** Файл другой схемы: env.json при vanessa-runner 3 или наоборот */
	formatMismatch: boolean;
	/** Причина, по которой файл не разобран */
	readError?: string;
	/** Выбранных профиля или окружения нет в проекте, либо окружение не читается */
	launchProblem?: string;
	/** Файл найден, разобран и нужного формата */
	fileReady: boolean;
	/** Файл годен и запуск возможен: команды выполняются */
	ready: boolean;
}

/** Выбранное окружение запуска. */
export interface LaunchEnvironment {
	/** Имя выбранного окружения; без него действуют только общие файлы */
	id?: string;
	/** Переменные файлов окружения после наложения */
	variables: Record<string, string>;
	/** Прочитанные файлы от слабого к сильному */
	files: string[];
	/** Файл окружения есть, но не прочитан */
	error?: string;
}

/** Что уйдёт в запуск: профиль, окружение и причина отказа. */
export interface LaunchSummary {
	/** Профиль запуска; у проекта OneScript — файл настроек его приложения */
	profile: {
		id: string;
		/** «По умолчанию», id или «Нет файла настроек» */
		label: string;
		/** Найденные файлы настроек от важного к общему */
		settingsFiles: string[];
	};
	environment: LaunchEnvironment;
	/** Почему запуск невозможен */
	problem?: string;
}

/** Разобранный файл настроек: секции произвольной вложенности. */
type SettingsDocument = any;

/**
 * Менеджер для работы с vrunner (vanessa-runner)
 * 
 * Синглтон, который управляет:
 * - Путями к vrunner, OneScript, OPM, Allure
 * - Настройками из конфигурации VS Code
 * - Выполнением команд в терминале и синхронно
 * - Работой с env.json для параметров подключения к ИБ
 * 
 * Все команды расширения используют этот менеджер для доступа к vrunner.
 */
export class VRunnerManager {
	private static instance: VRunnerManager;
	private extensionPath: string | undefined;
	private memento: vscode.Memento | undefined;

	/** Корни, где уже предупредили про `${gitBranch}` вне репозитория git. */
	private readonly warnedGitBranchRoots = new Set<string>();

	/** Файлы перекрытий, о неподдержанных ключах которых уже писали в журнал. */
	private readonly warnedLocalOverrideKeys = new Set<string>();

	/** Событие смены активного env-профиля (id в workspaceState) */
	private readonly _onDidChangeActiveEnvProfile = new vscode.EventEmitter<void>();
	/** Срабатывает при выборе другого env-профиля запуска */
	public readonly onDidChangeActiveEnvProfile = this._onDidChangeActiveEnvProfile.event;

	/** Событие выбора окружения запуска */
	private readonly _onDidChangeActiveEnvironment = new vscode.EventEmitter<void>();
	/** Срабатывает при выборе другого окружения запуска */
	public readonly onDidChangeActiveEnvironment = this._onDidChangeActiveEnvironment.event;

	/** Событие смены временных параметров активного профиля */
	private readonly _onDidChangeEnvOverrides = new vscode.EventEmitter<void>();
	/** Срабатывает, когда временные параметры заданы или сброшены */
	public readonly onDidChangeEnvOverrides = this._onDidChangeEnvOverrides.event;

	private constructor(context?: vscode.ExtensionContext) {
		if (context) {
			this.extensionPath = context.extensionPath;
			this.memento = context.workspaceState;
		}
	}

	/**
	 * Получает экземпляр VRunnerManager (синглтон)
	 * 
	 * При первом вызове создает экземпляр, при последующих возвращает существующий.
	 * Если передан context и путь к расширению еще не установлен, обновляет его.
	 * 
 * @param context - Контекст расширения VS Code (опционально, используется для установки пути к расширению)
 * @returns Экземпляр VRunnerManager
 */
	public static getInstance(context?: vscode.ExtensionContext): VRunnerManager {
		if (!VRunnerManager.instance) {
			VRunnerManager.instance = new VRunnerManager(context);
		} else if (context) {
			if (!VRunnerManager.instance.extensionPath) {
				VRunnerManager.instance.extensionPath = context.extensionPath;
			}
			if (!VRunnerManager.instance.memento) {
				VRunnerManager.instance.memento = context.workspaceState;
			}
		}
		return VRunnerManager.instance;
	}

	/**
	 * Возвращает локальное workspace-хранилище состояния (не коммитится).
	 *
	 * @returns workspaceState или undefined вне контекста VS Code
	 */
	public getWorkspaceMemento(): vscode.Memento | undefined {
		return this.memento;
	}

	/**
	 * Получает путь к vrunner
	 *
	 * Ищет локальный бинарь в oscript_modules/bin/ в workspace: на Windows —
	 * `vrunner.bat`, на остальных ОС — `vrunner`. Если не найден, возвращает
	 * 'vrunner' для поиска в PATH.
	 *
	 * @returns Относительный путь к локальному бинарю vrunner
	 *          или 'vrunner' для поиска в PATH
	 */
	/**
	 * Выполняет fn с корнем проекта: бинарь vrunner, версия, схема настроек и
	 * файлы профилей резолвятся от root.
	 *
	 * @param root - Абсолютный путь к корню проекта 1С
	 * @param fn - Действие в контексте корня
	 * @returns Результат fn
	 */
	public runWithProjectRoot<T>(root: string, fn: () => Promise<T>): Promise<T> {
		return runWithProject(root, fn);
	}

	/**
	 * Корень текущего проекта с учётом корня вызова.
	 *
	 * @returns Абсолютный путь либо undefined без проекта
	 */
	private getEffectiveRoot(): string | undefined {
		return currentRoot();
	}

	/**
	 * Получает путь к allure
	 * 
	 * Путь берется из настроек VS Code (1c-agy-tools.components.path.allure).
	 * По умолчанию: 'allure'
	 * 
	 * @returns Путь к allure (для поиска в PATH или абсолютный путь)
	 */
	public getAllurePath(): string {
		return projectConfiguration(this.getEffectiveRoot()).get<string>('components.path.allure', '').trim() || 'allure';
	}


	/**
	 * Получает путь к результатам сборки
	 * 
	 * Путь берется из настроек VS Code (1c-agy-tools.path.out).
	 * По умолчанию: 'build/out'
	 * 
	 * @returns Путь к результатам сборки (относительно workspace)
	 */
	public getOutPath(): string {
		return projectConfiguration(this.getEffectiveRoot()).get<string>('path.out', DEFAULT_PATHS.out);
	}

	/**
	 * Каталог шаблонов поставки: подкаталог dist каталога сборки.
	 *
	 * @returns Путь относительно корня проекта
	 */
	public getDistPath(): string {
		return path.posix.join(this.getOutPath().replace(/\\/g, '/'), BUILD_SUBDIRS.dist);
	}

	/** Схема файлов настроек: всегда 'v2' (env.json). */
	private activeSettingsSchema(): SettingsSchema {
		return 'v2';
	}

	/** Публичная схема настроек (для UI: дерево, служебные файлы). */
	public getActiveSettingsSchema(): SettingsSchema {
		return this.activeSettingsSchema();
	}
	/**
	 * Синхронное чтение опции активного профиля (для узлов дерева).
	 * Семантика как у readActiveProfileSetting, но без await.
	 *
	 * @param option - Имя опции без префикса (например 'ibconnection')
	 * @returns Значение опции или undefined
	 */
	public readActiveProfileSettingSync(option: string): string | undefined {
		const root = this.getEffectiveRoot();
		if (!root) {
			return undefined;
		}
		const schema = this.activeSettingsSchema();
		return this.profileOptionValue(this.readSettingsLayersSync(root, this.getActiveEnvFile(), schema), schema, option);
	}

	/**
	 * Значение опции общего уровня, которое увидит vanessa-runner: переменная
	 * окружения запуска (см. {@link SETTINGS_ENV_VARIABLES}), иначе значение из
	 * настроек с подстановкой `${gitBranch}` — `default["--<опция>"]` в env.json
	 * (2.x) или `vrunner.<опция>` в autumn-properties.json (3.x).
	 *
	 * @param settings - Настройки профиля
	 * @param schema - Схема настроек
	 * @param option - Имя опции без префикса (например 'ibconnection')
	 * @returns Значение опции или undefined
	 */
	private profileOptionValue(settings: SettingsDocument, schema: SettingsSchema, option: string): string | undefined {
		const variable = SETTINGS_ENV_VARIABLES[schema][option];
		if (variable !== undefined) {
			const env = this.launchEnv();
			const fromEnv = env[envName(env, variable)]?.trim();
			if (fromEnv) {
				return fromEnv;
			}
		}
		const value = schema === 'v3' ? settings.vrunner?.[option] : settings.default?.[`--${option}`];
		return typeof value === 'string' && value.trim() ? this.substituteLaunchValue(value.trim()) : undefined;
	}

	/**
	 * Файлы, из которых vanessa-runner складывает настройки при запуске с этим
	 * файлом, от важного к общему: 3.x накладывает его на autumn-properties.json
	 * проекта, 2.x читает только его. Без своего файла 3.x накладывает на
	 * autumn-properties.json файл из `settings` (см. {@link settingsOverlay}).
	 *
	 * @param settingsFile - Файл настроек: абсолютный путь или путь от корня проекта
	 * @param schema - Схема настроек
	 * @returns Файлы от важного к общему в том виде, как их передавать от корня
	 */
	public settingsLayerFiles(settingsFile: string, schema: SettingsSchema = this.activeSettingsSchema()): string[] {
		const root = this.getEffectiveRoot();
		if (schema !== 'v3' || !root) {
			return [settingsFile];
		}
		const own = path.resolve(root, settingsFile);
		if (path.relative(own, path.join(root, BASE_AUTUMN_FILE)) !== '') {
			return [settingsFile, BASE_AUTUMN_FILE];
		}
		const overlay = this.settingsOverlay(root);
		return overlay === undefined ? [settingsFile] : [overlay, settingsFile];
	}

	/**
	 * Файл, который vanessa-runner 3 накладывает на autumn-properties.json, когда
	 * `--settings` не передан: переменная `VRUNNER_SETTINGS` окружения запуска,
	 * иначе ключ `vrunner.settings` самого autumn-properties.json.
	 *
	 * @param root - Корень проекта
	 * @returns Путь от корня или undefined
	 */
	private settingsOverlay(root: string): string | undefined {
		const env = this.launchEnv();
		const fromEnv = env[envName(env, 'VRUNNER_SETTINGS')]?.trim();
		if (fromEnv) {
			return fromEnv;
		}
		try {
			const key = (readSettingsJsonSync(path.join(root, BASE_AUTUMN_FILE)) as SettingsDocument)?.vrunner?.settings;
			return typeof key === 'string' && key.trim() !== '' ? key.trim() : undefined;
		} catch {
			return undefined;
		}
	}

	private readSettingsLayersSync(root: string, settingsFile: string, schema: SettingsSchema): SettingsDocument {
		return overlaySettings(
			this.settingsLayerFiles(settingsFile, schema).map((file) => {
				try {
					return readSettingsJsonSync(path.resolve(root, file));
				} catch {
					return undefined;
				}
			})
		) as SettingsDocument;
	}

	/**
	 * Настройки профиля из слоёв (см. {@link settingsLayerFiles}). Непрочитанные файлы пропускаются.
	 */
	public async readSettingsLayers(
		settingsFile: string,
		schema?: SettingsSchema
	): Promise<{ settings: Record<string, unknown>; schema: SettingsSchema }> {
		const root = this.getEffectiveRoot();
		if (!root) {
			throw new Error('Рабочая область не открыта');
		}
		const read = (file: string) => readSettingsJson(path.resolve(root, file)).catch(() => undefined);
		const own = await read(settingsFile);
		const fileSchema: SettingsSchema = schema ?? (detectSettingsFormat(own) === 'v3' ? 'v3' : 'v2');
		const layers = await Promise.all(
			this.settingsLayerFiles(settingsFile, fileSchema).map((file) => (file === settingsFile ? own : read(file)))
		);
		return { settings: overlaySettings(layers) as SettingsDocument, schema: fileSchema };
	}
	/** Спецификация служебного файла настроек по схеме (для гейта и кнопки создания). */
	private settingsServiceFileId(schema: SettingsSchema): string {
		return schema === 'v3' ? 'autumnProperties' : 'env';
	}

	/**
	 * Состояние файла настроек: активный профиль или явный файл вызова.
	 *
	 * @param settingsFile - Явный файл (MCP / вызов); без него — активный профиль
	 * @returns Схема установленного runner, имя файла и почему он не годится
	 */
	public describeSettingsState(settingsFile?: string): SettingsFileState {
		const schema = this.activeSettingsSchema();
		const fileName = settingsFile?.trim() || this.getActiveEnvFile();
		const expectedFileName = baseSettingsFileName(schema);
		const absolutePath = this.settingsAbsolutePath(fileName);
		const exists = fsSync.existsSync(absolutePath);
		let formatMismatch = false;
		let readError: string | undefined;
		if (exists) {
			try {
				formatMismatch = detectSettingsFormat(readSettingsJsonSync(absolutePath)) !== schema;
			} catch (error) {
				readError = error instanceof Error ? error.message : String(error);
			}
		}
		// Явный файл вызова заменяет профиль, но не окружение
		const launchProblem = settingsFile?.trim() ? this.environmentProblem() : this.launchProblem();
		const fileReady = exists && !formatMismatch && readError === undefined;
		return {
			schema,
			fileName,
			expectedFileName,
			exists,
			formatMismatch,
			readError,
			launchProblem,
			fileReady,
			ready: fileReady && launchProblem === undefined,
		};
	}

	/**
	 * Почему команды заблокированы: выбранных профиля или окружения нет, иначе
	 * что не так с файлом настроек.
	 *
	 * @param state - Состояние файла; по умолчанию текущее
	 * @returns Текст причины
	 */
	public settingsProblemMessage(state: SettingsFileState = this.describeSettingsState()): string {
		return state.launchProblem ?? this.settingsFileProblemMessage(state);
	}

	/** Сообщение о непригодном файле настроек. */
	public settingsFileProblemMessage(state: SettingsFileState): string {
		if (state.readError) {
			return `Файл настроек ${state.fileName} не прочитан: ${state.readError}. Исправьте файл и повторите команду.`;
		}
		if (state.formatMismatch) {
			return `Файл настроек ${state.fileName} имеет неподходящий формат: нужен ${state.expectedFileName}.`;
		}
		return `Файл настроек ${state.fileName} не найден. Создайте ${state.expectedFileName} в корне проекта.`;
	}

	/** Проверяет, что файл настроек читается и готов к запуску. */
	public async ensureProfileSettingsFile(
		interactive: boolean,
		settingsFile?: string
	): Promise<boolean> {
		if (!this.getEffectiveRoot()) {
			return true;
		}
		const state = this.describeSettingsState(settingsFile);
		if (state.ready) {
			return true;
		}
		log.warn(state.launchProblem ?? `Файл настроек ${state.fileName} не годится: ${state.readError ?? 'не найден'}`);
		if (interactive) {
			this.offerSettingsFix(state);
		}
		return false;
	}

	private offerSettingsFix(state: SettingsFileState): void {
		if (state.launchProblem) {
			this.offerLaunchFix(state.launchProblem);
			return;
		}
		if (state.readError) {
			const openAction = 'Открыть файл';
			void vscode.window.showWarningMessage(this.settingsProblemMessage(state), openAction).then((action) => {
				if (action === openAction) {
					void vscode.window.showTextDocument(vscode.Uri.file(this.settingsAbsolutePath(state.fileName)));
				}
			});
			return;
		}
		const createAction = 'Создать профиль запуска';
		const message = state.exists
			? this.settingsProblemMessage(state)
			: 'Профиль запуска не создан. Создайте его и повторите команду.';
		void vscode.window.showWarningMessage(message, createAction).then((action) => {
			if (action === createAction) {
				void vscode.commands.executeCommand(
					'1c-agy-tools.serviceFiles.ensure',
					this.settingsServiceFileId(state.schema),
					{ createOnly: true }
				);
			}
		});
	}

	private settingsAbsolutePath(fileName: string): string {
		const root = this.getEffectiveRoot();
		return root && !path.isAbsolute(fileName) ? path.join(root, fileName) : fileName;
	}

	public async runnerPath(hostPath: string): Promise<string> {
		return hostPath;
	}

	/**
	 * Окружение процесса проекта: окружение VS Code, поверх него переменные
	 * выбранного окружения запуска и переменные вызова.
	 *
	 * Переменная из файлов окружения перекрывает унаследованную с тем же именем; на
	 * Windows имя сравнивается без учёта регистра, чтобы у процесса не оказалось двух `Path`.
	 *
	 * @param extra - Переменные вызова
	 * @returns Окружение для spawn и задач
	 */
	public launchEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
		const env: NodeJS.ProcessEnv = { ...process.env };
		for (const [name, value] of Object.entries(this.activeEnvironment().variables)) {
			env[envName(env, name)] = value;
		}
		return { ...env, ...extra };
	}

	/**
	 * Выбранное окружение запуска: его файлы `.env` поверх общих, личные `.local`
	 * поверх общих.
	 *
	 * @returns Переменные и прочитанные файлы; без корня проекта — пусто
	 */
	public activeEnvironment(): LaunchEnvironment {
		const id = this.getActiveEnvironmentId();
		const variables: Record<string, string> = {};
		const files: string[] = [];
		const root = this.getEffectiveRoot();
		if (!root) {
			return { id, variables, files };
		}
		const lookup = (name: string): string | undefined => variables[name] ?? process.env[name];
		for (const file of environmentFiles(id)) {
			let text: string;
			try {
				text = fsSync.readFileSync(path.join(root, file), 'utf8');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
					continue;
				}
				return { id, variables, files, error: `Файл окружения ${file} не прочитан: ${(error as Error).message}` };
			}
			files.push(file);
			for (const [name, value] of parseDotEnv(text, lookup)) {
				variables[name] = value;
			}
		}
		return { id, variables, files };
	}

	/**
	 * Выбранного профиля запуска нет в проекте: запуск с базовым файлом настроек
	 * пошёл бы над чужой базой.
	 *
	 * @returns Причина или undefined
	 */
	public profileProblem(): string | undefined {
		const activeId = this.getActiveEnvProfileId();
		if (activeId !== DEFAULT_PROFILE_ID && !this.discoverEnvProfiles().some((profile) => profile.id === activeId)) {
			return `Профиль запуска «${activeId}» не найден в проекте. Выберите другой профиль.`;
		}
		return undefined;
	}

	/**
	 * Выбранного окружения нет в проекте или его файл не читается: запуск пошёл
	 * бы с чужими переменными.
	 *
	 * @returns Причина или undefined
	 */
	public environmentProblem(): string | undefined {
		const environment = this.activeEnvironment();
		if (environment.id !== undefined && !this.discoverEnvironments().some((candidate) => candidate.id === environment.id)) {
			return `Окружение «${environment.id}» не найдено в проекте. Выберите другое окружение.`;
		}
		return environment.error;
	}

	/**
	 * Почему запуск невозможен: см. {@link profileProblem} и {@link environmentProblem}.
	 * Такой запуск не начинается.
	 *
	 * @returns Причина или undefined
	 */
	public launchProblem(): string | undefined {
		return this.profileProblem() ?? this.environmentProblem();
	}

	/**
	 * Проверяет, что выбранные профиль и окружение есть в проекте; иначе
	 * предлагает выбрать другие.
	 *
	 * @returns true, если запуск можно начинать
	 */
	public ensureLaunchReady(): boolean {
		return this.acceptLaunch(this.launchProblem());
	}

	/**
	 * Проверяет, что выбранное окружение есть в проекте, у запуска без профиля;
	 * иначе предлагает выбрать другое.
	 *
	 * @returns true, если запуск можно начинать
	 */
	public ensureEnvironmentReady(): boolean {
		return this.acceptLaunch(this.environmentProblem());
	}

	private acceptLaunch(problem: string | undefined): boolean {
		if (problem === undefined) {
			return true;
		}
		log.warn(problem);
		this.offerLaunchFix(problem);
		return false;
	}

	/**
	 * Как снять отказ запуска: выбрать профиль или окружение.
	 *
	 * @param problem - Причина из {@link launchProblem}
	 * @returns Подпись кнопки и команда выбора
	 */
	public launchFix(problem: string): { title: string; command: string } {
		return problem === this.profileProblem()
			? { title: 'Выбрать профиль', command: '1c-agy-tools.env.selectProfile' }
			: { title: 'Выбрать окружение', command: '1c-agy-tools.env.selectEnvironment' };
	}

	/**
	 * Показывает причину отказа запуска с кнопкой выбора профиля или окружения.
	 *
	 * @param problem - Причина из {@link launchProblem}
	 */
	public offerLaunchFix(problem: string): void {
		const fix = this.launchFix(problem);
		void vscode.window.showWarningMessage(problem, fix.title).then((action) => {
			if (action === fix.title) {
				void vscode.commands.executeCommand(fix.command);
			}
		});
	}

	/**
	 * Что уйдёт в запуск: профиль с файлами настроек, окружение и причина отказа.
	 *
	 * @returns Сводка текущего проекта
	 */
	public launchSummary(): LaunchSummary {
		return { profile: this.launchProfile(), environment: this.activeEnvironment(), problem: this.launchProblem() };
	}

	/** Активный профиль запуска и его найденные файлы настроек. */
	private launchProfile(): LaunchSummary['profile'] {
		const root = this.getEffectiveRoot();
		const id = this.getActiveEnvProfileId();
		const files = this.settingsLayerFiles(this.getActiveEnvFile());
		return {
			id,
			label: activeProfileLabel(id, this.discoverEnvProfiles()),
			settingsFiles: root === undefined ? [] : files.filter((file) => fsSync.existsSync(path.resolve(root, file))),
		};
	}

	/**
	 * Проект запускает команды vanessa-runner: у проекта OneScript их нет, свой
	 * файл настроек его приложение читает само.
	 *
	 * @returns false для проекта OneScript, иначе true
	 */
	public usesVanessaRunner(): boolean {
		const root = this.getEffectiveRoot();
		return (root === undefined ? undefined : projectByRoot(root)?.kind) !== 'onescript';
	}

	/**
	 * Запускать ли команды vrunner как задачи VS Code (Tasks).
	 *
	 * По умолчанию включено: доступен «Rerun Last Task», команды видны в списке
	 * задач, прогон можно остановить. При `false` сохраняется прежний запуск
	 * в интерактивном терминале.
	 *
	 * @returns true, если использовать задачи; false — интерактивный терминал
	 */
	public shouldUseTasks(): boolean {
		const config = vscode.workspace.getConfiguration('1c-agy-tools');
		return config.get<boolean>('execution.useTasks', true);
	}

	/**
	 * Выполняет команду allure синхронно (для проверок)
	 * 
	 * Используется для проверок и валидации, а не для выполнения команд пользователю.
	 * 
	 * @param args - Аргументы команды allure
	 * @param options - Опции выполнения
	 * @param options.cwd - Рабочая директория (по умолчанию workspace root)
	 * @returns Промис, который разрешается результатом выполнения команды
	 */
	public async executeAllure(
		args: string[],
		options?: { cwd?: string }
	): Promise<VRunnerExecutionResult> {
		if (untrustedWorkspaceBlocks(`allure ${args[0] ?? ''}`.trim())) {
			return untrustedExecutionResult();
		}
		return new Promise((resolve) => {
			const command = buildProcessCommand(this.getAllurePath(), args);

			const execOptions = {
				cwd: options?.cwd || this.getEffectiveRoot(),
				maxBuffer: MAX_EXEC_BUFFER_SIZE,
				encoding: 'buffer' as const
			};

			exec(command, execOptions, (error, stdout, stderr) => {
				const result: VRunnerExecutionResult = {
					success: !error,
					stdout: decodeProcessOutput(stdout),
					stderr: decodeProcessOutput(stderr),
					exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0
				};

				resolve(result);
			});
		});
	}

	/**
	 * Читает и парсит env-файл из корня workspace
	 *
	 * Файл env.json используется для хранения параметров подключения к ИБ
	 * и других настроек проекта. Для чтения активного профиля запуска
	 * (env.<id>.json) передайте его имя из {@link getActiveEnvFile}.
	 *
	 * @param fileName - Имя env-файла относительно корня (по умолчанию env.json)
	 * @returns Промис, который разрешается содержимым файла или пустым объектом при ошибке
	 * @throws {Error} Если рабочая область не открыта
	 */
	/**
	 * Настройки активного профиля вместе со схемой.
	 *
	 * Схема определяется по установленной версии vrunner: env.json (2.x) или
	 * autumn-properties.json (3.x). Значения опций внутри читаются с учётом
	 * схемы (см. settingValue в vrunnerSettings).
	 *
	 * @returns Настройки, как их видит vanessa-runner (см. {@link readSettingsLayers}), и схема
	 */
	public async readActiveSettings(): Promise<{ settings: Record<string, unknown>; schema: SettingsSchema }> {
		return this.readSettingsLayers(this.getActiveEnvFile(), this.activeSettingsSchema());
	}

	public async readEnvJson(fileName: string = BASE_ENV_FILE): Promise<any> {
		const root = this.getEffectiveRoot();
		if (!root) {
			throw new Error('Рабочая область не открыта');
		}

		const envPath = path.join(root, fileName);
		try {
			return await readSettingsJson(envPath);
		} catch {
			return {};
		}
	}

	/**
	 * Записывает данные в файл env.json в корне workspace
	 * 
	 * Данные записываются в формате JSON с отступами (2 пробела).
	 * Существующий файл будет перезаписан.
	 * 
	 * @param data - Данные для записи (объект, который будет сериализован в JSON)
	 * @returns Промис, который разрешается после записи файла
	 * @throws {Error} Если рабочая область не открыта
	 */
	public async writeEnvJson(data: any): Promise<void> {
		const root = this.getEffectiveRoot();
		if (!root) {
			throw new Error('Рабочая область не открыта');
		}

		const envPath = path.join(root, 'env.json');
		const content = JSON.stringify(data, null, 2);
		await fs.writeFile(envPath, content, 'utf8');
	}

	/**
	 * Возвращает id активного env-профиля.
	 *
	 * Базовый файл настроек (env.json / autumn-properties.json) vanessa-runner
	 * читает из корня проекта всегда, поэтому «запуска без профиля» не бывает:
	 * при отсутствии явного выбора активен базовый профиль. Пустое значение из
	 * прежних версий приводится к базовому профилю.
	 *
	 * @returns Идентификатор профиля (никогда не пустой)
	 */
	public getActiveEnvProfileId(): string {
		// У проекта OneScript один профиль, см. projectProfiles
		if (!this.usesVanessaRunner()) {
			return DEFAULT_PROFILE_ID;
		}
		const selected = launchSelectionOverride()?.profile;
		if (selected !== undefined) {
			return selected;
		}
		const fromState = projectMemento().get<string>(ACTIVE_ENV_PROFILE_STATE);
		if (typeof fromState === 'string' && fromState) {
			return fromState;
		}
		const configured = projectConfiguration(this.getEffectiveRoot()).get<string>('env.defaultProfile', DEFAULT_ENV.defaultProfile);
		if (configured) {
			return configured;
		}
		return DEFAULT_PROFILE_ID;
	}

	/**
	 * Сохраняет id активного env-профиля в состоянии текущего проекта (локально, не коммитится)
	 *
	 * @param profileId - Идентификатор профиля (пустая строка — базовый env.json)
	 * @returns Промис завершения записи
	 */
	public async setActiveEnvProfileId(profileId: string): Promise<void> {
		await projectMemento().update(ACTIVE_ENV_PROFILE_STATE, profileId);
		// Панели показывают выбор редактора, даже если выбирает шаг пайплайна со своим профилем
		outsideLaunchSelection(() => this._onDidChangeActiveEnvProfile.fire());
	}

	/**
	 * Профили запуска в корне проекта, только с существующими файлами.
	 *
	 * @returns Список профилей (см. {@link projectProfiles})
	 */
	public discoverEnvProfiles(): EnvProfile[] {
		return projectProfiles(this.rootFileNames(), this.activeSettingsSchema(), this.usesVanessaRunner());
	}

	/**
	 * Выбранное окружение запуска проекта.
	 *
	 * @returns Имя окружения или undefined — окружение по умолчанию
	 */
	public getActiveEnvironmentId(): string | undefined {
		const selected = launchSelectionOverride()?.environment;
		if (selected !== undefined) {
			return selected ?? undefined;
		}
		const value = projectMemento().get<unknown>(ACTIVE_ENVIRONMENT_STATE);
		return typeof value === 'string' && value !== '' ? value : undefined;
	}

	/**
	 * Сохраняет выбранное окружение в состоянии текущего проекта (локально, не коммитится).
	 *
	 * @param id - Имя окружения; undefined — по умолчанию, только общие файлы
	 */
	public async setActiveEnvironmentId(id: string | undefined): Promise<void> {
		await projectMemento().update(ACTIVE_ENVIRONMENT_STATE, id);
		outsideLaunchSelection(() => this._onDidChangeActiveEnvironment.fire());
	}

	/**
	 * Окружения в корне проекта: `.env.<id>` и `.env.<id>.local`.
	 *
	 * @returns Окружения по алфавиту
	 */
	public discoverEnvironments(): Environment[] {
		return buildEnvironments(this.rootFileNames());
	}

	/** Имена файлов в корне проекта; без корня или при ошибке чтения — пусто. */
	private rootFileNames(): string[] {
		const root = this.getEffectiveRoot();
		if (!root) {
			return [];
		}
		try {
			return fsSync
				.readdirSync(root, { withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry) => entry.name);
		} catch {
			return [];
		}
	}

	/**
	 * Возвращает временные параметры активного профиля.
	 *
	 * @returns Временные параметры из состояния текущего проекта или undefined
	 */
	public getActiveEnvOverrides(): EnvOverrides | undefined {
		// Временные параметры — к профилю редактора: шаг с явным профилем идёт ровно с ним
		if (launchSelectionOverride()?.profile !== undefined) {
			return undefined;
		}
		const raw = projectMemento().get<EnvOverrides>(ACTIVE_ENV_OVERRIDES_STATE);
		return raw && hasOverrides(raw) ? raw : undefined;
	}

	/**
	 * Сохраняет временные параметры активного профиля в состоянии текущего проекта (локально, не коммитится)
	 *
	 * @param overrides - Временные параметры или undefined для сброса
	 * @returns Промис завершения записи
	 */
	public async setActiveEnvOverrides(overrides: EnvOverrides | undefined): Promise<void> {
		const value = overrides && hasOverrides(overrides) ? overrides : undefined;
		await projectMemento().update(ACTIVE_ENV_OVERRIDES_STATE, value);
		this._onDidChangeEnvOverrides.fire();
	}

	/**
	 * Признак наличия активных временных параметров
	 *
	 * @returns true, если задан хотя бы один временный параметр
	 */
	public hasActiveEnvOverrides(): boolean {
		return hasOverrides(this.getActiveEnvOverrides());
	}

	/**
	 * Имя каталога текущей ветки git для подстановки `${gitBranch}`.
	 *
	 * Читается по `.git/HEAD` на момент вызова: переключение ветки подхватывает
	 * следующая команда, без перезагрузки окна и слежения за HEAD.
	 *
	 * @returns Нормализованное имя ветки или undefined вне репозитория git
	 */
	public getGitBranchDirName(): string | undefined {
		const root = this.getEffectiveRoot();
		return root ? readGitBranchDirName(root) : undefined;
	}

	/**
	 * Имя ветки для подстановки; вне репозитория git — однократное предупреждение.
	 *
	 * Команду отсутствие ветки не роняет: значение остаётся как есть, литеральный
	 * путь виден в журнале и легко диагностируется.
	 *
	 * @returns Имя каталога ветки или undefined вне репозитория git
	 */
	private resolveGitBranchForSubstitution(): string | undefined {
		const branch = this.getGitBranchDirName();
		if (branch === undefined) {
			const root = this.getEffectiveRoot() ?? '';
			if (!this.warnedGitBranchRoots.has(root)) {
				this.warnedGitBranchRoots.add(root);
				const message = `В профиле запуска используется ${GIT_BRANCH_VARIABLE}, но проект не в репозитории git: подстановка пропущена.`;
				log.warn(message);
				void vscode.window.showWarningMessage(message);
			}
		}
		return branch;
	}

	/**
	 * Подставляет `${gitBranch}` в значение опции запуска.
	 *
	 * @param value - Значение опции
	 * @returns Значение с подставленной веткой (или исходное вне репозитория)
	 */
	private substituteLaunchValue(value: string): string {
		if (!containsGitBranchVariable(value)) {
			return value;
		}
		const branch = this.resolveGitBranchForSubstitution();
		return branch === undefined ? value : substituteGitBranch(value, branch);
	}

	/**
	 * Подставляет `${gitBranch}` во все заданные поля перекрытий.
	 *
	 * Ветка читается из `.git/HEAD` один раз на весь набор, а не на каждое поле.
	 *
	 * @param overrides - Перекрытия с возможными переменными
	 * @returns Перекрытия с подставленными значениями
	 */
	private substituteOverrideValues(overrides: EnvOverrides): EnvOverrides {
		const entries = Object.entries(overrides) as [keyof EnvOverrides, string][];
		if (!entries.some(([, value]) => containsGitBranchVariable(value))) {
			return overrides;
		}
		const branch = this.resolveGitBranchForSubstitution();
		if (branch === undefined) {
			return overrides;
		}
		const result: EnvOverrides = {};
		for (const [field, value] of entries) {
			result[field] = substituteGitBranch(value, branch);
		}
		return result;
	}

	/**
	 * Читает перекрытия из файла env.local.json в корне проекта.
	 *
	 * Файл читается на лету при каждом обращении (запуск команды, статус-бар):
	 * правка скриптом или git-хуком подхватывается без перезагрузки окна.
	 * Неподдержанные ключи отмечаются в журнале — один раз на содержимое.
	 *
	 * @returns Перекрытия из файла или undefined, если файла нет или он не JSON
	 */
	public readLocalEnvOverrides(): EnvOverrides | undefined {
		const root = this.getEffectiveRoot();
		if (!root || launchSelectionOverride()?.profile !== undefined) {
			return undefined;
		}
		const localPath = path.join(root, LOCAL_OVERRIDES_FILE);
		let content: string;
		try {
			content = fsSync.readFileSync(localPath, 'utf8');
		} catch {
			return undefined;
		}
		let parsed: unknown;
		try {
			parsed = parseSettingsJson(content);
		} catch {
			const warnKey = `${localPath}::parse`;
			if (!this.warnedLocalOverrideKeys.has(warnKey)) {
				this.warnedLocalOverrideKeys.add(warnKey);
				log.warn(`${LOCAL_OVERRIDES_FILE}: файл не разобран как JSON, перекрытия не применяются`);
			}
			return undefined;
		}
		const { overrides, ignoredKeys } = parseLocalOverrides(parsed);
		if (ignoredKeys.length > 0) {
			const warnKey = `${localPath}::${ignoredKeys.join(',')}`;
			if (!this.warnedLocalOverrideKeys.has(warnKey)) {
				this.warnedLocalOverrideKeys.add(warnKey);
				log.warn(
					`${LOCAL_OVERRIDES_FILE}: ключи не поддержаны и пропущены: ${ignoredKeys.join(', ')}. ` +
					'Флагами передаются --ibconnection, --db-user, --db-pwd, --v8version, --additional.'
				);
			}
		}
		return hasOverrides(overrides) ? overrides : undefined;
	}

	/**
	 * Признак действующих перекрытий из env.local.json
	 *
	 * @returns true, если файл существует и содержит поддержанные значения
	 */
	public hasLocalEnvOverrides(): boolean {
		return this.readLocalEnvOverrides() !== undefined;
	}

	/**
	 * Значения активного профиля, содержащие `${gitBranch}` (без подстановки).
	 *
	 * vanessa-runner сам читает файл настроек и переменных не понимает, поэтому
	 * такие значения расширение материализует флагами поверх профиля. Значения
	 * без переменных флагами не дублируются — каскад настроек vrunner остаётся
	 * за файлом.
	 *
	 * @returns Перекрытия из значений профиля с переменными (может быть пусто)
	 */
	private readProfileVariableOverrides(): EnvOverrides {
		const root = this.getEffectiveRoot();
		if (!root) {
			return {};
		}
		const settings = this.readSettingsLayersSync(root, this.getActiveEnvFile(), this.activeSettingsSchema());
		// секции default (2.x) / vrunner (3.x) разбирает parseLocalOverrides
		const { overrides } = parseLocalOverrides(settings);
		const withVariables: EnvOverrides = {};
		for (const [field, value] of Object.entries(overrides) as [keyof EnvOverrides, string][]) {
			if (containsGitBranchVariable(value)) {
				withVariables[field] = value;
			}
		}
		return withVariables;
	}

	/**
	 * Эффективные перекрытия активного профиля с подстановкой `${gitBranch}`.
	 *
	 * Слои по приоритету (выше — важнее):
	 * 1. временные параметры из интерфейса;
	 * 2. файл env.local.json;
	 * 3. значения активного профиля, содержащие переменные.
	 *
	 * @returns Слитые перекрытия или undefined, если перекрытий нет
	 */
	public getEffectiveEnvOverrides(): EnvOverrides | undefined {
		const merged = mergeEnvOverrides(
			mergeEnvOverrides(this.readProfileVariableOverrides(), this.readLocalEnvOverrides()),
			this.getActiveEnvOverrides()
		);
		return merged ? this.substituteOverrideValues(merged) : undefined;
	}

	/**
	 * Возвращает флаги vrunner для действующих перекрытий: временные параметры,
	 * env.local.json и значения профиля с `${gitBranch}` — уже подставленные.
	 *
	 * @returns Массив аргументов (может быть пустым)
	 */
	public getActiveEnvOverrideArgs(): string[] {
		return buildOverrideArgs(this.getEffectiveEnvOverrides());
	}

	/**
	 * Возвращает имя файла активного профиля (относительно корня проекта)
	 *
	 * Если выбранный профиль не найден среди файлов — возвращается базовый файл
	 * схемы. У проекта OneScript файл один — autumn-properties.json.
	 *
	 * @returns Имя файла профиля (например 'env.json' или 'env.dev.json')
	 */
	public getActiveEnvFile(): string {
		if (!this.usesVanessaRunner()) {
			return BASE_AUTUMN_FILE;
		}
		const schema = this.activeSettingsSchema();
		const activeId = this.getActiveEnvProfileId();
		if (!activeId) {
			return baseSettingsFileName(schema);
		}
		return resolveActiveEnvFileName(activeId, this.discoverEnvProfiles(), schema);
	}

	/**
	 * Возвращает параметр --settings выбранного env-профиля.
	 *
	 * Базовый профиль (env.json / autumn-properties.json) параметр не требует:
	 * vanessa-runner сам читает свой файл настроек из корня проекта. `--settings`
	 * возвращается только для именованного профиля (env.<id>.json /
	 * autumn-properties.<id>.json), и только если файл существует.
	 *
	 * @returns Массив ['--settings', файл] или пустой массив
	 */
	public getActiveSettingsParamIfExists(): string[] {
		const activeId = this.getActiveEnvProfileId();
		const profile = this.discoverEnvProfiles().find((p) => p.id === activeId);
		if (!profile || profile.isBase) {
			return [];
		}
		return ['--settings', profile.fileName];
	}

	/**
	 * Получает параметр --settings для команды vrunner
	 *
	 * Без явного файла используется активный env-профиль: для именованного —
	 * `--settings <файл>`, для базового параметр не нужен (vrunner сам читает
	 * env.json / autumn-properties.json из корня проекта).
	 *
	 * @param settingsFile - Путь к файлу настроек (относительно workspace), опционально
	 * @returns Массив ['--settings', 'путь_к_файлу'] или пустой массив
	 */
	public getSettingsParam(settingsFile?: string): string[] {
		return settingsFile ? ['--settings', settingsFile] : this.getActiveSettingsParamIfExists();
	}

	/**
	 * Получает параметр --ibconnection для команды vrunner
	 * 
	 * Порядок определения значения:
	 * 1. Если передан ibConnection, используется он
	 * 2. Ищет в env.json в секции default['--ibconnection']
	 * 3. Использует значение по умолчанию '/F./build/ib'
	 * 
	 * @param ibConnection - Строка подключения к ИБ. Если указана, используется напрямую
	 * @param settingsFile - Путь к файлу настроек (относительно workspace).
	 *                        По умолчанию — активный env-профиль
	 * @returns Промис, который разрешается массивом параметров ['--ibconnection', 'строка_подключения']
	 */
	public async getIbConnectionParam(ibConnection?: string): Promise<string[]> {
		// Значения из файла настроек в командную строку не дублируются:
		// vanessa-runner сам читает свой файл (env.json / autumn-properties.json)
		// из корня проекта, а CLI-аргумент перекрыл бы его каскад. Флаг
		// добавляется только для явно заданной строки подключения (например,
		// из вызова MCP или временных параметров профиля).
		if (ibConnection) {
			return ['--ibconnection', quoteFileIbConnection(ibConnection)];
		}
		return [];
	}

	/**
	 * Значение опции активного профиля, которое увидит vanessa-runner (см.
	 * {@link profileOptionValue}).
	 *
	 * Для собственных нужд расширения (автономный сервер, подбор платформы) —
	 * в команды vrunner эти значения не пробрасываются.
	 *
	 * @param option - Имя опции без префикса (например 'ibconnection')
	 * @returns Значение опции или undefined
	 */
	private async readActiveProfileSetting(option: string): Promise<string | undefined> {
		return this.readSettingsFileOption(this.getActiveEnvFile(), option);
	}

	/**
	 * Читает значение опции из настроек, которые vanessa-runner видит с этим
	 * файлом, по схеме установленного vrunner.
	 *
	 * @param settingsFile - Файл настроек: абсолютный путь или путь от корня проекта
	 * @param option - Имя опции без префикса (например 'ibconnection')
	 * @returns Значение опции или undefined
	 */
	private async readSettingsFileOption(settingsFile: string, option: string): Promise<string | undefined> {
		if (!this.getEffectiveRoot()) {
			return undefined;
		}
		const { settings, schema } = await this.readSettingsLayers(settingsFile, this.activeSettingsSchema());
		return this.profileOptionValue(settings, schema, option);
	}

	/**
	 * Строка подключения к ИБ активного профиля: перекрытие (временный параметр,
	 * env.local.json) либо значение из файла настроек — с подстановкой
	 * `${gitBranch}`; по умолчанию — файловая ИБ build/ib (как у vanessa-runner).
	 *
	 * @returns Строка подключения (например '/F./build/ib')
	 */
	public async getActiveIbConnectionValue(): Promise<string> {
		return (await this.getConfiguredIbConnection()) ?? DEFAULT_IB_CONNECTION;
	}

	/**
	 * Строка подключения к ИБ, с которой выполнится команда. С явным файлом
	 * настроек вызова значение берётся из этого файла без перекрытий активного
	 * профиля, как в плане команды; без файла это {@link getActiveIbConnectionValue}.
	 *
	 * @param settingsFile - Файл настроек вызова
	 * @returns Строка подключения (например '/F./build/ib')
	 */
	public async getIbConnectionValue(settingsFile?: string): Promise<string> {
		return (await this.getConfiguredIbConnection(settingsFile)) ?? DEFAULT_IB_CONNECTION;
	}

	/**
	 * Строка подключения к ИБ, заданная для команды, без значения по умолчанию:
	 * без неё vanessa-runner собирает и разбирает файлы во временной базе.
	 *
	 * @param settingsFile - Файл настроек вызова
	 * @returns Строка подключения или undefined, если её не задают ни перекрытия, ни файл настроек
	 */
	public async getConfiguredIbConnection(settingsFile?: string): Promise<string | undefined> {
		if (settingsFile) {
			return this.readSettingsFileOption(settingsFile, 'ibconnection');
		}
		return this.getEffectiveEnvOverrides()?.ibConnection || (await this.readActiveProfileSetting('ibconnection'));
	}

	/**
	 * Учётная запись пользователя ИБ, с которой работают команды профиля.
	 *
	 * Для собственных запросов расширения к базе (стандартный интерфейс OData):
	 * секрет берётся из профиля, а не передаётся в вызове. С явным файлом
	 * настроек значения берутся из него, иначе перекрытия активного профиля
	 * (временные параметры, env.local.json) идут поверх его файла.
	 *
	 * @param settingsFile - Файл настроек вызова
	 * @returns Имя и пароль (пустые строки, если не заданы)
	 */
	public async getIbCredentials(settingsFile?: string): Promise<{ user: string; password: string }> {
		if (settingsFile) {
			return {
				user: (await this.readSettingsFileOption(settingsFile, 'db-user')) ?? '',
				password: (await this.readSettingsFileOption(settingsFile, 'db-pwd')) ?? '',
			};
		}
		const overrides = this.getEffectiveEnvOverrides();
		return {
			user: overrides?.dbUser || (await this.readActiveProfileSetting('db-user')) || '',
			password: overrides?.dbPwd || (await this.readActiveProfileSetting('db-pwd')) || '',
		};
	}

	/**
	 * Возвращает версию платформы 1С активного профиля (`--v8version`).
	 *
	 * Единый источник версии платформы для команд расширения: сначала перекрытие
	 * (временный параметр, env.local.json), затем `default["--v8version"]`
	 * активного env-профиля.
	 *
	 * @returns Версия платформы или undefined, если не задана
	 */
	public async getActiveV8Version(): Promise<string | undefined> {
		const override = this.getEffectiveEnvOverrides()?.v8version;
		if (override) {
			return override;
		}
		return this.readActiveProfileSetting('v8version');
	}

	/**
	 * Получает путь к корню workspace
	 *
	 * @returns Путь к workspace или undefined, если workspace не открыт
	 */
	public getWorkspaceRoot(): string | undefined {
		return this.getEffectiveRoot();
	}

	/**
	 * Получает путь к директории расширения
	 * 
	 * Используется для доступа к ресурсам расширения (скрипты, шаблоны, иконки).
	 * 
	 * @returns Путь к расширению или undefined, если расширение не активировано
	 */
	public getExtensionPath(): string | undefined {
		return this.extensionPath;
	}
}


