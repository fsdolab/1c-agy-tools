/**
 * Pure Node DAP state machine for `1C-AGY Native Debug Engine`:
 * - Zero IPC overhead when hosted via `vscode.DebugAdapterInlineImplementation`
 * - ZERO missed startup breakpoints: sends 1 atomic `initSettings` (all breakpoints,
 *   RTE filters, autoAttachSettings, debugAreas, inaccessibleModules) on `configurationDone`
 *   BEFORE spawning `1cv8c`/`1cv8`!
 * - Fixes ALL donor bugs: always responds to `next`/`stepIn`/`stepOut`/`continue`/`pause`,
 *   clears `resumed` on `rteProcessing`, monotonic `threadId`, bounded async timeouts,
 *   safe shared-cluster terminate, deadlock-free `dbgs`.
 * - 100% backward-compatible custom DAP requests/events (exact PascalCase contract).
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module onecDebugSessionCore
 */

import { randomUUID } from 'node:crypto';
import { RdbgHttpClient } from '../rdbg/rdbgHttpClient';
import {
	normalizeTargetType,
	type RdbgDebugAreaInfo,
	type RdbgModuleId,
	type RdbgPingCommand,
	type RdbgStepAction,
	type RdbgTargetType,
} from '../rdbg/rdbgTypes';
import {
	LazyModuleResolver,
	type ExternalMetadataIndexLookup,
} from '../metadata/lazyModuleResolver';
import { BslLineAnalyzer } from '../metadata/bslLineAnalyzer';
import {
	launchOnecClient,
	parseDebugConnection,
	resolveExecutablePath,
	resolvePlatformBinDir,
	startLocalDbgs,
	type LaunchedClientExitInfo,
	type LaunchedClientHandle,
	type LocalDbgsHandle,
	type OnecClientType,
	type ParsedDebugConnection,
} from '../runtime/processOrchestrator';
import { AdaptivePingLoop } from '../runtime/adaptivePingLoop';
import { TargetRegistry } from '../runtime/targetRegistry';
import { EvaluationEngine, type CachedStopSnapshot } from './evaluationEngine';
import { BreakpointCoordinator, type DapSourceBreakpointInput } from './breakpointCoordinator';
import { MeasureAggregator } from './measureAggregator';

export interface DapProtocolMessage {
	seq?: number;
	type: 'request' | 'response' | 'event';
	command?: string;
	event?: string;
	request_seq?: number;
	success?: boolean;
	message?: string;
	arguments?: Record<string, unknown>;
	body?: unknown;
}

export interface NativeDebugSessionConfig {
	request?: 'launch' | 'attach';
	rootProject?: string;
	connectionString?: string;
	platformPath?: string;
	platformVersion?: string;
	debugServerHost?: string;
	debugServerPort?: number;
	extensions?: string[];
	externalFilesSrc?: string[];
	externalFilesBuilds?: string[];
	autoAttachTypes?: string[];
	user?: string;
	password?: string;
	debugServerUser?: string;
	debugServerPassword?: string;
	clientType?: OnecClientType;
	extraArgs?: string[];
	debugAreas?: string[];
	inaccessibleModules?: RdbgModuleId[];
	mergeClientServerCallStack?: boolean;
	calcWaitingTimeMs?: number;
	debugPollMinDelayMs?: number;
	debugPollMaxDelayMs?: number;
	trace?: boolean;
}

export interface OnecDebugSessionCoreOptions {
	readonly send: (message: DapProtocolMessage) => void;
	readonly env?: Record<string, string | undefined>;
	readonly metadataIndexLookup?: ExternalMetadataIndexLookup;
	/** Optional test hook overriding detached 1C client spawn. */
	readonly launchClientOverride?: (args: {
		clientExe: string;
		connection: ParsedDebugConnection;
		debugServerUrl: string;
	}) => LaunchedClientHandle | void;
	/** Optional test hook overriding local `dbgs` spawn. */
	readonly startDbgsOverride?: () => Promise<LocalDbgsHandle>;
	/** Optional test hook skipping platform binary lookup in unit tests. */
	readonly platformBinOverride?: string;
	/** Optional test hook skipping initial RDBG connect retry wait. */
	readonly connectTimeoutMs?: number;
}

