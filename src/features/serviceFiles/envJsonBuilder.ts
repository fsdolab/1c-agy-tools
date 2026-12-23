/**
 * Формирование содержимого служебных JSON-файлов проекта 1С:EDT / AGY.
 */

import * as vscode from 'vscode';
import { DEFAULT_PATHS } from '../../shared/pathDefaults';
import { resolveDebugSourceFieldsForFolder } from '../debug/debugConfigurations';
import { INFOBASE_LINKS_DEFAULTS, VSCODE_LAUNCH_DEFAULTS } from './envDefaults';
import { LAUNCH_OPTIONAL_CONFIGURATIONS, mergeLaunchConfigurations } from './envSections';

async function pickLaunchConfigurations(): Promise<string[] | undefined> {
	const picked = await vscode.window.showQuickPick(
		LAUNCH_OPTIONAL_CONFIGURATIONS.map((option) => ({
			id: option.id,
			label: option.label,
			description: option.description,
			picked: option.id === 'thinClient',
		})),
		{
			canPickMany: true,
			title: 'Конфигурации запуска (.vscode/launch.json)',
			placeHolder: 'Выберите конфигурации отладки 1С',
			ignoreFocusOut: true,
		}
	);
	return picked?.map((item) => item.id);
}

/**
 * Формирует содержимое `.agt/infobase-links.json` по умолчанию.
 */
export function buildInfobaseLinksJson(): string {
	return `${JSON.stringify(INFOBASE_LINKS_DEFAULTS, null, 2)}\n`;
}

/**
 * Формирует содержимое `.vscode/launch.json` с выбором конфигураций отладки 1С.
 *
 * @param nonInteractive - Без показа QuickPick (все конфигурации по умолчанию)
 * @param workspaceRoot - Корень проекта для автоподстановки `rootProject` и `extensions` (вкл. Схему Б)
 */
export async function buildVscodeLaunchJson(nonInteractive = false, workspaceRoot?: string): Promise<string | undefined> {
	const selected = nonInteractive
		? LAUNCH_OPTIONAL_CONFIGURATIONS.map((option) => option.id)
		: await pickLaunchConfigurations();
	if (selected === undefined) {
		return undefined;
	}
	const obj = mergeLaunchConfigurations({ version: VSCODE_LAUNCH_DEFAULTS.version, configurations: [] }, selected);
	if (workspaceRoot) {
		try {
			const { fields } = await resolveDebugSourceFieldsForFolder(workspaceRoot, workspaceRoot, DEFAULT_PATHS.out);
			obj.configurations = obj.configurations.map((configuration) => ({
				...configuration,
				...fields,
			}));
		} catch {
			// При ошибке обхода оставляем базовые пути по умолчанию
		}
	}
	return `${JSON.stringify(obj, null, 4)}\n`;
}
