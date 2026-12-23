/**
 * Единая полноразмерная консоль администрирования кластеров 1С (`1C-AGY Cluster Studio`).
 *
 * Заменяет разрозненные донорские панели (`connectionsEditor`, `activityPanel`, `propertiesPanel`,
 * `infobaseCredentialsPick`) одним современным рабочим пространством на токенах `1C-AGY Studio UI`:
 * - Workbench Header с переключением сервера/кластера, живым статусом RAS и 1-клик запуском локального RAS;
 * - кликабельная KPI-полоса (серверы, базы, сеансы, соединения, блокировки, процессы/RAM);
 * - 6 вкладок: Базы, Сеансы, Соединения и блокировки, Инфраструктура, Подключения и RAS, Учётные данные;
 * - встроенный мгновенный Binding Drawer 2.0 (SWR-кэш + фоновый опрос + мульти-чекбоксы + дефолт кластера);
 * - правый Slide-Over Drawer свойств всех типов объектов.
 */

import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	agyUiThemeHtmlAttrs,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { readInfobases } from '../../shared/infobaseList';
import { logger } from '../../shared/logger';
import { notifyQuiet } from '../../shared/notify';
import { projectPlatformRoots } from '../../shared/platformSettings';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/webviewTemplate';
import { currentRoot } from '../../shared/workspaceProjects';
import { registerFormPanel } from '../editors/formPanels';
import {
	activityColumns,
	activityCsv,
	buildActivityRows,
	type ActivityKind,
	type ActivityRow,
} from './activityTable';
import {
	adminSections,
	toAdminForm,
	toAdminRegistration,
	validateAdminForm,
} from './adminProperties';
import {
	buildClusterChange,
	CLUSTER_SECTIONS,
	toClusterForm,
	validateClusterForm,
} from './clusterProperties';
import type { ClusterService } from './clusterService';
import type { ConnectionStore } from './connectionStore';
import {
	CREDENTIAL_ROLE_COLORS,
	validateCredentialSetInput,
	type ClusterCredentialStore,
	type CredentialRole,
} from './credentials';
import {
	buildBindingCandidates,
	extractEnvInfobaseCredentialCandidate,
	isInfobaseRejection,
	resolveDraftCredentialPassword,
	type BatchClusterTarget,
	type BatchInfobaseTarget,
} from './engine/clusterCredentialsCore';
import { mapParallel } from './engine/clusterTransport';
import {
	isBlankConnectionDraft,
	isBlankSetDraft,
	toConnectionDraft,
	toCredentialSetDraft,
	validateConnectionDraft,
	type ConnectionDraft,
	type CredentialSetDraft,
	type EditorTarget,
} from './engine/clusterValidationCore';
import {
	buildInfobaseChange,
	INFOBASE_SECTIONS,
	isEmptyInfobaseChange,
	toInfobaseForm,
	validateInfobaseForm,
} from './infobaseProperties';
import {
	toInfobaseState,
	type AdminInfo,
	type ClusterConnection,
	type ClusterInfo,
	type InfobaseInfo,
	type InfobaseState,
	type ManagerInfo,
	type ProcessInfo,
	type RasConnectionMode,
	type ServerInfo,
} from './model';
import {
	readonlySections,
	toReadonlyValues,
	type ReadonlyCardKind,
} from './objectCards';
import { confirmAction, confirmSessionAction, promptInfobaseDropMode, promptSessionLock } from './prompts';
import {
	unappliedFields,
	type PropertySection,
	type PropertyValues,
} from './propertiesForm';
import { formatRacDate, type InfobaseDropMode } from './racArgs';
import { describeRacNotFound, findRac, findRas, listRacVersions } from './racLocator';
import {
	DEFAULT_RAGENT_PORT,
	DEFAULT_RAS_PORT,
	evaluateConnectionRasStatus,
	extractServersFromInfobases,
	inferRagentPort,
	isLikelyRagentPort,
	isLocalHost,
	probeTcpPort,
	resolveConnectionEndpoints,
	suggestRasPort,
	type DiagnosticStepResult,
	type RasManager,
	type RasOwnershipStatus,
} from './rasManager';
import {
	buildServerChange,
	SERVER_SECTIONS,
	toServerForm,
	validateServerForm,
} from './serverProperties';
import { readClustersSettings } from './settings';

const log = logger.scope('clusters');

export type StudioTab =
	| 'infobases'
	| 'sessions'
	| 'connectionsLocks'
	| 'infra'
	| 'connections'
	| 'credentials';

export type InspectTarget =
	| { kind: 'cluster'; connectionId: string; clusterId: string }
	| { kind: 'server'; connectionId: string; clusterId: string; serverId: string; title?: string }
	| { kind: 'infobase'; connectionId: string; clusterId: string; infobaseId: string; infobaseName?: string }
	| { kind: 'process'; connectionId: string; clusterId: string; processId: string; title?: string }
	| { kind: 'manager'; connectionId: string; clusterId: string; managerId: string; title?: string }
	| { kind: 'session'; connectionId: string; clusterId: string; sessionId: string; title?: string }
	| { kind: 'connection'; connectionId: string; clusterId: string; connectionItemId: string; title?: string }
	| { kind: 'admin'; connectionId: string; clusterId?: string; admin?: AdminInfo };

export interface ClusterStudioOpenOptions {
	tab?: StudioTab;
	subTab?: 'connections' | 'locks';
	connectionId?: string;
	clusterId?: string;
	infobaseId?: string;
	infobaseName?: string;
	target?: EditorTarget;
	inspect?: InspectTarget;
	hostHint?: string;
}

interface ActiveInspectorState {
	key: string;
	title: string;
	subtitle: string;
	sections: PropertySection[];
	baseline: PropertyValues;
	loaded: boolean;
	target: InspectTarget;
	readonly?: boolean;
}

interface BindingDrawerMessage {
	type: 'applyBindings';
	setId: string;
	mode: 'infobase' | 'cluster';
	infobaseTargets?: BatchInfobaseTarget[];
	clusterTargets?: BatchClusterTarget[];
	defaultClusterTargets?: Array<{ connectionId: string; clusterId: string; connectionName: string; clusterName: string; enabled: boolean }>;
	defaultConnectionTargets?: Array<{ connectionId: string; connectionName: string; enabled: boolean }>;
}

type StudioIncomingMessage =
	| { type: 'ready' }
	| { type: 'refreshAll'; force?: boolean }
	| { type: 'switchTab'; tab: StudioTab; subTab?: 'connections' | 'locks' }
	| { type: 'selectContext'; connectionId: string; clusterId?: string; force?: boolean }
	| { type: 'setAutoRefreshInterval'; seconds: number }
	| { type: 'loadActivity'; subTab?: 'connections' | 'locks'; force?: boolean }
	| { type: 'loadInfobaseStatusesAll' }
	| { type: 'lockSessions'; infobaseId: string; infobaseName: string }
	| { type: 'unlockSessions'; infobaseId: string; infobaseName: string }
	| { type: 'lockJobs'; infobaseId: string; infobaseName: string }
	| { type: 'unlockJobs'; infobaseId: string; infobaseName: string }
	| { type: 'terminateInfobaseSessions'; infobaseId: string; infobaseName: string }
	| { type: 'dropInfobase'; infobaseId: string; infobaseName: string }
	| { type: 'assignInfobaseSetInline'; infobaseId: string; infobaseName: string; setId: string }
	| { type: 'terminateSession'; id: string; label: string }
	| { type: 'interruptSession'; id: string; label: string }
	| { type: 'terminateMany'; ids: string[] }
	| { type: 'disconnectConnection'; id: string; processId: string; label: string }
	| { type: 'disconnectMany'; items: Array<{ id: string; processId: string }> }
	| { type: 'copyCsv'; kind: ActivityKind; rows: ActivityRow[] }
	| { type: 'turnOffProcess'; processId: string; label: string }
	| { type: 'removeAdmin'; clusterId?: string; name: string }
	| { type: 'openInspector'; target: InspectTarget }
	| { type: 'closeInspector' }
	| { type: 'saveInspector'; data: PropertyValues }
	| { type: 'reloadInspector' }
	| { type: 'grantInspectorAccess'; setId?: string; name?: string; user?: string; password?: string }
	| { type: 'revokeInspectorAccess' }
	| { type: 'saveConnection'; data: ConnectionDraft }
	| { type: 'deleteConnection'; id: string }
	| { type: 'checkConnection'; data: ConnectionDraft }
	| { type: 'importServersFromV8i' }
	| { type: 'startLocalRas'; connectionId?: string; host?: string; port?: number; rasMode?: RasConnectionMode; ragentHost?: string; ragentPort?: number; platformVersion?: string }
	| { type: 'stopLocalRas'; port?: number }
	| { type: 'suggestFreeRasPort'; preferredPort?: number; excludeConnectionId?: string }
	| { type: 'saveSet'; data: CredentialSetDraft }
	| { type: 'deleteSet'; id: string }
	| { type: 'checkSet'; data: CredentialSetDraft }
	| { type: 'checkAllSets' }
	| { type: 'importSetFromEnv' }
	| { type: 'openBindingDrawer'; setId: string; mode: 'infobase' | 'cluster' }
	| { type: 'refreshBindingTopology' }
	| BindingDrawerMessage
	| { type: 'unbindInfobase'; connectionId: string; infobaseId: string; setId: string }
	| { type: 'unbindCluster'; connectionId: string; clusterId: string; setId: string }
	| { type: 'unbindDefault'; connectionId: string; clusterId?: string; setId: string }
	| { type: 'unbindServerAgent'; connectionId: string; setId: string }
	| { type: 'error'; message: string };

interface InfobaseRowView {
	id: string;
	name: string;
	descr: string;
	state?: InfobaseState;
	boundSetId?: string;
	boundSetName?: string;
	boundSource?: 'explicit' | 'clusterDefault' | 'connectionDefault';
	hasStatus: boolean;
}

