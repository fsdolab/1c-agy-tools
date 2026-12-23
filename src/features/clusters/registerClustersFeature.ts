/**
 * Подключение подсистемы администрирования кластеров 1С (`1C-AGY Cluster Studio`).
 *
 * Представление «Кластеры» (`1c-agy-tools-admin-clusters`) — быстрая Studio WebviewView-панель,
 * а все операции, привязки 2.0, таблицы, инфраструктура и свойства открываются в единой
 * полноразмерной вкладке `Консоль кластеров 1С` (`ClusterStudioPanel`).
 */

import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import { isWorkspaceTrusted } from '../../shared/workspaceTrust';
import { HelpAndSupportProvider } from '../projects/helpAndSupportProvider';
import { ClustersAutoRefresh } from './autoRefresh';
import { registerClustersCommands } from './clustersCommands';
import { ClusterService } from './clusterService';
import { ClusterStudioPanel } from './clusterStudioPanel';
import { ClusterStudioSidebarView } from './clusterStudioSidebarView';
import { CLUSTERS_HELP_VIEW_ID, CLUSTERS_VIEW_ID } from './constants';
import { ConnectionStore, type SyncedMemento } from './connectionStore';
import { ClusterCredentialStore } from './credentials';
import { createCredentialsNotifier, type MissingCredentialsEvent } from './credentialsNotify';
import { clearRacRuntimeCache } from './engine/racRuntimeCache';
import { RacClient } from './racClient';
import { disposeClustersResources, RasManager } from './rasManager';
import { affectsClustersSettings } from './settings';

export { disposeClustersResources };

const log = logger.scope('clusters');

/**
 * Регистрирует Studio-панель «Кластеры», `Консоль кластеров 1С` и команды `1c-agy-tools.clusters.*`.
 */
export function registerClustersFeature(context: vscode.ExtensionContext): vscode.Disposable[] {
	const store = new ConnectionStore(context.globalState as SyncedMemento);
	const rasManager = new RasManager({ isTrusted: () => isWorkspaceTrusted() });

	const client = new RacClient();
	const credentials = new ClusterCredentialStore(context.globalState as SyncedMemento, context.secrets);

	let openCredentialsForm: (event?: MissingCredentialsEvent) => Thenable<void> = () =>
		Promise.resolve();
	const service = new ClusterService(
		client,
		credentials,
		createCredentialsNotifier((event) => {
			void openCredentialsForm(event);
		})
	);

	const studio = new ClusterStudioPanel(
		store,
		credentials,
		service,
		context.extensionUri,
		rasManager
	);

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

	openCredentialsForm = (event) =>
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

	const sidebarRegistration = vscode.window.registerWebviewViewProvider(CLUSTERS_VIEW_ID, sidebarView, {
		webviewOptions: { retainContextWhenHidden: true },
	});

	const helpTreeView = vscode.window.createTreeView(CLUSTERS_HELP_VIEW_ID, {
		treeDataProvider: new HelpAndSupportProvider(),
		showCollapseAll: false,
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

	log.info(`Cluster Studio готов, подключений: ${store.list().length}`);

	return [
		rasManager,
		sidebarRegistration,
		sidebarView,
		helpTreeView,
		studio,
		configWatcher,
		autoRefresh,
		...commands,
	];
}
