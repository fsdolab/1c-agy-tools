/**
 * Вспомогательные хост-адаптеры консоли кластеров 1С:
 * - чтение настроек `1c-agy-tools.clusters.*`;
 * - таймер автообновления {@link ClustersAutoRefresh};
 * - интерактивные диалоги подтверждения и ввода параметров.
 *
 * @module clustersHostHelpers
 */

import * as vscode from 'vscode';
import { logger } from '../../shared/runtime/structuredLogger';
import { AUTO_REFRESH_CONTEXT_KEY } from './engine/clusterDomainModel';
import type { InfobaseDropMode } from './engine/racProtocol';

const log = logger.scope('clusters');

// ============================================================================
// Настройки
// ============================================================================

export interface ClustersSettings {
	timeoutMs: number;
	autoRefreshEnabled: boolean;
	autoRefreshIntervalMs: number;
	confirmDestructiveActions: boolean;
}

export function readClustersSettings(): ClustersSettings {
	const cfg = vscode.workspace.getConfiguration('1c-agy-tools.clusters');
	return {
		timeoutMs: Math.max(1, cfg.get<number>('timeoutSeconds', 30)) * 1000,
		autoRefreshEnabled: cfg.get<boolean>('autoRefresh.enabled', false),
		autoRefreshIntervalMs: Math.max(5, cfg.get<number>('autoRefresh.intervalSeconds', 30)) * 1000,
		confirmDestructiveActions: cfg.get<boolean>('confirmDestructiveActions', true),
	};
}

export function affectsClustersSettings(event: vscode.ConfigurationChangeEvent): boolean {
	return event.affectsConfiguration('1c-agy-tools.clusters');
}

// ============================================================================
// Автообновление
// ============================================================================

export class ClustersAutoRefresh {
	private timer: NodeJS.Timeout | undefined;

	constructor(
		private readonly refresh: () => void,
		private readonly isViewVisible: () => boolean,
		private readonly onStateChanged: (enabled: boolean) => void
	) {}

	apply(): void {
		const settings = readClustersSettings();
		this.stop();
		this.onStateChanged(settings.autoRefreshEnabled);
		void vscode.commands.executeCommand(
			'setContext',
			AUTO_REFRESH_CONTEXT_KEY,
			settings.autoRefreshEnabled
		);
		if (!settings.autoRefreshEnabled) {
			return;
		}
		log.info(`автообновление кластеров: каждые ${settings.autoRefreshIntervalMs / 1000} с`);
		this.timer = setInterval(() => {
			if (this.isViewVisible()) {
				this.refresh();
			}
		}, settings.autoRefreshIntervalMs);
	}

	async set(enabled: boolean): Promise<void> {
		const cfg = vscode.workspace.getConfiguration('1c-agy-tools.clusters');
		await cfg.update('autoRefresh.enabled', enabled, vscode.ConfigurationTarget.Global);
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	dispose(): void {
		this.stop();
	}
}

// ============================================================================
// Интерактивные диалоги
// ============================================================================

export interface SessionLockPrompt {
	deniedMessage: string;
	permissionCode: string;
}

export type TerminateChoice = { confirmed: false } | { confirmed: true; errorMessage?: string };

export async function promptSessionLock(infobaseName: string): Promise<SessionLockPrompt | undefined> {
	const deniedMessage = await vscode.window.showInputBox({
		title: `Блокировка сеансов базы «${infobaseName}»`,
		prompt: 'Сообщение, которое увидит пользователь при попытке начать сеанс',
		value: 'Выполняется обслуживание информационной базы',
		ignoreFocusOut: true,
	});
	if (deniedMessage === undefined) {
		return undefined;
	}
	const permissionCode = await vscode.window.showInputBox({
		title: `Блокировка сеансов базы «${infobaseName}»`,
		prompt: 'Код разрешения, позволяющий начать сеанс вопреки блокировке',
		value: 'KeyCode',
		ignoreFocusOut: true,
	});
	if (permissionCode === undefined) {
		return undefined;
	}
	return { deniedMessage, permissionCode };
}

export async function promptInfobaseDropMode(
	infobaseName: string
): Promise<InfobaseDropMode | undefined> {
	const options: Array<vscode.QuickPickItem & { mode: InfobaseDropMode }> = [
		{
			label: 'Только из кластера',
			detail: 'База данных на сервере СУБД остаётся',
			mode: 'keep',
		},
		{
			label: 'Вместе с базой данных',
			detail: 'База данных удаляется на сервере СУБД',
			mode: 'drop',
		},
		{
			label: 'Очистить базу данных',
			detail: 'Данные удаляются, пустая база данных остаётся на сервере СУБД',
			mode: 'clear',
		},
	];
	const picked = await vscode.window.showQuickPick(options, {
		title: `Удаление базы «${infobaseName}»`,
		placeHolder: 'Что сделать с базой данных',
		ignoreFocusOut: true,
	});
	return picked?.mode;
}

export async function confirmSessionAction(title: string, detail: string): Promise<TerminateChoice> {
	const plainTitle = 'Выполнить';
	const withMessageTitle = 'С сообщением…';
	const choice = await vscode.window.showWarningMessage(
		title,
		{ modal: true, detail },
		{ title: plainTitle },
		{ title: withMessageTitle }
	);
	if (choice?.title === plainTitle) {
		return { confirmed: true };
	}
	if (choice?.title !== withMessageTitle) {
		return { confirmed: false };
	}
	const errorMessage = await vscode.window.showInputBox({
		title,
		prompt: 'Сообщение, которое увидит пользователь',
		value: 'Выполняется обслуживание информационной базы',
		ignoreFocusOut: true,
	});
	return errorMessage === undefined ? { confirmed: false } : { confirmed: true, errorMessage };
}

export async function confirmAction(
	title: string,
	detail: string,
	confirmLabel: string
): Promise<boolean> {
	const choice = await vscode.window.showWarningMessage(
		title,
		{ modal: true, detail },
		{ title: confirmLabel }
	);
	return choice?.title === confirmLabel;
}