export class ClusterStudioPanel {
	private panel: vscode.WebviewPanel | undefined;
	private themeSubscription: vscode.Disposable | undefined;
	private autoRefreshTimer: NodeJS.Timeout | undefined;
	private autoRefreshSeconds = 0;

	private activeTab: StudioTab = 'infobases';
	private activeSubTab: 'connections' | 'locks' = 'connections';
	private activeConnectionId: string | undefined;
	private activeClusterId: string | undefined;
	private activeFilterInfobaseId: string | undefined;
	private activeEditorTarget: EditorTarget | undefined;

	private cachedClustersByConn = new Map<string, ClusterInfo[]>();
	private cachedInfobasesByCluster = new Map<string, InfobaseInfo[]>();
	private rasStatusByConn = new Map<string, RasOwnershipStatus>();
	private rasConflictByConn = new Map<string, string>();
	private inspector: ActiveInspectorState | undefined;
	private bindingDrawerSetId: string | undefined;
	private onDidChangeState: () => void = () => undefined;

	constructor(
		private readonly store: ConnectionStore,
		private readonly credentials: ClusterCredentialStore,
		private readonly service: ClusterService,
		private readonly extensionUri: vscode.Uri,
		private readonly rasManager?: RasManager
	) {}

	setOnDidChangeState(listener: () => void): void {
		this.onDidChangeState = listener;
	}

	isVisible(): boolean {
		return Boolean(this.panel?.visible);
	}

	getActiveConnectionId(): string | undefined {
		return this.activeConnectionId;
	}

