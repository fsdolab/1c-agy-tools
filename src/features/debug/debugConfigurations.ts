import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { DEBUG_TYPE } from './debugConstants';
import { parseDotEnv } from '../../shared/dotEnv';
import { isEdtProject } from '../../shared/projectLayout';
import { resolveFileIbConnectionString } from '../../shared/ibConnectionPath';
import { logger } from '../../shared/logger';
import { parseIbConnectionArgs } from '../repoSync/repoSyncCore';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import {
	PLATFORM_PATH_SETTING_TITLE,
	resolvePlatformVersion,
	resolvePlatformVersionInRoots,
} from '../../shared/platformBinary';
import { projectPlatformRoots } from '../../shared/platformSettings';
import { CONVENTIONAL_PATHS, projectPaths, type ProjectPaths } from '../../shared/projectPaths';
import { DEFAULT_PATHS, BUILD_SUBDIRS } from '../../shared/pathDefaults';
import { currentRoot, deepestProject, projectOf, runWithProject, sameProjectRoot } from '../../shared/workspaceProjects';
import { readLaunchConfigurations } from '../../shared/launchConfigurations';
import { ensureWorkspaceTrusted } from '../../shared/workspaceTrust';
import { resolveMetadataSolutionRoot } from '../metadata/metadataSolutionRoot';

const log = logger.scope('dap');

const launchConfig: vscode.DebugConfiguration = {
	name: '1C-AGY: Отладка 1С (запуск)',
	type: DEBUG_TYPE,
	request: 'launch',
	rootProject: '${workspaceFolder}',
	debugServerHost: 'localhost',
	debugServerPort: 1550,
	autoAttachTypes: ['ManagedClient', 'Server'],
};

const attachConfig: vscode.DebugConfiguration = {
	name: '1C-AGY: Отладка 1С (подключение)',
	type: DEBUG_TYPE,
	request: 'attach',
	rootProject: '${workspaceFolder}',
	debugServerHost: 'localhost',
	debugServerPort: 1550,
	autoAttachTypes: ['ManagedClient', 'Server'],
};

/** Режим автообновления ИБ разработки (DEV_IB) из EDT перед запуском отладки F5. */
export type DebugPreLaunchUpdateMode = 'off' | 'cfg' | 'ext' | 'both';

const VALID_PRE_LAUNCH_MODES = new Set<string>(['off', 'cfg', 'ext', 'both']);

/**
 * Определяет режим автообновления ИБ перед запуском отладки:
 * - для `attach` всегда `'off'`;
 * - иначе переопределение `config.updateDevIbBeforeLaunch`;
 * - иначе глобальная настройка `1c-agy-tools.debug.updateDevIbBeforeLaunch` (по умолчанию `'both'`).
 */
export function resolveDebugPreLaunchUpdateMode(
	config: vscode.DebugConfiguration,
	settingValue: string | undefined
): DebugPreLaunchUpdateMode {
	if (config.request !== 'launch') {
		return 'off';
	}
	const fromConfig = typeof config.updateDevIbBeforeLaunch === 'string'
		? config.updateDevIbBeforeLaunch.trim().toLowerCase()
		: '';
	if (VALID_PRE_LAUNCH_MODES.has(fromConfig)) {
		return fromConfig as DebugPreLaunchUpdateMode;
	}
	const fromSetting = typeof settingValue === 'string' ? settingValue.trim().toLowerCase() : '';
	if (VALID_PRE_LAUNCH_MODES.has(fromSetting)) {
		return fromSetting as DebugPreLaunchUpdateMode;
	}
	return 'both';
}

/**
 * Пустая конфигурация отладки: VS Code передаёт `{}` в `resolveDebugConfiguration`,
 * когда пользователь выбирает отладчик в `Select debugger` при запуске без `launch.json`.
 */
export function isEmptyDebugConfiguration(config: vscode.DebugConfiguration): boolean {
	const hasType = typeof config.type === 'string' && config.type.trim() !== '';
	const hasRequest = typeof config.request === 'string' && config.request.trim() !== '';
	const hasName = typeof config.name === 'string' && config.name.trim() !== '';
	return !hasType && !hasRequest && !hasName;
}

/**
 * Определяет поля исходного кода (`rootProject`, `extensions`, `externalFilesSrc`,
 * `externalFilesBuilds`) для папки рабочей области с учётом Схемы Б (`cfg/` + `cfe/<slug>/`).
 */
