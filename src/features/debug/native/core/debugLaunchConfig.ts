/**
 * Поставщик и резолвер конфигураций отладки 1С (`launch.json` / автозапуск без `launch.json`,
 * `.env`, `.agt/infobase-links.json`, Схема Б `cfg/` + `cfe/<slug>/`).
 *
 * @module debug/native/core/debugLaunchConfig
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ProjectRuntimeContext } from '../../../../shared/projectRuntimeContext';
import { BUILD_SUBDIRS, DEFAULT_PATHS, resolveFileIbConnectionString } from '../../../../shared/runtime/conventions';
import { parseDotEnv, readLaunchConfigurations } from '../../../../shared/runtime/envConfigStore';
import { projectPlatformRoots } from '../../../../shared/runtime/platformConfig';
import {
	PLATFORM_PATH_SETTING_TITLE,
	resolvePlatformVersion,
	resolvePlatformVersionInRoots,
} from '../../../../shared/runtime/platformLocator';
import { logger } from '../../../../shared/runtime/structuredLogger';
import { currentRoot, projectOf, runWithProject } from '../../../../shared/workspace/activeProjectState';
import { CONVENTIONAL_PATHS, isEdtProject, projectPaths, type ProjectPaths } from '../../../../shared/workspace/layoutScanner';
import { ensureWorkspaceTrusted } from '../../../../shared/workspace/projectContextAdapter';
import { deepestProject, sameProjectRoot } from '../../../../shared/workspace/projectDiscovery';
import { resolveMetadataSolutionRoot } from '../../../metadata/metadataSolutionRoot';
import { parseIbConnectionArgs } from '../../../repoSync/repoSyncCore';
import { DEBUG_TYPE } from '../../debugConstants';

const dapLog = logger.scope('dap');

const BASE_LAUNCH_CONFIG: vscode.DebugConfiguration = {
	name: '1C-AGY: Отладка 1С (запуск)',
	type: DEBUG_TYPE,
	request: 'launch',
	rootProject: '${workspaceFolder}',
	debugServerHost: 'localhost',
	debugServerPort: 1550,
	autoAttachTypes: ['ManagedClient', 'Server'],
};

const BASE_ATTACH_CONFIG: vscode.DebugConfiguration = {
	name: '1C-AGY: Отладка 1С (подключение)',
	type: DEBUG_TYPE,
	request: 'attach',
	rootProject: '${workspaceFolder}',
	debugServerHost: 'localhost',
	debugServerPort: 1550,
	autoAttachTypes: ['ManagedClient', 'Server'],
};

/** Режим автообновления ИБ разработки (`DEV_IB`) из EDT перед запуском отладки F5. */
export type DebugPreLaunchUpdateMode = 'off' | 'cfg' | 'ext' | 'both';

const ALLOWED_PRE_LAUNCH_MODES = new Set<string>(['off', 'cfg', 'ext', 'both']);
const PLATFORM_VER_RX = /^\d+\.\d+\.\d+\.\d+$/;

/** Выбранный каталог платформ и версия для адаптера отладки. */
export interface DebugPlatform {
	readonly platformPath?: string;
	readonly platformVersion?: string;
}

/** Интерфейс разрешения корня проекта для изолированных unit-тестов. */
export interface DebugProjectLookup {
	current: string | undefined;
	projectOf: (target: string) => string | undefined;
}