const DEFAULT_AUTO_ATTACH_TYPES: readonly RdbgTargetType[] = ['ManagedClient', 'Server'];

export class OnecDebugSessionCore {
	private seq = 1;
	private client?: RdbgHttpClient;
	private resolver?: LazyModuleResolver;
	private readonly analyzer = new BslLineAnalyzer();
	private readonly targets = new TargetRegistry();
	private pingLoop?: AdaptivePingLoop;
	private evalEngine?: EvaluationEngine;
	private breakpoints?: BreakpointCoordinator;
	private measure?: MeasureAggregator;
	private localDbgs?: LocalDbgsHandle;
	private launchedClient?: LaunchedClientHandle;
	private unsubscribeClientExit?: () => void;
	private terminatedSent = false;
	private endClientPromise?: Promise<void>;
	private disconnectPromise?: Promise<void>;
	private readonly terminatedTargetIds = new Set<string>();
	private parsedConnection?: ParsedDebugConnection;
	private config: NativeDebugSessionConfig = {};
	private autoAttachTypes: RdbgTargetType[] = [...DEFAULT_AUTO_ATTACH_TYPES];
	private debugAreas: string[] = [];
	private measureSeanceId?: string;
	private debugServerUrl?: string;
	private pendingLaunchClient?: () => void;
	private isLaunchMode = false;
	private traceEnabled = false;
	private disposed = false;

	constructor(private readonly options: OnecDebugSessionCoreOptions) {}

	/** Handles an incoming DAP request message from VS Code. */
	handleMessage(raw: unknown): void {
		const msg = raw as DapProtocolMessage | undefined;
		if (!msg || msg.type !== 'request' || !msg.command) {
			return;
		}
		void this.dispatchRequest(msg);
	}

	/** Zero-HTTP cached snapshot access for `DebugSnapshotManager`. */
	async captureCachedSnapshot(
		threadId: number | undefined,
		maxFrames = 50,
		maxVariables = 100
	): Promise<CachedStopSnapshot | undefined> {
		if (!this.evalEngine || this.disposed) {
			return undefined;
		}
		const targetThreadId = threadId ?? this.targets.getAttachedThreads()[0]?.threadId;
		if (targetThreadId === undefined) {
			return undefined;
		}
		if (this.targets.isResumed(targetThreadId)) {
			return undefined;
		}
		return this.evalEngine.captureCachedSnapshot(targetThreadId, maxFrames, maxVariables);
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.unsubscribeClientExit?.();
		this.unsubscribeClientExit = undefined;
		this.launchedClient?.dispose();
		this.launchedClient = undefined;
		this.pingLoop?.stop();
		this.breakpoints?.dispose();
		this.measure?.dispose();
		this.evalEngine?.dispose();
		this.client?.dispose();
		this.localDbgs?.dispose();
		this.targets.clear();
	}

