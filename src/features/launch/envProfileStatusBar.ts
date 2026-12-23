/**
 * Status Bar — активная привязка ИБ / профиль проекта.
 *
 * Показывает информационную базу по умолчанию из `.agt/infobase-links.json`
 * или `.env`; клик открывает нативный Studio-редактор профилей.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseDotEnv } from '../../shared/dotEnv';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';

function readDevIbStatusLabel(workspaceRoot: string): string | undefined {
	const envPath = path.join(workspaceRoot, '.env');
	try {
		if (!fs.existsSync(envPath)) {
			return undefined;
		}
		const map = parseDotEnv(fs.readFileSync(envPath, 'utf8'), (n) => process.env[n]);
		const conn = (map.get('DEV_IB_CONNECTION') ?? map.get('IB_CONNECTION') ?? map.get('ONEC_IB_CONNECTION') ?? '').trim();
		if (!conn) {
			return undefined;
		}
		const refMatch = /Ref\s*=\s*"?([^";]+)"?/i.exec(conn);
		return refMatch?.[1]?.trim() || conn;
	} catch {
		return undefined;
	}
}

let statusItem: vscode.StatusBarItem | undefined;

/**
 * Создаёт (однократно) элемент статусной строки для профиля / ИБ проекта.
 *
 * @returns Элемент статусной строки
 */
export function ensureEnvProfileStatusBar(): vscode.StatusBarItem {
	if (!statusItem) {
		// Левее окружения, автономного сервера (priority 1) и «Проектов 1С» (priority 0)
		statusItem = vscode.window.createStatusBarItem(
			'1c-agy-tools.env.profile',
			vscode.StatusBarAlignment.Left,
			2
		);
		statusItem.name = '1С: Профиль и ИБ';
		statusItem.command = '1c-agy-tools.env.openProfileEditor';
	}
	return statusItem;
}

/**
 * Обновляет содержимое статусной строки по привязке ИБ и `.env`.
 *
 * @param visible - Показывать ли элемент: выбранный проект и открытый файл в проекте
 */
export function refreshEnvProfileStatusBar(visible: boolean): void {
	const item = ensureEnvProfileStatusBar();
	const runtime = ProjectRuntimeContext.getInstance();
	const root = runtime.getWorkspaceRoot();

	if (!visible || !root) {
		item.hide();
		return;
	}

	const summary = runtime.launchSummary();
	const problem = runtime.launchProblem();
	const ibLabel = summary.infobaseName ?? readDevIbStatusLabel(root) ?? summary.connect;

	item.text = ibLabel ? `$(database) ${ibLabel}` : '$(database) Настроить ИБ';
	item.backgroundColor = problem ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
	item.tooltip = new vscode.MarkdownString(
		[
			ibLabel ? `**1С: База разработки:** ${ibLabel}` : '**1С: Профиль и ИБ проекта**',
			summary.connect ? `Подключение: \`${summary.connect}\`` : '',
			summary.platformVersion ? `Платформа: \`${summary.platformVersion}\`` : '',
			problem ? `⚠ ${problem}` : 'Нажмите, чтобы открыть редактор `.agt/infobase-links.json` и `.env`.',
		].filter(Boolean).join('\n\n')
	);
	item.show();
}

/**
 * Освобождает элемент статусной строки.
 */
export function disposeEnvProfileStatusBar(): void {
	statusItem?.dispose();
	statusItem = undefined;
}