async function fileOrDirExists(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

async function containsConfigSources(dir: string): Promise<boolean> {
	if (!dir) {
		return false;
	}
	if (await fileOrDirExists(path.join(dir, 'Configuration.xml'))) {
		return true;
	}
	return isEdtProject(dir);
}

async function loadDotEnvMap(workspaceRoot: string): Promise<Map<string, string>> {
	try {
		const text = await fs.readFile(path.join(workspaceRoot, '.env'), 'utf8');
		return parseDotEnv(text, (name) => process.env[name]);
	} catch {
		return new Map();
	}
}

async function inferPlatformFromBinaryPath(binPathRaw: string | undefined): Promise<DebugPlatform | undefined> {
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
	if (!PLATFORM_VER_RX.test(version) || !(await fileOrDirExists(dir))) {
		return undefined;
	}
	return { platformPath: root, platformVersion: version };
}

function asWorkspaceFolderExpr(relative: string): string {
	const clean = relative.replace(/\\/g, '/').replace(/^\.?\//, '');
	return clean.length > 0 ? `\${workspaceFolder}/${clean}` : '${workspaceFolder}';
}

/**
 * Определяет режим обновления ИБ перед запуском отладки:
 * для `attach` всегда `'off'`, иначе `config.updateDevIbBeforeLaunch` или настройка.
 */
export function resolveDebugPreLaunchUpdateMode(
	config: vscode.DebugConfiguration,
	settingValue: string | undefined
): DebugPreLaunchUpdateMode {
	if (config.request !== 'launch') {
		return 'off';
	}
	const fromCfg =
		typeof config.updateDevIbBeforeLaunch === 'string'
			? config.updateDevIbBeforeLaunch.trim().toLowerCase()
			: '';
	if (ALLOWED_PRE_LAUNCH_MODES.has(fromCfg)) {
		return fromCfg as DebugPreLaunchUpdateMode;
	}
	const fromSetting = typeof settingValue === 'string' ? settingValue.trim().toLowerCase() : '';
	if (ALLOWED_PRE_LAUNCH_MODES.has(fromSetting)) {
		return fromSetting as DebugPreLaunchUpdateMode;
	}
	return 'both';
}

/**
 * Проверяет, передал ли VS Code пустую конфигурацию `{}` при запуске без `launch.json`.
 */
export function isEmptyDebugConfiguration(config: vscode.DebugConfiguration): boolean {
	const hasType = typeof config.type === 'string' && config.type.trim() !== '';
	const hasReq = typeof config.request === 'string' && config.request.trim() !== '';
	const hasName = typeof config.name === 'string' && config.name.trim() !== '';
	return !hasType && !hasReq && !hasName;
}

/**
 * Вычисляет поля путей исходников (`rootProject`, `extensions`, `externalFilesSrc`, `externalFilesBuilds`)
 * с поддержкой Схемы Б (`cfg/` + `cfe/<slug>/`).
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
			dapLog.warn(
				`не удалось определить корень решения для ${projectRoot}: ${
					error instanceof Error ? error.message : String(error)
				}`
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

	const formatPath = (relative: string): string => {
		if (baseRoot === undefined) {
			return asWorkspaceFolderExpr(relative === '.' ? '' : relative);
		}
		const abs = path.resolve(baseRoot, relative);
		if (folderRoot === undefined) {
			return abs.replace(/\\/g, '/');
		}
		const rel = path.relative(folderRoot, abs);
		return rel.startsWith('..') || path.isAbsolute(rel)
			? abs.replace(/\\/g, '/')
			: asWorkspaceFolderExpr(rel);
	};

	return {
		fields: debugSourceFields(paths, outPath, formatPath),
		hasConfiguration: paths?.configuration?.dir !== undefined,
	};
}

/**
 * Выбирает каталог платформ и версию для адаптера отладки.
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
	const hit = resolvePlatformVersionInRoots(roots, requestedVersion);
	return hit ? { platformPath: hit.root, platformVersion: hit.version } : { platformVersion: requestedVersion };
}

/**
 * Формирует поля каталогов исходников и сборок (`rootProject`, `extensions`,
 * `externalFilesSrc`, `externalFilesBuilds`) из раскладки проекта.
 */
export function debugSourceFields(
	paths: ProjectPaths | undefined,
	outPath: string,
	asPath: (relative: string) => string
): Record<string, unknown> {
	const fields: Record<string, unknown> = {
		rootProject: asPath(paths?.configuration?.dir ?? '.'),
	};

	const extDirs = paths
		? [...paths.extensions, ...paths.testExtensions].map((ext) => asPath(ext.dir))
		: [];
	if (extDirs.length > 0) {
		fields.extensions = extDirs;
	}

	const resolveContainer = (value: string | undefined, fallback: string): string =>
		asPath(value === undefined || value === '.' ? fallback : value);

	const externalSources = [
		resolveContainer(paths?.processorsContainer, CONVENTIONAL_PATHS.epf),
		resolveContainer(paths?.reportsContainer, CONVENTIONAL_PATHS.erf),
		...(paths ? [...paths.processors, ...paths.reports, ...paths.testProcessors] : [])
			.filter((item) => item.format === 'edt')
			.map((item) => asPath(item.dir)),
	];
	fields.externalFilesSrc = [...new Set(externalSources)];

	const normalizedOut = outPath.replace(/\\/g, '/').replace(/^\.?\//, '');
	fields.externalFilesBuilds = [
		asPath(`${normalizedOut}/${BUILD_SUBDIRS.epf}`),
		asPath(`${normalizedOut}/${BUILD_SUBDIRS.erf}`),
		asPath(`${normalizedOut}/${BUILD_SUBDIRS.testsEpf}`),
	];

	return fields;
}

/**
 * Определяет корень проекта отладки по папке рабочей области и полю `rootProject`.
 */
export function debugProjectRoot(
	folderRoot: string | undefined,
	rootProject: string | undefined,
	lookup: DebugProjectLookup
): string | undefined {
	if (folderRoot === undefined) {
		return lookup.current;
	}
	const fromRootProject = rootProject === undefined ? undefined : lookup.projectOf(rootProject);
	if (fromRootProject !== undefined) {
		return fromRootProject;
	}
	if (lookup.current !== undefined && deepestProject([{ root: folderRoot }], lookup.current) !== undefined) {
		return lookup.current;
	}
	return lookup.projectOf(folderRoot) ?? lookup.current;
}

/**
 * Вычисляет абсолютный путь `rootProject` с подстановкой `${workspaceFolder}`.
 */
export function debugRootProjectDir(
	config: vscode.DebugConfiguration,
	folderRoot: string | undefined
): string | undefined {
	if (typeof config.rootProject !== 'string' || config.rootProject.trim() === '') {
		return undefined;
	}
	const expanded =
		folderRoot === undefined
			? config.rootProject
			: config.rootProject.replaceAll('${workspaceFolder}', folderRoot);
	if (expanded.includes('${')) {
		return undefined;
	}
	if (path.isAbsolute(expanded)) {
		return path.resolve(expanded);
	}
	return folderRoot === undefined ? undefined : path.resolve(folderRoot, expanded);
}

/** Возвращает корень проекта для папки и конфигурации отладки. */
export function debugConfigurationRoot(
	folder: vscode.WorkspaceFolder | undefined,
	config: vscode.DebugConfiguration
): string | undefined {
	const folderRoot = folder?.uri.fsPath;
	return debugProjectRoot(folderRoot, debugRootProjectDir(config, folderRoot), {
		current: currentRoot(),
		projectOf,
	});
}

/** Нормализует строку подключения к виду `/F ...` или `/S ...`. */
export function normalizeDebugConnectionString(raw: string): string | undefined {
	const trimmed = raw.trim();
	if (!trimmed) {
		return undefined;
	}
	if (trimmed.startsWith('/F') || trimmed.startsWith('/S')) {
		return trimmed;
	}
	const args = parseIbConnectionArgs(trimmed);
	if (args.length === 2 && (args[0] === '/S' || args[0] === '/F')) {
		return `${args[0]} ${args[1]}`;
	}
	return undefined;
}

export class OnecDebugConfigurationProvoider implements vscode.DebugConfigurationProvider {
	constructor(private readonly runtime: ProjectRuntimeContext) {}

	async provideDebugConfigurations(
		folder: vscode.WorkspaceFolder | undefined,
		_token?: vscode.CancellationToken
	): Promise<vscode.DebugConfiguration[]> {
		const folderRoot = folder?.uri.fsPath;
		const root = debugProjectRoot(folderRoot, undefined, { current: currentRoot(), projectOf });
		return runWithProject(root, () => this.buildTemplates(folderRoot, root));
	}

	private async buildTemplates(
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
				{ ...BASE_LAUNCH_CONFIG, ...fields },
				{ ...BASE_ATTACH_CONFIG, ...fields },
			];
		} catch (error) {
			dapLog.warn(
				`не удалось построить шаблон launch.json: ${error instanceof Error ? error.message : String(error)}`
			);
			return [{ ...BASE_LAUNCH_CONFIG }, { ...BASE_ATTACH_CONFIG }];
		}
	}

	async resolveDebugConfiguration(
		folder: vscode.WorkspaceFolder | undefined,
		config: vscode.DebugConfiguration,
		token?: vscode.CancellationToken
	): Promise<vscode.DebugConfiguration | undefined> {
		const isEmpty = isEmptyDebugConfiguration(config);
		if (!isEmpty && config.type !== DEBUG_TYPE) {
			return config;
		}

		if (!ensureWorkspaceTrusted('отладка 1С')) {
			return undefined;
		}

		let resolvedConfig = config;
		if (isEmpty) {
			const templates = await this.provideDebugConfigurations(folder, token);
			const first = templates[0] ?? { ...BASE_LAUNCH_CONFIG };
			resolvedConfig = {
				...BASE_LAUNCH_CONFIG,
				...first,
				type: DEBUG_TYPE,
				request: 'launch',
				name:
					typeof first.name === 'string' && first.name.trim() !== ''
						? first.name
						: BASE_LAUNCH_CONFIG.name,
			};
		}

		const workspaceRoot = debugConfigurationRoot(folder, resolvedConfig);
		if (!workspaceRoot) {
			void vscode.window.showErrorMessage(
				'Укажите строку подключения к ИБ (формат /F или /S) в launch.json, .env или .agt/infobase-links.json. Открытая папка не определена.'
			);
			return undefined;
		}

		return runWithProject(workspaceRoot, () => this.resolveProjectDebugConfig(workspaceRoot, resolvedConfig));
	}

	private async resolveProjectDebugConfig(
		workspaceRoot: string,
		config: vscode.DebugConfiguration
	): Promise<vscode.DebugConfiguration | undefined> {
		const dotEnv = await loadDotEnvMap(workspaceRoot);
		const configConn = typeof config.connectionString === 'string' ? config.connectionString.trim() : '';
		const envConn =
			dotEnv.get('DEV_IB_CONNECTION') ??
			dotEnv.get('IB_CONNECTION') ??
			dotEnv.get('ONEC_IB_CONNECTION') ??
			'';

		let rawConn = configConn || envConn;
		if (!rawConn) {
			if (!this.runtime.ensureLaunchReady()) {
				return undefined;
			}
			rawConn = (await this.runtime.getIbConnectionValue(workspaceRoot)) ?? '';
		}

		if (!rawConn) {
			void vscode.window.showErrorMessage(
				'Укажите connectionString в launch.json, DEV_IB_CONNECTION / IB_CONNECTION в .env или привяжите ИБ в .agt/infobase-links.json.'
			);
			return undefined;
		}

		const normalizedConn = normalizeDebugConnectionString(rawConn);
		if (!normalizedConn) {
			void vscode.window.showErrorMessage(
				`Строка подключения к ИБ должна начинаться с /F, /S или иметь формат Srvr="...";Ref="...";. Получено: ${rawConn.slice(0, 30)}…`
			);
			return undefined;
		}

		const connectionString = resolveFileIbConnectionString(normalizedConn, workspaceRoot);
		const trace = logger.isDebugEnabled();

		const linkedCreds =
			configConn || envConn ? undefined : await this.runtime.getIbCredentials?.(workspaceRoot);
		const user =
			(config.user as string | undefined) ??
			dotEnv.get('DEV_IB_USER') ??
			dotEnv.get('IB_USER') ??
			linkedCreds?.user ??
			'';
		const password =
			(config.password as string | undefined) ??
			dotEnv.get('DEV_IB_PASSWORD') ??
			dotEnv.get('IB_PASSWORD') ??
			linkedCreds?.password ??
			'';

		const binPlatform = !config.platformPath
			? await inferPlatformFromBinaryPath(dotEnv.get('ONEC_BIN_PATH'))
			: undefined;
		const requestedVersion =
			(config.platformVersion as string | undefined) ??
			dotEnv.get('ONEC_VERSION') ??
			dotEnv.get('V8_VERSION') ??
			(await this.runtime.getActiveV8Version());
		const platform =
			binPlatform ?? resolveDebugPlatform(config, requestedVersion, projectPlatformRoots(workspaceRoot));

		if (platform.platformPath === undefined && config.request === 'launch') {
			const verSuffix = requestedVersion ? ` версии ${requestedVersion}` : '';
			void vscode.window.showErrorMessage(
				`Платформа 1С${verSuffix} не найдена. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
			);
			return undefined;
		}

		const debugServerUser =
			(config.debugServerUser as string | undefined) ?? dotEnv.get('DEBUG_SERVER_USER');
		const debugServerPassword =
			(config.debugServerPassword as string | undefined) ?? dotEnv.get('DEBUG_SERVER_PASSWORD');
		const mergeClientServerCallStack =
			typeof config.mergeClientServerCallStack === 'boolean'
				? config.mergeClientServerCallStack
				: vscode.workspace
						.getConfiguration('1c-agy-tools', vscode.Uri.file(workspaceRoot))
						.get<boolean>('debug.mergeClientServerCallStack', true);

		return {
			...config,
			connectionString,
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
		folder: vscode.WorkspaceFolder | undefined,
		config: vscode.DebugConfiguration
	): Promise<vscode.DebugConfiguration | undefined> {
		if (config.type !== DEBUG_TYPE) {
			return config;
		}

		const rootProject = typeof config.rootProject === 'string' ? config.rootProject : '';
		if (!(await containsConfigSources(rootProject))) {
			void vscode.window.showErrorMessage(
				`Исходный код конфигурации не найден в каталоге rootProject: ${rootProject || 'каталог не задан'}. Укажите выгрузку конфигуратора или проект 1С:EDT.`
			);
			return undefined;
		}

		const settingMode = vscode.workspace
			.getConfiguration('1c-agy-tools', folder?.uri)
			.get<string>('debug.updateDevIbBeforeLaunch', 'both');
		const preLaunchMode = resolveDebugPreLaunchUpdateMode(config, settingMode);

		if (preLaunchMode !== 'off' && isEdtProject(rootProject)) {
			const wsRoot = folder?.uri.fsPath ?? currentRoot();
			let hasDevIb = false;
			if (wsRoot) {
				const envMap = await loadDotEnvMap(wsRoot);
				const conn =
					envMap.get('DEV_IB_CONNECTION') ??
					envMap.get('IB_CONNECTION') ??
					envMap.get('ONEC_IB_CONNECTION') ??
					'';
				hasDevIb = conn.trim().length > 0;
			}
			if (hasDevIb) {
				const ok = await vscode.commands.executeCommand<boolean>(
					'1c-agy-tools.repoSync.updateDevIbFromEdt',
					preLaunchMode,
					{ silentWhenUnchanged: true }
				);
				if (ok === false) {
					return undefined;
				}
			} else {
				dapLog.debug('автообновление ИБ перед отладкой пропущено: в .env не задан DEV_IB_CONNECTION');
			}
		}

		return config;
	}
}

/** Возвращает конфигурации отладки 1С из `launch.json`. */
export function getOnecConfigurations(folder?: vscode.WorkspaceFolder): vscode.DebugConfiguration[] {
	const inspected = vscode.workspace
		.getConfiguration('launch', folder?.uri)
		.inspect<vscode.DebugConfiguration[]>('configurations');
	return readLaunchConfigurations(inspected).filter((cfg) => cfg.type === DEBUG_TYPE);
}

/** Отслеживает изменения `launch.configurations` и обновляет `autoAttachTypes` активной сессии. */
export function watchTargetTypesChanged(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((event) => {
			const session = vscode.debug.activeDebugSession;
			if (!session || !event.affectsConfiguration('launch.configurations')) {
				return;
			}
			const matched = getOnecConfigurations(session.workspaceFolder).filter(
				(cfg) => cfg.name === session.configuration.name
			);
			if (matched.length === 1) {
				const types: string[] = Array.isArray(matched[0].autoAttachTypes)
					? matched[0].autoAttachTypes
					: [];
				void session.customRequest('SetAutoAttachTargetTypesRequest', { types });
			}
		})
	);
}
