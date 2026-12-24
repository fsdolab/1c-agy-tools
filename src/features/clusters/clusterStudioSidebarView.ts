/**
 * Боковая Studio-панель «Кластеры» (`1c-agy-tools-admin-clusters` WebviewView).
 *
 * Заменяет донорское 5-уровневое TreeView (`ClustersProvider`) на быструю панель
 * в едином стиле `1C-AGY Studio UI` (как `ProjectsStudioViewProvider`):
 * - карточки серверов с живым статусом RAS (параллельные TCP-зонды, 400 мс);
 * - 1-клик кнопка «▶ Запустить RAS» прямо на оффлайн-карточке (`127.0.0.1`);
 * - раскрываемые кластеры и список ИБ (из SWR-кэша без N+1 auth-шторма);
 * - мгновенное открытие единой `Консоли кластеров 1С` на нужном сервере/кластере/вкладке.
 */

import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	agyUiThemeHtmlAttrs,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { readInfobases } from '../../shared/runtime/platformLocator';
import { logger } from '../../shared/runtime/structuredLogger';
import { notifyQuiet } from '../../shared/runtime/structuredLogger';
import { projectPlatformRoots, projectPlatformVersion } from '../../shared/runtime/platformConfig';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import type { ClusterStudioOpenOptions, ClusterStudioPanel } from './clusterStudioPanel';
import type { ConnectionStore } from './engine/clusterConnectionStore';
import type { ClusterCredentialStore } from './credentialStore';
import type { ClusterInfo, InfobaseInfo } from './engine/clusterDomainModel';
import type { ClusterService } from './engine/clusterService';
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
	type RasManager,
	type RasOwnershipStatus,
} from './rasManager';

const log = logger.scope('clusters');

interface SidebarMessage {
	readonly type?: string;
	readonly connectionId?: string;
	readonly clusterId?: string;
	readonly infobaseId?: string;
	readonly infobaseName?: string;
	readonly tab?: ClusterStudioOpenOptions['tab'];
}

export class ClusterStudioSidebarView implements vscode.WebviewViewProvider, vscode.Disposable {
	private view: vscode.WebviewView | undefined;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly expandedConnections = new Set<string>();
	private readonly expandedClusters = new Set<string>();
	private readonly clustersByConn = new Map<string, ClusterInfo[]>();
	private readonly infobasesByCluster = new Map<string, InfobaseInfo[]>();
	private readonly errorsByConn = new Map<string, string>();
	private readonly statusByConn = new Map<string, RasOwnershipStatus>();
	private readonly conflictByConn = new Map<string, string>();

	constructor(
		private readonly store: ConnectionStore,
		private readonly credentials: ClusterCredentialStore,
		private readonly service: ClusterService,
		private readonly studio: ClusterStudioPanel,
		private readonly extensionUri: vscode.Uri,
		private readonly rasManager?: RasManager
	) {
		this.disposables.push(
			onDidChangeAnyTheme((uiTheme) => {
				this.post({ type: 'agyThemeChanged', uiTheme });
			})
		);
	}

	isVisible(): boolean {
		return Boolean(this.view?.visible);
	}

	dispose(): void {
		for (const d of this.disposables) {
			d.dispose();
		}
		this.disposables.length = 0;
	}

