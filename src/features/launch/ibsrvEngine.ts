/**
 * Хост автономного сервера 1С (`ibsrv`) поверх конечного автомата `IbsrvFsm`
 * (`0 *Sync(` вызовов, `0` инъекции текста в терминал):
 * - `PlatformServerManager` — запуск, HTTP-проба готовности, остановка/таймауты,
 *   очистка зависшего `lock.pid`, публикация сервисов и охрана `assertSafeDevIbConnection`;
 * - `ServerDebugSessions` — подключение и переподключение отладчика к порту `ibsrv`;
 * - `registerPlatformServerFeature` — статус-бар, провайдеры `InfobaseHolder` / `ODataEndpoint`,
 *   меню и команды `1c-agy-tools.server.*`.
 *
 * @module launch/ibsrvEngine
 */

import * as vscode from 'vscode';
import { spawn, execFile, ChildProcess } from 'node:child_process';
import * as http from 'node:http';
import * as net from 'node:net';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import {
	BUILD_SUBDIRS,
	DEFAULT_IB_CONNECTION,
	DEFAULT_PATHS,
	registerODataEndpointProvider,
	resolveFileIbAbsolutePath,
	type ODataEndpoint,
} from '../../shared/runtime/conventions';
import { registerInfobaseHolder, type InfobaseHolder, type StructuredCommandResult } from '../../shared/runtime/executionContracts';
import { logger, notifyQuiet, revealOutputChannel } from '../../shared/runtime/structuredLogger';
import {
	childExit,
	pidSignalSender,
	ProcessOutputDecoder,
	settlesWithin,
	signalUntilExit,
	waitProcessGone,
	type ExitWaiter,
	type StopSignal,
} from '../../shared/runtime/processExecutor';
import { PLATFORM_PATH_SETTING_TITLE, resolvePlatformBinaryInRootsAsync } from '../../shared/runtime/platformLocator';
import { projectPlatformRoots } from '../../shared/runtime/platformConfig';
import { openLocalUrl } from '../../shared/runtime/environmentDiagnostics';
import { isExecutionOptions } from '../../shared/pipelineCommandCatalog';
import {
	currentRoot,
	onDidChangeCurrentProject,
	onDidChangeProjects,
	projectMemento,
	projectsSnapshot,
	runWithProject,
	SERVER_PUBLICATION_STATE,
	workspaceFolderOf,
} from '../../shared/workspace/activeProjectState';
import {
	configurationWriteTarget,
	ensureWorkspaceTrusted,
	projectConfiguration,
	showWorkspaceRequired,
} from '../../shared/workspace/projectContextAdapter';
import { sameProjectRoot } from '../../shared/workspace/projectDiscovery';
import { projectPaths } from '../../shared/workspace/layoutScanner';
import { inCurrentProject, projectLabel } from '../../commands/commandExecutor';
import {
	assertSafeDevIbConnection,
	parseAllowedDbs,
	parseProtectedIbPatterns,
} from '../configuration/incrementalSyncCore';
import { DEBUG_TYPE } from '../debug/debugConstants';
import { debugSourceFields } from '../debug/native/core/debugLaunchConfig';
import { loadProjectMetadataTree } from '../metadata/metadataCatalogTree';
import { ODATA_SERVICE_PATH } from '../odata/odataQueryBuilder';
import {
	attachesToServer,
	buildServerArgs,
	buildServerConfigYaml,
	buildServerUrls,
	createInitialIbsrvFsmSnapshot,
	dataDirHolderQuestion,
	extractPublishableServices,
	findDataDirHolder,
	fsmOwnerRoot,
	httpServiceRoot,
	parseServerConfigParams,
	readHttpServiceRoots,
	serverProjectSwitchQuestion,
	serverStopFailedMessage,
	STOP_DATA_DIR_HOLDER_ACTION,
	SWITCH_SERVER_PROJECT_ACTION,
	transitionIbsrvFsm,
	type IbsrvFsmEvent,
	type IbsrvFsmSnapshot,
	type PublicationOptions,
	type PublicationSelection,
	type PublishableService,
	type PublishableServices,
	type PublishedService,
	type ServerArgsSettings,
	type ServerState,
	type ServerUrls,
} from './ibsrvCore';
import { serverStatusVisible } from './launchEnvironmentHost';

export {
	attachesToServer,
	buildServerArgs,
	dataDirHolderQuestion,
	extractPublishableServices,
	httpServiceRoot,
	registerInfobaseHolder,
	registerODataEndpointProvider,
	serverProjectSwitchQuestion,
	serverStopFailedMessage,
	STOP_DATA_DIR_HOLDER_ACTION,
	SWITCH_SERVER_PROJECT_ACTION,
};
export type {
	PublicationSelection,
	PublishableService,
	PublishableServices,
	ServerArgsSettings,
	ServerState,
};

const log = logger.scope('server');

/** Имя информационной базы автономного сервера. */
const INFOBASE_NAME = 'DefAlias';

/** Порт отладки ibsrv слушает только на loopback-адресе, какой бы сетевой интерфейс ни стоял в server.host. */
const DEBUG_SERVER_HOST = '127.0.0.1';

/** Таймаут ожидания готовности HTTP-эндпоинта, мс. */
const READINESS_TIMEOUT_MS = 60_000;
/** Интервал опроса готовности, мс. */
const READINESS_POLL_INTERVAL_MS = 500;
/** Таймаут ожидания фактического завершения процесса при остановке, мс. */
const STOP_EXIT_TIMEOUT_MS = 8_000;
/** Таймаут ожидания завершения после повторного сигнала, мс. */
const STOP_REPEAT_TIMEOUT_MS = 3_000;
/** Таймаут ожидания освобождения порта при остановке, мс. */
const STOP_PORT_TIMEOUT_MS = 8_000;

/**
 * Сигналы остановки ibsrv на macOS и Linux.
 *
 * На macOS ibsrv после первого SIGTERM останавливает сервер, но сам процесс
 * может не выйти и продолжать держать каталог данных. Повторный SIGTERM его
 * завершает, SIGKILL остаётся крайней мерой.
 */
const STOP_SIGNALS: readonly StopSignal[] = [
	{ signal: 'SIGTERM', waitMs: STOP_EXIT_TIMEOUT_MS },
	{ signal: 'SIGTERM', waitMs: STOP_REPEAT_TIMEOUT_MS },
	{ signal: 'SIGKILL', waitMs: STOP_REPEAT_TIMEOUT_MS },
];

/** Разобранные настройки сервера. */
interface ServerSettings extends ServerArgsSettings {
	platformVersion: string;
	host: string;
	port: number;
	httpBase: string;
	distributeLicenses: boolean;
	publication: PublicationOptions;
}

/**
 * Менеджер автономного сервера 1С (`ibsrv`) поверх конечного автомата `IbsrvFsm`.
 */