	async open(options: ClusterStudioOpenOptions = {}): Promise<void> {
		if (!this.panel) {
			this.panel = vscode.window.createWebviewPanel(
				'1cClusterStudio',
				'Консоль кластеров 1С',
				vscode.ViewColumn.Active,
				{
					enableScripts: true,
					retainContextWhenHidden: true,
					localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'resources', 'webview')],
				}
			);
			this.panel.webview.html = await buildHtml(this.panel.webview, this.extensionUri);
			registerFormPanel(this.panel);
			this.themeSubscription?.dispose();
			this.themeSubscription = onDidChangeAnyTheme((uiTheme) => {
				this.post({ type: 'agyThemeChanged', uiTheme });
			});
			this.panel.webview.onDidReceiveMessage((msg: StudioIncomingMessage) => {
				void this.handleMessage(msg).catch((err) => {
					log.warn(`ошибка обработки сообщения Cluster Studio: ${err instanceof Error ? err.message : String(err)}`);
				});
			});
			this.panel.onDidDispose(() => {
				this.stopAutoRefreshTimer();
				this.themeSubscription?.dispose();
				this.themeSubscription = undefined;
				this.panel = undefined;
				this.inspector = undefined;
			});
		} else {
			this.panel.reveal(vscode.ViewColumn.Active);
		}

		// Разрешаем контекст открытия
		if (options.hostHint && !options.connectionId) {
			const hint = options.hostHint.trim().toLowerCase();
			const match = this.store.list().find(
				(c) =>
					c.host.trim().toLowerCase() === hint ||
					(c.ragentHost?.trim().toLowerCase() ?? '') === hint
			);
			if (match) {
				this.activeConnectionId = match.id;
			}
		}
		if (options.connectionId) {
			this.activeConnectionId = options.connectionId;
		}
		if (!this.activeConnectionId || !this.store.get(this.activeConnectionId)) {
			this.activeConnectionId = this.store.list()[0]?.id;
		}
		if (options.clusterId) {
			this.activeClusterId = options.clusterId;
		}
		if (options.infobaseId !== undefined) {
			this.activeFilterInfobaseId = options.infobaseId || undefined;
		}
		if (options.subTab) {
			this.activeSubTab = options.subTab;
		}
		if (options.target) {
			this.activeEditorTarget = options.target;
			if (!options.tab) {
				this.activeTab = options.target.kind === 'set' ? 'credentials' : 'connections';
			}
		}
		if (options.tab) {
			this.activeTab = options.tab;
		}
		if (this.store.isEmpty() && !options.tab) {
			this.activeTab = 'connections';
		}

		this.post({ type: 'agyThemeChanged', uiTheme: readAgyUiThemeConfig() });
		await this.pushBaseState();
		if (this.activeConnectionId) {
			await this.loadActiveContextData(false);
		}
		if (options.inspect) {
			await this.openInspector(options.inspect);
		}
	}

	/** Внешнее обновление панели (из сайдбара, команд или автообновления). */
	async refresh(options: { force?: boolean } = {}): Promise<void> {
		if (!this.panel) {
			return;
		}
		await this.pushBaseState();
		if (this.activeConnectionId) {
			await this.loadActiveContextData(options.force === true);
		}
	}

	/** Уведомление об изменении привязок/подключений без сброса открытых фильтров. */
	async notifyExternalChange(): Promise<void> {
		if (!this.panel) {
			return;
		}
		await this.pushBaseState();
	}

	dispose(): void {
		this.stopAutoRefreshTimer();
		this.themeSubscription?.dispose();
		this.themeSubscription = undefined;
		this.panel?.dispose();
		this.panel = undefined;
	}

	private post(payload: Record<string, unknown>): void {
		void this.panel?.webview.postMessage(payload);
	}

	private notifyStateChanged(): void {
		this.onDidChangeState();
	}

	private stopAutoRefreshTimer(): void {
		if (this.autoRefreshTimer) {
			clearInterval(this.autoRefreshTimer);
			this.autoRefreshTimer = undefined;
		}
	}

	private setAutoRefreshInterval(seconds: number): void {
		this.stopAutoRefreshTimer();
		this.autoRefreshSeconds = seconds > 0 ? Math.max(5, seconds) : 0;
		if (this.autoRefreshSeconds > 0) {
			this.autoRefreshTimer = setInterval(() => {
				if (this.panel?.visible && this.activeConnectionId && this.activeTab !== 'connections' && this.activeTab !== 'credentials') {
					void this.loadActiveContextData(true);
				}
			}, this.autoRefreshSeconds * 1000);
		}
		this.post({ type: 'autoRefreshChanged', seconds: this.autoRefreshSeconds });
	}

	private async refreshRasStatuses(): Promise<void> {
		if (!this.rasManager) {
			return;
		}
		const conns = this.store.list();
		const map = await this.rasManager.getPortStatusesBatch(
			conns.map((c) => {
				const ep = resolveConnectionEndpoints(c);
				return { host: ep.rasHost, port: ep.rasPort };
			})
		);
		this.rasStatusByConn.clear();
		this.rasConflictByConn.clear();
		for (const conn of conns) {
			const ep = resolveConnectionEndpoints(conn);
			const key = `${ep.rasHost.trim().toLowerCase()}:${ep.rasPort}`;
			const rawStatus = map.get(key) ?? 'stopped';
			const evaluation = evaluateConnectionRasStatus(conn, rawStatus, this.rasManager);
			this.rasStatusByConn.set(conn.id, evaluation.status);
			if (evaluation.conflict) {
				this.rasConflictByConn.set(conn.id, evaluation.conflict);
			}
		}
	}

	private async buildBaseStatePayload(): Promise<Record<string, unknown>> {
		await this.refreshRasStatuses();
		const conns = this.store.list();
		const connections: Array<
			ConnectionDraft & {
				rasMode: RasConnectionMode;
				ragentHost: string;
				ragentPort: number;
				isLocalRas: boolean;
				rasConflict: string;
				rasStatus: RasOwnershipStatus;
				clusterCount: number;
			}
		> = conns.map((c) => {
			const ep = resolveConnectionEndpoints(c);
			return {
				...toConnectionDraft(c),
				rasMode: ep.rasMode,
				ragentHost: ep.ragentHost,
				ragentPort: ep.ragentPort,
				isLocalRas: ep.isLocalRas,
				rasConflict: this.rasConflictByConn.get(c.id) ?? '',
				clusterSetId: this.credentials.boundConnectionSet(c.id, 'cluster')?.id ?? '',
				agentSetId: this.credentials.boundConnectionSet(c.id, 'agent')?.id ?? '',
				defaultInfobaseSetId: this.credentials.boundDefaultInfobaseSet(c.id, undefined)?.id ?? '',
				rasStatus: this.rasStatusByConn.get(c.id) ?? 'stopped',
				clusterCount: (this.cachedClustersByConn.get(c.id) ?? []).length,
			};
		});

		const sets: Array<CredentialSetDraft & { bindingCount: number }> = [];
		const ibBindings = this.credentials.listBindings();
		const clusterBindings = this.credentials.listClusterBindings();
		const defaultBindings = this.credentials.listDefaultInfobaseBindings();
		const serverBindings = this.credentials.listConnectionBindings().map((b) => ({
			...b,
			connectionName: this.store.get(b.connectionId)?.name ?? b.connectionId,
		}));

		for (const set of this.credentials.list()) {
			const pwd = await this.credentials.password(set.id);
			let count = 0;
			if (set.kind === 'infobase') {
				count = ibBindings.filter((b) => b.setId === set.id).length
					+ defaultBindings.filter((b) => b.setId === set.id).length;
			} else if (set.kind === 'cluster') {
				count = clusterBindings.filter((b) => b.setId === set.id).length
					+ serverBindings.filter((b) => b.setId === set.id && b.role === 'cluster').length;
			} else {
				count = serverBindings.filter((b) => b.setId === set.id && b.role === 'agent').length;
			}
			sets.push({
				...toCredentialSetDraft(set, pwd !== undefined && pwd !== ''),
				bindingCount: count,
			});
		}

		const activeConn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
		const clusters = activeConn ? (this.cachedClustersByConn.get(activeConn.id) ?? []) : [];
		const envCandidate = extractEnvInfobaseCredentialCandidate(currentRoot());

		return {
			type: 'baseState',
			tab: this.activeTab,
			subTab: this.activeSubTab,
			activeConnectionId: this.activeConnectionId ?? '',
			activeClusterId: this.activeClusterId ?? '',
			activeFilterInfobaseId: this.activeFilterInfobaseId ?? '',
			target: this.activeEditorTarget ?? null,
			autoRefreshSeconds: this.autoRefreshSeconds,
			defaultPort: DEFAULT_RAS_PORT,
			versions: listRacVersions(projectPlatformRoots()),
			setColors: CREDENTIAL_ROLE_COLORS,
			connections,
			clusters,
			sets,
			bindings: ibBindings,
			clusterBindings,
			defaultBindings,
			serverBindings,
			hasEnvCandidate: Boolean(envCandidate),
			envCandidateLabel: envCandidate ? `${envCandidate.name} (${envCandidate.user})` : '',
			rasOwnedPorts: conns
				.map((c) => c.port)
				.filter((p, i, arr) => arr.indexOf(p) === i && this.rasManager?.isOwnedPort(p)),
			ownedRasList: this.rasManager?.listOwned() ?? [],
		};
	}

	private async pushBaseState(): Promise<void> {
		this.post(await this.buildBaseStatePayload());
	}

	private async loadActiveContextData(force: boolean): Promise<void> {
		const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
		if (!conn) {
			this.post({ type: 'contextData', ok: false, error: 'Добавьте подключение к серверу администрирования (RAS).' });
			return;
		}
		if (force) {
			this.service.invalidateConnection(conn);
		}
		this.post({ type: 'contextLoading', connectionId: conn.id, clusterId: this.activeClusterId ?? '' });

		const clustersRes = await this.service.listClusters(conn, { force });
		if (!clustersRes.ok) {
			this.cachedClustersByConn.delete(conn.id);
			this.post({
				type: 'contextData',
				ok: false,
				connectionId: conn.id,
				error: clustersRes.failure.message,
				canStartRas: true,
			});
			return;
		}
		const clusters = clustersRes.value;
		this.cachedClustersByConn.set(conn.id, clusters);

		if (clusters.length === 0) {
			this.activeClusterId = undefined;
			this.post({
				type: 'contextData',
				ok: false,
				connectionId: conn.id,
				clusters: [],
				error: 'На сервере администрирования нет кластеров.',
			});
			return;
		}

		if (!this.activeClusterId || !clusters.some((c) => c.id === this.activeClusterId)) {
			this.activeClusterId = clusters[0].id;
		}
		const clusterId = this.activeClusterId;

		// Загружаем параллельно базовый снимок кластера
		const [
			infobasesRes,
			sessionsRes,
			connectionsRes,
			locksRes,
			serversRes,
			processesRes,
			managersRes,
			clusterAdminsRes,
			agentAdminsRes,
		] = await Promise.all([
			this.service.listInfobases(conn, clusterId, { force }),
			this.service.listSessions(conn, clusterId, this.activeFilterInfobaseId, { force }),
			this.service.listConnections(conn, clusterId, { infobaseId: this.activeFilterInfobaseId }, { force }),
			this.service.listLocks(conn, clusterId, this.activeFilterInfobaseId, { force }),
			this.service.listServers(conn, clusterId, { force }),
			this.service.listProcesses(conn, clusterId, undefined, { force }),
			this.service.listManagers(conn, clusterId, { force }),
			this.service.listClusterAdmins(conn, clusterId, { force }),
			this.service.listAgentAdmins(conn, { force }),
		]);

		const infobases = infobasesRes.ok ? infobasesRes.value : [];
		if (infobasesRes.ok) {
			this.cachedInfobasesByCluster.set(`${conn.id}::${clusterId}`, infobases);
		}
		const infobaseNames: Record<string, string> = {};
		for (const ib of infobases) {
			infobaseNames[ib.id] = ib.name;
		}

		// Собираем строки ИБ мгновенно БЕЗ N+1 ожидания
		const infobaseRows: InfobaseRowView[] = infobases
			.map((ib) => {
				const resolved = this.credentials.resolveInfobaseWithSource(conn.id, clusterId, ib.id);
				return {
					id: ib.id,
					name: ib.name,
					descr: ib.descr,
					boundSetId: resolved?.set.id,
					boundSetName: resolved?.set.name,
					boundSource: resolved?.source,
					hasStatus: false,
				};
			})
			.sort((a, b) => a.name.localeCompare(b.name, 'ru'));

		const sessionRows = sessionsRes.ok
			? buildActivityRows(sessionsRes.value.map((s) => s.record), 'sessions', infobaseNames)
			: [];
		const connectionRows = connectionsRes.ok
			? buildActivityRows(connectionsRes.value.map((c) => c.record), 'connections', infobaseNames)
			: [];
		const lockRows = locksRes.ok
			? buildActivityRows(locksRes.value.map((l) => l.record), 'locks', infobaseNames)
			: [];

		const sessionsBlocked = sessionsRes.ok
			? sessionsRes.value.filter((s) => s.blockedByDbms || s.blockedByLs).length
			: 0;
		const totalMemoryBytes = processesRes.ok
			? processesRes.value.reduce((acc, p) => acc + (Number(p.memorySize) || 0), 0)
			: 0;

		const servers: ServerInfo[] = serversRes.ok ? serversRes.value : [];
		const processes: ProcessInfo[] = processesRes.ok ? processesRes.value : [];
		const managers: ManagerInfo[] = managersRes.ok ? managersRes.value : [];
		const clusterAdmins: AdminInfo[] = clusterAdminsRes.ok ? clusterAdminsRes.value : [];
		const agentAdmins: AdminInfo[] = agentAdminsRes.ok ? agentAdminsRes.value : [];

		this.post({
			type: 'contextData',
			ok: true,
			connectionId: conn.id,
			clusterId,
			clusters,
			infobases: infobaseRows,
			infobasesError: infobasesRes.ok ? '' : infobasesRes.failure.message,
			sessionColumns: activityColumns('sessions'),
			sessions: sessionRows,
			sessionsError: sessionsRes.ok ? '' : sessionsRes.failure.message,
			connectionColumns: activityColumns('connections'),
			connections: connectionRows,
			connectionsError: connectionsRes.ok ? '' : connectionsRes.failure.message,
			lockColumns: activityColumns('locks'),
			locks: lockRows,
			locksError: locksRes.ok ? '' : locksRes.failure.message,
			servers,
			processes,
			managers,
			clusterAdmins,
			agentAdmins,
			clusterAdminsError: clusterAdminsRes.ok ? '' : clusterAdminsRes.failure.message,
			agentAdminsError: agentAdminsRes.ok ? '' : agentAdminsRes.failure.message,
			kpi: {
				serversCount: this.store.list().length,
				clustersCount: clusters.length,
				infobasesCount: infobases.length,
				sessionsCount: sessionsRes.ok ? sessionsRes.value.length : 0,
				sessionsBlocked,
				connectionsCount: connectionsRes.ok ? connectionsRes.value.length : 0,
				locksCount: locksRes.ok ? locksRes.value.length : 0,
				processesCount: processes.length,
				totalMemoryBytes,
			},
		});

		// Прогрессивно подгружаем статусы ТОЛЬКО для ИБ, у которых есть учётные данные (без N+1 auth-шторма!)
		if (infobases.length > 0) {
			void this.service.infobaseRecords(
				conn,
				clusterId,
				infobases.map((ib) => ib.id),
				{
					onlyWithCredentials: true,
					force,
					onProgress: (ibId, record) => {
						this.post({
							type: 'infobaseStatusUpdate',
							connectionId: conn.id,
							clusterId,
							infobaseId: ibId,
							state: toInfobaseState(record),
						});
					},
				}
			);
		}
	}

	private async loadAllInfobaseStatuses(): Promise<void> {
		const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
		const clusterId = this.activeClusterId;
		if (!conn || !clusterId) {
			return;
		}
		const ibs = this.cachedInfobasesByCluster.get(`${conn.id}::${clusterId}`) ?? [];
		if (ibs.length === 0) {
			return;
		}
		await this.service.infobaseRecords(
			conn,
			clusterId,
			ibs.map((ib) => ib.id),
			{
				onlyWithCredentials: false,
				force: true,
				onProgress: (ibId, record) => {
					this.post({
						type: 'infobaseStatusUpdate',
						connectionId: conn.id,
						clusterId,
						infobaseId: ibId,
						state: toInfobaseState(record),
					});
				},
			}
		);
	}

	private async openInspector(target: InspectTarget): Promise<void> {
		const conn = this.store.get(target.connectionId);
		if (!conn) {
			return;
		}
		const ep = resolveConnectionEndpoints(conn);
		const subtitle =
			ep.rasMode === 'localProxy'
				? `${conn.name} · 127.0.0.1:${ep.rasPort} → ${ep.ragentHost}:${ep.ragentPort}`
				: `${conn.name} · ${ep.rasHost}:${ep.rasPort}`;
		let key = '';
		let title = '';
		let sections: PropertySection[] = [];
		let isReadonly = false;

		switch (target.kind) {
			case 'cluster':
				key = `cluster:${conn.id}:${target.clusterId}`;
				title = 'Свойства кластера';
				sections = CLUSTER_SECTIONS;
				break;
			case 'server':
				key = `server:${conn.id}:${target.clusterId}:${target.serverId}`;
				title = target.title ?? 'Рабочий сервер';
				sections = SERVER_SECTIONS;
				break;
			case 'infobase':
				key = `infobase:${conn.id}:${target.clusterId}:${target.infobaseId}`;
				title = `База: ${target.infobaseName ?? target.infobaseId}`;
				sections = INFOBASE_SECTIONS;
				break;
			case 'admin': {
				const level = target.clusterId ? 'кластера' : 'центрального сервера';
				key = `admin:${conn.id}:${target.clusterId ?? 'agent'}:${target.admin?.name ?? 'new'}`;
				title = target.admin ? `Администратор ${level}: ${target.admin.name}` : `Новый администратор ${level}`;
				sections = adminSections(Boolean(target.admin));
				break;
			}
			case 'process':
			case 'manager':
			case 'session':
			case 'connection': {
				const cardKind: ReadonlyCardKind = target.kind;
				key = `${cardKind}:${conn.id}:${target.clusterId}`;
				title = target.title ?? 'Свойства объекта';
				sections = readonlySections(cardKind);
				isReadonly = true;
				break;
			}
		}

		this.inspector = { key, title, subtitle, sections, baseline: {}, loaded: false, target, readonly: isReadonly };
		this.post({ type: 'inspectorLoading', title, subtitle });
		await this.loadInspector();
	}

	private async loadInspector(): Promise<void> {
		const ins = this.inspector;
		if (!ins) {
			return;
		}
		const target = ins.target;
		const conn = this.store.get(target.connectionId);
		if (!conn) {
			return;
		}

		const infobaseAccess = target.kind === 'infobase'
			? {
					sets: this.credentials.list('infobase').map(({ id, name, user }) => ({ id, name, user })),
					boundId: this.credentials.resolveInfobaseWithSource(conn.id, target.clusterId, target.infobaseId)?.set.id,
					boundSource: this.credentials.resolveInfobaseWithSource(conn.id, target.clusterId, target.infobaseId)?.source,
					color: CREDENTIAL_ROLE_COLORS.infobase,
				}
			: undefined;

		let result: { ok: true; values: PropertyValues } | { ok: false; message: string; accessRequired?: boolean };

		switch (target.kind) {
			case 'admin':
				result = { ok: true, values: toAdminForm(target.admin) };
				break;
			case 'cluster': {
				const res = await this.service.clusterDetails(conn, target.clusterId);
				result = res.ok ? { ok: true, values: toClusterForm(res.value) } : { ok: false, message: res.failure.message };
				break;
			}
			case 'server': {
				const res = await this.service.serverDetails(conn, target.clusterId, target.serverId);
				result = res.ok ? { ok: true, values: toServerForm(res.value) } : { ok: false, message: res.failure.message };
				break;
			}
			case 'infobase': {
				const res = await this.service.infobaseDetails(conn, target.clusterId, target.infobaseId, target.infobaseName ?? target.infobaseId, { quiet: true });
				if (res.ok) {
					result = { ok: true, values: toInfobaseForm(res.value) };
				} else if (res.failure.role === 'infobase') {
					const resolved = this.credentials.resolveInfobaseWithSource(conn.id, target.clusterId, target.infobaseId);
					result = {
						ok: false,
						accessRequired: true,
						message: resolved
							? `База не приняла набор «${resolved.set.name}»: назначьте другой набор`
							: 'Свойства базы читает её администратор: назначьте набор учётных данных',
					};
				} else {
					result = { ok: false, message: res.failure.message };
				}
				break;
			}
			case 'process': {
				const res = await this.service.processDetails(conn, target.clusterId, target.processId);
				result = res.ok ? { ok: true, values: toReadonlyValues('process', res.value) } : { ok: false, message: res.failure.message };
				break;
			}
			case 'manager': {
				const res = await this.service.managerDetails(conn, target.clusterId, target.managerId);
				result = res.ok ? { ok: true, values: toReadonlyValues('manager', res.value) } : { ok: false, message: res.failure.message };
				break;
			}
			case 'session': {
				const res = await this.service.sessionDetails(conn, target.clusterId, target.sessionId);
				result = res.ok ? { ok: true, values: toReadonlyValues('session', res.value) } : { ok: false, message: res.failure.message };
				break;
			}
			case 'connection': {
				const res = await this.service.connectionDetails(conn, target.clusterId, target.connectionItemId);
				result = res.ok ? { ok: true, values: toReadonlyValues('connection', res.value) } : { ok: false, message: res.failure.message };
				break;
			}
		}

		ins.loaded = result.ok;
		if (!result.ok) {
			this.post({
				type: 'inspectorFailed',
				title: ins.title,
				subtitle: ins.subtitle,
				message: result.message,
				access: result.accessRequired ? infobaseAccess : undefined,
			});
			return;
		}
		ins.baseline = result.values;
		this.post({
			type: 'inspectorModel',
			title: ins.title,
			subtitle: ins.subtitle,
			sections: ins.sections,
			values: ins.baseline,
			readonly: ins.readonly === true,
			access: infobaseAccess,
		});
	}

	private async saveInspector(after: PropertyValues): Promise<void> {
		const ins = this.inspector;
		if (!ins || ins.readonly) {
			return;
		}
		const target = ins.target;
		const conn = this.store.get(target.connectionId);
		if (!conn) {
			return;
		}

		let problems: string[] = [];
		if (target.kind === 'cluster') { problems = validateClusterForm(after); }
		else if (target.kind === 'server') { problems = validateServerForm(after); }
		else if (target.kind === 'infobase') { problems = validateInfobaseForm(after); }
		else if (target.kind === 'admin') { problems = validateAdminForm(after); }

		if (problems.length > 0) {
			this.post({ type: 'inspectorSaveResult', ok: false, message: problems.join('; ') });
			return;
		}

		let changed = false;
		if (target.kind === 'cluster') {
			const change = buildClusterChange(ins.baseline, after);
			if (Object.keys(change).length > 0) {
				const res = await this.service.updateCluster(conn, target.clusterId, change);
				if (!res.ok) {
					this.post({ type: 'inspectorSaveResult', ok: false, message: res.failure.message });
					return;
				}
				changed = true;
			}
		} else if (target.kind === 'server') {
			const change = buildServerChange(ins.baseline, after);
			if (Object.keys(change).length > 0) {
				const res = await this.service.updateServer(conn, target.clusterId, target.serverId, change);
				if (!res.ok) {
					this.post({ type: 'inspectorSaveResult', ok: false, message: res.failure.message });
					return;
				}
				this.service.invalidateCluster(conn.id, target.clusterId);
				changed = true;
			}
		} else if (target.kind === 'infobase') {
			const change = buildInfobaseChange(ins.baseline, after);
			if (!isEmptyInfobaseChange(change)) {
				const res = await this.service.updateInfobase(conn, target.clusterId, { id: target.infobaseId, name: target.infobaseName ?? target.infobaseId }, change);
				if (!res.ok) {
					this.post({ type: 'inspectorSaveResult', ok: false, message: res.failure.message });
					return;
				}
				changed = true;
			}
		} else if (target.kind === 'admin') {
			const reg = toAdminRegistration(after);
			const res = target.clusterId
				? await this.service.registerClusterAdmin(conn, target.clusterId, reg)
				: await this.service.registerAgentAdmin(conn, reg);
			if (!res.ok) {
				this.post({ type: 'inspectorSaveResult', ok: false, message: res.failure.message });
				return;
			}
			if (target.clusterId) {
				this.service.invalidateCluster(conn.id, target.clusterId);
			} else {
				this.service.invalidateConnection(conn);
			}
		}

		if (changed) {
			await this.loadInspector();
			await this.loadActiveContextData(true);
		} else if (target.kind === 'admin') {
			await this.loadActiveContextData(true);
		}
		const ignored = unappliedFields(ins.sections, after, ins.baseline);
		this.post({
			type: 'inspectorSaveResult',
			ok: true,
			message: ignored.length > 0 ? `Сохранено; платформа не приняла: ${ignored.join(', ')}` : 'Сохранено',
		});
	}

	private async grantInspectorAccess(msg: { setId?: string; name?: string; user?: string; password?: string }): Promise<void> {
		const ins = this.inspector;
		if (!ins || ins.target.kind !== 'infobase') {
			return;
		}
		const target = ins.target;
		const conn = this.store.get(target.connectionId);
		if (!conn) {
			return;
		}
		const existing = msg.setId ? this.credentials.get(msg.setId) : undefined;
		let user = '';
		let password = '';
		let name = '';
		if (msg.setId) {
			if (!existing) {
				this.post({ type: 'inspectorAccessFailed', message: 'Набор не найден' });
				return;
			}
			user = existing.user;
			password = (await this.credentials.password(existing.id)) ?? '';
		} else {
			user = (msg.user ?? '').trim();
			password = msg.password ?? '';
			name = (msg.name ?? '').trim() || user;
			if (!user) {
				this.post({ type: 'inspectorAccessFailed', message: 'Не задано имя пользователя' });
				return;
			}
		}

		const check = await this.service.checkInfobaseAdmin(conn, target.clusterId, target.infobaseId, { user, password });
		if (!check.ok) {
			const rejected = isInfobaseRejection(check.failure);
			this.post({
				type: 'inspectorAccessFailed',
				message: rejected ? `База не приняла пользователя «${user}»` : check.failure.message,
			});
			return;
		}

		const set = existing ?? (await this.credentials.add({ name, user, kind: 'infobase' }, password));
		await this.credentials.bindInfobase({
			connectionId: conn.id,
			clusterId: target.clusterId,
			infobaseId: target.infobaseId,
			setId: set.id,
			connectionName: conn.name,
			infobaseName: target.infobaseName ?? target.infobaseId,
		});
		this.service.invalidateInfobase(conn.id, target.clusterId, target.infobaseId);
		this.notifyStateChanged();
		await this.pushBaseState();
		await this.loadInspector();
		await this.loadActiveContextData(false);
	}

	private async openBindingDrawer(setId: string, mode: 'infobase' | 'cluster'): Promise<void> {
		this.bindingDrawerSetId = setId;
		const topology = this.service.getCachedTopology();
		const mergedClusters: Record<string, ClusterInfo[]> = { ...topology.clustersByConnection };
		for (const [k, v] of this.cachedClustersByConn.entries()) {
			mergedClusters[k] = v;
		}
		const mergedInfobases: Record<string, InfobaseInfo[]> = { ...topology.infobasesByCluster };
		for (const [k, v] of this.cachedInfobasesByCluster.entries()) {
			mergedInfobases[k] = v;
		}

		const groups = buildBindingCandidates({
			connections: this.store.list(),
			cachedClustersByConn: mergedClusters,
			cachedInfobasesByCluster: mergedInfobases,
			v8iEntries: readInfobases(),
			existingBindings: this.credentials.listBindings(),
			clusterBindings: this.credentials.listClusterBindings(),
			defaultBindings: this.credentials.listDefaultInfobaseBindings(),
			sets: this.credentials.list(),
		});

		this.post({
			type: 'bindingDrawerData',
			setId,
			mode,
			groups,
			refreshing: true,
		});

		// Неблокирующий параллельный опрос живых серверов (TCP pre-flight 400 мс отсечёт мёртвые мгновенно!)
		void this.refreshBindingTopology(setId, mode);
	}

	private async refreshBindingTopology(setId?: string, mode?: 'infobase' | 'cluster'): Promise<void> {
		const targetSetId = setId ?? this.bindingDrawerSetId;
		if (!targetSetId) {
			return;
		}
		const conns = this.store.list();
		const mergedClusters: Record<string, ClusterInfo[]> = {};
		const mergedInfobases: Record<string, InfobaseInfo[]> = {};

		await mapParallel(conns, 4, async (conn) => {
			const cRes = await this.service.listClusters(conn);
			if (!cRes.ok) {
				return;
			}
			mergedClusters[conn.id] = cRes.value;
			this.cachedClustersByConn.set(conn.id, cRes.value);
			await mapParallel(cRes.value, 4, async (cluster) => {
				const ibRes = await this.service.listInfobases(conn, cluster.id);
				if (ibRes.ok) {
					const key = `${conn.id}::${cluster.id}`;
					mergedInfobases[key] = ibRes.value;
					this.cachedInfobasesByCluster.set(key, ibRes.value);
				}
			});
		});

		if (this.bindingDrawerSetId !== targetSetId) {
			return;
		}
		const groups = buildBindingCandidates({
			connections: conns,
			cachedClustersByConn: mergedClusters,
			cachedInfobasesByCluster: mergedInfobases,
			v8iEntries: readInfobases(),
			existingBindings: this.credentials.listBindings(),
			clusterBindings: this.credentials.listClusterBindings(),
			defaultBindings: this.credentials.listDefaultInfobaseBindings(),
			sets: this.credentials.list(),
		});
		this.post({
			type: 'bindingDrawerData',
			setId: targetSetId,
			mode: mode ?? (this.credentials.get(targetSetId)?.kind === 'cluster' ? 'cluster' : 'infobase'),
			groups,
			refreshing: false,
		});
	}

	private async handleMessage(msg: StudioIncomingMessage): Promise<void> {
		switch (msg.type) {
			case 'ready':
				await this.pushBaseState();
				if (this.activeConnectionId) {
					await this.loadActiveContextData(false);
				}
				return;
			case 'refreshAll':
				await this.refresh({ force: msg.force !== false });
				return;
			case 'switchTab':
				this.activeTab = msg.tab;
				if (msg.subTab) {
					this.activeSubTab = msg.subTab;
				}
				this.post({ type: 'tabChanged', tab: this.activeTab, subTab: this.activeSubTab });
				return;
			case 'selectContext':
				this.activeConnectionId = msg.connectionId || undefined;
				this.activeClusterId = msg.clusterId || undefined;
				this.activeFilterInfobaseId = undefined;
				await this.pushBaseState();
				await this.loadActiveContextData(msg.force === true);
				return;
			case 'setAutoRefreshInterval':
				this.setAutoRefreshInterval(msg.seconds);
				return;
			case 'loadActivity':
				if (msg.subTab) {
					this.activeSubTab = msg.subTab;
				}
				await this.loadActiveContextData(msg.force === true);
				return;
			case 'loadInfobaseStatusesAll':
				await this.loadAllInfobaseStatuses();
				return;
			case 'assignInfobaseSetInline': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId) {
					return;
				}
				if (!msg.setId) {
					await this.credentials.unbindInfobase(conn.id, msg.infobaseId);
				} else {
					await this.credentials.bindInfobase({
						connectionId: conn.id,
						clusterId: this.activeClusterId,
						infobaseId: msg.infobaseId,
						setId: msg.setId,
						connectionName: conn.name,
						infobaseName: msg.infobaseName,
					});
				}
				this.service.invalidateInfobase(conn.id, this.activeClusterId, msg.infobaseId);
				this.notifyStateChanged();
				await this.pushBaseState();
				await this.loadActiveContextData(false);
				return;
			}
			case 'lockSessions': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId) {
					return;
				}
				const lock = await promptSessionLock(msg.infobaseName);
				if (!lock) {
					return;
				}
				const res = await this.service.updateInfobase(conn, this.activeClusterId, { id: msg.infobaseId, name: msg.infobaseName }, {
					sessionsDeny: true,
					deniedMessage: lock.deniedMessage,
					permissionCode: lock.permissionCode,
					deniedFrom: formatRacDate(new Date()),
				});
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.failure.message);
					return;
				}
				notifyQuiet(`Начало сеансов базы «${msg.infobaseName}» запрещено`);
				await this.loadActiveContextData(true);
				return;
			}
			case 'unlockSessions': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId) {
					return;
				}
				const res = await this.service.updateInfobase(conn, this.activeClusterId, { id: msg.infobaseId, name: msg.infobaseName }, { sessionsDeny: false });
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.failure.message);
					return;
				}
				notifyQuiet(`Начало сеансов базы «${msg.infobaseName}» разрешено`);
				await this.loadActiveContextData(true);
				return;
			}
			case 'lockJobs':
			case 'unlockJobs': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId) {
					return;
				}
				const deny = msg.type === 'lockJobs';
				const res = await this.service.updateInfobase(conn, this.activeClusterId, { id: msg.infobaseId, name: msg.infobaseName }, { scheduledJobsDeny: deny });
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.failure.message);
					return;
				}
				notifyQuiet(`Регламентные задания базы «${msg.infobaseName}» ${deny ? 'запрещены' : 'разрешены'}`);
				await this.loadActiveContextData(true);
				return;
			}
			case 'terminateInfobaseSessions': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId) {
					return;
				}
				const sessions = await this.service.listSessions(conn, this.activeClusterId, msg.infobaseId, { force: true });
				if (!sessions.ok) {
					void vscode.window.showErrorMessage(sessions.failure.message);
					return;
				}
				if (sessions.value.length === 0) {
					notifyQuiet(`У базы «${msg.infobaseName}» нет активных сеансов`);
					return;
				}
				const ok = await confirmAction(
					`Завершить все сеансы базы «${msg.infobaseName}»?`,
					`Будет завершено сеансов: ${sessions.value.length}. Несохранённые данные будут потеряны.`,
					'Завершить все'
				);
				if (!ok) {
					return;
				}
				const batch = await this.service.terminateSessionsBatch(conn, this.activeClusterId, sessions.value.map((s) => s.id));
				notifyQuiet(`Завершено сеансов: ${batch.succeeded}${batch.failures.length ? `, ошибок: ${batch.failures.length}` : ''}`);
				await this.loadActiveContextData(true);
				return;
			}
			case 'dropInfobase': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId) {
					return;
				}
				const mode = await promptInfobaseDropMode(msg.infobaseName);
				if (!mode) {
					return;
				}
				const details: Record<InfobaseDropMode, string> = {
					keep: 'База исчезнет из кластера, база данных на сервере СУБД останется.',
					drop: 'Вместе с базой будет удалена база данных на сервере СУБД.',
					clear: 'База исчезнет из кластера, её база данных будет очищена.',
				};
				if (!(await confirmAction(`Удалить базу «${msg.infobaseName}»?`, details[mode], 'Удалить'))) {
					return;
				}
				const res = await this.service.dropInfobase(conn, this.activeClusterId, { id: msg.infobaseId, name: msg.infobaseName }, mode);
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.failure.message);
					return;
				}
				notifyQuiet(`База «${msg.infobaseName}» удалена`);
				await this.loadActiveContextData(true);
				return;
			}
			case 'terminateSession':
			case 'interruptSession': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId) {
					return;
				}
				let errorMessage: string | undefined;
				if (readClustersSettings().confirmDestructiveActions) {
					const choice = await confirmSessionAction(
						msg.type === 'terminateSession' ? `Завершить ${msg.label}?` : `Прервать вызов: ${msg.label}?`,
						msg.type === 'terminateSession' ? 'Несохранённые данные сеанса будут потеряны.' : 'Прервётся только текущий серверный вызов.'
					);
					if (!choice.confirmed) {
						return;
					}
					errorMessage = choice.errorMessage;
				}
				const res = msg.type === 'terminateSession'
					? await this.service.terminateSession(conn, this.activeClusterId, msg.id, errorMessage)
					: await this.service.interruptSessionCall(conn, this.activeClusterId, msg.id, errorMessage);
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.failure.message);
					return;
				}
				await this.loadActiveContextData(true);
				return;
			}
			case 'terminateMany': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId || msg.ids.length === 0) {
					return;
				}
				let errorMessage: string | undefined;
				if (readClustersSettings().confirmDestructiveActions) {
					const choice = await confirmSessionAction(`Завершить сеансов: ${msg.ids.length}?`, 'Несохранённые данные будут потеряны.');
					if (!choice.confirmed) {
						return;
					}
					errorMessage = choice.errorMessage;
				}
				const batch = await this.service.terminateSessionsBatch(conn, this.activeClusterId, msg.ids, errorMessage);
				notifyQuiet(`Завершено: ${batch.succeeded}${batch.failures.length ? `, ошибок: ${batch.failures.length}` : ''}`);
				await this.loadActiveContextData(true);
				return;
			}
			case 'disconnectConnection': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId) {
					return;
				}
				if (readClustersSettings().confirmDestructiveActions) {
					if (!(await confirmAction(`Разорвать ${msg.label}?`, 'Приложение потеряет связь с ИБ.', 'Разорвать'))) {
						return;
					}
				}
				const res = await this.service.disconnectConnection(conn, this.activeClusterId, {
					processId: msg.processId,
					connectionId: msg.id,
				});
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.failure.message);
					return;
				}
				await this.loadActiveContextData(true);
				return;
			}
			case 'disconnectMany': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId || msg.items.length === 0) {
					return;
				}
				if (readClustersSettings().confirmDestructiveActions) {
					if (!(await confirmAction(`Разорвать соединений: ${msg.items.length}?`, 'Приложения потеряют связь с ИБ.', 'Разорвать'))) {
						return;
					}
				}
				const batch = await this.service.disconnectConnectionsBatch(
					conn,
					this.activeClusterId,
					msg.items.map((it) => ({ connectionId: it.id, processId: it.processId }))
				);
				notifyQuiet(`Разорвано: ${batch.succeeded}${batch.failures.length ? `, ошибок: ${batch.failures.length}` : ''}`);
				await this.loadActiveContextData(true);
				return;
			}
			case 'copyCsv':
				await vscode.env.clipboard.writeText(activityCsv(activityColumns(msg.kind), msg.rows));
				notifyQuiet(`Скопировано строк: ${msg.rows.length}`);
				return;
			case 'turnOffProcess': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn || !this.activeClusterId) {
					return;
				}
				if (!(await confirmAction(`Выключить рабочий процесс ${msg.label}?`, 'Процесс перестанет принимать новые соединения и завершится.', 'Выключить'))) {
					return;
				}
				const res = await this.service.turnOffProcess(conn, this.activeClusterId, msg.processId);
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.failure.message);
					return;
				}
				this.service.invalidateCluster(conn.id, this.activeClusterId);
				await this.loadActiveContextData(true);
				return;
			}
			case 'removeAdmin': {
				const conn = this.activeConnectionId ? this.store.get(this.activeConnectionId) : undefined;
				if (!conn) {
					return;
				}
				if (!(await confirmAction(`Удалить администратора «${msg.name}»?`, 'Учётная запись потеряет права администрирования.', 'Удалить'))) {
					return;
				}
				const res = msg.clusterId
					? await this.service.removeClusterAdmin(conn, msg.clusterId, msg.name)
					: await this.service.removeAgentAdmin(conn, msg.name);
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.failure.message);
					return;
				}
				if (msg.clusterId) {
					this.service.invalidateCluster(conn.id, msg.clusterId);
				} else {
					this.service.invalidateConnection(conn);
				}
				await this.loadActiveContextData(true);
				return;
			}
			case 'openInspector':
				await this.openInspector(msg.target);
				return;
			case 'closeInspector':
				this.inspector = undefined;
				return;
			case 'reloadInspector':
				await this.loadInspector();
				return;
			case 'saveInspector':
				await this.saveInspector(msg.data);
				return;
			case 'grantInspectorAccess':
				await this.grantInspectorAccess(msg);
				return;
			case 'revokeInspectorAccess':
				if (this.inspector?.target.kind === 'infobase') {
					await this.credentials.unbindInfobase(this.inspector.target.connectionId, this.inspector.target.infobaseId);
					this.service.invalidateInfobase(this.inspector.target.connectionId, this.inspector.target.clusterId, this.inspector.target.infobaseId);
					this.notifyStateChanged();
					await this.pushBaseState();
					await this.loadInspector();
				}
				return;
			case 'saveConnection':
				await this.saveConnection(msg.data);
				return;
			case 'deleteConnection': {
				await this.store.remove(msg.id);
				await this.credentials.forgetConnection(msg.id);
				if (this.activeConnectionId === msg.id) {
					this.activeConnectionId = this.store.list()[0]?.id;
					this.activeClusterId = undefined;
				}
				this.notifyStateChanged();
				await this.pushBaseState();
				this.post({ type: 'toast', ok: true, message: 'Подключение удалено' });
				return;
			}
			case 'checkConnection':
				await this.runConnectionDiagnostics(msg.data);
				return;
			case 'importServersFromV8i':
				await this.importServersFromV8i();
				return;
			case 'startLocalRas':
				await this.handleStartLocalRas(msg);
				return;
			case 'stopLocalRas':
				await this.handleStopLocalRas(msg.port);
				return;
			case 'suggestFreeRasPort':
				await this.handleSuggestFreeRasPort(msg);
				return;
			case 'saveSet':
				await this.saveSet(msg.data);
				return;
			case 'deleteSet':
				await this.credentials.remove(msg.id);
				this.notifyStateChanged();
				await this.pushBaseState();
				this.post({ type: 'toast', ok: true, message: 'Набор учётных данных удалён' });
				return;
			case 'checkSet':
				await this.checkSet(msg.data);
				return;
			case 'checkAllSets':
				await this.checkAllSets();
				return;
			case 'importSetFromEnv':
				await this.importSetFromEnv();
				return;
			case 'openBindingDrawer':
				await this.openBindingDrawer(msg.setId, msg.mode);
				return;
			case 'refreshBindingTopology':
				await this.refreshBindingTopology();
				return;
			case 'applyBindings':
				await this.applyBindings(msg);
				return;
			case 'unbindInfobase':
				await this.credentials.unbindInfobase(msg.connectionId, msg.infobaseId);
				this.notifyStateChanged();
				await this.pushBaseState();
				return;
			case 'unbindCluster':
				await this.credentials.unbindCluster(msg.connectionId, msg.clusterId);
				this.notifyStateChanged();
				await this.pushBaseState();
				return;
			case 'unbindDefault':
				await this.credentials.unbindDefaultInfobase(msg.connectionId, msg.clusterId);
				this.notifyStateChanged();
				await this.pushBaseState();
				return;
			case 'unbindServerAgent':
				await this.credentials.bindConnectionRole(msg.connectionId, 'agent', '');
				this.notifyStateChanged();
				await this.pushBaseState();
				return;
			case 'error':
				log.warn(`ошибка webview Cluster Studio: ${msg.message}`);
				return;
		}
	}

	private async saveConnection(draft: ConnectionDraft): Promise<void> {
		if (isBlankConnectionDraft(draft)) {
			this.post({ type: 'connectionSaveResult', ok: false, message: 'Заполните название и адрес сервера.' });
			return;
		}
		const problems = validateConnectionDraft(draft);
		if (problems.length > 0) {
			this.post({ type: 'connectionSaveResult', ok: false, message: problems.join('; ') });
			return;
		}
		const isLocalProxy = draft.rasMode === 'localProxy';
		const input = {
			name: draft.name.trim(),
			host: isLocalProxy ? '127.0.0.1' : draft.host.trim(),
			port: Number(draft.port),
			platformVersion: draft.platformVersion.trim() || undefined,
			rasMode: isLocalProxy ? ('localProxy' as const) : undefined,
			ragentHost: isLocalProxy ? (draft.ragentHost ?? '').trim() : undefined,
			ragentPort: isLocalProxy
				? Number(draft.ragentPort) || DEFAULT_RAGENT_PORT
				: draft.ragentPort
					? Number(draft.ragentPort)
					: undefined,
		};
		const saved = draft.id && this.store.get(draft.id)
			? await this.store.update(draft.id, input)
			: await this.store.add(input);
		if (!saved) {
			return;
		}
		await this.credentials.bindConnectionRole(saved.id, 'cluster', draft.clusterSetId || '');
		await this.credentials.bindConnectionRole(saved.id, 'agent', draft.agentSetId || '');
		if (draft.defaultInfobaseSetId) {
			await this.credentials.bindDefaultInfobase({
				connectionId: saved.id,
				setId: draft.defaultInfobaseSetId,
				connectionName: saved.name,
			});
		} else {
			await this.credentials.unbindDefaultInfobase(saved.id, undefined);
		}
		this.activeConnectionId = saved.id;
		this.service.invalidateConnection(saved);
		this.notifyStateChanged();
		await this.pushBaseState();
		this.post({ type: 'connectionSaveResult', ok: true, id: saved.id, message: `Сохранено: ${saved.name}` });
	}

	private async runConnectionDiagnostics(draft: ConnectionDraft): Promise<void> {
		const problems = validateConnectionDraft(draft);
		if (problems.length > 0) {
			this.post({ type: 'diagResult', ok: false, message: problems.join('; '), steps: [] });
			return;
		}
		const isLocalProxy = draft.rasMode === 'localProxy';
		const conn: ClusterConnection = {
			id: draft.id || 'draft',
			name: draft.name.trim(),
			host: isLocalProxy ? '127.0.0.1' : draft.host.trim(),
			port: Number(draft.port),
			platformVersion: draft.platformVersion.trim() || undefined,
			...(isLocalProxy ? { rasMode: 'localProxy' as const } : {}),
			...(draft.ragentHost?.trim() ? { ragentHost: draft.ragentHost.trim() } : {}),
			...(typeof draft.ragentPort === 'number' && draft.ragentPort >= 1 && draft.ragentPort <= 65535
				? { ragentPort: draft.ragentPort }
				: {}),
		};
		const ep = resolveConnectionEndpoints(conn);
		const roots = projectPlatformRoots();
		const racLookup = findRac(roots, conn.platformVersion);
		const rasLookup = ep.isLocalRas ? findRas(roots, conn.platformVersion) : undefined;
		const step1Ok = Boolean(racLookup.binary) && (!isLocalProxy || Boolean(rasLookup?.binary));
		const step1Detail = (() => {
			if (!racLookup.binary) {
				return describeRacNotFound(racLookup);
			}
			if (isLocalProxy && !rasLookup?.binary) {
				return `rac: ${racLookup.binary}; ras не найден (проверьте каталог установки платформы или версию)`;
			}
			return rasLookup?.binary
				? `rac: ${racLookup.binary}; ras: ${rasLookup.binary}`
				: racLookup.binary;
		})();

		// Параллельные TCP-зонды вместо последовательного ожидания
		const [ragentOk, rasOk] = await Promise.all([
			probeTcpPort(ep.ragentHost, ep.ragentPort, 500),
			probeTcpPort(ep.rasHost, ep.rasPort, 500),
		]);
		const rawRasStatus: RasOwnershipStatus = rasOk
			? (this.rasManager?.isOwnedPort(ep.rasPort) && ep.isLocalRas ? 'owned' : 'external')
			: 'stopped';
		const rasEval = evaluateConnectionRasStatus(conn, rawRasStatus, this.rasManager);
		const steps: DiagnosticStepResult[] = [
			{
				step: 1,
				name: isLocalProxy ? 'Поиск rac и ras' : 'Поиск rac',
				ok: step1Ok,
				detail: step1Detail,
			},
			{
				step: 2,
				name: `TCP ragent (${ep.ragentHost}:${ep.ragentPort})`,
				ok: ragentOk,
				detail: ragentOk ? 'порт доступен' : 'недоступен (возможно, нестандартный порт или служба остановлена)',
			},
			{
				step: 3,
				name: `TCP ras (${ep.rasHost}:${ep.rasPort})`,
				ok: rasOk && !rasEval.conflict,
				detail: rasEval.conflict
					? rasEval.conflict
					: rasOk
						? 'порт отвечает'
						: 'не отвечает — запустите локальный RAS',
			},
		];

		if (rasEval.conflict) {
			const suggested = this.rasManager
				? await this.rasManager.findFreeLocalPort(
					Math.max(ep.rasPort + 1, DEFAULT_RAS_PORT),
					this.store.listLocalRasPorts(draft.id || undefined)
				)
				: ep.rasPort + 1;
			const msg = `${rasEval.conflict} Рекомендуемый свободный порт: ${suggested}.`;
			steps[2] = { ...steps[2], detail: msg };
			this.post({ type: 'diagResult', ok: false, message: msg, steps });
			return;
		}

		if (!rasOk) {
			let message = `RAS (${ep.rasHost}:${ep.rasPort}) не отвечает. Нажмите «Запустить локальный RAS».`;
			if (ep.isLocalRas) {
				message = `Локальный RAS (${ep.rasHost}:${ep.rasPort} → ${ep.ragentHost}:${ep.ragentPort}) не запущен. Нажмите «▶ Запустить локальный RAS».`;
			} else if (ragentOk) {
				message = `Удалённый RAS (${ep.rasHost}:${ep.rasPort}) не отвечает, но ragent (${ep.ragentHost}:${ep.ragentPort}) доступен! Переключите режим на «Локальный RAS-прокси» или нажмите «▶ Локальный RAS-прокси».`;
			}
			this.post({
				type: 'diagResult',
				ok: false,
				message,
				steps,
			});
			return;
		}

		this.service.invalidateConnection(conn);
		const checkRes = await this.service.checkConnection(conn);
		let step4Detail = checkRes.ok
			? `кластеров: ${checkRes.value.clusters.length}${checkRes.value.adminChecked ? '; администратор принят' : ''}`
			: checkRes.failure.message;
		let finalMessage = checkRes.ok
			? `Подключение успешно: кластеров ${checkRes.value.clusters.length}`
			: checkRes.failure.message;
		if (!checkRes.ok && ep.rasMode === 'direct' && isLikelyRagentPort(ep.rasPort)) {
			const hint = `Порт ${ep.rasPort} похож на порт ragent (агента сервера), а не RAS. Укажите порт RAS (например, ${suggestRasPort(ep.rasPort)}) или переключите режим на «Локальный RAS-прокси» к ${ep.rasHost}:${ep.rasPort}.`;
			step4Detail = `${step4Detail} — ${hint}`;
			finalMessage = hint;
		}
		steps.push({
			step: 4,
			name: 'rac cluster list',
			ok: checkRes.ok,
			detail: step4Detail,
		});

		this.post({
			type: 'diagResult',
			ok: checkRes.ok,
			message: finalMessage,
			steps,
		});
	}

	private async importServersFromV8i(): Promise<void> {
		const candidates = extractServersFromInfobases(readInfobases());
		if (candidates.length === 0) {
			this.post({ type: 'toast', ok: false, message: 'В ibases.v8i нет серверных ИБ (Srvr="...").' });
			return;
		}
		const picked = await vscode.window.showQuickPick(
			candidates.map((c) => ({
				label: `${c.host}:${c.ragentPort}`,
				description: `ragent:${c.ragentPort} → ras:${c.rasPort}`,
				detail: `ИБ: ${c.infobaseNames.join(', ')}`,
				candidate: c,
			})),
			{ title: 'Добавить сервер из ibases.v8i', placeHolder: 'Выберите сервер 1С' }
		);
		if (!picked) {
			return;
		}
		const c = picked.candidate;
		const existing = this.store.findByRagent(c.host, c.ragentPort) ?? this.store.findByAddress(c.host, c.rasPort);
		if (existing) {
			this.activeConnectionId = existing.id;
			await this.pushBaseState();
			this.post({ type: 'toast', ok: true, message: `Сервер уже добавлен: ${existing.name}` });
			return;
		}
		let created: ClusterConnection;
		if (isLocalHost(c.host)) {
			created = await this.store.add({
				name: c.ragentPort === DEFAULT_RAGENT_PORT ? c.host : `${c.host} (:${c.ragentPort})`,
				host: c.host,
				port: c.rasPort,
				ragentHost: c.host,
				ragentPort: c.ragentPort,
			});
		} else {
			const remoteRasOk = await probeTcpPort(c.host, c.rasPort, 400);
			if (remoteRasOk) {
				created = await this.store.add({
					name: c.ragentPort === DEFAULT_RAGENT_PORT ? c.host : `${c.host}:${c.ragentPort}`,
					host: c.host,
					port: c.rasPort,
					ragentPort: c.ragentPort,
				});
			} else {
				const freePort = this.rasManager
					? await this.rasManager.findFreeLocalPort(c.rasPort, this.store.listLocalRasPorts())
					: c.rasPort;
				created = await this.store.add({
					name: `${c.host}:${c.ragentPort}`,
					host: '127.0.0.1',
					port: freePort,
					rasMode: 'localProxy',
					ragentHost: c.host,
					ragentPort: c.ragentPort,
				});
			}
		}
		this.activeConnectionId = created.id;
		this.notifyStateChanged();
		await this.pushBaseState();
		const modeNote = created.rasMode === 'localProxy' ? ` (локальный RAS-прокси :${created.port})` : '';
		this.post({ type: 'toast', ok: true, message: `Добавлено подключение: ${created.name}${modeNote}` });
	}

	private async handleSuggestFreeRasPort(msg: { preferredPort?: number; excludeConnectionId?: string }): Promise<void> {
		const reserved = this.store.listLocalRasPorts(msg.excludeConnectionId);
		const preferred = msg.preferredPort && msg.preferredPort >= 1024 ? msg.preferredPort : DEFAULT_RAS_PORT;
		const port = this.rasManager ? await this.rasManager.findFreeLocalPort(preferred, reserved) : preferred;
		this.post({ type: 'freeRasPortSuggested', port });
	}

	private async handleStartLocalRas(msg: {
		connectionId?: string;
		host?: string;
		port?: number;
		rasMode?: RasConnectionMode;
		ragentHost?: string;
		ragentPort?: number;
		platformVersion?: string;
	}): Promise<void> {
		if (!this.rasManager) {
			this.post({ type: 'toast', ok: false, message: 'Менеджер локального RAS недоступен.' });
			return;
		}
		const conn = msg.connectionId ? this.store.get(msg.connectionId) : undefined;
		const effectiveMode: RasConnectionMode = msg.rasMode ?? conn?.rasMode ?? 'direct';
		const targetHost = (msg.host ?? conn?.host ?? '127.0.0.1').trim() || '127.0.0.1';
		const targetPort = msg.port ?? conn?.port ?? DEFAULT_RAS_PORT;
		const requestedVersion = msg.platformVersion?.trim() || conn?.platformVersion || undefined;

		let rasPort: number;
		let ragentHost: string;
		let ragentPort: number;
		let updatedConn = conn;
		let convertedDraftToProxy = false;

		if (effectiveMode !== 'localProxy' && !isLocalHost(targetHost)) {
			// Автоматически переводим удалённое direct-подключение в управляемый локальный RAS-прокси
			ragentHost = targetHost;
			ragentPort = isLikelyRagentPort(targetPort)
				? targetPort
				: (msg.ragentPort ?? conn?.ragentPort ?? inferRagentPort(targetPort));
			const preferredRasPort = suggestRasPort(ragentPort);
			rasPort = await this.rasManager.findFreeLocalPort(preferredRasPort, this.store.listLocalRasPorts(conn?.id));
			if (conn) {
				updatedConn = await this.store.update(conn.id, {
					name: conn.name,
					host: '127.0.0.1',
					port: rasPort,
					platformVersion: requestedVersion,
					rasMode: 'localProxy',
					ragentHost,
					ragentPort,
				}) ?? conn;
			} else {
				convertedDraftToProxy = true;
			}
		} else {
			const ep = resolveConnectionEndpoints({
				host: targetHost,
				port: targetPort,
				rasMode: effectiveMode,
				ragentHost: msg.ragentHost ?? conn?.ragentHost,
				ragentPort: msg.ragentPort ?? conn?.ragentPort,
			});
			rasPort = ep.rasPort;
			ragentHost = ep.ragentHost;
			ragentPort = ep.ragentPort;
		}

		const res = await this.rasManager.startLocalRas({
			ragentHost,
			ragentPort,
			rasPort,
			platformRoots: projectPlatformRoots(),
			requestedVersion,
		});
		if (convertedDraftToProxy && res.ok) {
			this.post({
				type: 'draftProxyReady',
				rasMode: 'localProxy',
				host: '127.0.0.1',
				port: rasPort,
				ragentHost,
				ragentPort,
			});
		}
		if (updatedConn) {
			this.service.invalidateConnection(updatedConn);
		} else {
			this.service.clearCache();
		}
		this.notifyStateChanged();
		await this.pushBaseState();
		this.post({ type: 'toast', ok: res.ok, message: res.message });
		if (res.ok && this.activeConnectionId) {
			await this.loadActiveContextData(true);
		}
	}

	private async handleStopLocalRas(port?: number): Promise<void> {
		if (!this.rasManager) {
			return;
		}
		const targetPort = port ?? DEFAULT_RAS_PORT;
		const res = await this.rasManager.stopLocalRas(targetPort);
		this.service.clearCache();
		this.notifyStateChanged();
		await this.pushBaseState();
		const stopped = res.stoppedPorts.includes(targetPort);
		this.post({
			type: 'toast',
			ok: stopped,
			message: stopped
				? `Локальный RAS на порту ${targetPort} остановлен.`
				: `Порт ${targetPort} занят внешним процессом RAS.`,
		});
	}

	private async saveSet(draft: CredentialSetDraft): Promise<void> {
		if (isBlankSetDraft(draft)) {
			this.post({ type: 'setSaveResult', ok: false, message: 'Заполните название и пользователя.' });
			return;
		}
		const problems = validateCredentialSetInput(draft);
		if (problems.length > 0) {
			this.post({ type: 'setSaveResult', ok: false, message: problems.join('; ') });
			return;
		}
		const input = {
			name: draft.name.trim(),
			user: draft.user.trim(),
			kind: draft.kind as CredentialRole,
		};
		const saved = draft.id && this.credentials.get(draft.id)
			? await this.credentials.update(draft.id, input, draft.password)
			: await this.credentials.add(input, draft.password ?? '');
		if (!saved) {
			return;
		}
		this.notifyStateChanged();
		await this.pushBaseState();
		this.post({ type: 'setSaveResult', ok: true, id: saved.id, message: `Набор сохранён: ${saved.name}` });
	}

	private async checkSet(draft: CredentialSetDraft): Promise<void> {
		const res = await this.evaluateSet(draft);
		this.post({ type: 'setCheckResult', id: draft.id, ok: res.ok, message: res.message });
	}

	private async checkAllSets(): Promise<void> {
		const sets = this.credentials.list();
		const results: Array<{ id: string; ok: boolean; message: string }> = [];
		await mapParallel(sets, 4, async (set) => {
			const pwd = await this.credentials.password(set.id);
			const res = await this.evaluateSet(toCredentialSetDraft(set, Boolean(pwd)));
			results.push({ id: set.id, ok: res.ok, message: res.message });
		});
		this.post({ type: 'setCheckAllResult', results });
	}

	private async evaluateSet(draft: CredentialSetDraft): Promise<{ ok: boolean; message: string }> {
		const problems = validateCredentialSetInput(draft);
		if (problems.length > 0) {
			return { ok: false, message: problems.join('; ') };
		}
		const fallbackConn = this.store.list()[0];
		if (!fallbackConn) {
			return { ok: false, message: 'Сначала создайте подключение к кластеру.' };
		}
		const storedPassword = draft.id ? await this.credentials.password(draft.id) : undefined;
		const password = resolveDraftCredentialPassword(draft.password, storedPassword);
		const auth = { user: draft.user.trim(), password };

		if (draft.kind === 'cluster') {
			const cb = draft.id ? this.credentials.clusterBindingsForSet(draft.id)[0] : undefined;
			if (cb) {
				const conn = this.store.get(cb.connectionId) ?? fallbackConn;
				const res = await this.service.checkClusterAdmin(conn, cb.clusterId, auth);
				return { ok: res.ok, message: res.ok ? `Кластер «${cb.clusterName || cb.clusterId}»: принят` : res.failure.message };
			}
			const conn = this.store.list().find((c) => this.credentials.boundConnectionSet(c.id, 'cluster')?.id === draft.id) ?? fallbackConn;
			const res = await this.service.checkConnection(conn, auth);
			return res.ok
				? { ok: true, message: res.value.adminChecked ? 'Администратор кластера принят' : 'Кластеры найдены' }
				: { ok: false, message: res.failure.message };
		}
		if (draft.kind === 'agent') {
			const conn = this.store.list().find((c) => this.credentials.boundConnectionSet(c.id, 'agent')?.id === draft.id) ?? fallbackConn;
			const res = await this.service.checkAgentAdmin(conn, auth);
			return { ok: res.ok, message: res.ok ? 'Администратор центрального сервера принят' : res.failure.message };
		}
		const ibBindings = draft.id ? this.credentials.bindingsForSet(draft.id) : [];
		if (ibBindings.length > 0) {
			const checks: Array<{ name: string; ok: boolean; message: string }> = [];
			await mapParallel(ibBindings, 4, async (ib) => {
				const conn = this.store.get(ib.connectionId) ?? fallbackConn;
				const res = await this.service.checkInfobaseAdmin(conn, ib.clusterId, ib.infobaseId, auth);
				const name = ib.infobaseName || ib.infobaseId;
				checks.push({
					name,
					ok: res.ok,
					message: res.ok ? `принят` : res.failure.message,
				});
			});
			const okCount = checks.filter((c) => c.ok).length;
			if (okCount === checks.length) {
				return {
					ok: true,
					message: checks.length === 1
						? `База «${checks[0].name}»: принят`
						: `Принят на всех базах (${okCount}/${checks.length}): ${checks.map((c) => c.name).join(', ')}`,
				};
			}
			const summary = checks.map((c) => `${c.name}: ${c.message}`).join('; ');
			return { ok: false, message: summary };
		}
		const def = draft.id ? this.credentials.defaultInfobaseBindingsForSet(draft.id)[0] : undefined;
		if (def) {
			return { ok: true, message: 'Назначен набором ИБ по умолчанию (привяжите конкретную ИБ для пробы)' };
		}
		return { ok: false, message: 'Привяжите набор к базе, чтобы проверить пароль.' };
	}

	private async importSetFromEnv(): Promise<void> {
		const candidate = extractEnvInfobaseCredentialCandidate(currentRoot());
		if (!candidate) {
			this.post({ type: 'toast', ok: false, message: 'В .env не найдены безопасные параметры DEV_IB_CONNECTION / DEV_IB_USER.' });
			return;
		}
		const existing = this.credentials.list('infobase').find(
			(s) => s.name === candidate.name || s.user === candidate.user
		);
		const saved = existing
			? await this.credentials.update(existing.id, { name: existing.name, user: candidate.user, kind: 'infobase' }, candidate.password)
			: await this.credentials.add({ name: candidate.name, user: candidate.user, kind: 'infobase' }, candidate.password);
		if (!saved) {
			return;
		}
		this.notifyStateChanged();
		await this.pushBaseState();
		this.post({ type: 'setSaveResult', ok: true, id: saved.id, message: `Импортировано из .env: ${saved.name}` });
	}

	private async applyBindings(msg: BindingDrawerMessage): Promise<void> {
		if (!this.credentials.get(msg.setId)) {
			this.post({ type: 'toast', ok: false, message: 'Сначала сохраните набор учётных данных.' });
			return;
		}
		if (msg.mode === 'cluster') {
			await this.credentials.setClusterBindingsForSet(msg.setId, msg.clusterTargets ?? []);
		} else {
			await this.credentials.setInfobaseBindingsForSet(msg.setId, msg.infobaseTargets ?? []);
			for (const def of msg.defaultClusterTargets ?? []) {
				if (def.enabled) {
					await this.credentials.bindDefaultInfobase({
						connectionId: def.connectionId,
						clusterId: def.clusterId,
						setId: msg.setId,
						connectionName: def.connectionName,
						clusterName: def.clusterName,
					});
				} else if (this.credentials.boundDefaultInfobaseSet(def.connectionId, def.clusterId)?.id === msg.setId) {
					await this.credentials.unbindDefaultInfobase(def.connectionId, def.clusterId);
				}
			}
			for (const def of msg.defaultConnectionTargets ?? []) {
				if (def.enabled) {
					await this.credentials.bindDefaultInfobase({
						connectionId: def.connectionId,
						setId: msg.setId,
						connectionName: def.connectionName,
					});
				} else if (this.credentials.boundDefaultInfobaseSet(def.connectionId, undefined)?.id === msg.setId) {
					await this.credentials.unbindDefaultInfobase(def.connectionId, undefined);
				}
			}
		}

		this.bindingDrawerSetId = undefined;
		this.notifyStateChanged();
		await this.pushBaseState();
		if (this.activeConnectionId) {
			await this.loadActiveContextData(false);
		}
		this.post({ type: 'bindingApplied', message: 'Привязки сохранены.' });
	}
}

async function buildHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const uiTheme = readAgyUiThemeConfig();
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'cluster-studio.css')).toString();
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'cluster-studio.js')).toString();
	const template = await loadWebviewTemplate(extensionUri, 'cluster-studio.html');
	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyUiCssUri(webview, extensionUri),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(uiTheme),
		CSS_URI: cssUri,
		JS_URI: jsUri,
	});
}