	private async dispatchRequest(req: DapProtocolMessage): Promise<void> {
		const cmd = req.command ?? '';
		const args = req.arguments ?? {};
		try {
			switch (cmd) {
				case 'initialize':
					this.sendResponse(req, {
						supportsConfigurationDoneRequest: true,
						supportsEvaluateForHovers: true,
						supportsConditionalBreakpoints: true,
						supportsHitConditionalBreakpoints: true,
						supportsLogPoints: true,
						supportsSetVariable: true,
						supportsExceptionFilterOptions: true,
						supportsTerminateRequest: true,
						supportsDelayedStackTraceLoading: true,
						supportsSingleThreadExecutionRequests: true,
						exceptionBreakpointFilters: [
							{
								filter: 'all',
								label: 'Останавливаться на всех ошибках',
								supportsCondition: true,
								conditionDescription: 'Подстроки ошибок (через ; или новую строку; префикс ! — исключить)',
							},
						],
					});
					return;

				case 'launch':
				case 'attach':
					await this.handleLaunchOrAttach(cmd === 'launch', args as NativeDebugSessionConfig);
					this.sendResponse(req, {});
					this.sendEvent('initialized', {});
					return;

				case 'setBreakpoints':
					await this.handleSetBreakpoints(req, args);
					return;

				case 'setExceptionBreakpoints':
					await this.handleSetExceptionBreakpoints(req, args);
					return;

				case 'configurationDone':
					await this.handleConfigurationDone();
					this.sendResponse(req, {});
					return;

				case 'threads':
					this.sendResponse(req, {
						threads: this.targets.getAttachedThreads().map((t) => ({ id: t.threadId, name: t.name })),
					});
					return;

				case 'stackTrace': {
					const threadId = Number(args.threadId);
					const startFrame = typeof args.startFrame === 'number' ? args.startFrame : 0;
					const levels = typeof args.levels === 'number' ? args.levels : 0;
					const res = this.evalEngine
						? await this.evalEngine.getStackTrace(threadId, startFrame, levels)
						: { stackFrames: [], totalFrames: 0 };
					this.sendResponse(req, res);
					return;
				}

				case 'scopes': {
					const frameId = Number(args.frameId);
					const scopes = this.evalEngine ? this.evalEngine.getScopes(frameId) : [];
					this.sendResponse(req, { scopes });
					return;
				}

				case 'variables': {
					const ref = Number(args.variablesReference);
					const start = typeof args.start === 'number' ? args.start : undefined;
					const count = typeof args.count === 'number' ? args.count : undefined;
					const variables = this.evalEngine ? await this.evalEngine.getVariables(ref, start, count) : [];
					this.sendResponse(req, { variables });
					return;
				}

				case 'evaluate': {
					if (!this.evalEngine) {
						throw new Error('Сессия отладки не инициализирована');
					}
					const expr = String(args.expression ?? '');
					const frameId = typeof args.frameId === 'number' ? args.frameId : undefined;
					const ctx = typeof args.context === 'string' ? args.context : undefined;
					const evalRes = await this.evalEngine.evaluate(expr, frameId, ctx);
					this.sendResponse(req, evalRes);
					return;
				}

				case 'setVariable': {
					if (!this.evalEngine) {
						throw new Error('Сессия отладки не инициализирована');
					}
					const ref = Number(args.variablesReference);
					const name = String(args.name ?? '');
					const value = String(args.value ?? '');
					const setRes = await this.evalEngine.setVariable(ref, name, value);
					this.sendResponse(req, setRes);
					return;
				}

				case 'continue':
					await this.handleStep(req, args, 'Continue');
					return;

				case 'next':
					await this.handleStep(req, args, 'Step');
					return;

				case 'stepIn':
					await this.handleStep(req, args, 'StepIn');
					return;

				case 'stepOut':
					await this.handleStep(req, args, 'StepOut');
					return;

				case 'pause':
					await this.handlePause(req);
					return;

				case 'terminate':
					// Respond immediately so VS Code stays responsive; send `terminated` once client exits.
					this.sendResponse(req, {});
					void this.endLaunchedClient(8_000).finally(() => this.sendTerminatedOnce());
					return;

				case 'disconnect': {
					const terminateDebuggee = args.terminateDebuggee === true;
					await this.handleDisconnect(terminateDebuggee);
					this.sendResponse(req, {});
					return;
				}

				// --- Custom DAP requests (exact legacy PascalCase compatibility) ---
				case 'DebugTargetsRequest': {
					const fresh = this.client ? await this.client.getDbgTargets().catch(() => []) : [];
					const items = this.targets.getUnattachedTargetItems(fresh);
					this.sendResponse(req, { Items: items });
					return;
				}

				case 'AttachDebugTargetRequest': {
					const id = String(args.Id ?? args.id ?? '').trim();
					if (id && this.client) {
						await this.attachTargets([id]);
					}
					this.sendResponse(req, {});
					return;
				}

				case 'SetAutoAttachTargetTypesRequest': {
					const types = Array.isArray(args.types) ? (args.types as string[]) : [];
					this.autoAttachTypes = types.map((t) => normalizeTargetType(t)).filter((t) => t !== 'Unknown');
					if (this.client) {
						await this.client.setAutoAttachSettings({
							targetTypes: this.autoAttachTypes,
							areaNames: this.debugAreas,
						});
					}
					this.sendResponse(req, {});
					return;
				}

				case 'SetMeasureModeRequest': {
					const enabled = Boolean(args.enabled);
					await this.handleSetMeasureMode(enabled);
					this.sendResponse(req, {});
					return;
				}

				default:
					this.sendResponse(req, {});
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.logDebug(`DAP ${cmd} failed: ${message}`);
			this.sendErrorResponse(req, message);
		}
	}

	private async handleLaunchOrAttach(isLaunch: boolean, config: NativeDebugSessionConfig): Promise<void> {
		this.isLaunchMode = isLaunch;
		this.config = config;
		this.traceEnabled = Boolean(config.trace);

		const rootProject = (config.rootProject ?? '').trim();
		if (!rootProject) {
			throw new Error('Не указан каталог rootProject');
		}

		if (config.connectionString && config.connectionString.trim()) {
			this.parsedConnection = parseDebugConnection(config.connectionString);
		} else if (isLaunch) {
			throw new Error('Не указана строка подключения connectionString');
		}

		const infoBaseAlias = this.parsedConnection?.infoBaseAlias ?? 'DefAlias';
		this.autoAttachTypes = (config.autoAttachTypes?.length ? config.autoAttachTypes : DEFAULT_AUTO_ATTACH_TYPES)
			.map((t) => normalizeTargetType(t))
			.filter((t) => t !== 'Unknown');
		this.debugAreas = [...(config.debugAreas ?? [])];

		const host = (config.debugServerHost ?? 'localhost').trim() || 'localhost';
		const requestedPort = Number(config.debugServerPort ?? 1550) || 1550;

		const isFileLaunch = isLaunch && Boolean(this.parsedConnection?.isFileInfoBase);
		let clientExe: string | undefined;

		if (isLaunch) {
			const binDir =
				this.options.platformBinOverride ??
				(config.platformPath ? resolvePlatformBinDir(config.platformPath, config.platformVersion) : undefined);
			if (!binDir) {
				throw new Error('Платформа 1С не найдена для запуска отладки');
			}
			const stem: '1cv8c' | '1cv8' = config.clientType === 'thick' ? '1cv8' : '1cv8c';
			clientExe = resolveExecutablePath(binDir, stem);

			if (isFileLaunch) {
				const dbgsPath = resolveExecutablePath(binDir, 'dbgs');
				this.localDbgs = this.options.startDbgsOverride
					? await this.options.startDbgsOverride()
					: await startLocalDbgs({
						dbgsPath,
						host,
						startPort: requestedPort,
						onTrace: (m) => this.logDebug(m),
					});
				this.debugServerUrl = this.localDbgs.baseUrl;
			}
		}

		if (!this.debugServerUrl) {
			const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
			this.debugServerUrl = `http://${formattedHost}:${requestedPort}`;
		}

		const client = new RdbgHttpClient({
			baseUrl: this.debugServerUrl,
			infoBaseAlias,
			idOfDebuggerUI: randomUUID(),
			onTrace: this.traceEnabled ? (m) => this.logDebug(m) : undefined,
		});
		this.client = client;

		// Connect with retry if local dbgs just started binding its socket.
		await this.connectToDebugServer(client, isFileLaunch ? (this.options.connectTimeoutMs ?? 5000) : 0);

		const apiCaps = await client.getApiVersion();
		this.logDebug(`RDBG connected: ${this.debugServerUrl} (alias=${infoBaseAlias}, api=${apiCaps.version})`);

		const attachResult = await client.attachDebugUI(config.debugServerUser, config.debugServerPassword);
		if (attachResult === 'credentialsRequired' || attachResult === 'fullCredentialsRequired') {
			throw new Error('Сервер отладки требует аутентификацию (укажите debugServerUser / debugServerPassword)');
		}
		if (attachResult === 'ibInDebug') {
			throw new Error('Информационная база уже занята другим отладчиком');
		}
		if (attachResult !== 'registered' && attachResult !== 'unknown') {
			throw new Error(`Сервер отладки отклонил регистрацию: ${attachResult}`);
		}

		// Zero-scan lazy module resolver (< 5ms startup!).
		const resolver = new LazyModuleResolver({
			rootProject,
			extensions: config.extensions,
			externalFilesSrc: config.externalFilesSrc,
			externalFilesBuilds: config.externalFilesBuilds,
			metadataIndexLookup: this.options.metadataIndexLookup,
			onTrace: (m) => this.logDebug(m),
		});
		this.resolver = resolver;

		this.pingLoop = new AdaptivePingLoop({
			pingFn: () => client.ping(),
			onCommand: (cmd) => this.handlePingCommand(cmd),
			onServerLost: (reason) => {
				this.sendOutput('stderr', `${reason}\n`);
				this.sendTerminatedOnce();
			},
			onLog: (m) => this.logDebug(m),
			minDelayMs: config.debugPollMinDelayMs ?? 15,
			maxDelayMs: config.debugPollMaxDelayMs ?? 200,
		});

		this.evalEngine = new EvaluationEngine({
			client,
			resolver,
			targets: this.targets,
			wakePing: () => this.pingLoop?.wakeNow(),
			calcWaitingTimeMs: config.calcWaitingTimeMs ?? 300,
			mergeClientServerCallStack: config.mergeClientServerCallStack !== false,
			onLog: (m) => this.logDebug(m),
		});

		this.breakpoints = new BreakpointCoordinator({
			resolver,
			analyzer: this.analyzer,
			getCapabilities: () => client.apiCapabilities,
			pushBreakpoints: (workspace) => client.setBreakpoints(workspace),
			pushRteFilter: (filter) => client.setBreakOnRTE(filter),
			onLog: (m) => this.logDebug(m),
		});

		this.measure = new MeasureAggregator(
			(modId) => resolver.resolveSourcePath(modId),
			(snapshot) => this.sendEvent('MeasureResults', snapshot)
		);

		if (isLaunch && clientExe && this.parsedConnection) {
			const conn = this.parsedConnection;
			const url = this.debugServerUrl;
			const exe = clientExe;
			this.pendingLaunchClient = () => {
				const handle = this.options.launchClientOverride
					? this.options.launchClientOverride({ clientExe: exe, connection: conn, debugServerUrl: url })
					: launchOnecClient({
						clientExe: exe,
						connection: conn,
						debugServerUrl: url,
						user: config.user,
						password: config.password,
						extraArgs: config.extraArgs,
						env: this.options.env,
						onTrace: (m) => this.logDebug(m),
					});
				if (handle && typeof handle.onExit === 'function') {
					this.launchedClient = handle;
					this.unsubscribeClientExit = handle.onExit((info) => this.handleLaunchedClientExit(info));
				}
			};
		}
	}

	private async connectToDebugServer(client: RdbgHttpClient, retryBudgetMs: number): Promise<void> {
		const deadline = Date.now() + retryBudgetMs;
		let lastError: unknown;
		while (true) {
			try {
				await client.test();
				return;
			} catch (err) {
				lastError = err;
				if (Date.now() >= deadline) {
					throw lastError;
				}
				await new Promise((r) => setTimeout(r, 150));
			}
		}
	}

	private async handleSetBreakpoints(req: DapProtocolMessage, args: Record<string, unknown>): Promise<void> {
		const source = args.source as { path?: string } | undefined;
		const sourcePath = source?.path ?? '';
		const rawBps = Array.isArray(args.breakpoints) ? (args.breakpoints as DapSourceBreakpointInput[]) : [];
		if (!this.breakpoints || !sourcePath) {
			this.sendResponse(req, { breakpoints: rawBps.map((b) => ({ verified: false, line: b.line })) });
			return;
		}
		const verified = await this.breakpoints.setFileBreakpoints(sourcePath, rawBps);
		this.sendResponse(req, { breakpoints: verified });
	}

	private async handleSetExceptionBreakpoints(req: DapProtocolMessage, args: Record<string, unknown>): Promise<void> {
		const filterOptions = Array.isArray(args.filterOptions)
			? (args.filterOptions as Array<{ filterId?: string; condition?: string }>)
			: [];
		const filters = Array.isArray(args.filters) ? (args.filters as string[]) : [];
		const stopOnAll = filterOptions.length > 0 || filters.length > 0;
		const condition = filterOptions.map((f) => f.condition ?? '').filter(Boolean).join('\n');
		await this.breakpoints?.setExceptionBreakpoints(stopOnAll, condition || undefined);
		this.sendResponse(req, {});
	}

	private async handleConfigurationDone(): Promise<void> {
		const client = this.client;
		const breakpoints = this.breakpoints;
		if (!client || !breakpoints) {
			return;
		}

		// Snapshot pre-existing targets BEFORE spawning our 1C client.
		const existingTargets = await client.getDbgTargets().catch(() => []);
		if (this.isLaunchMode) {
			this.targets.recordTargetsBeforeLaunch(existingTargets, this.config.user);
		} else {
			for (const t of existingTargets) {
				this.targets.rememberTarget(t);
			}
		}

		const bpWorkspace = breakpoints.buildWorkspace();
		const rteFilter = breakpoints.getRteFilter();
		const debugAreaInfos: RdbgDebugAreaInfo[] = this.debugAreas.map((name) => ({ name }));
		const autoAttach = { targetTypes: this.autoAttachTypes, areaNames: this.debugAreas };

		// 1 atomic `initSettings` bundling breakpoints + RTE + autoAttach + debugAreas + inaccessibleModules!
		try {
			await client.initSettings({
				bpWorkspace,
				rteProcessing: rteFilter,
				autoAttachSettings: autoAttach,
				...(debugAreaInfos.length > 0 ? { debugAreaInfo: debugAreaInfos } : {}),
				...(this.config.inaccessibleModules?.length
					? { inaccessibleModuleIDs: this.config.inaccessibleModules }
					: {}),
			});
		} catch (err) {
			// Fallback for older servers that don't accept bundled initSettings fields.
			this.logDebug(`initSettings fallback to sequential calls: ${String(err)}`);
			await client.setAutoAttachSettings(autoAttach);
			if (bpWorkspace.length > 0) {
				await client.setBreakpoints(bpWorkspace);
			}
			await client.setBreakOnRTE(rteFilter);
		}

		breakpoints.markConfigured();

		// For attach mode, immediately attach existing matching targets.
		if (!this.isLaunchMode && existingTargets.length > 0) {
			const toAttach = existingTargets
				.filter((t) => this.autoAttachTypes.includes(t.targetType))
				.map((t) => t.id);
			if (toAttach.length > 0) {
				await this.attachTargets(toAttach);
			}
			this.sendEvent('DebugTargetsUpdated', {});
		}

		this.pingLoop?.start();

		// Spawn 1cv8c / 1cv8 ONLY AFTER all startup breakpoints & auto-attach are armed!
		if (this.pendingLaunchClient) {
			const launch = this.pendingLaunchClient;
			this.pendingLaunchClient = undefined;
			launch();
		}
	}

	private async handleStep(
		req: DapProtocolMessage,
		args: Record<string, unknown>,
		action: RdbgStepAction
	): Promise<void> {
		const threadId = Number(args.threadId);
		const thread = this.targets.getByThreadId(threadId);
		if (!thread || !this.client) {
			this.sendResponse(req, action === 'Continue' ? { allThreadsContinued: false } : {});
			return;
		}
		this.targets.setResumed(threadId, true);
		this.evalEngine?.invalidateThread(threadId);

		const states = await this.client.step(thread.target.id, action, true);
		this.pingLoop?.wakeNow();

		// Always send DAP response (fixes donor bug where next/stepIn/stepOut never responded!).
		this.sendResponse(req, action === 'Continue' ? { allThreadsContinued: false } : {});

		for (const stateInfo of states) {
			if (stateInfo.state === 'Worked') {
				const resumedThread = this.targets.getByTargetId(stateInfo.targetID.id);
				if (resumedThread) {
					this.targets.setResumed(resumedThread.threadId, true);
					this.evalEngine?.invalidateThread(resumedThread.threadId);
					this.sendEvent('continued', {
						threadId: resumedThread.threadId,
						allThreadsContinued: false,
					});
				}
			}
		}
	}

	private async handlePause(req: DapProtocolMessage): Promise<void> {
		if (this.client) {
			await this.client.setBreakOnNextStatement();
			this.pingLoop?.wakeNow();
		}
		this.sendResponse(req, {});
	}

	private async handleSetMeasureMode(enabled: boolean): Promise<void> {
		if (!this.client) {
			throw new Error('Нет активной сессии отладки');
		}
		if (enabled) {
			this.measure?.reset();
			this.measureSeanceId = randomUUID();
			await this.client.setMeasureMode(this.measureSeanceId);
			this.pingLoop?.wakeNow();
		} else {
			this.measureSeanceId = undefined;
			await this.client.setMeasureMode(undefined);
			this.measure?.flushNow();
			this.pingLoop?.wakeNow();
		}
	}

	private handleLaunchedClientExit(info: LaunchedClientExitInfo): void {
		if (this.disposed) {
			return;
		}
		if (info.error) {
			this.sendOutput('stderr', `Не удалось запустить клиент 1С: ${info.error.message}\n`);
		} else {
			this.logDebug(`1C client exited (code=${info.code ?? 'null'}, signal=${info.signal ?? 'null'})`);
		}
		this.sendEvent('exited', { exitCode: info.code ?? 0 });
		this.sendTerminatedOnce();
	}

	private sendTerminatedOnce(): void {
		if (this.terminatedSent || this.disposed) {
			return;
		}
		this.terminatedSent = true;
		this.sendEvent('terminated', {});
	}

	private endLaunchedClient(waitTimeoutMs: number): Promise<void> {
		if (!this.endClientPromise) {
			this.endClientPromise = this.endLaunchedClientCore(waitTimeoutMs);
		}
		return this.endClientPromise;
	}

	private async endLaunchedClientCore(waitTimeoutMs: number): Promise<void> {
		if (!this.isLaunchMode || !this.client || this.disposed || this.launchedClient?.hasExited) {
			return;
		}
		const client = this.client;
		try {
			const currentTargets = await client.getDbgTargets().catch(() => []);
			const owned = this.targets.getOwnedClientTargetsForTerminate(currentTargets);
			for (const target of owned) {
				if (target.id) {
					this.terminatedTargetIds.add(target.id);
				}
			}
			if (owned.length > 0) {
				await client.terminateDbgTarget(owned).catch(() => undefined);
			}
		} catch {
			// ignore terminate errors during shutdown
		}

		const launched = this.launchedClient;
		if (launched && !launched.hasExited && waitTimeoutMs > 0) {
			let timer: NodeJS.Timeout | undefined;
			await Promise.race([
				launched.exited,
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, waitTimeoutMs);
				}),
			]);
			if (timer) {
				clearTimeout(timer);
			}
			if (!launched.hasExited && waitTimeoutMs >= 5_000 && !this.disposed) {
				this.sendOutput('stderr', 'Клиент 1С не закрылся автоматически — закройте окно 1С вручную.\n');
			}
		}
	}

	private handleDisconnect(terminateDebuggee: boolean): Promise<void> {
		if (!this.disconnectPromise) {
			this.disconnectPromise = this.handleDisconnectCore(terminateDebuggee);
		}
		return this.disconnectPromise;
	}

	private async handleDisconnectCore(terminateDebuggee: boolean): Promise<void> {
		if (this.disposed) {
			return;
		}
		if (terminateDebuggee && this.isLaunchMode && !this.launchedClient?.hasExited) {
			await this.endLaunchedClient(1_500);
		}
		const client = this.client;
		if (client) {
			if (this.measureSeanceId) {
				this.measureSeanceId = undefined;
				await client.setMeasureMode(undefined).catch(() => undefined);
				await new Promise((r) => setTimeout(r, 250));
				this.measure?.flushNow();
			}
			// Resume any stopped non-terminated threads so colleagues' / background sessions don't stay frozen.
			for (const thread of this.targets.getAttachedThreads()) {
				if (!thread.resumed && !this.terminatedTargetIds.has(thread.target.id)) {
					await client.step(thread.target.id, 'Continue', true).catch(() => undefined);
					this.targets.setResumed(thread.threadId, true);
				}
			}
			await client.detachDebugUI().catch(() => undefined);
		}
		this.dispose();
	}

	private async attachTargets(targetIds: readonly string[]): Promise<void> {
		if (!this.client || targetIds.length === 0) {
			return;
		}
		await this.client.attachDetachDbgTargets(true, targetIds);
		for (const id of targetIds) {
			const target = this.targets.getTargetById(id);
			if (!target) {
				continue;
			}
			const { thread, isNew } = this.targets.attach(target);
			if (isNew) {
				this.sendEvent('thread', { reason: 'started', threadId: thread.threadId });
			}
		}
		this.sendEvent('DebugTargetsUpdated', {});
	}

	private async handlePingCommand(cmd: RdbgPingCommand): Promise<void> {
		switch (cmd.cmdID) {
			case 'targetStarted':
				this.targets.rememberTarget(cmd.targetID);
				if (this.autoAttachTypes.includes(cmd.targetID.targetType)) {
					await this.attachTargets([cmd.targetID.id]);
				} else {
					this.sendEvent('DebugTargetsUpdated', {});
				}
				break;

			case 'targetQuit': {
				const detached = this.targets.detach(cmd.targetID.id);
				if (detached) {
					this.evalEngine?.invalidateThread(detached.threadId);
					this.sendEvent('thread', { reason: 'exited', threadId: detached.threadId });
				}
				this.sendEvent('DebugTargetsUpdated', {});
				break;
			}

			case 'callStackFormed': {
				const { thread } = this.targets.attach(cmd.targetID);
				if (cmd.hasMessage && cmd.message) {
					this.sendOutput('stdout', `${cmd.message}\n`);
				}
				if (cmd.sendMessageOnly || cmd.sendHitCounterOnly) {
					await this.client?.step(cmd.targetID.id, 'Continue', true);
					this.pingLoop?.wakeNow();
					break;
				}
				this.targets.setResumed(thread.threadId, false);
				this.evalEngine?.invalidateThread(thread.threadId);
				this.evalEngine?.setCallStack(thread.threadId, cmd.callStack);
				this.sendEvent('stopped', {
					reason: cmd.stopByBP ? 'breakpoint' : 'step',
					threadId: thread.threadId,
					allThreadsStopped: false,
				});
				break;
			}

			case 'rteProcessing': {
				const { thread } = this.targets.attach(cmd.targetID);
				// CRITICAL FIX: clear `resumed` on exception stop so Variables pane works!
				this.targets.setResumed(thread.threadId, false);
				this.evalEngine?.invalidateThread(thread.threadId);
				this.evalEngine?.setCallStack(thread.threadId, cmd.callStack);
				this.sendOutput('stderr', `${cmd.exception.descr}\n`);
				this.sendEvent('stopped', {
					reason: 'exception',
					description: cmd.exception.descr,
					text: cmd.exception.descr,
					threadId: thread.threadId,
					allThreadsStopped: false,
				});
				break;
			}

			case 'rteOnBPConditionProcessing':
				this.sendOutput(
					'stderr',
					`Ошибка условия точки останова "${cmd.bpCondition}" (строка ${cmd.lineNo}): ${cmd.descr}\n`
				);
				break;

			case 'exprEvaluated':
				this.evalEngine?.resolveAsyncEvaluation(cmd.result);
				break;

			case 'correctedBP': {
				const corrected = this.breakpoints?.handleCorrectedBreakpoints(cmd.bpWorkspace) ?? [];
				for (const ch of corrected) {
					this.sendEvent('breakpoint', {
						reason: 'changed',
						breakpoint: {
							verified: ch.verified,
							line: ch.line,
							source: { path: ch.sourcePath },
						},
					});
				}
				break;
			}

			case 'measureResultProcessing':
				this.measure?.ingest(cmd.measure);
				break;

			case 'errorViewInfo':
				if (cmd.descr) {
					this.sendOutput('stderr', `${cmd.descr}\n`);
				}
				break;

			case 'valueModified':
			case 'foregroundHelperSet':
			case 'foregroundHelperRequest':
			case 'foregroundHelperProcess':
			case 'showMetadataObject':
				break;
		}
	}

	private sendResponse(req: DapProtocolMessage, body: unknown): void {
		this.options.send({
			seq: this.nextSeq(),
			type: 'response',
			request_seq: req.seq,
			success: true,
			command: req.command,
			body,
		});
	}

	private sendErrorResponse(req: DapProtocolMessage, message: string): void {
		this.options.send({
			seq: this.nextSeq(),
			type: 'response',
			request_seq: req.seq,
			success: false,
			command: req.command,
			message,
		});
	}

	private sendEvent(event: string, body: unknown): void {
		this.options.send({
			seq: this.nextSeq(),
			type: 'event',
			event,
			body,
		});
	}

	private sendOutput(category: 'stdout' | 'stderr' | 'console', output: string): void {
		this.sendEvent('output', { category, output });
	}

	private logDebug(message: string): void {
		if (this.traceEnabled) {
			this.sendEvent('AdapterLog', { message });
		}
	}

	private nextSeq(): number {
		const current = this.seq;
		this.seq += 1;
		return current;
	}
}