export class PlatformServerManager {
	private child: ChildProcess | undefined;
	private fsm: IbsrvFsmSnapshot = createInitialIbsrvFsmSnapshot();
	private readonly output: vscode.OutputChannel;
	private readonly stateEmitter = new vscode.EventEmitter<ServerState>();
	private publicationConfigPath: string | undefined;
	private readonly willStopHooks = new Set<() => Promise<void>>();
	/** Идущая остановка: повторный вызов дожидается её, а не останавливает процесс второй раз. */
	private stopping: Promise<boolean> | undefined;

	/** Событие смены состояния сервера. */
	public readonly onDidChangeState = this.stateEmitter.event;

	constructor(
		private readonly runtime: ProjectRuntimeContext,
		private readonly context: vscode.ExtensionContext
	) {
		this.output = vscode.window.createOutputChannel('1С: Автономный сервер');
	}

	/** Текущее состояние сервера. */
	public get state(): ServerState {
		return this.fsm.state;
	}

	/** Корень проекта, для которого сервер запущен или запускается (`undefined` в `'stopped'`/`'error'`). */
	public get ownerRoot(): string | undefined {
		return fsmOwnerRoot(this.fsm);
	}

	/**
	 * Держатель файловой базы для команд с монопольным доступом: возвращает
	 * сервер тому проекту, для которого он работал.
	 */
	public infobaseHolder(): InfobaseHolder {
		let released: string | undefined;
		return {
			label: 'Автономный сервер',
			heldInfobase: () => (this.ownerRoot === undefined ? undefined : this.fsm.runningIbPath),
			release: () => {
				released = this.ownerRoot;
				// Сообщение о неудаче показывает команда, которой нужна база
				return this.shutdown();
			},
			restore: () => this.start(released),
		};
	}

	/** Адреса опубликованной ИБ (доступны при running). */
	public getUrls(): ServerUrls | undefined {
		return this.fsm.urls;
	}

	/**
	 * Адреса публикации (без требования запущенного сервера).
	 */
	public async previewUrls(workspaceRoot: string | undefined = currentRoot()): Promise<ServerUrls> {
		const settings = this.readSettings(workspaceRoot);
		if (workspaceRoot) {
			const params = await this.readConfigParams(this.getConfigPath(workspaceRoot), settings);
			return buildServerUrls(params.host, params.port, params.base);
		}
		return buildServerUrls(settings.host, settings.port, settings.httpBase);
	}

	/**
	 * Публикует ли запущенный сервер стандартный интерфейс OData.
	 */
	public get publishesOData(): boolean {
		return this.fsm.state === 'running' && this.fsm.activeODataPublished;
	}

	/** HTTP-порт текущего/последнего запуска. */
	public get port(): number | undefined {
		return this.fsm.activeConfig?.port;
	}

	/** Порт отладки запущенного сервера; без отладки не задан. */
	public get debugPort(): number | undefined {
		return this.ownerRoot === undefined ? undefined : this.fsm.debugPort;
	}

	/**
	 * Действие перед остановкой процесса сервера, пока он ещё отвечает.
	 */
	public onWillStop(hook: () => Promise<void>): vscode.Disposable {
		this.willStopHooks.add(hook);
		return new vscode.Disposable(() => this.willStopHooks.delete(hook));
	}

	/**
	 * Запускает автономный сервер для проекта.
	 */
	public async start(workspaceRoot: string | undefined = currentRoot()): Promise<void> {
		if (!workspaceRoot) {
			showWorkspaceRequired();
			return;
		}

		// Сервер публикует базу и конфиг проекта, а версию платформы берёт из его настроек
		if (!ensureWorkspaceTrusted('запуск автономного сервера')) {
			return;
		}

		// Новый процесс запускается только после выхода прежнего;
		// о неудаче остановки сообщает тот, кто её начал
		if (this.stopping && !(await this.shutdown())) {
			return;
		}

		if (this.fsm.state === 'running' || this.fsm.state === 'starting') {
			const owner = this.ownerRoot;
			if (owner === undefined || sameProjectRoot(owner, workspaceRoot)) {
				notifyQuiet('Автономный сервер уже запущен');
				return;
			}
			const action = await vscode.window.showWarningMessage(
				serverProjectSwitchQuestion(projectLabel(owner), projectLabel(workspaceRoot)),
				SWITCH_SERVER_PROJECT_ACTION
			);
			if (action !== SWITCH_SERVER_PROJECT_ACTION) {
				return;
			}
			if (!(await this.stop())) {
				return;
			}
		} else if (this.child && !(await this.stop())) {
			// Процесс, который не удалось остановить раньше: пока он жив,
			// новый ibsrv на том же каталоге данных не стартует
			return;
		}

		await runWithProject(workspaceRoot, () => this.startIn(workspaceRoot));
	}

	private dispatch(event: IbsrvFsmEvent, forceEmit = false): void {
		const prevState = this.fsm.state;
		const next = transitionIbsrvFsm(this.fsm, event);
		this.fsm = next;
		if (forceEmit || next.state !== prevState) {
			this.stateEmitter.fire(next.state);
		}
	}