	async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
		this.view = webviewView;
		webviewView.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'resources', 'webview')],
		};
		webviewView.webview.html = await buildHtml(webviewView.webview, this.extensionUri);
		webviewView.webview.onDidReceiveMessage((msg: SidebarMessage) => {
			void this.handleMessage(msg).catch((err) => {
				log.warn(`ошибка sidebar кластеров: ${err instanceof Error ? err.message : String(err)}`);
			});
		});
		webviewView.onDidChangeVisibility(() => {
			if (webviewView.visible) {
				void this.refresh({ force: false });
			}
		});
		webviewView.onDidDispose(() => {
			this.view = undefined;
		});
		await this.refresh({ force: false });
	}

	/** Обновляет статусы серверов и раскрытых веток. */
	async refresh(options: { force?: boolean } = {}): Promise<void> {
		if (!this.view) {
			return;
		}
		const conns = this.store.list();
		if (options.force) {
			this.service.clearCache();
			this.errorsByConn.clear();
		}

		// Параллельные быстрые TCP-зонды (максимум ~500 мс на все серверы!)
		if (this.rasManager && conns.length > 0) {
			const map = await this.rasManager.getPortStatusesBatch(
				conns.map((c) => {
					const ep = resolveConnectionEndpoints(c);
					return { host: ep.rasHost, port: ep.rasPort };
				})
			);
			this.statusByConn.clear();
			this.conflictByConn.clear();
			for (const conn of conns) {
				const ep = resolveConnectionEndpoints(conn);
				const key = `${ep.rasHost.trim().toLowerCase()}:${ep.rasPort}`;
				const rawStatus = map.get(key) ?? 'stopped';
				const evaluation = evaluateConnectionRasStatus(conn, rawStatus, this.rasManager);
				this.statusByConn.set(conn.id, evaluation.status);
				if (evaluation.conflict) {
					this.conflictByConn.set(conn.id, evaluation.conflict);
				}
			}
		}

		// Подтягиваем кэшированную топологию без блокировки
		const topo = this.service.getCachedTopology(conns.map((c) => c.id));
		for (const conn of conns) {
			if (topo.clustersByConnection[conn.id]) {
				this.clustersByConn.set(conn.id, topo.clustersByConnection[conn.id]);
			}
		}
		for (const [key, ibs] of Object.entries(topo.infobasesByCluster)) {
			this.infobasesByCluster.set(key, ibs);
		}

		// Для раскрытых доступных серверов обновляем кластеры
		await Promise.all(
			conns
				.filter((c) => this.expandedConnections.has(c.id) && this.statusByConn.get(c.id) !== 'stopped')
				.map((c) => this.loadConnectionClusters(c.id, options.force === true))
		);

		this.pushState();
	}

	private async loadConnectionClusters(connectionId: string, force: boolean): Promise<void> {
		const conn = this.store.get(connectionId);
		if (!conn) {
			return;
		}
		const res = await this.service.listClusters(conn, { force });
		if (!res.ok) {
			this.errorsByConn.set(connectionId, res.failure.message);
			return;
		}
		this.errorsByConn.delete(connectionId);
		this.clustersByConn.set(connectionId, res.value);
		const ep = resolveConnectionEndpoints(conn);
		const evalRes = evaluateConnectionRasStatus(
			conn,
			this.rasManager?.isOwnedPort(ep.rasPort) && ep.isLocalRas ? 'owned' : 'external',
			this.rasManager
		);
		this.statusByConn.set(connectionId, evalRes.status);
		if (evalRes.conflict) {
			this.conflictByConn.set(connectionId, evalRes.conflict);
		} else {
			this.conflictByConn.delete(connectionId);
		}
	}

	private async loadClusterInfobases(connectionId: string, clusterId: string, force: boolean): Promise<void> {
		const conn = this.store.get(connectionId);
		if (!conn) {
			return;
		}
		const res = await this.service.listInfobases(conn, clusterId, { force });
		if (res.ok) {
			this.infobasesByCluster.set(`${connectionId}::${clusterId}`, res.value);
		}
	}

	private pushState(): void {
		const conns = this.store.list();
		const servers = conns.map((conn) => {
			const ep = resolveConnectionEndpoints(conn);
			const status = this.statusByConn.get(conn.id) ?? this.rasManager?.getCachedStatus(ep.rasHost, ep.rasPort) ?? 'stopped';
			const isLocal = ep.isLocalRas;
			const clusters = (this.clustersByConn.get(conn.id) ?? []).map((cl) => {
				const clKey = `${conn.id}::${cl.id}`;
				const infobases = (this.infobasesByCluster.get(clKey) ?? []).map((ib) => {
					const resolved = this.credentials.resolveInfobaseWithSource(conn.id, cl.id, ib.id);
					return {
						id: ib.id,
						name: ib.name,
						descr: ib.descr,
						hasCreds: Boolean(resolved),
						boundSetName: resolved?.set.name ?? '',
					};
				});
				return {
					id: cl.id,
					name: cl.name || cl.host,
					address: cl.port ? `${cl.host}:${cl.port}` : cl.host,
					expanded: this.expandedClusters.has(clKey),
					infobases,
				};
			});
			return {
				id: conn.id,
				name: conn.name,
				host: ep.rasHost,
				port: ep.rasPort,
				rasMode: ep.rasMode,
				ragentHost: ep.ragentHost,
				ragentPort: ep.ragentPort,
				rasConflict: this.conflictByConn.get(conn.id) ?? '',
				status,
				isLocal,
				expanded: this.expandedConnections.has(conn.id),
				error: this.errorsByConn.get(conn.id) ?? '',
				clusters,
			};
		});

		const v8iCount = extractServersFromInfobases(readInfobases()).length;
		this.post({
			type: 'state',
			servers,
			v8iServerCount: v8iCount,
			uiTheme: readAgyUiThemeConfig(),
		});
	}

	private post(payload: Record<string, unknown>): void {
		void this.view?.webview.postMessage(payload);
	}

	private async handleMessage(msg: SidebarMessage): Promise<void> {
		switch (msg.type) {
			case 'ready':
				await this.refresh({ force: false });
				return;
			case 'refresh':
				await this.refresh({ force: true });
				return;
			case 'openStudio':
				await this.studio.open({
					tab: msg.tab ?? 'infobases',
					connectionId: msg.connectionId,
					clusterId: msg.clusterId,
					infobaseId: msg.infobaseId,
					infobaseName: msg.infobaseName,
				});
				return;
			case 'addConnection':
				await this.studio.open({ tab: 'connections', target: { kind: 'connection', id: 'new' } });
				return;
			case 'editConnection':
				await this.studio.open({ tab: 'connections', target: { kind: 'connection', id: msg.connectionId } });
				return;
			case 'editCredentials':
				await this.studio.open({ tab: 'credentials' });
				return;
			case 'deleteConnection':
				if (msg.connectionId) {
					const conn = this.store.get(msg.connectionId);
					await this.store.remove(msg.connectionId);
					await this.credentials.forgetConnection(msg.connectionId);
					this.expandedConnections.delete(msg.connectionId);
					if (conn) {
						notifyQuiet(`Подключение «${conn.name}» удалено`);
					}
					await this.refresh({ force: false });
					await this.studio.notifyExternalChange();
				}
				return;
			case 'importV8i': {
				const candidates = extractServersFromInfobases(readInfobases());
				if (candidates.length === 0) {
					void vscode.window.showInformationMessage('В списке ibases.v8i нет серверных баз (Srvr="...").');
					return;
				}
				let added = 0;
				for (const c of candidates) {
					if (this.store.findByRagent(c.host, c.ragentPort) || this.store.findByAddress(c.host, c.rasPort)) {
						continue;
					}
					if (isLocalHost(c.host)) {
						await this.store.add({
							name: c.ragentPort === DEFAULT_RAGENT_PORT ? c.host : `${c.host} (:${c.ragentPort})`,
							host: c.host,
							port: c.rasPort,
							ragentHost: c.host,
							ragentPort: c.ragentPort,
						});
					} else {
						const remoteRasOk = await probeTcpPort(c.host, c.rasPort, 400);
						if (remoteRasOk) {
							await this.store.add({
								name: c.ragentPort === DEFAULT_RAGENT_PORT ? c.host : `${c.host}:${c.ragentPort}`,
								host: c.host,
								port: c.rasPort,
								ragentPort: c.ragentPort,
							});
						} else {
							const freePort = this.rasManager
								? await this.rasManager.findFreeLocalPort(c.rasPort, this.store.listLocalRasPorts())
								: c.rasPort;
							await this.store.add({
								name: `${c.host}:${c.ragentPort}`,
								host: '127.0.0.1',
								port: freePort,
								rasMode: 'localProxy',
								ragentHost: c.host,
								ragentPort: c.ragentPort,
							});
						}
					}
					added += 1;
				}
				notifyQuiet(added > 0 ? `Добавлено серверов из ibases.v8i: ${added}` : 'Все серверы из ibases.v8i уже добавлены.');
				await this.refresh({ force: false });
				await this.studio.notifyExternalChange();
				return;
			}
			case 'toggleConnection':
				if (msg.connectionId) {
					if (this.expandedConnections.has(msg.connectionId)) {
						this.expandedConnections.delete(msg.connectionId);
					} else {
						this.expandedConnections.add(msg.connectionId);
						await this.loadConnectionClusters(msg.connectionId, false);
					}
					this.pushState();
				}
				return;
			case 'toggleCluster':
				if (msg.connectionId && msg.clusterId) {
					const key = `${msg.connectionId}::${msg.clusterId}`;
					if (this.expandedClusters.has(key)) {
						this.expandedClusters.delete(key);
					} else {
						this.expandedClusters.add(key);
						await this.loadClusterInfobases(msg.connectionId, msg.clusterId, false);
					}
					this.pushState();
				}
				return;
			case 'startLocalRas': {
				if (!this.rasManager) {
					return;
				}
				const conn = msg.connectionId ? this.store.get(msg.connectionId) : undefined;
				let ragentHost = '127.0.0.1';
				let ragentPort = DEFAULT_RAGENT_PORT;
				let rasPort = DEFAULT_RAS_PORT;
				let updatedConn = conn;
				if (conn) {
					const ep = resolveConnectionEndpoints(conn);
					if (ep.rasMode !== 'localProxy' && !isLocalHost(ep.rasHost)) {
						ragentHost = ep.rasHost;
						ragentPort = isLikelyRagentPort(ep.rasPort)
							? ep.rasPort
							: (conn.ragentPort ?? inferRagentPort(ep.rasPort));
						rasPort = await this.rasManager.findFreeLocalPort(
							suggestRasPort(ragentPort),
							this.store.listLocalRasPorts(conn.id)
						);
						updatedConn = await this.store.update(conn.id, {
							name: conn.name,
							host: '127.0.0.1',
							port: rasPort,
							platformVersion: conn.platformVersion,
							rasMode: 'localProxy',
							ragentHost,
							ragentPort,
						}) ?? conn;
					} else {
						ragentHost = ep.ragentHost;
						ragentPort = ep.ragentPort;
						rasPort = ep.rasPort;
					}
				}
				const res = await this.rasManager.startLocalRas({
					ragentHost,
					ragentPort,
					rasPort,
					platformRoots: projectPlatformRoots(),
					requestedVersion: updatedConn?.platformVersion ?? projectPlatformVersion(),
				});
				if (!res.ok) {
					void vscode.window.showErrorMessage(res.message);
					return;
				}
				if (updatedConn) {
					this.service.invalidateConnection(updatedConn);
					this.expandedConnections.add(updatedConn.id);
				} else {
					this.service.clearCache();
					if (!this.store.findByAddress(ragentHost, rasPort)) {
						const created = await this.store.add({
							name: ragentHost,
							host: '127.0.0.1',
							port: rasPort,
							ragentHost,
							ragentPort,
						});
						this.expandedConnections.add(created.id);
					}
				}
				notifyQuiet(res.message);
				await this.refresh({ force: true });
				await this.studio.notifyExternalChange();
				return;
			}
			case 'stopLocalRas': {
				if (!this.rasManager) {
					return;
				}
				const conn = msg.connectionId ? this.store.get(msg.connectionId) : undefined;
				const res = await this.rasManager.stopLocalRas(conn?.port);
				this.service.clearCache();
				if (res.stoppedPorts.length > 0) {
					notifyQuiet(`Локальный RAS остановлен (порт: ${res.stoppedPorts.join(', ')})`);
				}
				await this.refresh({ force: false });
				await this.studio.notifyExternalChange();
				return;
			}
		}
	}
}

async function buildHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const uiTheme = readAgyUiThemeConfig();
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'cluster-sidebar.css')).toString();
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'cluster-sidebar.js')).toString();
	const template = await loadWebviewTemplate(extensionUri, 'cluster-sidebar.html');
	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyUiCssUri(webview, extensionUri),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(uiTheme),
		CSS_URI: cssUri,
		JS_URI: jsUri,
	});
}