export async function resolveDebugSourceFieldsForFolder(
	folderRoot: string | undefined,
	projectRoot: string | undefined,
	outPath: string
): Promise<{ fields: Record<string, unknown>; hasConfiguration: boolean }> {
	let baseRoot = projectRoot;
	let paths: ProjectPaths | undefined;

	if (projectRoot !== undefined) {
		let solutionRoot = projectRoot;
		try {
			solutionRoot = await resolveMetadataSolutionRoot(projectRoot);
		} catch (error) {
			log.warn(
				`не удалось определить корень решения для ${projectRoot}: ${error instanceof Error ? error.message : String(error)}`
			);
		}
		baseRoot = solutionRoot;
		paths = await projectPaths(solutionRoot);

		if (
			paths.configuration === undefined &&
			folderRoot !== undefined &&
			!sameProjectRoot(folderRoot, solutionRoot)
		) {
			const folderPaths = await projectPaths(folderRoot);
			if (folderPaths.configuration !== undefined || folderPaths.extensions.length > 0) {
				baseRoot = folderRoot;
				paths = folderPaths;
			}
		}
	}

	const asTemplate = (relative: string): string => {
		if (baseRoot === undefined) {
			return templatePath(relative === '.' ? '' : relative);
		}
		const absolute = path.resolve(baseRoot, relative);
		if (folderRoot === undefined) {
			return absolute.replace(/\\/g, '/');
		}
		const fromFolder = path.relative(folderRoot, absolute);
		return fromFolder.startsWith('..') || path.isAbsolute(fromFolder)
			? absolute.replace(/\\/g, '/')
			: templatePath(fromFolder);
	};

	return {
		fields: debugSourceFields(paths, outPath, asTemplate),
		hasConfiguration: paths?.configuration?.dir !== undefined,
	};
}

/** Платформа, которую получает адаптер отладки. */
export interface DebugPlatform {
	/** Каталог с каталогами версий. */
	readonly platformPath?: string;
	/** Имя каталога версии. */
	readonly platformVersion?: string;
}

/**
 * Каталог с версиями и версия платформы для адаптера отладки.
 *
 * `platformPath` из конфигурации запуска главнее каталогов, найденных расширением.
 *
 * @param config - Конфигурация отладки
 * @param requestedVersion - Версия из конфигурации или профиля, возможно префиксом
 * @param roots - Каталоги установки платформы проекта
 */
export function resolveDebugPlatform(
	config: vscode.DebugConfiguration,
	requestedVersion: string | undefined,
	roots: readonly string[]
): DebugPlatform {
	if (typeof config.platformPath === 'string' && config.platformPath.trim() !== '') {
		return {
			platformPath: config.platformPath,
			platformVersion: resolvePlatformVersion(config.platformPath, requestedVersion) ?? requestedVersion,
		};
	}
	const found = resolvePlatformVersionInRoots(roots, requestedVersion);
	return found ? { platformPath: found.root, platformVersion: found.version } : { platformVersion: requestedVersion };
}

