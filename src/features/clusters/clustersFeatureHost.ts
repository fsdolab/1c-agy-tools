/**
 * Единый хост подсистемы администрирования кластеров 1С (`1C-AGY Cluster Studio`):
 * регистрация боковой панели, панели консоли, автообновления и команд `1c-agy-tools.clusters.*`.
 *
 * @module clusters/clustersFeatureHost
 */

import * as vscode from 'vscode';
import { projectPlatformRoots, projectPlatformVersion } from '../../shared/runtime/platformConfig';
import { readInfobases } from '../../shared/runtime/platformLocator';
import { logger, notifyQuiet } from '../../shared/runtime/structuredLogger';
import { isWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import { openExtensionSettings } from '../tools/toolsModel';
import { affectsClustersSettings, ClustersAutoRefresh, readClustersSettings } from './clustersHostHelpers';
import { ClusterStudioPanel, type ClusterStudioOpenOptions } from './clusterStudioPanel';
import { ClusterStudioSidebarView } from './clusterStudioSidebarView';
import { ClusterCredentialStore, createCredentialsNotifier } from './credentialStore';
import { ConnectionStore, type SyncedMemento } from './engine/clusterConnectionStore';
import type { MissingCredentialsEvent } from './engine/clusterCredentialsCore';
import { CLUSTERS_VIEW_ID } from './engine/clusterDomainModel';
import { ClusterService } from './engine/clusterService';
import { RacClient } from './engine/racProtocol';
import { clearRacRuntimeCache } from './engine/racRuntimeCache';
import {
	DEFAULT_RAGENT_PORT,
	disposeClustersResources,
	extractServersFromInfobases,
	isLocalHost,
	RasManager,
	suggestRasPort,
} from './rasManager';

export { disposeClustersResources };

const clustersLog = logger.scope('clusters');

export interface ClustersCommandsDeps {
	store: ConnectionStore;
	sidebar: ClusterStudioSidebarView;
	studio: ClusterStudioPanel;
	service: ClusterService;
	credentials: ClusterCredentialStore;
	autoRefresh: ClustersAutoRefresh;
	rasManager?: RasManager;
}

export function registerClustersCommands(deps: ClustersCommandsDeps): vscode.Disposable[] {
	const { store, sidebar, studio, service, autoRefresh, rasManager } = deps;

	const switchAutoRefresh = async (enabled: boolean): Promise<void> => {
		await autoRefresh.set(enabled);
		const intervalSec = readClustersSettings().autoRefreshIntervalMs / 1000;
		notifyQuiet(
			enabled
				? `Автообновление кластеров включено: каждые ${intervalSec} с`
				: 'Автообновление кластеров выключено'
		);
	};

	const handleStartLocalRas = async (): Promise<void> => {
		if (!rasManager) {
			return;
		}
		let ragentHost = '127.0.0.1';
		let ragentPort = DEFAULT_RAGENT_PORT;
		const serverCandidates = extractServersFromInfobases(readInfobases());
		if (serverCandidates.length === 1) {
			ragentHost = serverCandidates[0].host;
			ragentPort = serverCandidates[0].ragentPort;
		} else if (serverCandidates.length > 1) {
			const picked = await vscode.window.showQuickPick(
				[
					...serverCandidates.map((item) => ({
						label: `${item.host}:${item.ragentPort}`,
						description: `ragent:${item.ragentPort} → ras:${item.rasPort}`,
						detail: `ИБ: ${item.infobaseNames.join(', ')}`,
						host: item.host,
						port: item.ragentPort,
					})),
					{
						label: '127.0.0.1',
						description: `ragent:${DEFAULT_RAGENT_PORT} → ras:${suggestRasPort(DEFAULT_RAGENT_PORT)}`,
						detail: 'Локальный сервер по умолчанию',
						host: '127.0.0.1',
						port: DEFAULT_RAGENT_PORT,
					},
				],
				{ title: 'Сервер 1С для запуска локального RAS' }
			);
			if (!picked) {
				return;
			}
			ragentHost = picked.host;
			ragentPort = picked.port;
		}

		const preferredRasPort = suggestRasPort(ragentPort);
		const isLocal = isLocalHost(ragentHost);
		const rasPort = isLocal
			? preferredRasPort
			: await rasManager.findFreeLocalPort(preferredRasPort, store.listLocalRasPorts());

		const startResult = await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Window, title: `Запускаю локальный RAS (${rasPort})` },
			() =>
				rasManager.startLocalRas({
					ragentHost,
					ragentPort,
					rasPort,
					platformRoots: projectPlatformRoots(),
					requestedVersion: projectPlatformVersion(),
				})
		);
		if (!startResult.ok) {
			void vscode.window.showErrorMessage(startResult.message);
			return;
		}

		if (isLocal) {
			if (!store.findByAddress('127.0.0.1', rasPort) && !store.findByAddress('localhost', rasPort)) {
				await store.add({
					name: ragentPort === DEFAULT_RAGENT_PORT ? 'localhost' : `localhost (:${ragentPort})`,
					host: '127.0.0.1',
					port: rasPort,
					ragentHost: '127.0.0.1',
					ragentPort,
				});
			}
		} else if (!store.findByRagent(ragentHost, ragentPort)) {
			await store.add({
				name: `${ragentHost}:${ragentPort} (лок. RAS)`,
				host: '127.0.0.1',
				port: rasPort,
				rasMode: 'localProxy',
				ragentHost,
				ragentPort,
			});
		}

		service.clearCache();
		await sidebar.refresh({ force: true });
		await studio.notifyExternalChange();
		notifyQuiet(startResult.message);
	};

	const handleStopLocalRas = async (): Promise<void> => {
		if (!rasManager) {
			return;
		}
		const stopResult = await rasManager.stopLocalRas();
		service.clearCache();
		await sidebar.refresh({ force: false });
		await studio.notifyExternalChange();
		if (stopResult.stoppedPorts.length > 0) {
			notifyQuiet(`Локальный RAS остановлен (порт: ${stopResult.stoppedPorts.join(', ')})`);
		} else if (stopResult.skippedExternalPorts.length > 0) {
			void vscode.window.showInformationMessage(
				`RAS на порту ${stopResult.skippedExternalPorts.join(', ')} запущен внешним процессом и не останавливается расширением.`
			);
		} else {
			notifyQuiet('Активных локальных процессов RAS, запущенных расширением, нет.');
		}
	};

	return [
		vscode.commands.registerCommand('1c-agy-tools.clusters.openStudio', (options?: ClusterStudioOpenOptions) =>
			studio.open(options)
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.addConnection', () =>
			studio.open({ tab: 'connections', target: { kind: 'connection', id: 'new' } })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.editCredentials', () =>
			studio.open({ tab: 'credentials' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.bindInfobaseCredentials', () =>
			studio.open({ tab: 'credentials', target: { kind: 'set', setKind: 'infobase' } })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.unbindInfobaseCredentials', () =>
			studio.open({ tab: 'credentials', target: { kind: 'set', setKind: 'infobase' } })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.removeConnection', () =>
			studio.open({ tab: 'connections' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.refresh', () => {
			service.clearCache();
			void sidebar.refresh({ force: true });
			void studio.refresh({ force: true });
		}),
		vscode.commands.registerCommand('1c-agy-tools.clusters.refreshNode', () => {
			void sidebar.refresh({ force: true });
			void studio.refresh({ force: true });
		}),
		vscode.commands.registerCommand('1c-agy-tools.clusters.enableAutoRefresh', () =>
			switchAutoRefresh(true)
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.disableAutoRefresh', () =>
			switchAutoRefresh(false)
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.openSettings', () => openExtensionSettings()),
		vscode.commands.registerCommand('1c-agy-tools.clusters.showActivity', () =>
			studio.open({ tab: 'sessions' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.properties', () =>
			studio.open({ tab: 'connections' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.addAdmin', () => studio.open({ tab: 'infra' })),
		vscode.commands.registerCommand('1c-agy-tools.clusters.removeAdmin', () => studio.open({ tab: 'infra' })),
		vscode.commands.registerCommand('1c-agy-tools.clusters.terminateSession', () =>
			studio.open({ tab: 'sessions' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.interruptSessionCall', () =>
			studio.open({ tab: 'sessions' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.turnOffProcess', () =>
			studio.open({ tab: 'infra' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.disconnectConnection', () =>
			studio.open({ tab: 'connectionsLocks', subTab: 'connections' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.lockSessions', () =>
			studio.open({ tab: 'infobases' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.unlockSessions', () =>
			studio.open({ tab: 'infobases' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.lockScheduledJobs', () =>
			studio.open({ tab: 'infobases' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.unlockScheduledJobs', () =>
			studio.open({ tab: 'infobases' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.terminateInfobaseSessions', () =>
			studio.open({ tab: 'infobases' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.dropInfobase', () =>
			studio.open({ tab: 'infobases' })
		),
		vscode.commands.registerCommand('1c-agy-tools.clusters.startLocalRas', handleStartLocalRas),
		vscode.commands.registerCommand('1c-agy-tools.clusters.stopLocalRas', handleStopLocalRas),
	];
}

/** Регистрирует боковую панель «Кластеры», вкладку «Консоль кластеров 1С» и команды. */
export function registerClustersFeature(context: vscode.ExtensionContext): vscode.Disposable[] {
	const state = context.globalState as SyncedMemento;
	const store = new ConnectionStore(state);
	const rasManager = new RasManager({ isTrusted: () => isWorkspaceTrusted() });
	const client = new RacClient();
	const credentials = new ClusterCredentialStore(state, context.secrets);

	let openCredentialsTab: (event?: MissingCredentialsEvent) => Thenable<void> = () => Promise.resolve();
	const service = new ClusterService(
		client,
		credentials,
		createCredentialsNotifier((event) => {
			void openCredentialsTab(event);
		})
	);

	const studio = new ClusterStudioPanel(store, credentials, service, context.extensionUri, rasManager);
	const sidebarView = new ClusterStudioSidebarView(
		store,
		credentials,
		service,
		studio,
		context.extensionUri,
		rasManager
	);

	studio.setOnDidChangeState(() => {
		void sidebarView.refresh({ force: false });
	});

	openCredentialsTab = (event) =>
		studio.open({
			tab: 'credentials',
			target: {
				kind: 'set',
				setKind: event?.kind.startsWith('infobase')
					? 'infobase'
					: event?.kind.startsWith('agent')
						? 'agent'
						: 'cluster',
			},
		});

	const sidebarReg = vscode.window.registerWebviewViewProvider(CLUSTERS_VIEW_ID, sidebarView, {
		webviewOptions: { retainContextWhenHidden: true },
	});

	const autoRefresh = new ClustersAutoRefresh(
		() => {
			void sidebarView.refresh({ force: true });
			void studio.refresh({ force: true });
		},
		() => sidebarView.isVisible() || studio.isVisible(),
		() => undefined
	);
	autoRefresh.apply();

	const configWatcher = vscode.workspace.onDidChangeConfiguration((event) => {
		if (!affectsClustersSettings(event)) {
			return;
		}
		clearRacRuntimeCache();
		service.clearCache();
		autoRefresh.apply();
		void sidebarView.refresh({ force: true });
		void studio.refresh({ force: true });
	});

	const commands = registerClustersCommands({
		store,
		sidebar: sidebarView,
		studio,
		service,
		credentials,
		autoRefresh,
		rasManager,
	});

	clustersLog.info(`Cluster Studio готов, подключений: ${store.list().length}`);

	return [
		rasManager,
		sidebarReg,
		sidebarView,
		studio,
		configWatcher,
		autoRefresh,
		...commands,
	];
}
