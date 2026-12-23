/**
 * Регистрация всех команд `1c-agy-tools.clusters.*` поверх `ClusterStudioPanel`
 * и `ClusterStudioSidebarView`.
 *
 * Сохраняет 100% существующих command ID для обратной совместимости палитры команд,
 * горячих клавиш и межпанельного взаимодействия.
 */

import * as vscode from 'vscode';
import { readInfobases } from '../../shared/infobaseList';
import { notifyQuiet } from '../../shared/notify';
import { projectPlatformRoots, projectPlatformVersion } from '../../shared/platformSettings';
import { openExtensionSettings } from '../tools/settingsSections';
import type { ClustersAutoRefresh } from './autoRefresh';
import type { ClusterService } from './clusterService';
import type { ClusterStudioOpenOptions, ClusterStudioPanel } from './clusterStudioPanel';
import type { ClusterStudioSidebarView } from './clusterStudioSidebarView';
import type { ConnectionStore } from './connectionStore';
import type { ClusterCredentialStore } from './credentials';
import {
	DEFAULT_RAGENT_PORT,
	extractServersFromInfobases,
	isLocalHost,
	suggestRasPort,
	type RasManager,
} from './rasManager';
import { readClustersSettings } from './settings';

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

	const openStudio = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.openStudio',
		(options?: ClusterStudioOpenOptions) => studio.open(options)
	);

	const addConnection = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.addConnection',
		() => studio.open({ tab: 'connections', target: { kind: 'connection', id: 'new' } })
	);

	const editCredentials = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.editCredentials',
		() => studio.open({ tab: 'credentials' })
	);

	const bindInfobaseCredentials = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.bindInfobaseCredentials',
		() => studio.open({ tab: 'credentials', target: { kind: 'set', setKind: 'infobase' } })
	);

	const unbindInfobaseCredentials = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.unbindInfobaseCredentials',
		() => studio.open({ tab: 'credentials', target: { kind: 'set', setKind: 'infobase' } })
	);

	const removeConnection = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.removeConnection',
		() => studio.open({ tab: 'connections' })
	);

	const refresh = vscode.commands.registerCommand('1c-agy-tools.clusters.refresh', () => {
		service.clearCache();
		void sidebar.refresh({ force: true });
		void studio.refresh({ force: true });
	});

	const refreshNode = vscode.commands.registerCommand('1c-agy-tools.clusters.refreshNode', () => {
		void sidebar.refresh({ force: true });
		void studio.refresh({ force: true });
	});

	const setAutoRefresh = async (enabled: boolean): Promise<void> => {
		await autoRefresh.set(enabled);
		const interval = readClustersSettings().autoRefreshIntervalMs / 1000;
		notifyQuiet(
			enabled
				? `Автообновление кластеров включено: каждые ${interval} с`
				: 'Автообновление кластеров выключено'
		);
	};

	const enableAutoRefresh = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.enableAutoRefresh',
		() => setAutoRefresh(true)
	);

	const disableAutoRefresh = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.disableAutoRefresh',
		() => setAutoRefresh(false)
	);

	const openSettings = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.openSettings',
		() => openExtensionSettings()
	);

	const showActivity = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.showActivity',
		() => studio.open({ tab: 'sessions' })
	);

	const properties = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.properties',
		() => studio.open({ tab: 'connections' })
	);

	const addAdmin = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.addAdmin',
		() => studio.open({ tab: 'infra' })
	);

	const removeAdmin = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.removeAdmin',
		() => studio.open({ tab: 'infra' })
	);

	const terminateSession = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.terminateSession',
		() => studio.open({ tab: 'sessions' })
	);

	const interruptSessionCall = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.interruptSessionCall',
		() => studio.open({ tab: 'sessions' })
	);

	const turnOffProcess = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.turnOffProcess',
		() => studio.open({ tab: 'infra' })
	);

	const disconnect = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.disconnectConnection',
		() => studio.open({ tab: 'connectionsLocks', subTab: 'connections' })
	);

	const lockSessions = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.lockSessions',
		() => studio.open({ tab: 'infobases' })
	);

	const unlockSessions = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.unlockSessions',
		() => studio.open({ tab: 'infobases' })
	);

	const lockScheduledJobs = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.lockScheduledJobs',
		() => studio.open({ tab: 'infobases' })
	);

	const unlockScheduledJobs = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.unlockScheduledJobs',
		() => studio.open({ tab: 'infobases' })
	);

	const terminateInfobaseSessions = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.terminateInfobaseSessions',
		() => studio.open({ tab: 'infobases' })
	);

	const dropInfobase = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.dropInfobase',
		() => studio.open({ tab: 'infobases' })
	);

	const startLocalRas = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.startLocalRas',
		async () => {
			if (!rasManager) {
				return;
			}
			let ragentHost = '127.0.0.1';
			let ragentPort = DEFAULT_RAGENT_PORT;
			const candidates = extractServersFromInfobases(readInfobases());
			if (candidates.length === 1) {
				ragentHost = candidates[0].host;
				ragentPort = candidates[0].ragentPort;
			} else if (candidates.length > 1) {
				const picked = await vscode.window.showQuickPick(
					[
						...candidates.map((c) => ({
							label: `${c.host}:${c.ragentPort}`,
							description: `ragent:${c.ragentPort} → ras:${c.rasPort}`,
							detail: `ИБ: ${c.infobaseNames.join(', ')}`,
							host: c.host,
							port: c.ragentPort,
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
			const localTarget = isLocalHost(ragentHost);
			const rasPort = localTarget
				? preferredRasPort
				: await rasManager.findFreeLocalPort(preferredRasPort, store.listLocalRasPorts());

			const res = await vscode.window.withProgress(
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
			if (!res.ok) {
				void vscode.window.showErrorMessage(res.message);
				return;
			}
			if (localTarget) {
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
			notifyQuiet(res.message);
		}
	);

	const stopLocalRas = vscode.commands.registerCommand(
		'1c-agy-tools.clusters.stopLocalRas',
		async () => {
			if (!rasManager) {
				return;
			}
			const res = await rasManager.stopLocalRas();
			service.clearCache();
			await sidebar.refresh({ force: false });
			await studio.notifyExternalChange();
			if (res.stoppedPorts.length > 0) {
				notifyQuiet(`Локальный RAS остановлен (порт: ${res.stoppedPorts.join(', ')})`);
			} else if (res.skippedExternalPorts.length > 0) {
				void vscode.window.showInformationMessage(
					`RAS на порту ${res.skippedExternalPorts.join(', ')} запущен внешним процессом и не останавливается расширением.`
				);
			} else {
				notifyQuiet('Активных локальных процессов RAS, запущенных расширением, нет.');
			}
		}
	);

	return [
		openStudio,
		addConnection,
		editCredentials,
		bindInfobaseCredentials,
		unbindInfobaseCredentials,
		removeConnection,
		refresh,
		refreshNode,
		enableAutoRefresh,
		disableAutoRefresh,
		openSettings,
		showActivity,
		properties,
		addAdmin,
		removeAdmin,
		terminateSession,
		interruptSessionCall,
		turnOffProcess,
		disconnect,
		lockSessions,
		unlockSessions,
		lockScheduledJobs,
		unlockScheduledJobs,
		terminateInfobaseSessions,
		dropInfobase,
		startLocalRas,
		stopLocalRas,
	];
}