/** Путь от корня рабочей области в записи конфигурации запуска. */
function templatePath(relative: string): string {
	const normalized = relative.replace(/\\/g, '/').replace(/^\.?\//, '');
	return normalized.length > 0 ? `\${workspaceFolder}/${normalized}` : '${workspaceFolder}';
}

/**
 * Каталоги исходного кода проекта для адаптера отладки: конфигурация, расширения,
 * внешние обработки и отчёты вместе с их сборками.
 *
 * @param paths - Раскладка проекта
 * @param outPath - Каталог сборки проекта
 * @param asPath - Запись каталога проекта в конфигурации отладки
 */
export function debugSourceFields(
	paths: ProjectPaths | undefined,
	outPath: string,
	asPath: (relative: string) => string
): Record<string, unknown> {
	const fields: Record<string, unknown> = { rootProject: asPath(paths?.configuration?.dir ?? '.') };

	// Расширения решения и тестовые: тесты YAxUnit живут отдельно от поставки,
	// но отлаживать их нужно так же
	const extensions = paths ? [...paths.extensions, ...paths.testExtensions].map((extension) => asPath(extension.dir)) : [];
	if (extensions.length > 0) {
		fields.extensions = extensions;
	}

	// Внешние обработки и отчёты: каталоги выгрузки конфигуратора всегда в шаблоне,
	// несуществующие адаптер пропускает; проекты EDT лежат отдельно, поэтому идут
	// каждый своим каталогом
	const container = (value: string | undefined, fallback: string) =>
		asPath(value === undefined || value === '.' ? fallback : value);
	const externalSources = [
		container(paths?.processorsContainer, CONVENTIONAL_PATHS.epf),
		container(paths?.reportsContainer, CONVENTIONAL_PATHS.erf),
		...(paths ? [...paths.processors, ...paths.reports, ...paths.testProcessors] : [])
			.filter((external) => external.format === 'edt')
			.map((external) => asPath(external.dir)),
	];
	fields.externalFilesSrc = [...new Set(externalSources)];

	// Собранные .epf/.erf: сервер отладки адресует внешние модули по URL файла
	const out = outPath.replace(/\\/g, '/').replace(/^\.?\//, '');
	// Тестовые обработки собираются в свой каталог: без него их точки останова не привязать
	fields.externalFilesBuilds = [
		asPath(`${out}/${BUILD_SUBDIRS.epf}`),
		asPath(`${out}/${BUILD_SUBDIRS.erf}`),
		asPath(`${out}/${BUILD_SUBDIRS.testsEpf}`),
	];
	return fields;
}

/** Лежит ли в каталоге исходный код конфигурации: выгрузка конфигуратора или проект EDT. */
function hasConfigurationSources(directory: string): boolean {
	return directory !== '' && (fs.existsSync(path.join(directory, 'Configuration.xml')) || isEdtProject(directory));
}

/** Откуда берётся проект отладки. */
export interface DebugProjectLookup {
	/** Текущий проект. */
	current: string | undefined;
	/** Самый глубокий проект, содержащий путь. */
	projectOf: (target: string) => string | undefined;
}

/**
 * Проект, профиль которого читает отладка.
 *
 * Без папки - текущий проект. С папкой: проект каталога `rootProject`; текущий
 * проект, если он в этой папке; проект папки; иначе текущий.
 *
 * @param folderRoot - Корень папки рабочей области конфигурации отладки
 * @param rootProject - Абсолютный каталог `rootProject` конфигурации, если известен
 * @param lookup - Текущий проект и поиск проекта по пути
 */
export function debugProjectRoot(
	folderRoot: string | undefined,
	rootProject: string | undefined,
	lookup: DebugProjectLookup
): string | undefined {
	if (folderRoot === undefined) {
		return lookup.current;
	}
	const byRootProject = rootProject === undefined ? undefined : lookup.projectOf(rootProject);
	if (byRootProject !== undefined) {
		return byRootProject;
	}
	if (lookup.current !== undefined && deepestProject([{ root: folderRoot }], lookup.current) !== undefined) {
		return lookup.current;
	}
	return lookup.projectOf(folderRoot) ?? lookup.current;
}

/**
 * Абсолютный каталог `rootProject` до подстановки переменных VS Code.
 *
 * @param config - Конфигурация отладки
 * @param folderRoot - Корень папки рабочей области
 * @returns Каталог или undefined, когда в значении остались другие переменные
 */
export function debugRootProjectDir(config: vscode.DebugConfiguration, folderRoot: string | undefined): string | undefined {
	if (typeof config.rootProject !== 'string' || config.rootProject.trim() === '') {
		return undefined;
	}
	const value = folderRoot === undefined
		? config.rootProject
		: config.rootProject.replaceAll('${workspaceFolder}', folderRoot);
	if (value.includes('${')) {
		return undefined;
	}
	if (path.isAbsolute(value)) {
		return path.resolve(value);
	}
	return folderRoot === undefined ? undefined : path.resolve(folderRoot, value);
}

/**
 * Проект конфигурации отладки.
 *
 * @param folder - Папка рабочей области конфигурации
 * @param config - Конфигурация отладки
 */
export function debugConfigurationRoot(
	folder: vscode.WorkspaceFolder | undefined,
	config: vscode.DebugConfiguration
): string | undefined {
	const folderRoot = folder?.uri.fsPath;
	return debugProjectRoot(folderRoot, debugRootProjectDir(config, folderRoot), { current: currentRoot(), projectOf });
}

/**
 * Читает `.env` в корне проекта для отладки 1С.
 */
function readProjectDotEnv(workspaceRoot: string): Map<string, string> {
	const envPath = path.join(workspaceRoot, '.env');
	try {
		if (!fs.existsSync(envPath)) {
			return new Map();
		}
		return parseDotEnv(fs.readFileSync(envPath, 'utf8'), (name) => process.env[name]);
	} catch {
		return new Map();
	}
}

/**
 * Приводит строку подключения к формату `/F ...` или `/S ...` для адаптера отладки.
 */
export function normalizeDebugConnectionString(raw: string): string | undefined {
	const trimmed = raw.trim();
	if (!trimmed) {
		return undefined;
	}
	if (trimmed.startsWith('/F') || trimmed.startsWith('/S')) {
		return trimmed;
	}
	const parsed = parseIbConnectionArgs(trimmed);
	if (parsed.length === 2 && (parsed[0] === '/S' || parsed[0] === '/F')) {
		return `${parsed[0]} ${parsed[1]}`;
	}
	return undefined;
}

/**
 * Извлекает корень платформ и версию из `ONEC_BIN_PATH` (например, `C:\Program Files\1cv8\8.3.27.2214\bin`).
 */
function platformFromBinPath(binPathRaw: string | undefined): DebugPlatform | undefined {
	if (!binPathRaw || !binPathRaw.trim()) {
		return undefined;
	}
	let dir = binPathRaw.trim().replace(/[\\/]+$/, '');
	if (/1cv8(\.exe)?$/i.test(dir)) {
		dir = path.dirname(dir);
	}
	if (path.basename(dir).toLowerCase() === 'bin') {
		dir = path.dirname(dir);
	}
	const version = path.basename(dir);
	const root = path.dirname(dir);
	if (!/^\d+\.\d+\.\d+\.\d+$/.test(version) || !fs.existsSync(dir)) {
		return undefined;
	}
	return { platformPath: root, platformVersion: version };
}

export class OnecDebugConfigurationProvoider implements vscode.DebugConfigurationProvider {
	constructor(private readonly runtime: ProjectRuntimeContext) {}

	async provideDebugConfigurations(
		folder: vscode.WorkspaceFolder | undefined,
		_token?: vscode.CancellationToken
	): Promise<vscode.DebugConfiguration[]> {
		const folderRoot = folder?.uri.fsPath;
		const root = debugProjectRoot(folderRoot, undefined, { current: currentRoot(), projectOf });
		return runWithProject(root, () => this.buildConfigurations(folderRoot, root));
	}

	/**
	 * Шаблон конфигурации отладки проекта: пути проекта записываются от папки рабочей области.
	 *
	 * @param folderRoot - Корень папки рабочей области
	 * @param root - Корень проекта
	 */
	private async buildConfigurations(
		folderRoot: string | undefined,
		root: string | undefined
	): Promise<vscode.DebugConfiguration[]> {
		let outPath: string = DEFAULT_PATHS.out;
		try {
			if (typeof this.runtime.getOutPath === 'function') {
				const candidate = this.runtime.getOutPath();
				if (typeof candidate === 'string' && candidate.trim() !== '') {
					outPath = candidate;
				}
			}
		} catch {
			outPath = DEFAULT_PATHS.out;
		}

		try {
			const { fields, hasConfiguration } = await resolveDebugSourceFieldsForFolder(folderRoot, root, outPath);
			if (root && !hasConfiguration) {
				void vscode.window.showWarningMessage(
					'Исходный код конфигурации в рабочей области не найден: укажите в конфигурации запуска каталог rootProject.'
				);
			}
			return [
				{ ...launchConfig, ...fields },
				{ ...attachConfig, ...fields },
			];
		} catch (error) {
			log.warn(`не удалось построить шаблон launch.json: ${error instanceof Error ? error.message : String(error)}`);
			return [{ ...launchConfig }, { ...attachConfig }];
		}
	}

	async resolveDebugConfiguration(
		folder: vscode.WorkspaceFolder | undefined,
		config: vscode.DebugConfiguration,
		_token?: vscode.CancellationToken
	): Promise<vscode.DebugConfiguration | undefined> {
		const emptyConfig = isEmptyDebugConfiguration(config);
		if (!emptyConfig && config.type !== DEBUG_TYPE) {
			return config;
		}

		// Конфигурация отладки приходит из launch.json проекта и запускает платформу
		if (!ensureWorkspaceTrusted('отладка 1С')) {
			return undefined;
		}

		let effectiveConfig = config;
		if (emptyConfig) {
			const generated = await this.provideDebugConfigurations(folder, _token);
			const initial = generated[0] ?? { ...launchConfig };
			effectiveConfig = {
				...launchConfig,
				...initial,
				type: DEBUG_TYPE,
				request: 'launch',
				name: typeof initial.name === 'string' && initial.name.trim() !== '' ? initial.name : launchConfig.name,
			};
		}

		const workspaceRoot = debugConfigurationRoot(folder, effectiveConfig);
		if (!workspaceRoot) {
			void vscode.window.showErrorMessage(
				'Укажите строку подключения к ИБ (формат /F или /S) в launch.json, .env или .agt/infobase-links.json. Открытая папка не определена.'
			);
			return undefined;
		}

		return runWithProject(workspaceRoot, () => this.resolveInProject(workspaceRoot, effectiveConfig));
	}

	/**
	 * Дополняет конфигурацию отладки строкой подключения, учётными данными и
	 * версией платформы из `launch.json`, `.env` проекта или привязанной ИБ.
	 *
	 * @param workspaceRoot - Корень проекта
	 * @param config - Конфигурация отладки
	 */
	private async resolveInProject(
		workspaceRoot: string,
		config: vscode.DebugConfiguration
	): Promise<vscode.DebugConfiguration | undefined> {
		const dotEnv = readProjectDotEnv(workspaceRoot);
		const configConn = typeof config.connectionString === 'string' ? config.connectionString.trim() : '';
		const envConn =
			dotEnv.get('DEV_IB_CONNECTION')
			?? dotEnv.get('IB_CONNECTION')
			?? dotEnv.get('ONEC_IB_CONNECTION')
			?? '';

		let rawConnectionString = configConn || envConn;
		if (!rawConnectionString) {
			if (!this.runtime.ensureLaunchReady()) {
				return undefined;
			}
			rawConnectionString = (await this.runtime.getIbConnectionValue(workspaceRoot)) ?? '';
		}

		if (!rawConnectionString) {
			void vscode.window.showErrorMessage(
				'Укажите connectionString в launch.json, DEV_IB_CONNECTION / IB_CONNECTION в .env или привяжите ИБ в .agt/infobase-links.json.'
			);
			return undefined;
		}

		const normalizedConn = normalizeDebugConnectionString(rawConnectionString);
		if (!normalizedConn) {
			void vscode.window.showErrorMessage(
				`Строка подключения к ИБ должна начинаться с /F, /S или иметь формат Srvr="...";Ref="...";. Получено: ${rawConnectionString.slice(0, 30)}…`
			);
			return undefined;
		}

		const resolvedConnectionString = resolveFileIbConnectionString(normalizedConn, workspaceRoot);

		// При уровне логирования Debug (или подробнее) включаем диагностику адаптера
		// (нейтральный флаг trace в конфигурации запуска).
		const trace = logger.isDebugEnabled();

		// Учётные данные автовхода: из launch.json, .env или привязанной ИБ.
		const fallbackCreds = (configConn || envConn)
			? undefined
			: await this.runtime.getIbCredentials?.(workspaceRoot);
		const user = (config.user as string | undefined)
			?? dotEnv.get('DEV_IB_USER')
			?? dotEnv.get('IB_USER')
			?? fallbackCreds?.user
			?? '';
		const password = (config.password as string | undefined)
			?? dotEnv.get('DEV_IB_PASSWORD')
			?? dotEnv.get('IB_PASSWORD')
			?? fallbackCreds?.password
			?? '';

		const envPlatform = !config.platformPath ? platformFromBinPath(dotEnv.get('ONEC_BIN_PATH')) : undefined;
		const requestedVersion = (config.platformVersion as string | undefined)
			?? dotEnv.get('ONEC_VERSION')
			?? dotEnv.get('V8_VERSION')
			?? (await this.runtime.getActiveV8Version());
		const platform = envPlatform
			?? resolveDebugPlatform(config, requestedVersion, projectPlatformRoots(workspaceRoot));
		if (platform.platformPath === undefined && config.request === 'launch') {
			const version = requestedVersion ? ` версии ${requestedVersion}` : '';
			void vscode.window.showErrorMessage(
				`Платформа 1С${version} не найдена. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
			);
			return undefined;
		}

		const debugServerUser = (config.debugServerUser as string | undefined)
			?? dotEnv.get('DEBUG_SERVER_USER');
		const debugServerPassword = (config.debugServerPassword as string | undefined)
			?? dotEnv.get('DEBUG_SERVER_PASSWORD');
		const mergeClientServerCallStack = typeof config.mergeClientServerCallStack === 'boolean'
			? config.mergeClientServerCallStack
			: vscode.workspace.getConfiguration('1c-agy-tools', vscode.Uri.file(workspaceRoot))
				.get<boolean>('debug.mergeClientServerCallStack', true);

		return {
			...config,
			connectionString: resolvedConnectionString,
			trace,
			user,
			password,
			mergeClientServerCallStack,
			...(debugServerUser ? { debugServerUser } : {}),
			...(debugServerPassword ? { debugServerPassword } : {}),
			...(platform.platformPath ? { platformPath: platform.platformPath } : {}),
			...(platform.platformVersion ? { platformVersion: platform.platformVersion } : {}),
		};
	}

	async resolveDebugConfigurationWithSubstitutedVariables(
		_folder: vscode.WorkspaceFolder | undefined,
		config: vscode.DebugConfiguration
	): Promise<vscode.DebugConfiguration | undefined> {
		if (config.type !== DEBUG_TYPE) {
			return config;
		}
		// Без исходного кода конфигурации адаптер не сопоставит точки останова с модулями
		const rootProject = typeof config.rootProject === 'string' ? config.rootProject : '';
		if (!hasConfigurationSources(rootProject)) {
			void vscode.window.showErrorMessage(
				`Исходный код конфигурации не найден в каталоге rootProject: ${rootProject || 'каталог не задан'}. Укажите выгрузку конфигуратора или проект 1С:EDT.`
			);
			return undefined;
		}
		const settingPreUpdate = vscode.workspace
			.getConfiguration('1c-agy-tools', _folder?.uri)
			.get<string>('debug.updateDevIbBeforeLaunch', 'both');
		const preUpdate = resolveDebugPreLaunchUpdateMode(config, settingPreUpdate);
		if (preUpdate !== 'off' && isEdtProject(rootProject)) {
			const wsRoot = _folder?.uri.fsPath ?? currentRoot();
			let hasDevIbEnv = false;
			if (wsRoot) {
				const envFile = path.join(wsRoot, '.env');
				if (fs.existsSync(envFile)) {
					try {
						const envMap = parseDotEnv(fs.readFileSync(envFile, 'utf8'), (n) => process.env[n]);
						const conn =
							envMap.get('DEV_IB_CONNECTION')
							?? envMap.get('IB_CONNECTION')
							?? envMap.get('ONEC_IB_CONNECTION')
							?? '';
						hasDevIbEnv = conn.trim().length > 0;
					} catch {
						hasDevIbEnv = false;
					}
				}
			}
			if (hasDevIbEnv) {
				const updated = await vscode.commands.executeCommand<boolean>(
					'1c-agy-tools.repoSync.updateDevIbFromEdt',
					preUpdate,
					{ silentWhenUnchanged: true }
				);
				if (updated === false) {
					return undefined;
				}
			} else {
				log.debug('автообновление ИБ перед отладкой пропущено: в .env не задан DEV_IB_CONNECTION');
			}
		}
		return config;
	}
}

export function getOnecConfigurations(folder?: vscode.WorkspaceFolder): vscode.DebugConfiguration[] {
	const inspected = vscode.workspace.getConfiguration('launch', folder?.uri)
		.inspect<vscode.DebugConfiguration[]>('configurations');
	return readLaunchConfigurations(inspected).filter((configuration) => configuration.type === DEBUG_TYPE);
}

export function watchTargetTypesChanged(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (
				vscode.debug.activeDebugSession !== undefined &&
				event.affectsConfiguration('launch.configurations')
			) {
				const onecConfigs = getOnecConfigurations(vscode.debug.activeDebugSession.workspaceFolder);
				const debugSessionConfig = vscode.debug.activeDebugSession.configuration;
				const sessionConfigs = onecConfigs.filter((c) => c.name === debugSessionConfig.name);
				if (sessionConfigs.length === 1) {
					const newTargets: string[] = sessionConfigs[0].autoAttachTypes ?? [];
					void vscode.debug.activeDebugSession.customRequest('SetAutoAttachTargetTypesRequest', {
						types: newTargets,
					});
				}
			}
		})
	);
}