	private async startIn(workspaceRoot: string): Promise<void> {
		if (!this.runtime.ensureLaunchReady()) {
			return;
		}
		const settings = this.readSettings(workspaceRoot);

		// Версия платформы: настройка сервера → эффективная версия проекта → наибольшая.
		const requestedVersion = settings.platformVersion
			|| this.runtime.getEffectivePlatformVersion()
			|| (await this.runtime.getActiveV8Version())
			|| '';

		const bases = projectPlatformRoots(workspaceRoot);
		const binary = await resolvePlatformBinaryInRootsAsync(bases, 'ibsrv', {
			requestedVersion: requestedVersion || undefined,
		});
		if (!binary) {
			const version = requestedVersion ? ` версии ${requestedVersion}` : '';
			vscode.window.showErrorMessage(
				`Не найден ibsrv${version}. Проверены каталоги: ${bases.join(', ')}. ` +
				`Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
			);
			return;
		}

		const ibPath = await this.resolveFileInfobasePath(workspaceRoot);
		if (!ibPath) {
			return;
		}
		const dataDir = this.getDataDir(workspaceRoot);
		if (!(await this.freeDataDir(dataDir))) {
			return;
		}

		this.dispatch({ type: 'BEGIN_START', ownerRoot: workspaceRoot, runningIbPath: ibPath });
		this.output.show(true);
		this.output.appendLine(`[${new Date().toLocaleTimeString()}] Запуск ibsrv: ${binary}`);

		const configPath = path.join(dataDir, 'publication.yaml');
		let params: { host: string; port: number; base: string; odata: boolean };
		try {
			await fs.mkdir(dataDir, { recursive: true });
			// Конфиг создаётся, только если его ещё нет — ручные правки сохраняются.
			if (!(await fileExists(configPath))) {
				await this.writeConfigFile(
					configPath,
					{
						host: settings.host,
						port: settings.port,
						base: settings.httpBase,
						distributeLicenses: settings.distributeLicenses,
					},
					ibPath,
					settings.publication
				);
			}
			params = await this.readConfigParams(configPath, settings);
		} catch (error) {
			this.fail(`Не удалось подготовить данные сервера: ${(error as Error).message}`);
			return;
		}
		this.publicationConfigPath = configPath;

		const args = buildServerArgs(dataDir, configPath, settings);
		this.output.appendLine(`Аргументы: ${args.join(' ')}`);

		const urls = buildServerUrls(params.host, params.port, params.base);
		this.dispatch({
			type: 'CONFIG_LOADED',
			urls,
			activeConfig: { host: params.host, port: params.port, base: params.base },
			activeODataPublished: params.odata,
			debugPort: settings.debug ? settings.debugPort : undefined,
		});

		const child = spawn(binary, args, { windowsHide: true, env: this.runtime.launchEnv() });
		this.child = child;

		const stdoutDecoder = new ProcessOutputDecoder();
		const stderrDecoder = new ProcessOutputDecoder();
		child.stdout?.on('data', (chunk: Buffer) => this.output.append(stdoutDecoder.push(chunk)));
		child.stderr?.on('data', (chunk: Buffer) => this.output.append(stderrDecoder.push(chunk)));

		child.on('error', (error) => {
			if (this.child !== child) {
				return;
			}
			this.child = undefined;
			this.fail(`Ошибка запуска ibsrv: ${error.message}`);
		});
		child.on('exit', (code, signal) => {
			if (this.child !== child) {
				return;
			}
			this.child = undefined;
			if (this.fsm.phase === 'starting' || this.fsm.phase === 'running') {
				this.output.appendLine(`ibsrv завершился (code=${code}, signal=${signal})`);
				this.dispatch({
					type: 'PROCESS_EXIT',
					code,
					signal,
					error: `ibsrv завершился до готовности (code=${code}, signal=${signal})`,
				});
			} else if (this.fsm.phase === 'stopping') {
				this.dispatch({ type: 'PROCESS_EXIT', code, signal });
			}
		});

		const ready = await this.waitForReady(child);
		if (!ready || this.fsm.phase !== 'starting') {
			return;
		}

		this.dispatch({ type: 'READY' });
		this.output.appendLine(`Сервер готов: ${urls.root}`);
		notifyQuiet(`1С: Автономный сервер запущен: ${urls.root}`);
	}

	/**
	 * Останавливает автономный сервер (вместе с дочерними процессами).
	 */
	public async stop(): Promise<boolean> {
		if (await this.shutdown()) {
			return true;
		}
		void vscode.window.showErrorMessage(serverStopFailedMessage(this.child?.pid));
		return false;
	}

	private shutdown(): Promise<boolean> {
		this.stopping ??= this.stopProcess().finally(() => {
			this.stopping = undefined;
		});
		return this.stopping;
	}

	private async stopProcess(): Promise<boolean> {
		const child = this.child;
		if (!child || child.pid === undefined) {
			this.child = undefined;
			this.dispatch({ type: 'STOP_COMPLETE' });
			return true;
		}

		const active = this.fsm.activeConfig;
		// Выполняем willStopHooks до BEGIN_STOP, чтобы хуки (напр. ServerDebugSessions) видели ownerRoot
		await Promise.all([...this.willStopHooks].map((hook) => hook().catch((error: unknown) => {
			log.warn(`перед остановкой сервера: ${(error as Error).message}`);
		})));
		if (this.child !== child || child.exitCode !== null || child.signalCode !== null) {
			// Процесс вышел сам, пока шли действия перед остановкой
			this.child = undefined;
			this.dispatch({ type: 'STOP_COMPLETE' });
			return true;
		}

		const pid = child.pid;
		this.output.appendLine(`[${new Date().toLocaleTimeString()}] Остановка ibsrv (pid ${pid})`);
		this.dispatch({ type: 'BEGIN_STOP' });

		if (!(await this.terminate(child))) {
			// Процесс жив и держит каталог данных: остаётся за менеджером
			this.child = child;
			const message = `ibsrv (pid ${pid}) не завершился.`;
			log.error(message);
			this.output.appendLine(message);
			this.dispatch({ type: 'STOP_FAILED', error: message });
			return false;
		}
		this.child = undefined;
		if (active) {
			const freed = await this.waitPortFree(active.host, active.port, STOP_PORT_TIMEOUT_MS);
			if (!freed) {
				this.output.appendLine(`Порт ${active.port} всё ещё занят после остановки.`);
			}
		}
		this.dispatch({ type: 'STOP_COMPLETE' });
		return true;
	}

	/**
	 * Перезапускает сервер (корректно завершает текущий процесс перед стартом).
	 */
	public async restart(): Promise<void> {
		const root = this.ownerRoot ?? currentRoot();
		if (await this.stop()) {
			await this.start(root);
		}
	}

	/** Показывает журнал сервера. */
	public showLogs(): void {
		void revealOutputChannel(this.output);
	}

	/**
	 * Открывает конфиг публикации в редакторе, создавая его при отсутствии.
	 */
	public async openPublicationConfig(workspaceRoot: string | undefined = currentRoot()): Promise<void> {
		if (!workspaceRoot) {
			showWorkspaceRequired();
			return;
		}
		const settings = this.readSettings(workspaceRoot);
		const configPath = this.getConfigPath(workspaceRoot);

		if (!(await fileExists(configPath))) {
			const ibPath = await this.resolveFileInfobasePath(workspaceRoot, true);
			if (!ibPath) {
				vscode.window.showInformationMessage(
					'Конфиг публикации создаётся при запуске сервера. Для файловой ИБ укажите /F в профиле запуска.'
				);
				return;
			}
			await fs.mkdir(path.dirname(configPath), { recursive: true });
			await this.writeConfigFile(
				configPath,
				{
					host: settings.host,
					port: settings.port,
					base: settings.httpBase,
					distributeLicenses: settings.distributeLicenses,
				},
				ibPath,
				settings.publication
			);
		}
		this.publicationConfigPath = configPath;
		const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(configPath));
		await vscode.window.showTextDocument(doc);
	}

	/**
	 * Освобождает ресурсы и останавливает сервер.
	 */
	public dispose(): void {
		const child = this.child;
		this.child = undefined;
		if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
			if (process.platform === 'win32') {
				void killWindowsProcessTree(child.pid);
			} else {
				child.kill('SIGTERM');
			}
		}
		this.stateEmitter.dispose();
		this.output.dispose();
	}

	private fail(message: string): void {
		log.error(message);
		this.output.appendLine(message);
		vscode.window.showErrorMessage(message);
		if (this.fsm.phase === 'starting') {
			this.dispatch({ type: 'START_FAILED', error: message });
		} else if (this.fsm.phase === 'stopping') {
			this.dispatch({ type: 'STOP_FAILED', error: message });
		}
	}

	private readSettings(workspaceRoot: string | undefined): ServerSettings {
		const config = projectConfiguration(workspaceRoot);
		return {
			platformVersion: config.get<string>('server.platformVersion', ''),
			host: config.get<string>('server.host', 'localhost'),
			port: config.get<number>('server.port', 8314),
			httpBase: config.get<string>('server.httpBase', 'ib'),
			distributeLicenses: config.get<boolean>('server.distributeLicenses', true),
			debug: config.get<boolean>('server.debug', false),
			debugPort: config.get<number>('server.debugPort', 1550),
			directRegPort: config.get<string>('server.directRegPort', '').trim(),
			directRange: config.get<string>('server.directRange', '').trim(),
			publication: this.resolvePublication(workspaceRoot),
		};
	}

	/**
	 * Выбор публикуемых сервисов проекта.
	 */
	public getPublicationSelection(workspaceRoot: string | undefined = currentRoot()): PublicationSelection {
		const stored = projectMemento(workspaceRoot).get<PublicationSelection>(SERVER_PUBLICATION_STATE);
		if (stored) {
			return {
				...stored,
				http: stored.http.map((service) => (typeof service === 'string' ? { name: service } : service)),
			};
		}
		const config = projectConfiguration(workspaceRoot);
		return {
			odata: config.get<boolean>('server.publishOData', true),
			webAll: config.get<boolean>('server.publishWebServices', true),
			web: [],
			httpAll: config.get<boolean>('server.publishHttpServices', true),
			http: [],
		};
	}

	/**
	 * Сохраняет выбор публикуемых сервисов проекта и перегенерирует его конфиг публикации.
	 */
	public async setPublicationSelection(
		selection: PublicationSelection,
		workspaceRoot: string | undefined = currentRoot()
	): Promise<void> {
		await projectMemento(workspaceRoot).update(SERVER_PUBLICATION_STATE, selection);
		await this.regeneratePublicationConfig(workspaceRoot);
	}

	/**
	 * Реакция на смену активного профиля запуска.
	 */
	public async onActiveProfileChanged(): Promise<void> {
		const workspaceRoot = currentRoot();
		if (!workspaceRoot) {
			return;
		}
		await this.regeneratePublicationConfig(workspaceRoot, true);
		this.stateEmitter.fire(this.fsm.state);

		const owner = this.ownerRoot;
		if (this.fsm.state !== 'running' || owner === undefined || !sameProjectRoot(owner, workspaceRoot)) {
			return;
		}
		const currentIbPath = await this.resolveFileInfobasePath(workspaceRoot, true);
		if (currentIbPath && this.fsm.runningIbPath && currentIbPath !== this.fsm.runningIbPath) {
			const restart = 'Перезапустить сервер';
			const action = await vscode.window.showWarningMessage(
				'Активная информационная база проекта изменилась, а автономный сервер публикует прежнюю. ' +
				'Перезапустите сервер, чтобы опубликовать актуальную базу.',
				restart
			);
			if (action === restart) {
				await this.restart();
			}
		}
	}

	private async regeneratePublicationConfig(workspaceRoot: string | undefined, onlyOtherInfobase = false): Promise<void> {
		if (!workspaceRoot) {
			return;
		}
		const settings = this.readSettings(workspaceRoot);
		const configPath = this.getConfigPath(workspaceRoot);
		const published = await fs.readFile(configPath, 'utf8').then(parseServerConfigParams, () => undefined);
		if (!published) {
			return;
		}
		const ibPath = await this.resolveFileInfobasePath(workspaceRoot, true);
		if (!ibPath) {
			return;
		}
		if (onlyOtherInfobase && published.dbPath !== undefined && sameProjectRoot(published.dbPath, ibPath)) {
			return;
		}
		const params = await this.readConfigParams(configPath, settings);
		await this.writeConfigFile(
			configPath,
			{
				host: params.host,
				port: params.port,
				base: params.base,
				distributeLicenses: params.distributeLicenses,
			},
			ibPath,
			settings.publication
		);
	}

	private resolvePublication(workspaceRoot: string | undefined): PublicationOptions {
		const selection = this.getPublicationSelection(workspaceRoot);
		return {
			odata: selection.odata,
			webServices: {
				publishByDefault: selection.webAll,
				services: selection.webAll ? [] : selection.web.map((name) => ({ name })),
			},
			httpServices: {
				publishByDefault: selection.httpAll,
				services: selection.httpAll ? [] : selection.http,
			},
		};
	}

	/**
	 * Загружает списки HTTP- и Web-сервисов из метаданных проекта 1C:EDT.
	 */
	public async loadServices(workspaceRoot: string | undefined = currentRoot()): Promise<PublishableServices | undefined> {
		if (!workspaceRoot) {
			return undefined;
		}
		try {
			const tree = await loadProjectMetadataTree(this.context, workspaceRoot);
			return extractPublishableServices(tree);
		} catch (error) {
			log.warn(`Не удалось прочитать дерево метаданных: ${(error as Error).message}`);
			return undefined;
		}
	}

	/**
	 * Читает корневые URL выбранных HTTP-сервисов.
	 */
	public async resolveHttpServices(
		services: readonly PublishableService[],
		names: readonly string[],
		workspaceRoot: string | undefined = currentRoot()
	): Promise<PublishedService[]> {
		const selected = names
			.map((name) => services.find((service) => service.name === name))
			.filter((service): service is PublishableService => service !== undefined);
		if (!workspaceRoot || selected.length === 0) {
			return names.map((name) => ({ name }));
		}
		const roots = await readHttpServiceRoots(workspaceRoot, selected, (msg) => log.warn(msg));
		return names.map((name) => ({ name, root: roots.get(name) }));
	}

	/**
	 * Определяет абсолютный путь к каталогу файловой ИБ и проверяет `assertSafeDevIbConnection`.
	 */
	private async resolveFileInfobasePath(workspaceRoot: string, silent = false): Promise<string | undefined> {
		let connection: string | undefined;
		try {
			connection = (await runWithProject(workspaceRoot, () => this.runtime.getActiveIbConnectionValue()))
				?? DEFAULT_IB_CONNECTION;
		} catch (error) {
			if (!silent) {
				vscode.window.showErrorMessage((error as Error).message);
			}
			return undefined;
		}
		const trimmed = connection.trim();

		if (!trimmed.startsWith('/F')) {
			if (!silent) {
				vscode.window.showErrorMessage(
					'Автономный сервер поддерживает только файловую ИБ (/F). ' +
					`Текущее подключение: ${trimmed.slice(0, 24) || '(пусто)'}…`
				);
			}
			return undefined;
		}

		const resolvedIbPath = resolveFileIbAbsolutePath(trimmed, workspaceRoot);
		const env = runWithProject(workspaceRoot, () => this.runtime.launchEnv());
		try {
			assertSafeDevIbConnection(
				`/F${resolvedIbPath}`,
				env.SYNC_IB_CONNECTION,
				parseProtectedIbPatterns(env.PROTECTED_IB_PATTERNS),
				parseAllowedDbs(env.RUNTIME_1C_ALLOWED_DBS)
			);
		} catch (error) {
			if (!silent) {
				vscode.window.showErrorMessage((error as Error).message);
			}
			return undefined;
		}

		return resolvedIbPath;
	}

	private getDataDir(workspaceRoot: string): string {
		const out = projectConfiguration(workspaceRoot).get<string>('path.out', DEFAULT_PATHS.out);
		return path.join(workspaceRoot, out, BUILD_SUBDIRS.ibsrv);
	}

	private getConfigPath(workspaceRoot: string): string {
		return path.join(this.getDataDir(workspaceRoot), 'publication.yaml');
	}

	private async writeConfigFile(
		configPath: string,
		serverParams: { host: string; port: number; base: string; distributeLicenses: boolean },
		ibPath: string,
		publication: PublicationOptions
	): Promise<void> {
		const yaml = buildServerConfigYaml({
			host: serverParams.host,
			port: serverParams.port,
			dbPath: ibPath,
			infobaseName: INFOBASE_NAME,
			distributeLicenses: serverParams.distributeLicenses,
			base: serverParams.base,
			publication,
		});
		await fs.writeFile(configPath, yaml, 'utf8');
	}

	private async readConfigParams(
		configPath: string,
		settings: ServerSettings
	): Promise<{ host: string; port: number; base: string; distributeLicenses: boolean; odata: boolean }> {
		let parsed: ReturnType<typeof parseServerConfigParams> = {};
		try {
			parsed = parseServerConfigParams(await fs.readFile(configPath, 'utf8'));
		} catch {
			// файла нет или не прочитался — используем настройки
		}
		return {
			host: parsed.host ?? settings.host,
			port: parsed.port ?? settings.port,
			base: parsed.base ?? settings.httpBase,
			distributeLicenses: parsed.distributeLicenses ?? settings.distributeLicenses,
			odata: parsed.odata ?? settings.publication.odata,
		};
	}

	private async waitForReady(child: ChildProcess): Promise<boolean> {
		const urls = this.fsm.urls;
		if (!urls) {
			return false;
		}
		const deadline = Date.now() + READINESS_TIMEOUT_MS;

		while (Date.now() < deadline) {
			if (this.fsm.phase !== 'starting') {
				return false;
			}
			if (child.exitCode !== null || this.child !== child) {
				this.fail('ibsrv завершился до готовности. Подробности в журнале сервера.');
				return false;
			}
			if (await this.probe(urls.root)) {
				return true;
			}
			await delay(READINESS_POLL_INTERVAL_MS);
		}

		if (this.fsm.phase === 'starting') {
			this.fail(`Сервер не ответил за ${READINESS_TIMEOUT_MS / 1000} с (${urls.root}).`);
			await this.terminate(child);
		}
		return false;
	}

	private probe(url: string): Promise<boolean> {
		return new Promise((resolve) => {
			const request = http.get(url, { timeout: READINESS_POLL_INTERVAL_MS }, (response) => {
				response.resume();
				resolve(true);
			});
			request.on('error', () => resolve(false));
			request.on('timeout', () => {
				request.destroy();
				resolve(false);
			});
		});
	}

	private async waitPortFree(host: string, port: number, timeoutMs: number): Promise<boolean> {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			if (await isPortFree(host, port)) {
				return true;
			}
			await delay(200);
		}
		return isPortFree(host, port);
	}

	private async terminate(child: ChildProcess): Promise<boolean> {
		const exit = childExit(child);
		const waitExit: ExitWaiter = (timeoutMs) => settlesWithin(exit, timeoutMs);
		if (process.platform === 'win32') {
			if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
				await killWindowsProcessTree(child.pid);
			}
			return waitExit(STOP_EXIT_TIMEOUT_MS);
		}
		return signalUntilExit((signal) => child.kill(signal), STOP_SIGNALS, waitExit, (next, previous) =>
			this.reportRepeatedSignal(next, previous)
		);
	}

	private async freeDataDir(dataDir: string): Promise<boolean> {
		const pid = await findDataDirHolder(dataDir);
		if (pid === undefined) {
			return true;
		}
		const action = await vscode.window.showWarningMessage(dataDirHolderQuestion(pid), STOP_DATA_DIR_HOLDER_ACTION);
		if (action !== STOP_DATA_DIR_HOLDER_ACTION) {
			return false;
		}

		this.output.appendLine(`[${new Date().toLocaleTimeString()}] Остановка ibsrv (pid ${pid}), который держит каталог данных`);
		let stopped: boolean;
		try {
			if (process.platform === 'win32') {
				await killWindowsProcessTree(pid);
				stopped = await waitProcessGone(pid, STOP_EXIT_TIMEOUT_MS);
			} else {
				stopped = await signalUntilExit(
					pidSignalSender(pid),
					STOP_SIGNALS,
					(timeoutMs) => waitProcessGone(pid, timeoutMs),
					(next, previous) => this.reportRepeatedSignal(next, previous)
				);
			}
		} catch (error) {
			log.warn(`Не удалось завершить процесс ${pid}: ${(error as Error).message}`);
			stopped = false;
		}
		if (!stopped) {
			const message = `Не удалось завершить ibsrv (pid ${pid}). Завершите процесс вручную и запустите сервер снова.`;
			this.output.appendLine(message);
			vscode.window.showErrorMessage(message);
		}
		return stopped;
	}

	private reportRepeatedSignal(next: StopSignal, previous: StopSignal): void {
		this.output.appendLine(
			`[${new Date().toLocaleTimeString()}] ibsrv не завершился за ${previous.waitMs / 1000} с после ${previous.signal}, отправка ${next.signal}`
		);
	}
}

// ---------------------------------------------------------------------------
// ServerDebugSessions
// ---------------------------------------------------------------------------

/**
 * Сессии отладки, подключённые к порту отладки автономного сервера.
 */
export class ServerDebugSessions implements vscode.Disposable {
	private readonly sessions = new Set<vscode.DebugSession>();
	/** Проект, для которого после запуска сервера отладчик подключается снова. */
	private resumeFor: string | undefined;
	private attaching: Promise<void> | undefined;
	private readonly changeEmitter = new vscode.EventEmitter<void>();
	private readonly disposables: vscode.Disposable[];

	/** Сессия отладки через сервер началась или закончилась. */
	public readonly onDidChange = this.changeEmitter.event;

	constructor(private readonly manager: PlatformServerManager) {
		this.disposables = [
			this.changeEmitter,
			vscode.debug.onDidStartDebugSession((session) => {
				if (attachesToServer(session.configuration, manager.debugPort)) {
					this.sessions.add(session);
					this.changeEmitter.fire();
				}
			}),
			vscode.debug.onDidTerminateDebugSession((session) => {
				if (this.sessions.delete(session)) {
					this.changeEmitter.fire();
				}
			}),
			manager.onWillStop(() => this.stopBeforeServer()),
			manager.onDidChangeState((state) => this.resumeAfterStart(state)),
		];
	}

	/** Идёт ли отладка через сервер. */
	public get active(): boolean {
		return this.sessions.size > 0;
	}

	/** Завершает отладку через сервер. */
	public async stop(): Promise<void> {
		await Promise.all([...this.sessions].map((session) => vscode.debug.stopDebugging(session)));
	}

	/** Сервер запущен или остановлен пользователем: отладчик сам не подключается. */
	public forgetResume(): void {
		this.resumeFor = undefined;
	}

	/**
	 * Подключает отладчик к порту отладки запущенного сервера проекта.
	 */
	public attach(root: string): Promise<void> {
		this.attaching ??= this.attachIn(root).finally(() => {
			this.attaching = undefined;
		});
		return this.attaching;
	}

	private async attachIn(root: string): Promise<void> {
		const workspaceFolder = workspaceFolderOf(root);
		const paths = await projectPaths(root);
		if (!workspaceFolder || paths.configuration?.dir === undefined) {
			vscode.window.showErrorMessage('Исходный код конфигурации в рабочей области не найден: отлаживать через сервер нечего.');
			return;
		}
		const started = await vscode.debug.startDebugging(workspaceFolder, {
			type: DEBUG_TYPE,
			request: 'attach',
			name: 'Отладка 1С (автономный сервер)',
			...debugSourceFields(
				paths,
				runWithProject(root, () => ProjectRuntimeContext.getInstance().getOutPath()),
				(relative) => path.resolve(root, relative)
			),
			debugServerHost: DEBUG_SERVER_HOST,
			debugServerPort: this.manager.debugPort,
			autoAttachTypes: ['Server', 'ManagedClient'],
		});
		if (!started) {
			vscode.window.showErrorMessage('Не удалось запустить отладку через автономный сервер.');
		}
	}

	private async stopBeforeServer(): Promise<void> {
		if (!this.active) {
			return;
		}
		this.resumeFor = this.manager.ownerRoot;
		await this.stop();
	}

	private resumeAfterStart(state: ServerState): void {
		const root = this.resumeFor;
		if (root === undefined || state === 'starting' || state === 'stopped') {
			return;
		}
		this.resumeFor = undefined;
		const owner = this.manager.ownerRoot;
		if (state === 'running' && owner !== undefined && sameProjectRoot(owner, root) && this.manager.debugPort !== undefined) {
			void this.attach(owner);
		}
	}

	public dispose(): void {
		this.disposables.forEach((item) => item.dispose());
	}
}

// ---------------------------------------------------------------------------
// Feature Registration & Commands
// ---------------------------------------------------------------------------

async function openInBrowser(manager: PlatformServerManager): Promise<void> {
	const urls: ServerUrls = manager.getUrls() ?? (await manager.previewUrls());
	const running = manager.state === 'running';

	interface UrlItem extends vscode.QuickPickItem {
		url: string;
	}
	const items: UrlItem[] = [
		{ label: '$(home) Корень публикации', description: urls.root, url: urls.root },
		{ label: '$(symbol-interface) OData $metadata', description: urls.odataMetadata, url: urls.odataMetadata },
	];

	const picked = await vscode.window.showQuickPick(items, {
		title: running ? 'Открыть в браузере' : 'Открыть в браузере (сервер не запущен)',
		placeHolder: running ? 'Выберите адрес' : 'Сервер ещё не запущен, адрес может быть недоступен',
		ignoreFocusOut: true,
	});
	if (picked) {
		await openLocalUrl(picked.url);
	}
}

interface PubItem extends vscode.QuickPickItem {
	role: 'odata' | 'webAll' | 'httpAll' | 'web' | 'http' | 'sep';
	serviceName?: string;
}

function reconcileSelection(selected: readonly PubItem[], previous: readonly PubItem[]): PubItem[] {
	const added = selected.filter((it) => !previous.includes(it));
	let result = [...selected];
	for (const item of added) {
		if (item.role === 'webAll') {
			result = result.filter((i) => i.role !== 'web');
		} else if (item.role === 'web') {
			result = result.filter((i) => i.role !== 'webAll');
		} else if (item.role === 'httpAll') {
			result = result.filter((i) => i.role !== 'http');
		} else if (item.role === 'http') {
			result = result.filter((i) => i.role !== 'httpAll');
		}
	}
	return result;
}

function pickServices(items: PubItem[], initial: PubItem[], hasServices: boolean): Promise<PubItem[] | undefined> {
	return new Promise((resolve) => {
		const qp = vscode.window.createQuickPick<PubItem>();
		qp.canSelectMany = true;
		qp.title = 'Что публиковать автономным сервером';
		qp.placeholder = hasServices
			? 'Отметьте сервисы; «Все …» и отдельные сервисы взаимоисключают друг друга'
			: 'Метаданные недоступны, доступны только категории';
		qp.ignoreFocusOut = true;
		qp.items = items;
		qp.selectedItems = initial;

		let previous: readonly PubItem[] = initial;
		let guard = false;
		qp.onDidChangeSelection((selected) => {
			if (guard) {
				return;
			}
			const reconciled = reconcileSelection(selected, previous);
			const changed = reconciled.length !== selected.length || reconciled.some((it, i) => it !== selected[i]);
			if (changed) {
				guard = true;
				qp.selectedItems = reconciled;
				guard = false;
			}
			previous = qp.selectedItems;
		});

		let accepted = false;
		qp.onDidAccept(() => {
			accepted = true;
			const result = [...qp.selectedItems];
			qp.hide();
			resolve(result);
		});
		qp.onDidHide(() => {
			if (!accepted) {
				resolve(undefined);
			}
			qp.dispose();
		});
		qp.show();
	});
}

async function selectPublishedServices(manager: PlatformServerManager): Promise<void> {
	const root = currentRoot();
	const services = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: 'Чтение сервисов из метаданных…' },
		() => manager.loadServices(root)
	);

	const selection = manager.getPublicationSelection(root);

	const items: PubItem[] = [
		{ label: 'OData', description: 'Стандартный интерфейс OData', role: 'odata' },
		{ label: 'Web-сервисы', kind: vscode.QuickPickItemKind.Separator, role: 'sep' },
		{ label: 'Все Web-сервисы', description: 'публиковать все (по умолчанию)', role: 'webAll' },
	];
	for (const service of services?.web ?? []) {
		items.push({ label: service.name, role: 'web', serviceName: service.name });
	}
	items.push(
		{ label: 'HTTP-сервисы', kind: vscode.QuickPickItemKind.Separator, role: 'sep' },
		{ label: 'Все HTTP-сервисы', description: 'публиковать все (по умолчанию)', role: 'httpAll' }
	);
	for (const service of services?.http ?? []) {
		items.push({ label: service.name, role: 'http', serviceName: service.name });
	}

	const initial = items.filter((it) => {
		switch (it.role) {
			case 'odata': return selection.odata;
			case 'webAll': return selection.webAll;
			case 'httpAll': return selection.httpAll;
			case 'web': return !selection.webAll && selection.web.includes(it.serviceName!);
			case 'http': return !selection.httpAll && selection.http.some((service) => service.name === it.serviceName);
			default: return false;
		}
	});

	const picked = await pickServices(items, initial, services !== undefined);
	if (!picked) {
		return;
	}

	const has = (role: PubItem['role']): boolean => picked.some((p) => p.role === role);
	const names = (role: PubItem['role']): string[] => picked.filter((p) => p.role === role).map((p) => p.serviceName!);

	const httpAll = has('httpAll');
	const httpNames = names('http');
	const next: PublicationSelection = {
		odata: has('odata'),
		webAll: has('webAll'),
		web: names('web'),
		httpAll,
		http: httpAll ? [] : await manager.resolveHttpServices(services?.http ?? [], httpNames, root),
	};
	await manager.setPublicationSelection(next, root);

	const owner = manager.ownerRoot;
	if (manager.state === 'running' && owner !== undefined && root !== undefined && sameProjectRoot(owner, root)) {
		const action = await vscode.window.showInformationMessage(
			'Выбор публикации сохранён. Перезапустить сервер, чтобы применить?',
			'Перезапустить'
		);
		if (action === 'Перезапустить') {
			await manager.restart();
		}
	} else {
		notifyQuiet('Выбор публикуемых сервисов сохранён');
	}
}

/**
 * Запускает отладку через автономный сервер.
 */
export async function startServerDebug(manager: PlatformServerManager, debugSessions: ServerDebugSessions): Promise<void> {
	const root = currentRoot();
	const workspaceFolder = root === undefined ? undefined : workspaceFolderOf(root);
	if (root === undefined || !workspaceFolder) {
		showWorkspaceRequired();
		return;
	}

	if (!ensureWorkspaceTrusted('отладка через автономный сервер')) {
		return;
	}

	if (debugSessions.active) {
		await vscode.commands.executeCommand('workbench.view.debug');
		return;
	}
	debugSessions.forgetResume();

	if (!projectConfiguration(root).get<boolean>('server.debug', false)) {
		const action = await vscode.window.showInformationMessage(
			'Для отладки нужен порт отладки автономного сервера. Включить его (server.debug)?',
			'Включить'
		);
		if (action !== 'Включить') {
			return;
		}
		await projectConfiguration(root).update('server.debug', true, configurationWriteTarget(root));
	}

	const debugPort = projectConfiguration(root).get<number>('server.debugPort', 1550);

	if ((await projectPaths(root)).configuration?.dir === undefined) {
		vscode.window.showErrorMessage('Исходный код конфигурации в рабочей области не найден: отлаживать через сервер нечего.');
		return;
	}

	const ownedByRoot = (): boolean => {
		const owner = manager.ownerRoot;
		return owner !== undefined && sameProjectRoot(owner, root);
	};
	if (manager.state === 'running' && ownedByRoot()) {
		if (manager.debugPort !== debugPort) {
			await manager.restart();
		}
	} else {
		await manager.start(root);
	}
	if (manager.state !== 'running' || !ownedByRoot()) {
		return;
	}

	await debugSessions.attach(root);
}

async function showServerMenu(manager: PlatformServerManager, debugSessions: ServerDebugSessions): Promise<void> {
	interface MenuItem extends vscode.QuickPickItem {
		action: 'start' | 'stop' | 'restart' | 'browser' | 'services' | 'debug' | 'stopDebug' | 'logs' | 'config';
	}

	const running = manager.state === 'running';
	const busy = manager.state === 'starting';

	const items: MenuItem[] = [];
	if (running) {
		items.push(
			{ label: '$(debug-stop) Остановить сервер', action: 'stop' },
			{ label: '$(debug-restart) Перезапустить', action: 'restart' },
			{ label: '$(globe) Открыть в браузере', action: 'browser' }
		);
	} else if (!busy) {
		items.push({ label: '$(run) Запустить сервер', action: 'start' });
	}
	items.push(
		{ label: '$(checklist) Выбрать публикуемые сервисы', action: 'services' },
		debugSessions.active
			? { label: '$(debug-stop) Остановить отладку', action: 'stopDebug' }
			: { label: '$(debug-alt) Отладка через сервер', action: 'debug' },
		{ label: '', kind: vscode.QuickPickItemKind.Separator, action: 'logs' },
		{ label: '$(output) Показать журнал', action: 'logs' },
		{ label: '$(settings-gear) Открыть конфиг публикации', action: 'config' }
	);

	const owner = manager.ownerRoot;
	const picked = await vscode.window.showQuickPick(items, {
		title: `1С: Автономный сервер: ${stateLabel(manager.state)}${owner === undefined ? '' : `, проект ${projectLabel(owner)}`}`,
		ignoreFocusOut: true,
	});
	if (!picked) {
		return;
	}

	switch (picked.action) {
		case 'start':
			await startServer(manager, debugSessions);
			break;
		case 'stop':
			await stopServer(manager, debugSessions);
			break;
		case 'restart':
			await manager.restart();
			break;
		case 'browser':
			await openInBrowser(manager);
			break;
		case 'services':
			await selectPublishedServices(manager);
			break;
		case 'debug':
			await startServerDebug(manager, debugSessions);
			break;
		case 'stopDebug':
			await debugSessions.stop();
			break;
		case 'logs':
			manager.showLogs();
			break;
		case 'config':
			await manager.openPublicationConfig();
			break;
	}
}

async function startServer(manager: PlatformServerManager, debugSessions: ServerDebugSessions): Promise<void> {
	debugSessions.forgetResume();
	await manager.start();
}

async function stopServer(manager: PlatformServerManager, debugSessions: ServerDebugSessions): Promise<void> {
	await manager.stop();
	debugSessions.forgetResume();
}

function stateLabel(state: ServerState): string {
	switch (state) {
		case 'running': return 'запущен';
		case 'starting': return 'запускается';
		case 'error': return 'ошибка';
		default: return 'остановлен';
	}
}

/**
 * Регистрирует фичу автономного сервера: менеджер, статус-бар, команды.
 */
export function registerPlatformServerFeature(context: vscode.ExtensionContext): vscode.Disposable[] {
	const runtime = ProjectRuntimeContext.getInstance(context);
	const manager = new PlatformServerManager(runtime, context);
	const debugSessions = new ServerDebugSessions(manager);

	const statusItem = vscode.window.createStatusBarItem(
		'1c-agy-tools.server.status',
		vscode.StatusBarAlignment.Left,
		1
	);
	statusItem.name = '1С: Автономный сервер';
	statusItem.command = '1c-agy-tools.server.menu';

	const refresh = (): void => {
		if (manager.ownerRoot === undefined && !serverStatusVisible(runtime)) {
			statusItem.hide();
			return;
		}
		applyStatus(statusItem, manager, debugSessions.active);
		statusItem.show();
	};

	refresh();

	const holderRegistration = registerInfobaseHolder(manager.infobaseHolder());
	const odataRegistration = registerODataEndpointProvider({ resolve: (root) => odataEndpointOf(manager, root) });

	const disposables: vscode.Disposable[] = [
		debugSessions,
		manager,
		new vscode.Disposable(() => holderRegistration.dispose()),
		new vscode.Disposable(() => odataRegistration.dispose()),
		statusItem,
		manager.onDidChangeState(() => refresh()),
		debugSessions.onDidChange(() => refresh()),
		runtime.onDidChangeRuntimeState(() => void manager.onActiveProfileChanged()),
		runtime.onDidChangeActiveEnvironment(() => void manager.onActiveProfileChanged()),
		onDidChangeCurrentProject(() => refresh()),
		onDidChangeProjects(() => refresh()),
		vscode.window.onDidChangeActiveTextEditor(() => refresh()),
		vscode.commands.registerCommand('1c-agy-tools.server.menu', inCurrentProject(() => showServerMenu(manager, debugSessions))),
		vscode.commands.registerCommand('1c-agy-tools.server.start', inCurrentProject((arg?: unknown) =>
			isExecutionOptions(arg) ? startForAgent(manager, debugSessions) : startServer(manager, debugSessions)
		)),
		vscode.commands.registerCommand('1c-agy-tools.server.stop', () => stopServer(manager, debugSessions)),
		vscode.commands.registerCommand('1c-agy-tools.server.restart', inCurrentProject(() => manager.restart())),
		vscode.commands.registerCommand('1c-agy-tools.server.openInBrowser', inCurrentProject(() => openInBrowser(manager))),
		vscode.commands.registerCommand('1c-agy-tools.server.selectServices', inCurrentProject(() => selectPublishedServices(manager))),
		vscode.commands.registerCommand('1c-agy-tools.server.debug', inCurrentProject(() => startServerDebug(manager, debugSessions))),
		vscode.commands.registerCommand('1c-agy-tools.server.showLogs', () => manager.showLogs()),
		vscode.commands.registerCommand('1c-agy-tools.server.openConfig', inCurrentProject(() => manager.openPublicationConfig())),
		vscode.commands.registerCommand('1c-agy-tools.server.statusBarRefresh', () => refresh()),
		vscode.workspace.onDidChangeWorkspaceFolders(() => refresh()),
	];

	return disposables;
}

function odataEndpointOf(manager: PlatformServerManager, root: string | undefined): ODataEndpoint {
	const owner = manager.ownerRoot;
	const urls = manager.getUrls();
	if (manager.state !== 'running' || owner === undefined || urls === undefined) {
		return {
			problem:
				'Автономный сервер не запущен. Запустите его (server_start) с отмеченным пунктом «OData» ' +
				'в «Выбрать публикуемые сервисы» или передайте адрес своей публикации в параметре url.',
		};
	}
	if (root !== undefined && !sameProjectRoot(owner, root)) {
		return {
			problem:
				`Автономный сервер запущен для проекта ${projectLabel(owner)}, а не для этого. ` +
				'Остановите его (server_stop) и запустите в нужном проекте либо передайте адрес публикации в параметре url.',
		};
	}
	if (!manager.publishesOData) {
		return {
			problem:
				'Автономный сервер запущен без стандартного интерфейса OData. Отметьте пункт «OData» в ' +
				'«Выбрать публикуемые сервисы» (статус-бар «1С: Сервер») и перезапустите сервер (server_restart).',
		};
	}
	return { serviceRoot: `${urls.root}${ODATA_SERVICE_PATH}` };
}

async function startForAgent(manager: PlatformServerManager, debugSessions: ServerDebugSessions): Promise<StructuredCommandResult | void> {
	const root = currentRoot();
	const owner = manager.ownerRoot;
	if (root !== undefined && owner !== undefined && !sameProjectRoot(owner, root)) {
		const message =
			`Автономный сервер проекта ${projectLabel(owner)} запущен. ` +
			'Остановите его командой server.stop и запустите снова.';
		return { success: false, exitCode: 1, stdout: '', stderr: message };
	}
	debugSessions.forgetResume();
	await manager.start(root);
}

function applyStatus(item: vscode.StatusBarItem, manager: PlatformServerManager, debugging: boolean): void {
	const urls = manager.getUrls();
	const owner = manager.ownerRoot;
	const running = owner !== undefined && projectsSnapshot().projects.length > 1
		? `Автономный сервер проекта ${projectLabel(owner)} запущен`
		: 'Автономный сервер запущен';
	switch (manager.state) {
		case 'running':
			item.text = `${debugging ? '$(debug-alt)' : '$(broadcast)'} 1С: Сервер${manager.port ? ` :${manager.port}` : ''}`;
			item.tooltip = [running, urls?.root, debugging ? 'Идёт отладка через сервер' : undefined]
				.filter((line) => line !== undefined)
				.join('\n');
			item.color = undefined;
			item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
			break;
		case 'starting':
			item.text = '$(sync~spin) 1С: Сервер…';
			item.tooltip = 'Автономный сервер запускается';
			item.color = undefined;
			item.backgroundColor = undefined;
			break;
		case 'error':
			item.text = '$(error) 1С: Сервер';
			item.tooltip = 'Ошибка автономного сервера, откройте журнал';
			item.color = undefined;
			item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
			break;
		default:
			item.text = '$(server) 1С: Сервер';
			item.tooltip = 'Автономный сервер остановлен';
			item.color = undefined;
			item.backgroundColor = undefined;
	}
}

function killWindowsProcessTree(pid: number): Promise<void> {
	return new Promise((resolve) => {
		execFile('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true }, (error) => {
			if (error) {
				log.warn(`taskkill для pid ${pid}: ${error.message}`);
			}
			resolve();
		});
	});
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

function isPortFree(host: string, port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const server = net.createServer();
		server.once('error', () => resolve(false));
		server.once('listening', () => server.close(() => resolve(true)));
		server.listen(port, host === 'any' ? undefined : host);
	});
}
